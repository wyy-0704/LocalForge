import { lstat, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import type { Services } from '../../context.js';
import type { TaskRecord, TaskStatus } from '../../contracts.js';
import { transcode } from './engine.js';
import { MediaError, outputExtension, type MediaOptions } from './options.js';

const messages: Record<TaskStatus, string> = {
  queued: '等待转码', running: '正在转码', success: '转码完成',
  failed: '转码失败，请检查源文件后重试。', cancelled: '任务已取消',
};

function snapshot(task: TaskRecord, progress = 0, message = messages[task.status]) {
  const { id, filename, params, status, inputSize, outputSize, durationMs, createdAt } = task;
  return {
    id, filename, params, status, inputSize, outputSize, durationMs, createdAt, message,
    progress: status === 'success' ? 100 : progress,
    downloadUrl: status === 'success' && task.outputPath ? `/api/media/tasks/${id}/download` : null,
  };
}

export type MediaSnapshot = ReturnType<typeof snapshot>;
type Listener = (state: MediaSnapshot) => void;
type Job = {
  state: MediaSnapshot;
  options: MediaOptions;
  input: string;
  output: string;
  controller: AbortController;
  listeners: Set<Listener>;
  completion?: Promise<void>;
};

const remove = (path: string) => rm(path, { force: true, maxRetries: 3, retryDelay: 60 });
// The shared history centre stores deletions in the existing outputPath column.
const deleted = (task: TaskRecord) => task.outputPath === 'localforge-history://deleted/' + task.id;

async function cleanFile(path: string) {
  try {
    await remove(path);
  } catch (error) {
    console.error('清理转码文件失败', error);
  }
}

export class MediaTasks {
  readonly uploads: string;
  readonly outputs: string;
  private readonly active = new Map<string, Job>();
  private readonly recent = new Map<string, MediaSnapshot>();
  private busy = false;

  constructor(private readonly services: Services) {
    this.uploads = join(services.storage.uploads, 'media');
    this.outputs = join(services.storage.outputs, 'media');
  }

  async initialize() {
    await Promise.all([this.uploads, this.outputs].map(path => mkdir(path, { recursive: true })));
    // The database writer lock guarantees that uploads here belong to the previous instance.
    for (const entry of await readdir(this.uploads, { withFileTypes: true })) {
      if (entry.isFile() && /^upload-[a-f0-9-]{36}$/.test(entry.name)) {
        await remove(join(this.uploads, entry.name));
      }
    }
    for (const status of ['queued', 'running'] as const) {
      let batch: TaskRecord[];
      do {
        batch = this.services.db.listTasks({ module: 'media', status, limit: 100 });
        for (const task of batch) {
          if (/^[a-f0-9-]{36}$/.test(task.id)) {
            for (const ext of ['mp4', 'mp3', 'wav', 'gif']) {
              await remove(join(this.outputs, task.id + '.' + ext));
            }
          }
          const record = this.services.db.updateTask(task.id, { status: 'failed' });
          this.remember(snapshot(record, 0, '服务已重启，上次转码中断。请重新提交文件。'));
        }
      } while (batch.length === 100);
    }
  }

  private remember(state: MediaSnapshot) {
    this.recent.set(state.id, state);
    if (this.recent.size > 100) this.recent.delete(this.recent.keys().next().value!);
  }

  record(id: string) {
    const record = this.services.db.getTask(id);
    if (record?.module !== 'media' || deleted(record)) throw new MediaError(404, 'TASK_NOT_FOUND', '找不到此音视频任务。');
    return record;
  }

  async outputFile(task: TaskRecord) {
    if (!task.outputPath || !/^[a-f0-9-]{36}$/.test(task.id)) return null;
    const ext = extname(task.outputPath);
    const path = join(this.outputs, task.id + ext);
    if (!['.mp4', '.mp3', '.wav', '.gif'].includes(ext) ||
        resolve(this.services.storage.root, task.outputPath) !== path) return null;
    try {
      return (await lstat(path)).isFile() ? path : null;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw error;
    }
  }

  private async saved(task: TaskRecord) {
    const state = this.recent.get(task.id) ?? snapshot(task);
    if (state.status === 'success' && !await this.outputFile(task)) {
      return { ...state, downloadUrl: null, message: '结果文件已清理。' };
    }
    return state;
  }

  live(id: string) {
    return this.active.get(id)?.state;
  }

  async get(id: string) {
    return this.live(id) ?? this.saved(this.record(id));
  }

  async list(): Promise<MediaSnapshot[]> {
    const rows: TaskRecord[] = [];
    for (let offset = 0; rows.length < 100; offset += 100) {
      const batch = this.services.db.listTasks({ module: 'media', offset, limit: 100 });
      rows.push(...batch.filter(task => !deleted(task)));
      if (batch.length < 100) break;
    }
    const recent = rows.slice(0, 100);
    const ids = new Set(recent.map(task => task.id));
    const olderActive = Array.from(this.active.values()).filter(job => !ids.has(job.state.id));
    const states = await Promise.all(recent.map(task => this.live(task.id) ?? this.saved(task)));
    return states.concat(olderActive.map(job => job.state));
  }

  subscribe(id: string, listener: Listener) {
    const job = this.active.get(id);
    job?.listeners.add(listener);
    return () => job?.listeners.delete(listener);
  }

  private publish(job: Job, state: MediaSnapshot) {
    job.state = state;
    for (const listener of job.listeners) listener(state);
  }

  submit(file: Express.Multer.File, filename: string, options: MediaOptions) {
    const task = this.services.db.createTask({ module: 'media', filename, params: options, inputSize: file.size });
    const state = snapshot(task);
    this.active.set(task.id, {
      state, options, input: file.path, output: join(this.outputs, task.id + '.' + outputExtension(options)),
      controller: new AbortController(), listeners: new Set(),
    });
    setImmediate(() => this.dispatch());
    return state;
  }

  private dispatch() {
    if (this.busy) return;
    const job = Array.from(this.active.values()).find(candidate => !candidate.completion);
    if (!job) return;
    this.busy = true;
    job.completion = this.execute(job).finally(() => {
      this.busy = false;
      setImmediate(() => this.dispatch());
    });
  }

  async cancel(id: string): Promise<MediaSnapshot> {
    const job = this.active.get(id);
    if (!job) return this.get(id);
    job.controller.abort();
    // A queued cancellation can finish without waiting for the current encoder.
    job.completion ??= this.execute(job);
    await job.completion;
    return job.state;
  }

  private async execute(job: Job) {
    const started = Date.now();
    const { signal } = job.controller;
    let outputSize: number | null = null;
    let message = '';
    try {
      signal.throwIfAborted();
      const record = this.services.db.updateTask(job.state.id, { status: 'running' });
      this.publish(job, snapshot(record));
      await transcode(job.input, job.output, job.options, signal, percent => {
        const progress = Math.min(99, Math.floor(percent));
        if (!signal.aborted && Number.isFinite(progress) && progress > job.state.progress) {
          this.publish(job, { ...job.state, progress });
        }
      });
      const result = await stat(job.output);
      if (!result.isFile() || result.size === 0) throw new Error('编码器没有生成可下载的文件。');
      outputSize = result.size;
    } catch (error) {
      message = error instanceof Error ? error.message : messages.failed;
    }
    await cleanFile(job.input);
    const status = signal.aborted ? 'cancelled' : outputSize === null ? 'failed' : 'success';
    if (status !== 'success') await cleanFile(job.output);

    const durationMs = Math.max(0, Date.now() - started);
    let final: MediaSnapshot;
    try {
      const record = this.services.db.updateTask(job.state.id, {
        status, durationMs, outputSize: status === 'success' ? outputSize : null,
        outputPath: status === 'success' ? relative(this.services.storage.root, job.output).replaceAll('\\', '/') : null,
      });
      final = snapshot(record, job.state.progress, status === 'failed' && message ? message : messages[status]);
    } catch (error) {
      console.error('保存音视频任务历史失败', error);
      await cleanFile(job.output);
      final = { ...job.state, status: 'failed', durationMs, message: '无法保存任务历史，请检查本地存储。' };
    }
    this.remember(final);
    this.active.delete(final.id);
    this.publish(job, final);
    job.listeners.clear();
  }
}

// Each mounted app uses its own database and storage, including concurrent test servers.
const managers = new WeakMap<Services['db'], Promise<MediaTasks>>();

export function mediaTasks(services: Services): Promise<MediaTasks> {
  const existing = managers.get(services.db);
  if (existing) return existing;
  const tasks = new MediaTasks(services);
  const ready = tasks.initialize().then(() => tasks).catch(error => {
    managers.delete(services.db);
    throw error;
  });
  managers.set(services.db, ready);
  return ready;
}
