import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DesktopBridge, UpdateState } from './bridge-types.js';

// Sandboxed preloads can require Electron but cannot import application modules at runtime.
function subscribe(listener: (state: UpdateState) => void) {
  const forward = (_event: IpcRendererEvent, state: UpdateState) => listener(state);
  ipcRenderer.on('localforge:update:state', forward);
  return () => { ipcRenderer.removeListener('localforge:update:state', forward); };
}

if (process.isMainFrame) {
  const bridge: DesktopBridge = {
    getVersion: () => ipcRenderer.invoke('localforge:getVersion'),
    getUpdateState: () => ipcRenderer.invoke('localforge:getUpdateState'),
    checkForUpdates: () => ipcRenderer.invoke('localforge:checkForUpdates'),
    downloadUpdate: () => ipcRenderer.invoke('localforge:downloadUpdate'),
    quitAndInstall: () => ipcRenderer.invoke('localforge:quitAndInstall'),
    onUpdateState(listener) {
      if (typeof listener !== 'function') throw new TypeError('更新状态监听器必须是函数。');
      return subscribe(listener);
    },
    onDownloadProgress(listener) {
      if (typeof listener !== 'function') throw new TypeError('下载进度监听器必须是函数。');
      return subscribe(state => {
        if (state.status === 'downloading' || state.status === 'downloaded') listener(state.progress);
      });
    },
  };
  contextBridge.exposeInMainWorld('localforgeDesktop', bridge);
}
