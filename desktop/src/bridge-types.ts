export interface UpdateState {
  revision: number;
  currentVersion: string;
  status: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
  version: string | null;
  releaseNotes: string;
  progress: number;
  message: string;
}

export interface DesktopBridge {
  getVersion(): Promise<string>;
  getUpdateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  downloadUpdate(): Promise<UpdateState>;
  quitAndInstall(): Promise<void>;
  onUpdateState(listener: (state: UpdateState) => void): () => void;
  onDownloadProgress(listener: (percent: number) => void): () => void;
}
