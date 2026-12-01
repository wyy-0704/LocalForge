import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStorage } from '../src/storage.js';

describe('本地文件目录', () => {
  let sandbox: string;
  beforeEach(async () => {
    sandbox = await mkdtemp(join(tmpdir(), 'localforge-storage-test-'));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(sandbox, { recursive: true, force: true });
  });

  it('创建 uploads 和 outputs，重复初始化保留文件内容', async () => {
    const root = join(sandbox, '有空格 的目录');
    const storage = await createStorage(root);
    expect(storage).toEqual({
      root, uploads: join(root, 'uploads'), outputs: join(root, 'outputs'),
      database: join(root, 'localforge.sqlite'),
    });
    expect((await stat(storage.uploads)).isDirectory()).toBe(true);
    expect((await stat(storage.outputs)).isDirectory()).toBe(true);
    const existing = join(storage.uploads, '保留.txt');
    await writeFile(existing, '用户内容');
    await Promise.all([createStorage(root), createStorage(root)]);
    expect(await readFile(existing, 'utf8')).toBe('用户内容');
  });

  it('支持 LOCALFORGE_DATA_DIR，显式传入路径优先', async () => {
    const environmentRoot = join(sandbox, 'env');
    const explicitRoot = join(sandbox, 'explicit');
    vi.stubEnv('LOCALFORGE_DATA_DIR', environmentRoot);
    expect((await createStorage()).root).toBe(environmentRoot);
    expect((await createStorage(explicitRoot)).root).toBe(explicitRoot);
  });
});
