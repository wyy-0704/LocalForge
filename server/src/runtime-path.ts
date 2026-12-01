import { isAbsolute, join, relative, sep } from 'node:path';

/** Workers, WASM loaders and child processes need a path on the real filesystem. */
export function unpackedPath(file: string): string {
  const { resourcesPath } = process as NodeJS.Process & { resourcesPath?: string };
  if (!process.versions.electron || !resourcesPath || !isAbsolute(file)) return file;
  const archive = join(resourcesPath, 'app.asar');
  const entry = relative(archive, file);
  if (!entry || entry === '..' || entry.startsWith('..' + sep) || isAbsolute(entry)) return file;
  return join(archive + '.unpacked', entry);
}
