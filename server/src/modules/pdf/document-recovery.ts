import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Services } from '../../context.js';
import type { TaskRecord } from '../../contracts.js';

export async function cleanDocumentFile(path: string) {
  try {
    await rm(path, { force: true, maxRetries: 3, retryDelay: 60 });
  } catch (error) {
    console.error('清理 PDF 转文档临时文件失败', error);
  }
}

async function recover({ db, storage }: Services) {
  for (const name of await readdir(storage.uploads)) {
    if (/^pdf-document-[a-f0-9-]{36}$/.test(name)) await cleanDocumentFile(join(storage.uploads, name));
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
      await cleanDocumentFile(join(storage.outputs, task.id + '.' + format));
    }
    db.updateTask(task.id, {
      status: 'failed', params: { ...task.params, message: '服务已重启，上次转换中断。请重新提交文件。' },
    });
  }
}

const pending = new WeakMap<Services['db'], Promise<void>>();

// History and PDF uploads share recovery, even when their first requests overlap.
export function recoverPdfDocuments(services: Services) {
  const existing = pending.get(services.db);
  if (existing) return existing;
  const ready = recover(services).catch(error => {
    pending.delete(services.db);
    throw error;
  });
  pending.set(services.db, ready);
  return ready;
}
