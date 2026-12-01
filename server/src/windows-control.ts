import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The foreground launcher, hidden launcher and npm start all run this same CLI.
// A pipe belongs to this checkout and TCP port; no PID lookup or process kill is needed.
function controlPipe(port: number) {
  const root = realpathSync.native(fileURLToPath(new URL('../../', import.meta.url)));
  const key = createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 32);
  return '\\\\.\\pipe\\localforge-' + key + '-' + port;
}

export async function listenForStop(port: number, shutdown: () => Promise<void>) {
  const control = createServer(socket => {
    socket.setEncoding('ascii');
    socket.on('error', () => socket.destroy());
    socket.setTimeout(1000, () => socket.destroy());
    let request = '';
    function receive(chunk: string) {
      request += chunk;
      if (!'stop\n'.startsWith(request)) return socket.destroy();
      if (request !== 'stop\n') return;
      socket.off('data', receive);
      socket.setTimeout(0);
      void shutdown().then(() => socket.end('stopped\n'), () => socket.end('failed\n'));
    }
    socket.on('data', receive);
  });
  await new Promise<void>((ready, reject) => {
    control.once('error', reject);
    control.listen(controlPipe(port), () => { control.off('error', reject); ready(); });
  });
  control.unref();
  return () => control.close();
}

function requestStop(port: number): Promise<void> {
  return new Promise((done, reject) => {
    const socket = createConnection(controlPipe(port));
    socket.setEncoding('ascii');
    socket.setTimeout(30_000, () => socket.destroy(new Error('等待服务结束当前任务超时。')));
    let reply = '';
    socket.on('connect', () => socket.write('stop\n'));
    socket.on('data', chunk => { reply += chunk; });
    socket.once('error', reject);
    socket.once('end', () => reply === 'stopped\n' ? done() : reject(new Error('服务未能正常停止。')));
  });
}

function portInUse(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
  });
}

async function stopFromConsole() {
  const configured = process.env.LOCALFORGE_API_PORT ?? '4317';
  const port = Number(configured);
  if (!/^\d+$/.test(configured) || port < 1 || port > 65535) throw new Error('LOCALFORGE_API_PORT 须为 1 至 65535 之间的十进制端口号。');
  // A launcher can see the listening socket just before the CLI has bound its control pipe.
  const deadline = Date.now() + 1000;
  for (;;) {
    try {
      await requestStop(port);
      console.log('已停止 LocalForge 工作台（端口 ' + port + '）。');
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (!await portInUse(port)) {
        console.log('LocalForge 工作台未运行（端口 ' + port + '）。');
        return;
      }
      if (Date.now() >= deadline) throw new Error('端口 ' + port + ' 已被占用，未找到本项目的停止通道。未关闭占用端口的进程。');
      await sleep(100);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  stopFromConsole().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
