import { extname, win32 } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Router, type ErrorRequestHandler } from 'express';
import type { Services } from '../../context.js';
import type { ApiError, TaskFilter } from '../../contracts.js';
import { recoverPdfDocuments } from '../pdf/document-recovery.js';
import { clearCache, getCacheStats, openOutput } from './files.js';
import { deleteRecord, getRecord, hasActiveTasks, HistoryError, listRecords, withHistoryWrite } from './records.js';

const router = Router();

function choice<T extends string>(value: unknown, options: readonly T[], label: string): T | undefined {
  if (value === undefined || value === '') return undefined;
  const option = options.find(candidate => candidate === value);
  if (!option) throw new HistoryError(400, 'INVALID_FILTER', label + '筛选值无效。');
  return option;
}

function positiveInteger(value: unknown, fallback: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || Number(value) > max) {
    throw new HistoryError(400, 'INVALID_PAGE', '页码须为正整数，每页可显示 1 至 100 条记录。');
  }
  return Number(value);
}

router.use(async (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  await recoverPdfDocuments(res.locals.services);
  next();
});

router.get('/tasks', async (req, res) => {
  const { module, status, search, page, pageSize } = req.query;
  if (search !== undefined && typeof search !== 'string') {
    throw new HistoryError(400, 'INVALID_FILTER', '文件名搜索词须为文本。');
  }
  const filter: TaskFilter = {
    module: choice(module, ['image', 'pdf', 'media'] as const, '模块'),
    status: choice(status, ['success', 'failed', 'queued', 'running', 'cancelled'] as const, '状态'),
    search: search?.trim(),
  };
  const size = positiveInteger(pageSize, 20, 100);
  const number = positiveInteger(page, 1, Math.floor(Number.MAX_SAFE_INTEGER / size));
  res.json(await listRecords(res.locals.services, filter, number, size));
});

router.get('/tasks/:id/download', async (req, res) => {
  const { db, storage } = res.locals.services;
  const task = getRecord(db, req.params.id);
  const file = task.status === 'success' && await openOutput(storage, task.outputPath);
  if (!file) throw new HistoryError(404, 'OUTPUT_NOT_FOUND', '此任务的输出文件不存在或已被清理。');

  try {
    const stem = win32.parse(task.filename).name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').trim() || 'output';
    res.attachment(stem + extname(file.name));
    res.set('Content-Length', String(file.size));
    res.set('X-Content-Type-Options', 'nosniff');
    await pipeline(file.handle.createReadStream(), res);
  } finally {
    await file.handle.close();
  }
});

router.delete('/tasks/:id', async (req, res) => {
  const services: Services = res.locals.services;
  await withHistoryWrite(services.db, () => deleteRecord(services, req.params.id));
  res.sendStatus(204);
});

router.get('/cache', async (_req, res) => {
  res.json(await getCacheStats(res.locals.services.storage));
});

router.post('/cache/clear', async (req, res) => {
  const mode: unknown = req.body?.mode;
  if ((mode !== 'expired' && mode !== 'all') || req.body?.confirmed !== true) {
    throw new HistoryError(400, 'INVALID_CLEANUP', '请选择清理范围并确认清理。');
  }
  const { db, storage } = res.locals.services;
  res.json(await withHistoryWrite(db, async () => {
    if (mode === 'all' && hasActiveTasks(db)) {
      throw new HistoryError(409, 'TASK_ACTIVE', '仍有任务在使用缓存，请等任务结束后再清理全部缓存。');
    }
    return clearCache(storage, mode);
  }));
});

const handleHistoryError: ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof HistoryError) || res.headersSent) return next(error);
  res.status(error.status).json({ error: { code: error.code, message: error.message } } satisfies ApiError);
};
router.use(handleHistoryError);

export default router;
