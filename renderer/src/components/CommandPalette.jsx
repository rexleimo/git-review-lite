import { useEffect, useMemo, useRef, useState } from 'react';
import { Input } from 'wild-ui/components/input';
import { Badge } from 'wild-ui/components/surfaces';

const SHORTCUT_ITEMS = [
  { key: 'Ctrl/Cmd + K', desc: '打开全局命令面板' },
  { key: 'Ctrl/Cmd + F', desc: '在当前 Diff 内查找' },
  { key: 'F7 / Alt + ↓', desc: '跳转到下一处变更' },
  { key: 'Shift+F7 / Alt + ↑', desc: '跳转到上一处变更' },
  { key: 'Alt + ← / →', desc: '切换上/下一个文件' },
  { key: 'R', desc: '标记当前文件为已审/未审' },
  { key: 'Ctrl/Cmd + Shift + A', desc: '打开 Codex Review Triage 队列' },
  { key: 'C', desc: '在 Diff 中快速标注当前变更块' },
  { key: 'Ctrl/Cmd + Z', desc: '撤销上一次三栏选块操作' },
];

export function CommandPalette({
  open = false,
  onClose,
  repoFiles = [],
  changes = [],
  branches = [],
  worktrees = [],
  recentRepos = [],
  theme = 'light',
  onSelectFile,
  onCheckoutBranch,
  onSwitchRepo,
  onToggleTheme,
  onSwitchTab,
  onRefresh,
  onStageAll,
  onToggleSidebar,
  onOpenTriage,
  onRefreshCodex,
  onAnnotateCurrentFile,
  onOpenOnboarding,
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    setShowShortcuts(false);
    const id = requestAnimationFrame(() => {
      if (inputRef.current) inputRef.current.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [open]);

  const items = useMemo(() => {
    const out = [];
    const seenFiles = new Set();

    // Actions first so users find commands quickly
    out.push({
      id: 'act-tab-changes',
      group: '快捷动作',
      title: '切换到「变更」工作区',
      hint: 'Staged / Unstaged',
      run: () => onSwitchTab?.('changes'),
    });
    out.push({
      id: 'act-tab-history',
      group: '快捷动作',
      title: '切换到「历史」提交记录',
      hint: 'History / Revert',
      run: () => onSwitchTab?.('history'),
    });
    out.push({
      id: 'act-tab-files',
      group: '快捷动作',
      title: '切换到「文件」全仓库浏览器',
      hint: 'Media / SQLite / Docs',
      run: () => onSwitchTab?.('files'),
    });
    out.push({
      id: 'act-theme',
      group: '快捷动作',
      title: theme === 'dark' ? '切换为亮色主题' : '切换为深色主题',
      hint: 'Theme',
      run: () => onToggleTheme?.(),
    });
    out.push({
      id: 'act-sidebar',
      group: '快捷动作',
      title: '展开 / 收起左侧边栏',
      hint: 'Layout',
      run: () => onToggleSidebar?.(),
    });
    out.push({
      id: 'act-refresh',
      group: '快捷动作',
      title: '刷新仓库与远端状态',
      hint: 'Fetch / Refresh',
      run: () => onRefresh?.(),
    });
    if (onOpenTriage) {
      out.push({
        id: 'act-open-triage',
        group: '快捷动作',
        title: '打开 Codex Review Triage 队列 (Ctrl+Shift+A)',
        hint: 'Codex Triage',
        search: 'codex triage review queue 标注 队列',
        run: () => onOpenTriage(),
      });
    }
    if (onRefreshCodex) {
      out.push({
        id: 'act-refresh-codex',
        group: '快捷动作',
        title: '刷新 Codex 状态',
        hint: 'Codex CLI',
        search: 'codex status refresh 刷新 状态',
        run: () => onRefreshCodex(),
      });
    }
    if (onAnnotateCurrentFile) {
      out.push({
        id: 'act-annotate-file',
        group: '快捷动作',
        title: '标注当前文件',
        hint: 'Add Triage',
        search: 'annotate triage 标注 标签 当前文件',
        run: () => onAnnotateCurrentFile(),
      });
    }
    if (changes.length > 0 && onStageAll) {
      out.push({
        id: 'act-stage-all',
        group: '快捷动作',
        title: '暂存全部本地改动',
        hint: 'Stage All',
        run: () => onStageAll(),
      });
    }
    if (onOpenOnboarding) {
      out.push({
        id: 'act-onboarding',
        group: '快捷动作',
        title: '重新查看新手引导',
        hint: 'Onboarding / Guide',
        search: 'onboarding guide tour help 新手 引导 教程 帮助',
        run: () => onOpenOnboarding(),
      });
    }
    out.push({
      id: 'act-shortcuts',
      group: '快捷动作',
      title: '查看键盘快捷键速查',
      hint: 'Shortcuts',
      keepOpen: true,
      run: () => setShowShortcuts((v) => !v),
    });

    // Worktrees & Recent Repos
    for (const wt of worktrees) {
      if (wt.isCurrent) continue;
      out.push({
        id: `wt-${wt.path}`,
        group: 'Worktree 与仓库',
        title: `切换 Worktree: ${wt.branch}`,
        hint: wt.name,
        search: `${wt.branch} ${wt.path} ${wt.name} worktree`,
        run: () => onSwitchRepo?.(wt.path),
      });
    }
    for (const r of recentRepos) {
      if (r.isCurrent) continue;
      if (worktrees.some((wt) => wt.path.toLowerCase() === r.path.toLowerCase())) continue;
      out.push({
        id: `repo-${r.path}`,
        group: 'Worktree 与仓库',
        title: `打开最近仓库: ${r.name}`,
        hint: r.path,
        search: `${r.name} ${r.path} repo`,
        run: () => onSwitchRepo?.(r.path),
      });
    }

    // Branches
    for (const b of branches) {
      out.push({
        id: `branch-${b.name}`,
        group: '分支',
        title: b.current ? `当前分支: ${b.name}` : `切换分支: ${b.name}`,
        hint: b.current ? '当前' : 'Checkout',
        search: `${b.name} branch`,
        run: () => {
          if (!b.current) onCheckoutBranch?.(b.name);
        },
      });
    }

    // Changed files first
    for (const c of changes) {
      if (!c?.path || seenFiles.has(c.path)) continue;
      seenFiles.add(c.path);
      out.push({
        id: `chg-${c.path}`,
        group: '变更文件',
        title: c.path,
        hint: c.status || 'M',
        search: c.path,
        run: () => onSelectFile?.(c.path, { mode: c.untracked || c.conflict ? 'working' : 'unstaged' }),
      });
    }

    // All repo files (capped to keep palette ultra snappy)
    for (const f of repoFiles.slice(0, 400)) {
      if (!f?.path || seenFiles.has(f.path)) continue;
      seenFiles.add(f.path);
      out.push({
        id: `file-${f.path}`,
        group: '仓库文件',
        title: f.path,
        hint: f.kind === 'sqlite' ? 'DB' : String(f.kind || 'file').toUpperCase(),
        search: `${f.path} ${f.kind || ''}`,
        run: () => onSelectFile?.(f.path, { mode: 'file' }),
      });
    }

    return out;
  }, [
    branches,
    changes,
    onAnnotateCurrentFile,
    onCheckoutBranch,
    onOpenOnboarding,
    onOpenTriage,
    onRefresh,
    onRefreshCodex,
    onSelectFile,
    onStageAll,
    onSwitchRepo,
    onSwitchTab,
    onToggleSidebar,
    onToggleTheme,
    recentRepos,
    repoFiles,
    theme,
    worktrees,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 40);
    return items
      .filter((item) => {
        const hay = `${item.group} ${item.title} ${item.hint || ''} ${item.search || ''}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 40);
  }, [items, query]);

  useEffect(() => {
    if (activeIndex >= filtered.length) setActiveIndex(0);
  }, [activeIndex, filtered.length]);

  useEffect(() => {
    if (!listRef.current) return;
    const activeEl = listRef.current.querySelector(`[data-palette-idx="${activeIndex}"]`);
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex]);

  if (!open) return null;

  function executeItem(item) {
    if (!item) return;
    item.run?.();
    if (!item.keepOpen) onClose?.();
  }

  function handleKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (showShortcuts) setShowShortcuts(false);
      else onClose?.();
      return;
    }
    if (showShortcuts) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((i) => (filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      executeItem(filtered[activeIndex]);
    }
  }

  return (
    <div
      className="palette-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
        onKeyDown={handleKeyDown}
      >
        <div className="palette-input-row">
          <Input
            ref={inputRef}
            className="palette-input"
            placeholder="搜索文件、分支、Worktree 或快捷命令…（↑/↓ 选择，Enter 执行，Esc 关闭）"
            aria-label="搜索命令"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setShowShortcuts(false);
              setActiveIndex(0);
            }}
          />
          <button
            type="button"
            className="palette-close-btn"
            onClick={() => onClose?.()}
            aria-label="关闭命令面板"
          >
            Esc
          </button>
        </div>

        {showShortcuts ? (
          <div className="palette-shortcuts">
            <div className="palette-shortcuts-head">
              <strong>键盘快捷键速查</strong>
              <button
                type="button"
                className="palette-back-btn"
                onClick={() => setShowShortcuts(false)}
              >
                返回列表
              </button>
            </div>
            <div className="palette-shortcut-list">
              {SHORTCUT_ITEMS.map((s) => (
                <div key={s.key} className="palette-shortcut-row">
                  <kbd className="palette-kbd">{s.key}</kbd>
                  <span>{s.desc}</span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div ref={listRef} className="palette-list" role="listbox" aria-label="命令结果">
            {filtered.length === 0 ? (
              <div className="palette-empty">无匹配的文件或命令</div>
            ) : (
              filtered.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={idx === activeIndex}
                  data-palette-idx={idx}
                  className={'palette-item' + (idx === activeIndex ? ' is-active' : '')}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeItem(item)}
                >
                  <Badge tone="neutral" className="palette-group-badge">
                    {item.group}
                  </Badge>
                  <span className="palette-item-title">{item.title}</span>
                  {item.hint ? <span className="palette-item-hint">{item.hint}</span> : null}
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default CommandPalette;
