const { existsSync } = require('node:fs');
const { readFile, writeFile } = require('node:fs/promises');
const { dirname, join } = require('node:path');
const { downloadArtifact } = require('@electron/get');
const extract = require('extract-zip');

const electron = require('electron/package.json');
const directory = dirname(require.resolve('electron/package.json'));

// Electron 43 still ships Windows x86, but its default npm installer expects Node 22.
// Download the official, checksum-verified archive with tooling that also runs on Node 20.
function archive({ version, arch, platformName }) {
  return downloadArtifact({
    version, arch, platform: platformName, artifactName: 'electron',
    checksums: require('electron/checksums.json'),
  });
}

async function prepareDevelopmentRuntime() {
  if (process.platform !== 'win32') throw new Error('桌面版当前支持 Windows。');
  const dist = join(directory, 'dist');
  const installed = await readFile(join(dist, 'version'), 'utf8').catch(() => '');
  if (installed.trim().replace(/^v/, '') !== electron.version || !existsSync(join(dist, 'electron.exe'))) {
    const zip = await archive({ version: electron.version, arch: process.arch, platformName: process.platform });
    await extract(zip, { dir: dist });
  }
  await writeFile(join(directory, 'path.txt'), 'electron.exe');
}

module.exports = { archive };
if (require.main === module) {
  prepareDevelopmentRuntime().catch(error => { console.error(error); process.exitCode = 1; });
}
