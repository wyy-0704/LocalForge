import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { UpdateState } from './bridge-types.js';
import { UpdateController, type UpdateEngine } from './update-controller.js';

function fixture() {
  const events = new EventEmitter();
  const calls: string[] = [];
  const states: UpdateState[] = [];
  const engine: UpdateEngine = Object.assign(events, {
    autoDownload: true, autoInstallOnAppQuit: true,
    async checkForUpdates() {
      calls.push('check');
      return { isUpdateAvailable: true, updateInfo: { version: '1.1.0', releaseNotes: '<p>导出改进</p><p>修复 A &amp; B</p>' } };
    },
    async downloadUpdate() {
      calls.push('download');
      for (const percent of [20, 80, 40, 100]) events.emit('download-progress', { percent });
      return ['cached-installer.exe'];
    },
    quitAndInstall() { calls.push('install'); },
  });
  const updates = new UpdateController('1.0.0', async () => engine, state => states.push(state),
    async () => { await nextTurn(); calls.push('close server'); },
    async () => { calls.push('restore server'); });
  return { engine, events, calls, states, updates };
}

test('显式确认后下载和安装，重复请求共用检查、下载和服务关闭', async () => {
  const { engine, calls, states, updates } = fixture();
  assert.equal(updates.check().status, 'checking');
  updates.check();
  await nextTurn();
  assert.equal(updates.snapshot.status, 'available');
  assert.equal(updates.snapshot.releaseNotes, '导出改进\n修复 A & B');
  assert.equal(engine.autoDownload, false);
  assert.equal(engine.autoInstallOnAppQuit, false);
  assert.deepEqual(calls, ['check']);
  await assert.rejects(updates.quitAndInstall(), /下载/);
  updates.download();
  updates.download();
  updates.check();
  await nextTurn();
  assert.equal(updates.snapshot.status, 'downloaded');
  assert.deepEqual(states.filter(s => s.status === 'downloading').map(s => s.progress), [0, 20, 80, 100]);
  assert.deepEqual(states.map(s => s.revision), states.map((_s, i) => i + 1));
  await Promise.all([updates.quitAndInstall(), updates.quitAndInstall()]);
  assert.deepEqual(calls, ['check', 'download', 'close server', 'install']);
});

test('离线检查失败可重试；没有新版本时不会下载', async () => {
  const { engine, updates } = fixture();
  engine.checkForUpdates = async () => { throw new Error('offline fixture'); };
  updates.check(true);
  await nextTurn();
  assert.equal(updates.snapshot.status, 'idle');
  assert.equal(updates.snapshot.message, '');
  updates.check(true);
  updates.check(); // A manual check can join an in-flight automatic one.
  await nextTurn();
  assert.equal(updates.snapshot.message, 'offline fixture');
  engine.checkForUpdates = async () => ({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } });
  updates.check();
  await nextTurn();
  assert.equal(updates.snapshot.status, 'not-available');
  assert.throws(() => updates.download(), /检查/);
});

test('下载校验失败时禁止安装；安装程序报错后恢复服务', async () => {
  const { engine, events, calls, updates } = fixture();
  const download = engine.downloadUpdate;
  engine.downloadUpdate = async () => { throw new Error('checksum mismatch'); };
  updates.check(); await nextTurn();
  updates.download(); await nextTurn();
  assert.equal(updates.snapshot.message, 'checksum mismatch');
  await assert.rejects(updates.quitAndInstall(), /下载/);
  engine.downloadUpdate = download;
  updates.check(); await nextTurn();
  updates.download(); await nextTurn();
  engine.quitAndInstall = () => { events.emit('error', new Error('installer refused')); };
  await updates.quitAndInstall();
  assert.equal(updates.snapshot.status, 'error');
  assert.equal(updates.snapshot.message, 'installer refused');
  assert.deepEqual(calls.slice(-2), ['close server', 'restore server']);
});
