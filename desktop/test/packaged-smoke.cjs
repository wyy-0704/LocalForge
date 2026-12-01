// Exercise the packaged Electron process itself, including its ASAR layout and worker runtime.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const fromServer = createRequire(join(__dirname, '../../server/package.json'));
const { PDFDocument } = fromServer('pdf-lib');
const sharp = fromServer('sharp');

async function check(origin) {
  async function request(path, options) {
    const result = await fetch(origin + path, { signal: AbortSignal.timeout(30000), ...options });
    if (!result.ok) throw new Error(path + ' HTTP ' + result.status + ' ' + await result.text());
    return result;
  }
  async function submit(path, name, type, bytes, fields = {}) {
    const form = new FormData();
    form.set('file', new Blob([bytes], { type }), name);
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return (await request(path, { method: 'POST', body: form })).json();
  }
  assert.deepEqual(await (await request('/api/health')).json(), { status: 'ok' });
  const environment = await (await request('/api/media/environment')).json();
  assert.equal(environment.available, true, environment.message);
  const png = await sharp({ create: { width: 16, height: 24, channels: 3, background: 'white' } }).png().toBuffer();
  const image = await submit('/api/image/process', 'sample.png', 'image/png', png, { options: '{"format":"webp"}' });
  const bytes = Buffer.from(await (await request(image.downloadUrl)).arrayBuffer());
  assert.equal((await sharp(bytes).metadata()).format, 'webp');

  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('LocalForge packaged worker');
  const task = await submit('/api/pdf/document/tasks', 'sample.pdf', 'application/pdf', await pdf.save(),
    { mode: 'extract', format: 'txt' });
  const events = await (await request('/api/pdf/document/tasks/' + task.id + '/events')).text();
  const terminal = events.split(/\r?\n/).filter(line => line.startsWith('data:')).at(-1);
  assert.ok(terminal, 'PDF task closed without a progress event');
  const last = JSON.parse(terminal.slice(5));
  assert.equal(last.status, 'success', last.message);
  assert.match(await (await request(last.downloadUrl)).text(), /LocalForge packaged worker/);
}

async function main() {
  const executable = resolve(process.argv[2]);
  await fs.access(executable);
  const profile = await fs.mkdtemp(join(tmpdir(), 'localforge-release-check-'));
  const child = spawn(executable, ['--user-data-dir=' + profile, '--remote-debugging-port=0'], {
    cwd: profile, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  });
  const exited = once(child, 'exit');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
  try {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline && child.exitCode === null) {
      const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(stderr)?.[1];
      if (port) {
        const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json());
        const page = targets.find(t => t.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url));
        if (page) {
          await check(new URL(page.url).origin);
          await fetch('http://127.0.0.1:' + port + '/json/close/' + page.id);
          await Promise.race([exited, delay(10000, null, { ref: false })]);
          assert.equal(child.exitCode, 0, 'Window closed without a clean application exit');
          console.log('Packaged window, health, Sharp, FFmpeg, PDF worker and shutdown passed.');
          return;
        }
      }
      await delay(200);
    }
    throw new Error('Packaged workbench did not open. ' + stderr);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
