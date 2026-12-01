const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { gunzipSync } = require('node:zlib');

const fromServer = createRequire(path.join(__dirname, '../server/package.json'));
const manifest = fromServer.resolve('ffmpeg-static/package.json');
const packageDir = path.dirname(manifest);
const fromFfmpeg = createRequire(manifest);
const binary = fromServer('ffmpeg-static');

// Official b6.0 release asset used by ffmpeg-static 5.2.0 on win32-ia32.
const release = {
  url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-win32-ia32.gz',
  gzipBytes: 31390495,
  exeBytes: 74250240,
  sha256: 'fb3766af5cc193ca863e15cd4554a33732973209dad5e3c1433b5e291bceb16c',
};

function matchesRelease(bytes) {
  return bytes.length === release.exeBytes &&
    createHash('sha256').update(bytes).digest('hex') === release.sha256;
}

function unpack(bytes) {
  if (bytes.length !== release.gzipBytes) throw new Error('压缩包长度与发行文件不符');
  const executable = gunzipSync(bytes, { maxOutputLength: release.exeBytes });
  if (!matchesRelease(executable)) throw new Error('FFmpeg 校验值与发行文件不符');
  return executable;
}

async function restoreBytes() {
  // Only read the package’s own download cache. Partial downloads may coexist.
  const cache = fromFfmpeg('env-paths')('ffmpeg-static').cache;
  const entries = await fs.readdir(cache, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.body')) continue;
    const file = path.join(cache, entry.name);
    try {
      if ((await fs.stat(file)).size === release.gzipBytes) return unpack(await fs.readFile(file));
    } catch {
      // A cache entry may be incomplete or belong to another release.
    }
  }
  const response = await fetch(release.url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error('下载 FFmpeg 失败，HTTP ' + response.status);
  return unpack(Buffer.from(await response.arrayBuffer()));
}

async function main() {
  if (!binary) throw new Error('ffmpeg-static 未提供当前平台的可执行文件');
  const arch = process.env.npm_config_arch || process.arch;
  const managed = process.platform === 'win32' && arch === 'ia32' &&
    fromServer(manifest).version === '5.2.0' && !process.env.FFMPEG_BIN &&
    (!process.env.FFMPEG_BINARY_RELEASE || process.env.FFMPEG_BINARY_RELEASE === 'b6.0') &&
    path.resolve(binary) === path.join(packageDir, 'ffmpeg.exe');

  if (managed) {
    const target = path.join(await fs.realpath(packageDir), 'ffmpeg.exe');
    const info = await fs.lstat(target).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (info && !info.isFile()) throw new Error('ffmpeg-static 的程序路径不是常规文件');
    if (!info || info.size !== release.exeBytes || !matchesRelease(await fs.readFile(target))) {
      const bytes = await restoreBytes();
      const temporary = target + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(temporary, bytes, { flag: 'wx' });
        await fs.rename(temporary, target);
      } finally {
        await fs.rm(temporary, { force: true });
      }
      console.log('已校验并恢复本项目的 FFmpeg。');
    }
  }
  const version = execFileSync(binary, ['-version'], {
    encoding: 'utf8', timeout: 15000, windowsHide: true,
  }).split(/\r?\n/, 1)[0];
  console.log(version);
}

main().catch(error => {
  console.error('FFmpeg 安装校验失败。' + error.message);
  process.exitCode = 1;
});
