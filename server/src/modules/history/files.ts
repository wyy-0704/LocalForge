import { constants } from 'node:fs';
import { lstat, open, readdir, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import type { StoragePaths } from '../../storage.js';

const retentionDays = 7;
const dayMs = 86_400_000;
type CacheMode = 'expired' | 'all';
type Usage = { bytes: number; files: number };

function errorCode(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code;
}

// A task or another cleanup can remove an entry between enumeration and use.
async function ifPresent<T>(operation: Promise<T>): Promise<T | undefined> {
  try {
    return await operation;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(errorCode(error) ?? '')) return undefined;
    throw error;
  }
}

// The configured data directory can itself live behind a filesystem alias.
// Start at its physical location, then reject links within the managed tree.
async function cacheDirectory(directory: string) {
  const parent = await ifPresent(realpath(dirname(directory)));
  return parent && join(parent, basename(directory));
}

async function inspect(path: string) {
  const info = await ifPresent(lstat(path));
  if (!info || info.isSymbolicLink()) return undefined;
  const physical = await ifPresent(realpath(path));
  if (physical && relative(path, physical) === '') return info;
  return undefined;
}

function outputPathOf(storage: StoragePaths, stored: string | null) {
  if (!stored || stored.includes('\0')) return undefined;
  const parts = stored.split(/[/\\]/);
  if (parts.includes('..')) return undefined;
  let path: string;
  if (isAbsolute(stored)) {
    path = resolve(stored);
  } else {
    if (win32.isAbsolute(stored)) return undefined;
    const pieces = parts.filter(part => part && part !== '.');
    // Shared database records may name the file relative to data or to outputs.
    if (pieces[0] === 'outputs') pieces.shift();
    path = resolve(storage.outputs, ...pieces);
  }
  const tail = relative(storage.outputs, path);
  if (!tail || isAbsolute(tail) || tail === '..' || tail.startsWith('..' + sep)) return undefined;
  return path;
}

export function outputKey(storage: StoragePaths, stored: string | null) {
  const path = outputPathOf(storage, stored);
  return process.platform === 'win32' ? path?.toLowerCase() : path;
}

async function locateOutput(storage: StoragePaths, stored: string | null) {
  const logical = outputPathOf(storage, stored);
  if (!logical) return undefined;
  const directory = await cacheDirectory(storage.outputs);
  if (!directory) return undefined;
  const path = join(directory, relative(storage.outputs, logical));
  const info = await inspect(path);
  return info?.isFile() ? { path, info } : undefined;
}

export async function hasOutput(storage: StoragePaths, stored: string | null) {
  return Boolean(await locateOutput(storage, stored));
}

export async function openOutput(storage: StoragePaths, stored: string | null) {
  const file = await locateOutput(storage, stored);
  if (!file) return undefined;
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await ifPresent(open(file.path, flags));
  if (!handle) return undefined;
  try {
    const opened = await handle.stat();
    if (opened.isFile() && opened.ino === file.info.ino && opened.dev === file.info.dev) {
      return { handle, name: basename(file.path), size: opened.size };
    }
  } catch (error) {
    await handle.close();
    throw error;
  }
  await handle.close();
  return undefined;
}

export async function removeOutput(storage: StoragePaths, stored: string | null) {
  const file = await locateOutput(storage, stored);
  if (file) await ifPresent(unlink(file.path));
}

// A cleanup counts successful unlinks. A statistics pass counts existing files.
async function walkCache(directory: string, cleanup?: { mode: CacheMode; startedAt: number }): Promise<Usage> {
  const usage = { bytes: 0, files: 0 };
  const root = await cacheDirectory(directory);
  if (!root) return usage;

  async function visit(path: string): Promise<void> {
    const info = await inspect(path);
    if (!info) return;
    if (info.isDirectory()) {
      for (const name of (await ifPresent(readdir(path))) ?? []) {
        await visit(join(path, name));
      }
      return;
    }
    if (!info.isFile() || path === root) return;
    if (cleanup) {
      if (cleanup.mode === 'expired') {
        if (info.mtimeMs > cleanup.startedAt - retentionDays * dayMs) return;
      } else if (Math.floor(info.ctimeMs) > cleanup.startedAt) {
        // Keep entries created or rewritten while this sweep is running. ctime
        // comes from the filesystem, independent of an imported file's mtime.
        return;
      }
      const removed = await ifPresent(unlink(path).then(() => true));
      if (!removed) return;
    }
    usage.bytes += info.size;
    usage.files++;
  }

  await visit(root);
  return usage;
}

export async function getCacheStats(storage: StoragePaths) {
  const [uploads, outputs] = await Promise.all([
    walkCache(storage.uploads), walkCache(storage.outputs),
  ]);
  return { uploads, outputs, retentionDays };
}

export async function clearCache(storage: StoragePaths, mode: CacheMode) {
  const cleanup = { mode, startedAt: Date.now() };
  const uploads = await walkCache(storage.uploads, cleanup);
  const outputs = await walkCache(storage.outputs, cleanup);
  const removed = { bytes: uploads.bytes + outputs.bytes, files: uploads.files + outputs.files };
  return { removed, cache: await getCacheStats(storage) };
}
