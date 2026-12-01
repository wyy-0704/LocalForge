import sharp from 'sharp';

const formats = ['webp', 'jpg', 'png', 'avif'] as const;
const positions = [
  'northwest', 'north', 'northeast', 'west', 'center', 'east',
  'southwest', 'south', 'southeast', 'tile',
] as const;
const maxPixels = 64_000_000;
const maxSide = 16_383;

type Resize = { mode: 'none' | 'fit' | 'crop'; width?: number; height?: number };
type Watermark = { text: string; fontSize: number; opacity: number; position: typeof positions[number] };
export type ImageOptions = {
  format: typeof formats[number];
  quality: number;
  resize: Resize;
  watermark?: Watermark;
};

export class ImageInputError extends Error {}

function object(value: unknown, name: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ImageInputError(`${name}必须是对象。`);
  }
  return value as Record<string, unknown>;
}

function choice<T extends string>(value: unknown, choices: readonly T[], name: string): T {
  if (!choices.some(item => item === value)) throw new ImageInputError(`${name}选项无效。`);
  return value as T;
}

function integer(value: unknown, min: number, max: number, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ImageInputError(`${name}必须是 ${min}–${max} 的整数。`);
  }
  return value;
}

function parseResize(value: unknown): Resize {
  if (value === undefined) return { mode: 'none' };
  const fields = object(value, '尺寸设置');
  const mode = choice(fields.mode, ['none', 'fit', 'crop'] as const, '尺寸模式');
  if (mode === 'none') return { mode };
  const resize: Resize = { mode };
  if (fields.width !== undefined) resize.width = integer(fields.width, 1, maxSide, '宽度');
  if (fields.height !== undefined) resize.height = integer(fields.height, 1, maxSide, '高度');
  if (mode === 'crop' && (!resize.width || !resize.height)) throw new ImageInputError('裁剪需要宽度和高度。');
  if (!resize.width && !resize.height) throw new ImageInputError('等比缩放需要至少一个边长。');
  return resize;
}

export function parseOptions(value: unknown): ImageOptions {
  const { format = 'webp', quality = 80, resize, watermark } = object(value, '处理参数');
  const options: ImageOptions = {
    format: choice(format, formats, '输出格式'),
    quality: integer(quality, 1, 100, '画质'),
    resize: parseResize(resize),
  };
  if (watermark !== undefined) {
    const fields = object(watermark, '水印设置');
    const text = typeof fields.text === 'string' ? fields.text.trim() : '';
    if (!/[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(text) || Array.from(text).length > 200
      || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(text)) {
      throw new ImageInputError('水印文字须为 1–200 个有效字符。');
    }
    options.watermark = {
      text,
      fontSize: integer(fields.fontSize, 1, 512, '水印字号'),
      opacity: integer(fields.opacity, 0, 100, '水印透明度'),
      position: choice(fields.position, positions, '水印位置'),
    };
  }
  return options;
}

function targetSize(metadata: sharp.Metadata, resize: Resize) {
  const { width, height, orientation = 1 } = metadata;
  if (!width || !height) throw new ImageInputError('无法读取图片尺寸。');
  const [w, h] = orientation >= 5 && orientation <= 8 ? [height, width] : [width, height];
  if (resize.mode === 'none') return { width: w, height: h };
  if (resize.mode === 'crop') return { width: resize.width!, height: resize.height! };
  const scale = Math.min((resize.width ?? Infinity) / w, (resize.height ?? Infinity) / h);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

async function renderText(mark: Watermark, width: number, height: number) {
  const escaped = mark.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const text: sharp.CreateText = {
    text: `<span foreground="white">${escaped}</span>`, dpi: 72, rgba: true, wrap: 'word-char',
  };
  // Measure wrapping at a small scale first. A long line or a very narrow target
  // can otherwise allocate a glyph bitmap many times taller than the output.
  const requested = Math.min(mark.fontSize, width, height);
  const sample = Math.min(16, requested);
  const probe = await sharp({ text: {
    ...text, font: `sans ${sample}`, width: Math.max(1, Math.round(width * sample / requested)),
  } }).metadata();
  const scale = Math.min(width / probe.width!, height / probe.height!);
  const size = Math.max(1, Math.min(requested, Math.floor(sample * scale)));
  return sharp({ text: { ...text, font: `sans ${size}`, width } })
    .resize({ width, height, fit: 'inside', withoutEnlargement: true })
    .png().toBuffer({ resolveWithObject: true });
}

async function watermarkLayer(mark: Watermark, width: number, height: number): Promise<sharp.OverlayOptions> {
  const edge = Math.min(width, height);
  const gap = Math.min(Math.round(mark.fontSize * 0.55), Math.floor((edge - 1) / 4));
  const shadowOffset = Math.min(Math.max(1, Math.round(mark.fontSize / 24)), Math.floor((edge - 1) / 4));
  const textWidth = Math.min(maxSide, width - 2 * gap - shadowOffset);
  const textHeight = Math.min(maxSide, height - 2 * gap - shadowOffset);
  const glyphs = await renderText(mark, textWidth, textHeight);

  const shadow = await sharp(glyphs.data).linear([0, 0, 0, 0.8], [0, 0, 0, 0]).png().toBuffer();
  const label = await sharp({ create: {
    width: glyphs.info.width + 2 * gap + shadowOffset,
    height: glyphs.info.height + 2 * gap + shadowOffset,
    channels: 4, background: 'transparent',
  } }).composite([
    { input: shadow, left: gap + shadowOffset, top: gap + shadowOffset },
    { input: glyphs.data, left: gap, top: gap },
  ]).png().toBuffer();
  const input = mark.opacity === 100 ? label
    : await sharp(label).linear([1, 1, 1, mark.opacity / 100], [0, 0, 0, 0]).png().toBuffer();
  return mark.position === 'tile' ? { input, tile: true, gravity: 'northwest' } : { input, gravity: mark.position };
}

function encode(pipeline: sharp.Sharp, { format, quality }: ImageOptions): sharp.Sharp {
  switch (format) {
    case 'jpg': return pipeline.flatten({ background: 'white' }).jpeg({ quality, mozjpeg: true });
    case 'webp': return pipeline.webp({ quality });
    case 'avif': return pipeline.avif({ quality, effort: 4 });
    case 'png':
      return quality === 100 ? pipeline.png({ compressionLevel: 9 }) : pipeline.png({
        palette: true, quality, colours: Math.max(2, Math.round(256 * quality / 100)), compressionLevel: 9,
      });
  }
}

export async function processImage(input: Buffer, options: ImageOptions): Promise<{ data: Buffer; width: number; height: number }> {
  try {
    const pipeline = sharp(input, { limitInputPixels: maxPixels });
    const metadata = await pipeline.metadata();
    if (!(metadata.format === 'jpeg' || metadata.format === 'png' || metadata.format === 'webp'
      || (metadata.format === 'heif' && metadata.compression === 'av1'))) {
      throw new ImageInputError('请选择 PNG、JPG、WebP 或 AVIF 图片。');
    }
    const { width, height } = targetSize(metadata, options.resize);
    if (width * height > maxPixels) throw new ImageInputError('输出图片超过 6400 万像素，请减小尺寸。');
    if (options.format === 'webp' && Math.max(width, height) > maxSide) {
      throw new ImageInputError(`WebP 输出边长不能超过 ${maxSide} 像素。`);
    }
    pipeline.rotate();
    if (options.resize.mode !== 'none') {
      pipeline.resize(width, height, { fit: options.resize.mode === 'crop' ? 'cover' : 'fill', position: 'centre' });
    }
    if (options.watermark && options.watermark.opacity > 0) {
      pipeline.composite([await watermarkLayer(options.watermark, width, height)]);
    }
    const { data, info } = await encode(pipeline, options).toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch (error) {
    if (error instanceof ImageInputError) throw error;
    throw new ImageInputError('无法读取或编码图片，请检查文件完整性及尺寸（最多 6400 万像素）。', { cause: error });
  }
}
