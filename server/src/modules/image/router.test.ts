import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../../index.js';

const options = { format: 'webp', quality: 73, resize: { mode: 'fit', width: 45 } };

interface Output {
  id: string;
  filename: string;
  outputName: string;
  inputSize: number;
  outputSize: number;
  width: number;
  height: number;
  previewUrl: string;
  downloadUrl: string;
}

function makePng(background: string) {
  return sharp({ create: { width: 90, height: 60, channels: 3, background } }).png().toBuffer();
}

// Read the central directory so ZIPs with streamed data descriptors also work.
function unpackZip(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThanOrEqual(0);
  const count = zip.readUInt16LE(end + 10);
  let cursor = zip.readUInt32LE(end + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(cursor)).toBe(0x02014b50);
    const method = zip.readUInt16LE(cursor + 10);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const size = zip.readUInt32LE(cursor + 24);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const local = zip.readUInt32LE(cursor + 42);
    const name = zip.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const compressed = zip.subarray(dataStart, dataStart + compressedSize);
    expect([0, 8]).toContain(method);
    const data = method === 0 ? compressed : inflateRawSync(compressed);
    expect(data.length).toBe(size);
    entries.push({ name, data });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

describe('图片工坊 HTTP 接口', () => {
  let instance: Awaited<ReturnType<typeof startServer>>;
  let directory: string;
  let origin: string;

  async function start() {
    instance = await startServer({ dataDir: directory, port: 0 });
    const address = instance.server.address();
    if (!address || typeof address === 'string') throw new Error('测试服务未监听 TCP 端口');
    origin = 'http://127.0.0.1:' + address.port;
  }

  beforeAll(async () => {
    directory = await mkdtemp(fileURLToPath(new URL('./.test-http-', import.meta.url)));
    await start();
  });

  afterAll(async () => {
    try {
      await instance?.close();
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  });

  function upload(bytes: Buffer, name: string, settings = JSON.stringify(options)) {
    const form = new FormData();
    form.append('file', new Blob([Uint8Array.from(bytes)], { type: 'image/png' }), name);
    form.append('options', settings);
    return fetch(origin + '/api/image/process', { method: 'POST', body: form });
  }

  async function processPng(bytes: Buffer, name: string): Promise<Output> {
    const response = await upload(bytes, name);
    expect(response.status).toBe(201);
    return response.json();
  }

  function downloadZip(ids: string[]) {
    return fetch(origin + '/api/image/zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
  }

  async function expectRequestError(response: Response) {
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await response.json()).toMatchObject({
      error: { code: expect.any(String), message: expect.any(String) },
    });
  }

  it('真实转换、等比缩放，并在重启后恢复 SQLite 记录与下载', async () => {
    const name = '花园一角.png';
    const input = await makePng('#23664b');
    const output = await processPng(input, name);
    expect(output).toMatchObject({ filename: name, width: 45, height: 30, inputSize: input.length });
    expect(output.outputName).toContain('花园一角');
    expect(output.outputName).toMatch(/\.webp$/i);

    await instance.close();
    await start();

    const task = instance.db.getTask(output.id);
    expect(task).toMatchObject({
      module: 'image', status: 'success', filename: name, inputSize: input.length,
      params: options, outputSize: output.outputSize, outputPath: expect.any(String),
    });
    expect(task!.durationMs).toBeGreaterThanOrEqual(0);

    const preview = await fetch(new URL(output.previewUrl, origin));
    expect(preview.status).toBe(200);
    expect(preview.headers.get('content-type')).toMatch(/^image\/webp\b/);
    expect(preview.headers.get('content-disposition') ?? '').not.toMatch(/^attachment/i);
    const bytes = Buffer.from(await preview.arrayBuffer());
    expect(bytes.length).toBe(output.outputSize);
    expect(await sharp(bytes).metadata()).toMatchObject({ format: 'webp', width: 45, height: 30 });

    const attachment = await fetch(new URL(output.downloadUrl, origin));
    expect(attachment.status).toBe(200);
    expect(attachment.headers.get('content-disposition')).toMatch(/^attachment\b/i);
    expect(Buffer.from(await attachment.arrayBuffer())).toEqual(bytes);
  });

  it('并发处理两张中文同名图片，ZIP 内两份文件均可解包且字节与各自单张下载一致', async () => {
    const name = '同名相册.png';
    const results = await Promise.all(['#a21a34', '#093480'].map(async color =>
      processPng(await makePng(color), name)));
    expect(results[0].id).not.toBe(results[1].id);
    const expected = await Promise.all(results.map(async result => {
      const response = await fetch(new URL(result.downloadUrl, origin));
      expect(response.status).toBe(200);
      return Buffer.from(await response.arrayBuffer());
    }));
    expect(expected[0].equals(expected[1])).toBe(false);
    const response = await downloadZip(results.map(result => result.id));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/zip/i);
    expect(response.headers.get('content-disposition')).toMatch(/^attachment\b/i);
    const entries = unpackZip(Buffer.from(await response.arrayBuffer()));
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map(entry => entry.name)).size).toBe(2);
    for (const entry of entries) {
      expect(entry.name).toContain('同名相册');
      expect(entry.name).toMatch(/\.webp$/i);
      expect(entry.name).not.toMatch(/[/\\]/);
    }
    for (const bytes of expected) expect(entries.some(entry => entry.data.equals(bytes))).toBe(true);
  });

  it('损坏的图片留下失败历史，文件名及 MIME 无法冒充可解码的图片', async () => {
    const content = Buffer.from('This is not a PNG.');
    const name = '损坏的图片.png';
    await expectRequestError(await upload(content, name));
    const [record] = instance.db.listTasks({ module: 'image', search: name });
    expect(record).toMatchObject({
      filename: name, inputSize: content.length, status: 'failed', outputPath: null, outputSize: null,
    });
    expect(record.durationMs).toBeGreaterThanOrEqual(0);
    await expectRequestError(await downloadZip([record.id]));
  });

  it('拒绝缺少图片、无效 JSON、越界画质及空 ZIP 请求', async () => {
    const form = new FormData();
    form.append('options', JSON.stringify(options));
    await expectRequestError(await fetch(origin + '/api/image/process', { method: 'POST', body: form }));
    const bytes = await makePng('#abcdef');
    await expectRequestError(await upload(bytes, 'bad-json.png', '{broken'));
    await expectRequestError(await upload(bytes, 'quality.png', JSON.stringify({ ...options, quality: 101 })));
    await expectRequestError(await downloadZip([]));
  });

  it('单张下载、预览及打包只接受成功的图片任务', async () => {
    const result = await processPng(await makePng('#284768'), '有效.png');
    const image = instance.db.getTask(result.id)!;
    const other = instance.db.createTask({ module: 'media', filename: '音频.mp3' });
    instance.db.updateTask(other.id, { status: 'success', outputPath: image.outputPath });
    for (const url of [result.previewUrl, result.downloadUrl]) {
      const response = await fetch(new URL(url.replace(result.id, other.id), origin));
      expect(response.status).toBe(404);
    }
    await expectRequestError(await downloadZip([result.id, other.id]));
    await expectRequestError(await downloadZip([result.id, randomUUID()]));
  });
});
