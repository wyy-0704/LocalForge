import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../src/index.js';
import { ServiceStoppingError, taskManager } from '../src/context.js';

type LocalServer = Awaited<ReturnType<typeof startServer>>;

function baseUrl(instance: LocalServer): string {
  const address = instance.server.address();
  if (!address || typeof address === 'string') throw new Error('启动端口无效');
  return 'http://127.0.0.1:' + address.port;
}

describe('本地服务路由', () => {
  let instance: LocalServer;
  let directory: string;
  let base: string;
  const entry = '<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css"></head><body>LocalForge</body></html>';
  const stylesheet = 'body { color: #123456; }';

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'localforge-http-'));
    const clientDist = join(directory, 'dist');
    await mkdir(join(clientDist, 'assets'), { recursive: true });
    await mkdir(join(clientDist, 'api'));
    await Promise.all([
      writeFile(join(clientDist, 'index.html'), entry),
      writeFile(join(clientDist, 'assets', 'app.css'), stylesheet),
      writeFile(join(clientDist, 'api', 'unregistered'), 'reserved for the API'),
    ]);
    instance = await startServer({ port: 0, dataDir: join(directory, 'data'), clientDist });
    base = baseUrl(instance);
  });

  afterAll(async () => {
    await instance?.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('数据库和存储准备完成后响应健康检查', async () => {
    const res = await fetch(base + '/api/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-localforge-service')).toBe('LocalForge');
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('健康检查支持 HEAD、本地跨域和预检请求', async () => {
    const origin = 'http://localhost:5173';
    const head = await fetch(base + '/api/health/?probe=1', { method: 'HEAD', headers: { origin } });
    expect(head.status).toBe(200);
    expect(head.headers.get('x-localforge-service')).toBe('LocalForge');
    expect(head.headers.get('access-control-allow-origin')).toBe(origin);
    expect(await head.text()).toBe('');
    const options = await fetch(base + '/api/health', {
      method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET' },
    });
    expect(options.status).toBe(204);
    expect(options.headers.get('access-control-allow-origin')).toBe(origin);
  });

  it('冷启动与关闭不初始化 PDF 队列，首次并发访问历史和转换时恢复中断任务', async () => {
    const options = { port: 0, dataDir: join(directory, 'recovery') };
    const old = await startServer(options);
    const job = old.db.createTask({ module: 'pdf', filename: '中断.txt', status: 'running',
      params: { operation: 'document', format: 'txt' } });
    const upload = join(old.storage.uploads, 'pdf-document-' + randomUUID());
    await writeFile(upload, 'unfinished');
    await old.close();

    const current = await startServer(options);
    try {
      const origin = baseUrl(current);
      await fetch(origin + '/api/health');
      expect(current.db.getTask(job.id)?.status).toBe('running');
      expect(await readFile(upload, 'utf8')).toBe('unfinished');
      const [history, detail] = await Promise.all([
        fetch(origin + '/api/history/tasks'), fetch(origin + '/api/pdf/document/tasks/' + job.id),
      ]);
      expect(await history.json()).toMatchObject({ items: [{ id: job.id, status: 'failed' }] });
      expect(await detail.json()).toMatchObject({ id: job.id, status: 'failed' });
      await expect(readFile(upload)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await current.close();
    }
  });

  it('并发首访共用初始化，关闭等待初始化完成并拒绝迟到的任务', async () => {
    const target = await startServer({ port: 0, dataDir: join(directory, 'closing') });
    let finish!: () => void;
    const initializing = new Promise<void>(done => { finish = done; });
    let stopped = 0;
    class PendingManager {
      initialize() { return initializing; }
      async stop() {
        expect(target.db.listTasks()).toEqual([]);
        stopped++;
      }
    }
    try {
      const first = taskManager(target, PendingManager);
      expect(taskManager(target, PendingManager)).toBe(first);
      const closed = target.close();
      expect(target.close()).toBe(closed);
      await expect(taskManager(target, PendingManager)).rejects.toBeInstanceOf(ServiceStoppingError);
      finish();
      await closed;
      expect(stopped).toBe(1);
    } finally {
      finish();
      await target.close();
    }
  });

  it('端口或数据锁冲突时释放已取得的另一项资源', async () => {
    const isolated = join(directory, 'startup-conflict');
    await expect(startServer({ port: Number(new URL(base).port), dataDir: isolated }))
      .rejects.toMatchObject({ code: 'EADDRINUSE' });
    const available = await startServer({ port: 0, dataDir: isolated });
    const port = Number(new URL(baseUrl(available)).port);
    await available.close();
    await expect(startServer({ port, dataDir: instance.storage.root })).rejects.toThrow('另一个 LocalForge');
    const retry = await startServer({ port, dataDir: isolated });
    try {
      expect((await fetch(baseUrl(retry) + '/api/health')).ok).toBe(true);
    } finally {
      await retry.close();
    }
  });

  it.each(['image', 'pdf', 'media', 'history'])('%s 预留路由不返回模拟业务数据', async module => {
    const res = await fetch(base + '/api/' + module);
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('NOT_FOUND');
  });

  it('首页引用的静态资源按文件内容和类型返回', async () => {
    const home = await fetch(base + '/');
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toContain('text/html');
    expect(await home.text()).toBe(entry);

    const asset = await fetch(base + '/assets/app.css');
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('text/css');
    expect(await asset.text()).toBe(stylesheet);
  });

  it('浏览器直接打开嵌套页面时返回 SPA 入口', async () => {
    const res = await fetch(base + '/workbench/image?mode=preview', { headers: { Accept: 'text/html' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toBe(entry);
  });

  it('API 路径优先于同名静态文件和 SPA 入口', async () => {
    for (const pathname of ['/api', '/api/unregistered']) {
      const res = await fetch(base + pathname, { headers: { Accept: 'text/html' } });
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect((await res.json()).error.code).toBe('NOT_FOUND');
    }
  });

  it('没有前端构建时 API 可独立启动并维持 404', async () => {
    const apiOnly = await startServer({
      port: 0, dataDir: join(directory, 'api-only-data'), clientDist: join(directory, 'missing-dist'),
    });
    try {
      const origin = baseUrl(apiOnly);
      const health = await fetch(origin + '/api/health');
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ status: 'ok' });
      const page = await fetch(origin + '/workbench/image');
      expect(page.status).toBe(404);
      expect((await page.json()).error.code).toBe('NOT_FOUND');
    } finally {
      await apiOnly.close();
    }
  });
});
