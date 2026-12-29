import { cp, mkdir, rm, readFile, writeFile, rename, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const version = String(pkg.version || '0.4.0');
const electronDist = process.env.ELECTRON_DIST_DIR
  ? path.resolve(process.env.ELECTRON_DIST_DIR)
  : path.join(root, 'node_modules/electron/dist');

const expectedBinary = process.platform === 'darwin'
  ? path.join(electronDist, 'Electron.app')
  : path.join(electronDist, 'electron.exe');

try {
  await access(expectedBinary);
} catch {
  throw new Error(
    `Electron binary not found at ${expectedBinary}. Run "node node_modules/electron/install.js" (or set ELECTRON_DIST_DIR) first.`
  );
}

async function copyAppSources(appDir) {
  await mkdir(appDir, { recursive: true });
  await cp(path.join(root, 'electron'), path.join(appDir, 'electron'), {
    recursive: true,
    filter: (src) => !src.endsWith('.test.mjs'),
  });
  await cp(path.join(root, 'renderer', 'dist'), path.join(appDir, 'renderer', 'dist'), { recursive: true });
  await cp(path.join(root, 'package.json'), path.join(appDir, 'package.json'));
}

if (process.platform === 'darwin') {
  const source = path.join(electronDist, 'Electron.app');
  const target = process.env.PACKAGE_OUT_DIR
    ? path.resolve(process.env.PACKAGE_OUT_DIR)
    : path.join(root, 'bin/GitReviewLite.app');
  await rm(target, { recursive: true, force: true });
  await mkdir(path.dirname(target), { recursive: true });
  execFileSync('/usr/bin/ditto', [source, target]);
  await copyAppSources(path.join(target, 'Contents/Resources/app'));
  const plistPath = path.join(target, 'Contents/Info.plist');
  const plist = await readFile(plistPath, 'utf8');
  await writeFile(plistPath, plist.replaceAll('<string>Electron</string>', '<string>GitReviewLite</string>'));
  execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleExecutable', '-string', 'Electron', plistPath]);
  execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', 'com.rexleimo.gitreviewlite', plistPath]);
  execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleShortVersionString', '-string', version, plistPath]);
  execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleVersion', '-string', version, plistPath]);
  console.log(target);
} else if (process.platform === 'win32') {
  const target = process.env.PACKAGE_OUT_DIR
    ? path.resolve(process.env.PACKAGE_OUT_DIR)
    : path.join(root, 'bin/GitReviewLite-win32-x64');
  await rm(target, { recursive: true, force: true });
  await mkdir(path.dirname(target), { recursive: true });
  await cp(electronDist, target, { recursive: true });
  await rm(path.join(target, 'resources/default_app.asar'), { force: true });
  await copyAppSources(path.join(target, 'resources/app'));
  const oldExe = path.join(target, 'electron.exe');
  const newExe = path.join(target, 'GitReviewLite.exe');
  await rename(oldExe, newExe);
  console.log(target);
} else {
  throw new Error(`Unsupported packaging platform: ${process.platform}`);
}
