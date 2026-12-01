import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openTaskDatabase, type TaskDatabase } from '../src/db.js';

describe('任务历史 SQLite', () => {
  let directory: string;
  let file: string;
  let db: TaskDatabase | undefined;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'localforge-db-test-'));
    file = join(directory, 'history.sqlite');
  });
  afterEach(async () => {
    await db?.close();
    db = undefined;
    await rm(directory, { recursive: true, force: true });
  });

  it('按字段保存中文任务，在关闭并重新打开后正确读取', async () => {
    db = await openTaskDatabase(file);
    const input = {
      module: 'image' as const, filename: '照片 01.png', params: { quality: 82, fit: 'inside' },
      inputSize: 14700,
    };
    const task = db.createTask(input);
    expect(task).toMatchObject({ ...input, status: 'queued', outputSize: null, outputPath: null });
    expect(new Date(task.createdAt).toISOString()).toBe(task.createdAt);
    db.updateTask(task.id, { status: 'running' });
    const result = db.updateTask(task.id, {
      status: 'success', outputSize: 7100, durationMs: 114, outputPath: 'outputs/照片.webp',
    });
    expect(result).toEqual({
      ...task, status: 'success', outputSize: 7100, durationMs: 114, outputPath: 'outputs/照片.webp',
    });
    await db.close();
    expect((await readFile(file)).subarray(0, 16).toString('binary')).toBe('SQLite format 3\0');
    db = await openTaskDatabase(file);
    expect(db.getTask(task.id)).toEqual(result);
    const unchanged = db.updateTask(task.id, {});
    expect(unchanged).toEqual(result);
  });

  it('支持模块、状态、文件名检索和分页，搜索词按字面解释', async () => {
    db = await openTaskDatabase(file);
    const first = db.createTask({ module: 'pdf', filename: '稿件_100%.PDF', status: 'failed' });
    const second = db.createTask({ module: 'media', filename: '稿件.MP4', status: 'success' });
    expect(db.listTasks().map(task => task.id)).toEqual([second.id, first.id]);
    expect(db.listTasks({ search: '.pdf', module: 'pdf', status: 'failed' })).toEqual([first]);
    expect(db.listTasks({ search: '%' })).toEqual([first]);
    expect(db.listTasks({ limit: 1, offset: 1 })).toEqual([first]);
    expect(db.listTasks({ search: "' OR 1=1 --" })).toEqual([]);
    expect(db.getTask('unknown')).toBeUndefined();
  });

  it('拒绝无效字段和不存在的任务更新，保留已保存数据', async () => {
    db = await openTaskDatabase(file);
    const task = db.createTask({ module: 'pdf', filename: 'test.pdf' });
    expect(() => db!.createTask({ module: 'pdf', filename: '  ' })).toThrow();
    expect(() => db!.createTask({ module: 'pdf', filename: 'a.pdf', inputSize: -10 })).toThrow();
    expect(() => db!.updateTask('missing', { status: 'success' })).toThrow();
    expect(() => db!.updateTask(task.id, { durationMs: 1.5 })).toThrow();
    expect(db.getTask(task.id)).toEqual(task);
  });

  it('禁止两个数据库实例同时写入，释放后可再次打开', async () => {
    db = await openTaskDatabase(file);
    await expect(openTaskDatabase(file)).rejects.toThrow('另一个');
    await Promise.all([db.close(), db.close()]);
    expect(() => db!.listTasks()).toThrow('关闭');
    db = await openTaskDatabase(file);
    expect(db.listTasks()).toEqual([]);
  });

  it('已有数据库损坏时报告错误并原样保留文件', async () => {
    const bytes = Buffer.from('existing data - do not overwrite');
    await writeFile(file, bytes);
    await expect(openTaskDatabase(file)).rejects.toThrow();
    expect(await readFile(file)).toEqual(bytes);
  });
});
