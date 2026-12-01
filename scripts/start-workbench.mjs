// --import runs before Node resolves the server entry, including on a fresh checkout.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { get } from 'node:http';
import { createConnection, createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread } from 'node:worker_threads';

const root = fileURLToPath(new URL('../', import.meta.url));
const silent = process.env.LOCALFORGE_LAUNCH_SILENT === '1';

function report(error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error('LocalForge 启动失败。' + message);
  if (silent) {
    try {
      const dir = resolve(root, process.env.LOCALFORGE_DATA_DIR || 'data');
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, 'launcher-error.log'), '[' + new Date().toISOString() + '] ' + message + '\n');
    } catch (cause) { console.error(cause); }
  }
}

async function readLocal(url, signal) {
  const response = await new Promise((done, reject) => get(url, { signal, agent: false }, done).on('error', reject));
  const parts = [];
  let length = 0;
  for await (const part of response) {
    length += part.length;
    if (length > 256 * 1024) throw new Error('响应过大');
    parts.push(part);
  }
  return { code: response.statusCode, headers: response.headers, body: Buffer.concat(parts).toString('utf8') };
}

async function inspect(origin) {
  const signal = AbortSignal.timeout(1000);
  try {
    const health = await readLocal(origin + '/api/health', signal);
    if (health.code !== 200 || JSON.parse(health.body)?.status !== 'ok') return 'occupied';
    const marker = health.headers['x-localforge-service'];
    if (marker !== undefined) return marker === 'LocalForge' ? 'ready' : 'occupied';
    const home = await readLocal(origin + '/', signal);
    return home.code === 200 && /<title>\s*LocalForge\b/i.test(home.body) && home.body.includes('localforge.svg')
      ? 'legacy' : 'occupied';
  } catch (error) {
    return error.code === 'ECONNREFUSED' ? 'free' : 'occupied';
  }
}

async function reuse(origin) {
  const status = await inspect(origin);
  if (status === 'occupied') throw new Error(origin + ' 已被占用，无法确认该服务为 LocalForge。');
  if (status === 'free') return;
  console.log('工作台已在运行，正在打开 ' + origin);
  if (status === 'legacy') console.log('若要停止旧版服务，请在原启动窗口按 Ctrl+C。');
  const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', origin], {
    windowsHide: true, detached: true, stdio: 'ignore',
  });
  await once(browser, 'spawn');
  browser.unref();
  process.exit(0);
}

// Named pipes release on process exit, even if installation or startup was interrupted.
async function lock(name) {
  const pipe = '\\\\.\\pipe\\localforge-launch-' + name;
  for (;;) {
    const clients = new Set();
    const owner = createServer(socket => {
      clients.add(socket);
      socket.unref();
      socket.on('error', () => socket.destroy());
      socket.once('close', () => clients.delete(socket));
    });
    owner.listen(pipe);
    try {
      await once(owner, 'listening');
      owner.unref();
      return () => {
        owner.close();
        for (const client of clients) client.destroy();
      };
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
    const waiting = createConnection(pipe);
    waiting.resume();
    waiting.on('error', () => {}); // The owner may have released it between bind and connect.
    await new Promise(done => waiting.once('close', done));
  }
}

async function npm(args) {
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm.cmd', ...args], {
    cwd: root, windowsHide: true, stdio: silent ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  let lastOutput = '';
  if (silent) {
    const remember = part => { lastOutput = (lastOutput + part).slice(-6000); };
    child.stdout.setEncoding('utf8').on('data', remember);
    child.stderr.setEncoding('utf8').on('data', remember);
  }
  const [code] = await once(child, 'close');
  if (code !== 0) throw new Error('npm ' + args.join(' ') + ' 失败。' + lastOutput.trim());
}

const needsInstall = () => !existsSync(join(root, 'node_modules'));
const needsBuild = () => !existsSync(join(root, 'server/dist/index.js')) || !existsSync(join(root, 'client/dist/index.html'));

async function prepare() {
  const checkout = createHash('sha256').update(realpathSync.native(root).toLowerCase()).digest('hex').slice(0, 32);
  const release = await lock('build-' + checkout);
  try {
    if (needsInstall()) {
      console.log('正在安装锁文件中记录的依赖...');
      await npm(['ci', '--include=dev', '--no-audit', '--no-fund']);
    }
    if (needsBuild()) {
      console.log('正在构建前端和服务端...');
      await npm(['run', 'build']);
    }
  } finally { release(); }
}

async function start() {
  const value = process.env.LOCALFORGE_API_PORT ?? '4317';
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) throw new Error('LOCALFORGE_API_PORT 必须为 1 至 65535 的十进制端口号。');
  const origin = 'http://127.0.0.1:' + port;
  const release = await lock('port-' + port);
  try {
    await reuse(origin);
    await prepare();
    process.env.NODE_ENV = 'production';
    process.env.LOCALFORGE_OPEN = '1';
  } catch (error) { release(); throw error; }

  // Return from the preloader so Node runs the absolute server entry in this same process.
  // The timer and lease do not keep a failed/stopped service alive.
  let timer;
  let starting = true;
  function ready() {
    if (!starting) return;
    starting = false;
    clearTimeout(timer);
    unsubscribe('localforge-ready', ready);
    release();
  }
  async function waitForReady() {
    const state = await inspect(origin);
    if (state === 'ready' || state === 'legacy') ready();
    else if (starting) timer = setTimeout(waitForReady, 100).unref();
  }
  subscribe('localforge-ready', ready);
  timer = setTimeout(waitForReady, 350).unref(); // Compatibility with pre-marker builds.
  if (silent) subscribe('localforge-start-error', report);
}

if (isMainThread) {
  try { await start(); }
  catch (error) { report(error); process.exit(1); }
}
