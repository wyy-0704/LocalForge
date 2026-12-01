import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import { basename, join, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, shell, type DownloadItem, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { UpdateController } from './update-controller.js';

type LocalServer = { server: Server; close(): Promise<void> };
type ServerModule = { startServer(options: { port: number; dataDir: string; clientDist: string }): Promise<LocalServer> };

let window: BrowserWindow | null = null;
let origin = '';
let running: Promise<LocalServer> | undefined;
let stopping: Promise<void> | undefined;
let quitting = false;
let allowQuit = false;
let automaticCheck: NodeJS.Timeout | undefined;

function localUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && url.origin === origin && !url.username && !url.password;
  } catch { return false; }
}

function openExternal(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { return; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
  void shell.openExternal(url.href).catch(error => console.error('无法打开外部链接', error));
}

function configureWindow(win: BrowserWindow) {
  const contents = win.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (localUrl(url)) void win.loadURL(url).catch(error => console.error('无法打开工作台页面', error));
    else openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-frame-navigate', event => {
    if (localUrl(event.url)) return;
    event.preventDefault();
    if (event.isMainFrame) openExternal(event.url);
  });
  contents.on('will-redirect', event => {
    if (!localUrl(event.url)) event.preventDefault();
  });
  const session = contents.session;
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  const download = (event: Electron.Event, item: DownloadItem, source: WebContents) => {
    // Image ZIP exports use a local blob URL; API downloads carry an attachment filename.
    const url = item.getURL();
    if (source !== contents || !localUrl(contents.getURL()) || !(localUrl(url) || url.startsWith('blob:' + origin + '/'))) {
      event.preventDefault();
      return;
    }
    const filename = basename(win32.basename(item.getFilename())).replace(/[<>:"|?*\x00-\x1f]/g, '_') || 'LocalForge 导出文件';
    item.setSaveDialogOptions({ title: '保存导出文件', defaultPath: join(app.getPath('downloads'), filename) });
  };
  session.on('will-download', download);
  win.once('closed', () => { session.off('will-download', download); });
}

async function startLocal() {
  const root = app.getAppPath();
  const serverRoot = root.endsWith('.asar') ? root + '.unpacked' : root;
  const clientDist = join(root, 'client', 'dist');
  if (!existsSync(join(clientDist, 'index.html'))) throw new Error('缺少前端构建文件，请先构建 LocalForge。');
  const service: ServerModule = await import(pathToFileURL(join(serverRoot, 'server', 'dist', 'index.js')).href);
  const instance = await service.startServer({ port: 0, dataDir: join(app.getPath('userData'), 'data'), clientDist });
  const address = instance.server.address();
  if (!address || typeof address === 'string') {
    await instance.close();
    throw new Error('无法取得工作台的本地端口。');
  }
  origin = 'http://127.0.0.1:' + address.port;
  return instance;
}

function stopLocal(): Promise<void> {
  if (!running) return Promise.resolve();
  stopping ??= running.then(instance => instance.close(), () => undefined).finally(() => {
    running = undefined;
    stopping = undefined;
  });
  return stopping;
}

async function showWorkbench() {
  running ??= startLocal();
  await running;
  if (quitting) return;
  if (!window || window.isDestroyed()) {
    const win = new BrowserWindow({
      width: 1280, height: 800, minWidth: 1024, minHeight: 680, show: false,
      title: 'LocalForge', autoHideMenuBar: true, icon: join(app.getAppPath(), 'desktop', 'assets', 'icon.ico'),
      webPreferences: { preload: join(__dirname, 'preload.js'), nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    window = win;
    configureWindow(win);
    win.on('close', event => {
      if (allowQuit) return;
      event.preventDefault();
      if (!quitting) app.quit();
    });
    win.once('ready-to-show', () => { if (!quitting) win.show(); });
    win.once('closed', () => { if (window === win) window = null; });
  }
  await window.loadURL(origin);
}

function trustedCaller(event: IpcMainInvokeEvent) {
  const contents = window?.webContents;
  const frame = event.senderFrame;
  return !quitting && contents && !contents.isDestroyed() && event.sender === contents &&
    frame !== null && frame === contents.mainFrame && localUrl(frame.url);
}

function initializeUpdates() {
  const updates = new UpdateController(app.getVersion(), async () => {
    if (!app.isPackaged) throw new Error('开发模式未启用更新，请使用安装版 LocalForge。');
    // electron-updater exposes autoUpdater as a lazy CommonJS property.
    const updater = (await import('electron-updater')).default.autoUpdater;
    // Manual failures are displayed by the controller. Background checks should stay silent offline.
    updater.logger = null;
    return updater;
  }, state => {
    const contents = window?.webContents;
    if (contents && !contents.isDestroyed() && localUrl(contents.getURL())) contents.send('localforge:update:state', state);
  }, stopLocal, async () => { if (!quitting) await showWorkbench(); });

  const actions = {
    getVersion: () => app.getVersion(),
    getUpdateState: () => updates.snapshot,
    checkForUpdates: () => updates.check(),
    downloadUpdate: () => updates.download(),
    quitAndInstall: () => updates.quitAndInstall(),
  };
  for (const [name, action] of Object.entries(actions)) {
    ipcMain.handle('localforge:' + name, (event, ...args: unknown[]) => {
      if (args.length || !trustedCaller(event)) throw new Error('无效的工作台请求。');
      return action();
    });
  }
  return updates;
}

function startupFailed(error: unknown) {
  if (quitting) return;
  const message = error instanceof Error ? error.message : String(error);
  dialog.showErrorBox('LocalForge 启动失败', message);
  app.quit();
}

app.setName('LocalForge');
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window || window.isDestroyed() || quitting) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (allowQuit) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    clearTimeout(automaticCheck);
    void stopLocal().catch(error => console.error('关闭本地服务失败', error)).finally(() => {
      allowQuit = true;
      app.quit();
    });
  });
  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    const updates = initializeUpdates();
    await showWorkbench();
    if (app.isPackaged && !quitting) {
      automaticCheck = setTimeout(() => {
        if (updates.snapshot.status === 'idle') updates.check(true);
      }, 3000);
    }
  }).catch(startupFailed);
}
