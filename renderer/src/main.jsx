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

function buildFileTree(changes) {
  const root = { type: 'folder', name: '', path: '', children: [] };
  for (const change of changes) {
    const parts = change.path.split('/').filter(Boolean);
    let parent = root;
    parts.forEach((part, index) => {
      const isFile = index === parts.length - 1;
      let child = parent.children.find(item => item.name === part && item.type === (isFile ? 'file' : 'folder'));
      if (!child) {
        child = isFile
          ? { type: 'file', name: part, path: change.path, change }
          : { type: 'folder', name: part, path: parent.path ? `${parent.path}/${part}` : part, children: [] };
        parent.children.push(child);
      }
      parent = child;
    });
  }
  const sortNodes = nodes => nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
  });
  const sortTree = node => {
    if (node.type === 'folder') {
      sortNodes(node.children);
      node.children.forEach(sortTree);
    }
  };
  sortTree(root);
  return root.children;
}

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
    if (line.startsWith('\\ No newline')) return { type: 'meta', text: line };
    if (line.startsWith('+')) return { type: 'add', oldLine: '', newLine: newLine++, text: line.slice(1) };
    if (line.startsWith('-')) return { type: 'remove', oldLine: oldLine++, newLine: '', text: line.slice(1) };
    if (line.startsWith(' ')) return { type: 'context', oldLine: oldLine++, newLine: newLine++, text: line.slice(1) };
    return { type: 'context', oldLine: oldLine++, newLine: newLine++, text: line };
  });
}

function buildSideBySideRows(rows) {
  const result = [];
  let removed = [];
  let added = [];
  const flushChanges = () => {
    const count = Math.max(removed.length, added.length);
    for (let index = 0; index < count; index += 1) {
      result.push({
        type: 'line',
        left: removed[index] ? { kind: 'remove', number: removed[index].oldLine, text: removed[index].text } : null,
        right: added[index] ? { kind: 'add', number: added[index].newLine, text: added[index].text } : null,
      });
    }
    removed = [];
    added = [];
  };
  for (const row of rows) {
    if (row.type === 'remove') { removed.push(row); continue; }
    if (row.type === 'add') { added.push(row); continue; }
    flushChanges();
    if (row.type === 'header') result.push({ type: 'header', text: row.text });
    else if (row.type === 'meta') result.push({ type: 'meta', text: row.text });
    else if (row.type === 'hunk') result.push({ type: 'hunk', text: row.text });
    else result.push({
      type: 'line',
      left: { kind: 'context', number: row.oldLine, text: row.text },
      right: { kind: 'context', number: row.newLine, text: row.text },
    });
  }
  flushChanges();
  return result;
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
  const [mergeSelections, setMergeSelections] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    safeSet(themeStorageKey, theme);
  }, [theme]);

  const selectFile = useCallback(async (path, availableChanges = changes, activeRepo = repo) => {
    if (!path) return;
    setSelectedPath(path);
    setPatch('');
    setMergeSelections({});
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
  const splitRows = useMemo(() => buildSideBySideRows(rows), [rows]);
  const mergedRows = useMemo(() => splitRows.map((row, index) => {
    if (row.type !== 'line') return row;
    const side = mergeSelections[index] || (row.right ? 'right' : 'left');
    const source = side === 'left' ? row.left : row.right;
    return { ...row, selectedSide: side, center: source ? { ...source, kind: 'merged', number: row.right?.number || row.left?.number } : null };
  }), [splitRows, mergeSelections]);
  const fileTree = useMemo(() => buildFileTree(changes), [changes]);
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

  async function saveMergedFile() {
    if (!repo || !selectedPath || selectedChange?.editable === false) return;
    setSaving(true);
    setError('');
    try {
      const choices = mergedRows.filter(row => row.type === 'line').map(row => row.selectedSide);
      await service.saveMerge(selectedPath, choices);
      await refresh(repo, selectedPath);
      setStatus(`已保存合并结果 ${selectedPath}`);
    } catch (cause) {
      setError(showError(cause));
      setStatus('保存失败');
    } finally {
      setSaving(false);
    }
  }

  return <LocaleProvider locale="zh-CN"><Theme scheme={theme} recipe="product" wildness="wild" density="compact" className="app-theme"><div className="app-shell">
    <header className="topbar"><div className="brand-lockup"><span className="brand-mark">GR</span><div><strong>GitReviewLite</strong><span>本地 Git 变更审查</span></div></div><div className="repo-summary"><strong>{repoName}</strong><span>{branch} · {repo?.commit || '未提交'}</span></div><div className="top-actions"><Button size="sm" variant="secondary" className="theme-toggle" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label={`切换到${theme === 'dark' ? '亮色' : '深色'}主题`}>{theme === 'dark' ? '☀ 亮色' : '☾ 深色'}</Button><Button size="sm" variant="secondary" onClick={chooseRepository} loading={loading}>打开仓库</Button><Button size="sm" variant="primary" onClick={() => refresh()} disabled={!repo || loading}>刷新</Button></div></header>
    <main className="workspace"><Card className="file-panel" density="flush"><CardHeader className="panel-heading"><div><CardTitle as="h2">变更文件</CardTitle><CardDescription>{changes.length} 个文件 · 已审查 {reviewed.size}</CardDescription></div><Badge tone={changes.length ? 'warning' : 'neutral'}>{changes.length}</Badge></CardHeader><CardContent className="file-list">{changes.length === 0 ? <div className="empty-state">{repo ? '工作区干净' : '尚未选择仓库'}</div> : <FileTree nodes={fileTree} selectedPath={selectedPath} reviewed={reviewed} onSelect={selectFile} />}</CardContent></Card>
      <section className="review-panel"><Card className="diff-card" density="flush"><CardHeader className="diff-heading"><div className="diff-title-wrap"><CardTitle as="h2">{selectedPath || '选择一个文件'}</CardTitle><CardDescription>{selectedChange ? `${statusLabel(selectedChange.status)} · ${selectedChange.added || 0} 新增 · ${selectedChange.deleted || 0} 删除` : '三方合并 Diff 视图'}</CardDescription></div><div className="diff-actions"><Button size="sm" variant="primary" disabled={!selectedPath || !repo || saving || selectedChange?.editable === false} loading={saving} onClick={saveMergedFile}>保存合并结果</Button><Button size="sm" variant={reviewed.has(selectedPath) ? 'secondary' : 'primary'} disabled={!selectedPath} onClick={toggleReviewed}>{reviewed.has(selectedPath) ? '已审查' : '标记为已审查'}</Button></div></CardHeader><CardContent className="diff-content">{error ? <div className="error-state">{error}</div> : mergedRows.length ? <ThreeWayDiff rows={mergedRows} onChoose={(index, side) => setMergeSelections(previous => ({ ...previous, [index]: side }))} onChooseAll={side => setMergeSelections(Object.fromEntries(mergedRows.map((row, index) => row.type === 'line' ? [index, side] : null).filter(Boolean)))} /> : <div className="empty-state">选择文件后显示变更内容</div>}</CardContent></Card>
        <Card className="note-card" density="flush"><CardHeader className="note-heading"><div><CardTitle as="h3">审查备注</CardTitle><CardDescription>备注仅保存在本机</CardDescription></div><Badge tone="info">LOCAL</Badge></CardHeader><CardContent><TextArea aria-label="审查备注" value={note} onChange={updateNote} disabled={!selectedPath} placeholder="记录一个需要回看的问题……" rows={3} /></CardContent></Card></section>
    </main><footer className="statusbar"><span className="status-dot" />{status}<span className="status-spacer" />{repo?.path || '本地优先 · 无云端账号'}</footer>
  </div></Theme></LocaleProvider>;
}

function ThreeWayDiff({ rows, onChoose, onChooseAll }) {
  return <div className="three-way-diff" role="region" aria-label="Git 三方合并 Diff"><div className="merge-toolbar"><span>合并结果 · 预览</span><div><button type="button" onClick={() => onChooseAll('left')}>全部使用旧版本</button><button type="button" onClick={() => onChooseAll('right')}>全部使用工作区</button></div></div><div className="three-way-head"><span>旧版本</span><span>合并结果</span><span>工作区变更</span></div>{rows.map((row, index) => {
    if (row.type === 'header' || row.type === 'meta') return <div className="three-way-meta" key={index}>{row.text}</div>;
    if (row.type === 'hunk') return <div className="three-way-hunk" key={index}>{row.text}</div>;
    const changed = row.left?.kind !== 'context' || row.right?.kind !== 'context';
    return <div className="three-way-row" key={index}><DiffCell line={row.left} /><div className="merge-cell"><DiffCell line={row.center} />{changed && <div className="merge-actions">{row.left && <button type="button" className={row.selectedSide === 'left' ? 'is-selected' : ''} onClick={() => onChoose(index, 'left')}>← 使用左侧</button>}{row.right && <button type="button" className={row.selectedSide === 'right' ? 'is-selected' : ''} onClick={() => onChoose(index, 'right')}>使用右侧 →</button>}</div>}</div><DiffCell line={row.right} /></div>;
  })}</div>;
}
function DiffCell({ line }) {
  return <div className={`diff-cell${line ? ` diff-cell-${line.kind}` : ' diff-cell-empty'}`}><span className="split-line-number">{line?.number || ''}</span><span className="split-line-marker">{line?.kind === 'add' ? '+' : line?.kind === 'remove' ? '−' : line ? ' ' : ''}</span><code>{line?.text || ''}</code></div>;
}
function FileTree({ nodes, selectedPath, reviewed, onSelect }) { return <div className="file-tree">{nodes.map(node => <FileTreeNode key={`${node.type}-${node.path}`} node={node} level={0} selectedPath={selectedPath} reviewed={reviewed} onSelect={onSelect} />)}</div>; }
function FileTreeNode({ node, level, selectedPath, reviewed, onSelect }) {
  const [open, setOpen] = useState(true);
  if (node.type === 'folder') {
    return <div className="tree-folder-group"><button className="tree-folder" style={{ '--tree-level': level }} type="button" onClick={() => setOpen(value => !value)} aria-expanded={open}><span className="tree-caret">{open ? '▾' : '▸'}</span><span className="tree-folder-icon">📁</span><span>{node.name}</span></button>{open && node.children.map(child => <FileTreeNode key={`${child.type}-${child.path}`} node={child} level={level + 1} selectedPath={selectedPath} reviewed={reviewed} onSelect={onSelect} />)}</div>;
  }
  const change = node.change;
  return <button className={`file-row tree-file${change.path === selectedPath ? ' is-active' : ''}${reviewed.has(change.path) ? ' is-reviewed' : ''}`} style={{ '--tree-level': level }} onClick={() => onSelect(change.path)} type="button"><span className={`file-status status-${statusClass(change.status)}`}>{statusLabel(change.status)}</span><span className="file-name">{node.name}</span><span className="file-stats">{change.added ? `+${change.added}` : ''}{change.deleted ? ` −${change.deleted}` : ''}</span></button>;
}
function ErrorBoundary({ children }) { return children; }
createRoot(document.getElementById('root')).render(<ErrorBoundary><App /></ErrorBoundary>);
