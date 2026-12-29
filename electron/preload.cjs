'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function toRawMediaUrl(filePath) {
  const normalized = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const encoded = normalized.split('/').map(segment => encodeURIComponent(segment)).join('/');
  return `git-review-media://repo/${encoded}`;
}

contextBridge.exposeInMainWorld('gitReview', {
  repository: () => ipcRenderer.invoke('repository'),
  chooseRepository: () => ipcRenderer.invoke('choose-repository'),
  commits: (limit = 20, options = {}) => ipcRenderer.invoke('commits', limit, options),
  changes: (scope = { mode: 'working' }) => ipcRenderer.invoke('changes', scope),
  fileDiff: (filePath, scope = { mode: 'working' }) => ipcRenderer.invoke('file-diff', { filePath, scope }),
  repoFiles: () => ipcRenderer.invoke('repo-files'),
  readFile: (filePath) => ipcRenderer.invoke('read-file', filePath),
  rawFileUrl: (filePath) => toRawMediaUrl(filePath),
  workingGroups: () => ipcRenderer.invoke('working-groups'),
  branches: () => ipcRenderer.invoke('branches'),
  checkoutBranch: (name) => ipcRenderer.invoke('checkout-branch', name),
  createBranch: (name, startPoint) => ipcRenderer.invoke('create-branch', { name, startPoint }),
  stageFiles: (paths) => ipcRenderer.invoke('stage-files', paths),
  unstageFiles: (paths) => ipcRenderer.invoke('unstage-files', paths),
  discardFiles: (items) => ipcRenderer.invoke('discard-files', items),
  commitChanges: (options) => ipcRenderer.invoke('commit-changes', options),
  undoLastCommit: () => ipcRenderer.invoke('undo-last-commit'),
  revertCommit: (hash) => ipcRenderer.invoke('revert-commit', hash),
  pullRemote: () => ipcRenderer.invoke('pull-remote'),
  pushRemote: () => ipcRenderer.invoke('push-remote'),
  fetchRemote: () => ipcRenderer.invoke('fetch-remote'),
  applyFileContent: (filePath, content, markResolved = false) =>
    ipcRenderer.invoke('apply-file-content', { filePath, content, markResolved }),
  fileBlame: (filePath, ref) => ipcRenderer.invoke('file-blame', { filePath, ref }),
  worktrees: () => ipcRenderer.invoke('worktrees'),
  recentRepos: () => ipcRenderer.invoke('recent-repos'),
  switchRepository: (repoPath) => ipcRenderer.invoke('switch-repository', repoPath),
  readSqlite: (filePath, options = {}) => ipcRenderer.invoke('read-sqlite', { filePath, ...options }),
  stageHunk: (filePath, patchText) => ipcRenderer.invoke('stage-hunk', { filePath, patchText }),
  unstageHunk: (filePath, patchText) => ipcRenderer.invoke('unstage-hunk', { filePath, patchText }),
  codexStatus: () => ipcRenderer.invoke('codex-status'),
  codexThreads: (opts = {}) => ipcRenderer.invoke('codex-threads', opts),
  codexThreadHistory: (payload = {}) => ipcRenderer.invoke('codex-thread-history', payload),
  codexDispatch: (payload) => ipcRenderer.invoke('codex-dispatch', payload),
  codexFollowUp: (payload) => ipcRenderer.invoke('codex-followup', payload),
  codexApprove: (payload) => ipcRenderer.invoke('codex-approve', payload),
  codexInterrupt: (payload) => ipcRenderer.invoke('codex-interrupt', payload),
  codexOpenDesktop: (payload) => ipcRenderer.invoke('codex-open-desktop', payload),
  codexEventsSince: (lastSeq = 0) => ipcRenderer.invoke('codex-events-since', lastSeq),
  onCodexEvent: (callback) => {
    const h = (_e, ev) => callback(ev);
    ipcRenderer.on('codex-event', h);
    return () => ipcRenderer.removeListener('codex-event', h);
  },
});
