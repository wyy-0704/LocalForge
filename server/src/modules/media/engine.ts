import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { unpackedPath } from '../../runtime-path.js';
import type Ffmpeg from 'fluent-ffmpeg';
import type { MediaOptions } from './options.js';

const require = createRequire(import.meta.url);
const execute = promisify(execFile);
const unavailable = '本机 FFmpeg 不可用，请检查 ffmpeg-static 和 fluent-ffmpeg 是否已正确安装。';

// Only single-file containers are accepted. Playlists, scripts, and network
// protocols must never be interpreted as additional sources for an upload.
const fileInput = [
  '-protocol_whitelist', 'file',
  '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,flv,mpeg,mpegts,mpegvideo,m4v,h264,hevc,ivf,ogg,rm,mp3,aac,ac3,eac3,flac,wav,aiff,amr,ape,gif',
  '-threads', '2',
];

function loadEngine() {
  try {
    const binary: unknown = process.env.FFMPEG_BIN || require('ffmpeg-static');
    const fluent = require('fluent-ffmpeg') as typeof Ffmpeg;
    if (typeof binary === 'string' && typeof fluent === 'function') return { binary: unpackedPath(binary), fluent };
  } catch {
    // Both packages are optional at server startup.
  }
  throw new Error(unavailable);
}

export async function detectEnvironment(): Promise<{ available: boolean; message: string }> {
  try {
    const { binary } = loadEngine();
    const result = await execute(binary, ['-version'], { timeout: 5000, windowsHide: true });
    const version = /^ffmpeg version (\S+)/.exec(result.stdout)?.[1];
    if (version) return { available: true, message: `FFmpeg ${version} 已就绪。` };
  } catch {
    // Missing package, incompatible executable and failed startup use the same UI state.
  }
  return { available: false, message: unavailable };
}

async function sourceDuration(binary: string, input: string, operation: MediaOptions['operation'], signal: AbortSignal) {
  const audio = operation === 'audio';
  const args = ['-hide_banner', '-nostdin', ...fileInput, '-i', input,
    '-map', audio ? '0:a:0' : '0:V:0', '-c', 'copy'];
  const settings = { windowsHide: true, signal, maxBuffer: 1024 * 1024 };
  try {
    const { stderr } = await execute(binary, [...args, '-t', '0', '-f', 'null', '-'],
      { ...settings, timeout: 30000 });
    const match = /^  Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/m.exec(stderr);
    const seconds = match && Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    if (seconds && seconds > 0) return seconds;
    // A GIF has its own progress denominator. Its encoded frames also verify
    // the interval when a recorder has omitted the container duration.
    if (operation === 'gif') return 0;

    // Some browser-recorded WebM files omit the duration. Scan timestamps by
    // remuxing packets to a null sink, without decoding a second time.
    const { stdout } = await execute(binary,
      [...args, '-loglevel', 'error', '-nostats', '-stats_period', '3600', '-progress', 'pipe:1', '-f', 'null', '-'], settings);
    const last = [...stdout.matchAll(/^out_time_us=(\d+)/gm)].at(-1);
    if (last && Number(last[1]) > 0) return Number(last[1]) / 1_000_000;
  } catch (error) {
    signal.throwIfAborted();
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === 'ENOENT' || failure.code === 'EACCES') throw new Error(unavailable);
    if (/matches no streams/i.test(failure.stderr ?? '')) {
      throw new Error(audio ? '文件中没有可提取的音轨。' : '文件中没有可转换的视频画面。');
    }
    throw new Error('无法读取媒体文件，请检查文件格式及内容是否完整。');
  }
  throw new Error('无法确定媒体时长，请检查文件是否包含有效的音视频内容。');
}

const presets = {
  high: { crf: 18, audio: '192k', longEdge: 0 },
  balanced: { crf: 24, audio: '128k', longEdge: 1280 },
  small: { crf: 32, audio: '64k', longEdge: 854 },
} as const;

function configure(command: Ffmpeg.FfmpegCommand, options: MediaOptions) {
  command.outputOptions('-map_metadata', '-1', '-map_chapters', '-1', '-threads', '2',
    '-abort_on', 'empty_output', '-nostats', '-stats_period', '0.25', '-progress', 'pipe:2',
    '-filter_threads', '2', '-filter_complex_threads', '1');
  if (options.operation === 'mp4') {
    const { crf, audio, longEdge } = presets[options.preset];
    const factor = longEdge ? `min(1,${longEdge}/max(iw,ih))` : '1';
    const scale = `scale=w='max(2,trunc(iw*${factor}/2)*2)':h='max(2,trunc(ih*${factor}/2)*2)'`;
    command.format('mp4').videoCodec('libx264').audioCodec('aac').audioBitrate(audio)
      .outputOptions('-map', '0:V:0', '-map', '0:a:0?', '-vf', scale, '-crf', String(crf),
        '-preset', 'medium', '-pix_fmt', 'yuv420p', '-movflags', '+faststart');
  } else if (options.operation === 'audio') {
    command.noVideo().format(options.format).outputOptions('-map', '0:a:0');
    if (options.format === 'mp3') command.audioCodec('libmp3lame').audioQuality(2);
    else command.audioCodec('pcm_s16le');
  } else {
    // Keep the frame already on screen at the seek point. The FPS filter drops
    // negative timestamps, and output duration stops decoding at the clip end.
    command.seekInput(options.start).inputOptions('-noaccurate_seek');
    const scale = `scale=${options.width}:'max(1,round(${options.width}/dar))':flags=lanczos`;
    const graph = `[0:V:0]fps=${options.fps}:start_time=0,${scale},setsar=1,split[im][colors];`
      + '[colors]palettegen=stats_mode=single[palette];[im][palette]paletteuse=new=1:dither=sierra2_4a[gif]';
    command.noAudio().format('gif').duration(options.end - options.start)
      .outputOptions('-filter_complex', graph, '-map', '[gif]', '-loop', '0');
  }
}

export async function transcode(
  input: string, output: string, options: MediaOptions, signal: AbortSignal,
  onProgress: (percent: number) => void,
): Promise<void> {
  signal.throwIfAborted();
  const { binary, fluent } = loadEngine();
  const sourceSeconds = await sourceDuration(binary, input, options.operation, signal);
  signal.throwIfAborted();
  if (options.operation === 'gif' && sourceSeconds > 0 &&
      (options.start >= sourceSeconds || options.end > sourceSeconds + 0.005)) {
    throw new Error(`所选片段超出媒体时长（${sourceSeconds.toFixed(2)} 秒）。`);
  }
  const duration = options.operation === 'gif' ? options.end - options.start : sourceSeconds;
  const command = fluent(input).setFfmpegPath(binary).inputOptions(...fileInput).output(output);
  configure(command, options);

  await new Promise<void>((resolve, reject) => {
    let started = false;
    let lastPercent = -1;
    let frames = 0;
    const cancel = () => { if (started) command.kill('SIGKILL'); };
    const finish = (error?: Error) => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) reject(signal.reason);
      else if (error) {
        const message = /codec .* is not available/i.test(error.message)
          ? '本机 FFmpeg 缺少所选格式的编码器。' : '转码失败，请检查源文件及可用磁盘空间。';
        reject(new Error(message, { cause: error }));
      } else if (options.operation === 'gif' && frames < Math.floor(duration * options.fps + 1e-6)) {
        // A longer audio track may extend the container beyond its final video frame.
        reject(new Error('所选片段超出视频画面的实际时长。'));
      } else resolve();
    };
    signal.addEventListener('abort', cancel, { once: true });
    command.once('start', () => {
      started = true;
      if (signal.aborted) cancel();
    });
    // Machine-readable progress avoids fluent's optional external ffprobe discovery.
    command.on('stderr', (line: string) => {
      if (options.operation === 'gif' && /^frame=\d+$/.test(line)) frames = Number(line.slice(6));
      const mark = /^out_time_us=(\d+)$/.exec(line);
      if (!mark || signal.aborted) return;
      const percent = Math.min(99, Math.floor(Number(mark[1]) / (duration * 10000)));
      if (percent > lastPercent) {
        lastPercent = percent;
        onProgress(percent);
      }
    });
    command.once('error', finish).once('end', () => finish());
    command.run();
  });
}
