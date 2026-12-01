import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openEngine } from './engine.js';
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
  // a pending recognize() on terminate. Owning its engine makes both stages cancellable.
  const engine = openEngine(new URL('./ocr-worker.mjs', import.meta.url), { language, modelDir }, signal,
    fraction => { if (!signal.aborted) onProgress('recognizing', fraction); });
  try {
    await engine.ready;
    return {
      async recognize(png, page) {
        return engine.request<Recognition>({ png, width: page.width, height: page.height });
      },
      close: engine.close,
    };
  } catch (error) {
    await engine.close();
    throw error;
  }
};
