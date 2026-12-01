import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { win32 } from 'node:path';
import { Router, type ErrorRequestHandler, type Request, type Response } from 'express';
import multer from 'multer';
import type { PdfDocumentTask } from '../../contracts.js';
import { streamTaskEvents } from '../../task-events.js';
import { HistoryError } from '../history/records.js';
import { documentTasks } from './document-tasks.js';
import { PdfInputError } from './operations.js';

const router = Router();
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, done) => done(null, req.res!.locals.services.storage.uploads),
    filename: (_req, _file, done) => done(null, 'pdf-document-' + randomUUID()),
  }),
  defParamCharset: 'utf8',
  limits: { files: 1, fields: 5, fieldNestingDepth: 0 },
}).single('file');

function receivePdf(req: Request, res: Response) {
  return new Promise<void>((done, reject) => upload(req, res, error => {
    if (!error) return done();
    if (error instanceof multer.MulterError || (error instanceof Error && !('code' in error))) {
      return reject(new PdfInputError('上传格式有误，请重新选择一个 PDF 文件。'));
    }
    reject(error);
  }));
}

router.post('/', async (req, res) => {
  const tasks = await documentTasks(res.locals.services);
  await receivePdf(req, res);
  const file = req.file;
  if (!file) throw new PdfInputError('请选择一个 PDF 文件。');
  let state: PdfDocumentTask;
  try {
    if (!file.size) throw new PdfInputError('所选 PDF 文件为空。');
    const { parseDocumentOptions } = await import('./document.js');
    const options = parseDocumentOptions(req.body);
    const source = win32.basename(file.originalname).replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').trim() || '文档.pdf';
    state = tasks.submit(file, source, options);
  } catch (error) {
    await rm(file.path, { force: true });
    throw error;
  }
  res.status(202).location(req.baseUrl + '/' + state.id).json(state);
});

router.get('/:id', async (req, res) => {
  const tasks = await documentTasks(res.locals.services);
  res.set('Cache-Control', 'no-store').json(await tasks.get(req.params.id));
});

router.get('/:id/events', async (req, res) => {
  const tasks = await documentTasks(res.locals.services);
  // Subscribe in the same turn as the active snapshot so a terminal event cannot be missed.
  const state = tasks.live(req.params.id) ?? await tasks.get(req.params.id);
  streamTaskEvents(res, state, listener => tasks.subscribe(state.id, listener));
});

router.delete('/:id', async (req, res) => {
  const tasks = await documentTasks(res.locals.services);
  res.json(await tasks.cancel(req.params.id));
});

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof HistoryError) || res.headersSent) return next(error);
  res.status(error.status).json({ error: { code: error.code, message: error.message } });
};
router.use(handleError);

export default router;
