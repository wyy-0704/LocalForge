import type { Response } from 'express';
import type { TaskStatus } from './contracts.js';

export function streamTaskEvents<T extends { status: TaskStatus }>(
  res: Response, state: T, subscribe: (listener: (update: T) => void) => () => void,
) {
  if (res.destroyed) return;
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  function send(update: T) {
    if (res.destroyed || res.writableEnded) return;
    const terminal = update.status !== 'queued' && update.status !== 'running';
    if (terminal || !res.writableNeedDrain) res.write('data: ' + JSON.stringify(update) + '\n\n');
    if (terminal) res.end();
  }
  const unsubscribe = subscribe(send);
  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableNeedDrain) res.write(': keep-alive\n\n');
  }, 15_000);
  heartbeat.unref();
  res.once('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
  send(state);
}
