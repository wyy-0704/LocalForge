import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, existsSync, fsyncSync, openSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import initSqlJs, { type Database, type SqlValue } from 'sql.js';
import { unpackedPath } from './runtime-path.js';
import type { CreateTask, TaskFilter, TaskRecord, UpdateTask } from './contracts.js';

const require = createRequire(import.meta.url);
const createSchema = `
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY NOT NULL,
    module TEXT NOT NULL CHECK (module IN ('image','pdf','media')),
    filename TEXT NOT NULL CHECK (length(trim(filename)) > 0),
    params TEXT NOT NULL,
    inputSize INTEGER NOT NULL CHECK (inputSize >= 0),
    outputSize INTEGER CHECK (outputSize >= 0),
    durationMs INTEGER CHECK (durationMs >= 0),
    status TEXT NOT NULL CHECK (status IN ('queued','running','success','failed','cancelled')),
    outputPath TEXT,
    createdAt TEXT NOT NULL
  );
  CREATE INDEX tasks_created_at ON tasks(createdAt DESC);
  PRAGMA user_version = 1;
`;

// sql.js holds one database image in memory. The OS owns this per-file lock
// so two service instances cannot replace each other's history snapshots.
async function acquireWriter(filename: string): Promise<() => Promise<void>> {
  const key = process.platform === 'win32' ? filename.toLowerCase() : filename;
  const digest = createHash('sha256').update(key).digest('hex').slice(0, 32);
  const endpoint = process.platform === 'win32'
    ? '\\\\.\\pipe\\localforge-db-' + digest
    : process.platform === 'linux'
      ? '\0localforge-db-' + digest
      : join(tmpdir(), 'localforge-db-' + digest + '.sock');
  const server = createServer(socket => socket.destroy());
  try {
    await new Promise<void>((ready, reject) => {
      server.once('error', reject);
      server.listen(endpoint, () => {
        server.removeListener('error', reject);
        ready();
      });
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      throw new Error('该数据目录已由另一个 LocalForge 实例打开。');
    }
    throw error;
  }
  server.unref();
  return () => new Promise<void>((done, reject) => {
    server.close(error => error ? reject(error) : done());
  });
}

function writeSnapshot(db: Database, filename: string): void {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  const bytes = db.export();
  const file = openSync(temporary, 'wx');
  try {
    try {
      writeFileSync(file, bytes);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(temporary, filename);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function naturalNumber(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(field + '必须为非负安全整数。');
  }
  return value;
}

export interface TaskDatabase {
  createTask(input: CreateTask): TaskRecord;
  getTask(id: string): TaskRecord | undefined;
  listTasks(filter?: TaskFilter): TaskRecord[];
  updateTask(id: string, update: UpdateTask): TaskRecord;
  close(): Promise<void>;
}

let engine: ReturnType<typeof initSqlJs> | undefined;

export async function openTaskDatabase(databasePath: string): Promise<TaskDatabase> {
  const candidate = resolve(databasePath);
  await mkdir(dirname(candidate), { recursive: true });
  const filename = existsSync(candidate)
    ? realpathSync.native(candidate)
    : join(realpathSync.native(dirname(candidate)), basename(candidate));
  const release = await acquireWriter(filename);
  let db: Database | undefined;
  try {
    engine ??= initSqlJs({ locateFile: file => unpackedPath(require.resolve('sql.js/dist/' + file)) });
    const SQL = await engine;
    const existing = existsSync(filename);
    db = existing ? new SQL.Database(readFileSync(filename)) : new SQL.Database();
    if (existing) {
      const version = db.exec('PRAGMA user_version')[0]?.values[0]?.[0];
      if (version !== 1) throw new Error('数据库版本无法识别，请检查数据目录。');
      db.exec('SELECT id, module, filename, params, inputSize, outputSize, durationMs, status, outputPath, createdAt FROM tasks LIMIT 0');
    } else {
      db.run(createSchema);
      writeSnapshot(db, filename);
    }

    function current(): Database {
      if (!db) throw new Error('任务数据库已关闭。');
      return db;
    }

    function select(sql: string, bindings: SqlValue[]): TaskRecord[] {
      const statement = current().prepare(sql, bindings);
      const tasks: TaskRecord[] = [];
      try {
        while (statement.step()) {
          const row = statement.getAsObject();
          tasks.push({
            id: String(row.id),
            module: row.module as TaskRecord['module'],
            filename: String(row.filename),
            params: JSON.parse(String(row.params)) as TaskRecord['params'],
            inputSize: Number(row.inputSize),
            outputSize: row.outputSize === null ? null : Number(row.outputSize),
            durationMs: row.durationMs === null ? null : Number(row.durationMs),
            status: row.status as TaskRecord['status'],
            outputPath: row.outputPath === null ? null : String(row.outputPath),
            createdAt: String(row.createdAt),
          });
        }
      } finally {
        statement.free();
      }
      return tasks;
    }

    const getTask = (id: string) => select('SELECT * FROM tasks WHERE id = ?', [id])[0];

    // Mutations and their disk commits are synchronous within one event-loop turn.
    // A failed replacement restores the last committed state for subsequent reads.
    function mutate(sql: string, bindings: SqlValue[]): void {
      const active = current();
      active.run(sql, bindings);
      try {
        writeSnapshot(active, filename);
      } catch (error) {
        active.close();
        db = undefined;
        db = new SQL.Database(readFileSync(filename));
        throw error;
      }
    }

    let closing: Promise<void> | undefined;
    return {
      createTask(input) {
        if (!input.filename.trim()) throw new Error('任务文件名不能为空。');
        const id = randomUUID();
        mutate(`INSERT INTO tasks (id, module, filename, params, inputSize, status, createdAt)
          VALUES (?, ?, ?, ?, ?, ?, ?)`, [
          id, input.module, input.filename, JSON.stringify(input.params ?? {}),
          naturalNumber(input.inputSize ?? 0, '输入大小'), input.status ?? 'queued', new Date().toISOString(),
        ]);
        return getTask(id)!;
      },
      getTask,
      listTasks(filter = {}) {
        const where: string[] = [];
        const bindings: SqlValue[] = [];
        if (filter.module) { where.push('module = ?'); bindings.push(filter.module); }
        if (filter.status) { where.push('status = ?'); bindings.push(filter.status); }
        if (filter.search) {
          where.push('instr(lower(filename), lower(?)) > 0');
          bindings.push(filter.search);
        }
        const condition = where.length ? ' WHERE ' + where.join(' AND ') : '';
        bindings.push(naturalNumber(filter.limit ?? 100, '条数'), naturalNumber(filter.offset ?? 0, '偏移量'));
        return select('SELECT * FROM tasks' + condition + ' ORDER BY createdAt DESC, rowid DESC LIMIT ? OFFSET ?', bindings);
      },
      updateTask(id, update) {
        const previous = getTask(id);
        if (!previous) throw new Error('找不到指定的任务。');
        const fields: string[] = [];
        const bindings: SqlValue[] = [];
        if (update.params !== undefined) {
          fields.push('params = ?');
          bindings.push(JSON.stringify(update.params));
        }
        for (const field of ['status', 'outputSize', 'durationMs', 'outputPath'] as const) {
          const value = update[field];
          if (value === undefined) continue;
          if (typeof value === 'number') naturalNumber(value, field);
          fields.push(field + ' = ?');
          bindings.push(value);
        }
        if (!fields.length) return previous;
        mutate('UPDATE tasks SET ' + fields.join(', ') + ' WHERE id = ?', [...bindings, id]);
        return getTask(id)!;
      },
      close() {
        if (closing) return closing;
        db?.close();
        db = undefined;
        closing = release();
        return closing;
      },
    };
  } catch (error) {
    try {
      db?.close();
    } finally {
      await release();
    }
    throw error;
  }
}
