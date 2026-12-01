import { open, readFile, rm, stat, type FileHandle } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { Router, type ErrorRequestHandler, type Request, type Response } from 'express';
import multer from 'multer';
import type { ApiError, JsonValue, TaskParams, TaskRecord } from '../../contracts.js';
import { editPdf, extractPdf, inspectPdf, mergePdfs, PdfInputError, splitPdf } from './operations.js';
import documentRouter from './document-router.js';

const router = Router();
router.use('/document/tasks', documentRouter);
const labels = { merge: '合并', extract: '提取', split: '逐页拆分', edit: '整理' } as const;
type Operation = keyof typeof labels;
type Upload = Express.Multer.File;

async function withUploads<T>(
  req: Request, res: Response, multiple: boolean, process: (files: Upload[]) => Promise<T>,
): Promise<T> {
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, done) => done(null, res.locals.services.storage.uploads),
    }),
    defParamCharset: 'utf8',
    limits: { fields: 2, fieldNestingDepth: 0 },
  }).array(multiple ? 'files' : 'file', multiple ? undefined : 1);

  await new Promise<void>((resolve, reject) => upload(req, res, error => {
    if (!error) return resolve();
    if (error instanceof multer.MulterError || (error instanceof Error && !('code' in error))) {
      reject(new PdfInputError('上传格式有误，请重新选择 PDF 文件后再试。'));
    } else {
      reject(error);
    }
  }));
  const files = Array.isArray(req.files) ? req.files : [];
  try {
    return await process(files);
  } finally {
    await Promise.all(files.map(file => rm(file.path, { force: true })));
  }
}

function requireFile(files: Upload[]) {
  if (!files.length) throw new PdfInputError('请先选择一个 PDF 文件。');
  return files[0];
}

async function* readInOrder(files: Upload[]) {
  for (const file of files) yield await readFile(file.path);
}

function jsonField(value: unknown, fallback: JsonValue, label: string): JsonValue {
  if (value === undefined) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch { /* Report the field name below. */ }
  }
  throw new PdfInputError(label + '格式有误，请重新选择页面。');
}

async function writeOutput(operation: Operation, files: Upload[], params: TaskParams, output: FileHandle) {
  if (operation === 'merge') return output.writeFile(await mergePdfs(readInOrder(files)));
  const bytes = await readFile(requireFile(files).path);
  switch (operation) {
    case 'split': return splitPdf(bytes, output.createWriteStream());
    case 'extract': return output.writeFile(await extractPdf(bytes, typeof params.range === 'string' ? params.range : ''));
    case 'edit': return output.writeFile(await editPdf(bytes, params.rotations, params.deletedPages));
  }
}

router.post('/inspect', async (req, res) => {
  const info = await withUploads(req, res, false, async files =>
    inspectPdf(await readFile(requireFile(files).path)));
  res.json(info);
});

async function exportTask(operation: Operation, req: Request, res: Response) {
  const { db, storage } = res.locals.services;
  const started = performance.now();
  const durationMs = () => Math.round(performance.now() - started);
  const ext = operation === 'split' ? '.zip' : '.pdf';
  let filename = '文档-' + labels[operation] + ext;
  const params: TaskParams = { operation };
  let inputSize = 0;
  let task: TaskRecord | undefined;
  let outputFile: string | undefined;

  try {
    const { id, path } = await withUploads(req, res, operation === 'merge', async files => {
      const names = files.map(file => basename(file.originalname).replace(/[\x00-\x1f\x7f]/g, '').trim());
      const stem = names[0]?.replace(/\.pdf$/i, '') || '文档';
      filename = stem + '-' + labels[operation] + ext;
      inputSize = files.reduce((total, file) => total + file.size, 0);
      params.files = names;
      if (operation === 'extract') params.range = typeof req.body?.range === 'string' ? req.body.range : '';
      if (operation === 'edit') {
        params.rotations = jsonField(req.body?.rotations, {}, '旋转设置');
        params.deletedPages = jsonField(req.body?.deletedPages, [], '删除页码');
      }

      task = db.createTask({ module: 'pdf', filename, params, inputSize, status: 'running' });
      const path = join(storage.outputs, task.id + ext);
      const handle = await open(path, 'wx');
      outputFile = path;
      try {
        await writeOutput(operation, files, params, handle);
      } finally {
        await handle.close();
      }
      return { path, id: task.id };
    });

    const { size: outputSize } = await stat(path);
    const outputPath = relative(storage.root, path).split(sep).join('/');
    db.updateTask(id, { status: 'success', durationMs: durationMs(), outputSize, outputPath });
    return { taskId: id, filename, outputSize, downloadUrl: req.baseUrl + '/download/' + id };
  } catch (error) {
    try {
      task ??= db.createTask({ module: 'pdf', filename, params, inputSize, status: 'failed' });
      db.updateTask(task.id, { status: 'failed', durationMs: durationMs() });
    } finally {
      if (outputFile) await rm(outputFile, { force: true });
    }
    throw error;
  }
}

for (const op of ['merge', 'extract', 'split', 'edit'] as const) {
  router.post('/' + op, async (req, res) => {
    res.status(201).json(await exportTask(op, req, res));
  });
}

router.get('/download/:id', (req, res, next) => {
  const { db, storage } = res.locals.services;
  const task = db.getTask(req.params.id);
  const missing = () => res.status(404).json({
    error: { code: 'NOT_FOUND', message: '找不到这份导出文件。' },
  } satisfies ApiError);
  if (task?.module !== 'pdf' || task.status !== 'success' || !task.outputPath) {
    missing();
    return;
  }
  res.download(basename(task.outputPath), task.filename, { root: storage.outputs }, error => {
    if (!error) return;
    if (!res.headersSent && 'status' in error && error.status === 404) missing();
    else next(error);
  });
});

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent || !(error instanceof PdfInputError)) return next(error);
  res.status(400).json({ error: { code: 'INVALID_PDF_REQUEST', message: error.message } } satisfies ApiError);
};
router.use(handleError);

export default router;
