import type { UpdateState } from './bridge-types.js';

type Notes = string | Array<{ version: string; note: string | null }> | null;
export interface UpdateEngine {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  on(event: 'download-progress', listener: (info: { percent: number }) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string; releaseNotes?: Notes } } | null>;
  downloadUpdate(): Promise<string[]>;
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void;
}

function plainNotes(notes: Notes | undefined) {
  const html = typeof notes === 'string' ? notes : (notes ?? []).map(release => release.note ?? '').join('\n\n');
  return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(?:br\b[^>]*|\/(?:p|li|div|h[1-6]))>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim();
}

export class UpdateController {
  private state: UpdateState;
  private engine?: UpdateEngine;
  private installing = false;
  private silentCheck = false;

  constructor(currentVersion: string, private readonly load: () => Promise<UpdateEngine>,
    private readonly notify: (state: UpdateState) => void,
    private readonly beforeInstall: () => Promise<void>, private readonly restoreAfterInstallFailure: () => Promise<void>) {
    this.state = { revision: 0, status: 'idle', currentVersion, version: null, releaseNotes: '', progress: 0, message: '' };
  }

  get snapshot() { return this.state; }

  private publish(change: Partial<UpdateState>) {
    this.state = { ...this.state, ...change, revision: this.state.revision + 1 };
    this.notify(this.state);
  }

  private fail(error: unknown) {
    this.publish({ status: 'error', message: error instanceof Error ? error.message : '更新请求失败，请重试。' });
  }

  private async getEngine() {
    if (this.engine) return this.engine;
    const engine = await this.load();
    engine.autoDownload = false;
    engine.autoInstallOnAppQuit = false;
    engine.on('download-progress', ({ percent }) => {
      if (this.state.status !== 'downloading' || !Number.isFinite(percent)) return;
      const progress = Math.max(this.state.progress, Math.min(100, Math.round(percent)));
      if (progress !== this.state.progress) this.publish({ progress });
    });
    engine.on('error', error => {
      // Checks and downloads also reject their promise. The installer reports failures via this event.
      if (this.installing) this.installFailed(error);
    });
    this.engine = engine;
    return engine;
  }

  check(silent = false) {
    if (this.state.status === 'checking') {
      if (!silent) this.silentCheck = false;
      return this.state;
    }
    if (this.installing || ['downloading', 'downloaded'].includes(this.state.status)) return this.state;
    this.silentCheck = silent;
    this.publish({ status: 'checking', version: null, releaseNotes: '', message: '', progress: 0 });
    void this.getEngine().then(engine => engine.checkForUpdates()).then(result => {
      if (!result) throw new Error('当前运行环境未启用更新，请使用安装版 LocalForge。');
      if (result.isUpdateAvailable) {
        const { version, releaseNotes } = result.updateInfo;
        this.publish({ status: 'available', version, releaseNotes: plainNotes(releaseNotes) });
      } else {
        this.publish({ status: 'not-available' });
      }
    }).catch(error => {
      if (this.silentCheck) this.publish({ status: 'idle', message: '' });
      else this.fail(error);
    });
    return this.state;
  }

  download() {
    if (this.state.status === 'downloading' || this.state.status === 'downloaded') return this.state;
    if (this.state.status !== 'available' || !this.engine) throw new Error('请先检查可用更新。');
    this.publish({ status: 'downloading', progress: 0, message: '' });
    void Promise.resolve().then(() => this.engine!.downloadUpdate()).then(() => {
      this.publish({ status: 'downloaded', progress: 100 });
    }).catch(error => this.fail(error));
    return this.state;
  }

  async quitAndInstall() {
    if (this.installing) return;
    if (this.state.status !== 'downloaded' || !this.engine) throw new Error('请先完成更新下载。');
    this.installing = true;
    try {
      await this.beforeInstall();
      this.engine.quitAndInstall(false, true);
    } catch (error) {
      this.installFailed(error);
      throw error;
    }
  }

  private installFailed(error: unknown) {
    this.installing = false;
    this.fail(error);
    void this.restoreAfterInstallFailure().catch(reason => this.fail(reason));
  }
}
