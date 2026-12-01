export type MediaOptions =
  | { operation: 'mp4'; preset: 'high' | 'balanced' | 'small' }
  | { operation: 'audio'; format: 'mp3' | 'wav' }
  | { operation: 'gif'; start: number; end: number; fps: number; width: number };

export class MediaError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

function invalid(message: string): never {
  throw new MediaError(400, 'INVALID_PARAMETERS', message);
}

function numberField(value: unknown, name: string): number {
  if (typeof value !== 'number' &&
    (typeof value !== 'string' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))) {
    return invalid(`请填写有效的${name}。`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return invalid(`${name}必须是非负有限数值。`);
  return number;
}

function integerField(value: unknown, name: string, min: number, max: number): number {
  const number = numberField(value, name);
  if (!Number.isInteger(number) || number < min || number > max) {
    return invalid(`${name}必须是 ${min} 至 ${max} 之间的整数。`);
  }
  return number;
}

export function parseOptions(raw: unknown): MediaOptions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('请选择处理方式。');
  const fields = raw as Record<string, unknown>;
  switch (fields.operation) {
    case 'mp4': {
      const preset = fields.preset === undefined ? 'balanced' : fields.preset;
      if (preset !== 'high' && preset !== 'balanced' && preset !== 'small') {
        return invalid('请选择高清、均衡或极小体积预设。');
      }
      return { operation: 'mp4', preset };
    }
    case 'audio': {
      const format = fields.format === undefined ? 'mp3' : fields.format;
      if (format !== 'mp3' && format !== 'wav') return invalid('音频格式须为 MP3 或 WAV。');
      return { operation: 'audio', format };
    }
    case 'gif': {
      const start = numberField(fields.start, '开始时间');
      const end = numberField(fields.end, '结束时间');
      if (end <= start) return invalid('结束时间必须晚于开始时间。');
      const fps = integerField(fields.fps === undefined ? 15 : fields.fps, '帧率', 1, 60);
      const width = integerField(fields.width === undefined ? 640 : fields.width, '宽度', 16, 1920);
      return { operation: 'gif', start, end, fps, width };
    }
    default:
      return invalid('请选择视频转 MP4、提取音频或片段转 GIF。');
  }
}

export function outputExtension(options: MediaOptions) {
  return options.operation === 'audio' ? options.format : options.operation;
}
