import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import {
  beginText, decodePDFRawStream, degrees, endText, PDFArray, PDFDocument, PDFHexString, PDFName,
  PDFRawStream, PDFString, setFontAndSize, setTextMatrix, showText, StandardFonts,
} from 'pdf-lib';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PdfDocumentTask } from '../../contracts.js';
import { startServer } from '../../index.js';
import { editPdf, extractPdf, inspectPdf, mergePdfs, splitPdf } from './operations.js';
import { convertDocument, parseDocumentOptions, type DocumentProgress } from './document.js';
import { createOcrSession, type OcrSessionFactory } from './ocr.js';

vi.mock('./ocr.js', () => ({ createOcrSession: vi.fn<OcrSessionFactory>() }));

const firstLine = 'Native contract text for the first page.';
const thirdLine = 'Native appendix for the third page.';

async function mixedDocument() {
  const doc = await PDFDocument.create();
  doc.addPage([330, 450]).drawText(firstLine, { x: 10, y: 340, size: 12 });
  const bitmap = await sharp(Buffer.from('<svg width="320" height="80"><rect width="320" height="80" fill="white"/><text x="8" y="55" font-size="32">SCAN 2026</text></svg>')).png().toBuffer();
  const image = await doc.embedPng(bitmap);
  doc.addPage([330, 450]).drawImage(image, { x: 5, y: 220, width: 320, height: 80 });
  doc.addPage([330, 450]).drawText(thirdLine, { x: 10, y: 340, size: 12 });
  return doc.save();
}

async function makePdf(labels: number[], rotations: number[] = []): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [index, label] of labels.entries()) {
    const page = doc.addPage([330, 450]);
    page.drawText(`Page ${label}`, { x: 24, y: 350 });
    page.setRotation(degrees(rotations[index] ?? 0));
  }
  return doc.save();
}

// Read the visible text drawn in each fixture page to identify its actual contents.
async function readPages(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map(page => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray
      ? contents.asArray().map(ref => doc.context.lookup(ref))
      : [contents];
    const operators = streams.map(stream => {
      if (!(stream instanceof PDFRawStream)) throw new Error('页面缺少内容流');
      return Buffer.from(decodePDFRawStream(stream).decode()).toString('ascii');
    }).join('\n');
    const hex = /<([\da-f]+)>\s*Tj/i.exec(operators)?.[1];
    if (!hex) throw new Error('页面缺少测试文字');
    return [Buffer.from(hex, 'hex').toString('ascii'), page.getRotation().angle];
  });
}

// The central directory contains final sizes even for ZIP entries with data descriptors.
function readZipEntries(bytes: Uint8Array) {
  const zip = Buffer.from(bytes);
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThanOrEqual(0);
  const count = zip.readUInt16LE(end + 10);
  let entry = zip.readUInt32LE(end + 16);
  const files = [];
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(entry)).toBe(0x02014b50);
    const method = zip.readUInt16LE(entry + 10);
    const compressedSize = zip.readUInt32LE(entry + 20);
    const nameLength = zip.readUInt16LE(entry + 28);
    const extraLength = zip.readUInt16LE(entry + 30);
    const commentLength = zip.readUInt16LE(entry + 32);
    const local = zip.readUInt32LE(entry + 42);
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + compressedSize);
    expect([0, 8]).toContain(method);
    files.push({
      name: zip.toString('utf8', entry + 46, entry + 46 + nameLength),
      bytes: method === 8 ? inflateRawSync(data) : data,
    });
    entry += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

type PlacedText = [text: string, x: number, y: number];

// A native text layer with its own Unicode mapping and fixed advances. This neither
// depends on installed CJK fonts nor ships a font or a binary PDF fixture.
async function unicodeTextPdf(lines: PlacedText[]) {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const hex = (value: string) => Array.from(value, ch => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const glyphs = [...new Set(lines.map(([text]) => text).join(''))];
  const cmap = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /FixtureUnicode def /CMapType 2 def',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    glyphs.length + ' beginbfchar', ...glyphs.map(ch => '<' + hex(ch) + '> <' + hex(ch) + '>'), 'endbfchar',
    'endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n');
  const descendant = ctx.register(ctx.obj({
    Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'STSong-Light', DW: 1000,
    CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('GB1'), Supplement: 0 },
  }));
  const font = ctx.register(ctx.obj({
    Type: 'Font', Subtype: 'Type0', BaseFont: 'STSong-Light', Encoding: 'Identity-H',
    DescendantFonts: [descendant], ToUnicode: ctx.register(ctx.flateStream(cmap)),
  }));
  const page = doc.addPage([600, 800]);
  page.node.setFontDictionary(PDFName.of('FixtureCN'), font);
  for (const [text, x, y] of lines) {
    page.pushOperators(beginText(), setFontAndSize('FixtureCN', 12),
      setTextMatrix(1, 0, 0, 1, x, y), showText(PDFHexString.of(hex(text))), endText());
  }
  return doc.save();
}

function wordContent(bytes: Buffer) {
  const entries = readZipEntries(bytes);
  const xml = entries.find(entry => entry.name === 'word/document.xml')!.bytes.toString();
  return {
    entries,
    paragraphs: Array.from(xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g), ([paragraph]) => ({
      xml: paragraph,
      text: Array.from(paragraph.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g), match => match[1]).join(''),
    })),
  };
}

async function illustrationPdf(fullPage = false) {
  const doc = await PDFDocument.create();
  const pdfPage = doc.addPage([720, 900]);
  const chart = await sharp(Buffer.from(
    '<svg width="800" height="400"><rect width="800" height="400" fill="#fff"/><path d="M50 330L280 235 500 275 760 50" stroke="#c93026" stroke-width="16" fill="none"/></svg>',
  )).png().toBuffer();
  const image = await doc.embedPng(chart);
  if (fullPage) {
    pdfPage.drawImage(image, { x: 0, y: 0, width: 720, height: 900 });
  } else {
    // Paint text first and the chart last so drawing-object order alone is insufficient.
    pdfPage.drawText('1. Compare the chart below.', { x: 50, y: 780, size: 16 });
    pdfPage.drawText('2. Explain the result.', { x: 50, y: 210, size: 16 });
    pdfPage.drawImage(image, { x: 50, y: 410, width: 620, height: 310 });
  }
  return doc.save();
}

describe('PDF 页面处理', () => {
  let original: Uint8Array;
  beforeAll(async () => {
    original = await makePdf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [90, 0, 270]);
  });

  it('读取页数与每页原始方向', async () => {
    expect(await inspectPdf(original)).toEqual({
      pageCount: 10, rotations: [90, 0, 270, 0, 0, 0, 0, 0, 0, 0],
    });
  });

  it('合并时保留文件顺序、文件内部顺序、页面内容和既有方向', async () => {
    const first = await makePdf([7, 3], [180, 0]);
    const second = await makePdf([9, 1], [0, 90]);
    expect(await readPages(await mergePdfs([second, first]))).toEqual([
      ['Page 9', 0], ['Page 1', 90], ['Page 7', 180], ['Page 3', 0],
    ]);
  });

  it('按输入顺序提取范围、离散页，并去除重叠页码', async () => {
    const result = await extractPdf(original, '8-10, 1-3,  5 , 2-3');
    expect(await readPages(result)).toEqual([
      ['Page 8', 0], ['Page 9', 0], ['Page 10', 0], ['Page 1', 90],
      ['Page 2', 0], ['Page 3', 270], ['Page 5', 0],
    ]);
  });

  it.each([' ', '0', '1-11', '3-1', '1,,2', '2.5', '1x'])('拒绝无效范围 «%s»', async range => {
    await expect(extractPdf(original, range)).rejects.toThrow();
  });

  it('用原始页码批量旋转和删除，角度在原有方向上累加', async () => {
    const result = await editPdf(original, { 1: 90, 3: 180, 5: 270 }, [10, 2, 4]);
    expect(await readPages(result)).toEqual([
      ['Page 1', 180], ['Page 3', 90], ['Page 5', 270], ['Page 6', 0],
      ['Page 7', 0], ['Page 8', 0], ['Page 9', 0],
    ]);
  });

  it('拒绝越界页码、无效旋转角度和删除全部页面', async () => {
    const two = await makePdf([1, 2]);
    await expect(editPdf(two, { 0: 90 }, [])).rejects.toThrow();
    await expect(editPdf(two, { 1: 45 }, [])).rejects.toThrow();
    await expect(editPdf(two, {}, [3])).rejects.toThrow();
    await expect(editPdf(two, {}, [1, 2])).rejects.toThrow();
  });

  it('逐页拆分 ZIP，每项为内容和旋转正确的单页 PDF', async () => {
    const bytes = await makePdf([8, 1, 6], [0, 90, 270]);
    const destination = new PassThrough();
    const [zip] = await Promise.all([buffer(destination), splitPdf(bytes, destination)]);
    const entries = readZipEntries(zip);
    expect(entries.map(entry => entry.name)).toEqual(['page-001.pdf', 'page-002.pdf', 'page-003.pdf']);
    expect(await Promise.all(entries.map(entry => readPages(entry.bytes)))).toEqual([
      [['Page 8', 0]], [['Page 1', 90]], [['Page 6', 270]],
    ]);
  });

  it('写入 ZIP 途中发生错误时停止拆分并报告失败', async () => {
    const destination = new Writable({
      write(_chunk, _encoding, done) { done(new Error('测试写入失败')); },
    });
    await expect(splitPdf(original, destination)).rejects.toThrow('测试写入失败');
    expect(destination.destroyed).toBe(true);
  });

  it('拒绝损坏的 PDF', async () => {
    await expect(inspectPdf(Buffer.from('not a valid PDF'))).rejects.toThrow();
  });
});

describe('PDF 转可编辑文档', () => {
  let mixed: Uint8Array;
  const signal = new AbortController().signal;
  beforeAll(async () => { mixed = await mixedDocument(); });
  afterEach(() => vi.mocked(createOcrSession).mockReset());

  it.each([true, false])('输出真实 Word 段落，保留分页符 = %s', async preservePageBreaks => {
    const options = parseDocumentOptions({ range: '3，1,3', preservePageBreaks: String(preservePageBreaks) });
    expect(options).toMatchObject({ format: 'docx', mode: 'auto', language: 'chi_sim+eng' });
    const result = await convertDocument(mixed, options, '', signal, () => {});
    expect(result.summary).toEqual({ totalPages: 2, ocrPages: 0, extractedPages: 2 });
    const entries = readZipEntries(result.bytes);
    const xml = entries.find(entry => entry.name === 'word/document.xml')!.bytes.toString();
    expect(xml).toContain(firstLine);
    expect(xml).toContain(thirdLine);
    expect(xml.indexOf(thirdLine)).toBeLessThan(xml.indexOf(firstLine));
    expect(xml).not.toContain('w:drawing');
    expect(/w:pageBreakBefore|w:type="page"/.test(xml)).toBe(preservePageBreaks);
    expect(createOcrSession).not.toHaveBeenCalled();
  });

  it('按页面坐标重排中文文字，试题分段并合并题干的自然折行', async () => {
    const left = '（1）请结合以上材料';
    const input = await unicodeTextPdf([
      ['2、写下你的结论。', 48, 496],
      ['计算总数，', 48 + left.length * 12, 658],
      ['一、阅读材料', 48, 700],
      ['(2)为什么？', 48, 602],
      ['请留意单位！', 48, 583],
      ['将结果填入表格。', 48, 639],
      ['二、完成练习', 48, 541],
      ['1.填写第一项。', 48, 516],
      [left, 48, 658],
    ]);
    const result = await convertDocument(input, parseDocumentOptions({}), '', signal, () => {});
    const { paragraphs } = wordContent(result.bytes);
    expect(paragraphs.map(p => p.text.replace(/\s/g, '')).filter(Boolean)).toEqual([
      '一、阅读材料', left + '计算总数，将结果填入表格。', '(2)为什么？', '请留意单位！',
      '二、完成练习', '1.填写第一项。', '2、写下你的结论。',
    ]);
    expect(createOcrSession).not.toHaveBeenCalled();
  });

  it('在无标点的正文中根据明显行距和首行缩进另起段落', async () => {
    const input = await unicodeTextPdf([
      ['这是正文的起始行', 48, 660], ['下一行继续说明', 48, 643],
      ['段前留下较大空隙', 48, 558], ['缩进另起一段', 78, 541],
    ]);
    const { bytes } = await convertDocument(input, parseDocumentOptions({ mode: 'extract' }), '', signal, () => {});
    expect(wordContent(bytes).paragraphs.map(p => p.text.replace(/\s/g, '')).filter(Boolean)).toEqual([
      '这是正文的起始行下一行继续说明', '段前留下较大空隙', '缩进另起一段',
    ]);
  });

  it.each(['docx', 'txt'])('仅移除页边的独立页码，保留正文数字和非页码页眉（%s）', async format => {
    const input = await unicodeTextPdf([
      ['708', 280, 779], ['- 21 -', 285, 757], ['第 9 页', 275, 20],
      ['报告2026', 48, 736], ['42', 54, 689], ['正文中的数字照录。', 54, 450], ['第 5 页', 54, 88],
    ]);
    const result = await convertDocument(input, parseDocumentOptions({ format, mode: 'extract' }), '', signal, () => {});
    const content = format === 'txt' ? result.bytes.toString() : wordContent(result.bytes).paragraphs.map(p => p.text).join('\n');
    const compact = content.replace(/\s/g, '');
    for (const text of ['报告2026', '42', '正文中的数字照录。', '第5页']) expect(compact).toContain(text);
    for (const text of ['708', '-21-', '第9页']) expect(compact).not.toContain(text);
  });

  it.each(['txt', 'docx'])('解码旧 Symbol 的运算符与希腊字母并清理未映射私用字符（%s）', async format => {
    const legacy = '\uF03D\uF02B\uF02D\uF0B4\uF0B8\uF0B1\uF0A3\uF0B3\uF0B9\uF0BB\uF061\uF062\uF067\uE123';
    const input = await unicodeTextPdf([['定义' + legacy, 48, 510]]);
    const { bytes } = await convertDocument(input, parseDocumentOptions({ format, mode: 'extract' }), '', signal, () => {});
    const content = format === 'txt' ? bytes.toString() : wordContent(bytes).paragraphs.map(p => p.text).join('');
    expect(content.replace(/\s/g, '')).toMatch(/^定义=\+[−-]×÷±≤≥≠≈αβγ$/u);
  });

  it('自然折行的中文连续输出，英文单词之间保留一个空格', async () => {
    const cjk = await unicodeTextPdf([['合同正文可以自然', 48, 620], ['衔接为连续文字。', 48, 604]]);
    const latin = await PDFDocument.create();
    const page = latin.addPage([450, 600]);
    page.drawText('This is a wrapped', { x: 48, y: 500, size: 12 });
    page.drawText('English phrase.', { x: 48, y: 484, size: 12 });
    const options = parseDocumentOptions({ mode: 'extract' });
    const chinese = await convertDocument(cjk, options, '', signal, () => {});
    const english = await convertDocument(await latin.save(), options, '', signal, () => {});
    expect(wordContent(chinese.bytes).paragraphs.map(p => p.text)).toEqual(['合同正文可以自然衔接为连续文字。']);
    expect(wordContent(english.bytes).paragraphs.map(p => p.text)).toEqual(['This is a wrapped English phrase.']);
  });

  it('将公式中较小的上标和下标数字归入同一行', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([450, 600]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    page.drawText('E = mc', { font, x: 48, y: 480, size: 16 });
    page.drawText('2', { font, x: 48 + font.widthOfTextAtSize('E = mc', 16), y: 486, size: 9 });
    page.drawText('H', { font, x: 48, y: 360, size: 16 });
    const subX = 48 + font.widthOfTextAtSize('H', 16);
    page.drawText('2', { font, x: subX, y: 355, size: 9 });
    page.drawText('O', { font, x: subX + font.widthOfTextAtSize('2', 9), y: 360, size: 16 });
    const result = await convertDocument(await pdf.save(), parseDocumentOptions({ format: 'txt', mode: 'extract' }), '', signal, () => {});
    const lines = result.bytes.toString().split(/\r?\n/).map(line => line.replace(/\s/g, '')).filter(Boolean);
    expect(lines).toEqual(['E=mc²', 'H₂O']);
  });

  it('OCR 文本按题号、标点及显式空行分段，同时合并折行的题干', async () => {
    const recognized = [
      '一、应用题', '（1）请根据上面的材料', '写下完整答案。', '(2)请选择：',
      '首先观察', '', '最后计算；', '二、再试一次', '1.完成计算。', '2、检查答案！',
    ].join('\n');
    vi.mocked(createOcrSession).mockResolvedValue({ recognize: async () => recognized, close: async () => {} });
    const result = await convertDocument(mixed, parseDocumentOptions({ mode: 'ocr', range: '2' }), '', signal, () => {});
    const blocks = wordContent(result.bytes).paragraphs.map(p => p.text.replace(/\s/g, '')).filter(Boolean);
    expect(blocks).toEqual([
      '一、应用题', '（1）请根据上面的材料写下完整答案。', '(2)请选择：',
      '首先观察', '最后计算；', '二、再试一次', '1.完成计算。', '2、检查答案！',
    ]);
  });

  it('在示意图上下保留对应文字，Word 图片适应正文宽度并保持比例', async () => {
    const result = await convertDocument(await illustrationPdf(), parseDocumentOptions({}), '', signal, () => {});
    const { entries, paragraphs } = wordContent(result.bytes);
    const drawings = paragraphs.filter(p => p.xml.includes('<w:drawing>'));
    expect(drawings).toHaveLength(1);
    const imageIndex = paragraphs.indexOf(drawings[0]);
    const first = paragraphs.findIndex(p => p.text.includes('Compare the chart'));
    const second = paragraphs.findIndex(p => p.text.includes('Explain the result'));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(imageIndex).toBeGreaterThanOrEqual(first);
    expect(imageIndex).toBeLessThan(second);
    const extent = /<wp:extent\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(drawings[0].xml);
    expect(extent).not.toBeNull();
    const [, cx, cy] = extent!.map(Number);
    expect(cx).toBeGreaterThan(1_000_000);
    expect(cx).toBeLessThan(6_500_000);
    expect(cx / cy).toBeCloseTo(2, 1);
    const media = entries.filter(entry => entry.name.startsWith('word/media/') && entry.bytes.length);
    expect(media).toHaveLength(1);
    const png = await sharp(media[0].bytes).metadata();
    expect(png.format).toBe('png');
    expect(png.width! / png.height!).toBeCloseTo(2, 1);
    const { data, info } = await sharp(media[0].bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const hasRedCurve = data.some((red, i) => i % info.channels === 0 && red > 140 && red > 2 * data[i + 1] && red > 2 * data[i + 2]);
    expect(hasRedCurve).toBe(true);
  });

  it('强制 OCR 按识别行的位置插入示意图，也保留占满整页的原图', async () => {
    const lines = [
      { text: '1. Compare the chart below.', x: 50, y: 100, width: 230, height: 16, fontSize: 16 },
      { text: '2. Explain the result.', x: 50, y: 670, width: 180, height: 16, fontSize: 16 },
    ];
    vi.mocked(createOcrSession).mockResolvedValue({
      recognize: async () => ({ text: lines.map(line => line.text).join('\n'), lines }), close: async () => {},
    });
    const options = parseDocumentOptions({ mode: 'ocr' });
    for (const fullPage of [false, true]) {
      const result = await convertDocument(await illustrationPdf(fullPage), options, '', signal, () => {});
      const { paragraphs } = wordContent(result.bytes);
      expect(paragraphs.some(p => p.text.includes('Compare the chart'))).toBe(true);
      const drawings = paragraphs.filter(p => p.xml.includes('<w:drawing>'));
      expect(drawings).toHaveLength(1);
      if (!fullPage) {
        const index = paragraphs.indexOf(drawings[0]);
        expect(index).toBeGreaterThanOrEqual(paragraphs.findIndex(p => p.text.startsWith('1.')));
        expect(index).toBeLessThan(paragraphs.findIndex(p => p.text.startsWith('2.')));
      }
    }
  });

  it('仅提取模式跳过扫描图，导出 UTF-8 纯文本', async () => {
    const options = parseDocumentOptions({ format: 'txt', mode: 'extract' });
    const result = await convertDocument(mixed, options, '', signal, () => {});
    expect(result.bytes.toString()).toContain(firstLine);
    expect(result.bytes.toString()).toContain(thirdLine);
    expect(result.bytes.toString()).not.toContain('SCAN');
    expect(createOcrSession).not.toHaveBeenCalled();
  });

  it('自动模式只渲染扫描页，输出按原页顺序排列', async () => {
    const events: DocumentProgress[] = [];
    const close = vi.fn(async () => {});
    const recognize = vi.fn(async (png: Buffer) => {
      const { width, height } = await sharp(png).metadata();
      expect(width).toBeGreaterThanOrEqual(900);
      expect(height).toBeGreaterThanOrEqual(1200);
      const { channels } = await sharp(png).stats();
      expect(channels[0].min).toBeLessThan(100);
      return '扫描合同\n第二行';
    });
    vi.mocked(createOcrSession).mockImplementation(async (language, _dir, _signal, progress) => {
      expect(language).toBe('chi_sim+eng');
      progress('models', 0);
      return { recognize, close };
    });
    const result = await convertDocument(mixed, parseDocumentOptions({ format: 'txt' }), '', signal,
      state => events.push(state));
    expect(result.bytes.toString()).toMatch(/Native contract[\s\S]*扫描合同[\s\S]*第二行[\s\S]*Native appendix/);
    expect(result.summary).toEqual({ totalPages: 3, extractedPages: 2, ocrPages: 1 });
    expect(events).toContainEqual(expect.objectContaining({ currentPage: 2, method: 'ocr', stage: 'model', totalPages: 3 }));
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledOnce();
  });

  it('强制 OCR 识别所有选中页，并复用英文识别会话', async () => {
    const recognize = vi.fn(async () => 'recognized');
    vi.mocked(createOcrSession).mockResolvedValue({ recognize, close: async () => {} });
    const options = parseDocumentOptions({ format: 'txt', mode: 'ocr', language: 'eng', range: '3,1' });
    const result = await convertDocument(mixed, options, '', signal, () => {});
    expect(result.summary).toEqual({ totalPages: 2, extractedPages: 0, ocrPages: 2 });
    expect(result.bytes.toString()).not.toContain(firstLine);
    expect(createOcrSession).toHaveBeenCalledOnce();
    expect(createOcrSession).toHaveBeenCalledWith('eng', '', signal, expect.any(Function));
    expect(recognize).toHaveBeenCalledTimes(2);
  });

  it('文字层仅有页码时自动触发 OCR；识别为空时仍保留原文字', async () => {
    const recognize = vi.fn(async () => '');
    vi.mocked(createOcrSession).mockResolvedValue({ recognize, close: async () => {} });
    const result = await convertDocument(await makePdf([1]), parseDocumentOptions({ format: 'txt' }), '', signal, () => {});
    expect(result.bytes.toString()).toBe('Page 1');
    expect(recognize).toHaveBeenCalledOnce();
    expect(result.summary).toMatchObject({ extractedPages: 0, ocrPages: 1 });
  });

  it('首次模型下载不完整时提示重试，不留下损坏的缓存', async () => {
    const { createOcrSession: loadModels } = await vi.importActual<typeof import('./ocr.js')>('./ocr.js');
    const dir = await mkdtemp(join(tmpdir(), 'localforge-model-test-'));
    const progress = vi.fn();
    const download = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('incomplete'));
    try {
      await expect(loadModels('eng', dir, signal, progress)).rejects.toThrow('无法下载或校验');
      expect(progress).toHaveBeenCalledWith('models', 0);
      expect(download).toHaveBeenCalledOnce();
      expect(await readdir(dir)).toEqual([]);
    } finally {
      download.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('PDF 工坊 HTTP 与 SQLite', () => {
  let instance: Awaited<ReturnType<typeof startServer>>;
  let directory: string;
  let origin: string;
  let original: Uint8Array;
  let second: Uint8Array;

  beforeAll(async () => {
    directory = await mkdtemp(fileURLToPath(new URL('./.pdf-test-', import.meta.url)));
    instance = await startServer({ port: 0, dataDir: directory });
    const address = instance.server.address();
    if (!address || typeof address === 'string') throw new Error('未获取测试端口');
    origin = `http://127.0.0.1:${address.port}`;
    original = await makePdf([1, 2, 3], [0, 90, 270]);
    second = await makePdf([4]);
  });

  afterAll(async () => {
    await instance?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  afterEach(async () => {
    await expect.poll(() => readdir(instance.storage.uploads)).toEqual([]);
  });

  function appendPdf(form: FormData, field: string, bytes: Uint8Array, name = '测试.pdf') {
    form.append(field, new Blob([Uint8Array.from(bytes).buffer], { type: 'application/pdf' }), name);
  }

  function send(operation: string, form: FormData) {
    return fetch(`${origin}/api/pdf/${operation}`, { method: 'POST', body: form });
  }

  async function submitDocument(bytes: Uint8Array, fields: Record<string, string> = {}) {
    const form = new FormData();
    appendPdf(form, 'file', bytes, '转换测试.pdf');
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    const response = await send('document/tasks', form);
    expect(response.status).toBe(202);
    return await response.json() as PdfDocumentTask;
  }

  async function eventsFor(id: string) {
    const response = await fetch(`${origin}/api/pdf/document/tasks/${id}/events`, { signal: AbortSignal.timeout(10_000) });
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
    return (await response.text()).split(/\r?\n/)
      .filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)) as PdfDocumentTask);
  }

  it.each([{ format: 'pdf' }, { mode: 'online' }, { language: 'unknown' }, { preservePageBreaks: 'sometimes' }])(
    '提交时拒绝无效转换选项 %o', async fields => {
      const form = new FormData();
      appendPdf(form, 'file', original);
      for (const [key, value] of Object.entries(fields)) form.set(key, value);
      expect((await send('document/tasks', form)).status).toBe(400);
    },
  );

  it('通过 SSE 完成转换并持久化，历史可重新下载，清理后不再提供下载', async () => {
    const task = await submitDocument(original, { mode: 'extract', format: 'txt', range: '3,1' });
    const events = await eventsFor(task.id);
    const state = events.at(-1)!;
    expect(state).toMatchObject({ status: 'success', processedPages: 2, totalPages: 2, extractedPages: 2, ocrPages: 0, progress: 100 });
    expect(instance.db.getTask(task.id)).toMatchObject({
      module: 'pdf', status: 'success', inputSize: original.length, outputSize: expect.any(Number),
      durationMs: expect.any(Number), params: { operation: 'document', range: '3,1' },
    });
    const download = await fetch(new URL(state.downloadUrl!, origin));
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toContain('.txt');
    expect(await download.text()).toMatch(/Page 3[\s\S]+Page 1/);
    const cleaned = await fetch(origin + '/api/history/cache/clear', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true, mode: 'all' }),
    });
    expect(cleaned.ok).toBe(true);
    expect((await fetch(new URL(state.downloadUrl!, origin))).status).toBe(404);
    const snapshot = await fetch(`${origin}/api/pdf/document/tasks/${task.id}`).then(r => r.json());
    expect(snapshot).toMatchObject({ status: 'success', downloadUrl: null });
  });

  it.each(['0', '4', '3-1', '1,,2'])('无效转换范围 %s 记为失败并清理缓存', async range => {
    const task = await submitDocument(original, { range });
    expect((await eventsFor(task.id)).at(-1)).toMatchObject({ status: 'failed', downloadUrl: null, message: expect.stringContaining('页') });
    expect(instance.db.getTask(task.id)).toMatchObject({ status: 'failed', outputPath: null });
  });

  it('活动 OCR 和排队任务均可取消，SSE 发布终态并清除临时文件', async () => {
    const prior = await readdir(instance.storage.outputs);
    const close = vi.fn(async () => {});
    const recognize = vi.fn();
    vi.mocked(createOcrSession).mockImplementation(async (_language, _dir, signal, progress) => {
      recognize.mockImplementation(() => new Promise<string>((_resolve, reject) => {
        progress('recognizing', 0.25);
        signal.throwIfAborted();
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
      return { recognize, close };
    });
    const task = await submitDocument(await mixedDocument());
    const events = eventsFor(task.id);
    try {
      await expect.poll(() => recognize.mock.calls.length, { timeout: 5000 }).toBe(1);
      const queued = await submitDocument(original);
      for (const { id } of [queued, task]) {
        const cancel = await fetch(`${origin}/api/pdf/document/tasks/${id}`, { method: 'DELETE' });
        expect(await cancel.json()).toMatchObject({ id, status: 'cancelled', downloadUrl: null });
        expect(instance.db.getTask(id)).toMatchObject({ module: 'pdf', status: 'cancelled', outputPath: null });
      }
      const snapshots = await events;
      expect(snapshots).toContainEqual(expect.objectContaining({ status: 'running', currentPage: 2, totalPages: 3, processedPages: 1, method: 'ocr' }));
      expect(snapshots.at(-1)?.status).toBe('cancelled');
      expect(close).toHaveBeenCalledOnce();
      expect(await readdir(instance.storage.outputs)).toEqual(prior);
    } finally {
      await fetch(`${origin}/api/pdf/document/tasks/${task.id}`, { method: 'DELETE' });
      await events;
      vi.mocked(createOcrSession).mockReset();
    }
  });

  it('上传文件后返回真实页数及方向', async () => {
    const form = new FormData();
    appendPdf(form, 'file', original);
    const response = await send('inspect', form);
    expect(response.ok).toBe(true);
    expect(await response.json()).toMatchObject({ pageCount: 3, rotations: [0, 90, 270] });
  });

  it.each(['merge', 'extract', 'edit', 'split'] as const)('%s 导出可下载，并写入成功任务', async operation => {
    const form = new FormData();
    let inputSize = original.length;
    if (operation === 'merge') {
      appendPdf(form, 'files', second, '附录.pdf');
      appendPdf(form, 'files', original);
      inputSize += second.length;
    } else {
      appendPdf(form, 'file', original);
    }
    if (operation === 'extract') form.append('range', '3,1');
    if (operation === 'edit') {
      form.append('rotations', JSON.stringify({ 3: 180 }));
      form.append('deletedPages', JSON.stringify([2]));
    }
    const result = await send(operation, form);
    expect(result.ok).toBe(true);
    const { taskId, filename, downloadUrl, outputSize } = await result.json();
    expect(filename).toMatch(operation === 'split' ? /\.zip$/i : /\.pdf$/i);
    const task = instance.db.getTask(taskId);
    expect(task).toMatchObject({
      module: 'pdf', status: 'success', filename, inputSize, outputSize, outputPath: expect.any(String),
      params: { operation, files: operation === 'merge' ? ['附录.pdf', '测试.pdf'] : ['测试.pdf'] },
    });
    expect(task?.durationMs).toBeGreaterThanOrEqual(0);
    const download = await fetch(new URL(downloadUrl, origin));
    expect(download.ok).toBe(true);
    const disposition = download.headers.get('content-disposition') ?? '';
    expect(disposition).toMatch(/^attachment;/i);
    const encodedName = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? '';
    expect(decodeURIComponent(encodedName)).toBe(filename);
    expect(filename).toContain(operation === 'merge' ? '附录' : '测试');
    const bytes = new Uint8Array(await download.arrayBuffer());
    expect(bytes.length).toBe(outputSize);
    if (operation === 'split') {
      const entries = readZipEntries(bytes);
      expect(await Promise.all(entries.map(entry => readPages(entry.bytes)))).toEqual([
        [['Page 1', 0]], [['Page 2', 90]], [['Page 3', 270]],
      ]);
    } else {
      const pages = {
        merge: [['Page 4', 0], ['Page 1', 0], ['Page 2', 90], ['Page 3', 270]],
        extract: [['Page 3', 270], ['Page 1', 0]],
        edit: [['Page 1', 0], ['Page 3', 90]],
      };
      expect(await readPages(bytes)).toEqual(pages[operation]);
    }
  });

  it('同名文件并行导出后，各自的下载内容和历史记录保持独立', async () => {
    const outputs = await Promise.all([original, second].map(async bytes => {
      const form = new FormData();
      appendPdf(form, 'file', bytes, '同名文稿.pdf');
      form.append('range', '1');
      const response = await send('extract', form);
      expect(response.ok).toBe(true);
      return response.json();
    }));
    const [firstTask, secondTask] = outputs.map(result => instance.db.getTask(result.taskId));
    expect(firstTask).toMatchObject({ status: 'success', inputSize: original.length });
    expect(secondTask).toMatchObject({ status: 'success', inputSize: second.length });
    expect(firstTask?.id).not.toBe(secondTask?.id);
    expect(firstTask?.outputPath).not.toBe(secondTask?.outputPath);
    const pages = await Promise.all(outputs.map(async result => {
      const response = await fetch(new URL(result.downloadUrl, origin));
      expect(response.ok).toBe(true);
      return readPages(new Uint8Array(await response.arrayBuffer()));
    }));
    expect(pages).toEqual([[['Page 1', 0]], [['Page 4', 0]]]);
  });

  const invalidRequests: { name: string; operation: string; fields: Record<string, string> }[] = [
    { name: '越界提取', operation: 'extract', fields: { range: '1-4' } },
    { name: '损坏旋转参数', operation: 'edit', fields: { rotations: '{' } },
    { name: '删除列表非数组', operation: 'edit', fields: { deletedPages: '{}' } },
    { name: '删除全部页', operation: 'edit', fields: { deletedPages: '[3,1,2]' } },
    { name: '单文件合并', operation: 'merge', fields: {} },
  ];

  it.each(invalidRequests)('$name 返回错误并写入失败历史', async ({ name, operation, fields }) => {
    const form = new FormData();
    const filename = name + '.pdf';
    appendPdf(form, operation === 'merge' ? 'files' : 'file', original, filename);
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    const response = await send(operation, form);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect((await response.json()).error.message).toEqual(expect.any(String));
    const failed = instance.db.listTasks({ module: 'pdf', status: 'failed', search: name });
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      params: { operation, files: [filename] }, inputSize: original.length, outputPath: null, outputSize: null,
    });
    expect(failed[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('拆分损坏的 PDF 后清除未完成的 ZIP', async () => {
    const priorFiles = (await readdir(instance.storage.outputs)).sort();
    const form = new FormData();
    appendPdf(form, 'file', Buffer.from('invalid document'), '损坏文档.pdf');
    const response = await send('split', form);
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain('PDF');
    expect((await readdir(instance.storage.outputs)).sort()).toEqual(priorFiles);
    expect(instance.db.listTasks({ module: 'pdf', search: '损坏文档' })).toMatchObject([
      { status: 'failed', outputPath: null, outputSize: null },
    ]);
  });

  it('不存在的任务和其他模块的成功任务都返回 404', async () => {
    const other = instance.db.createTask({ module: 'image', filename: '其他工坊.png' });
    const file = other.id + '.png';
    await writeFile(join(instance.storage.outputs, file), 'other workspace output');
    instance.db.updateTask(other.id, { status: 'success', outputPath: 'outputs/' + file });
    for (const id of [randomUUID(), other.id]) {
      const response = await fetch(`${origin}/api/pdf/download/${id}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
  });
});
