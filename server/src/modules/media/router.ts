import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { basename, extname, parse, win32 } from 'node:path';
import { Router, type ErrorRequestHandler, type Request, type Response } from 'express';
import multer from 'multer';
import { streamTaskEvents } from '../../task-events.js';
import { detectEnvironment } from './engine.js';
import { MediaError, parseOptions } from './options.js';
import { mediaTasks, type MediaSnapshot } from './tasks.js';

const router = Router();
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, done) => {
      const services = req.res!.locals.services;
      mediaTasks(services).then(tasks => done(null, tasks.uploads), err => done(err, ''));
    },
    filename: (_req, _file, done) => done(null, 'upload-' + randomUUID()),
  }),
  defParamCharset: 'utf8',
  limits: { files: 1, fields: 5, fieldSize: 128, fieldNameSize: 32, fieldNestingDepth: 0 },
}).single('file');

function receiveFile(req: Request, res: Response) {
  return new Promise<void>((done, reject) => {
    upload(req, res, error => {
      if (!error) return done();
      if (error instanceof multer.MulterError) {
        return reject(new MediaError(400, error.code, '请上传一个文件，并检查表单字段。'));
      }
      if (error instanceof Error && /boundary|multipart|end of form|part header/i.test(error.message)) {
        return reject(new MediaError(400, 'INVALID_UPLOAD', '上传内容不完整，请重新选择文件。'));
      }
      reject(error);
    });
  });
}

router.get('/environment', async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await detectEnvironment());
});

router.post('/tasks', async (req, res) => {
  const environment = await detectEnvironment();
  if (!environment.available) throw new MediaError(503, 'ENCODER_UNAVAILABLE', environment.message);
  if (!req.is('multipart/form-data')) throw new MediaError(400, 'INVALID_UPLOAD', '请选择要处理的本地文件。');
  await receiveFile(req, res);
  const file = req.file;
  if (!file) throw new MediaError(400, 'FILE_REQUIRED', '请选择要处理的本地文件。');
  let state: MediaSnapshot;
  try {
    if (file.size === 0) throw new MediaError(400, 'EMPTY_FILE', '所选文件为空。');
    const options = parseOptions(req.body);
    const filename = win32.basename(file.originalname).replace(/[\u0000-\u001f\u007f]/g, '').trim() || '媒体文件';
    const tasks = await mediaTasks(res.locals.services);
    state = tasks.submit(file, filename, options);
  } catch (error) {
    await rm(file.path, { force: true });
    throw error;
  }
  res.status(202).location('/api/media/tasks/' + state.id).json(state);
});

router.get('/tasks', async (_req, res) => {
  const tasks = await mediaTasks(res.locals.services);
  res.set('Cache-Control', 'no-store').json({ tasks: await tasks.list() });
});

router.get('/tasks/:id', async (req, res) => {
  const tasks = await mediaTasks(res.locals.services);
  res.set('Cache-Control', 'no-store').json(await tasks.get(req.params.id));
});

router.delete('/tasks/:id', async (req, res) => {
  const tasks = await mediaTasks(res.locals.services);
  res.json(await tasks.cancel(req.params.id));
});

router.get('/tasks/:id/events', async (req, res) => {
  const tasks = await mediaTasks(res.locals.services);
  // For a live job, attach and send its first snapshot in the same event-loop turn.
  const state = tasks.live(req.params.id) ?? await tasks.get(req.params.id);
  streamTaskEvents(res, state, listener => tasks.subscribe(state.id, listener));
});

router.get('/tasks/:id/download', async (req, res, next) => {
  const tasks = await mediaTasks(res.locals.services);
  const task = tasks.record(req.params.id);
  if (task.status !== 'success' || !task.outputPath) {
    throw new MediaError(409, 'OUTPUT_NOT_READY', '此任务还没有可下载的结果。');
  }
  const output = await tasks.outputFile(task);
  const missing = new MediaError(404, 'OUTPUT_NOT_FOUND', '结果文件已不存在，请重新转码。');
  if (!output) throw missing;
  res.download(basename(output), (parse(task.filename).name || '转码结果') + extname(output), { root: tasks.outputs }, error => {
    if (error) next((error as NodeJS.ErrnoException).code === 'ENOENT' ? missing : error);
  });
});

const onMediaError: ErrorRequestHandler = (err, _req, res, next) => {
  if (!(err instanceof MediaError) || res.headersSent) return next(err);
  res.status(err.status).json({ error: { code: err.code, message: err.message } });
};
router.use(onMediaError);
export default router;
