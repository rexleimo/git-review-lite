import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from 'wild-ui/components/button';
import { AlertDialog } from 'wild-ui/components/dialog';
import { Alert, Empty } from 'wild-ui/components/feedback';
import { Input } from 'wild-ui/components/input';
import { LocaleProvider } from 'wild-ui/components/locale';
import { Popover } from 'wild-ui/components/popover';
import { Badge, Card } from 'wild-ui/components/surfaces';
import { Theme } from 'wild-ui/components/theme';
import 'wild-ui/styles.css';
import './style.css';
import { CommandPalette } from './components/CommandPalette.jsx';
import { CodexTriageDrawer } from './components/CodexTriageDrawer.jsx';
import { OnboardingTour } from './components/OnboardingTour.jsx';
import { FileTreePanel } from './components/FileTreePanel.jsx';
import IdeaDiffViewer from './components/IdeaDiffViewer.jsx';
import MediaFileViewer from './components/MediaFileViewer.jsx';
import { ReviewNotesDrawer } from './components/ReviewNotesDrawer.jsx';
import { codexClient } from './lib/codex-client.js';
import { canChooseRepository, gitClient } from './lib/git-client.js';
import {
  createAnnotation,
  dedupeFileNotesAgainstAnnotations,
  loadAnnotations,
  saveAnnotations,
} from './lib/review-triage.js';
import {
  markOnboardingCompleted,
  shouldShowOnboarding,
} from './lib/onboarding.js';

const THEME_STORAGE_KEY = 'git-review-lite:theme';
const SIDEBAR_STORAGE_KEY = 'git-review-lite:sidebar-open';

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv', '.avi']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.jfif', '.gif', '.webp', '.bmp', '.ico', '.avif', '.tif', '.tiff']);
const SVG_EXTS = new Set(['.svg']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac', '.opus', '.wma']);
const FONT_EXTS = new Set(['.ttf', '.otf', '.woff', '.woff2']);
const MARKDOWN_EXTS = new Set(['.md', '.mdx', '.markdown']);
const MERMAID_EXTS = new Set(['.mmd', '.mermaid']);
const LOG_EXTS = new Set(['.log']);
const TABLE_EXTS = new Set(['.csv', '.tsv']);
const HTML_EXTS = new Set(['.html', '.htm', '.xhtml']);
const CODE_EXTS = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.json', '.jsonc',
  '.css', '.scss', '.sass', '.less', '.xml', '.plist',
  '.py', '.pyw', '.go', '.rs', '.java', '.kt', '.kts', '.swift', '.m', '.mm',
  '.c', '.h', '.cpp', '.cc', '.cxx', '.hpp', '.cs',
  '.php', '.rb', '.lua', '.dart', '.ex', '.exs', '.erl', '.hs', '.scala', '.r',
  '.sql', '.graphql', '.gql', '.proto', '.vue', '.svelte', '.astro',
  '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.properties',
  '.sh', '.bash', '.zsh', '.fish', '.ps1', '.bat', '.cmd',
  '.tf', '.hcl', '.cmake', '.gradle', '.nix', '.zig', '.sol', '.diff', '.patch',
]);
const TEXT_EXTS = new Set([
  '.txt', '.rst', '.adoc', '.env', '.gitignore', '.gitattributes',
  '.npmrc', '.nvmrc', '.editorconfig', '.dockerignore', '.lock',
]);
const CODE_BASENAMES = new Set(['Makefile', 'Dockerfile', 'Jenkinsfile', 'Procfile', 'Vagrantfile', 'Gemfile', 'Rakefile', 'Taskfile']);
const TEXT_BASENAMES = new Set(['LICENSE', 'README', 'AUTHORS', 'NOTICE', 'CHANGELOG']);
const DIRECT_MEDIA_KINDS = new Set(['video', 'image', 'audio', 'pdf', 'font', 'sqlite']);
const PREVIEWABLE_DIFF_KINDS = new Set(['markdown', 'table', 'svg', 'html', 'mermaid', 'log']);

function safeGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage quota errors
  }
}

function safeRemove(key) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

function repoStorageId(repo) {
  return repo?.path || 'default-repo';
}

function reviewStorageKey(repo, filePath) {
  return `git-review-lite:${repoStorageId(repo)}:reviewed:${filePath}`;
}

function noteStorageKey(repo, filePath) {
  return `git-review-lite:${repoStorageId(repo)}:note:${filePath}`;
}

function formatError(error) {
  return error?.message || String(error);
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function inferKindFromPath(filePath, repoFileEntry, changeEntry) {
  if (repoFileEntry?.kind) return repoFileEntry.kind;
  const normalized = String(filePath || '').replace(/\\/g, '/');
  const slashIdx = normalized.lastIndexOf('/');
  const baseName = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
  const dotIdx = baseName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? baseName.slice(dotIdx).toLowerCase() : '';

  if (VIDEO_EXTS.has(ext)) return 'video';
  if (SVG_EXTS.has(ext)) return 'svg';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (FONT_EXTS.has(ext)) return 'font';
  if (ext === '.pdf') return 'pdf';
  if (MARKDOWN_EXTS.has(ext)) return 'markdown';
  if (MERMAID_EXTS.has(ext)) return 'mermaid';
  if (LOG_EXTS.has(ext)) return 'log';
  if (TABLE_EXTS.has(ext)) return 'table';
  if (HTML_EXTS.has(ext)) return 'html';
  if (CODE_EXTS.has(ext) || CODE_BASENAMES.has(baseName)) return 'code';
  if (TEXT_EXTS.has(ext) || TEXT_BASENAMES.has(baseName)) return 'text';
  if (changeEntry?.binary) return 'binary';
  return 'text';
}

function resolveRepoRelativePath(baseFilePath, target) {
  const raw = String(target || '').trim();
  if (!raw) return '';
  if (/^(javascript|vbscript|data):/i.test(raw)) return '';
  if (/^(https?:|blob:)/i.test(raw)) return raw;

  const stripped = raw.split('#')[0].split('?')[0].replace(/\\/g, '/');
  if (!stripped) return '';

  const baseNorm = String(baseFilePath || '').replace(/\\/g, '/');
  const baseSlash = baseNorm.lastIndexOf('/');
  const baseDir = baseSlash >= 0 ? baseNorm.slice(0, baseSlash) : '';

  const combined = stripped.startsWith('/')
    ? stripped.slice(1)
    : baseDir
      ? `${baseDir}/${stripped}`
      : stripped;

  const parts = combined.split('/');
  const resolved = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (resolved.length === 0) return '';
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  if (!resolved.length) return '';
  return gitClient.rawFileUrl(resolved.join('/'));
}

function getScopeLabel(scope, commits) {
  if (scope.mode === 'staged') return '已暂存 (Staged)';
  if (scope.mode === 'unstaged') return '未暂存 (Unstaged)';
  if (scope.mode === 'commit') {
    const found = commits.find(item => item.hash === scope.commit);
    if (found) return `提交 ${found.shortHash}`;
    return scope.commit ? `提交 ${scope.commit.slice(0, 7)}` : '提交 (Commit)';
  }
  return '工作区 (Working)';
}

function isEditableElement(target) {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.closest('[contenteditable="true"], [contenteditable=""]')) return true;
  return false;
}

function dedupeChanges(staged = [], unstaged = []) {
  const map = new Map();
  for (const item of staged) {
    if (item?.path) map.set(item.path, item);
  }
  for (const item of unstaged) {
    if (item?.path && !map.has(item.path)) map.set(item.path, item);
  }
  return Array.from(map.values());
}

function collectNotedPaths(repo, changes, repoFiles) {
  const noted = new Set();
  if (!repo) return noted;
  const seen = new Set();
  for (const item of changes) seen.add(item.path);
  for (const item of repoFiles || []) seen.add(item.path);
  for (const filePath of seen) {
    const val = safeGet(noteStorageKey(repo, filePath));
    if (val && val.trim().length > 0) noted.add(filePath);
  }
  return noted;
}

function collectReviewedPaths(repo, changes, repoFiles) {
  const set = new Set();
  if (!repo) return set;
  const seen = new Set();
  for (const item of changes) seen.add(item.path);
  for (const item of repoFiles || []) seen.add(item.path);
  for (const filePath of seen) {
    if (safeGet(reviewStorageKey(repo, filePath))) set.add(filePath);
  }
  return set;
}

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="fatal-error">
          <Card className="fatal-error-card">
            <Empty
              variant="error"
              title="界面渲染异常"
              description={formatError(this.state.error)}
              actions={
                <Button variant="primary" onClick={() => window.location.reload()}>
                  重新加载
                </Button>
              }
            />
          </Card>
        </div>
      );
    }
    return this.props.children;
  }
}

function App() {
  const [theme, setTheme] = useState(() => {
    const saved = safeGet(THEME_STORAGE_KEY);
    return saved === 'dark' ? 'dark' : 'light';
  });
  const [sidebarOpen, setSidebarOpen] = useState(() => safeGet(SIDEBAR_STORAGE_KEY) !== '0');
  const [sidebarTab, setSidebarTab] = useState('changes');
  const [viewerOverride, setViewerOverride] = useState(null);
  const [notesOpen, setNotesOpen] = useState(false);

  const [repo, setRepo] = useState(null);
  const [commits, setCommits] = useState([]);
  const [historyAllBranches, setHistoryAllBranches] = useState(true);
  const [branchesData, setBranchesData] = useState({ current: '', locals: [] });
  const [workingGroups, setWorkingGroups] = useState({ staged: [], unstaged: [] });
  const [repoFiles, setRepoFiles] = useState([]);

  const [scope, setScope] = useState({ mode: 'working', commit: '' });
  const [selectedCommitHash, setSelectedCommitHash] = useState('');
  const [selectedCommitFiles, setSelectedCommitFiles] = useState([]);
  const [selectedCommitLoading, setSelectedCommitLoading] = useState(false);

  const [selectedPath, setSelectedPath] = useState('');
  const [diff, setDiff] = useState(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState('');

  const [activeFile, setActiveFile] = useState(null);
  const [activeFileLoading, setActiveFileLoading] = useState(false);
  const [activeFileError, setActiveFileError] = useState('');

  const [repoLoading, setRepoLoading] = useState(false);
  const [gitBusy, setGitBusy] = useState(false);
  const [applyingFile, setApplyingFile] = useState(false);
  const [repoError, setRepoError] = useState('');
  const [gitNotice, setGitNotice] = useState(null);
  const [statusMessage, setStatusMessage] = useState('正在连接本地 Git 仓库…');

  // Branch popover state
  const [branchPopoverOpen, setBranchPopoverOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [branchStartCommit, setBranchStartCommit] = useState(null);

  // Worktrees, Recent Repos & Command Palette state (Winc-inspired)
  const [worktrees, setWorktrees] = useState([]);
  const [recentRepos, setRecentRepos] = useState([]);
  const [repoPopoverOpen, setRepoPopoverOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(() => shouldShowOnboarding());

  // Confirm AlertDialog state
  const [confirmDialog, setConfirmDialog] = useState(null);

  const [reviewed, setReviewed] = useState(() => new Set());
  const [notedPaths, setNotedPaths] = useState(() => new Set());
  const [note, setNote] = useState('');

  // Codex Review Triage queue & drawer state
  const [triageOpen, setTriageOpen] = useState(false);
  const [focusAnnotationId, setFocusAnnotationId] = useState(null);
  const [annotations, setAnnotations] = useState([]);

  const diffRequestIdRef = useRef(0);
  const fileRequestIdRef = useRef(0);
  const commitFilesRequestIdRef = useRef(0);
  const noticeTimerRef = useRef(null);

  const showNotice = useCallback((tone, message) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setGitNotice({ tone, message });
    if (tone === 'success' || tone === 'info') {
      noticeTimerRef.current = setTimeout(() => {
        setGitNotice(prev => (prev?.message === message ? null : prev));
      }, 4500);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.backgroundColor = theme === 'dark' ? '#111111' : '#FFFFFF';
    document.body.style.backgroundColor = theme === 'dark' ? '#111111' : '#FFFFFF';
    safeSet(THEME_STORAGE_KEY, theme);
  }, [theme]);

  useEffect(() => {
    safeSet(SIDEBAR_STORAGE_KEY, sidebarOpen ? '1' : '0');
  }, [sidebarOpen]);

  const combinedWorkingChanges = useMemo(
    () => dedupeChanges(workingGroups.staged, workingGroups.unstaged),
    [workingGroups.staged, workingGroups.unstaged]
  );

  const activeChanges = useMemo(() => {
    if (scope.mode === 'commit') return selectedCommitFiles;
    if (scope.mode === 'staged') return workingGroups.staged;
    if (scope.mode === 'unstaged') {
      return workingGroups.unstaged.length > 0 ? workingGroups.unstaged : combinedWorkingChanges;
    }
    return combinedWorkingChanges;
  }, [combinedWorkingChanges, scope.mode, selectedCommitFiles, workingGroups.staged, workingGroups.unstaged]);

  const workingChangesByPath = useMemo(() => {
    const map = new Map();
    for (const item of combinedWorkingChanges) map.set(item.path, item);
    return map;
  }, [combinedWorkingChanges]);

  const activeChangesByPath = useMemo(() => {
    const map = new Map();
    for (const item of activeChanges) map.set(item.path, item);
    return map;
  }, [activeChanges]);

  const repoFilesByPath = useMemo(() => {
    const map = new Map();
    for (const item of repoFiles) map.set(item.path, item);
    return map;
  }, [repoFiles]);

  const selectedChange = selectedPath
    ? activeChangesByPath.get(selectedPath) || workingChangesByPath.get(selectedPath) || null
    : null;
  const selectedRepoFile = selectedPath ? repoFilesByPath.get(selectedPath) || null : null;
  const selectedKind = useMemo(
    () => (selectedPath ? inferKindFromPath(selectedPath, selectedRepoFile, selectedChange) : ''),
    [selectedChange, selectedPath, selectedRepoFile]
  );

  const hasDiff = Boolean(selectedChange);
  const isDirectMedia = DIRECT_MEDIA_KINDS.has(selectedKind);

  const showMediaViewer = useMemo(() => {
    if (!selectedPath) return false;
    if (isDirectMedia) return true;
    if (
      selectedKind === 'markdown' ||
      selectedKind === 'table' ||
      selectedKind === 'svg' ||
      selectedKind === 'html' ||
      selectedKind === 'mermaid' ||
      selectedKind === 'log' ||
      selectedKind === 'code' ||
      selectedKind === 'text'
    ) {
      if (sidebarTab === 'files' && viewerOverride !== 'diff') {
        return true;
      }
      return !(hasDiff && viewerOverride !== 'preview');
    }
    if (selectedKind === 'binary') {
      return viewerOverride !== 'diff' && (!hasDiff || sidebarTab === 'files' || Boolean(selectedChange?.binary));
    }
    return !hasDiff;
  }, [hasDiff, isDirectMedia, selectedChange, selectedKind, selectedPath, sidebarTab, viewerOverride]);

  const diffKey = `${scope.mode}:${scope.commit || ''}::${selectedPath}`;
  const isWorkingDiffMode = scope.mode !== 'commit' && sidebarTab !== 'history';

  const loadCommitFiles = useCallback(async hash => {
    const requestId = ++commitFilesRequestIdRef.current;
    if (!hash) {
      setSelectedCommitFiles([]);
      setSelectedCommitLoading(false);
      return [];
    }
    setSelectedCommitLoading(true);
    try {
      const items = await gitClient.changes({ mode: 'commit', commit: hash });
      if (commitFilesRequestIdRef.current !== requestId) return [];
      const safeItems = Array.isArray(items) ? items : [];
      setSelectedCommitFiles(safeItems);
      return safeItems;
    } catch (error) {
      if (commitFilesRequestIdRef.current !== requestId) return [];
      setSelectedCommitFiles([]);
      showNotice('danger', `加载提交文件失败：${formatError(error)}`);
      return [];
    } finally {
      if (commitFilesRequestIdRef.current === requestId) setSelectedCommitLoading(false);
    }
  }, [showNotice]);

  const loadFileDiff = useCallback(async (filePath, activeScope) => {
    const requestId = ++diffRequestIdRef.current;
    if (!filePath) {
      setDiff(null);
      setDiffError('');
      setDiffLoading(false);
      return;
    }

    setDiffLoading(true);
    setDiffError('');
    try {
      const result = await gitClient.fileDiff(filePath, activeScope);
      if (diffRequestIdRef.current !== requestId) return;
      setDiff({
        ...result,
        __scopeKey: `${activeScope.mode}:${activeScope.commit || ''}::${filePath}`,
      });
      const added = result?.stats?.added ?? 0;
      const deleted = result?.stats?.deleted ?? 0;
      setStatusMessage(
        result?.binary
          ? `${filePath} · 二进制文件`
          : `${filePath} · +${added} / -${deleted}`
      );
    } catch (error) {
      if (diffRequestIdRef.current !== requestId) return;
      setDiff(null);
      setDiffError(formatError(error));
      setStatusMessage(`读取差异失败：${filePath}`);
    } finally {
      if (diffRequestIdRef.current === requestId) setDiffLoading(false);
    }
  }, []);

  const loadRepoFile = useCallback(async filePath => {
    const requestId = ++fileRequestIdRef.current;
    if (!filePath) {
      setActiveFile(null);
      setActiveFileError('');
      setActiveFileLoading(false);
      return;
    }

    setActiveFileLoading(true);
    setActiveFileError('');
    try {
      const result = await gitClient.readFile(filePath);
      if (fileRequestIdRef.current !== requestId) return;
      setActiveFile(result);
      const sizeStr = formatBytes(result?.size);
      setStatusMessage(sizeStr ? `${filePath} · ${sizeStr}` : filePath);
    } catch (error) {
      if (fileRequestIdRef.current !== requestId) return;
      setActiveFile(null);
      setActiveFileError(formatError(error));
      setStatusMessage(`读取文件失败：${filePath}`);
    } finally {
      if (fileRequestIdRef.current === requestId) setActiveFileLoading(false);
    }
  }, []);

  // Keep note synchronized whenever selectedPath or repo changes
  useEffect(() => {
    if (!repo || !selectedPath) {
      setNote('');
      return;
    }
    setNote(safeGet(noteStorageKey(repo, selectedPath)) || '');
  }, [repo, selectedPath]);

  // Keep Triage annotations synchronized whenever repo changes
  useEffect(() => {
    if (!repo?.path) {
      setAnnotations([]);
      return;
    }
    setAnnotations(loadAnnotations(repo.path));
  }, [repo?.path]);

  const handleAnnotationsChange = useCallback(
    nextItems => {
      const safeNext = Array.isArray(nextItems) ? nextItems : [];
      setAnnotations(safeNext);
      if (repo?.path) saveAnnotations(repo.path, safeNext);
    },
    [repo?.path]
  );

  const handleAddAnnotation = useCallback(
    fields => {
      const created = createAnnotation(fields);
      setAnnotations(prev => {
        const next = [created, ...prev];
        if (repo?.path) saveAnnotations(repo.path, next);
        return next;
      });
      return created;
    },
    [repo?.path]
  );

  const handleOpenTriage = useCallback((annId = null) => {
    setFocusAnnotationId(annId || null);
    setTriageOpen(true);
  }, []);

  const currentFileAnnotations = useMemo(() => {
    if (!selectedPath || !annotations.length) return [];
    return annotations.filter(item => item.filePath === selectedPath);
  }, [annotations, selectedPath]);

  const openAnnotationCounts = useMemo(() => {
    const map = new Map();
    for (const item of annotations) {
      if (!item?.filePath || item.status === 'resolved') continue;
      map.set(item.filePath, (map.get(item.filePath) || 0) + 1);
    }
    return map;
  }, [annotations]);

  const totalOpenAnnotations = useMemo(() => {
    let count = 0;
    for (const item of annotations) {
      if (item?.status !== 'resolved') count += 1;
    }
    return count;
  }, [annotations]);

  const fileNotes = useMemo(() => {
    if (!repo?.path || notedPaths.size === 0) return [];
    const list = [];
    for (const filePath of notedPaths) {
      const raw = filePath === selectedPath ? note : safeGet(noteStorageKey(repo, filePath));
      const trimmed = String(raw || '').trim();
      if (trimmed) list.push({ filePath, note: trimmed });
    }
    list.sort((a, b) => a.filePath.localeCompare(b.filePath));
    return list;
  }, [note, notedPaths, repo, selectedPath]);

  const unimportedFileNotesCount = useMemo(
    () => dedupeFileNotesAgainstAnnotations(fileNotes, annotations).length,
    [annotations, fileNotes]
  );

  const fileNotesCount = notedPaths.size;
  const totalReviewBundleCount = totalOpenAnnotations + unimportedFileNotesCount;

  const reviewSummary = useMemo(() => {
    const changedFiles = activeChanges.map(item => ({
      path: item.path,
      status: item.status || '',
      added: Number(item.added || 0),
      deleted: Number(item.deleted || 0),
      binary: Boolean(item.binary),
      conflict: Boolean(item.conflict),
      staged: Boolean(item.staged),
      reviewed: reviewed.has(item.path),
    }));
    const reviewedCount = changedFiles.filter(f => f.reviewed).length;
    return {
      fileNotes,
      changedFiles,
      reviewedCount,
      totalChangedCount: changedFiles.length,
      currentFilePath: selectedPath || '',
    };
  }, [activeChanges, fileNotes, reviewed, selectedPath]);

  // Reactively ensure the active viewer has fresh data for selectedPath
  useEffect(() => {
    if (!repo || !selectedPath) return;
    if (showMediaViewer) {
      if (activeFile?.path !== selectedPath || activeFileError) {
        loadRepoFile(selectedPath);
      }
    } else if (hasDiff) {
      if (diff?.__scopeKey !== diffKey) {
        loadFileDiff(selectedPath, scope);
      }
    }
  }, [
    activeFile?.path,
    activeFileError,
    diff?.__scopeKey,
    diffKey,
    hasDiff,
    loadFileDiff,
    loadRepoFile,
    repo,
    scope,
    selectedPath,
    showMediaViewer,
  ]);

  const loadRepository = useCallback(
    async ({
      preferredTab = null,
      preferredPath = '',
      preferredScope = null,
      preferredCommitHash = '',
      autoSelectLatestIfClean = false,
      forceInvalidateDiff = false,
      preserveNonChangeSelection = false,
    } = {}) => {
      setRepoLoading(true);
      setRepoError('');
      try {
        const currentRepo = await gitClient.repository();
        if (!currentRepo?.path) {
          setRepo(null);
          setCommits([]);
          setBranchesData({ current: '', locals: [] });
          setWorkingGroups({ staged: [], unstaged: [] });
          setRepoFiles([]);
          setSelectedCommitHash('');
          setSelectedCommitFiles([]);
          setSelectedPath('');
          setDiff(null);
          setDiffError('');
          setActiveFile(null);
          setActiveFileError('');
          setNote('');
          setStatusMessage('尚未打开 Git 仓库');
          return;
        }

        const [commitList, fileList, groupsData, branchesResult, worktreeList, recentList] = await Promise.all([
          gitClient.commits(60, { all: historyAllBranches }).catch(() => []),
          gitClient.repoFiles().catch(() => []),
          gitClient.workingGroups().catch(() => ({ staged: [], unstaged: [] })),
          gitClient.branches().catch(() => ({ current: currentRepo.branch || '', locals: [] })),
          gitClient.worktrees().catch(() => []),
          gitClient.recentRepos().catch(() => []),
        ]);

        const safeCommits = Array.isArray(commitList) ? commitList : [];
        const safeRepoFiles = Array.isArray(fileList) ? fileList : [];
        const safeGroups = {
          staged: Array.isArray(groupsData?.staged) ? groupsData.staged : [],
          unstaged: Array.isArray(groupsData?.unstaged) ? groupsData.unstaged : [],
        };
        const safeBranches = {
          current: branchesResult?.current || currentRepo.branch || '',
          locals: Array.isArray(branchesResult?.locals) ? branchesResult.locals : [],
        };
        const combined = dedupeChanges(safeGroups.staged, safeGroups.unstaged);

        setRepo(currentRepo);
        setCommits(safeCommits);
        setRepoFiles(safeRepoFiles);
        setWorkingGroups(safeGroups);
        setBranchesData(safeBranches);
        setWorktrees(Array.isArray(worktreeList) ? worktreeList : []);
        setRecentRepos(Array.isArray(recentList) ? recentList : []);
        setReviewed(collectReviewedPaths(currentRepo, combined, safeRepoFiles));
        setNotedPaths(collectNotedPaths(currentRepo, combined, safeRepoFiles));

        // Maintain or pick active commit for History tab
        const headCommit = safeCommits.find(c => c.isHead) || safeCommits[0];
        const targetCommitHash =
          (preferredCommitHash && safeCommits.some(c => c.hash === preferredCommitHash)
            ? preferredCommitHash
            : '') ||
          (selectedCommitHash && safeCommits.some(c => c.hash === selectedCommitHash)
            ? selectedCommitHash
            : headCommit?.hash || '');
        setSelectedCommitHash(targetCommitHash);

        let commitFiles = [];
        if (targetCommitHash) {
          commitFiles = await loadCommitFiles(targetCommitHash);
        } else {
          setSelectedCommitFiles([]);
        }

        const nextTab = preferredTab || sidebarTab;
        if (preferredTab && preferredTab !== sidebarTab) {
          setSidebarTab(preferredTab);
        }

        if (forceInvalidateDiff) {
          setDiff(null);
          setActiveFile(null);
        }

        // Determine sensible scope and selected file
        if (preferredScope?.mode === 'commit' && preferredScope.commit) {
          setScope(preferredScope);
          const nextCommitFiles =
            preferredScope.commit === targetCommitHash
              ? commitFiles
              : await loadCommitFiles(preferredScope.commit);
          setSelectedCommitHash(preferredScope.commit);
          const found = preferredPath && nextCommitFiles.some(i => i.path === preferredPath);
          setSelectedPath(found ? preferredPath : nextCommitFiles[0]?.path || '');
        } else if (nextTab === 'files' && preserveNonChangeSelection && preferredPath && safeRepoFiles.some(f => f.path === preferredPath)) {
          setSelectedPath(preferredPath);
        } else if (combined.length > 0) {
          const keepPath =
            preferredPath &&
            (safeGroups.staged.some(i => i.path === preferredPath) ||
              safeGroups.unstaged.some(i => i.path === preferredPath))
              ? preferredPath
              : '';
          if (keepPath && preferredScope && preferredScope.mode !== 'commit') {
            // Confirm file still belongs to preferred mode
            const inStaged = safeGroups.staged.some(i => i.path === keepPath);
            const unstagedItem = safeGroups.unstaged.find(i => i.path === keepPath);
            if (preferredScope.mode === 'staged' && inStaged) {
              setScope({ mode: 'staged', commit: '' });
            } else if (unstagedItem) {
              setScope({
                mode: unstagedItem.untracked || unstagedItem.conflict ? 'working' : 'unstaged',
                commit: '',
              });
            } else if (inStaged) {
              setScope({ mode: 'staged', commit: '' });
            } else {
              setScope({ mode: 'working', commit: '' });
            }
            setSelectedPath(keepPath);
          } else {
            const firstStaged = safeGroups.staged[0];
            const firstUnstaged = safeGroups.unstaged[0];
            if (firstUnstaged) {
              setScope({
                mode: firstUnstaged.untracked || firstUnstaged.conflict ? 'working' : 'unstaged',
                commit: '',
              });
              setSelectedPath(firstUnstaged.path);
            } else if (firstStaged) {
              setScope({ mode: 'staged', commit: '' });
              setSelectedPath(firstStaged.path);
            }
          }
          setStatusMessage(
            `已加载 ${currentRepo.name || currentRepo.path} · 已暂存 ${safeGroups.staged.length} / 未暂存 ${safeGroups.unstaged.length}`
          );
        } else if (autoSelectLatestIfClean && safeCommits.length > 0 && commitFiles.length > 0) {
          const defaultCommit = safeCommits.find(c => c.isHead) || safeCommits[0];
          setScope({ mode: 'commit', commit: defaultCommit.hash });
          setSelectedPath(commitFiles[0].path);
          setStatusMessage(
            `工作区干净，已预览最近提交 ${defaultCommit.shortHash}（${commitFiles.length} 个文件）`
          );
        } else if (nextTab === 'files' && safeRepoFiles.length > 0) {
          setSelectedPath(
            preferredPath && safeRepoFiles.some(f => f.path === preferredPath)
              ? preferredPath
              : safeRepoFiles[0].path
          );
        } else if (safeCommits.length > 0 && commitFiles.length > 0 && nextTab === 'history') {
          setScope({ mode: 'commit', commit: targetCommitHash });
          setSelectedPath(commitFiles[0].path);
        } else {
          setSelectedPath('');
          setDiff(null);
          setStatusMessage('工作区干净，无待提交变更');
        }
      } catch (error) {
        setRepoError(formatError(error));
        setStatusMessage('无法连接 Git 服务');
      } finally {
        setRepoLoading(false);
      }
    },
    [historyAllBranches, loadCommitFiles, selectedCommitHash, sidebarTab]
  );

  useEffect(() => {
    loadRepository({ autoSelectLatestIfClean: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleChooseRepository = useCallback(async () => {
    if (!canChooseRepository) return;
    setRepoLoading(true);
    setRepoError('');
    try {
      const chosen = await gitClient.chooseRepository();
      if (!chosen?.path) {
        setStatusMessage('已取消选择仓库');
        return;
      }
      setSidebarTab('changes');
      setViewerOverride(null);
      setNotesOpen(false);
      setBranchPopoverOpen(false);
      setBranchStartCommit(null);
      await loadRepository({
        preferredTab: 'changes',
        autoSelectLatestIfClean: true,
        forceInvalidateDiff: true,
      });
    } catch (error) {
      setRepoError(formatError(error));
      showNotice('danger', `打开仓库失败：${formatError(error)}`);
    } finally {
      setRepoLoading(false);
    }
  }, [loadRepository, showNotice]);

  // Helper to run mutating Git action with busy state + clean notice + full refresh
  const runGitAction = useCallback(
    async (label, actionFn, { onSuccess, refreshOpts = {} } = {}) => {
      setGitBusy(true);
      setRepoError('');
      try {
        const result = await actionFn();
        if (onSuccess) onSuccess(result);
        await loadRepository({
          forceInvalidateDiff: true,
          preserveNonChangeSelection: sidebarTab === 'files',
          preferredPath: selectedPath,
          preferredScope: scope,
          preferredCommitHash: selectedCommitHash,
          ...refreshOpts,
        });
        return { ok: true, result };
      } catch (error) {
        const msg = `${label}失败：${formatError(error)}`;
        showNotice('danger', msg);
        setStatusMessage(msg);
        return { ok: false, error };
      } finally {
        setGitBusy(false);
      }
    },
    [loadRepository, scope, selectedCommitHash, selectedPath, showNotice, sidebarTab]
  );

  const handleRefresh = useCallback(async () => {
    if (!repo) {
      loadRepository({ autoSelectLatestIfClean: true });
      return;
    }
    if (repo.hasRemote) {
      setGitBusy(true);
      try {
        await gitClient.fetchRemote();
        showNotice('info', '已拉取远端最新引用并刷新工作区');
      } catch (error) {
        showNotice('danger', `远端刷新失败：${formatError(error)}`);
      } finally {
        setGitBusy(false);
      }
    }
    await loadRepository({
      preferredPath: selectedPath,
      preferredScope: scope,
      preferredCommitHash: selectedCommitHash,
      forceInvalidateDiff: true,
      preserveNonChangeSelection: sidebarTab === 'files',
    });
  }, [loadRepository, repo, scope, selectedCommitHash, selectedPath, showNotice, sidebarTab]);

  const handlePull = useCallback(async () => {
    if (!repo) return;
    await runGitAction('拉取', () => gitClient.pullRemote(), {
      onSuccess: res => {
        showNotice('success', res?.output?.trim() ? `拉取成功：${res.output.trim().slice(0, 80)}` : '拉取成功');
      },
    });
  }, [repo, runGitAction, showNotice]);

  const handlePush = useCallback(async () => {
    if (!repo) return;
    await runGitAction('推送', () => gitClient.pushRemote(), {
      onSuccess: res => {
        showNotice('success', res?.output?.trim() ? `推送成功：${res.output.trim().slice(0, 80)}` : '推送成功');
      },
    });
  }, [repo, runGitAction, showNotice]);

  const handleCheckoutBranch = useCallback(
    async name => {
      if (!name || name === branchesData.current) {
        setBranchPopoverOpen(false);
        return;
      }
      const { ok } = await runGitAction(`切换分支 ${name}`, () => gitClient.checkoutBranch(name), {
        onSuccess: () => {
          showNotice('success', `已切换到分支 ${name}`);
          setBranchPopoverOpen(false);
          setBranchStartCommit(null);
        },
        refreshOpts: { preferredPath: '', preferredScope: null, autoSelectLatestIfClean: true },
      });
      if (!ok) setBranchPopoverOpen(false);
    },
    [branchesData.current, runGitAction, showNotice]
  );

  const handleCreateBranchSubmit = useCallback(
    async event => {
      event?.preventDefault?.();
      const trimmed = newBranchName.trim();
      if (!trimmed) return;
      const startPoint = branchStartCommit?.hash || undefined;
      const { ok } = await runGitAction(
        `创建分支 ${trimmed}`,
        () => gitClient.createBranch(trimmed, startPoint),
        {
          onSuccess: () => {
            showNotice(
              'success',
              startPoint
                ? `已基于 ${branchStartCommit.shortHash} 创建并切换到分支 ${trimmed}`
                : `已创建并切换到分支 ${trimmed}`
            );
            setNewBranchName('');
            setBranchStartCommit(null);
            setBranchPopoverOpen(false);
          },
          refreshOpts: { preferredPath: '', preferredScope: null, autoSelectLatestIfClean: true },
        }
      );
      return ok;
    },
    [branchStartCommit, newBranchName, runGitAction, showNotice]
  );

  const handleStageFile = useCallback(
    async filePath => {
      await runGitAction('暂存', () => gitClient.stageFiles([filePath]), {
        onSuccess: () => setStatusMessage(`已暂存 ${filePath}`),
        refreshOpts: { preferredPath: filePath, preferredScope: { mode: 'staged', commit: '' } },
      });
    },
    [runGitAction]
  );

  const handleStageFiles = useCallback(
    async filePaths => {
      const list = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
      if (!list.length) return;
      await runGitAction('批量暂存', () => gitClient.stageFiles(list), {
        onSuccess: () => setStatusMessage(`已暂存 ${list.length} 个文件`),
      });
    },
    [runGitAction]
  );

  const handleStageAll = useCallback(async () => {
    await runGitAction('全部暂存', () => gitClient.stageFiles('all'), {
      onSuccess: () => showNotice('success', '已暂存全部改动'),
    });
  }, [runGitAction, showNotice]);

  const handleUnstageFile = useCallback(
    async filePath => {
      await runGitAction('取消暂存', () => gitClient.unstageFiles([filePath]), {
        onSuccess: () => setStatusMessage(`已取消暂存 ${filePath}`),
        refreshOpts: { preferredPath: filePath, preferredScope: { mode: 'unstaged', commit: '' } },
      });
    },
    [runGitAction]
  );

  const handleUnstageFiles = useCallback(
    async filePaths => {
      const list = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
      if (!list.length) return;
      await runGitAction('批量取消暂存', () => gitClient.unstageFiles(list), {
        onSuccess: () => setStatusMessage(`已取消暂存 ${list.length} 个文件`),
      });
    },
    [runGitAction]
  );

  const handleUnstageAll = useCallback(async () => {
    await runGitAction('全部取消暂存', () => gitClient.unstageFiles('all'), {
      onSuccess: () => showNotice('success', '已取消暂存全部改动'),
    });
  }, [runGitAction, showNotice]);

  const handleCommit = useCallback(
    async ({ summary, description, amend, stageAllIfEmpty }) => {
      const { ok } = await runGitAction(
        amend ? '修订提交' : '提交',
        () => gitClient.commitChanges({ summary, description, amend, stageAllIfEmpty }),
        {
          onSuccess: res => {
            const label = res?.shortHash ? `${res.shortHash} · ${res.subject || summary}` : summary;
            showNotice('success', `${amend ? '已修订提交' : '已提交'}：${label}`);
          },
          refreshOpts: {
            preferredPath: '',
            preferredScope: null,
            autoSelectLatestIfClean: true,
          },
        }
      );
      return ok;
    },
    [runGitAction, showNotice]
  );

  // AlertDialog triggers
  const requestDiscardFile = useCallback(item => {
    if (!item?.path) return;
    setConfirmDialog({
      kind: 'discard',
      title: '丢弃本地改动',
      description: item.untracked
        ? `确定永久删除未跟踪文件「${item.path}」？此操作不可撤销。`
        : `确定丢弃对「${item.path}」的未暂存改动并恢复到上次提交状态？此操作不可撤销。`,
      confirmLabel: '丢弃改动',
      tone: 'danger',
      payload: item,
    });
  }, []);

  const requestRevertCommit = useCallback(commit => {
    if (!commit?.hash) return;
    const shortHash = commit.shortHash || String(commit.hash).slice(0, 7);
    setConfirmDialog({
      kind: 'revert',
      title: '回滚提交',
      description: `确定创建反向提交以回滚 ${shortHash}（${commit.subject || '无提交说明'}）？`,
      confirmLabel: '确认回滚',
      tone: 'danger',
      payload: commit,
    });
  }, []);

  const requestUndoLastCommit = useCallback(() => {
    const shortHash =
      repo?.lastCommit?.shortHash || (repo?.commit ? String(repo.commit).slice(0, 7) : 'HEAD');
    setConfirmDialog({
      kind: 'undo',
      title: '撤销上次提交',
      description: `确定将 HEAD 软重置到上一提交（撤销 ${shortHash}）？原有改动会保留在暂存区。`,
      confirmLabel: '确认撤销',
      tone: 'warning',
      payload: null,
    });
  }, [repo?.commit, repo?.lastCommit?.shortHash]);

  const requestApplyToFile = useCallback(
    (resultText, isConflict) => {
      if (!selectedPath) return;
      const markResolved = Boolean(isConflict || diff?.conflict);
      setConfirmDialog({
        kind: 'apply',
        title: '应用结果到文件',
        description: markResolved
          ? `确定将中间栏最终结果写入「${selectedPath}」并标记为已解决冲突（自动暂存）？`
          : `确定将中间栏最终结果覆盖写入「${selectedPath}」？`,
        confirmLabel: '应用到文件',
        tone: 'primary',
        payload: { path: selectedPath, content: resultText, markResolved },
      });
    },
    [diff?.conflict, selectedPath]
  );

  const handleConfirmAction = useCallback(async () => {
    const action = confirmDialog;
    if (!action) return;
    setConfirmDialog(null);

    if (action.kind === 'discard') {
      const item = action.payload;
      await runGitAction(
        '丢弃改动',
        () => gitClient.discardFiles([{ path: item.path, untracked: Boolean(item.untracked) }]),
        {
          onSuccess: () => showNotice('success', `已丢弃 ${item.path} 的改动`),
          refreshOpts: { preferredPath: '', preferredScope: null, autoSelectLatestIfClean: true },
        }
      );
      return;
    }

    if (action.kind === 'revert') {
      const commit = action.payload;
      const shortHash = commit.shortHash || String(commit.hash).slice(0, 7);
      await runGitAction('回滚提交', () => gitClient.revertCommit(commit.hash), {
        onSuccess: () => showNotice('success', `已回滚提交 ${shortHash}`),
        refreshOpts: { preferredCommitHash: '' },
      });
      return;
    }

    if (action.kind === 'undo') {
      await runGitAction('撤销上次提交', () => gitClient.undoLastCommit(), {
        onSuccess: () => showNotice('success', '已撤销上次提交，改动已保留在暂存区'),
        refreshOpts: { preferredTab: 'changes', preferredScope: null, preferredPath: '' },
      });
      return;
    }

    if (action.kind === 'apply') {
      const { path: targetPath, content, markResolved } = action.payload;
      setApplyingFile(true);
      try {
        const res = await gitClient.applyFileContent(targetPath, content, markResolved);
        showNotice(
          'success',
          markResolved
            ? `已写入 ${targetPath}（${res?.bytes ?? 0} B）并标记冲突已解决`
            : `已将合并结果写入 ${targetPath}（${res?.bytes ?? 0} B）`
        );
        await loadRepository({
          forceInvalidateDiff: true,
          preferredPath: targetPath,
          preferredScope: markResolved ? { mode: 'staged', commit: '' } : scope,
          preferredCommitHash: selectedCommitHash,
        });
      } catch (error) {
        showNotice('danger', `写入文件失败：${formatError(error)}`);
      } finally {
        setApplyingFile(false);
      }
    }
  }, [confirmDialog, loadRepository, runGitAction, scope, selectedCommitHash, showNotice]);

  const handleSelectCommit = useCallback(
    async commit => {
      if (!commit?.hash) return;
      setSelectedCommitHash(commit.hash);
      const files = await loadCommitFiles(commit.hash);
      if (files.length > 0) {
        setScope({ mode: 'commit', commit: commit.hash });
        setSelectedPath(files[0].path);
        setViewerOverride(null);
      }
    },
    [loadCommitFiles]
  );

  const handleHistoryAllBranchesChange = useCallback(
    async nextAll => {
      const flag = Boolean(nextAll);
      setHistoryAllBranches(flag);
      try {
        const list = await gitClient.commits(60, { all: flag });
        const safeList = Array.isArray(list) ? list : [];
        setCommits(safeList);
        if (safeList.length > 0 && !safeList.some(c => c.hash === selectedCommitHash)) {
          const nextCommit = safeList.find(c => c.isHead) || safeList[0];
          setSelectedCommitHash(nextCommit.hash);
          const files = await loadCommitFiles(nextCommit.hash);
          if (scope.mode === 'commit' && files.length > 0) {
            setScope({ mode: 'commit', commit: nextCommit.hash });
            setSelectedPath(files[0].path);
          }
        }
      } catch (error) {
        showNotice('danger', `加载分支历史失败：${formatError(error)}`);
      }
    },
    [loadCommitFiles, scope.mode, selectedCommitHash, showNotice]
  );

  const handleCreateBranchFromCommit = useCallback(commit => {
    setBranchStartCommit(commit);
    setNewBranchName('');
    setBranchPopoverOpen(true);
  }, []);

  const handleSwitchRepository = useCallback(
    async targetPath => {
      if (!targetPath) return;
      setRepoPopoverOpen(false);
      await runGitAction('切换仓库/Worktree', () => gitClient.switchRepository(targetPath), {
        onSuccess: info => showNotice('success', `已切换到 ${info?.name || targetPath}`),
        refreshOpts: {
          preferredPath: '',
          preferredScope: null,
          preferredCommitHash: '',
          autoSelectLatestIfClean: true,
        },
      });
    },
    [runGitAction, showNotice]
  );

  const handleJumpToCommit = useCallback(
    async (hash, filePath = '') => {
      if (!hash) return;
      setSidebarTab('history');
      setSelectedCommitHash(hash);
      setViewerOverride(null);
      const files = await loadCommitFiles(hash);
      setScope({ mode: 'commit', commit: hash });
      const matched = filePath && files.some(f => f.path === filePath);
      setSelectedPath(matched ? filePath : files[0]?.path || filePath || '');
    },
    [loadCommitFiles]
  );

  const handleStageHunk = useCallback(
    async patchText => {
      if (!selectedPath || !patchText) return;
      await runGitAction('暂存单块', () => gitClient.stageHunk(selectedPath, patchText), {
        onSuccess: () => showNotice('success', `已暂存单个变更块：${selectedPath}`),
        refreshOpts: { preferredPath: selectedPath, preferredScope: scope },
      });
    },
    [runGitAction, scope, selectedPath, showNotice]
  );

  const handleUnstageHunk = useCallback(
    async patchText => {
      if (!selectedPath || !patchText) return;
      await runGitAction('撤回单块', () => gitClient.unstageHunk(selectedPath, patchText), {
        onSuccess: () => showNotice('success', `已撤回单个变更块：${selectedPath}`),
        refreshOpts: { preferredPath: selectedPath, preferredScope: scope },
      });
    },
    [runGitAction, scope, selectedPath, showNotice]
  );

  useEffect(() => {
    const onGlobalKey = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen(v => !v);
      } else if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'a'
      ) {
        event.preventDefault();
        setTriageOpen(v => !v);
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, []);

  const handleSidebarTabChange = useCallback(
    async nextTab => {
      setSidebarTab(nextTab);
      setViewerOverride(null);
      if (nextTab === 'history' && selectedCommitHash) {
        const files = selectedCommitFiles.length
          ? selectedCommitFiles
          : await loadCommitFiles(selectedCommitHash);
        if (files.length > 0 && scope.mode !== 'commit') {
          setScope({ mode: 'commit', commit: selectedCommitHash });
          setSelectedPath(files[0].path);
        }
      } else if (nextTab === 'changes') {
        const firstUnstaged = workingGroups.unstaged[0];
        const firstStaged = workingGroups.staged[0];
        if (firstUnstaged) {
          setScope({
            mode: firstUnstaged.untracked || firstUnstaged.conflict ? 'working' : 'unstaged',
            commit: '',
          });
          setSelectedPath(firstUnstaged.path);
        } else if (firstStaged) {
          setScope({ mode: 'staged', commit: '' });
          setSelectedPath(firstStaged.path);
        }
      }
    },
    [loadCommitFiles, scope.mode, selectedCommitFiles, selectedCommitHash, workingGroups.staged, workingGroups.unstaged]
  );

  const handleSelectFile = useCallback(
    (filePath, options = {}) => {
      if (!filePath) return;
      const mode = options.mode || 'working';
      if (mode === 'commit' && options.commit) {
        setScope({ mode: 'commit', commit: options.commit });
        setViewerOverride(null);
      } else if (mode === 'staged' || mode === 'unstaged' || mode === 'working') {
        setScope({ mode, commit: '' });
        setViewerOverride(null);
      } else if (mode === 'file') {
        setViewerOverride(null);
      }
      setSelectedPath(filePath);
    },
    []
  );

  const fileIndex = useMemo(
    () => activeChanges.findIndex(item => item.path === selectedPath),
    [activeChanges, selectedPath]
  );

  const handlePrevFile = useCallback(() => {
    if (!activeChanges.length) return;
    const targetIdx = fileIndex > 0 ? fileIndex - 1 : activeChanges.length - 1;
    const target = activeChanges[targetIdx];
    if (target) {
      setViewerOverride(null);
      setSelectedPath(target.path);
    }
  }, [activeChanges, fileIndex]);

  const handleNextFile = useCallback(() => {
    if (!activeChanges.length) return;
    const targetIdx = fileIndex >= 0 && fileIndex < activeChanges.length - 1 ? fileIndex + 1 : 0;
    const target = activeChanges[targetIdx];
    if (target) {
      setViewerOverride(null);
      setSelectedPath(target.path);
    }
  }, [activeChanges, fileIndex]);

  const handleToggleReviewed = useCallback(() => {
    if (!repo || !selectedPath) return;
    const key = reviewStorageKey(repo, selectedPath);
    setReviewed(prev => {
      const next = new Set(prev);
      if (next.has(selectedPath)) {
        next.delete(selectedPath);
        safeRemove(key);
      } else {
        next.add(selectedPath);
        safeSet(key, '1');
      }
      return next;
    });
  }, [repo, selectedPath]);

  const handleNoteChange = useCallback(
    value => {
      setNote(value);
      if (!repo || !selectedPath) return;
      const key = noteStorageKey(repo, selectedPath);
      const trimmed = value.trim();
      if (trimmed) safeSet(key, value);
      else safeRemove(key);
      setNotedPaths(prev => {
        const next = new Set(prev);
        if (trimmed) next.add(selectedPath);
        else next.delete(selectedPath);
        return next;
      });
    },
    [repo, selectedPath]
  );

  const handleJumpToAnnotation = useCallback(
    item => {
      if (!item?.filePath) return;
      const targetPath = item.filePath;
      const inUnstaged = workingGroups.unstaged.find(c => c.path === targetPath);
      const inStaged = workingGroups.staged.find(c => c.path === targetPath);
      const inActiveCommit = selectedCommitFiles.find(c => c.path === targetPath);
      if (inUnstaged) {
        setScope({
          mode: inUnstaged.untracked || inUnstaged.conflict ? 'working' : 'unstaged',
          commit: '',
        });
        setSidebarTab('changes');
        setViewerOverride('diff');
      } else if (inStaged) {
        setScope({ mode: 'staged', commit: '' });
        setSidebarTab('changes');
        setViewerOverride('diff');
      } else if (inActiveCommit && selectedCommitHash) {
        setScope({ mode: 'commit', commit: selectedCommitHash });
        setSidebarTab('history');
        setViewerOverride('diff');
      } else {
        setSidebarTab('files');
        setViewerOverride('preview');
      }
      setSelectedPath(targetPath);
    },
    [selectedCommitFiles, selectedCommitHash, workingGroups.staged, workingGroups.unstaged]
  );

  const handlePromoteNoteToTriage = useCallback(
    (filePath, noteText) => {
      const targetPath = filePath || selectedPath;
      const body = String(noteText || note || '').trim();
      if (!targetPath || !body) return;
      const created = handleAddAnnotation({
        filePath: targetPath,
        lineStart: null,
        lineEnd: null,
        side: 'right',
        codeExcerpt: '',
        tag: 'question',
        severity: 'minor',
        action: 'triage',
        body,
      });
      handleOpenTriage(created?.id || null);
      showNotice('success', `已将 ${targetPath} 的备注转为 Triage 标签`);
    },
    [handleAddAnnotation, handleOpenTriage, note, selectedPath, showNotice]
  );

  const handleImportFileNotes = useCallback(() => {
    if (!repo?.path || notedPaths.size === 0) return;
    const existingKeys = new Set(
      annotations.map(a => `${a.filePath}::${String(a.body || '').trim()}`)
    );
    const additions = [];
    for (const filePath of notedPaths) {
      const raw = safeGet(noteStorageKey(repo, filePath));
      const trimmed = String(raw || '').trim();
      if (!trimmed) continue;
      const key = `${filePath}::${trimmed}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      additions.push(
        createAnnotation({
          filePath,
          lineStart: null,
          lineEnd: null,
          side: 'right',
          codeExcerpt: '',
          tag: 'question',
          severity: 'minor',
          action: 'triage',
          body: trimmed,
        })
      );
    }
    if (additions.length === 0) {
      showNotice('info', '所有文件备注已在 Triage 队列中，无新增导入');
      return;
    }
    handleAnnotationsChange([...additions, ...annotations]);
    showNotice('success', `已导入 ${additions.length} 条文件备注到 Triage 队列`);
  }, [annotations, handleAnnotationsChange, notedPaths, repo, showNotice]);

  const handleRefreshCodex = useCallback(async () => {
    try {
      const st = await codexClient.status();
      if (st?.installed) {
        const extra = st.defaultModel || st.version || '';
        showNotice('success', extra ? `Codex 就绪 · ${extra}` : 'Codex 就绪');
      } else {
        showNotice('warning', st?.error || '未检测到本地 Codex CLI');
      }
    } catch (error) {
      showNotice('danger', `检测 Codex 状态失败：${formatError(error)}`);
    }
  }, [showNotice]);

  const handleAnnotateCurrentFile = useCallback(() => {
    if (!selectedPath) {
      showNotice('info', '请先选择一个文件');
      return;
    }
    handleOpenTriage(null);
  }, [handleOpenTriage, selectedPath, showNotice]);

  const handleFinishOnboarding = useCallback(() => {
    markOnboardingCompleted();
    setOnboardingOpen(false);
  }, []);

  const handleReplayOnboarding = useCallback(() => {
    setPaletteOpen(false);
    setOnboardingOpen(true);
  }, []);

  const resolveMediaUrl = useCallback(
    target => resolveRepoRelativePath(selectedPath, target),
    [selectedPath]
  );

  useEffect(() => {
    function onKeyDown(event) {
      if (event.altKey && !event.ctrlKey && !event.metaKey) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          handlePrevFile();
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          handleNextFile();
          return;
        }
      }
      if (
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'r' &&
        !isEditableElement(event.target)
      ) {
        if (selectedPath) {
          event.preventDefault();
          handleToggleReviewed();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleNextFile, handlePrevFile, handleToggleReviewed, selectedPath]);

  const scopeLabel = useMemo(() => getScopeLabel(scope, commits), [scope, commits]);
  const repoName =
    repo?.name || (repo?.path ? repo.path.split(/[\\/]/).filter(Boolean).at(-1) : '未选择仓库');
  const branchLabel = branchesData.current || repo?.branch || 'HEAD';
  const aheadCount = Number(repo?.ahead || 0);
  const behindCount = Number(repo?.behind || 0);
  const hasRemote = Boolean(repo?.hasRemote);
  const hasNote = Boolean(selectedPath && notedPaths.has(selectedPath));
  const isCurrentReviewed = Boolean(selectedPath && reviewed.has(selectedPath));
  const activeRawUrl = selectedPath ? gitClient.rawFileUrl(selectedPath) : '';

  const fallbackFileMeta = useMemo(() => {
    if (!selectedPath) return null;
    if (activeFile && activeFile.path === selectedPath) return activeFile;
    if (selectedRepoFile) {
      return {
        ...selectedRepoFile,
        kind: selectedKind,
      };
    }
    const name = selectedPath.split('/').at(-1) || selectedPath;
    return { path: selectedPath, name, kind: selectedKind, size: 0 };
  }, [activeFile, selectedKind, selectedPath, selectedRepoFile]);

  const localBranches = branchesData.locals?.length
    ? branchesData.locals
    : branchLabel
      ? [{ name: branchLabel, current: true, upstream: repo?.upstream || '', ahead: aheadCount, behind: behindCount }]
      : [];

  return (
    <LocaleProvider locale="zh-CN">
      <Theme
        recipe="product"
        wildness="wild"
        scheme={theme}
        density="compact"
        className="app-theme"
      >
        <div className="app-shell">
          <header className="topbar">
            <div className="topbar-left">
              <div className="brand-lockup">
                <span className="brand-mark" aria-hidden="true">GR</span>
                <div className="brand-copy">
                  <div className="brand-title-row">
                    <strong className="brand-title">GitReviewLite</strong>
                  </div>
                </div>
              </div>

              <Popover.Root open={repoPopoverOpen} onOpenChange={setRepoPopoverOpen}>
                <Popover.Trigger
                  render={
                    <button
                      type="button"
                      className="repo-summary-btn"
                      title={repo?.path ? `切换仓库或 Worktree：${repo.path}` : '切换仓库'}
                    >
                      <strong className="repo-name">{repoName}</strong>
                      {worktrees.length > 1 ? <span className="repo-wt-chip">WT {worktrees.length}</span> : null}
                      <span aria-hidden="true">▾</span>
                    </button>
                  }
                />
                <Popover.Content side="bottom" align="start" sideOffset={6} className="repo-popover">
                  {worktrees.length > 0 ? (
                    <div className="repo-popover-section">
                      <div className="repo-popover-title">Git Worktree ({worktrees.length})</div>
                      <div className="repo-popover-list">
                        {worktrees.map(wt => (
                          <button
                            key={wt.path}
                            type="button"
                            className={'repo-popover-item' + (wt.isCurrent ? ' is-current' : '')}
                            onClick={() => handleSwitchRepository(wt.path)}
                            disabled={gitBusy}
                          >
                            <span className="repo-popover-item-name">
                              {wt.isCurrent ? '✓ ' : ''}
                              {wt.branch} {wt.isMain ? '(主)' : '(WT)'}
                            </span>
                            <span className="repo-popover-item-path">{wt.path}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {recentRepos.length > 0 ? (
                    <div className="repo-popover-section">
                      <div className="repo-popover-title">最近仓库 ({recentRepos.length})</div>
                      <div className="repo-popover-list">
                        {recentRepos.map(item => (
                          <button
                            key={item.path}
                            type="button"
                            className={'repo-popover-item' + (item.isCurrent ? ' is-current' : '')}
                            onClick={() => handleSwitchRepository(item.path)}
                            disabled={gitBusy}
                          >
                            <span className="repo-popover-item-name">
                              {item.isCurrent ? '✓ ' : ''}
                              {item.name}
                            </span>
                            <span className="repo-popover-item-path">{item.path}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {canChooseRepository ? (
                    <Button size="xs" variant="secondary" onClick={() => { setRepoPopoverOpen(false); handleChooseRepository(); }}>
                      打开其他本地仓库…
                    </Button>
                  ) : null}
                </Popover.Content>
              </Popover.Root>
            </div>

            <div className="topbar-git-bar">
              <Popover.Root
                open={branchPopoverOpen}
                onOpenChange={open => {
                  setBranchPopoverOpen(open);
                  if (!open) setBranchStartCommit(null);
                }}
              >
                <Popover.Trigger
                  render={
                    <Button
                      size="sm"
                      variant="secondary"
                      className="branch-trigger-btn"
                      disabled={!repo || gitBusy}
                      title={`当前分支: ${branchLabel}`}
                    >
                      <span className="branch-trigger-label">分支: {branchLabel}</span>
                      <span className="branch-trigger-caret" aria-hidden="true">▾</span>
                    </Button>
                  }
                />
                <Popover.Content side="bottom" align="start" sideOffset={6} className="branch-popover">
                  <div className="branch-popover-header">
                    <strong>切换或新建分支</strong>
                    {branchStartCommit ? (
                      <Badge tone="info">基于 {branchStartCommit.shortHash}</Badge>
                    ) : null}
                  </div>
                  <div className="branch-list" role="list" aria-label="本地分支列表">
                    {localBranches.map(b => (
                      <button
                        key={b.name}
                        type="button"
                        className={'branch-item' + (b.current ? ' is-current' : '')}
                        onClick={() => handleCheckoutBranch(b.name)}
                        disabled={gitBusy}
                      >
                        <span className="branch-item-name">
                          {b.current ? '✓ ' : ''}
                          {b.name}
                        </span>
                        <span className="branch-item-meta">
                          {b.behind > 0 ? <span className="sync-badge is-behind">↓{b.behind}</span> : null}
                          {b.ahead > 0 ? <span className="sync-badge is-ahead">↑{b.ahead}</span> : null}
                        </span>
                      </button>
                    ))}
                  </div>
                  <form className="branch-create-row" onSubmit={handleCreateBranchSubmit}>
                    <Input
                      className="branch-create-input"
                      placeholder={
                        branchStartCommit
                          ? `基于 ${branchStartCommit.shortHash} 的新分支名`
                          : '+ 新建分支名…'
                      }
                      aria-label="新分支名称"
                      value={newBranchName}
                      onChange={event => setNewBranchName(event.target.value)}
                      disabled={gitBusy}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      variant="primary"
                      disabled={gitBusy || !newBranchName.trim()}
                    >
                      创建
                    </Button>
                  </form>
                </Popover.Content>
              </Popover.Root>

              <div className="topbar-sync-group" role="group" aria-label="远端同步">
                <Button
                  size="sm"
                  variant="secondary"
                  className="sync-btn"
                  onClick={handlePull}
                  disabled={!repo || !hasRemote || gitBusy}
                  title={hasRemote ? '从远端拉取 (git pull --ff-only)' : '未配置远程仓库'}
                >
                  <span>拉取</span>
                  {behindCount > 0 ? <span className="sync-badge is-behind">↓{behindCount}</span> : null}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  className="sync-btn"
                  onClick={handlePush}
                  disabled={!repo || !hasRemote || gitBusy}
                  title={hasRemote ? '推送到远端 (git push)' : '未配置远程仓库'}
                >
                  <span>推送</span>
                  {aheadCount > 0 ? <span className="sync-badge is-ahead">↑{aheadCount}</span> : null}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleRefresh}
                  disabled={repoLoading || gitBusy}
                  loading={repoLoading}
                  title={hasRemote ? 'Fetch 远端并刷新全部数据' : '刷新仓库状态'}
                >
                  刷新
                </Button>
              </div>
            </div>

            <div className="top-actions">
              <Button
                size="sm"
                variant={triageOpen ? 'primary' : 'secondary'}
                className={'topbar-triage-btn' + (triageOpen ? ' is-open' : '')}
                aria-pressed={triageOpen}
                onClick={() => setTriageOpen(v => !v)}
                title="打开 / 收起 Codex / ChatGPT Agent 审查汇总面板 (Ctrl/Cmd + Shift + A)"
              >
                <span>⚡ Codex Agent</span>
                {totalReviewBundleCount > 0 ? (
                  <span className="triage-count-pill">{totalReviewBundleCount}</span>
                ) : null}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setPaletteOpen(true)}
                title="打开全局命令面板 (Ctrl/Cmd + K)"
              >
                Ctrl+K
              </Button>
              <Button
                size="sm"
                variant="secondary"
                className="topbar-guide-btn"
                onClick={handleReplayOnboarding}
                title="查看 GitReviewLite 新手使用引导"
              >
                ? 引导
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setSidebarOpen(value => !value)}
                aria-pressed={!sidebarOpen}
                title={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
              >
                {sidebarOpen ? '收起列表' : '展开列表'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setTheme(current => (current === 'dark' ? 'light' : 'dark'))}
                aria-label={`切换到${theme === 'dark' ? '亮色' : '深色'}主题`}
              >
                {theme === 'dark' ? '☀ 亮色' : '☾ 深色'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={handleChooseRepository}
                disabled={!canChooseRepository || repoLoading || gitBusy}
                title={
                  canChooseRepository
                    ? '打开本地 Git 仓库目录'
                    : '浏览器预览模式不支持目录选择，请在 Electron 桌面端打开'
                }
              >
                打开仓库
              </Button>
            </div>
          </header>

          {gitNotice ? (
            <div className="git-notice-wrap">
              <Alert
                tone={gitNotice.tone}
                announcement={gitNotice.tone === 'danger' ? 'assertive' : 'polite'}
                onDismiss={() => setGitNotice(null)}
                closeLabel="关闭提示"
                className="git-notice-alert"
              >
                {gitNotice.message}
              </Alert>
            </div>
          ) : null}

          <main
            className={
              'workspace' +
              (sidebarOpen ? '' : ' is-sidebar-collapsed') +
              (triageOpen ? ' is-triage-open' : '')
            }
          >
            {sidebarOpen ? (
              <FileTreePanel
                sidebarTab={sidebarTab}
                onSidebarTabChange={handleSidebarTabChange}
                workingGroups={workingGroups}
                commits={commits}
                historyAllBranches={historyAllBranches}
                onHistoryAllBranchesChange={handleHistoryAllBranchesChange}
                selectedCommitHash={selectedCommitHash}
                selectedCommitFiles={selectedCommitFiles}
                selectedCommitLoading={selectedCommitLoading}
                onSelectCommit={handleSelectCommit}
                onRevertCommit={requestRevertCommit}
                onCreateBranchFromCommit={handleCreateBranchFromCommit}
                onStageFile={handleStageFile}
                onStageFiles={handleStageFiles}
                onStageAll={handleStageAll}
                onUnstageFile={handleUnstageFile}
                onUnstageFiles={handleUnstageFiles}
                onUnstageAll={handleUnstageAll}
                onDiscardFile={requestDiscardFile}
                onCommit={handleCommit}
                onUndoLastCommit={requestUndoLastCommit}
                gitBusy={gitBusy}
                changes={combinedWorkingChanges}
                repoFiles={repoFiles}
                changesByPath={workingChangesByPath}
                selectedPath={selectedPath}
                selectedScopeMode={scope.mode}
                reviewed={reviewed}
                notedPaths={notedPaths}
                annotationCounts={openAnnotationCounts}
                repo={repo}
                onSelect={handleSelectFile}
                onCollapse={() => setSidebarOpen(false)}
              />
            ) : null}

            <section className="review-panel" aria-label="代码差异与文件预览区">
              <Card className="diff-card" density="flush">
                {repoError && !combinedWorkingChanges.length && !repoFiles.length && !diff && !activeFile ? (
                  <div className="diff-state">
                    <Empty
                      variant="error"
                      title="无法读取仓库"
                      description={repoError}
                      actions={
                        <Button size="sm" variant="secondary" onClick={handleRefresh}>
                          重试
                        </Button>
                      }
                    />
                  </div>
                ) : !repo && !repoLoading ? (
                  <div className="diff-state">
                    <Empty
                      variant="empty"
                      title="打开一个本地 Git 仓库"
                      description="管理工作区变更、提交历史、分支同步及多格式文件预览。"
                      actions={
                        canChooseRepository ? (
                          <Button variant="primary" onClick={handleChooseRepository}>
                            打开仓库
                          </Button>
                        ) : undefined
                      }
                    />
                  </div>
                ) : !selectedPath && !activeChanges.length && !repoLoading ? (
                  <div className="diff-state">
                    <Empty
                      variant="empty"
                      title="工作区干净"
                      description="当前没有待审查的差异文件，可切换左侧「历史」或「文件」页签浏览仓库内容。"
                      actions={
                        commits.length > 0 ? (
                          <Button
                            variant="secondary"
                            onClick={() => handleSidebarTabChange('history')}
                          >
                            查看提交历史 ({commits[0].shortHash})
                          </Button>
                        ) : undefined
                      }
                    />
                  </div>
                ) : showMediaViewer ? (
                  <MediaFileViewer
                    file={fallbackFileMeta}
                    rawUrl={activeRawUrl}
                    loading={activeFileLoading || (!activeFile && !activeFileError && !isDirectMedia)}
                    error={activeFileError}
                    hasDiff={hasDiff && !isDirectMedia}
                    onSwitchToDiff={
                      hasDiff && !isDirectMedia ? () => setViewerOverride('diff') : undefined
                    }
                    sidebarOpen={sidebarOpen}
                    onToggleSidebar={() => setSidebarOpen(value => !value)}
                    reviewed={isCurrentReviewed}
                    onToggleReviewed={handleToggleReviewed}
                    hasNote={hasNote}
                    notesOpen={notesOpen}
                    onToggleNotes={() => setNotesOpen(value => !value)}
                    resolveMediaUrl={resolveMediaUrl}
                  />
                ) : (
                  <IdeaDiffViewer
                    diff={diff?.__scopeKey === diffKey ? diff : null}
                    loading={diffLoading || (repoLoading && !diff)}
                    error={diffError}
                    fileIndex={fileIndex >= 0 ? fileIndex : 0}
                    fileCount={activeChanges.length}
                    onPrevFile={handlePrevFile}
                    onNextFile={handleNextFile}
                    reviewed={isCurrentReviewed}
                    onToggleReviewed={handleToggleReviewed}
                    hasNote={hasNote}
                    notesOpen={notesOpen}
                    onToggleNotes={() => setNotesOpen(value => !value)}
                    decisionKey={`${repo?.path || ''}::${diffKey}`}
                    sidebarOpen={sidebarOpen}
                    onToggleSidebar={() => setSidebarOpen(value => !value)}
                    onSwitchToPreview={
                      PREVIEWABLE_DIFF_KINDS.has(selectedKind)
                        ? () => setViewerOverride('preview')
                        : undefined
                    }
                    canApplyToFile={isWorkingDiffMode}
                    applyingFile={applyingFile}
                    onApplyToFile={isWorkingDiffMode ? requestApplyToFile : undefined}
                    blameScopeRef={scope.mode === 'commit' ? scope.commit : ''}
                    onJumpToCommit={handleJumpToCommit}
                    canStageHunk={scope.mode === 'unstaged' && !selectedChange?.untracked && !selectedChange?.conflict}
                    canUnstageHunk={scope.mode === 'staged' && !selectedChange?.conflict}
                    hunkBusy={gitBusy}
                    onStageHunk={handleStageHunk}
                    onUnstageHunk={handleUnstageHunk}
                    annotations={currentFileAnnotations}
                    onAddAnnotation={handleAddAnnotation}
                    onOpenTriage={handleOpenTriage}
                    totalReviewBundleCount={totalReviewBundleCount}
                  />
                )}
              </Card>

              <ReviewNotesDrawer
                open={notesOpen}
                filePath={selectedPath}
                note={note}
                onChange={handleNoteChange}
                onClose={() => setNotesOpen(false)}
                onPromoteToTriage={handlePromoteNoteToTriage}
              />
            </section>

            <CodexTriageDrawer
              open={triageOpen}
              onClose={() => setTriageOpen(false)}
              repo={repo}
              scopeLabel={scopeLabel}
              currentFilePath={selectedPath}
              annotations={annotations}
              onAnnotationsChange={handleAnnotationsChange}
              focusAnnotationId={focusAnnotationId}
              onJumpToAnnotation={handleJumpToAnnotation}
              onRefreshRepo={handleRefresh}
              fileNotesCount={fileNotesCount}
              reviewSummary={reviewSummary}
              onImportFileNotes={handleImportFileNotes}
              onNotify={showNotice}
            />
          </main>

          <footer className="statusbar">
            <span className="status-dot" aria-hidden="true" />
            <span className="status-message" title={statusMessage}>{statusMessage}</span>
            <span className="status-divider" aria-hidden="true">|</span>
            <span className="status-scope">{scopeLabel}</span>
            {selectedChange ? (
              <>
                <span className="status-divider" aria-hidden="true">|</span>
                <span className="status-stats">
                  {selectedChange.binary
                    ? 'BINARY'
                    : `+${selectedChange.added || 0} -${selectedChange.deleted || 0}`}
                </span>
              </>
            ) : selectedRepoFile ? (
              <>
                <span className="status-divider" aria-hidden="true">|</span>
                <span className="status-stats">{formatBytes(selectedRepoFile.size)}</span>
              </>
            ) : null}
            <span className="status-spacer" />
            <span className="status-shortcuts">Alt+←/→ 切文件 · R 已审 · Ctrl+Z 撤销选块</span>
            <span className="status-divider" aria-hidden="true">|</span>
            <span className="status-readonly">
              {scope.mode === 'commit' ? '历史提交 · 只读审查' : '本地工作区 · 写操作需确认'}
            </span>
          </footer>

          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            repoFiles={repoFiles}
            changes={combinedWorkingChanges}
            branches={localBranches}
            worktrees={worktrees}
            recentRepos={recentRepos}
            theme={theme}
            onSelectFile={handleSelectFile}
            onCheckoutBranch={handleCheckoutBranch}
            onSwitchRepo={handleSwitchRepository}
            onToggleTheme={() => setTheme(current => (current === 'dark' ? 'light' : 'dark'))}
            onSwitchTab={handleSidebarTabChange}
            onRefresh={handleRefresh}
            onStageAll={workingGroups.unstaged.length > 0 ? handleStageAll : undefined}
            onToggleSidebar={() => setSidebarOpen(value => !value)}
            onOpenTriage={() => handleOpenTriage(null)}
            onRefreshCodex={handleRefreshCodex}
            onAnnotateCurrentFile={selectedPath ? handleAnnotateCurrentFile : undefined}
            onOpenOnboarding={handleReplayOnboarding}
          />

          <OnboardingTour
            open={onboardingOpen}
            onComplete={handleFinishOnboarding}
            onSkip={handleFinishOnboarding}
            onOpenCodexAgent={() => {
              handleFinishOnboarding();
              setTriageOpen(true);
            }}
          />

          <AlertDialog.Root
            open={Boolean(confirmDialog)}
            onOpenChange={open => {
              if (!open) setConfirmDialog(null);
            }}
          >
            <AlertDialog.Content>
              <AlertDialog.Header>
                <AlertDialog.Title>{confirmDialog?.title || '确认操作'}</AlertDialog.Title>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <AlertDialog.Description>
                  {confirmDialog?.description || ''}
                </AlertDialog.Description>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setConfirmDialog(null)}
                >
                  取消
                </Button>
                <Button
                  variant={confirmDialog?.tone === 'danger' ? 'danger' : 'primary'}
                  size="sm"
                  onClick={handleConfirmAction}
                >
                  {confirmDialog?.confirmLabel || '确定'}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Content>
          </AlertDialog.Root>
        </div>
      </Theme>
    </LocaleProvider>
  );
}

createRoot(document.getElementById('root')).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
