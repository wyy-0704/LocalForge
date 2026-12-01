import { describe, expect, it } from 'vitest';
import { parseOptions } from './options.js';

describe('音视频转码参数', () => {
  it('使用默认预设和音频格式', () => {
    expect(parseOptions({ operation: 'mp4' })).toEqual({ operation: 'mp4', preset: 'balanced' });
    expect(parseOptions({ operation: 'audio' })).toEqual({ operation: 'audio', format: 'mp3' });
  });

  it.each(['high', 'balanced', 'small'])('接受 MP4 预设 %s', preset => {
    expect(parseOptions({ operation: 'mp4', preset })).toEqual({ operation: 'mp4', preset });
  });

  it('将表单小数秒和整数转换为数值，提供 GIF 默认宽度与帧率', () => {
    const clip = { operation: 'gif', start: '0', end: '1.25' };
    expect(parseOptions(clip)).toEqual({ operation: 'gif', start: 0, end: 1.25, fps: 15, width: 640 });
    expect(parseOptions({ ...clip, fps: '60', width: '1920' })).toMatchObject({ fps: 60, width: 1920 });
  });

  it.each([
    null, {}, { operation: 'other' }, { operation: 'mp4', preset: 'fastest' },
    { operation: 'audio', format: 'flac' }, { operation: 'gif', start: 0 },
    ...[
      { start: '' }, { start: -1 }, { end: 0 }, { end: 'Infinity' }, { start: ['0'] },
      { fps: '0' }, { fps: 61 }, { fps: 2.5 }, { width: 15 }, { width: 1921 }, { width: 100.5 },
    ].map(fields => ({ operation: 'gif', start: 0, end: 1, ...fields })),
  ])('拒绝无效参数 %j', input => {
    expect(() => parseOptions(input)).toThrow();
  });
});
