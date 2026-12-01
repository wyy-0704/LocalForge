import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { unpackedPath } from '../../runtime-path.js';

/** On 32-bit Electron, SQLite, PDFium and Tesseract cannot reliably reserve their
 * WASM heaps in one address space. Give each PDF engine its own bundled runtime. */
export function openEngine<T>(module: URL, data: unknown, signal: AbortSignal, onProgress?: (fraction: number) => void) {
  signal.throwIfAborted();
  const filename = unpackedPath(fileURLToPath(module));
  const forked = process.versions.electron && process.arch === 'ia32' ? fork(filename, [], {
    execPath: process.execPath, execArgv: [], serialization: 'advanced',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  }) : undefined;
  const thread = forked ? undefined : new Worker(filename, { workerData: data, execArgv: [] });
  const endpoint = forked ?? thread!;
  const replies = new EventEmitter();
  const stopped = new AbortController();
  const lifetime = AbortSignal.any([signal, stopped.signal]);
  const cancel = (error: Error) => stopped.abort(error);
  endpoint.on('error', cancel);
  endpoint.on('message', (message: { value?: unknown; progress?: number; error?: string }) => {
    if (message.error !== undefined) cancel(new Error(message.error));
    else if (message.progress !== undefined) onProgress?.(message.progress);
    else replies.emit('reply', message.value);
  });
  const closed = new Promise<void>(resolve => {
    endpoint.once(forked ? 'close' : 'exit', () => {
      cancel(new Error('文档处理引擎已退出。'));
      resolve();
    });
  });

  function send(value: unknown) {
    try {
      if (forked) forked.send(value as object, error => { if (error) cancel(error); });
      else thread!.postMessage(value);
    } catch (error) {
      cancel(error as Error);
    }
  }
  async function reply<R>(): Promise<R> {
    try {
      const [value] = await once(replies, 'reply', { signal: lifetime });
      return value;
    } catch (error) {
      lifetime.throwIfAborted();
      throw error;
    }
  }
  const ready = reply<T>();
  if (forked) send(data);
  return {
    ready, signal: lifetime,
    request<R>(value: unknown) {
      lifetime.throwIfAborted();
      const result = reply<R>();
      send(value);
      return result;
    },
    async close() {
      if (forked) forked.kill();
      else await thread!.terminate();
      await closed;
    },
  };
}
