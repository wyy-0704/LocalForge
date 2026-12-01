export interface HealthResponse {
  status: 'ok';
}

export interface ApiError {
  error: { code: string; message: string };
}

export type TaskModule = 'image' | 'pdf' | 'media';
export type TaskStatus = 'queued' | 'running' | 'success' | 'failed' | 'cancelled';
export interface PdfDocumentTask {
  id: string;
  filename: string;
  status: TaskStatus;
  stage: 'queued' | 'reading' | 'extracting' | 'rendering' | 'model' | 'recognizing' | 'writing' | 'success' | 'failed' | 'cancelled';
  message: string;
  progress: number;
  currentPage: number | null;
  totalPages: number;
  processedPages: number;
  method: 'extract' | 'ocr' | null;
  extractedPages: number;
  ocrPages: number;
  durationMs: number | null;
  downloadUrl: string | null;
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type TaskParams = Record<string, JsonValue>;

export interface TaskRecord {
  id: string;
  module: TaskModule;
  filename: string;
  params: TaskParams;
  inputSize: number;
  outputSize: number | null;
  durationMs: number | null;
  status: TaskStatus;
  outputPath: string | null;
  createdAt: string;
}

export type CreateTask = Pick<TaskRecord, 'module' | 'filename'> &
  Partial<Pick<TaskRecord, 'params' | 'status' | 'inputSize'>>;

export type UpdateTask = Partial<
  Pick<TaskRecord, 'status' | 'outputSize' | 'durationMs' | 'outputPath' | 'params'>
>;

export interface TaskFilter {
  module?: TaskModule;
  status?: TaskStatus;
  search?: string;
  limit?: number;
  offset?: number;
}
