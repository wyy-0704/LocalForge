import { parentPort, workerData } from 'node:worker_threads';
import { PDFiumModule } from '@hyzyla/pdfium';
import sharp from 'sharp';
import { readImages } from './pdfium-images.mjs';

// The WASM instance belongs to this job. Terminating the thread interrupts even a
// synchronous native render and releases the document, including PDFium's font cache.
const pdf = await PDFiumModule({});
pdf._FPDF_InitLibraryWithConfig(null);
const input = workerData;
const inputPtr = allocate(input.length);
pdf.HEAPU8.set(input, inputPtr);
const document = pdf._FPDF_LoadMemDocument(inputPtr, input.length, 0);
if (!document) {
  throw new Error(pdf._FPDF_GetLastError() === 4
    ? '这个 PDF 已加密，请先解锁后再上传。'
    : '无法读取 PDF，请确认文件完整且格式正确。');
}
const pageCount = pdf._FPDF_GetPageCount(document);
if (!pageCount) throw new Error('这个 PDF 没有页面。');
parentPort.postMessage(pageCount);

function allocate(size) {
  const ptr = pdf.wasmExports.malloc(size);
  if (!ptr) throw new Error('内存不足，无法读取 PDF 页面。');
  return ptr;
}

function pageGeometry(page) {
  const width = pdf._FPDF_GetPageWidth(page);
  const height = pdf._FPDF_GetPageHeight(page);
  const rotation = pdf._FPDFPage_GetRotation(page);
  const ptr = allocate(16);
  try {
    // The visible page is the intersection of the inherited media and crop boxes.
    if (!pdf._FPDF_GetPageBoundingBox(page, ptr)) throw new Error('无法读取 PDF 页面边界。');
    const [left, top, right, bottom] = new Float32Array(pdf.HEAPU8.buffer, ptr, 4);
    if (!(width > 0 && height > 0 && right > left && top > bottom)) throw new Error('PDF 页面尺寸无效。');
    function toDisplay(x, y) {
      const u = (x - left) / (right - left);
      const v = (y - bottom) / (top - bottom);
      switch (rotation) {
        case 1: return { x: v * width, y: u * height };
        case 2: return { x: (1 - u) * width, y: v * height };
        case 3: return { x: (1 - v) * width, y: (1 - u) * height };
        default: return { x: u * width, y: (1 - v) * height };
      }
    }
    return { width, height, rotation, toDisplay };
  } finally {
    pdf.wasmExports.free(ptr);
  }
}

const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function readGlyph(textPage, index, geometry, ptr) {
  if (!pdf._FPDFText_GetCharBox(textPage, index, ptr, ptr + 8, ptr + 16, ptr + 24) ||
      !pdf._FPDFText_GetCharOrigin(textPage, index, ptr + 32, ptr + 40) ||
      !pdf._FPDFText_GetMatrix(textPage, index, ptr + 48)) return null;
  const [left, right, bottom, top, originX, originY] = new Float64Array(pdf.HEAPU8.buffer, ptr, 6);
  const [a, b, c, d] = new Float32Array(pdf.HEAPU8.buffer, ptr + 48, 4);
  let p = geometry.toDisplay(left, top);
  let q = geometry.toDisplay(right, bottom);
  const origin = geometry.toDisplay(originX, originY);
  // Project onto the reading direction so sideways pages keep their words together.
  const direction = (geometry.rotation + Math.round(Math.atan2(-b, a) / (Math.PI / 2)) + 4) % 4;
  const [dx, dy] = directions[direction];
  const inkHeight = Math.abs((q.y - p.y) * dx - (q.x - p.x) * dy);
  const fontSize = pdf._FPDFText_GetFontSize(textPage, index) * Math.hypot(c, d) || Math.max(inkHeight, 1);
  let advanceStart = p, advanceEnd = q;
  if (pdf._FPDFText_GetLooseCharBox(textPage, index, ptr)) {
    const [l, t, r, b] = new Float32Array(pdf.HEAPU8.buffer, ptr, 4);
    if (r > l && t > b) {
      advanceStart = geometry.toDisplay(l, t);
      advanceEnd = geometry.toDisplay(r, b);
      // Certain unembedded CID fonts provide advances but near-zero glyph outlines.
      if (inkHeight < fontSize * 0.03) {
        p = advanceStart;
        q = advanceEnd;
      }
    }
  }
  const x = Math.max(0, Math.min(p.x, q.x));
  const y = Math.max(0, Math.min(p.y, q.y));
  const x2 = Math.min(geometry.width, Math.max(p.x, q.x));
  const y2 = Math.min(geometry.height, Math.max(p.y, q.y));
  if (!(x <= x2 && y <= y2)) return null;
  // Infer spaces from unoccupied advances, not side bearings of narrow glyphs.
  const u1 = advanceStart.x * dx + advanceStart.y * dy;
  const u2 = advanceEnd.x * dx + advanceEnd.y * dy;
  const start = Math.min(u1, u2);
  const end = Math.max(u1, u2);
  const baseline = origin.y * dx - origin.x * dy;
  return { index, direction, x, y, x2, y2, start, end, baseline, fontSize };
}

function readText(page, geometry) {
  const textPage = pdf._FPDFText_LoadPage(page);
  if (!textPage) throw new Error('无法读取页面文字层。');
  const ptr = allocate(72);
  try {
    const count = pdf._FPDFText_CountChars(textPage);
    const glyphs = [];
    let spaceFrom = -1;
    for (let i = 0; i < count; i++) {
      const code = pdf._FPDFText_GetUnicode(textPage, i);
      if (!code || code > 0x10ffff) continue;
      const text = String.fromCodePoint(code);
      if (/^\s$/u.test(text)) {
        if (text !== '\r' && text !== '\n' && !pdf._FPDFText_IsGenerated(textPage, i)) {
          spaceFrom = glyphs.at(-1)?.index ?? -1;
        }
        continue;
      }
      if (code < 32 || code === 0x7f) continue;
      const glyph = readGlyph(textPage, i, geometry, ptr);
      if (glyph) glyphs.push({ ...glyph, text, spaceFrom });
      spaceFrom = -1;
    }
    return { width: geometry.width, height: geometry.height, lines: clusterLines(glyphs) };
  } finally {
    pdf.wasmExports.free(ptr);
    pdf._FPDFText_ClosePage(textPage);
  }
}

const scriptDigits = '0123456789+-=()in';
const superscripts = '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁱⁿ';
const subscripts = '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ᵢₙ';
const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;

function makeLine(glyphs) {
  const sizes = glyphs.map(g => g.fontSize).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)];
  let main = glyphs.find(g => g.fontSize === median);
  // An exponent can contain more characters than its base (x¹²³).
  const largest = glyphs.find(g => g.fontSize === sizes.at(-1));
  if (median < largest.fontSize * 0.87 && Math.abs(main.baseline - largest.baseline) > largest.fontSize * 0.16) main = largest;
  const fontSize = main.fontSize;
  let text = '';
  let x = Infinity, y = Infinity, x2 = -Infinity, y2 = -Infinity;
  let prev;
  for (const glyph of glyphs) {
    const offset = main.baseline - glyph.baseline;
    const pos = scriptDigits.indexOf(glyph.text);
    const script = glyph.fontSize < fontSize * 0.87 && Math.abs(offset) > fontSize * 0.16 && pos !== -1;
    if (prev) {
      const gap = glyph.start - prev.end;
      const em = Math.min(glyph.fontSize, prev.fontSize);
      const previousCjk = eastAsian.test(prev.text);
      const currentCjk = eastAsian.test(glyph.text);
      const cjk = previousCjk || currentCjk;
      const explicit = glyph.spaceFrom === prev.index;
      if (!script && ((explicit && (!cjk || gap > em * 0.4)) ||
          (!cjk && gap > em * 0.23) || (previousCjk !== currentCjk && gap > em * 0.7))) text += ' ';
    }
    text += script ? (offset > 0 ? superscripts : subscripts)[pos] : glyph.text;
    x = Math.min(x, glyph.x);
    y = Math.min(y, glyph.y);
    x2 = Math.max(x2, glyph.x2);
    y2 = Math.max(y2, glyph.y2);
    prev = glyph;
  }
  return { text, x, y, width: x2 - x, height: y2 - y, fontSize, baseline: main.direction === 0 ? main.baseline : undefined };
}

function clusterLines(glyphs) {
  glyphs.sort((a, b) => a.direction - b.direction || a.baseline - b.baseline || a.start - b.start);
  const rows = [];
  let row;
  for (const glyph of glyphs) {
    const em = row ? Math.max(row.anchor.fontSize, glyph.fontSize) : 0;
    const mixedSize = row && Math.min(row.anchor.fontSize, glyph.fontSize) < em * 0.87;
    if (!row || glyph.direction !== row.anchor.direction ||
        Math.abs(glyph.baseline - row.anchor.baseline) > Math.max(0.8, em * (mixedSize ? 0.62 : 0.28))) {
      row = { anchor: glyph, glyphs: [] };
      rows.push(row);
    }
    row.glyphs.push(glyph);
    if (glyph.fontSize > row.anchor.fontSize) row.anchor = glyph;
  }
  const lines = [];
  for (const { glyphs: group } of rows) {
    group.sort((a, b) => a.start - b.start || a.index - b.index);
    let run = [];
    for (const glyph of group) {
      const prev = run.at(-1);
      // Separate distant columns sharing a baseline before paragraph reconstruction.
      if (prev && glyph.start - prev.end > Math.max(14, 1.9 * Math.max(prev.fontSize, glyph.fontSize))) {
        lines.push(makeLine(run));
        run = [];
      }
      run.push(glyph);
    }
    if (run.length) lines.push(makeLine(run));
  }
  return lines.sort((a, b) => a.y - b.y || a.x - b.x);
}

async function renderPng(page) {
  const w = pdf._FPDF_GetPageWidth(page);
  const h = pdf._FPDF_GetPageHeight(page);
  if (!(w > 0 && h > 0 && Number.isFinite(w * h))) throw new Error('PDF 页面尺寸无效。');
  // 200 DPI for normal pages. Bound very large drawings on 32-bit Windows.
  const scale = Math.min(200 / 72, Math.sqrt(12_000_000 / (w * h)), 12000 / Math.max(w, h));
  const width = Math.max(1, Math.floor(w * scale));
  const height = Math.max(1, Math.floor(h * scale));
  const ptr = allocate(width * height);
  const bitmap = pdf._FPDFBitmap_CreateEx(width, height, 1 /* Gray */, ptr, width);
  try {
    if (!bitmap) throw new Error('无法创建 PDF 页面的图像。');
    pdf._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    pdf._FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0x09 /* annotations + grayscale */);
    return await sharp(pdf.HEAPU8.subarray(ptr, ptr + width * height), {
      raw: { width, height, channels: 1 },
    }).greyscale().png().toBuffer();
  } finally {
    if (bitmap) pdf._FPDFBitmap_Destroy(bitmap);
    pdf.wasmExports.free(ptr);
  }
}

parentPort.on('message', async ({ action, index }) => {
  const page = pdf._FPDF_LoadPage(document, index);
  if (!page) throw new Error(`无法读取 PDF 的第 ${index + 1} 页。`);
  try {
    const geometry = pageGeometry(page);
    if (action === 'text') parentPort.postMessage(readText(page, geometry));
    else if (action === 'images') parentPort.postMessage(await readImages(pdf, page, geometry));
    else if (action === 'render') {
      const png = await renderPng(page);
      parentPort.postMessage({ png, width: geometry.width, height: geometry.height });
    } else throw new Error('PDF 页面处理操作无效。');
  } finally {
    pdf._FPDF_ClosePage(page);
  }
});
