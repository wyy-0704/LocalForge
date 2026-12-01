import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../src/index.js';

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
    expect(await res.json()).toEqual({ status: 'ok' });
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
