import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
function reviewKey(repo, filePath) { return 'git-review-lite:' + repoKey(repo) + ':reviewed:' + filePath; }
function noteKey(repo, filePath) { return 'git-review-lite:' + repoKey(repo) + ':note:' + filePath; }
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
          : { type: 'folder', name: part, path: parent.path ? parent.path + '/' + part : part, children: [] };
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

function cloneSections(sections) {
  return (sections || []).map(section => ({
    ...section,
    left: (section.left || []).map(line => ({ ...line })),
    right: (section.right || []).map(line => ({ ...line })),
    result: (section.result || []).map(line => ({ ...line })),
  }));
}

function flattenSections(sections, endsWithNewline) {
  const lines = [];
  for (const section of sections || []) {
    for (const line of section.result || []) lines.push(typeof line === 'string' ? line : line.text);
  }
  return lines.join('\n') + (endsWithNewline && lines.length ? '\n' : '');
}

function lineObjects(value) {
  if (!value) return [];
  return value.split('\n').map(text => ({ text, number: '' }));
}

function sectionText(section, key) {
  return (section?.[key] || []).map(line => line.text).join('\n');
}

function isConflictResolved(section) {
  if (section?.type !== 'conflict') return false;
  return section.resolved === true;
}

function applySide(sections, side) {
  return sections.map(section => {
    if (section.type !== 'change' && section.type !== 'conflict') return section;
    const source = side === 'left' ? section.left : section.right;
    return { ...section, result: source.map(line => ({ text: line.text, number: '' })), resolved: section.type === 'conflict' ? true : section.resolved };
  });
}

function buildResultLineStarts(sections) {
  let cursor = 1;
  return sections.map(section => {
    const start = cursor;
    cursor += section.result?.length || 0;
    return start;
  });
}

function App() {
  const [repo, setRepo] = useState(null);
  const [changes, setChanges] = useState([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [mergeModel, setMergeModel] = useState(null);
  const [sections, setSections] = useState([]);
  const [note, setNote] = useState('');
  const [reviewed, setReviewed] = useState(new Set());
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState(initialStatus);
  const [error, setError] = useState('');
  const [theme, setTheme] = useState(() => safeGet(themeStorageKey) || 'light');
  const [saving, setSaving] = useState(false);
  const [mergeNotice, setMergeNotice] = useState('');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    safeSet(themeStorageKey, theme);
  }, [theme]);

  const selectFile = useCallback(async (filePath, availableChanges = changes, activeRepo = repo) => {
    if (!filePath) return;
    setSelectedPath(filePath);
    setMergeModel(null);
    setSections([]);
    setError('');
    setNote(safeGet(noteKey(activeRepo, filePath)) || '');
    setStatus('正在读取 ' + filePath);
    try {
      const model = await service.mergeModel(filePath);
      setMergeModel(model);
      setSections(cloneSections(model?.sections));
      const change = availableChanges.find(item => item.path === filePath);
      setStatus(filePath + ' · ' + (change?.added || 0) + ' 新增，' + (change?.deleted || 0) + ' 删除');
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
        setMergeModel(null);
        setSections([]);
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
    } finally {
      setLoading(false);
    }
  }, [refresh]);

  useEffect(() => {
    service.repository().then(current => {
      if (current?.path) {
        setRepo(current);
        refresh(current, '');
      }
    }).catch(() => setStatus(initialStatus));
  }, []);

  const selectedChange = changes.find(item => item.path === selectedPath);
  const fileTree = useMemo(() => buildFileTree(changes), [changes]);
  const resultLineStarts = useMemo(() => buildResultLineStarts(sections), [sections]);
  const repoName = repo?.path?.split('/').filter(Boolean).at(-1) || '未选择仓库';
  const branch = repo?.branch || 'detached HEAD';
  const canSave = Boolean(repo && selectedPath && selectedChange?.editable !== false && mergeModel && !saving);

  function toggleReviewed() {
    if (!repo || !selectedPath) return;
    const key = reviewKey(repo, selectedPath);
    const next = new Set(reviewed);
    if (next.has(selectedPath)) {
      next.delete(selectedPath);
      safeRemove(key);
    } else {
      next.add(selectedPath);
      safeSet(key, '1');
    }
    setReviewed(next);
  }

  function updateNote(event) {
    const value = event.target.value;
    setNote(value);
    if (repo && selectedPath) safeSet(noteKey(repo, selectedPath), value);
  }

  function updateSection(index, value) {
    setSections(previous => previous.map((section, sectionIndex) => (
      sectionIndex === index ? { ...section, result: lineObjects(value), resolved: section.type === 'conflict' ? value === sectionText(section, 'left') || value === sectionText(section, 'right') : section.resolved } : section
    )));
  }

  function updateContextLine(sectionIndex, lineIndex, value) {
    setSections(previous => previous.map((section, currentIndex) => {
      if (currentIndex !== sectionIndex) return section;
      return { ...section, result: section.result.map((line, currentLine) => currentLine === lineIndex ? { ...line, text: value } : line) };
    }));
  }

  function chooseAll(side) {
    setSections(previous => applySide(previous, side));
  }

  function chooseNonConflicting(side) {
    setSections(previous => previous.map(section => {
      if (section.type !== 'change') return section;
      const leftText = (section.left || []).map(line => line.text).join('\n');
      const rightText = (section.right || []).map(line => line.text).join('\n');
      const resultText = (section.result || []).map(line => line.text).join('\n');
      let source = side === 'left' ? section.left : section.right;
      if (side === 'both') {
        if (resultText === leftText && resultText !== rightText) source = section.right;
        else if (resultText === rightText && resultText !== leftText) source = section.left;
        else source = section.right;
      }
      return { ...section, result: source.map(line => ({ text: line.text, number: '' })) };
    }));
  }

  function expandGap(index) {
    setSections(previous => previous.map((section, sectionIndex) => {
      if (sectionIndex !== index || section.type !== 'gap') return section;
      const lines = (section.result || []).map(line => ({ text: line.text, number: line.number || '' }));
      return { type: 'context', left: lines.map(line => ({ ...line })), right: lines.map(line => ({ ...line })), result: lines.map(line => ({ ...line })) };
    }));
    setMergeNotice('Expanded unchanged lines');
    window.setTimeout(() => setMergeNotice(''), 1800);
  }

  function notifyMerge(message) {
    setMergeNotice(message);
    window.setTimeout(() => setMergeNotice(''), 1800);
  }

  async function saveMergedFile(closeAfterSave = false) {
    if (!canSave) return;
    setSaving(true);
    setError('');
    try {
      const content = flattenSections(sections, mergeModel.endsWithNewline);
      const updated = await service.saveMergeResult(selectedPath, content);
      setMergeModel(updated);
      setSections(cloneSections(updated.sections));
      setStatus('已应用合并结果 ' + selectedPath);
      if (!closeAfterSave) {
        setMergeNotice('Saved merged result to ' + selectedPath);
        window.setTimeout(() => setMergeNotice(''), 2200);
      }
      if (closeAfterSave) {
        setSelectedPath('');
        setMergeModel(null);
        setSections([]);
        setNote('');
        setStatus('已保存并关闭当前文件');
      }
    } catch (cause) {
      setError(showError(cause));
      setStatus('保存失败');
    } finally {
      setSaving(false);
    }
  }

  return <LocaleProvider locale="zh-CN"><Theme scheme={theme} wildness="standard" density="compact" className="app-theme"><div className={'app-shell' + (mergeModel ? ' merge-mode' : '')}>
    <header className="topbar">
      <div className="brand-lockup"><span className="brand-mark">GR</span><div><strong>GitReviewLite</strong><span>本地 Git 变更审查</span></div></div>
      <div className="repo-summary"><strong>{repoName}</strong><span>{branch} · {repo?.commit || '未提交'}</span></div>
      <div className="top-actions"><Button size="sm" variant="secondary" className="theme-toggle" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label={'切换到' + (theme === 'dark' ? '亮色' : '深色') + '主题'}>{theme === 'dark' ? '☀ 亮色' : '☾ 深色'}</Button><Button size="sm" variant="secondary" onClick={chooseRepository} loading={loading}>打开仓库</Button><Button size="sm" variant="primary" onClick={() => refresh()} disabled={!repo || loading}>刷新</Button></div>
    </header>
    <main className="workspace">
      <Card className="file-panel" density="flush"><CardHeader className="panel-heading"><div><CardTitle as="h2">变更文件</CardTitle><CardDescription>{changes.length} 个文件 · 已审查 {reviewed.size}</CardDescription></div><Badge tone={changes.length ? 'warning' : 'neutral'}>{changes.length}</Badge></CardHeader><CardContent className="file-list">{changes.length === 0 ? <div className="empty-state">{repo ? '工作区干净' : '尚未选择仓库'}</div> : <FileTree nodes={fileTree} selectedPath={selectedPath} reviewed={reviewed} onSelect={selectFile} />}</CardContent></Card>
      <section className="review-panel">
        <Card className="diff-card" density="flush">
          <CardHeader className="diff-heading"><div className="diff-title-wrap"><CardTitle as="h2">{selectedPath || '选择一个文件'}</CardTitle><CardDescription>{mergeModel ? mergeModel.stats.changes + ' 个变更块 · ' + mergeModel.stats.conflicts + ' 个冲突' : '三方合并编辑器'}</CardDescription></div><Button size="sm" variant={reviewed.has(selectedPath) ? 'secondary' : 'primary'} disabled={!selectedPath} onClick={toggleReviewed}>{reviewed.has(selectedPath) ? '已审查' : '标记为已审查'}</Button></CardHeader>
          <CardContent className="diff-content">{error ? <div className="error-state">{error}</div> : mergeModel ? <MergeViewer model={mergeModel} sections={sections} resultLineStarts={resultLineStarts} onUpdateSection={updateSection} onUpdateContextLine={updateContextLine} onChooseAll={chooseAll} onChooseNonConflicting={chooseNonConflicting} onExpandGap={expandGap} onNotice={notifyMerge} notice={mergeNotice} onSave={saveMergedFile} canSave={canSave} saving={saving} /> : <div className="empty-state">选择文件后打开三方合并编辑器</div>}</CardContent>
        </Card>
        <Card className="note-card" density="flush"><CardHeader className="note-heading"><div><CardTitle as="h3">审查备注</CardTitle><CardDescription>备注仅保存在本机</CardDescription></div><Badge tone="info">LOCAL</Badge></CardHeader><CardContent><TextArea aria-label="审查备注" value={note} onChange={updateNote} disabled={!selectedPath} placeholder="记录一个需要回看的问题……" rows={3} /></CardContent></Card>
      </section>
    </main>
    <footer className="statusbar"><span className="status-dot" />{status}<span className="status-spacer" />{repo?.path || '本地优先 · 无云端账号'}</footer>
  </div></Theme></LocaleProvider>;
}

function MergeViewer({ model, sections, resultLineStarts, onUpdateSection, onUpdateContextLine, onChooseAll, onChooseNonConflicting, onExpandGap, onNotice, notice, onSave, canSave, saving }) {
  const blockRefs = useRef([]);
  const paneRefs = useRef([]);
  const changeIndexes = useMemo(() => sections.map((section, index) => (section.type === 'change' || section.type === 'conflict' ? index : -1)).filter(index => index >= 0), [sections]);
  const sectionHeights = useMemo(() => sections.map(section => section.type === 'gap' ? 25 : Math.max(section.left?.length || 0, section.right?.length || 0, section.result?.length || 0, 1) * 23), [sections]);
  const totalHeight = sectionHeights.reduce((sum, height) => sum + height, 0) || 1;
  const [activeChange, setActiveChange] = useState(changeIndexes[0] ?? -1);
  const [detailsSide, setDetailsSide] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [highlightChanges, setHighlightChanges] = useState(true);
  const pendingConflicts = sections.filter(section => section.type === 'conflict' && !isConflictResolved(section)).length;
  useEffect(() => {
    if (!changeIndexes.includes(activeChange)) setActiveChange(changeIndexes[0] ?? -1);
  }, [activeChange, changeIndexes]);
  const moveChange = direction => {
    if (!changeIndexes.length) return;
    const currentPosition = Math.max(0, changeIndexes.indexOf(activeChange));
    const nextPosition = (currentPosition + direction + changeIndexes.length) % changeIndexes.length;
    const nextIndex = changeIndexes[nextPosition];
    setActiveChange(nextIndex);
    blockRefs.current[nextIndex]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  const syncScroll = sourceIndex => event => {
    const top = event.currentTarget.scrollTop;
    paneRefs.current.forEach((pane, index) => {
      if (pane && index !== sourceIndex && Math.abs(pane.scrollTop - top) > 1) pane.scrollTop = top;
    });
  };
  const renderPane = side => <div className="merge-pane-wrap">
    <div className={'merge-pane ' + side} ref={element => { paneRefs.current[{ left: 0, result: 1, right: 2 }[side]] = element; }} onScroll={syncScroll({ left: 0, result: 1, right: 2 }[side])}>
      <div className="merge-pane-content">
        {sections.map((section, index) => <PaneSection key={section.type + '-' + index} section={section} index={index} side={side} resultStart={resultLineStarts[index]} sectionHeight={sectionHeights[index]} active={activeChange === index} resolved={isConflictResolved(section)} onActivate={() => setActiveChange(index)} onUpdate={onUpdateSection} onUpdateContextLine={onUpdateContextLine} onExpandGap={onExpandGap} onNotice={onNotice} sectionRef={(side === 'result' && (section.type === 'change' || section.type === 'conflict')) ? element => { blockRefs.current[index] = element; } : undefined} />)}
      </div>
    </div>
    <div className="pane-overview" aria-label="变更总览">{sections.map((section, index) => (section.type === 'change' || section.type === 'conflict') ? <button key={index} type="button" className={section.type === 'conflict' ? 'overview-conflict' : 'overview-change'} aria-label={'跳转到第 ' + (resultLineStarts[index] || '') + ' 行变更'} onClick={() => { setActiveChange(index); blockRefs.current[index]?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }} style={{ top: (sectionHeights.slice(0, index).reduce((sum, height) => sum + height, 0) / totalHeight * 100) + '%', height: Math.max(2, sectionHeights[index] / totalHeight * 100) + '%' }} /> : null)}</div>
  </div>;
  function handleKeyDown(event) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (canSave && !saving) onSave(false);
    }
  }
  return <div className={'merge-viewer' + (showLineNumbers ? '' : ' hide-line-numbers') + (highlightChanges ? '' : ' hide-change-highlights')} tabIndex={-1} onKeyDown={handleKeyDown}>
    <div className="merge-titlebar"><strong>Merge Revisions for</strong><span>{model.path}</span></div>
    <div className="merge-toolbar">
      <div className="merge-toolbar-left"><button type="button" className="toolbar-icon" aria-label="Previous change" disabled={!changeIndexes.length} onClick={() => { moveChange(-1); onNotice('Moved to previous change'); }}>↑</button><button type="button" className="toolbar-icon" aria-label="Next change" disabled={!changeIndexes.length} onClick={() => { moveChange(1); onNotice('Moved to next change'); }}>↓</button><span className="toolbar-divider" /><span>Apply non-conflicting changes:</span><button type="button" onClick={() => { onChooseNonConflicting('left'); onNotice('Applied non-conflicting changes from Left'); }}>» Left</button><button type="button" onClick={() => { onChooseNonConflicting('both'); onNotice('Applied all non-conflicting changes'); }}>»« All</button><button type="button" onClick={() => { onChooseNonConflicting('right'); onNotice('Applied non-conflicting changes from Right'); }}>« Right</button><button type="button" className="toolbar-icon" aria-label="Settings" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(value => !value)}>⚙</button></div>
      <span className="merge-count">{model.stats.changes} changes, {pendingConflicts} {pendingConflicts === 1 ? 'conflict' : 'conflicts'}</span>
    </div>
    {settingsOpen ? <div className="merge-settings-popover"><label><input type="checkbox" checked={showLineNumbers} onChange={event => setShowLineNumbers(event.target.checked)} /> Show line numbers</label><label><input type="checkbox" checked={highlightChanges} onChange={event => setHighlightChanges(event.target.checked)} /> Highlight changes</label></div> : null}
    <div className="merge-head">
      <div><span className="lock-mark" aria-hidden="true" /><span>Changes from <strong>{model.leftLabel}</strong></span><button type="button" className="details-button" aria-expanded={detailsSide === 'left'} onClick={() => setDetailsSide(detailsSide === 'left' ? '' : 'left')}>Show Details</button></div>
      <div><strong>Result</strong><span className="result-path">{model.path}</span></div>
      <div><span className="lock-mark" aria-hidden="true" /><span>Changes from <strong>{model.rightLabel}</strong></span><button type="button" className="details-button" aria-expanded={detailsSide === 'right'} onClick={() => setDetailsSide(detailsSide === 'right' ? '' : 'right')}>Show Details</button></div>
    </div>
    {detailsSide ? <div className="merge-details-popover"><strong>{detailsSide === 'left' ? model.leftLabel : model.rightLabel}</strong><span>{detailsSide === 'left' ? 'Source revision' : 'Incoming revision'} · {(detailsSide === 'left' ? model.left : model.right).split('\n').length} lines</span><button type="button" onClick={() => setDetailsSide('')}>×</button></div> : null}
    <div className="merge-panes">
      {renderPane('left')}
      {renderPane('result')}
      {renderPane('right')}
    </div>
    <div className="merge-footer"><div className="merge-footer-left"><button type="button" className="footer-button" disabled={!canSave || saving} onClick={() => { onChooseAll('left'); onNotice('Accepted all Left changes'); }}>Accept Left</button><button type="button" className="footer-button" disabled={!canSave || saving} onClick={() => { onChooseAll('right'); onNotice('Accepted all Right changes'); }}>Accept Right</button><span className="merge-notice" aria-live="polite">{notice}</span></div><div className="merge-footer-right"><button type="button" className="footer-button" disabled={!canSave || saving} onClick={() => onSave(true)}>Save and Close</button><button type="button" className="footer-button primary" disabled={!canSave || saving} onClick={() => onSave(false)}>{saving ? 'Applying…' : 'Apply Changes'}</button></div></div>
  </div>;
}

function PaneSection({ section, index, side, resultStart, sectionHeight, active, resolved, onActivate, onUpdate, onUpdateContextLine, onExpandGap, onNotice, sectionRef }) {
  const style = { minHeight: sectionHeight + 'px', height: sectionHeight + 'px' };
  if (section.type === 'gap') return <button type="button" className="pane-gap" style={style} onClick={() => onExpandGap(index)} aria-label="展开未变更内容">{side === 'result' ? '… ' + section.count + ' 行未变更内容已折叠' : ''}</button>;
  const left = section.left || [];
  const right = section.right || [];
  const result = section.result || [];
  const rowCount = Math.max(left.length, right.length, result.length, 1);
  if (section.type === 'context') {
    return <div className="pane-context" style={style}>{Array.from({ length: rowCount }, (_, lineIndex) => {
      if (side === 'left') return <CodeLine key={lineIndex} line={left[lineIndex]} />;
      if (side === 'right') return <CodeLine key={lineIndex} line={right[lineIndex]} />;
      return <EditableResultLine key={lineIndex} line={result[lineIndex]} onChange={value => onUpdateContextLine(index, lineIndex, value)} />;
    })}</div>;
  }
  const isConflict = section.type === 'conflict';
  if (side === 'left') return <div onMouseEnter={onActivate} onFocus={onActivate} className={'pane-source-shell left-shell' + (active ? ' is-active' : '')} style={style}><div ref={sectionRef} className={'pane-change-source left-source' + (isConflict ? ' is-conflict' : '')}>{Array.from({ length: rowCount }, (_, lineIndex) => <CodeLine key={lineIndex} line={left[lineIndex]} tone="left" compareText={result[lineIndex]?.text} />)}</div><div className="merge-source-actions left-source-actions"><button type="button" title="忽略左侧变更" aria-label="忽略左侧变更" onClick={() => { onUpdate(index, right.map(line => line.text).join('\n')); onNotice('Ignored Left change'); }}>×</button><button type="button" title="使用左侧" aria-label="使用左侧" onClick={() => { onUpdate(index, left.map(line => line.text).join('\n')); onNotice('Applied Left change'); }}>»</button></div></div>;
  if (side === 'right') return <div onMouseEnter={onActivate} onFocus={onActivate} className={'pane-source-shell right-shell' + (active ? ' is-active' : '')} style={style}><div className={'pane-change-source right-source' + (isConflict ? ' is-conflict' : '')}>{Array.from({ length: rowCount }, (_, lineIndex) => <CodeLine key={lineIndex} line={right[lineIndex]} tone="right" compareText={result[lineIndex]?.text} />)}</div><div className="merge-source-actions right-source-actions"><button type="button" title="使用右侧" aria-label="使用右侧" onClick={() => { onUpdate(index, right.map(line => line.text).join('\n')); onNotice('Applied Right change'); }}>«</button><button type="button" title="忽略右侧变更" aria-label="忽略右侧变更" onClick={() => { onUpdate(index, left.map(line => line.text).join('\n')); onNotice('Ignored Right change'); }}>×</button></div></div>;
  const resultValue = result.map(line => line.text).join('\n');
  return <div ref={sectionRef} onMouseEnter={onActivate} onFocus={onActivate} className={'pane-change-result ' + (isConflict ? 'is-conflict' : '') + (resolved ? ' is-resolved' : '') + (active ? ' is-active' : '')} style={style}>
    <div className="merge-editor">
      <div className="merge-editor-gutter">{Array.from({ length: rowCount }, (_, lineIndex) => <span key={lineIndex}>{result[lineIndex]?.number || resultStart + lineIndex}</span>)}</div>
      <textarea aria-label={'编辑第 ' + resultStart + ' 行附近的合并结果'} rows={Math.max(result.length, 1)} value={resultValue} onChange={event => onUpdate(index, event.target.value)} spellCheck="false" />
    </div>
  </div>;
}

function inlineDiffParts(text, compareText) {
  if (!compareText || text === compareText) return [{ text, changed: false }];
  let prefix = 0;
  while (prefix < text.length && prefix < compareText.length && text[prefix] === compareText[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < text.length - prefix && suffix < compareText.length - prefix && text[text.length - 1 - suffix] === compareText[compareText.length - 1 - suffix]) suffix += 1;
  const changedEnd = text.length - suffix;
  return [
    { text: text.slice(0, prefix), changed: false },
    { text: text.slice(prefix, changedEnd), changed: true },
    { text: text.slice(changedEnd), changed: false },
  ].filter(part => part.text);
}

function CodeLine({ line, tone = '', center = false, compareText }) {
  const text = line?.text ?? '';
  return <div className={'merge-code-line ' + tone + (center ? ' center-line' : '')}><span className="merge-line-number">{line?.number ?? ''}</span><span className="merge-line-marker">{tone === 'left' && line ? '−' : tone === 'right' && line ? '+' : ''}</span><code>{inlineDiffParts(text, compareText).map((part, index) => part.changed ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</code></div>;
}

function EditableResultLine({ line, onChange }) {
  return <div className="merge-code-line center-line editable-result-line"><span className="merge-line-number">{line?.number ?? ''}</span><span className="merge-line-marker" /><textarea aria-label={'编辑第 ' + (line?.number || '') + ' 行'} rows={1} value={line?.text ?? ''} onChange={event => onChange(event.target.value)} spellCheck="false" /></div>;
}

function FileTree({ nodes, selectedPath, reviewed, onSelect }) { return <div className="file-tree">{nodes.map(node => <FileTreeNode key={node.type + '-' + node.path} node={node} level={0} selectedPath={selectedPath} reviewed={reviewed} onSelect={onSelect} />)}</div>; }
function FileTreeNode({ node, level, selectedPath, reviewed, onSelect }) {
  const [open, setOpen] = useState(true);
  if (node.type === 'folder') {
    return <div className="tree-folder-group"><button className="tree-folder" style={{ '--tree-level': level }} type="button" onClick={() => setOpen(value => !value)} aria-expanded={open}><span className="tree-caret">{open ? '▾' : '▸'}</span><span className="tree-folder-icon">📁</span><span>{node.name}</span></button>{open && node.children.map(child => <FileTreeNode key={child.type + '-' + child.path} node={child} level={level + 1} selectedPath={selectedPath} reviewed={reviewed} onSelect={onSelect} />)}</div>;
  }
  const change = node.change;
  return <button className={'file-row tree-file' + (change.path === selectedPath ? ' is-active' : '') + (reviewed.has(change.path) ? ' is-reviewed' : '')} style={{ '--tree-level': level }} onClick={() => onSelect(change.path)} type="button"><span className={'file-status status-' + statusClass(change.status)}>{statusLabel(change.status)}</span><span className="file-name">{node.name}</span><span className="file-stats">{change.added ? '+' + change.added : ''}{change.deleted ? ' −' + change.deleted : ''}</span></button>;
}
function ErrorBoundary({ children }) { return children; }
createRoot(document.getElementById('root')).render(<ErrorBoundary><App /></ErrorBoundary>);
