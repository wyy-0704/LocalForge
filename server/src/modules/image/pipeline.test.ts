import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { ImageInputError, parseOptions, processImage, type ImageOptions } from './pipeline.js';

let photograph: Buffer;
let black: Buffer;
const whiteText = { text: '图 & <Mark>', fontSize: 18, opacity: 100, position: 'center' } as const;
const png: ImageOptions = { format: 'png', quality: 100, resize: { mode: 'none' } };

beforeAll(async () => {
  const width = 240, height = 160;
  const pixels = Buffer.alloc(width * height * 3);
  let seed = 8191;
  for (let i = 0; i < pixels.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[i] = seed >>> 24;
  }
  photograph = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
  black = await sharp({ create: { width: 360, height: 240, channels: 3, background: 'black' } }).png().toBuffer();
});

describe('Sharp 图片处理', () => {
  it.each([
    ['jpg', 'jpeg'], ['png', 'png'], ['webp', 'webp'], ['avif', 'heif'],
  ] as const)('生成真正的 %s 文件，并能将其作为输入重新编码', async (format, expected) => {
    const result = await processImage(photograph, { ...png, format });
    const meta = await sharp(result.data).metadata();
    expect(meta).toMatchObject({ format: expected, width: 240, height: 160 });
    if (format === 'avif') expect(meta.compression).toBe('av1');
    const converted = await processImage(result.data, { ...png, format: 'webp' });
    expect((await sharp(converted.data).metadata()).format).toBe('webp');
  });

  it.each(['jpg', 'webp', 'avif', 'png'] as const)('%s 的低画质设置实际减少字节数', async format => {
    const low = await processImage(photograph, { ...png, format, quality: 10 });
    const high = await processImage(photograph, { ...png, format, quality: 100 });
    expect(low.data.length).toBeLessThan(high.data.length);
    expect(low.data.length).toBeLessThan(photograph.length);
  });

  it('按单边或边界框等比缩放，自动识别 EXIF 方向', async () => {
    const rotated = await sharp(photograph).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const original = await processImage(rotated, png);
    expect([original.width, original.height]).toEqual([160, 240]);
    for (const resize of [{ width: 90, height: 90 }, { height: 90 }, { width: 60 }]) {
      const result = await processImage(rotated, { ...png, resize: { mode: 'fit', ...resize } });
      expect([result.width, result.height]).toEqual([60, 90]);
    }
  });

  it('裁出中央区域并保留像素，边缘图案随裁剪移除', async () => {
    const cropped = await processImage(photograph, { ...png, resize: { mode: 'crop', width: 160, height: 160 } });
    const expected = await sharp(photograph).extract({ left: 40, top: 0, width: 160, height: 160 }).raw().toBuffer();
    expect((await sharp(cropped.data).raw().toBuffer()).equals(expected)).toBe(true);
  });

  it('保留透明 PNG，并以白色填充 JPEG 透明区域', async () => {
    const transparent = await sharp({ create: { width: 12, height: 12, channels: 4, background: 'transparent' } }).png().toBuffer();
    const original = await processImage(transparent, png);
    expect((await sharp(original.data).raw().toBuffer())[3]).toBe(0);
    const converted = await processImage(transparent, { ...png, format: 'jpg' });
    const pixel = await sharp(converted.data).raw().toBuffer();
    expect([...pixel.subarray(0, 3)]).toEqual([255, 255, 255]);
  });

  it('拒绝损坏的图像和实际编码不在支持范围内的图像', async () => {
    const gif = await sharp(photograph).gif().toBuffer();
    for (const invalid of [gif, Buffer.from('fake.jpg'), photograph.subarray(0, 80)]) {
      await expect(processImage(invalid, png)).rejects.toBeInstanceOf(ImageInputError);
    }
  });
});

async function markedPixels(watermark: NonNullable<ImageOptions['watermark']>) {
  const result = await processImage(black, { ...png, watermark });
  const { data, info } = await sharp(result.data).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const cells = new Set<number>();
  let count = 0, peak = 0;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const intensity = data[(y * info.width + x) * info.channels];
      if (intensity > 0) {
        count++;
        peak = Math.max(peak, intensity);
        cells.add(Math.floor(y * 3 / info.height) * 3 + Math.floor(x * 3 / info.width));
      }
    }
  }
  return { cells, count, peak };
}

describe('文字水印', () => {
  const grid = ['northwest', 'north', 'northeast', 'west', 'center', 'east', 'southwest', 'south', 'southeast'] as const;
  it.each(grid.map((position, cell) => ({ position, cell })))('$position 仅在对应网格绘制可见文字', async ({ position, cell }) => {
    expect((await markedPixels({ ...whiteText, position })).cells).toEqual(new Set([cell]));
  });

  it('平铺覆盖每个区域，字号改变字形面积，透明度改变像素强度', async () => {
    const tiles = await markedPixels({ ...whiteText, position: 'tile' });
    expect(tiles.cells.size).toBe(9);
    const opaque = await markedPixels(whiteText);
    const large = await markedPixels({ ...whiteText, fontSize: 36 });
    expect(large.count).toBeGreaterThan(opaque.count);
    const half = await markedPixels({ ...whiteText, opacity: 50 });
    expect(half.peak).toBeGreaterThan(opaque.peak * 0.45);
    expect(half.peak).toBeLessThan(opaque.peak * 0.55);
    expect((await markedPixels({ ...whiteText, opacity: 0 })).count).toBe(0);
  });

  it.each([
    [1, 1], [2, 3], [16, 16], [1, 1024], [16, 2048], [800, 1000],
  ])('在 %i × %i 的画布上容纳长中文水印和大字号', async (width, height) => {
    const result = await processImage(black, {
      ...png, resize: { mode: 'crop', width, height },
      watermark: { ...whiteText, text: '校验图片水印'.repeat(20) + '\n图'.repeat(50), fontSize: 512, position: 'tile' },
    });
    expect(await sharp(result.data).metadata()).toMatchObject({ width, height, format: 'png' });
  });
});

describe('处理参数', () => {
  it('补全默认值并接受 1 和 100 的端点画质', () => {
    expect(parseOptions({})).toEqual({ format: 'webp', quality: 80, resize: { mode: 'none' } });
    for (const quality of [1, 100]) expect(parseOptions({ quality }).quality).toBe(quality);
  });
  it.each([
    { format: 'gif' }, { quality: 0 }, { quality: 101 }, { quality: 12.5 },
    { resize: { mode: 'fit' } }, { resize: { mode: 'crop', height: 20 } },
    { resize: { mode: 'fit', width: -1 } }, { watermark: { ...whiteText, text: '  ' } },
    { watermark: { ...whiteText, opacity: -1 } }, { watermark: { ...whiteText, position: 'x' } },
    { watermark: { ...whiteText, text: '\u200b' } },
  ])('拒绝无效设置 %j', params => {
    expect(() => parseOptions(params)).toThrow(ImageInputError);
  });
});
