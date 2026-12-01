import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import cors from 'cors';
import { openTaskDatabase } from './db.js';
import { createStorage } from './storage.js';
import type { Services } from './context.js';
import type { HealthResponse, ApiError } from './contracts.js';
import imageRouter from './modules/image/router.js';
import pdfRouter from './modules/pdf/router.js';
import { documentTasks } from './modules/pdf/document-tasks.js';
import mediaRouter from './modules/media/router.js';
import historyRouter from './modules/history/router.js';

const defaultClientDist = fileURLToPath(new URL('../../client/dist/', import.meta.url));

export function createApp(services: Services, clientDist = defaultClientDist) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/ }));
  app.use(express.json({ limit: '1mb' }));
  app.use((_req, res, next) => {
    res.locals.services = services;
    next();
  });

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' } satisfies HealthResponse));
  app.use('/api/image', imageRouter);
  app.use('/api/pdf', pdfRouter);
  app.use('/api/media', mediaRouter);
  app.use('/api/history', historyRouter);

  const notFound: RequestHandler = (_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: '此接口尚未注册。' } } satisfies ApiError);
  };
  app.use('/api', notFound);

  const clientEntry = resolve(clientDist, 'index.html');
  if (existsSync(clientEntry)) {
    app.use(express.static(clientDist));
    app.get(/.*/, (_req, res) => res.sendFile(clientEntry));
  }
  app.use(notFound);
  const handleError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number(err?.status);
    if (status >= 400 && status < 500) {
      res.status(status).json({ error: { code: 'INVALID_REQUEST', message: '请求格式有误或内容过大。' } } satisfies ApiError);
      return;
    }
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: '本地服务处理请求时出错。' } } satisfies ApiError);
  };
  app.use(handleError);
  return app;
}

export async function startServer(options: { port?: number; dataDir?: string; clientDist?: string } = {}) {
  const port = options.port ?? Number(process.env.LOCALFORGE_API_PORT ?? 4317);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('LOCALFORGE_API_PORT 必须是有效的 TCP 端口号。');
  }
  const storage = await createStorage(options.dataDir);
  const db = await openTaskDatabase(storage.database);
  const services = { storage, db };
  const app = createApp(services, options.clientDist);
  const server = createServer(app);
  try {
    await documentTasks(services);
    await new Promise<void>((ready, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        ready();
      });
    });
  } catch (err) {
    await db.close();
    throw err;
  }
  async function close() {
    try {
      await Promise.all([
        new Promise<void>((done, reject) => server.close(err => err ? reject(err) : done())),
        documentTasks(services).then(tasks => tasks.stop()),
      ]);
    } finally {
      await db.close();
    }
  }
  return { server, storage, db, close };
}

function openBrowser(url: string): void {
  const command = process.platform === 'win32' ? 'rundll32.exe'
    : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  const opener = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  const warn = () => console.warn(`请在浏览器中打开 ${url}`);
  opener.once('error', warn);
  opener.once('exit', code => { if (code) warn(); });
  opener.unref();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startServer().then(({ server, close }) => {
    const address = server.address();
    if (address && typeof address === 'object') {
      const url = `http://127.0.0.1:${address.port}`;
      console.log(`LocalForge  ${url}`);
      if (process.env.LOCALFORGE_OPEN === '1' && process.env.npm_lifecycle_event !== 'dev') {
        openBrowser(url);
      }
    }
    let stopping = false;
    const shutdown = () => {
      if (stopping) return;
      stopping = true;
      close().catch(err => { console.error(err); process.exitCode = 1; });
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  }).catch(err => {
    console.error('LocalForge 启动失败。', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
