import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { Document, ImageRun, Packer, Paragraph } from 'docx';
import { paragraphsFromLayout, paragraphsFromText, type PageBox, type PageText, type TextParagraph } from './document-layout.js';
import { parseRange, PdfInputError } from './operations.js';
import { createOcrSession, type OcrSessionFactory } from './ocr.js';

export type DocumentOptions = {
  format: 'docx' | 'txt';
  mode: 'auto' | 'ocr' | 'extract';
  language: 'chi_sim+eng' | 'eng';
  range: string;
  preservePageBreaks: boolean;
};

export type DocumentSummary = { totalPages: number; extractedPages: number; ocrPages: number };
export type DocumentProgress = DocumentSummary & {
  stage: 'reading' | 'extracting' | 'rendering' | 'model' | 'recognizing' | 'writing';
  method: 'extract' | 'ocr' | null;
  currentPage: number | null;
  processedPages: number;
  progress: number;
  message: string;
};

export function parseDocumentOptions(fields: Record<string, unknown>): DocumentOptions {
  const { format = 'docx', mode = 'auto', language = 'chi_sim+eng', range = '', preservePageBreaks = true } = fields;
  if (format !== 'docx' && format !== 'txt') throw new PdfInputError('请选择 Word 或纯文本格式。');
  if (mode !== 'auto' && mode !== 'ocr' && mode !== 'extract') throw new PdfInputError('识别模式无效。');
  if (language !== 'chi_sim+eng' && language !== 'eng') throw new PdfInputError('OCR 语言无效。');
  if (typeof range !== 'string') throw new PdfInputError('请输入有效的页码范围。');
  if (typeof preservePageBreaks !== 'boolean' && preservePageBreaks !== 'true' && preservePageBreaks !== 'false') {
    throw new PdfInputError('保留分页符选项无效。');
  }
  return { format, mode, language, range: range.trim(), preservePageBreaks: preservePageBreaks === true || preservePageBreaks === 'true' };
}

type PageImage = PageBox & { png: Uint8Array; x: number; y: number; pixelWidth: number; pixelHeight: number };
type ConvertedPage = { paragraphs: TextParagraph[]; images: PageImage[] };

function wordPage({ paragraphs, images }: ConvertedPage, pageBreak: boolean) {
  const result: Paragraph[] = [];
  const sorted = images.sort((a, b) => a.y - b.y || a.x - b.x);
  let next = 0;
  function insertImage(image: PageImage) {
    // Convert displayed PDF points to CSS pixels (96 DPI), preserving the PNG's aspect ratio.
    const scale = Math.min(image.width * 96 / 72 / image.pixelWidth, 520 / image.pixelWidth, 820 / image.pixelHeight);
    result.push(new Paragraph({
      pageBreakBefore: pageBreak && !result.length,
      children: [new ImageRun({ type: 'png', data: image.png, transformation: {
        width: Math.max(1, Math.round(image.pixelWidth * scale)), height: Math.max(1, Math.round(image.pixelHeight * scale)),
      } })],
    }));
  }
  for (const paragraph of paragraphs) {
    // A diagram whose top aligns with the first visual line belongs below that paragraph.
    while (next < sorted.length && sorted[next].y < paragraph.y - paragraph.lineHeight / 2) insertImage(sorted[next++]);
    result.push(new Paragraph({ text: paragraph.text, pageBreakBefore: pageBreak && !result.length }));
  }
  while (next < sorted.length) insertImage(sorted[next++]);
  if (!result.length) result.push(new Paragraph({ pageBreakBefore: pageBreak }));
  return result;
}

async function exportDocument(pages: ConvertedPage[], options: DocumentOptions) {
  if (options.format === 'txt') {
    return Buffer.from(pages.map(page => page.paragraphs.map(p => p.text).join('\n\n')).join('\n\n'), 'utf8');
  }
  const paragraphs = pages.flatMap((page, index) => wordPage(page, options.preservePageBreaks && index > 0));
  return Packer.toBuffer(new Document({
    styles: { default: { document: {
      run: { font: { ascii: 'Microsoft YaHei', hAnsi: 'Microsoft YaHei', eastAsia: '微软雅黑' }, size: 22 },
      paragraph: { spacing: { after: 100, line: 300 } },
    } } },
    sections: [{ children: paragraphs }],
  }));
}

export async function convertDocument(
  input: Uint8Array, options: DocumentOptions, modelsDir: string, signal: AbortSignal,
  onProgress: (state: DocumentProgress) => void, ocrFactory: OcrSessionFactory = createOcrSession,
) {
  signal.throwIfAborted();
  const summary: DocumentSummary = { totalPages: 0, extractedPages: 0, ocrPages: 0 };
  let currentPage: number | null = null;
  let method: DocumentProgress['method'] = null;
  let progress = 0;
  const report = (stage: DocumentProgress['stage'], message: string, pageFraction = 0) => {
    const processedPages = summary.extractedPages + summary.ocrPages;
    const percent = Math.floor((processedPages + pageFraction) * 97 / (summary.totalPages || 1));
    progress = Math.max(progress, Math.min(99, percent));
    onProgress({ ...summary, processedPages, currentPage, method, stage, message, progress });
  };
  report('reading', '正在读取 PDF');

  const thread = new Worker(new URL('./pdfium-worker.mjs', import.meta.url), { workerData: input, execArgv: [] });
  const stopped = new AbortController();
  const lifetime = AbortSignal.any([signal, stopped.signal]);
  thread.on('error', (error: Error) => stopped.abort(error));
  thread.once('exit', () => stopped.abort(new Error('PDF 解析引擎已退出。')));
  async function reply<T>(): Promise<T> {
    try {
      const [value] = await once(thread, 'message', { signal: lifetime });
      return value;
    } catch (error) {
      lifetime.throwIfAborted();
      throw error;
    }
  }

  let ocr: Awaited<ReturnType<OcrSessionFactory>> | undefined;
  try {
    const count = await reply<number>();
    const indices = options.range ? parseRange(options.range, count) : Array.from({ length: count }, (_, i) => i);
    summary.totalPages = indices.length;
    const pages: ConvertedPage[] = [];
    for (const index of indices) {
      lifetime.throwIfAborted();
      currentPage = index + 1;
      let paragraphs: TextParagraph[] = [];
      if (options.mode !== 'ocr') {
        method = 'extract';
        report('extracting', '正在提取第 ' + currentPage + ' 页的文字层');
        thread.postMessage({ action: 'text', index });
        paragraphs = paragraphsFromLayout(await reply<PageText>());
      }

      // Page numbers, stamps and scattered labels alone rarely describe a scanned page.
      const sparse = options.mode === 'auto' && (paragraphs.map(p => p.text).join('').match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 8;
      if (options.mode === 'ocr' || sparse) {
        method = 'ocr';
        report('rendering', '正在渲染第 ' + currentPage + ' 页');
        thread.postMessage({ action: 'render', index });
        const rendered = await reply<PageBox & { png: Uint8Array }>();
        lifetime.throwIfAborted();
        ocr ??= await ocrFactory(options.language, modelsDir, signal, (stage, fraction) => {
          if (signal.aborted) return;
          if (stage === 'models') report('model', '正在初始化/下载离线识别模型（仅首次需要）', 0.1);
          else if (stage === 'initializing') report('model', '正在加载本地离线识别模型', 0.15);
          else report('recognizing', '正在识别第 ' + currentPage + ' 页', 0.2 + Math.min(1, Math.max(0, fraction)) * 0.75);
        });
        lifetime.throwIfAborted();
        report('recognizing', '正在识别第 ' + currentPage + ' 页', 0.2);
        const recognized = await ocr.recognize(Buffer.from(rendered.png), { width: rendered.width, height: rendered.height });
        const recognizedParagraphs = typeof recognized !== 'string' && recognized.lines.length
          ? paragraphsFromLayout({ width: rendered.width, height: rendered.height, lines: recognized.lines })
          : paragraphsFromText(typeof recognized === 'string' ? recognized : recognized.text, rendered.height);
        if (recognizedParagraphs.length) paragraphs = recognizedParagraphs;
        summary.ocrPages++;
      } else {
        summary.extractedPages++;
      }
      let images: PageImage[] = [];
      if (options.format === 'docx') {
        lifetime.throwIfAborted();
        thread.postMessage({ action: 'images', index });
        images = await reply<PageImage[]>();
      }
      pages.push({ paragraphs, images });
      report(method === 'ocr' ? 'recognizing' : 'extracting', '已处理第 ' + currentPage + ' 页');
    }
    lifetime.throwIfAborted();
    currentPage = null;
    method = null;
    report('writing', '正在生成' + (options.format === 'docx' ? ' Word 文档' : '纯文本'));
    const bytes = await exportDocument(pages, options);
    lifetime.throwIfAborted();
    return { bytes, summary };
  } finally {
    await Promise.all([thread.terminate(), ocr?.close()]);
  }
}
