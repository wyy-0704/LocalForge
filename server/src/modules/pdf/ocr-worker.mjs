import { parentPort, workerData } from 'node:worker_threads';
import Tesseract from 'tesseract.js';

const worker = await Tesseract.createWorker(workerData.language, Tesseract.OEM.LSTM_ONLY, {
  langPath: workerData.modelDir,
  cacheMethod: 'none',
  gzip: false,
  logger(event) {
    if (event.status === 'recognizing text') workerData.progress.postMessage(event.progress);
  },
  errorHandler(error) { throw new Error(String(error)); },
});
await worker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.AUTO, user_defined_dpi: '200' });
parentPort.on('message', async ({ png, width, height }) => {
  const image = Buffer.from(png);
  // Use the actual PNG dimensions, including the renderer's cap on oversized pages.
  const sx = width / image.readUInt32BE(16);
  const sy = height / image.readUInt32BE(20);
  const { data } = await worker.recognize(image, {}, { text: true, blocks: true });
  const lines = (data.blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph =>
    paragraph.lines.map(({ bbox, text, rowAttributes, baseline }, index) => ({
      text, x: bbox.x0 * sx, y: bbox.y0 * sy, width: (bbox.x1 - bbox.x0) * sx,
      height: (bbox.y1 - bbox.y0) * sy, fontSize: (rowAttributes?.rowHeight || bbox.y1 - bbox.y0) * sy,
      baseline: baseline ? (baseline.y0 + baseline.y1) * sy / 2 : undefined, paragraphStart: index === 0,
    }))
  ));
  parentPort.postMessage({ text: data.text, lines });
});
parentPort.postMessage('ready');
