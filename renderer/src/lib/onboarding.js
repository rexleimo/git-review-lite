export const ONBOARDING_STORAGE_KEY = 'git-review-lite:onboarding-v1';
export const ONBOARDING_VERSION = 1;

export const ONBOARDING_STEPS = [
  {
    id: 'welcome',
    targetSelector: null,
    placement: 'center',
    badge: '初次见面',
    title: '欢迎使用 GitReviewLite',
    description:
      '专为代码审查打造的轻量桌面工作台：保留 IDEA 三栏 Diff 的精准体验，内置全格式只读预览，并可把行内标注、文件备注与变更总览一键汇总发给 Codex / ChatGPT Agent。',
    highlights: ['三栏 Diff 审阅', '行内标注 + 文件备注', '一键汇总发给 Codex Agent'],
  },
  {
    id: 'sidebar',
    targetSelector: '.sidebar-shell',
    placement: 'right',
    badge: '步骤 1 / 4',
    title: '浏览变更、提交历史与仓库文件',
    description:
      '在左侧切换「变更 / 历史 / 文件」视图，支持按目录批量暂存、查看分支拓扑与单块暂存；带有黄色数字徽章的文件表示已有待处理的 Review 标注。',
  },
  {
    id: 'diff',
    targetSelector: '.diff-toolbar, .viewer-pane',
    placement: 'bottom',
    badge: '步骤 2 / 4',
    title: '三栏采纳 / 忽略（×）与行内标注（+）',
    description:
      '在变更块行号旁，点 « / » 采纳到最终版本，点红框 × 忽略该侧改动；激活或悬停变更块时点黄色 +，或点击工具栏「+ 标注 (C)」，即可记录带标签与严重度的问题。',
    keys: [
      { k: '« / »', label: '采纳' },
      { k: '×', label: '忽略' },
      { k: '+ / C', label: '标注' },
      { k: 'R', label: '标为已审' },
    ],
  },
  {
    id: 'codex-agent',
    targetSelector: '.topbar-triage-btn',
    placement: 'bottom-end',
    badge: '步骤 3 / 4',
    title: '一键汇总全部 Review 发给 Codex Agent',
    description:
      '点击右上角亮黄「⚡ Codex Agent」（或 Diff 底栏「⚡ 汇总发给 Codex」），会自动汇总勾选的行内标注、文件级备注、变更文件列表与已审进度，支持发送前预览汇总、实时流式输出与命令授权确认。',
  },
  {
    id: 'shortcuts',
    targetSelector: '.topbar-guide-btn, .top-actions',
    placement: 'bottom-end',
    badge: '步骤 4 / 4',
    title: '快捷命令与随时重看引导',
    description:
      '按 Ctrl/Cmd + K 可快速搜文件、切分支、切 Worktree 或刷新状态；之后任何时候都可以点击顶栏「? 引导」或在命令面板搜索“引导”重新打开本教程。',
    keys: [
      { k: 'Ctrl+K', label: '命令面板' },
      { k: 'Alt+←/→', label: '切文件' },
      { k: 'F7', label: '下处变更' },
      { k: 'Ctrl+Shift+A', label: 'Codex Agent' },
    ],
  },
];

function resolveStorage(explicitStorage) {
  if (explicitStorage) return explicitStorage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadOnboardingState(explicitStorage) {
  const storage = resolveStorage(explicitStorage);
  if (!storage) {
    return { completed: false, version: 0, dismissedAt: null };
  }
  try {
    const raw = storage.getItem(ONBOARDING_STORAGE_KEY);
    if (!raw) return { completed: false, version: 0, dismissedAt: null };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { completed: false, version: 0, dismissedAt: null };
    }
    return {
      completed: Boolean(parsed.completed),
      version: Number(parsed.version) || 0,
      dismissedAt: typeof parsed.dismissedAt === 'string' ? parsed.dismissedAt : null,
    };
  } catch {
    return { completed: false, version: 0, dismissedAt: null };
  }
}

export function shouldShowOnboarding(explicitStorage) {
  const state = loadOnboardingState(explicitStorage);
  return !state.completed || state.version < ONBOARDING_VERSION;
}

export function markOnboardingCompleted(explicitStorage) {
  const storage = resolveStorage(explicitStorage);
  const record = {
    completed: true,
    version: ONBOARDING_VERSION,
    dismissedAt: new Date().toISOString(),
  };
  if (!storage) return record;
  try {
    storage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Ignore storage quota or private-mode errors
  }
  return record;
}

export function resetOnboardingState(explicitStorage) {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return false;
  try {
    storage.removeItem(ONBOARDING_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function computeTourCardPosition({
  targetRect = null,
  viewportWidth = 1280,
  viewportHeight = 720,
  cardWidth = 376,
  cardHeight = 250,
  placement = 'bottom',
  margin = 16,
  gap = 14,
} = {}) {
  const safeW = Math.max(cardWidth, 0);
  const safeH = Math.max(cardHeight, 0);
  const maxLeft = Math.max(margin, viewportWidth - safeW - margin);
  const maxTop = Math.max(margin, viewportHeight - safeH - margin);

  if (
    !targetRect ||
    placement === 'center' ||
    !(Number(targetRect.width) > 0 && Number(targetRect.height) > 0)
  ) {
    return {
      top: clamp(Math.round((viewportHeight - safeH) / 2), margin, maxTop),
      left: clamp(Math.round((viewportWidth - safeW) / 2), margin, maxLeft),
      centered: true,
      placement: 'center',
    };
  }

  const tTop = Number(targetRect.top) || 0;
  const tLeft = Number(targetRect.left) || 0;
  const tWidth = Number(targetRect.width) || 0;
  const tHeight = Number(targetRect.height) || 0;
  const tBottom = tTop + tHeight;
  const tRight = tLeft + tWidth;

  let resolvedPlacement = placement;
  let top = margin;
  let left = margin;

  if (placement === 'right') {
    const spaceRight = viewportWidth - tRight - margin;
    const spaceLeft = tLeft - margin;
    if (spaceRight >= safeW + gap) {
      left = tRight + gap;
      top = tTop + 20;
      resolvedPlacement = 'right';
    } else if (spaceLeft >= safeW + gap) {
      left = tLeft - safeW - gap;
      top = tTop + 20;
      resolvedPlacement = 'left';
    } else {
      left = (viewportWidth - safeW) / 2;
      top = (viewportHeight - safeH) / 2;
      resolvedPlacement = 'center';
    }
  } else if (placement === 'left') {
    const spaceLeft = tLeft - margin;
    const spaceRight = viewportWidth - tRight - margin;
    if (spaceLeft >= safeW + gap) {
      left = tLeft - safeW - gap;
      top = tTop + 20;
      resolvedPlacement = 'left';
    } else if (spaceRight >= safeW + gap) {
      left = tRight + gap;
      top = tTop + 20;
      resolvedPlacement = 'right';
    } else {
      left = (viewportWidth - safeW) / 2;
      top = (viewportHeight - safeH) / 2;
      resolvedPlacement = 'center';
    }
  } else if (placement === 'top') {
    const spaceAbove = tTop - margin;
    const spaceBelow = viewportHeight - tBottom - margin;
    left = tLeft + tWidth / 2 - safeW / 2;
    if (spaceAbove >= safeH + gap || spaceAbove >= spaceBelow) {
      top = tTop - safeH - gap;
      resolvedPlacement = 'top';
    } else {
      top = tBottom + gap;
      resolvedPlacement = 'bottom';
    }
  } else {
    // 'bottom' or 'bottom-end'
    const spaceBelow = viewportHeight - tBottom - margin;
    const spaceAbove = tTop - margin;
    left =
      placement === 'bottom-end'
        ? tRight - safeW
        : tLeft + tWidth / 2 - safeW / 2;
    if (spaceBelow >= safeH + gap || spaceBelow >= spaceAbove) {
      top = tBottom + gap;
      resolvedPlacement = placement;
    } else {
      top = tTop - safeH - gap;
      resolvedPlacement = placement === 'bottom-end' ? 'top-end' : 'top';
    }
  }

  return {
    top: clamp(Math.round(top), margin, maxTop),
    left: clamp(Math.round(left), margin, maxLeft),
    centered: resolvedPlacement === 'center',
    placement: resolvedPlacement,
  };
}
