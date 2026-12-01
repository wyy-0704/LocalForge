import { performance } from 'node:perf_hooks';
import type { Services } from '../../context.js';
import type { TaskFilter, TaskRecord } from '../../contracts.js';
import type { TaskDatabase } from '../../db.js';
import { hasOutput, outputKey, removeOutput } from './files.js';

// TaskDatabase has no delete operation. Commit a per-task tombstone through its
// existing writer so a later snapshot or server restart cannot resurrect it.
const deletedPath = (id: string) => 'localforge-history://deleted/' + id;
const isDeleted = (task: TaskRecord) => task.outputPath === deletedPath(task.id);

// The shared writer lock excludes a second live worker process. After a crash
// its old queued/running rows can persist even though it no longer owns files.
function isActive(task: TaskRecord) {
  return (task.status === 'queued' || task.status === 'running') &&
    Date.parse(task.createdAt) >= Math.floor(performance.timeOrigin);
}

export function hasActiveTasks(db: TaskDatabase) {
  return (['queued', 'running'] as const).some(status => {
    const [newest] = db.listTasks({ status, limit: 1 });
    return newest !== undefined && isActive(newest);
  });
}

export class HistoryError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function getRecord(db: TaskDatabase, id: string): TaskRecord {
  const task = db.getTask(id);
  if (!task || isDeleted(task)) throw new HistoryError(404, 'TASK_NOT_FOUND', '找不到这条任务记录。');
  return task;
}

// Count only visible records, without materializing the entire database or
// probing the filesystem for records outside the requested page.
function* records(db: TaskDatabase, filter: TaskFilter = {}) {
  const limit = 256;
  for (let offset = 0; ; offset += limit) {
    const batch = db.listTasks({ ...filter, limit, offset });
    for (const task of batch) {
      if (!isDeleted(task)) yield task;
    }
    if (batch.length < limit) return;
  }
}

export async function listRecords({ db, storage }: Services, filter: TaskFilter, page: number, pageSize: number) {
  const start = (page - 1) * pageSize;
  const selected: TaskRecord[] = [];
  let total = 0;
  for (const task of records(db, filter)) {
    if (total >= start && selected.length < pageSize) selected.push(task);
    total++;
  }
  const items = await Promise.all(selected.map(async task => {
    const { id, module, filename, status, inputSize, outputSize, durationMs, createdAt } = task;
    return {
      id, module, filename, status, inputSize, outputSize, durationMs, createdAt,
      deletable: !isActive(task),
      savingsPercent: inputSize > 0 && outputSize !== null ? (inputSize - outputSize) * 100 / inputSize : null,
      downloadable: status === 'success' && await hasOutput(storage, task.outputPath),
    };
  }));
  return { items, total, page, pageSize };
}

export async function deleteRecord({ db, storage }: Services, id: string) {
  const task = getRecord(db, id);
  if (isActive(task)) {
    throw new HistoryError(409, 'TASK_ACTIVE', '任务仍在排队或处理中，结束后即可删除记录。');
  }
  const key = outputKey(storage, task.outputPath);
  if (key) {
    let shared = false;
    for (const other of records(db)) {
      if (other.id !== id && outputKey(storage, other.outputPath) === key) {
        shared = true;
        break;
      }
    }
    if (!shared) await removeOutput(storage, task.outputPath);
  }
  // Missing outputs are already clean. If unlink fails, leave the record
  // visible so the caller can retry after the filesystem issue is resolved.
  db.updateTask(id, { outputPath: deletedPath(id) });
}

// Serialize reference checks and removals for this database. A rejected write
// must not prevent subsequent cleanups or deletes from succeeding.
const pending = new WeakMap<TaskDatabase, Promise<void>>();

export function withHistoryWrite<T>(db: TaskDatabase, operation: () => Promise<T>) {
  const result = (pending.get(db) ?? Promise.resolve()).then(operation);
  pending.set(db, result.then(() => {}, () => {}));
  return result;
}
