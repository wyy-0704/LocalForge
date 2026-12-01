import { mkdir, open, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import archiver from 'archiver';
import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import type { Services } from '../../context.js';
import type { ApiError } from '../../contracts.js';
import { ImageInputError, parseOptions, processImage, type ImageOptions } from './pipeline.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: { fileSize: 64 * 1024 * 1024, files: 1, fields: 1, parts: 2, fieldSize: 8192, fieldNestingDepth: 0 },
}).single('file');

function errorBody(code: string, message: string): ApiError {
  return { error: { code, message } };
}

const receiveImage: RequestHandler = (req, res, next) => {
  upload(req, res, error => {
    if (!error) return next();
    const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
    res.status(tooLarge ? 413 : 400).json(errorBody('INVALID_UPLOAD', tooLarge
      ? '单张图片不能超过 64 MiB。' : '上传内容无效，请重新选择图片。'));
  });
};

function readOptions(field: unknown): ImageOptions {
  if (field === undefined) return parseOptions({});
  if (typeof field !== 'string') throw new ImageInputError('处理参数必须是 JSON 对象。');
  let value: unknown;
  try {
    value = JSON.parse(field);
  } catch {
    throw new ImageInputError('处理参数不是有效的 JSON。');
  }
  return parseOptions(value);
}

function exportName(original: string, extension: string): string {
  let stem = basename(original, extname(original))
    .normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').replace(/^[ .]+|[ .]+$/g, '') || 'image';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(stem)) stem = '_' + stem;
  return stem + extension;
}

router.post('/process', receiveImage, async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json(errorBody('MISSING_IMAGE', '请选择一张图片。'));
    return;
  }
  const { db, storage } = res.locals.services;
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const filename = basename(file.originalname).trim() || 'image';
  const source = { module: 'image' as const, filename, inputSize: file.size };
  let options: ImageOptions;
  try {
    options = readOptions(req.body?.options);
  } catch (error) {
    if (!(error instanceof ImageInputError)) throw error;
    db.createTask({ ...source, status: 'failed' });
    res.status(400).json(errorBody('INVALID_OPTIONS', error.message));
    return;
  }

  const task = db.createTask({ ...source, params: { ...options }, status: 'running' });
  const directory = join(storage.outputs, 'image');
  const outputPath = join(directory, task.id + '.' + options.format);
  let createdOutput = false;
  let result;
  try {
    result = await processImage(file.buffer, options);
    await mkdir(directory, { recursive: true });
    // The result becomes downloadable only after its success record commits.
    const handle = await open(outputPath, 'wx');
    createdOutput = true;
    try {
      await handle.writeFile(result.data);
    } finally {
      await handle.close();
    }
    db.updateTask(task.id, { status: 'success', durationMs: elapsed(), outputPath, outputSize: result.data.length });
  } catch (error) {
    try {
      if (createdOutput) await rm(outputPath, { force: true });
    } finally {
      db.updateTask(task.id, { status: 'failed', durationMs: elapsed() });
    }
    if (!(error instanceof ImageInputError)) throw error;
    res.status(422).json(errorBody('INVALID_IMAGE', error.message));
    return;
  }
  const resource = req.baseUrl + '/results/' + task.id;
  res.status(201).json({
    id: task.id, filename, outputName: exportName(filename, '.' + options.format),
    width: result.width, height: result.height, inputSize: file.size, outputSize: result.data.length,
    previewUrl: resource + '/preview', downloadUrl: resource + '/download',
  });
});

async function findResult({ db, storage }: Services, id: string) {
  const task = db.getTask(id);
  if (task?.module !== 'image' || task.status !== 'success' || !task.outputPath) return;
  const extension = extname(task.outputPath);
  if (!['.jpg', '.png', '.webp', '.avif'].includes(extension)) return;
  const path = join(storage.outputs, 'image', id + extension);
  if (task.outputPath !== path) return;
  try {
    const stats = await stat(path);
    if (stats.isFile()) return { path, name: exportName(task.filename, extension), stats };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

const missingResult = errorBody('IMAGE_NOT_FOUND', '图片处理结果不存在或文件已被移走。');

router.get(['/results/:id/preview', '/results/:id/download'], async (req, res) => {
  const file = await findResult(res.locals.services, req.params.id as string);
  if (!file) {
    res.status(404).json(missingResult);
    return;
  }
  // The user may keep the data directory under a hidden folder.
  const options = { dotfiles: 'allow' as const };
  if (req.path.endsWith('/download')) res.download(file.path, file.name, options);
  else res.sendFile(file.path, options);
});

// ZIP entries must also stay distinct on case-insensitive filesystems.
function uniqueName(name: string, used: Set<string>): string {
  const extension = extname(name);
  const stem = basename(name, extension);
  let candidate = name;
  for (let suffix = 2; used.has(candidate.toLowerCase()); suffix++) {
    candidate = stem + ' (' + suffix + ')' + extension;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

router.post('/zip', async (req, res) => {
  const ids: unknown = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === 'string' && id.length > 0)) {
    res.status(400).json(errorBody('INVALID_SELECTION', '请选择要打包的图片。'));
    return;
  }
  const files = [];
  for (const id of new Set<string>(ids)) {
    const file = await findResult(res.locals.services, id);
    if (!file) {
      res.status(404).json(missingResult);
      return;
    }
    files.push(file);
  }
  const archive = archiver('zip', { store: true });
  const used = new Set<string>();
  for (const file of files) archive.file(file.path, { name: uniqueName(file.name, used), stats: file.stats });
  res.attachment('images.zip');
  archive.on('warning', error => archive.destroy(error));
  try {
    await Promise.all([pipeline(archive, res), archive.finalize()]);
  } finally {
    archive.abort();
  }
});

export default router;
