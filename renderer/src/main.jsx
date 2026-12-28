import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from 'wild-ui/components/surfaces';
import { Button } from 'wild-ui/components/button';
import { TextArea } from 'wild-ui/components/fields';
import { LocaleProvider } from 'wild-ui/components/locale';
import { Theme } from 'wild-ui/components/theme';
import 'wild-ui/styles.css';
import './style.css';

const service = window.gitReview;
const initialStatus = '打开一个 Git 仓库开始审查';
const themeStorageKey = 'git-review-lite:theme';

function safeGet(key) { try { return window.localStorage.getItem(key); } catch { return null; } }
function safeSet(key, value) { try { window.localStorage.setItem(key, value); } catch {} }
function safeRemove(key) { try { window.localStorage.removeItem(key); } catch {} }
function repoKey(repo) { return repo?.path || 'repo'; }
function reviewKey(repo, path) { return `git-review-lite:${repoKey(repo)}:reviewed:${path}`; }
function noteKey(repo, path) { return `git-review-lite:${repoKey(repo)}:note:${path}`; }
function statusLabel(status) { return status === '??' ? 'A' : status?.trim().slice(-1) || 'M'; }
function statusClass(status) { return statusLabel(status).toLowerCase(); }
function showError(error) { return error?.message || String(error); }

function parsePatch(value) {
  let oldLine = 0;
  let newLine = 0;
  return String(value || '').split('\n').filter((line, index, list) => !(index === list.length - 1 && line === '')).map(line => {
    if (line.startsWith('@@')) {
      const match = line.match(/-(\d+)(?:,\d+)? \+(\d+)(?:,\d+)?/);
      if (match) { oldLine = Number(match[1]); newLine = Number(match[2]); }
      return { type: 'hunk', text: line };
    }
    if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) return { type: 'header', text: line };
    if (line.startsWith('+')) return { type: 'add', oldLine: '', newLine: newLine++, text: line.slice(1) };
    if (line.startsWith('-')) return { type: 'remove', oldLine: oldLine++, newLine: '', text: line.slice(1) };
    if (line.startsWith(' ')) return { type: 'context', oldLine: oldLine++, newLine: newLine++, text: line.slice(1) };
    return { type: 'context', oldLine: oldLine++, newLine: newLine++, text: line };
  });
}

function App() {
  const [repo, setRepo] = useState(null);
  const [changes, setChanges] = useState([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [patch, setPatch] = useState('');
  const [note, setNote] = useState('');
  const [reviewed, setReviewed] = useState(new Set());
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState(initialStatus);
  const [error, setError] = useState('');
  const [theme, setTheme] = useState(() => safeGet(themeStorageKey) === 'light' ? 'light' : 'dark');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    safeSet(themeStorageKey, theme);
  }, [theme]);

  const selectFile = useCallback(async (path, availableChanges = changes, activeRepo = repo) => {
    if (!path) return;
    setSelectedPath(path);
    setPatch('');
    setError('');
    setNote(safeGet(noteKey(activeRepo, path)) || '');
    setStatus(`正在读取 ${path}`);
    try {
      const result = await service.diff(path);
      setPatch(result?.patch || '');
      const change = availableChanges.find(item => item.path === path);
      setStatus(`${path} · ${change?.added || 0} 新增，${change?.deleted || 0} 删除`);
    } catch (cause) {
      setError(showError(cause));
      setStatus('读取失败');
    }
  }, [changes, repo]);

  const refresh = useCallback(async (activeRepo = repo, preferredPath = selectedPath) => {
    if (!activeRepo) return;
    setLoading(true);
    setError('');
    try {
      const current = await service.repository();
      const items = await service.changes();
      setRepo(current);
      setChanges(items || []);
      setReviewed(new Set((items || []).filter(item => safeGet(reviewKey(current, item.path))).map(item => item.path)));
      const nextPath = items?.some(item => item.path === preferredPath) ? preferredPath : items?.[0]?.path || '';
      if (nextPath) await selectFile(nextPath, items, current);
      else {
        setSelectedPath('');
        setPatch('');
        setNote('');
        setStatus('工作区没有待审查的改动');
      }
    } catch (cause) {
      setError(showError(cause));
      setStatus('读取失败');
    } finally {
      setLoading(false);
    }
  }, [repo, selectedPath, selectFile]);

  const chooseRepository = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const chosen = await service.chooseRepository();
      if (chosen?.path) {
        setRepo(chosen);
        await refresh(chosen, '');
      } else setStatus('没有选择仓库');
    } catch (cause) {
      setError(showError(cause));
      setStatus('打开失败');
    } finally { setLoading(false); }
  }, [refresh]);

  useEffect(() => {
    service.repository().then(current => {
      if (current?.path) { setRepo(current); refresh(current, ''); }
    }).catch(() => setStatus(initialStatus));
  }, []);

  const selectedChange = changes.find(item => item.path === selectedPath);
  const rows = useMemo(() => parsePatch(patch), [patch]);
  const repoName = repo?.path?.split('/').filter(Boolean).at(-1) || '未选择仓库';
  const branch = repo?.branch || 'detached HEAD';

  function toggleReviewed() {
    if (!repo || !selectedPath) return;
    const key = reviewKey(repo, selectedPath);
    const next = new Set(reviewed);
    if (next.has(selectedPath)) { next.delete(selectedPath); safeRemove(key); }
    else { next.add(selectedPath); safeSet(key, '1'); }
    setReviewed(next);
  }

  function updateNote(event) {
    const value = event.target.value;
    setNote(value);
    if (repo && selectedPath) safeSet(noteKey(repo, selectedPath), value);
  }

  return <LocaleProvider locale="zh-CN"><Theme scheme={theme} recipe="product" wildness="wild" density="compact" className="app-theme"><div className="app-shell">
    <header className="topbar"><div className="brand-lockup"><span className="brand-mark">GR</span><div><strong>GitReviewLite</strong><span>本地 Git 变更审查</span></div></div><div className="repo-summary"><strong>{repoName}</strong><span>{branch} · {repo?.commit || '未提交'}</span></div><div className="top-actions"><div className="theme-switcher" role="group" aria-label="主题模式"><Button size="sm" variant={theme === 'dark' ? 'primary' : 'secondary'} onClick={() => setTheme('dark')}>深色</Button><Button size="sm" variant={theme === 'light' ? 'primary' : 'secondary'} onClick={() => setTheme('light')}>亮色</Button></div><Button size="sm" variant="secondary" onClick={chooseRepository} loading={loading}>打开仓库</Button><Button size="sm" variant="primary" onClick={() => refresh()} disabled={!repo || loading}>刷新</Button></div></header>
    <main className="workspace"><Card className="file-panel" density="flush"><CardHeader className="panel-heading"><div><CardTitle as="h2">变更文件</CardTitle><CardDescription>{changes.length} 个文件 · 已审查 {reviewed.size}</CardDescription></div><Badge tone={changes.length ? 'warning' : 'neutral'}>{changes.length}</Badge></CardHeader><CardContent className="file-list">{changes.length === 0 ? <div className="empty-state">{repo ? '工作区干净' : '尚未选择仓库'}</div> : changes.map(change => <button className={`file-row${change.path === selectedPath ? ' is-active' : ''}${reviewed.has(change.path) ? ' is-reviewed' : ''}`} key={`${change.status}-${change.path}`} onClick={() => selectFile(change.path)} type="button"><span className={`file-status status-${statusClass(change.status)}`}>{statusLabel(change.status)}</span><span className="file-name">{change.path}</span><span className="file-stats">{change.added ? `+${change.added}` : ''}{change.deleted ? ` −${change.deleted}` : ''}</span></button>)}</CardContent></Card>
      <section className="review-panel"><Card className="diff-card" density="flush"><CardHeader className="diff-heading"><div className="diff-title-wrap"><CardTitle as="h2">{selectedPath || '选择一个文件'}</CardTitle><CardDescription>{selectedChange ? `${statusLabel(selectedChange.status)} · ${selectedChange.added || 0} 新增 · ${selectedChange.deleted || 0} 删除` : '统一 Diff 视图'}</CardDescription></div><Button size="sm" variant={reviewed.has(selectedPath) ? 'secondary' : 'primary'} disabled={!selectedPath} onClick={toggleReviewed}>{reviewed.has(selectedPath) ? '已审查' : '标记为已审查'}</Button></CardHeader><CardContent className="diff-content">{error ? <div className="error-state">{error}</div> : rows.length ? <DiffRows rows={rows} /> : <div className="empty-state">选择文件后显示变更内容</div>}</CardContent></Card>
        <Card className="note-card" density="flush"><CardHeader className="note-heading"><div><CardTitle as="h3">审查备注</CardTitle><CardDescription>备注仅保存在本机</CardDescription></div><Badge tone="info">LOCAL</Badge></CardHeader><CardContent><TextArea aria-label="审查备注" value={note} onChange={updateNote} disabled={!selectedPath} placeholder="记录一个需要回看的问题……" rows={3} /></CardContent></Card></section>
    </main><footer className="statusbar"><span className="status-dot" />{status}<span className="status-spacer" />{repo?.path || '本地优先 · 无云端账号'}</footer>
  </div></Theme></LocaleProvider>;
}

function DiffRows({ rows }) { return <div className="git-diff" role="region" aria-label="Git diff">{rows.map((row, index) => row.type === 'hunk' ? <div className="diff-hunk" key={index}>{row.text}</div> : row.type === 'header' ? <div className="diff-header" key={index}>{row.text}</div> : <div className={`diff-line diff-${row.type}`} key={index}><span className="line-number">{row.oldLine}</span><span className="line-number">{row.newLine}</span><span className="line-marker">{row.type === 'add' ? '+' : row.type === 'remove' ? '−' : ' '}</span><code>{row.text}</code></div>)}</div>; }
function ErrorBoundary({ children }) { return children; }
createRoot(document.getElementById('root')).render(<ErrorBoundary><App /></ErrorBoundary>);
