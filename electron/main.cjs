const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

let mainWindow;
let repositoryPath = '';

function storagePath() {
  return path.join(app.getPath('userData'), 'state.json');
}

function loadStoredRepository() {
  try {
    const value = JSON.parse(fs.readFileSync(storagePath(), 'utf8'));
    repositoryPath = typeof value.repositoryPath === 'string' ? value.repositoryPath : '';
  } catch {
    repositoryPath = '';
  }
}

function saveStoredRepository() {
  fs.mkdirSync(path.dirname(storagePath()), { recursive: true });
  fs.writeFileSync(storagePath(), JSON.stringify({ repositoryPath }, null, 2));
}

function runGit(args) {
  try {
    return execFileSync('/usr/bin/git', args, {
      encoding: 'utf8',
      cwd: repositoryPath || undefined,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    const message = String(error.stdout || error.stderr || error.message || 'Git command failed').trim();
    throw new Error(message);
  }
}

function repositoryInfo() {
  if (!repositoryPath) return null;
  const branch = runGit(['branch', '--show-current']).trim() || 'detached HEAD';
  const commit = runGit(['rev-parse', '--short', 'HEAD']).trim() || '未提交';
  return { path: repositoryPath, branch, commit };
}

function parseStatus(output) {
  return output.split('\n').filter(Boolean).map(line => ({
    status: line.slice(0, 2),
    path: line.slice(3).trim(),
    added: 0,
    deleted: 0,
  }));
}

function parseNameStatus(output) {
  return output.split('\n').filter(Boolean).map(line => {
    const [status, filePath] = line.split('\t');
    return { status, path: filePath, added: 0, deleted: 0 };
  }).filter(change => change.path);
}

function countLines(value) {
  return value ? value.split('\n').length : 0;
}

function changes() {
  let result = parseStatus(runGit(['status', '--short', '--untracked-files=all']));
  if (!result.length) {
    try { result = parseNameStatus(runGit(['diff', 'HEAD^', 'HEAD', '--name-status'])); } catch {}
  }
  for (const change of result) {
    if (change.status === '??') {
      try { change.added = countLines(fs.readFileSync(path.join(repositoryPath, change.path), 'utf8')); } catch {}
    } else {
      try {
        const [added, deleted] = runGit(['diff', 'HEAD', '--numstat', '--', change.path]).trim().split(/\s+/);
        change.added = Number(added) || 0;
        change.deleted = Number(deleted) || 0;
      } catch {}
    }
  }
  return result;
}

function diff(filePath) {
  if (!filePath || path.isAbsolute(filePath) || filePath.includes('..')) throw new Error('文件路径无效');
  let patch = '';
  try { patch = runGit(['diff', '--no-ext-diff', '--unified=3', 'HEAD', '--', filePath]); } catch {}
  if (!patch) {
    try { patch = runGit(['diff', '--no-ext-diff', '--unified=3', 'HEAD^', 'HEAD', '--', filePath]); } catch {}
  }
  if (!patch) {
    const content = fs.readFileSync(path.join(repositoryPath, filePath), 'utf8');
    const lines = content.split('\n');
    if (lines.at(-1) === '') lines.pop();
    patch = `diff --git a/${filePath} b/${filePath}\n--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}\n`;
  }
  return { path: filePath, patch };
}

function registerIpc() {
  ipcMain.handle('repository', () => repositoryPath ? repositoryInfo() : null);
  ipcMain.handle('changes', () => changes());
  ipcMain.handle('diff', (_event, filePath) => diff(filePath));
  ipcMain.handle('choose-repository', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Git 仓库',
      buttonLabel: '打开',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const selected = path.resolve(result.filePaths[0]);
    const root = execFileSync('/usr/bin/git', ['-C', selected, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    repositoryPath = root;
    saveStoredRepository();
    return repositoryInfo();
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 620,
    title: 'GitReviewLite',
    backgroundColor: '#11110f',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => { console.log(`[renderer:${level}] ${sourceId}:${line} ${message}`); });
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => { console.error(`[renderer-load] ${code} ${description} ${url}`); });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'dist', 'index.html'));
}

app.whenReady().then(() => {
  loadStoredRepository();
  registerIpc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
