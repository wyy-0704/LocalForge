import type { openTaskDatabase } from './db.js';
import type { createStorage } from './storage.js';

export interface Services {
  storage: Awaited<ReturnType<typeof createStorage>>;
  db: Awaited<ReturnType<typeof openTaskDatabase>>;
}

declare global {
  namespace Express {
    interface Locals {
      services: Services;
    }
  }
}
