import type { openTaskDatabase } from './db.js';
import type { createStorage } from './storage.js';

export interface Services {
  storage: Awaited<ReturnType<typeof createStorage>>;
  db: Awaited<ReturnType<typeof openTaskDatabase>>;
}

interface TaskManager {
  initialize(): Promise<void>;
  stop(): Promise<void>;
}

type ManagerClass<T extends TaskManager = TaskManager> = new (services: Services) => T;
type Managers = { stopping: boolean; ready: Map<ManagerClass, Promise<TaskManager>> };
const managersByDatabase = new WeakMap<Services['db'], Managers>();

function managers(db: Services['db']) {
  let state = managersByDatabase.get(db);
  if (!state) {
    state = { stopping: false, ready: new Map() };
    managersByDatabase.set(db, state);
  }
  return state;
}

export class ServiceStoppingError extends Error {
  constructor() { super('服务正在关闭，请稍后重新提交。'); }
}

export function taskManager<T extends TaskManager>(services: Services, Manager: ManagerClass<T>): Promise<T> {
  const state = managers(services.db);
  if (state.stopping) return Promise.reject(new ServiceStoppingError());
  const existing = state.ready.get(Manager);
  if (existing) return existing as Promise<T>;
  const instance = new Manager(services);
  const ready = instance.initialize().then(() => instance).catch(error => {
    state.ready.delete(Manager);
    throw error;
  });
  state.ready.set(Manager, ready);
  return ready;
}

export async function stopTaskManagers(db: Services['db']) {
  const state = managers(db);
  state.stopping = true; // Requests already reading an upload cannot start a new manager.
  const results = await Promise.allSettled(Array.from(state.ready.values(), ready =>
    ready.then(instance => instance.stop(), () => undefined),
  ));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}

declare global {
  namespace Express {
    interface Locals {
      services: Services;
    }
  }
}
