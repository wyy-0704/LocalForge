import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { startServer } from '../../index.js';
import * as engine from './engine.js';
import type { MediaOptions } from './options.js';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
function installedBinary(): string | null {
  try {
    require('fluent-ffmpeg');
    const path = require('ffmpeg-static') as string | null;
    if (path) execFileSync(path, ['-version'], { timeout: 10_000, windowsHide: true });
    return path;
  } catch {
    return null;
  }
}

const binary = installedBinary();
let directory: string;
let sample: string;
let service: Awaited<ReturnType<typeof startServer>>;
let origin: string;
async function openService() {
  service = await startServer({ port: 0, dataDir: directory });
  const address = service.server.address();
  if (!address || typeof address === 'string') throw new Error('测试服务没有 TCP 端口');
  origin = 'http://127.0.0.1:' + address.port;
}

beforeAll(async () => {
  directory = await mkdtemp(join(dirname(fileURLToPath(import.meta.url)), '.media-test-'));
  sample = join(directory, 'sample.mkv');
  if (binary) {
    await run(binary, [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x72:rate=12',
      '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1.5', '-c:v', 'mpeg4', '-c:a', 'pcm_s16le', sample,
    ], { timeout: 15_000, windowsHide: true });
  }
  await openService();
}, 25_000);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

afterAll(async () => {
  try {
    await service?.close();
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const media = (path: string) => origin + '/api/media' + path;
function submit(file: Blob, options: MediaOptions = { operation: 'mp4', preset: 'balanced' }) {
  const form = new FormData();
  for (const [name, value] of Object.entries(options)) form.set(name, String(value));
  form.set('file', file, '片段.mkv');
  return fetch(media('/tasks'), { method: 'POST', body: form });
}

async function sampleFile() {
  return new Blob([Uint8Array.from(await readFile(sample))], { type: 'video/x-matroska' });
}

type Event = { id: string; status: string; progress: number; downloadUrl: string | null; message: string };
async function readEvents(response: Response): Promise<Event[]> {
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  return (await response.text()).split(/\r?\n/).filter(line => line.startsWith('data:'))
    .map(line => JSON.parse(line.slice(5)) as Event);
}

async function terminalEvent(id: string) {
  const response = await fetch(media('/tasks/' + id + '/events'), { signal: AbortSignal.timeout(15_000) });
  const event = (await readEvents(response)).at(-1);
  if (!event) throw new Error('事件流未包含任务状态');
  return event;
}

it('环境接口反映本机 FFmpeg 的实际可用性', async () => {
  const response = await fetch(media('/environment'));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ available: Boolean(binary), message: expect.any(String) });
});

it('二进制文件缺失时提供可读提示，任务接口返回服务不可用', async () => {
  vi.stubEnv('FFMPEG_BIN', join(directory, 'missing-ffmpeg'));
  const environment = await engine.detectEnvironment();
  expect(environment.available).toBe(false);
  expect(environment.message.trim().length).toBeGreaterThan(0);
  const response = await submit(new Blob(['sample']));
  expect(response.status).toBe(503);
  expect((await response.json()).error.message).toBeTruthy();
});

it.skipIf(!binary)('上传、SSE 通知、写入 SQLite，并在服务重启后下载 MP4', async () => {
  const file = await sampleFile();
  const creation = await submit(file);
  expect(creation.status).toBe(202);
  const { id } = await creation.json();
  const response = await fetch(media('/tasks/' + id + '/events'), { signal: AbortSignal.timeout(20_000) });
  const events = await readEvents(response);
  const last = events.at(-1);
  expect(last, last?.message).toMatchObject({ id, status: 'success', progress: 100 });
  expect(events.map(e => e.progress)).toEqual(events.map(e => e.progress).sort((a, b) => a - b));
  await service.close();
  await openService();
  const record = service.db.getTask(id);
  expect(record).toMatchObject({ module: 'media', filename: '片段.mkv', status: 'success', inputSize: file.size });
  expect(record!.durationMs).toBeGreaterThanOrEqual(0);
  const list = await (await fetch(media('/tasks'))).json();
  expect(list.tasks).toContainEqual(expect.objectContaining({ id, status: 'success', progress: 100 }));
  const download = await fetch(new URL(last!.downloadUrl!, origin));
  expect(download.status).toBe(200);
  expect(download.headers.get('content-disposition')).toContain('attachment');
  const mp4 = Buffer.from(await download.arrayBuffer());
  expect(mp4.toString('ascii', 4, 8)).toBe('ftyp');
  expect(mp4.length).toBe(record!.outputSize);
  const output = join(directory, 'download.mp4');
  await writeFile(output, mp4);
  const { stderr } = await run(binary!, ['-hide_banner', '-i', output, '-f', 'null', '-'], { windowsHide: true });
  expect(stderr).toContain('Video: h264');
  expect(stderr).toContain('Audio: aac');
}, 30_000);

const outputs: { ext: string; options: MediaOptions; streams: RegExp }[] = [
  { ext: 'mp3', options: { operation: 'audio', format: 'mp3' }, streams: /Audio: mp3/ },
  { ext: 'wav', options: { operation: 'audio', format: 'wav' }, streams: /Audio: pcm_/ },
  { ext: 'gif', options: { operation: 'gif', start: 0.25, end: 1, width: 64, fps: 8 }, streams: /Video: gif[^\n]*64x36/ },
];
it.skipIf(!binary).each(outputs)('生成可解码的 $ext 文件', async ({ ext, options, streams }) => {
  const output = join(directory, 'output.' + ext);
  const creation = await submit(await sampleFile(), options);
  expect(creation.status).toBe(202);
  const { id } = await creation.json();
  const last = await terminalEvent(id);
  expect(last, last.message).toMatchObject({ status: 'success', progress: 100 });
  const download = await fetch(new URL(last.downloadUrl!, origin));
  expect(download.status).toBe(200);
  await writeFile(output, Buffer.from(await download.arrayBuffer()));
  const { stderr } = await run(binary!, ['-hide_banner', '-i', output, '-f', 'null', '-'], {
    timeout: 10_000, windowsHide: true,
  });
  expect(stderr).toMatch(streams);
  if (ext === 'gif') {
    const seconds = Number(/Duration: 00:00:(\d+\.\d+)/.exec(stderr)?.[1]);
    // GIF stores delays in hundredths of a second. Six frames at 8 fps can round by one tick.
    expect(Math.abs(seconds - 0.75)).toBeLessThan(0.02);
    expect(stderr).toMatch(/frame=\s*6\s/);
  } else {
    expect(stderr).not.toContain('Video:');
  }
}, 20_000);

it.skipIf(!binary)('高清和极小体积预设均可解码，同一测试素材的极小档产物更小', async () => {
  async function encodePreset(preset: 'high' | 'small') {
    const output = join(directory, preset + '.mp4');
    await engine.transcode(sample, output, { operation: 'mp4', preset }, new AbortController().signal, () => {});
    const { stderr } = await run(binary!, ['-hide_banner', '-i', output, '-f', 'null', '-'], {
      timeout: 10_000, windowsHide: true,
    });
    expect(stderr).toContain('Video: h264');
    expect(stderr).toContain('Audio: aac');
    return (await stat(output)).size;
  }
  const high = await encodePreset('high');
  const small = await encodePreset('small');
  expect(small).toBeLessThan(high);
}, 20_000);

it.skipIf(!binary)('损坏输入保存为失败，后续提交可继续转码', async () => {
  const invalid = await submit(new Blob(['damaged media'], { type: 'video/x-matroska' }));
  expect(invalid.status).toBe(202);
  const first = await invalid.json();
  const valid = await submit(await sampleFile());
  expect(valid.status).toBe(202);
  const second = await valid.json();
  const [failure, success] = await Promise.all([terminalEvent(first.id), terminalEvent(second.id)]);
  expect(failure).toMatchObject({ status: 'failed', downloadUrl: null });
  expect(failure.message.trim().length).toBeGreaterThan(0);
  expect(service.db.getTask(first.id)).toMatchObject({ status: 'failed', outputSize: null, outputPath: null });
  expect(success, success.message).toMatchObject({ status: 'success', progress: 100 });
}, 25_000);

it.skipIf(!binary)('已清理结果失去下载链接，已删除历史从列表和详情消失', async () => {
  const creation = await submit(await sampleFile());
  expect(creation.status).toBe(202);
  const { id } = await creation.json();
  const state = await terminalEvent(id);
  expect(state.downloadUrl).toBe('/api/media/tasks/' + id + '/download');
  const detail = media('/tasks/' + id);
  const listed = async () => {
    const result = await (await fetch(media('/tasks'))).json();
    return (result.tasks as Event[]).find(row => row.id === id);
  };
  expect((await listed())?.downloadUrl).toBe(state.downloadUrl);
  await rm(join(service.storage.outputs, 'media', id + '.mp4'));
  expect(await listed()).toMatchObject({ id, status: 'success', downloadUrl: null });
  expect(await (await fetch(detail)).json()).toMatchObject({ id, status: 'success', downloadUrl: null });
  expect((await fetch(detail + '/download')).status).toBe(404);
  service.db.updateTask(id, { outputPath: 'localforge-history://deleted/' + id });
  expect(await listed()).toBeUndefined();
  expect((await fetch(detail)).status).toBe(404);
  expect((await fetch(detail + '/download')).status).toBe(404);
}, 20_000);

it.skipIf(!binary)('GIF 截取时间超出源片长度时返回错误', async () => {
  await expect(engine.transcode(sample, join(directory, 'outside.gif'), {
    operation: 'gif', start: 2, end: 3, width: 64, fps: 8,
  }, new AbortController().signal, () => {})).rejects.toThrow();
});

it.skipIf(!binary)('音轨长于画面时，GIF 片段的结束时间以视频轨为准', async () => {
  const unequalTracks = join(directory, 'long-audio.mkv');
  await run(binary!, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x72:rate=12:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', unequalTracks,
  ], { timeout: 10_000, windowsHide: true });
  await expect(engine.transcode(unequalTracks, join(directory, 'beyond-video.gif'), {
    operation: 'gif', start: 0.5, end: 2, width: 64, fps: 8,
  }, new AbortController().signal, () => {})).rejects.toThrow(/超出|时长/);
}, 15_000);

it.skipIf(!binary)('收到真实 FFmpeg 的首条进度后终止正在转码的任务', async () => {
  const controller = new AbortController();
  const reason = new Error('测试中止转换');
  const stopOnProgress = vi.fn(() => controller.abort(reason));
  const encoding = engine.transcode(sample, join(directory, 'cancelled.gif'), {
    operation: 'gif', start: 0, end: 1.5, width: 960, fps: 48,
  }, controller.signal, stopOnProgress);
  await expect(encoding).rejects.toBe(reason);
  expect(stopOnProgress).toHaveBeenCalledTimes(1);
}, 15_000);

it('单独取消排队任务，再取消运行中的任务并通过 SSE 通知最终状态', async () => {
  vi.spyOn(engine, 'detectEnvironment').mockResolvedValue({ available: true, message: '就绪' });
  let signal: AbortSignal | undefined;
  let report: ((percent: number) => void) | undefined;
  const worker = vi.spyOn(engine, 'transcode').mockImplementation((_src, _dest, _params, abort, onProgress) => {
    signal = abort;
    report = onProgress;
    return new Promise<void>((_resolve, reject) => {
      abort.addEventListener('abort', () => reject(new Error('任务已取消')), { once: true });
    });
  });
  const creation = await submit(new Blob(['sample'], { type: 'video/x-matroska' }));
  expect(creation.status).toBe(202);
  const { id } = await creation.json();
  const uri = media('/tasks/' + id);
  await vi.waitFor(() => expect(report).toBeTypeOf('function'));
  const queued = await submit(new Blob(['second'], { type: 'video/x-matroska' }));
  expect(queued.status).toBe(202);
  const waiting = await queued.json();
  expect(waiting.status).toBe('queued');
  const drop = await fetch(media('/tasks/' + waiting.id), { method: 'DELETE' });
  expect((await drop.json()).status).toBe('cancelled');
  expect(signal?.aborted).toBe(false);
  expect(worker).toHaveBeenCalledTimes(1);
  const response = await fetch(uri + '/events', { signal: AbortSignal.timeout(10_000) });
  report!(42);
  const cancel = await fetch(uri, { method: 'DELETE' });
  expect(cancel.ok).toBe(true);
  const events = await readEvents(response);
  expect(events).toContainEqual(expect.objectContaining({ id, status: 'running', progress: 42 }));
  expect(events.at(-1)).toMatchObject({ id, status: 'cancelled', downloadUrl: null });
  expect(signal?.aborted).toBe(true);
  expect(service.db.getTask(id)).toMatchObject({ status: 'cancelled', outputPath: null, outputSize: null });
  expect((await fetch(uri + '/download')).ok).toBe(false);
}, 15_000);

it('服务关闭时取消转码和排队任务，SSE 与重启后的历史保留终态', async () => {
  vi.spyOn(engine, 'detectEnvironment').mockResolvedValue({ available: true, message: '就绪' });
  const transcode = vi.spyOn(engine, 'transcode').mockImplementation((_input, _output, _options, signal) =>
    new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
  const file = new Blob(['local media']);
  const first = await (await submit(file)).json();
  await vi.waitFor(() => expect(transcode).toHaveBeenCalledOnce());
  const second = await (await submit(file)).json();
  const events = await fetch(media('/tasks/' + first.id + '/events'), { signal: AbortSignal.timeout(10_000) });
  await service.close();
  expect((await readEvents(events)).at(-1)).toMatchObject({ id: first.id, status: 'cancelled' });
  await openService();
  for (const { id } of [first, second]) expect(service.db.getTask(id)?.status).toBe('cancelled');
}, 15_000);
