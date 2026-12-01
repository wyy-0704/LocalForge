const { writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const rcedit = require('rcedit');

const publish = { provider: 'github', owner: 'wyy-0704', repo: 'LocalForge', releaseType: 'draft' };

module.exports = {
  appId: 'com.localforge.desktop',
  productName: 'LocalForge',
  electronDist: require('./electron-runtime.cjs').archive,
  directories: { output: 'release', buildResources: 'desktop/assets' },
  files: [
    'desktop/dist/**', 'desktop/package.json', 'desktop/assets/icon.ico',
    'server/dist/**', 'server/package.json', 'client/dist/**',
    '!node_modules/@localforge/**', '!**/*.test.*', '!**/*.d.ts', '!**/*.d.mts',
  ],
  // Workers and FFmpeg use real filesystem paths. All their transitive modules
  // must resolve in the same physical tree as the entry and its package scope.
  asarUnpack: ['server/dist/**', 'server/package.json', '**/node_modules/**'],
  npmRebuild: false,
  forceCodeSigning: false,
  win: {
    target: 'nsis', icon: 'desktop/assets/icon.ico', executableName: 'LocalForge',
    verifyUpdateCodeSignature: false, signAndEditExecutable: false,
  },
  nsis: {
    oneClick: false,
    differentialPackage: true,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    artifactName: 'LocalForge-Setup-${version}.${ext}',
  },
  publish,
  async afterPack({ appOutDir, packager, targets }) {
    // The unsigned Windows build only needs the resource editor. The signing
    // toolkit also extracts macOS symlinks, which requires privileges on Windows.
    const { version, productName, updaterCacheDirName } = packager.appInfo;
    await rcedit(join(appOutDir, 'LocalForge.exe'), {
      icon: join(__dirname, 'assets/icon.ico'), 'file-version': version, 'product-version': version,
      'version-string': { ProductName: productName, FileDescription: productName, OriginalFilename: 'LocalForge.exe' },
    });
    // Builder writes this itself for NSIS, but omits it for the runnable directory target.
    if (targets.every(target => target.name === 'dir')) {
      await writeFile(join(appOutDir, 'resources/app-update.yml'), JSON.stringify({ ...publish, updaterCacheDirName }, null, 2));
    }
  },
};
