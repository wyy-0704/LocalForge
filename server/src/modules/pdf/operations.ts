import { once } from 'node:events';
import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import archiver from 'archiver';
import { degrees, PDFDocument } from 'pdf-lib';

export class PdfInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfInputError';
  }
}

async function openPdf(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    // Inspect the encryption flag before accessing any encrypted page content.
    const doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: true,
    });
    if (doc.isEncrypted) throw new PdfInputError('这个 PDF 已加密，请先解锁后再上传。');
    if (!doc.getPageCount()) throw new PdfInputError('这个 PDF 没有页面。');
    return doc;
  } catch (error) {
    if (error instanceof PdfInputError) throw error;
    throw new PdfInputError('无法读取 PDF，请确认文件完整且格式正确。');
  }
}

function normalizeAngle(angle: number): number {
  return ((angle % 360) + 360) % 360;
}

export async function inspectPdf(bytes: Uint8Array) {
  const doc = await openPdf(bytes);
  return {
    pageCount: doc.getPageCount(),
    rotations: doc.getPages().map(page => normalizeAngle(page.getRotation().angle)),
  };
}

async function appendPages(output: PDFDocument, source: PDFDocument, indices: number[]) {
  const pages = await output.copyPages(source, indices);
  for (const page of pages) output.addPage(page);
}

async function exportPages(source: PDFDocument, indices: number[]): Promise<Uint8Array> {
  const output = await PDFDocument.create();
  await appendPages(output, source, indices);
  return output.save();
}

export async function mergePdfs(
  inputs: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
): Promise<Uint8Array> {
  const output = await PDFDocument.create();
  let count = 0;
  for await (const bytes of inputs) {
    const source = await openPdf(bytes);
    await appendPages(output, source, source.getPageIndices());
    count++;
  }
  if (count < 2) throw new PdfInputError('请选择至少两个 PDF 进行合并。');
  return output.save();
}

function checkPage(page: unknown, total: number): asserts page is number {
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 || page > total) {
    throw new PdfInputError(`页码必须是 1 到 ${total} 之间的整数。`);
  }
}

export function parseRange(range: string, total: number): number[] {
  if (typeof range !== 'string' || !range.trim()) throw new PdfInputError('请输入要提取的页码范围。');
  const indices = new Set<number>();
  for (const part of range.split(/[,，]/)) {
    const match = /^(\d+)(?:\s*[-–－]\s*(\d+))?$/.exec(part.trim());
    if (!match) throw new PdfInputError('页码范围格式有误，请使用如 1-3, 5, 8-10 的格式。');
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    checkPage(first, total);
    checkPage(last, total);
    if (first > last) throw new PdfInputError('页码区间的起始页不能大于结束页。');
    for (let page = first; page <= last; page++) indices.add(page - 1);
  }
  return [...indices];
}

export async function extractPdf(bytes: Uint8Array, range: string): Promise<Uint8Array> {
  const source = await openPdf(bytes);
  return exportPages(source, parseRange(range, source.getPageCount()));
}

export async function splitPdf(bytes: Uint8Array, destination: Writable): Promise<void> {
  const archive = archiver('zip', { store: true });

  async function appendEntries() {
    const source = await openPdf(bytes);
    const digits = Math.max(3, String(source.getPageCount()).length);
    for (const index of source.getPageIndices()) {
      const page = await exportPages(source, [index]);
      const number = String(index + 1).padStart(digits, '0');
      const appended = once(archive, 'entry');
      archive.append(Buffer.from(page.buffer, page.byteOffset, page.byteLength), {
        name: `page-${number}.pdf`,
      });
      await appended;
    }
    await archive.finalize();
  }

  const writing = pipeline(archive, destination);
  try {
    await Promise.all([writing, appendEntries()]);
  } catch (error) {
    archive.abort();
    archive.destroy(error instanceof Error ? error : new Error('生成 ZIP 失败。'));
    await writing.catch(() => undefined);
    throw error;
  }
}

export async function editPdf(
  bytes: Uint8Array, rotations: unknown, deletedPages: unknown,
): Promise<Uint8Array> {
  const source = await openPdf(bytes);
  const total = source.getPageCount();
  if (!Array.isArray(deletedPages)) throw new PdfInputError('删除页码必须是一个数组。');
  const removed = new Set<unknown>(deletedPages);
  for (const page of removed) checkPage(page, total);
  if (removed.size === total) throw new PdfInputError('请至少保留一页。');

  if (!rotations || typeof rotations !== 'object' || Array.isArray(rotations)) {
    throw new PdfInputError('请按页码指定旋转角度。');
  }
  for (const [key, angle] of Object.entries(rotations as Record<string, unknown>)) {
    if (!/^[1-9]\d*$/.test(key)) throw new PdfInputError('旋转页码必须是正整数。');
    const number = Number(key);
    checkPage(number, total);
    if (typeof angle !== 'number' || ![0, 90, 180, 270].includes(angle)) {
      throw new PdfInputError('每页的顺时针旋转角度必须是 0°、90°、180° 或 270°。');
    }
    const page = source.getPage(number - 1);
    page.setRotation(degrees(normalizeAngle(page.getRotation().angle + angle)));
  }
  if (!removed.size) return source.save();
  return exportPages(source, source.getPageIndices().filter(index => !removed.has(index + 1)));
}
