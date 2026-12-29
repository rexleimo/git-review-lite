'use strict';

const { app, BrowserWindow, dialog, ipcMain, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const gitService = require('./git-service.cjs');
const codexService = require('./codex-service.cjs');

const MEDIA_SCHEME = 'git-review-media';

if (process.env.GIT_REVIEW_USER_DATA && process.env.GIT_REVIEW_USER_DATA.trim()) {
  app.setPath('userData', path.resolve(process.env.GIT_REVIEW_USER_DATA.trim()));
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

let mainWindow;
let repositoryPath = '';
let recentRepositories = [];

function normalizeRecentList(list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const key = path.resolve(raw).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path.resolve(raw));
    if (out.length >= 10) break;
  }
  return out;
}

function recordRecentRepository(repoRoot) {
  if (!repoRoot) return;
  recentRepositories = normalizeRecentList([repoRoot, ...recentRepositories]);
}

function storagePath() {
  return path.join(app.getPath('userData'), 'state.json');
}

function loadStoredRepository() {
  try {
    const value = JSON.parse(fs.readFileSync(storagePath(), 'utf8'));
    const candidate = typeof value.repositoryPath === 'string' ? value.repositoryPath : '';
    repositoryPath = candidate ? gitService.resolveRepoRoot(candidate) : '';
    recentRepositories = normalizeRecentList(value.recentRepositories);
  } catch {
    repositoryPath = '';
    recentRepositories = [];
  }
  const envRepo = process.env.GIT_REVIEW_REPO ? process.env.GIT_REVIEW_REPO.trim() : '';
  if (envRepo) {
    try {
      repositoryPath = gitService.resolveRepoRoot(envRepo);
    } catch {
      // Ignore invalid override and keep fallback
    }
  }
  if (!repositoryPath) {
    const fallbackCandidate = process.cwd();
    if (fallbackCandidate) {
      try {
        repositoryPath = gitService.resolveRepoRoot(fallbackCandidate);
      } catch {
        repositoryPath = '';
      }
    }
  }
  if (repositoryPath) recordRecentRepository(repositoryPath);
}

function saveStoredRepository() {
  fs.mkdirSync(path.dirname(storagePath()), { recursive: true });
  fs.writeFileSync(
    storagePath(),
    JSON.stringify({ repositoryPath, recentRepositories }, null, 2),
    'utf8'
  );
}

function ensureRepository() {
  if (!repositoryPath) throw new Error('尚未打开 Git 仓库');
  return repositoryPath;
}

function registerIpc() {
  ipcMain.handle('repository', () => {
    if (!repositoryPath) return null;
    try {
      return gitService.getRepositoryInfo(repositoryPath);
    } catch {
      repositoryPath = '';
      return null;
    }
  });

  ipcMain.handle('choose-repository', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Git 仓库',
      buttonLabel: '打开',
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const root = gitService.resolveRepoRoot(result.filePaths[0]);
    repositoryPath = root;
    recordRecentRepository(root);
    saveStoredRepository();
    return gitService.getRepositoryInfo(root);
  });

  ipcMain.handle('commits', (_event, limit, options) => {
    return gitService.getCommits(ensureRepository(), limit, options);
  });

  ipcMain.handle('changes', (_event, scope) => {
    return gitService.getChanges(ensureRepository(), scope);
  });

  ipcMain.handle('file-diff', (_event, payload) => {
    const filePath = typeof payload === 'string' ? payload : payload?.filePath;
    const scope = typeof payload === 'object' && payload !== null ? payload.scope : { mode: 'working' };
    return gitService.getFileDiff(ensureRepository(), filePath, scope);
  });

  ipcMain.handle('repo-files', () => {
    return gitService.listRepoFiles(ensureRepository());
  });

  ipcMain.handle('read-file', (_event, filePath) => {
    return gitService.readRepoFile(ensureRepository(), filePath);
  });

  ipcMain.handle('working-groups', () => {
    return gitService.getWorkingGroups(ensureRepository());
  });

  ipcMain.handle('branches', () => {
    return gitService.getBranches(ensureRepository());
  });

  ipcMain.handle('checkout-branch', (_event, name) => {
    return gitService.checkoutBranch(ensureRepository(), name);
  });

  ipcMain.handle('create-branch', (_event, payload) => {
    const name = typeof payload === 'string' ? payload : payload?.name;
    const startPoint = typeof payload === 'object' && payload !== null ? payload.startPoint : undefined;
    return gitService.createBranch(ensureRepository(), name, startPoint);
  });

  ipcMain.handle('stage-files', (_event, paths) => {
    return gitService.stageFiles(ensureRepository(), paths);
  });

  ipcMain.handle('unstage-files', (_event, paths) => {
    return gitService.unstageFiles(ensureRepository(), paths);
  });

  ipcMain.handle('discard-files', (_event, items) => {
    return gitService.discardFiles(ensureRepository(), items);
  });

  ipcMain.handle('commit-changes', (_event, options) => {
    return gitService.commitChanges(ensureRepository(), options);
  });

  ipcMain.handle('undo-last-commit', () => {
    return gitService.undoLastCommit(ensureRepository());
  });

  ipcMain.handle('revert-commit', (_event, hash) => {
    return gitService.revertCommit(ensureRepository(), hash);
  });

  ipcMain.handle('pull-remote', () => {
    return gitService.pullRemote(ensureRepository());
  });

  ipcMain.handle('push-remote', () => {
    return gitService.pushRemote(ensureRepository());
  });

  ipcMain.handle('fetch-remote', () => {
    return gitService.fetchRemote(ensureRepository());
  });

  ipcMain.handle('apply-file-content', (_event, payload) => {
    const filePath = payload?.filePath;
    const content = payload?.content;
    const markResolved = Boolean(payload?.markResolved);
    return gitService.applyFileContent(ensureRepository(), filePath, content, markResolved);
  });

  ipcMain.handle('file-blame', (_event, payload) => {
    const filePath = typeof payload === 'string' ? payload : payload?.filePath;
    const ref = typeof payload === 'object' && payload !== null ? payload.ref : undefined;
    return gitService.getFileBlame(ensureRepository(), filePath, ref);
  });

  ipcMain.handle('worktrees', () => {
    return gitService.getWorktrees(ensureRepository());
  });

  ipcMain.handle('recent-repos', () => {
    return recentRepositories.map((p) => ({
      path: p,
      name: path.basename(p) || p,
      isCurrent: Boolean(repositoryPath && path.resolve(p).toLowerCase() === path.resolve(repositoryPath).toLowerCase()),
    }));
  });

  ipcMain.handle('switch-repository', (_event, targetPath) => {
    const root = gitService.resolveRepoRoot(String(targetPath || ''));
    repositoryPath = root;
    recordRecentRepository(root);
    saveStoredRepository();
    return gitService.getRepositoryInfo(root);
  });

  ipcMain.handle('read-sqlite', (_event, payload) => {
    const filePath = payload?.filePath;
    return gitService.readSqliteDatabase(ensureRepository(), filePath, {
      table: payload?.table,
      limit: payload?.limit,
      offset: payload?.offset,
    });
  });

  ipcMain.handle('stage-hunk', (_event, payload) => {
    return gitService.stageHunk(ensureRepository(), payload?.filePath, payload?.patchText);
  });

  ipcMain.handle('unstage-hunk', (_event, payload) => {
    return gitService.unstageHunk(ensureRepository(), payload?.filePath, payload?.patchText);
  });

  ipcMain.handle('codex-status', () => {
    return codexService.getStatus(repositoryPath || '');
  });

  ipcMain.handle('codex-threads', (_event, opts = {}) => {
    return codexService.listThreads(opts?.repoRoot || repositoryPath || '', opts?.limit);
  });

  ipcMain.handle('codex-thread-history', (_event, payload = {}) => {
    return codexService.getThreadHistory(payload?.threadId, { limit: payload?.limit });
  });

  ipcMain.handle('codex-dispatch', (_event, payload = {}) => {
    return codexService.dispatchTask({
      ...payload,
      repoRoot: payload?.repoRoot || ensureRepository(),
      openUrlFn: (url) => shell.openExternal(url),
    });
  });

  ipcMain.handle('codex-followup', (_event, payload = {}) => {
    return codexService.sendFollowUp({
      ...payload,
      repoRoot: payload?.repoRoot || ensureRepository(),
    });
  });

  ipcMain.handle('codex-approve', (_event, payload = {}) => {
    return codexService.respondApproval(payload?.requestId, payload?.decision);
  });

  ipcMain.handle('codex-interrupt', (_event, payload = {}) => {
    return codexService.interruptTurn({
      threadId: payload?.threadId,
      turnId: payload?.turnId,
    });
  });

  ipcMain.handle('codex-open-desktop', (_event, payload = {}) => {
    return codexService.openInCodexDesktop({
      ...payload,
      repoRoot: payload?.repoRoot || repositoryPath || '',
      openUrlFn: (url) => shell.openExternal(url),
    });
  });

  ipcMain.handle('codex-events-since', (_event, lastSeq = 0) => {
    return codexService.getEventsSince(lastSeq);
  });
}

function getHttpStatusForError(error) {
  if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return 404;
  if (error && error.code === 'INVALID_RANGE') return 416;
  return 400;
}

function registerMediaProtocol() {
  protocol.handle(MEDIA_SCHEME, (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    let relPath = '';
    try {
      const reqUrl = new URL(request.url);
      if (reqUrl.hostname !== 'repo') {
        return new Response('Invalid media host', { status: 400 });
      }
      const rawPathname = reqUrl.pathname.startsWith('/') ? reqUrl.pathname.slice(1) : reqUrl.pathname;
      relPath = decodeURIComponent(rawPathname);
    } catch {
      return new Response('Invalid media URL', { status: 400 });
    }

    let info;
    try {
      info = gitService.resolveSafeRepoFilePath(ensureRepository(), relPath);
    } catch (error) {
      const status = getHttpStatusForError(error);
      const message = error instanceof Error ? error.message : 'Unable to read file';
      return new Response(message, {
        status,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    const parsedRange = gitService.parseHttpRange(request.headers.get('range'), info.size);
    if (parsedRange.type === 'invalid') {
      return new Response(null, {
        status: 416,
        headers: {
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes */${info.size}`,
          'Cache-Control': 'no-store',
        },
      });
    }

    const start = parsedRange.type === 'ok' ? parsedRange.start : 0;
    const end = parsedRange.type === 'ok' ? parsedRange.end : info.size - 1;
    const status = parsedRange.type === 'ok' ? 206 : 200;
    const contentLength = info.size === 0 ? 0 : (end - start + 1);

    const headers = new Headers({
      'Content-Type': info.mime,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(contentLength),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (parsedRange.type === 'ok') {
      headers.set('Content-Range', `bytes ${start}-${end}/${info.size}`);
    }

    if (request.method === 'HEAD' || contentLength === 0) {
      return new Response(null, { status, headers });
    }

    const stream = parsedRange.type === 'ok'
      ? fs.createReadStream(info.fullPath, { start, end })
      : fs.createReadStream(info.fullPath);

    return new Response(Readable.toWeb(stream), { status, headers });
  });
}

function createWindow() {
  const windowOptions = {
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 620,
    title: 'GitReviewLite',
    backgroundColor: '#FFFFFF',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };

  if (process.platform === 'darwin') {
    windowOptions.titleBarStyle = 'hiddenInset';
  }

  mainWindow = new BrowserWindow(windowOptions);
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error(`[renderer-load] ${code} ${description} ${url}`);
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'dist', 'index.html'));
}

app.whenReady().then(() => {
  loadStoredRepository();
  registerMediaProtocol();
  registerIpc();
  codexService.onEvent((ev) => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('codex-event', ev);
    }
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  codexService.shutdown();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
