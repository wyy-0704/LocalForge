import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Services } from '../../context.js';
import { openTaskDatabase } from '../../db.js';
import { createStorage } from '../../storage.js';
import { clearCache } from './files.js';
import router from './router.js';

describe('任务历史与缓存管理', () => {
  let directory: string;
  let app: Services;
  let server: Server;
  let base: string;

  async function open() {
    const storage = await createStorage(directory);
    app = { storage, db: await openTaskDatabase(storage.database) };
    const http = express();
    http.use(express.json());
    http.use('/api/history', (_req, res, next) => {
      res.locals.services = app;
      next();
    }, router);
    server = http.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('测试服务未监听端口');
    base = `http://127.0.0.1:${address.port}/api/history`;
  }

  async function close() {
    try {
      if (server?.listening) {
        await new Promise<void>((done, reject) => {
          server.close(error => error ? reject(error) : done());
          server.closeAllConnections();
        });
      }
    } finally {
      await app?.db.close();
    }
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'localforge-history-'));
    await open();
  });

  afterEach(async () => {
    try {
      await close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  async function get(path: string) {
    const response = await fetch(base + path);
    expect(response.status).toBe(200);
    return response.json();
  }

  function clear(body: unknown) {
    return fetch(base + '/cache/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  function removeTask(id: string) {
    return fetch(base + '/tasks/' + id, { method: 'DELETE' });
  }

  function recordOutput(outputPath: string, filename = '夏日 原图.png') {
    const task = app.db.createTask({ module: 'image', filename, inputSize: 12 });
    return app.db.updateTask(task.id, {
      status: 'success', outputPath, outputSize: 3, durationMs: 114,
    });
  }

  async function putFile(path: string, content: string, modifiedAt?: Date) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    if (modifiedAt) await utimes(path, modifiedAt, modifiedAt);
  }

  it('按模块、状态和文件名组合筛选，使用同一排序分页并返回真实任务指标', async () => {
    expect(await get('/tasks')).toMatchObject({ items: [], total: 0, page: 1, pageSize: 20 });
    const first = app.db.createTask({ module: 'pdf', filename: '稿件_100%.PDF', status: 'failed' });
    app.db.createTask({ module: 'media', filename: '稿件.mp4', status: 'failed' });
    app.db.createTask({ module: 'pdf', filename: '稿件2.pdf', status: 'success' });
    const last = recordOutput('final.webp');
    await putFile(join(app.storage.outputs, 'final.webp'), 'abc');

    const top = await get('/tasks?pageSize=1');
    expect(top).toMatchObject({ total: 4, page: 1, pageSize: 1 });
    expect(top.items).toHaveLength(1);
    expect(top.items[0]).toMatchObject({
      id: last.id, module: 'image', filename: last.filename, status: 'success',
      inputSize: 12, outputSize: 3, durationMs: 114, createdAt: last.createdAt,
      savingsPercent: 75, downloadable: true,
    });
    expect(top.items[0]).not.toHaveProperty('outputPath');
    expect(top.items[0]).not.toHaveProperty('params');
    expect(await get('/tasks?page=2&pageSize=3')).toMatchObject({
      total: 4, page: 2, pageSize: 3, items: [{ id: first.id, savingsPercent: null, downloadable: false }],
    });
    expect(await get('/tasks?page=3&pageSize=3')).toMatchObject({ total: 4, items: [] });
    expect(await get('/tasks?module=pdf&status=failed&search=.pdf')).toMatchObject({
      total: 1, items: [{ id: first.id, outputSize: null, durationMs: null }],
    });
    expect(await get('/tasks?search=%25')).toMatchObject({ total: 1, items: [{ id: first.id }] });
    expect(await get('/tasks?module=media&status=success')).toMatchObject({ total: 0, items: [] });
  });

  it('零字节输入和体积增加的输出分别返回空节省率和负节省率', async () => {
    const empty = app.db.createTask({ module: 'image', filename: 'empty.png', inputSize: 0 });
    const larger = app.db.createTask({ module: 'media', filename: 'larger.mp4', inputSize: 4 });
    app.db.updateTask(empty.id, { status: 'success', outputSize: 0, durationMs: 0 });
    app.db.updateTask(larger.id, { status: 'success', outputSize: 6 });
    expect(await get('/tasks')).toMatchObject({ items: [
      { id: larger.id, savingsPercent: -50 }, { id: empty.id, savingsPercent: null, durationMs: 0 },
    ] });
  });

  it('拒绝无效的模块、状态和分页参数', async () => {
    for (const query of ['module=word', 'status=unknown', 'page=0', 'page=1.5', 'pageSize=-1', 'pageSize=x', 'pageSize=101']) {
      const response = await fetch(base + '/tasks?' + query);
      expect(response.status, query).toBe(400);
      expect((await response.json()).error.message).toBeTruthy();
    }
  });

  it('总数和最后一页包含超过共享查询默认上限的记录', async () => {
    const first = app.db.createTask({ module: 'image', filename: '第一条.png', status: 'failed' });
    for (let i = 0; i < 100; i++) {
      app.db.createTask({ module: 'image', filename: i + '.png', status: 'failed' });
    }
    expect(await get('/tasks?module=image&page=6&pageSize=20')).toMatchObject({
      total: 101, page: 6, items: [{ id: first.id }],
    });
  });

  it.each(['queued', 'running'] as const)('%s 任务在结束前可见并保留记录', async status => {
    const task = app.db.createTask({ module: 'media', filename: '处理中.mp4', status });
    const input = join(app.storage.uploads, 'pending-media');
    await putFile(input, 'input');
    expect((await removeTask(task.id)).status).toBe(409);
    expect((await clear({ mode: 'all', confirmed: true })).status).toBe(409);
    expect((await clear({ mode: 'expired', confirmed: true })).status).toBe(200);
    expect(await readFile(input, 'utf8')).toBe('input');
    expect(await get('/tasks')).toMatchObject({ total: 1, items: [{ id: task.id, downloadable: false }] });
  });

  it.each(['queued', 'running'] as const)('上个进程遗留的 %s 记录允许清理缓存和删除记录', async status => {
    const previousYear = Date.now() - 365 * 86_400_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    let id: string;
    try {
      vi.setSystemTime(previousYear);
      id = app.db.createTask({ module: 'pdf', filename: '中断.pdf', status }).id;
    } finally {
      vi.useRealTimers();
    }
    await putFile(join(app.storage.uploads, 'abandoned'), 'abc');
    expect(await get('/tasks')).toMatchObject({ total: 1, items: [{ id, status, deletable: true }] });
    const result = await clear({ mode: 'all', confirmed: true });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ removed: { bytes: 3, files: 1 } });
    expect((await removeTask(id)).status).toBe(204);
    expect(await get('/tasks')).toMatchObject({ total: 0, items: [] });
  });

  it.each(['absolute', 'relative', 'outputs-prefix'])('从 %s 格式的输出路径下载实际文件', async format => {
    const fragment = join('嵌套目录', '已压缩.webp');
    const path = join(app.storage.outputs, fragment);
    await putFile(path, 'abc');
    const outputPath = format === 'absolute' ? path : (format === 'relative' ? fragment : join('outputs', fragment));
    const task = recordOutput(outputPath);
    const response = await fetch(`${base}/tasks/${task.id}/download`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toMatch(/^attachment\b/i);
    expect(await response.text()).toBe('abc');
  });

  it('删除单条记录同步移除输出，后续写入和重启后均保持删除结果', async () => {
    const path = join(app.storage.outputs, 'delete.webp');
    await putFile(path, 'abc');
    const task = recordOutput(path);
    const other = app.db.createTask({ module: 'pdf', filename: '保留.pdf', status: 'failed' });
    expect((await removeTask(task.id)).status).toBe(204);
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await get('/tasks')).toMatchObject({ total: 1, items: [{ id: other.id }] });
    const next = app.db.createTask({ module: 'media', filename: '新记录.mov', status: 'success' });
    await close();
    await open();
    expect(await get('/tasks')).toMatchObject({ total: 2, items: [{ id: next.id }, { id: other.id }] });
    expect((await fetch(`${base}/tasks/${task.id}/download`)).status).toBe(404);
    expect((await removeTask(task.id)).status).toBe(404);
    expect((await removeTask(other.id)).status).toBe(204);
  });

  it('多个任务共用产物时，最后一条记录删除后才移除文件', async () => {
    const path = join(app.storage.outputs, 'shared.webp');
    await putFile(path, 'abc');
    const a = recordOutput(path);
    const b = recordOutput('shared.webp');
    expect((await removeTask(a.id)).status).toBe(204);
    const response = await fetch(`${base}/tasks/${b.id}/download`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('abc');
    expect((await removeTask(b.id)).status).toBe(204);
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('并发删除共用产物的两个任务时，清除全部记录与文件', async () => {
    const path = join(app.storage.outputs, 'shared.webp');
    await putFile(path, 'abc');
    const first = recordOutput(path);
    const second = recordOutput('outputs/shared.webp');
    const responses = await Promise.all([removeTask(first.id), removeTask(second.id)]);
    expect(responses.map(response => response.status)).toEqual([204, 204]);
    expect(await get('/tasks')).toMatchObject({ total: 0, items: [] });
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('从磁盘实时统计两类缓存，按文件修改时间清理过期缓存后再清空其余文件', async () => {
    const expired = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    const { uploads, outputs, database } = app.storage;
    const task = recordOutput('converted/a.webp');
    await putFile(join(uploads, 'nested', 'old.txt'), '1234', expired);
    await putFile(join(outputs, 'converted', 'a.webp'), 'abc', expired);
    const future = new Date(Date.now() + 86_400_000);
    await putFile(join(outputs, 'new.webp'), 'xyz01', future);
    expect(await get('/cache')).toMatchObject({
      retentionDays: 7, uploads: { bytes: 4, files: 1 }, outputs: { bytes: 8, files: 2 },
    });
    await putFile(join(uploads, 'empty'), '');
    expect((await get('/cache')).uploads).toEqual({ bytes: 4, files: 2 });

    const expiredResult = await clear({ mode: 'expired', confirmed: true });
    expect(expiredResult.status).toBe(200);
    expect(await expiredResult.json()).toMatchObject({
      removed: { bytes: 7, files: 2 },
      cache: { uploads: { bytes: 0, files: 1 }, outputs: { bytes: 5, files: 1 } },
    });
    expect(await readFile(join(outputs, 'new.webp'), 'utf8')).toBe('xyz01');
    expect(await get('/tasks')).toMatchObject({ total: 1, items: [{ id: task.id, downloadable: false, outputSize: 3 }] });
    expect([404, 410]).toContain((await fetch(`${base}/tasks/${task.id}/download`)).status);

    const allResult = await clear({ mode: 'all', confirmed: true });
    expect(allResult.status).toBe(200);
    expect(await allResult.json()).toMatchObject({
      removed: { bytes: 5, files: 2 },
      cache: { uploads: { bytes: 0, files: 0 }, outputs: { bytes: 0, files: 0 } },
    });
    expect((await stat(uploads)).isDirectory()).toBe(true);
    expect((await stat(outputs)).isDirectory()).toBe(true);
    expect((await stat(join(outputs, 'converted'))).isDirectory()).toBe(true);
    expect((await stat(join(uploads, 'nested'))).isDirectory()).toBe(true);
    expect((await stat(database)).isFile()).toBe(true);
    expect(await (await clear({ mode: 'all', confirmed: true })).json()).toMatchObject({ removed: { bytes: 0, files: 0 } });
    expect((await removeTask(task.id)).status).toBe(204);
  });

  it('校验清理模式与显式确认，拒绝请求时保留文件', async () => {
    const file = join(app.storage.uploads, 'keep.txt');
    await putFile(file, 'remain');
    for (const body of [{ mode: 'all' }, { mode: 'all', confirmed: false }, { mode: 'all', confirmed: 'true' }, { mode: 'bad', confirmed: true }]) {
      expect((await clear(body)).status).toBe(400);
    }
    expect(await readFile(file, 'utf8')).toBe('remain');
  });

  it('缓存清理以修改时间满七天为界，边界内的一秒保留', async () => {
    const now = Date.UTC(2026, 0, 15);
    const boundary = now - 7 * 86_400_000;
    const a = join(app.storage.uploads, '满七天');
    const b = join(app.storage.uploads, '七天差一秒');
    await putFile(a, 'ab', new Date(boundary));
    await putFile(b, 'c', new Date(boundary + 1000));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const result = await clearCache(app.storage, 'expired');
      expect(result.removed).toEqual({ bytes: 2, files: 1 });
      expect(result.cache.uploads).toEqual({ bytes: 1, files: 1 });
    } finally {
      clock.mockRestore();
    }
    await expect(stat(a)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(b, 'utf8')).toBe('c');
  });

  it('下载、缓存统计与清理限定在输出和上传目录，忽略指向外部的目录链接', async () => {
    const outside = join(directory, 'outside');
    const file = join(outside, 'keep.webp');
    await putFile(file, 'remain');
    await symlink(outside, join(app.storage.outputs, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const linked = recordOutput('linked/keep.webp');
    const traversal = recordOutput('../outside/keep.webp');
    for (const task of [linked, traversal]) {
      const response = await fetch(`${base}/tasks/${task.id}/download`);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    }
    expect((await get('/cache')).outputs).toEqual({ bytes: 0, files: 0 });
    expect((await clear({ mode: 'all', confirmed: true })).status).toBe(200);
    expect(await readFile(file, 'utf8')).toBe('remain');
  });
});
