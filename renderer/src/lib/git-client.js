const ipc = typeof window !== 'undefined' ? window.gitReview : undefined;

export const isElectron = Boolean(ipc);
export const canChooseRepository = Boolean(ipc && typeof ipc.chooseRepository === 'function');

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message = data?.error || data?.message || `请求失败 (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

function postJson(url, body = {}) {
  return fetchJson(url, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

function buildScopeParams(scope) {
  const params = new URLSearchParams();
  const mode = scope?.mode || 'working';
  params.set('mode', mode);
  if (mode === 'commit' && scope?.commit) {
    params.set('commit', scope.commit);
  }
  return params;
}

export const gitClient = {
  async repository() {
    if (isElectron) return ipc.repository();
    return fetchJson('/api/git/repository');
  },

  async chooseRepository() {
    if (!canChooseRepository) {
      throw new Error('浏览器预览不支持打开本地目录选择器，请在 Electron 桌面端使用。');
    }
    return ipc.chooseRepository();
  },

  async commits(limit = 50, options = {}) {
    if (isElectron) return ipc.commits(limit, options);
    const params = new URLSearchParams({ limit: String(limit) });
    if (options && options.all) params.set('all', '1');
    return fetchJson('/api/git/commits?' + params.toString());
  },

  async changes(scope = { mode: 'working' }) {
    if (isElectron) return ipc.changes(scope);
    const params = buildScopeParams(scope);
    return fetchJson('/api/git/changes?' + params.toString());
  },

  async fileDiff(filePath, scope = { mode: 'working' }) {
    if (isElectron) return ipc.fileDiff(filePath, scope);
    const params = buildScopeParams(scope);
    params.set('path', filePath);
    return fetchJson('/api/git/file-diff?' + params.toString());
  },

  async repoFiles() {
    if (isElectron && typeof ipc.repoFiles === 'function') return ipc.repoFiles();
    return fetchJson('/api/git/files');
  },

  async readFile(filePath) {
    if (isElectron && typeof ipc.readFile === 'function') return ipc.readFile(filePath);
    const params = new URLSearchParams({ path: filePath });
    return fetchJson('/api/git/file?' + params.toString());
  },

  rawFileUrl(filePath) {
    const cleanPath = String(filePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanPath) return '';
    if (isElectron && typeof ipc.rawFileUrl === 'function') {
      return ipc.rawFileUrl(cleanPath);
    }
    const encoded = cleanPath.split('/').map(encodeURIComponent).join('/');
    if (isElectron) {
      return `git-review-media://repo/${encoded}`;
    }
    return '/api/git/raw?path=' + encodeURIComponent(cleanPath);
  },

  async workingGroups() {
    if (isElectron && typeof ipc.workingGroups === 'function') return ipc.workingGroups();
    return fetchJson('/api/git/working-groups');
  },

  async branches() {
    if (isElectron && typeof ipc.branches === 'function') return ipc.branches();
    return fetchJson('/api/git/branches');
  },

  async checkoutBranch(name) {
    if (isElectron && typeof ipc.checkoutBranch === 'function') return ipc.checkoutBranch(name);
    return postJson('/api/git/checkout', { name });
  },

  async createBranch(name, startPoint) {
    if (isElectron && typeof ipc.createBranch === 'function') {
      return ipc.createBranch(name, startPoint);
    }
    return postJson('/api/git/create-branch', startPoint ? { name, startPoint } : { name });
  },

  async stageFiles(paths) {
    if (isElectron && typeof ipc.stageFiles === 'function') return ipc.stageFiles(paths);
    return postJson('/api/git/stage', { paths });
  },

  async unstageFiles(paths) {
    if (isElectron && typeof ipc.unstageFiles === 'function') return ipc.unstageFiles(paths);
    return postJson('/api/git/unstage', { paths });
  },

  async discardFiles(items) {
    if (isElectron && typeof ipc.discardFiles === 'function') return ipc.discardFiles(items);
    return postJson('/api/git/discard', { items });
  },

  async commitChanges({ summary, description = '', amend = false, stageAllIfEmpty = false } = {}) {
    const payload = { summary, description, amend, stageAllIfEmpty };
    if (isElectron && typeof ipc.commitChanges === 'function') return ipc.commitChanges(payload);
    return postJson('/api/git/commit', payload);
  },

  async undoLastCommit() {
    if (isElectron && typeof ipc.undoLastCommit === 'function') return ipc.undoLastCommit();
    return postJson('/api/git/undo-commit', {});
  },

  async revertCommit(hash) {
    if (isElectron && typeof ipc.revertCommit === 'function') return ipc.revertCommit(hash);
    return postJson('/api/git/revert', { hash });
  },

  async pullRemote() {
    if (isElectron && typeof ipc.pullRemote === 'function') return ipc.pullRemote();
    return postJson('/api/git/pull', {});
  },

  async pushRemote() {
    if (isElectron && typeof ipc.pushRemote === 'function') return ipc.pushRemote();
    return postJson('/api/git/push', {});
  },

  async fetchRemote() {
    if (isElectron && typeof ipc.fetchRemote === 'function') return ipc.fetchRemote();
    return postJson('/api/git/fetch', {});
  },

  async applyFileContent(filePath, content, markResolved = false) {
    if (isElectron && typeof ipc.applyFileContent === 'function') {
      return ipc.applyFileContent(filePath, content, markResolved);
    }
    return postJson('/api/git/apply-file', {
      path: filePath,
      filePath,
      content,
      markResolved: Boolean(markResolved),
    });
  },

  async fileBlame(filePath, ref = '') {
    if (isElectron && typeof ipc.fileBlame === 'function') {
      return ipc.fileBlame(filePath, ref || undefined);
    }
    const params = new URLSearchParams({ path: filePath });
    if (ref) params.set('ref', ref);
    return fetchJson('/api/git/blame?' + params.toString());
  },

  async worktrees() {
    if (isElectron && typeof ipc.worktrees === 'function') return ipc.worktrees();
    return fetchJson('/api/git/worktrees');
  },

  async recentRepos() {
    if (isElectron && typeof ipc.recentRepos === 'function') return ipc.recentRepos();
    return fetchJson('/api/git/recent-repos');
  },

  async switchRepository(repoPath) {
    if (isElectron && typeof ipc.switchRepository === 'function') {
      return ipc.switchRepository(repoPath);
    }
    return postJson('/api/git/switch-repository', { path: repoPath });
  },

  async readSqlite(filePath, { table = '', limit = 100, offset = 0 } = {}) {
    if (isElectron && typeof ipc.readSqlite === 'function') {
      return ipc.readSqlite(filePath, { table, limit, offset });
    }
    const params = new URLSearchParams({
      path: filePath,
      limit: String(limit),
      offset: String(offset),
    });
    if (table) params.set('table', table);
    return fetchJson('/api/git/sqlite?' + params.toString());
  },

  async stageHunk(filePath, patchText) {
    if (isElectron && typeof ipc.stageHunk === 'function') {
      return ipc.stageHunk(filePath, patchText);
    }
    return postJson('/api/git/stage-hunk', { path: filePath, patchText });
  },

  async unstageHunk(filePath, patchText) {
    if (isElectron && typeof ipc.unstageHunk === 'function') {
      return ipc.unstageHunk(filePath, patchText);
    }
    return postJson('/api/git/unstage-hunk', { path: filePath, patchText });
  },
};

export default gitClient;
