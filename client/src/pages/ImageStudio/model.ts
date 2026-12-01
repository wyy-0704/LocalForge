export const formats = { webp: 'WebP', jpg: 'JPG', png: 'PNG', avif: 'AVIF' } as const
export const positions = {
  northwest: '左上', north: '正上', northeast: '右上',
  west: '左侧', center: '居中', east: '右侧',
  southwest: '左下', south: '正下', southeast: '右下', tile: '平铺',
} as const

export interface Settings {
  format: keyof typeof formats
  quality: number
  mode: 'none' | 'fit' | 'crop'
  width: string
  height: string
  watermark: boolean
  text: string
  fontSize: string
  opacity: number
  position: keyof typeof positions
}

export const defaults: Settings = {
  format: 'webp', quality: 80, mode: 'none', width: '', height: '',
  watermark: false, text: '', fontSize: '32', opacity: 65, position: 'southeast',
}

export function settingsError(s: Settings) {
  if (s.mode !== 'none') {
    if (s.mode === 'crop' && (!s.width || !s.height)) return '居中裁剪需要填写宽度和高度。'
    if (!s.width && !s.height) return '请至少填写宽度或高度。'
    const sides = [s.width, s.height].filter(Boolean).map(Number)
    if (sides.some(v => !Number.isInteger(v) || v < 1 || v > 16383)) return '宽度和高度应为 1 至 16383 的整数。'
    if (s.mode === 'crop' && Number(s.width) * Number(s.height) > 64_000_000) return '裁剪尺寸不能超过 6400 万像素。'
  }
  if (s.watermark) {
    if (!s.text.trim()) return '请填写水印文字。'
    if (Array.from(s.text.trim()).length > 200) return '水印文字最多可输入 200 个字符。'
    const size = Number(s.fontSize)
    if (!Number.isInteger(size) || size < 1 || size > 512) return '字号应为 1 至 512 的整数。'
  }
  return ''
}

export function encodeOptions(s: Settings) {
  return JSON.stringify({
    format: s.format, quality: s.quality,
    resize: {
      mode: s.mode,
      width: s.mode !== 'none' && s.width ? Number(s.width) : undefined,
      height: s.mode !== 'none' && s.height ? Number(s.height) : undefined,
    },
    watermark: s.watermark ? {
      text: s.text.trim(), fontSize: Number(s.fontSize), opacity: s.opacity, position: s.position,
    } : undefined,
  })
}

export interface Result {
  id: string
  filename: string
  outputName: string
  width: number
  height: number
  inputSize: number
  outputSize: number
  previewUrl: string
  downloadUrl: string
}

export interface QueueItem {
  key: string
  file: File
  url: string
  width?: number
  height?: number
  unreadable?: boolean
  status: 'ready' | 'processing' | 'done' | 'failed'
  result?: Result
  processedWith?: string
  error?: string
}

export function bytes(size: number) {
  if (size < 1024) return size + ' B'
  if (size < 1024 ** 2) return (size / 1024).toFixed(1) + ' KiB'
  return (size / 1024 ** 2).toFixed(1) + ' MiB'
}

export function sizeChange(result: Result) {
  const difference = result.inputSize - result.outputSize
  if (difference === 0) return '节省 0%'
  const percent = Math.abs(difference) * 100 / result.inputSize
  return (difference > 0 ? '节省 ' : '增大 ') + (percent < 0.1 ? '<0.1' : percent.toFixed(1)) + '%'
}

export async function responseError(response: Response) {
  const body = await response.json().catch(() => null)
  return new Error(body?.error?.message || `本地服务返回错误（HTTP ${response.status}）。`)
}

export function errorMessage(error: unknown) {
  if (error instanceof TypeError) return '无法连接本地服务，请确认服务已启动后重试。'
  return error instanceof Error ? error.message : '处理失败，请重试。'
}
