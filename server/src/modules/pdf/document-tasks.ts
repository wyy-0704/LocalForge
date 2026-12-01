import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Services } from '../../context.js';
import type { PdfDocumentTask, TaskRecord } from '../../contracts.js';
import { hasOutput } from '../history/files.js';
import { getRecord, HistoryError } from '../history/records.js';
import type { DocumentOptions } from './document.js';

type Listener = (state: PdfDocumentTask) => void;
type Job = {
  record: TaskRecord;
  state: PdfDocumentTask;
  input: string;
  options: DocumentOptions;
  controller: AbortController;
  listeners: Set<Listener>;
  completion?: Promise<void>;
};

const messages = {
  queued: '等待转换', running: '正在读取 PDF', success: '文档转换完成',
  failed: '文档转换失败', cancelled: '任务已取消',
};

function snapshot(task: TaskRecord): PdfDocumentTask {
  const saved = task.params.summary;
  const summary = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  const { id, filename, status, durationMs } = task;
  return {
    id, filename, status, durationMs, stage: status === 'running' ? 'reading' : status,
    message: typeof task.params.message === 'string' ? task.params.message : messages[status],
    progress: status === 'success' ? 100 : Number(summary.progress ?? 0),
    currentPage: null, method: null,
    processedPages: Number(summary.processedPages ?? 0), totalPages: Number(summary.totalPages ?? 0),
    extractedPages: Number(summary.extractedPages ?? 0), ocrPages: Number(summary.ocrPages ?? 0),
    downloadUrl: status === 'success' && task.outputPath ? '/api/history/tasks/' + id + '/download' : null,
  };
}

async function cleanFile(path: string) {
  try {
    await rm(path, { force: true, maxRetries: 3, retryDelay: 60 });
  } catch (error) {
    console.error('清理 PDF 转文档临时文件失败', error);
  }
}

export class DocumentTasks {
  private readonly active = new Map<string, Job>();
  private busy = false;
  private stopping = false;

  constructor(private readonly services: Services) {}

  async initialize() {
    const { db, storage } = this.services;
    for (const name of await readdir(storage.uploads)) {
      if (/^pdf-document-[a-f0-9-]{36}$/.test(name)) await cleanFile(join(storage.uploads, name));
    }
    // Collect first: updating a status changes the pagination of that query.
    const interrupted: TaskRecord[] = [];
    for (const status of ['queued', 'running'] as const) {
      for (let offset = 0; ; offset += 100) {
        const batch = db.listTasks({ module: 'pdf', status, offset, limit: 100 });
        interrupted.push(...batch.filter(task => task.params.operation === 'document'));
        if (batch.length < 100) break;
      }
    }
    for (const task of interrupted) {
      const format = task.params.format;
      if (/^[a-f0-9-]{36}$/.test(task.id) && (format === 'txt' || format === 'docx')) {
        await cleanFile(join(storage.outputs, task.id + '.' + format));
      }
      db.updateTask(task.id, {
        status: 'failed', params: { ...task.params, message: '服务已重启，上次转换中断。请重新提交文件。' },
      });
    }
  }

  submit(file: Express.Multer.File, source: string, options: DocumentOptions) {
    if (this.stopping) throw new HistoryError(503, 'SERVER_STOPPING', '服务正在关闭，请稍后重新提交。');
    const filename = (source.replace(/\.pdf$/i, '') || '文档') + '.' + options.format;
    const record = this.services.db.createTask({
      module: 'pdf', filename, params: { operation: 'document', files: [source], ...options }, inputSize: file.size,
    });
    const state = snapshot(record);
    this.active.set(record.id, {
      record, state, input: file.path, options, controller: new AbortController(), listeners: new Set(),
    });
    setImmediate(() => this.dispatch());
    return state;
  }

  live(id: string) {
    return this.active.get(id)?.state;
  }

  async get(id: string) {
    const live = this.live(id);
    if (live) return live;
    const record = getRecord(this.services.db, id);
    if (record.module !== 'pdf' || record.params.operation !== 'document') {
      throw new HistoryError(404, 'TASK_NOT_FOUND', '找不到此 PDF 转文档任务。');
    }
    const state = snapshot(record);
    if (state.downloadUrl && !await hasOutput(this.services.storage, record.outputPath)) {
      return { ...state, downloadUrl: null, message: '结果文件已清理。' };
    }
    return state;
  }

  subscribe(id: string, listener: Listener) {
    const job = this.active.get(id);
    job?.listeners.add(listener);
    return () => job?.listeners.delete(listener);
  }

  private publish(job: Job, state: PdfDocumentTask) {
    job.state = state;
    for (const listener of job.listeners) listener(state);
  }

  private dispatch() {
    if (this.busy || this.stopping) return;
    const job = Array.from(this.active.values()).find(candidate => !candidate.completion);
    if (!job) return;
    this.busy = true;
    job.completion = this.execute(job).finally(() => {
      this.busy = false;
      setImmediate(() => this.dispatch());
    });
  }

  async cancel(id: string) {
    const job = this.active.get(id);
    if (!job) return this.get(id);
    job.controller.abort();
    job.completion ??= this.execute(job);
    await job.completion;
    return job.state;
  }

  async stop() {
    this.stopping = true;
    await Promise.all(Array.from(this.active.keys(), id => this.cancel(id)));
  }

  private async execute(job: Job) {
    const started = Date.now();
    const { db, storage } = this.services;
    const { signal } = job.controller;
    const outputName = job.record.id + '.' + job.options.format;
    const output = join(storage.outputs, outputName);
    let outputSize: number | null = null;
    let failure = messages.failed;
    try {
      signal.throwIfAborted();
      this.publish(job, snapshot(db.updateTask(job.record.id, { status: 'running' })));
      const [{ convertDocument }, bytes] = await Promise.all([import('./document.js'), readFile(job.input, { signal })]);
      const result = await convertDocument(bytes, job.options, join(storage.root, 'models'), signal, update => {
        if (signal.aborted) return;
        const progress = Math.max(job.state.progress, Math.min(99, Math.floor(update.progress)));
        this.publish(job, { ...job.state, ...update, progress });
      });
      signal.throwIfAborted();
      await writeFile(output, result.bytes, { flag: 'wx', signal });
      outputSize = result.bytes.length;
      job.state = { ...job.state, ...result.summary, processedPages: result.summary.totalPages };
    } catch (error) {
      if (error instanceof Error) failure = error.message;
    }

    await cleanFile(job.input);
    const status = signal.aborted ? 'cancelled' : outputSize === null ? 'failed' : 'success';
    if (status !== 'success') await cleanFile(output);
    const { processedPages, totalPages, extractedPages, ocrPages } = job.state;
    const progress = status === 'success' ? 100 : job.state.progress;
    const durationMs = Math.max(0, Date.now() - started);
    const message = status === 'failed' ? failure : messages[status];
    try {
      const record = db.updateTask(job.record.id, {
        status, durationMs,
        params: { ...job.record.params, message, summary: { processedPages, totalPages, extractedPages, ocrPages, progress } },
        outputPath: status === 'success' ? 'outputs/' + outputName : null,
        outputSize: status === 'success' ? outputSize : null,
      });
      this.publish(job, snapshot(record));
    } catch (error) {
      await cleanFile(output);
      console.error('保存 PDF 转文档任务历史失败', error);
      this.publish(job, { ...job.state, status: 'failed', stage: 'failed', durationMs, message: '无法保存转换记录，请检查本地存储。' });
    } finally {
      this.active.delete(job.record.id);
      job.listeners.clear();
    }
  }
}

const managers = new WeakMap<Services['db'], Promise<DocumentTasks>>();

export function documentTasks(services: Services) {
  const existing = managers.get(services.db);
  if (existing) return existing;
  const tasks = new DocumentTasks(services);
  const ready = tasks.initialize().then(() => tasks).catch(error => {
    managers.delete(services.db);
    throw error;
  });
  managers.set(services.db, ready);
  return ready;
}
