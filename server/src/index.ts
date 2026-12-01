import { spawn } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { existsSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import cors from 'cors';
import { ServiceStoppingError, stopTaskManagers, type Services } from './context.js';
import type { HealthResponse, ApiError } from './contracts.js';

const defaultClientDist = fileURLToPath(new URL('../../client/dist/', import.meta.url));
const require = createRequire(import.meta.url);
const localCors = cors({ origin: /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/ });
const healthBody = JSON.stringify({ status: 'ok' } satisfies HealthResponse);

function sendHealth(res: ServerResponse) {
  res.setHeader('X-LocalForge-Service', 'LocalForge');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(healthBody));
  res.end(healthBody);
}

function lazyRouter(services: Services | Promise<Services>, load: () => Promise<{ default: RequestHandler }>): RequestHandler {
  let ready: ReturnType<typeof load> | undefined;
  return async (req, res, next) => {
    ready ??= load().catch(error => {
      ready = undefined;
      throw error;
    });
    const [{ default: router }, context] = await Promise.all([ready, services]);
    res.locals.services = context;
    return router(req, res, next);
  };
}

export function createApp(services: Services | Promise<Services>, clientDist = defaultClientDist) {
  const express = require('express') as typeof import('express');
  const app = express();
  app.disable('x-powered-by');
  app.use(localCors);
  app.use(express.json({ limit: '1mb' }));
  app.get('/api/health', async (_req, res) => {
    await services;
    sendHealth(res);
  });
  app.use('/api/image', lazyRouter(services, () => import('./modules/image/router.js')));
  app.use('/api/pdf', lazyRouter(services, () => import('./modules/pdf/router.js')));
  app.use('/api/media', lazyRouter(services, () => import('./modules/media/router.js')));
  app.use('/api/history', lazyRouter(services, () => import('./modules/history/router.js')));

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
    if (err instanceof ServiceStoppingError) {
      res.status(503).json({ error: { code: 'SERVER_STOPPING', message: err.message } } satisfies ApiError);
      return;
    }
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

async function openServices(dataDir?: string): Promise<Services> {
  const [{ createStorage }, { openTaskDatabase }] = await Promise.all([import('./storage.js'), import('./db.js')]);
  const storage = await createStorage(dataDir);
  const db = await openTaskDatabase(storage.database);
  return { storage, db };
}

export async function startServer(options: { port?: number; dataDir?: string; clientDist?: string } = {}) {
  const port = options.port ?? Number(process.env.LOCALFORGE_API_PORT ?? 4317);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('LOCALFORGE_API_PORT 必须是有效的 TCP 端口号。');
  }
  const services = openServices(options.dataDir);
  let app: ReturnType<typeof createApp> | undefined;
  const server = createServer((req, res) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && /^\/api\/health\/?(?:\?|$)/i.test(req.url ?? '') &&
        !req.headers['transfer-encoding'] && !Number(req.headers['content-length'])) {
      // Readiness includes the database writer lock. A simple probe needs no workbench or Express application.
      localCors(req, res, () => {
        void services.then(() => sendHealth(res), () => {
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: { code: 'STARTUP_FAILED', message: '本地数据服务初始化失败。' } } satisfies ApiError));
        });
      });
      return;
    }
    app ??= createApp(services, options.clientDist);
    app(req, res);
  });
  const listening = new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      ready();
    });
  });
  const closeServer = () => new Promise<void>((done, reject) => server.close(err => err ? reject(err) : done()));
  const [bound, initialized] = await Promise.allSettled([listening, services]);
  if (initialized.status === 'rejected') {
    if (bound.status === 'fulfilled') await closeServer();
    throw initialized.reason;
  }
  const { storage, db } = initialized.value;
  if (bound.status === 'rejected') {
    await db.close();
    throw bound.reason;
  }
  async function shutdown() {
    try {
      const results = await Promise.allSettled([
        closeServer(),
        stopTaskManagers(db),
      ]);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    } finally {
      await db.close();
    }
  }
  let closing: Promise<void> | undefined;
  const close = () => closing ??= shutdown();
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
  startServer().then(async ({ server, close }) => {
    const address = server.address();
    let closeControl: (() => void) | undefined;
    let stopping: Promise<void> | undefined;
    function shutdown() {
      if (!stopping) {
        closeControl?.();
        stopping = close().catch(error => {
          console.error(error);
          process.exitCode = 1;
          throw error;
        });
      }
      return stopping;
    }
    const onSignal = () => { void shutdown().catch(() => {}); };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    if (address && typeof address === 'object') {
      if (process.platform === 'win32') {
        try {
          const { listenForStop } = await import('./windows-control.js');
          closeControl = await listenForStop(address.port, shutdown);
          if (stopping) { closeControl(); return; }
        } catch (error) {
          await shutdown();
          throw error;
        }
      }
      const url = `http://127.0.0.1:${address.port}`;
      console.log(`LocalForge  ${url}`);
      channel('localforge-ready').publish(address.port);
      if (process.env.LOCALFORGE_OPEN === '1' && process.env.npm_lifecycle_event !== 'dev') {
        openBrowser(url);
      }
    }
  }).catch(err => {
    channel('localforge-start-error').publish(err);
    console.error('LocalForge 启动失败。', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
