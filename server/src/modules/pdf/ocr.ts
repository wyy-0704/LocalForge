import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';
import type { PageBox, TextLine } from './document-layout.js';

type Language = 'eng' | 'chi_sim+eng';
type Progress = (stage: 'models' | 'initializing' | 'recognizing', fraction: number) => void;
type Recognition = string | { text: string; lines: TextLine[] };
export type OcrSessionFactory = (
  language: Language, modelDir: string, signal: AbortSignal, onProgress: Progress,
) => Promise<{ recognize(png: Buffer, page: PageBox): Promise<Recognition>; close(): Promise<void> }>;

// Official tessdata_fast 4.1.0 LSTM models. Validate before publishing to the shared cache.
const modelHashes = {
  eng: '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2',
  chi_sim: 'a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730',
};
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function ensureModel(lang: keyof typeof modelHashes, dir: string, signal: AbortSignal, downloading: () => void) {
  const name = lang + '.traineddata';
  const path = join(dir, name);
  try {
    if (sha256(await readFile(path, { signal })) === modelHashes[lang]) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  downloading();
  const url = `https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@4.1.0/${name}`;
  let bytes: Buffer;
  try {
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    bytes = Buffer.from(await response.arrayBuffer());
    if (sha256(bytes) !== modelHashes[lang]) throw new Error('模型校验失败');
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error(`无法下载或校验离线识别模型 ${lang}。请联网重试，或按 README 将模型放入 models 目录。`, { cause });
  }
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, bytes, { flag: 'wx', signal });
    signal.throwIfAborted();
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export const createOcrSession: OcrSessionFactory = async (language, modelDir, signal, onProgress) => {
  signal.throwIfAborted();
  await mkdir(modelDir, { recursive: true });
  const languages = language === 'eng' ? ['eng'] as const : ['chi_sim', 'eng'] as const;
  for (const [index, lang] of languages.entries()) {
    await ensureModel(lang, modelDir, signal, () => onProgress('models', index / languages.length));
  }
  signal.throwIfAborted();
  onProgress('initializing', 0);

  // Tesseract exposes its worker only after initialization and does not reject
  // a pending recognize() on terminate. Owning its thread tree makes both stages cancellable.
  const { port1: progress, port2 } = new MessageChannel();
  const thread = new Worker(new URL('./ocr-worker.mjs', import.meta.url), {
    workerData: { language, modelDir, progress: port2 }, transferList: [port2], execArgv: [],
  });
  const stopped = new AbortController();
  const lifetime = AbortSignal.any([signal, stopped.signal]);
  thread.on('error', error => stopped.abort(error));
  thread.once('exit', () => stopped.abort(new Error('离线识别引擎已退出。')));
  progress.on('message', (fraction: number) => { if (!lifetime.aborted) onProgress('recognizing', fraction); });
  let closing: Promise<number> | undefined;
  const close = async () => {
    progress.close();
    closing ??= thread.terminate();
    await closing;
  };
  // There is exactly one outstanding request per page. Only acknowledgements
  // arrive on the main port, so progress can never resolve another page's result.
  async function reply<T>() {
    try {
      const [value] = await once(thread, 'message', { signal: lifetime });
      return value as T;
    } catch (error) {
      lifetime.throwIfAborted();
      throw error;
    }
  }
  try {
    await reply();
    return {
      async recognize(png, page) {
        lifetime.throwIfAborted();
        thread.postMessage({ png, width: page.width, height: page.height });
        return reply<Recognition>();
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
};
