import { useEffect, useMemo, useState } from 'react';
import { Button } from 'wild-ui/components/button';
import { Empty } from 'wild-ui/components/feedback';
import { TextField } from 'wild-ui/components/fields';
import { Input } from 'wild-ui/components/input';
import { Checkbox, Segmented } from 'wild-ui/components/selection';
import { Badge, Card, CardContent, CardHeader, CardTitle } from 'wild-ui/components/surfaces';
import { Textarea } from 'wild-ui/components/textarea';
import { buildCommitGraph, GRAPH_LANE_COLORS } from '../lib/commit-graph.js';

const SIDEBAR_TAB_OPTIONS = [
  { value: 'changes', label: '变更' },
  { value: 'history', label: '历史' },
  { value: 'files', label: '文件' },
];

const HISTORY_SCOPE_OPTIONS = [
  { value: 'all', label: '全部分支' },
  { value: 'current', label: '当前分支' },
];

const REF_KIND_PRIORITY = {
  head: 0,
  local: 1,
  tag: 2,
  remote: 3,
};

function sortCommitRefs(refs) {
  if (!Array.isArray(refs) || refs.length === 0) return [];
  return [...refs].sort(
    (a, b) => (REF_KIND_PRIORITY[a?.kind] ?? 9) - (REF_KIND_PRIORITY[b?.kind] ?? 9)
  );
}

const GRAPH_LANE_STEP = 13;
const GRAPH_PAD_X = 9;
const GRAPH_MAX_DISPLAY_COLS = 6;
const GRAPH_VIEW_H = 48;

function laneCenterX(col, displayCols) {
  const clamped = Math.max(0, Math.min(col, displayCols - 1));
  return GRAPH_PAD_X + clamped * GRAPH_LANE_STEP;
}

function CommitGraphRail({ row, displayCols, railWidth }) {
  const cx = laneCenterX(row.col, displayCols);
  const nodeColor = GRAPH_LANE_COLORS[row.colorIndex % GRAPH_LANE_COLORS.length];

  return (
    <span
      className="history-graph-rail"
      style={{ width: `${railWidth}px`, flexBasis: `${railWidth}px` }}
      aria-hidden="true"
    >
      <svg
        className="history-graph-svg"
        width={railWidth}
        height="100%"
        viewBox={`0 0 ${railWidth} ${GRAPH_VIEW_H}`}
        preserveAspectRatio="none"
      >
        {row.passThrough.map(lane => {
          const x = laneCenterX(lane.col, displayCols);
          const color = GRAPH_LANE_COLORS[lane.colorIndex % GRAPH_LANE_COLORS.length];
          return (
            <line
              key={`pt-${lane.col}`}
              x1={x}
              y1={0}
              x2={x}
              y2={GRAPH_VIEW_H}
              stroke={color}
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}

        {row.hasIncomingTop ? (
          <line
            x1={cx}
            y1={0}
            x2={cx}
            y2={GRAPH_VIEW_H / 2}
            stroke={nodeColor}
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}

        {row.hasOutgoingBottom ? (
          <line
            x1={cx}
            y1={GRAPH_VIEW_H / 2}
            x2={cx}
            y2={GRAPH_VIEW_H}
            stroke={nodeColor}
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}

        {row.incomingMerges.map((edge, idx) => {
          const x1 = laneCenterX(edge.fromCol, displayCols);
          const color = GRAPH_LANE_COLORS[edge.colorIndex % GRAPH_LANE_COLORS.length];
          return (
            <path
              key={`in-${edge.fromCol}-${idx}`}
              d={`M ${x1} 0 C ${x1} 14, ${cx} 10, ${cx} ${GRAPH_VIEW_H / 2}`}
              fill="none"
              stroke={color}
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}

        {row.outgoingEdges.map((edge, idx) => {
          const x2 = laneCenterX(edge.toCol, displayCols);
          const color = GRAPH_LANE_COLORS[edge.colorIndex % GRAPH_LANE_COLORS.length];
          return (
            <path
              key={`out-${edge.toCol}-${idx}`}
              d={`M ${cx} ${GRAPH_VIEW_H / 2} C ${cx} 36, ${x2} 34, ${x2} ${GRAPH_VIEW_H}`}
              fill="none"
              stroke={color}
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
      </svg>

      <span
        className={
          'history-graph-dot' +
          (row.isMerge ? ' is-merge' : '') +
          (row.isHead ? ' is-head' : '')
        }
        style={{ left: `${cx}px`, '--lane-color': nodeColor }}
      />
    </span>
  );
}

const FILE_TYPE_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'media', label: '媒体' },
  { value: 'doc', label: '文档' },
  { value: 'code', label: '代码' },
];

const KIND_CHIP_LABELS = {
  video: 'VID',
  image: 'IMG',
  svg: 'SVG',
  audio: 'AUD',
  font: 'FNT',
  markdown: 'MD',
  mermaid: 'MMD',
  log: 'LOG',
  table: 'TBL',
  html: 'HTM',
  pdf: 'PDF',
  sqlite: 'DB',
  binary: 'BIN',
};

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function normalizeStatus(status, conflict = false) {
  if (conflict) return 'U';
  const raw = String(status || '').trim();
  if (!raw) return 'M';
  if (raw === '??' || raw === '?') return '?';
  const ch = raw.slice(-1).toUpperCase();
  if (ch === 'U') return 'U';
  if (ch === 'A' || ch === 'D' || ch === 'R' || ch === 'C' || ch === 'M') return ch;
  return 'M';
}

function statusClass(status, conflict = false) {
  const code = normalizeStatus(status, conflict);
  if (code === '?') return 'q';
  return code.toLowerCase();
}

function statusTitle(status, conflict = false) {
  const code = normalizeStatus(status, conflict);
  if (code === 'U') return '合并冲突 (Unmerged)';
  if (code === 'A') return '新增 (Added)';
  if (code === '?') return '未跟踪 (Untracked)';
  if (code === 'D') return '删除 (Deleted)';
  if (code === 'R') return '重命名 (Renamed)';
  if (code === 'C') return '复制 (Copied)';
  return '修改 (Modified)';
}

function splitFilePath(filePath) {
  const normalized = String(filePath || '').replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  if (idx < 0) return { dir: '', name: normalized };
  return { dir: normalized.slice(0, idx), name: normalized.slice(idx + 1) };
}

function formatRelativeDate(commit) {
  if (commit?.relativeDate) return commit.relativeDate;
  if (commit?.dateRelative) return commit.dateRelative;
  const raw = commit?.date || commit?.authorDate || '';
  if (!raw) return '';
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return String(raw).slice(0, 10);
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  return String(raw).slice(0, 10);
}

function buildGenericTree(items, itemKey) {
  const root = { type: 'folder', name: '', path: '', children: [] };
  for (const item of items) {
    const itemPath = String(item.path || '').replace(/\\/g, '/');
    const parts = itemPath.split('/').filter(Boolean);
    let parent = root;
    parts.forEach((part, index) => {
      const isFile = index === parts.length - 1;
      let child = parent.children.find(
        entry => entry.name === part && entry.type === (isFile ? 'file' : 'folder')
      );
      if (!child) {
        child = isFile
          ? { type: 'file', name: part, path: item.path, [itemKey]: item }
          : {
              type: 'folder',
              name: part,
              path: parent.path ? `${parent.path}/${part}` : part,
              children: [],
            };
        parent.children.push(child);
      }
      parent = child;
    });
  }

  const sortTree = node => {
    if (node.type !== 'folder') return;
    node.children.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
    });
    node.children.forEach(sortTree);
  };
  sortTree(root);

  const compactTree = nodes =>
    nodes.map(node => {
      if (node.type !== 'folder') return node;
      let current = node;
      while (current.children.length === 1 && current.children[0].type === 'folder') {
        const only = current.children[0];
        current = {
          type: 'folder',
          name: `${current.name}/${only.name}`,
          path: only.path,
          children: only.children,
        };
      }
      return {
        ...current,
        children: compactTree(current.children),
      };
    });

  return compactTree(root.children);
}

function countFolderFiles(node) {
  if (node.type === 'file') return 1;
  return node.children.reduce((sum, child) => sum + countFolderFiles(child), 0);
}

function collectTreeFilePaths(node) {
  if (!node) return [];
  if (node.type === 'file') return [node.path];
  const paths = [];
  for (const child of node.children || []) {
    paths.push(...collectTreeFilePaths(child));
  }
  return paths;
}

function matchesFileTypeFilter(file, filter) {
  if (filter === 'all') return true;
  const kind = file.kind || 'text';
  if (filter === 'media') {
    return kind === 'video' || kind === 'image' || kind === 'svg' || kind === 'audio' || kind === 'font';
  }
  if (filter === 'doc') {
    return kind === 'markdown' || kind === 'pdf' || kind === 'table' || kind === 'text' || kind === 'log' || kind === 'sqlite';
  }
  if (filter === 'code') {
    return kind === 'code' || kind === 'html' || kind === 'mermaid';
  }
  return true;
}

function WorkingFileRow({
  change,
  level = 0,
  showDir = true,
  selected,
  isReviewed,
  hasNote,
  annotationCount = 0,
  busy,
  onSelect,
  onStage,
  onUnstage,
  onDiscard,
}) {
  const isConflict = Boolean(change.conflict);
  const code = normalizeStatus(change.status, isConflict);
  const { dir, name } = splitFilePath(change.path);
  return (
    <div
      className={
        'file-row-wrap' +
        (selected ? ' is-active' : '') +
        (isReviewed ? ' is-reviewed' : '') +
        (isConflict ? ' is-conflict' : '')
      }
      style={{ '--tree-level': level }}
    >
      <button
        type="button"
        className="file-row file-row-main"
        onClick={onSelect}
        title={
          (isConflict ? '[冲突] ' : '') +
          (change.oldPath ? `${change.oldPath} → ${change.path}` : change.path)
        }
        aria-current={selected ? 'true' : undefined}
      >
        <span
          className={'file-status status-' + statusClass(change.status, isConflict)}
          title={statusTitle(change.status, isConflict)}
        >
          {code}
        </span>
        <span className="file-name-wrap">
          <span className="file-name">{name}</span>
          {showDir && dir ? <span className="file-dir">{dir}</span> : null}
        </span>
        <span className="file-meta">
          {isConflict ? (
            <Badge tone="danger" className="file-conflict-badge">冲突</Badge>
          ) : null}
          {annotationCount > 0 ? (
            <span className="tree-triage-badge" title={`${annotationCount} 条待处理标注`}>
              🏷 {annotationCount}
            </span>
          ) : null}
          {hasNote ? <span className="file-note-dot" title="有备注" aria-label="有备注" /> : null}
          {!isConflict && !change.binary ? (
            <span className="file-stats">
              {change.added > 0 ? <span className="stat-add">+{change.added}</span> : null}
              {change.deleted > 0 ? <span className="stat-del">-{change.deleted}</span> : null}
            </span>
          ) : null}
          {isReviewed ? (
            <span className="file-reviewed-mark is-done" aria-hidden="true" title="已审查">
              ✓
            </span>
          ) : null}
        </span>
      </button>
      <div className="file-row-actions">
        {onUnstage ? (
          <button
            type="button"
            className="file-action-btn is-unstage"
            onClick={event => {
              event.stopPropagation();
              onUnstage(change.path);
            }}
            disabled={busy}
            title={`取消暂存 ${change.path}`}
            aria-label={`取消暂存 ${change.path}`}
          >
            −
          </button>
        ) : null}
        {onStage ? (
          <button
            type="button"
            className="file-action-btn is-stage"
            onClick={event => {
              event.stopPropagation();
              onStage(change.path);
            }}
            disabled={busy}
            title={`暂存 ${change.path}`}
            aria-label={`暂存 ${change.path}`}
          >
            +
          </button>
        ) : null}
        {onDiscard ? (
          <button
            type="button"
            className="file-action-btn is-discard"
            onClick={event => {
              event.stopPropagation();
              onDiscard(change);
            }}
            disabled={busy}
            title={`丢弃改动 ${change.path}`}
            aria-label={`丢弃改动 ${change.path}`}
          >
            ↶
          </button>
        ) : null}
      </div>
    </div>
  );
}

function WorkingTreeNode({
  node,
  level,
  collapsedFolders,
  forceExpand,
  onToggleFolder,
  groupKind,
  selectedPath,
  selectedScopeMode,
  reviewed,
  notedPaths,
  annotationCounts,
  busy,
  onSelect,
  onStage,
  onStageMany,
  onUnstage,
  onUnstageMany,
  onDiscard,
}) {
  if (node.type === 'folder') {
    const isCollapsed = !forceExpand && collapsedFolders.has(node.path);
    const filePaths = collectTreeFilePaths(node);
    const fileCount = filePaths.length;
    return (
      <div className="tree-folder-group">
        <div className="tree-folder-wrap" style={{ '--tree-level': level }}>
          <button
            type="button"
            className={'tree-folder tree-folder-main' + (isCollapsed ? ' is-collapsed' : ' is-expanded')}
            onClick={() => onToggleFolder(node.path)}
            aria-expanded={!isCollapsed}
            title={node.path}
          >
            <span className="tree-caret" aria-hidden="true">
              {isCollapsed ? '▸' : '▾'}
            </span>
            <span className="tree-folder-name">{node.name}</span>
            <span className="tree-folder-count">{fileCount}</span>
          </button>
          <div className="file-row-actions">
            {groupKind === 'staged' && onUnstageMany ? (
              <button
                type="button"
                className="file-action-btn is-unstage"
                onClick={event => {
                  event.stopPropagation();
                  onUnstageMany(filePaths);
                }}
                disabled={busy}
                title={`取消暂存目录 ${node.path} (${fileCount})`}
                aria-label={`取消暂存目录 ${node.path}`}
              >
                −
              </button>
            ) : null}
            {groupKind === 'unstaged' && onStageMany ? (
              <button
                type="button"
                className="file-action-btn is-stage"
                onClick={event => {
                  event.stopPropagation();
                  onStageMany(filePaths);
                }}
                disabled={busy}
                title={`暂存目录 ${node.path} (${fileCount})`}
                aria-label={`暂存目录 ${node.path}`}
              >
                +
              </button>
            ) : null}
          </div>
        </div>
        {!isCollapsed
          ? node.children.map(child => (
              <WorkingTreeNode
                key={child.type + '-' + child.path}
                node={child}
                level={level + 1}
                collapsedFolders={collapsedFolders}
                forceExpand={forceExpand}
                onToggleFolder={onToggleFolder}
                groupKind={groupKind}
                selectedPath={selectedPath}
                selectedScopeMode={selectedScopeMode}
                reviewed={reviewed}
                notedPaths={notedPaths}
                annotationCounts={annotationCounts}
                busy={busy}
                onSelect={onSelect}
                onStage={onStage}
                onStageMany={onStageMany}
                onUnstage={onUnstage}
                onUnstageMany={onUnstageMany}
                onDiscard={onDiscard}
              />
            ))
          : null}
      </div>
    );
  }

  const item = node.change;
  const isStaged = groupKind === 'staged';
  const targetMode = isStaged
    ? 'staged'
    : item.untracked || item.conflict
      ? 'working'
      : 'unstaged';
  const selected = isStaged
    ? selectedPath === item.path && selectedScopeMode === 'staged'
    : selectedPath === item.path &&
      (selectedScopeMode === 'unstaged' || selectedScopeMode === 'working');

  return (
    <WorkingFileRow
      change={item}
      level={level}
      showDir={false}
      selected={selected}
      isReviewed={reviewed.has(item.path)}
      hasNote={notedPaths?.has(item.path)}
      annotationCount={annotationCounts?.get(item.path) || 0}
      busy={busy}
      onSelect={() => onSelect(item.path, { mode: targetMode })}
      onStage={isStaged ? undefined : onStage}
      onUnstage={isStaged ? onUnstage : undefined}
      onDiscard={isStaged ? undefined : onDiscard}
    />
  );
}

function CommitFileRow({ change, level = 0, showDir = true, selected, annotationCount = 0, onSelect }) {
  const code = normalizeStatus(change.status, Boolean(change.conflict));
  const { dir, name } = splitFilePath(change.path);
  return (
    <button
      type="button"
      className={'file-row history-file-row' + (selected ? ' is-active' : '')}
      style={{ '--tree-level': level }}
      onClick={onSelect}
      title={change.oldPath ? `${change.oldPath} → ${change.path}` : change.path}
      aria-current={selected ? 'true' : undefined}
    >
      <span
        className={'file-status status-' + statusClass(change.status, Boolean(change.conflict))}
        title={statusTitle(change.status, Boolean(change.conflict))}
      >
        {code}
      </span>
      <span className="file-name-wrap">
        <span className="file-name">{name}</span>
        {showDir && dir ? <span className="file-dir">{dir}</span> : null}
      </span>
      <span className="file-meta">
        {annotationCount > 0 ? (
          <span className="tree-triage-badge" title={`${annotationCount} 条待处理标注`}>
            🏷 {annotationCount}
          </span>
        ) : null}
        {change.binary ? (
          <span className="file-stat-bin">BIN</span>
        ) : (
          <span className="file-stats">
            {change.added > 0 ? <span className="stat-add">+{change.added}</span> : null}
            {change.deleted > 0 ? <span className="stat-del">-{change.deleted}</span> : null}
          </span>
        )}
      </span>
    </button>
  );
}

function CommitTreeNode({
  node,
  level,
  collapsedFolders,
  onToggleFolder,
  commitHash,
  selectedPath,
  selectedScopeMode,
  annotationCounts,
  onSelect,
}) {
  if (node.type === 'folder') {
    const isCollapsed = collapsedFolders.has(node.path);
    const fileCount = countFolderFiles(node);
    return (
      <div className="tree-folder-group">
        <button
          type="button"
          className={'tree-folder' + (isCollapsed ? ' is-collapsed' : ' is-expanded')}
          style={{ '--tree-level': level }}
          onClick={() => onToggleFolder(node.path)}
          aria-expanded={!isCollapsed}
          title={node.path}
        >
          <span className="tree-caret" aria-hidden="true">
            {isCollapsed ? '▸' : '▾'}
          </span>
          <span className="tree-folder-name">{node.name}</span>
          <span className="tree-folder-count">{fileCount}</span>
        </button>
        {!isCollapsed
          ? node.children.map(child => (
              <CommitTreeNode
                key={child.type + '-' + child.path}
                node={child}
                level={level + 1}
                collapsedFolders={collapsedFolders}
                onToggleFolder={onToggleFolder}
                commitHash={commitHash}
                selectedPath={selectedPath}
                selectedScopeMode={selectedScopeMode}
                annotationCounts={annotationCounts}
                onSelect={onSelect}
              />
            ))
          : null}
      </div>
    );
  }

  const fileChange = node.change;
  return (
    <CommitFileRow
      change={fileChange}
      level={level}
      showDir={false}
      selected={selectedScopeMode === 'commit' && selectedPath === fileChange.path}
      annotationCount={annotationCounts?.get(fileChange.path) || 0}
      onSelect={() =>
        onSelect(fileChange.path, {
          mode: 'commit',
          commit: commitHash,
        })
      }
    />
  );
}

function RepoFileRow({
  file,
  label,
  level = 0,
  selected,
  change,
  hasNote,
  annotationCount = 0,
  isReviewed,
  onSelect,
}) {
  const kind = file.kind || 'text';
  const chipLabel = KIND_CHIP_LABELS[kind];
  const isConflict = Boolean(change?.conflict);
  const statusCode = change ? normalizeStatus(change.status, isConflict) : '';
  const statusCls = change ? statusClass(change.status, isConflict) : '';
  const sizeText = formatBytes(file.size);

  return (
    <button
      type="button"
      className={
        'file-row repo-file-row' +
        (selected ? ' is-active' : '') +
        (isReviewed ? ' is-reviewed' : '') +
        (isConflict ? ' is-conflict' : '')
      }
      style={{ '--tree-level': level }}
      onClick={() => onSelect(file.path, { mode: 'file' })}
      title={`${file.path} · ${sizeText}${change ? ` · ${statusTitle(change.status, isConflict)}` : ''}`}
      aria-current={selected ? 'true' : undefined}
    >
      {chipLabel ? (
        <span className={'file-kind-chip kind-' + kind}>{chipLabel}</span>
      ) : (
        <span className={'file-kind-dot kind-' + kind} aria-hidden="true" />
      )}
      <span className="file-name-wrap">
        <span className="file-name">{label}</span>
      </span>
      <span className="file-meta">
        {annotationCount > 0 ? (
          <span className="tree-triage-badge" title={`${annotationCount} 条待处理标注`}>
            🏷 {annotationCount}
          </span>
        ) : null}
        {hasNote ? <span className="file-note-dot" title="有备注" aria-label="有备注" /> : null}
        {change ? (
          <span
            className={'repo-git-status status-' + statusCls}
            title={statusTitle(change.status, isConflict)}
          >
            {statusCode}
          </span>
        ) : null}
        <span className="file-size">{sizeText}</span>
      </span>
    </button>
  );
}

function RepoTreeNode({
  node,
  level,
  collapsedFolders,
  forceExpand,
  onToggleFolder,
  selectedPath,
  changesByPath,
  reviewed,
  notedPaths,
  annotationCounts,
  onSelect,
}) {
  if (node.type === 'folder') {
    const isCollapsed = !forceExpand && collapsedFolders.has(node.path);
    const fileCount = countFolderFiles(node);
    return (
      <div className="tree-folder-group">
        <button
          type="button"
          className={'tree-folder' + (isCollapsed ? ' is-collapsed' : ' is-expanded')}
          style={{ '--tree-level': level }}
          onClick={() => onToggleFolder(node.path)}
          aria-expanded={!isCollapsed}
        >
          <span className="tree-caret" aria-hidden="true">
            {isCollapsed ? '▸' : '▾'}
          </span>
          <span className="tree-folder-name">{node.name}</span>
          <span className="tree-folder-count">{fileCount}</span>
        </button>
        {!isCollapsed
          ? node.children.map(child => (
              <RepoTreeNode
                key={child.type + '-' + child.path}
                node={child}
                level={level + 1}
                collapsedFolders={collapsedFolders}
                forceExpand={forceExpand}
                onToggleFolder={onToggleFolder}
                selectedPath={selectedPath}
                changesByPath={changesByPath}
                reviewed={reviewed}
                notedPaths={notedPaths}
                annotationCounts={annotationCounts}
                onSelect={onSelect}
              />
            ))
          : null}
      </div>
    );
  }

  return (
    <RepoFileRow
      file={node.file}
      label={node.name}
      level={level}
      selected={node.file.path === selectedPath}
      change={changesByPath?.get(node.file.path) || null}
      hasNote={notedPaths?.has(node.file.path)}
      annotationCount={annotationCounts?.get(node.file.path) || 0}
      isReviewed={reviewed.has(node.file.path)}
      onSelect={onSelect}
    />
  );
}

export function FileTreePanel({
  sidebarTab: controlledTab,
  onSidebarTabChange,
  workingGroups = { staged: [], unstaged: [] },
  commits = [],
  historyAllBranches = true,
  onHistoryAllBranchesChange,
  selectedCommitHash = '',
  selectedCommitFiles = [],
  selectedCommitLoading = false,
  onSelectCommit,
  onRevertCommit,
  onCreateBranchFromCommit,
  onStageFile,
  onStageFiles,
  onStageAll,
  onUnstageFile,
  onUnstageFiles,
  onUnstageAll,
  onDiscardFile,
  onCommit,
  onUndoLastCommit,
  gitBusy = false,
  changes = [],
  repoFiles = [],
  changesByPath,
  selectedPath,
  selectedScopeMode = 'working',
  reviewed,
  notedPaths,
  annotationCounts,
  repo,
  onSelect,
  onCollapse,
}) {
  const [internalTab, setInternalTab] = useState('changes');
  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = tab => {
    if (onSidebarTabChange) onSidebarTabChange(tab);
    else setInternalTab(tab);
  };

  // Changes tab state
  const [query, setQuery] = useState('');
  const [changesViewMode, setChangesViewMode] = useState('tree');
  const [stagedExpanded, setStagedExpanded] = useState(true);
  const [unstagedExpanded, setUnstagedExpanded] = useState(true);
  const [collapsedStagedFolders, setCollapsedStagedFolders] = useState(() => new Set());
  const [collapsedUnstagedFolders, setCollapsedUnstagedFolders] = useState(() => new Set());
  const [collapsedHistoryFolders, setCollapsedHistoryFolders] = useState(() => new Set());

  // Reset history collapsed folders when selected commit changes
  useEffect(() => {
    setCollapsedHistoryFolders(new Set());
  }, [selectedCommitHash]);

  // Commit box state
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');
  const [amend, setAmend] = useState(false);

  // Files tab state
  const [fileQuery, setFileQuery] = useState('');
  const [fileTypeFilter, setFileTypeFilter] = useState('all');
  const [collapsedRepoFolders, setCollapsedRepoFolders] = useState(() => new Set());

  // Clear amend state when repository changes
  useEffect(() => {
    setAmend(false);
    setSummary('');
    setDescription('');
  }, [repo?.path]);

  const stagedList = useMemo(
    () => (Array.isArray(workingGroups?.staged) ? workingGroups.staged : []),
    [workingGroups?.staged]
  );
  const unstagedList = useMemo(
    () => (Array.isArray(workingGroups?.unstaged) ? workingGroups.unstaged : []),
    [workingGroups?.unstaged]
  );

  const filteredStaged = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return stagedList;
    return stagedList.filter(item =>
      `${item.path} ${item.oldPath || ''}`.toLowerCase().includes(q)
    );
  }, [query, stagedList]);

  const filteredUnstaged = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return unstagedList;
    return unstagedList.filter(item =>
      `${item.path} ${item.oldPath || ''}`.toLowerCase().includes(q)
    );
  }, [query, unstagedList]);

  const workingTotal = stagedList.length + unstagedList.length;
  const forceExpandChanges = Boolean(query.trim());

  const stagedTree = useMemo(
    () => buildGenericTree(filteredStaged, 'change'),
    [filteredStaged]
  );

  const unstagedTree = useMemo(
    () => buildGenericTree(filteredUnstaged, 'change'),
    [filteredUnstaged]
  );

  const commitFilesTree = useMemo(
    () => buildGenericTree(selectedCommitFiles, 'change'),
    [selectedCommitFiles]
  );

  const filteredRepoFiles = useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    return repoFiles.filter(file => {
      if (!matchesFileTypeFilter(file, fileTypeFilter)) return false;
      if (q) {
        const hay = String(file.path || '').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [fileQuery, fileTypeFilter, repoFiles]);

  const repoFileTree = useMemo(
    () => buildGenericTree(filteredRepoFiles, 'file'),
    [filteredRepoFiles]
  );

  const forceExpandRepo = Boolean(fileQuery.trim() || fileTypeFilter !== 'all');

  const effectiveChangesMap = useMemo(() => {
    if (changesByPath instanceof Map) return changesByPath;
    const map = new Map();
    for (const item of changes) map.set(item.path, item);
    return map;
  }, [changes, changesByPath]);

  function toggleStagedFolder(folderPath) {
    setCollapsedStagedFolders(prev => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  }

  function toggleUnstagedFolder(folderPath) {
    setCollapsedUnstagedFolders(prev => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  }

  function toggleHistoryFolder(folderPath) {
    setCollapsedHistoryFolders(prev => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  }

  function toggleRepoFolder(folderPath) {
    setCollapsedRepoFolders(prev => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  }

  function handleAmendToggle(event) {
    const checked = event.target.checked;
    setAmend(checked);
    if (checked && !summary.trim() && repo?.lastCommit?.subject) {
      setSummary(repo.lastCommit.subject);
    }
  }

  async function handleCommitSubmit(event) {
    event?.preventDefault?.();
    if (!onCommit || gitBusy) return;
    const trimmedSummary = summary.trim();
    if (!amend && !trimmedSummary) return;
    const stageAllIfEmpty = stagedList.length === 0 && unstagedList.length > 0;
    if (!amend && stagedList.length === 0 && unstagedList.length === 0) return;
    const ok = await onCommit({
      summary: trimmedSummary,
      description: description.trim(),
      amend,
      stageAllIfEmpty,
    });
    if (ok) {
      setSummary('');
      setDescription('');
      setAmend(false);
    }
  }

  const commitTargetCount = stagedList.length > 0 ? stagedList.length : unstagedList.length;
  const commitBtnLabel = amend
    ? commitTargetCount > 0
      ? `修订 (${commitTargetCount})`
      : '修订提交'
    : commitTargetCount > 0
      ? `提交 (${commitTargetCount})`
      : '提交';
  const commitDisabled =
    !repo ||
    gitBusy ||
    (!amend && !summary.trim()) ||
    (!amend && stagedList.length === 0 && unstagedList.length === 0);

  const isChangesTab = activeTab === 'changes';
  const isHistoryTab = activeTab === 'history';
  const isFilesTab = activeTab === 'files';

  const commitGraph = useMemo(() => buildCommitGraph(commits), [commits]);
  const graphDisplayCols = Math.min(Math.max(commitGraph.maxCols, 1), GRAPH_MAX_DISPLAY_COLS);
  const graphRailWidth = GRAPH_PAD_X * 2 + (graphDisplayCols - 1) * GRAPH_LANE_STEP;

  const headerTitle = isHistoryTab ? '提交历史' : isFilesTab ? '仓库文件' : '变更工作区';
  const headerBadge = isHistoryTab ? commits.length : isFilesTab ? repoFiles.length : workingTotal;

  const lastCommitShort =
    repo?.lastCommit?.shortHash ||
    (repo?.commit ? String(repo.commit).slice(0, 7) : '');

  return (
    <aside
      className="sidebar-shell"
      aria-label={isHistoryTab ? '提交历史侧边栏' : isFilesTab ? '仓库文件侧边栏' : '变更文件侧边栏'}
    >
      <Card className="file-panel" density="flush">
        <CardHeader className="panel-heading">
          <div className="panel-heading-top">
            <div className="panel-title-group">
              <CardTitle as="h2">{headerTitle}</CardTitle>
              <Badge tone={isChangesTab ? (workingTotal > 0 ? 'warning' : 'neutral') : 'neutral'}>
                {headerBadge}
              </Badge>
            </div>
            <div className="panel-heading-actions">
              {onCollapse ? (
                <Button
                  size="xs"
                  variant="secondary"
                  className="panel-collapse-btn"
                  onClick={onCollapse}
                  title="收起侧边栏，全宽查看内容"
                  aria-label="收起侧边栏"
                >
                  «
                </Button>
              ) : null}
            </div>
          </div>

          <div className="sidebar-tabs">
            <Segmented
              label="侧边栏视图"
              options={SIDEBAR_TAB_OPTIONS}
              value={activeTab}
              onValueChange={setActiveTab}
              className="sidebar-tabs-segmented"
            />
          </div>

          {isChangesTab && workingTotal > 0 ? (
            <div className="panel-controls">
              <div className="changes-search-row">
                <div className="sidebar-search-field">
                  <TextField
                    label="搜索变更文件"
                    placeholder="筛选变更文件…"
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    type="search"
                  />
                </div>
                <Button
                  size="xs"
                  variant="secondary"
                  className="view-mode-btn"
                  onClick={() =>
                    setChangesViewMode(mode => (mode === 'tree' ? 'flat' : 'tree'))
                  }
                  aria-pressed={changesViewMode === 'tree'}
                  title={changesViewMode === 'tree' ? '切换为平铺列表' : '切换为目录树'}
                  aria-label={changesViewMode === 'tree' ? '切换为平铺列表' : '切换为目录树'}
                >
                  {changesViewMode === 'tree' ? '树' : '列'}
                </Button>
              </div>
            </div>
          ) : null}

          {isHistoryTab ? (
            <div className="panel-controls history-scope-bar">
              <Segmented
                label="历史分支范围"
                options={HISTORY_SCOPE_OPTIONS}
                value={historyAllBranches ? 'all' : 'current'}
                onValueChange={val => onHistoryAllBranchesChange?.(val === 'all')}
                className="history-scope-segmented"
              />
              <span className="history-scope-meta">
                {commits.length} 条 · {commitGraph.maxCols} 轨
              </span>
            </div>
          ) : null}

          {isFilesTab ? (
            <div className="panel-controls">
              <div className="sidebar-search-field">
                <TextField
                  label="搜索仓库文件"
                  placeholder="搜索仓库文件…"
                  value={fileQuery}
                  onChange={event => setFileQuery(event.target.value)}
                  type="search"
                />
              </div>

              <div className="panel-filter-row">
                <Segmented
                  label="按文件类型筛选"
                  options={FILE_TYPE_OPTIONS}
                  value={fileTypeFilter}
                  onValueChange={setFileTypeFilter}
                  className="sidebar-filter-segmented sidebar-type-segmented"
                />
              </div>
            </div>
          ) : null}
        </CardHeader>

        <CardContent className="file-list">
          {!repo ? (
            <Empty
              variant="empty"
              title="尚未打开仓库"
              description="选择本地 Git 仓库以浏览文件与管理变更。"
              className="panel-empty"
            />
          ) : isChangesTab ? (
            workingTotal === 0 ? (
              <Empty
                variant="empty"
                title="工作区干净"
                description="没有待提交的本地变更，可切换到「历史」或「文件」查看。"
                className="panel-empty"
              />
            ) : (
              <div className="change-groups">
                {/* 已暂存 (Staged) */}
                <section className="change-group" aria-label={`已暂存 ${stagedList.length} 个文件`}>
                  <div className="change-group-header">
                    <button
                      type="button"
                      className="change-group-toggle"
                      onClick={() => setStagedExpanded(v => !v)}
                      aria-expanded={stagedExpanded}
                    >
                      <span className="tree-caret" aria-hidden="true">
                        {stagedExpanded ? '▾' : '▸'}
                      </span>
                      <span className="change-group-title">已暂存 ({stagedList.length})</span>
                    </button>
                    {stagedList.length > 0 && onUnstageAll ? (
                      <button
                        type="button"
                        className="change-group-action"
                        onClick={onUnstageAll}
                        disabled={gitBusy}
                        title="全部取消暂存"
                      >
                        全部取消暂存
                      </button>
                    ) : null}
                  </div>
                  {stagedExpanded ? (
                    filteredStaged.length === 0 ? (
                      <div className="change-group-empty">
                        {stagedList.length === 0 ? '暂无已暂存改动' : '无匹配文件'}
                      </div>
                    ) : changesViewMode === 'tree' ? (
                      <div className="file-tree change-group-list" role="tree" aria-label="已暂存文件树">
                        {stagedTree.map(node => (
                          <WorkingTreeNode
                            key={`staged-node-${node.type}-${node.path}`}
                            node={node}
                            level={0}
                            collapsedFolders={collapsedStagedFolders}
                            forceExpand={forceExpandChanges}
                            onToggleFolder={toggleStagedFolder}
                            groupKind="staged"
                            selectedPath={selectedPath}
                            selectedScopeMode={selectedScopeMode}
                            reviewed={reviewed}
                            notedPaths={notedPaths}
                            annotationCounts={annotationCounts}
                            busy={gitBusy}
                            onSelect={onSelect}
                            onUnstage={onUnstageFile}
                            onUnstageMany={onUnstageFiles}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="change-group-list" role="list">
                        {filteredStaged.map(item => (
                          <WorkingFileRow
                            key={`staged-${item.path}`}
                            change={item}
                            selected={selectedPath === item.path && selectedScopeMode === 'staged'}
                            isReviewed={reviewed.has(item.path)}
                            hasNote={notedPaths?.has(item.path)}
                            annotationCount={annotationCounts?.get(item.path) || 0}
                            busy={gitBusy}
                            onSelect={() => onSelect(item.path, { mode: 'staged' })}
                            onUnstage={onUnstageFile}
                          />
                        ))}
                      </div>
                    )
                  ) : null}
                </section>

                {/* 未暂存 (Unstaged) */}
                <section className="change-group" aria-label={`未暂存 ${unstagedList.length} 个文件`}>
                  <div className="change-group-header">
                    <button
                      type="button"
                      className="change-group-toggle"
                      onClick={() => setUnstagedExpanded(v => !v)}
                      aria-expanded={unstagedExpanded}
                    >
                      <span className="tree-caret" aria-hidden="true">
                        {unstagedExpanded ? '▾' : '▸'}
                      </span>
                      <span className="change-group-title">未暂存 ({unstagedList.length})</span>
                    </button>
                    {unstagedList.length > 0 && onStageAll ? (
                      <button
                        type="button"
                        className="change-group-action"
                        onClick={onStageAll}
                        disabled={gitBusy}
                        title="全部暂存"
                      >
                        全部暂存
                      </button>
                    ) : null}
                  </div>
                  {unstagedExpanded ? (
                    filteredUnstaged.length === 0 ? (
                      <div className="change-group-empty">
                        {unstagedList.length === 0 ? '暂无未暂存改动' : '无匹配文件'}
                      </div>
                    ) : changesViewMode === 'tree' ? (
                      <div className="file-tree change-group-list" role="tree" aria-label="未暂存文件树">
                        {unstagedTree.map(node => (
                          <WorkingTreeNode
                            key={`unstaged-node-${node.type}-${node.path}`}
                            node={node}
                            level={0}
                            collapsedFolders={collapsedUnstagedFolders}
                            forceExpand={forceExpandChanges}
                            onToggleFolder={toggleUnstagedFolder}
                            groupKind="unstaged"
                            selectedPath={selectedPath}
                            selectedScopeMode={selectedScopeMode}
                            reviewed={reviewed}
                            notedPaths={notedPaths}
                            annotationCounts={annotationCounts}
                            busy={gitBusy}
                            onSelect={onSelect}
                            onStage={onStageFile}
                            onStageMany={onStageFiles}
                            onDiscard={onDiscardFile}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="change-group-list" role="list">
                        {filteredUnstaged.map(item => {
                          const targetMode = item.untracked || item.conflict ? 'working' : 'unstaged';
                          return (
                            <WorkingFileRow
                              key={`unstaged-${item.path}`}
                              change={item}
                              selected={
                                selectedPath === item.path &&
                                (selectedScopeMode === 'unstaged' || selectedScopeMode === 'working')
                              }
                              isReviewed={reviewed.has(item.path)}
                              hasNote={notedPaths?.has(item.path)}
                              annotationCount={annotationCounts?.get(item.path) || 0}
                              busy={gitBusy}
                              onSelect={() => onSelect(item.path, { mode: targetMode })}
                              onStage={onStageFile}
                              onDiscard={onDiscardFile}
                            />
                          );
                        })}
                      </div>
                    )
                  ) : null}
                </section>
              </div>
            )
          ) : isHistoryTab ? (
            commits.length === 0 ? (
              <Empty
                variant="empty"
                title="暂无提交记录"
                description="当前分支还没有历史提交。"
                className="panel-empty"
              />
            ) : (
              <div className="history-list" role="list" aria-label="提交历史列表">
                {commits.map((commit, index) => {
                  const isSelected = selectedCommitHash === commit.hash;
                  const shortHash = commit.shortHash || String(commit.hash || '').slice(0, 7);
                  const author = commit.author || commit.authorName || '';
                  const relDate = formatRelativeDate(commit);
                  const graphRow = commitGraph.rows[index];
                  const sortedRefs = sortCommitRefs(commit.refs);
                  const visibleRefs = sortedRefs.slice(0, 2);
                  const hiddenRefCount = Math.max(0, sortedRefs.length - visibleRefs.length);
                  return (
                    <div
                      key={commit.hash}
                      className={'history-commit-item' + (isSelected ? ' is-active' : '')}
                    >
                      <button
                        type="button"
                        className="history-commit-btn history-commit-row"
                        onClick={() => onSelectCommit?.(commit)}
                        aria-current={isSelected ? 'true' : undefined}
                      >
                        {graphRow ? (
                          <CommitGraphRail
                            row={graphRow}
                            displayCols={graphDisplayCols}
                            railWidth={graphRailWidth}
                          />
                        ) : null}
                        <span className="history-commit-body">
                          {visibleRefs.length > 0 ? (
                            <span className="history-ref-row">
                              {visibleRefs.map(ref => (
                                <span
                                  key={`${ref.kind}-${ref.name}`}
                                  className={`history-ref-pill is-${ref.kind}`}
                                  title={ref.name}
                                >
                                  {ref.kind === 'head' ? `HEAD → ${ref.name}` : ref.name}
                                </span>
                              ))}
                              {hiddenRefCount > 0 ? (
                                <span
                                  className="history-ref-pill is-more"
                                  title={sortedRefs.slice(2).map(r => r.name).join(', ')}
                                >
                                  +{hiddenRefCount}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                          <span className="history-commit-subject">
                            {commit.subject || '(无提交说明)'}
                          </span>
                          <span className="history-commit-meta">
                            <span className="history-commit-hash">{shortHash}</span>
                            {author ? <span className="history-commit-author">{author}</span> : null}
                            {relDate ? <span className="history-commit-date">{relDate}</span> : null}
                          </span>
                        </span>
                      </button>

                      {isSelected ? (
                        <div className="history-commit-expanded">
                          <div className="history-actions">
                            <Button
                              size="xs"
                              variant="secondary"
                              onClick={() => onRevertCommit?.(commit)}
                              disabled={gitBusy}
                              title={`回滚提交 ${shortHash}`}
                            >
                              回滚
                            </Button>
                            <Button
                              size="xs"
                              variant="secondary"
                              onClick={() => onCreateBranchFromCommit?.(commit)}
                              disabled={gitBusy}
                              title={`基于 ${shortHash} 创建新分支`}
                            >
                              建分支
                            </Button>
                          </div>

                          <div className="history-commit-files" role="tree" aria-label="提交变更文件树">
                            {selectedCommitLoading ? (
                              <div className="history-files-state">正在加载变更文件…</div>
                            ) : selectedCommitFiles.length === 0 ? (
                              <div className="history-files-state">此提交无变更文件</div>
                            ) : (
                              commitFilesTree.map(node => (
                                <CommitTreeNode
                                  key={`${commit.hash}-${node.type}-${node.path}`}
                                  node={node}
                                  level={0}
                                  collapsedFolders={collapsedHistoryFolders}
                                  onToggleFolder={toggleHistoryFolder}
                                  commitHash={commit.hash}
                                  selectedPath={selectedPath}
                                  selectedScopeMode={selectedScopeMode}
                                  annotationCounts={annotationCounts}
                                  onSelect={onSelect}
                                />
                              ))
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )
          ) : repoFiles.length === 0 ? (
            <Empty
              variant="empty"
              title="暂无仓库文件"
              description="当前仓库未返回文件列表。"
              className="panel-empty"
            />
          ) : filteredRepoFiles.length === 0 ? (
            <Empty
              variant="no-match"
              title="无匹配文件"
              description="调整搜索关键词或类型筛选。"
              actions={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setFileQuery('');
                    setFileTypeFilter('all');
                  }}
                >
                  清除筛选
                </Button>
              }
              className="panel-empty"
            />
          ) : (
            <div className="file-tree repo-file-tree" role="tree" aria-label="仓库文件树">
              {repoFileTree.map(node => (
                <RepoTreeNode
                  key={node.type + '-' + node.path}
                  node={node}
                  level={0}
                  collapsedFolders={collapsedRepoFolders}
                  forceExpand={forceExpandRepo}
                  onToggleFolder={toggleRepoFolder}
                  selectedPath={selectedPath}
                  changesByPath={effectiveChangesMap}
                  reviewed={reviewed}
                  notedPaths={notedPaths}
                  annotationCounts={annotationCounts}
                  onSelect={onSelect}
                />
              ))}
            </div>
          )}
        </CardContent>

        {isChangesTab && repo ? (
          <form className="commit-box" onSubmit={handleCommitSubmit}>
            <Input
              className="commit-summary-input"
              placeholder="提交说明（必填）"
              aria-label="提交说明"
              value={summary}
              onChange={event => setSummary(event.target.value)}
              disabled={gitBusy}
            />
            <Textarea
              className="commit-desc-input"
              rows={2}
              resize="none"
              placeholder="详细描述（可选）"
              aria-label="提交详细描述"
              value={description}
              onChange={event => setDescription(event.target.value)}
              disabled={gitBusy}
            />
            <div className="commit-box-options">
              <Checkbox
                label="Amend 修订"
                checked={amend}
                onChange={handleAmendToggle}
                disabled={gitBusy || !repo?.lastCommit}
              />
              {stagedList.length === 0 && unstagedList.length > 0 && !amend ? (
                <span className="commit-autostage-hint" title="未暂存时提交会自动暂存全部改动">
                  自动暂存
                </span>
              ) : null}
            </div>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              className="commit-submit-btn"
              disabled={commitDisabled}
            >
              {commitBtnLabel}
            </Button>

            {repo?.canUndoCommit ? (
              <div className="undo-commit-strip">
                <span className="undo-commit-meta" title={repo?.lastCommit?.subject || ''}>
                  HEAD · {lastCommitShort}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  className="undo-commit-btn"
                  onClick={onUndoLastCommit}
                  disabled={gitBusy}
                  title="软重置到上次提交（保留改动到暂存区）"
                >
                  撤销
                </Button>
              </div>
            ) : null}
          </form>
        ) : null}
      </Card>
    </aside>
  );
}

export default FileTreePanel;
