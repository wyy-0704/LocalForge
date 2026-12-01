import { mkdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface StoragePaths {
  root: string;
  uploads: string;
  outputs: string;
  database: string;
}

function projectDataDirectory(): string {
  // Both the TypeScript source and the compiled server live in the server package.
  let directory = dirname(fileURLToPath(import.meta.url));
  while (basename(directory) !== 'server') {
    const parent = dirname(directory);
    if (parent === directory) throw new Error('无法定位项目的 data 目录。');
    directory = parent;
  }
  return join(dirname(directory), 'data');
}

export async function createStorage(dataDir?: string): Promise<StoragePaths> {
  const root = resolve(dataDir || process.env.LOCALFORGE_DATA_DIR || projectDataDirectory());
  const paths = {
    root,
    uploads: join(root, 'uploads'),
    outputs: join(root, 'outputs'),
    database: join(root, 'localforge.sqlite'),
  };
  await Promise.all([paths.uploads, paths.outputs].map(path => mkdir(path, { recursive: true })));
  return paths;
}
