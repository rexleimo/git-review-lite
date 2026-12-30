const STORAGE_PREFIX = 'git-review-lite:triage-v1:';

export const TRIAGE_TAGS = [
  { id: 'bug', label: '缺陷', tone: 'danger', description: '逻辑错误、崩溃、边界条件或回归问题' },
  { id: 'fix', label: '待修复', tone: 'warning', description: '需要改动代码解决的明确问题' },
  { id: 'refactor', label: '重构', tone: 'info', description: '可维护性、命名、重复逻辑或结构优化' },
  { id: 'perf', label: '性能', tone: 'accent', description: '耗时操作、重复计算、内存或渲染开销' },
  { id: 'security', label: '安全', tone: 'danger', description: '注入、越权、路径穿越、敏感信息暴露' },
  { id: 'question', label: '待确认', tone: 'neutral', description: '需要确认意图、契约或设计取舍' },
];

export const TRIAGE_SEVERITIES = [
  { id: 'blocker', label: '阻塞', weight: 4, tone: 'danger' },
  { id: 'major', label: '重要', weight: 3, tone: 'warning' },
  { id: 'minor', label: '一般', weight: 2, tone: 'info' },
  { id: 'nit', label: '细节', weight: 1, tone: 'neutral' },
];

export const TRIAGE_ACTIONS = [
  { id: 'auto-fix', label: '直接修复' },
  { id: 'triage', label: '排查并规划' },
  { id: 'explain', label: '解释原因' },
];

export const DISPATCH_MODES = [
  {
    id: 'triage-and-fix',
    label: '智能 Triage + 修复',
    sandbox: 'workspace-write',
    approvalPolicy: 'on-request',
    description: '先按严重度核实每条标注，对明确问题直接实施最小修复，需要人工决策的标注说明原因与建议。',
  },
  {
    id: 'fix-all',
    label: '直接自动修复',
    sandbox: 'workspace-write',
    approvalPolicy: 'on-request',
    description: '逐条实施代码修复并尽量运行相关检查或单测；如有歧义或阻塞风险，在回复中明确标注。',
  },
  {
    id: 'triage-only',
    label: '仅分析与排期（只读）',
    sandbox: 'read-only',
    approvalPolicy: 'on-request',
    description: '保持仓库只读，不要修改任何文件；逐条分析根因、影响范围、修复方案与建议优先级。',
  },
];

const TAG_MAP = new Map(TRIAGE_TAGS.map((item) => [item.id, item]));
const SEVERITY_MAP = new Map(TRIAGE_SEVERITIES.map((item) => [item.id, item]));
const ACTION_MAP = new Map(TRIAGE_ACTIONS.map((item) => [item.id, item]));
const MODE_MAP = new Map(DISPATCH_MODES.map((item) => [item.id, item]));
const VALID_STATUSES = new Set(['open', 'dispatched', 'resolved']);

let idCounter = 0;

function getStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function getStorageKey(repoPath) {
  const normalized = String(repoPath || '').trim() || 'default-repo';
  return `${STORAGE_PREFIX}${normalized}`;
}

function generateAnnotationId() {
  idCounter = (idCounter + 1) % 1_000_000;
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 7);
  const seq = idCounter.toString(36);
  return `ann_${ts}${seq}${rand}`;
}

function normalizeLineNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.floor(num);
}

function normalizeAnnotation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const now = new Date().toISOString();
  const lineStart = normalizeLineNumber(raw.lineStart);
  const rawEnd = normalizeLineNumber(raw.lineEnd);
  const lineEnd = lineStart !== null ? (rawEnd !== null && rawEnd >= lineStart ? rawEnd : lineStart) : null;
  const tag = TAG_MAP.has(raw.tag) ? raw.tag : 'fix';
  const severity = SEVERITY_MAP.has(raw.severity) ? raw.severity : 'major';
  const action = ACTION_MAP.has(raw.action) ? raw.action : 'auto-fix';
  const status = VALID_STATUSES.has(raw.status) ? raw.status : 'open';
  const filePath = String(raw.filePath || '').replace(/\\/g, '/').trim();

  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateAnnotationId(),
    filePath,
    lineStart,
    lineEnd,
    side: typeof raw.side === 'string' && raw.side.trim() ? raw.side.trim() : 'right',
    codeExcerpt: typeof raw.codeExcerpt === 'string' ? raw.codeExcerpt : '',
    tag,
    severity,
    action,
    body: typeof raw.body === 'string' ? raw.body : '',
    status,
    threadId: typeof raw.threadId === 'string' && raw.threadId.trim() ? raw.threadId.trim() : null,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : now,
  };
}

export function getTagMeta(id) {
  return TAG_MAP.get(id) || TAG_MAP.get('fix');
}

export function getSeverityMeta(id) {
  return SEVERITY_MAP.get(id) || SEVERITY_MAP.get('major');
}

export function getActionMeta(id) {
  return ACTION_MAP.get(id) || ACTION_MAP.get('auto-fix');
}

export function getDispatchModeMeta(id) {
  return MODE_MAP.get(id) || MODE_MAP.get('triage-and-fix');
}

export function loadAnnotations(repoPath) {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(getStorageKey(repoPath));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeAnnotation).filter(Boolean);
  } catch {
    return [];
  }
}

export function saveAnnotations(repoPath, items) {
  const storage = getStorage();
  if (!storage) return false;
  try {
    const safeList = Array.isArray(items) ? items.map(normalizeAnnotation).filter(Boolean) : [];
    storage.setItem(getStorageKey(repoPath), JSON.stringify(safeList));
    return true;
  } catch {
    return false;
  }
}

export function createAnnotation(fields = {}) {
  const now = new Date().toISOString();
  const base = {
    tag: 'fix',
    severity: 'major',
    action: 'auto-fix',
    status: 'open',
    threadId: null,
    side: 'right',
    codeExcerpt: '',
    body: '',
    ...fields,
    id: fields.id || generateAnnotationId(),
    createdAt: fields.createdAt || now,
    updatedAt: fields.updatedAt || now,
  };
  return normalizeAnnotation(base);
}

export function updateAnnotation(items, id, patch = {}) {
  if (!Array.isArray(items)) return [];
  const now = new Date().toISOString();
  return items.map((item) => {
    if (!item || item.id !== id) return item;
    return normalizeAnnotation({
      ...item,
      ...patch,
      id: item.id,
      createdAt: item.createdAt,
      updatedAt: now,
    });
  });
}

export function deleteAnnotation(items, id) {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => item && item.id !== id);
}

export function toggleAnnotationResolved(items, id) {
  if (!Array.isArray(items)) return [];
  const now = new Date().toISOString();
  return items.map((item) => {
    if (!item || item.id !== id) return item;
    const nextStatus = item.status === 'resolved' ? 'open' : 'resolved';
    return {
      ...item,
      status: nextStatus,
      updatedAt: now,
    };
  });
}

export function markAnnotationsDispatched(items, ids, threadId) {
  if (!Array.isArray(items)) return [];
  const idSet = ids instanceof Set ? ids : new Set(Array.isArray(ids) ? ids : []);
  if (idSet.size === 0) return items;
  const now = new Date().toISOString();
  const cleanThreadId = typeof threadId === 'string' && threadId.trim() ? threadId.trim() : null;
  return items.map((item) => {
    if (!item || !idSet.has(item.id)) return item;
    return {
      ...item,
      status: 'dispatched',
      threadId: cleanThreadId || item.threadId || null,
      updatedAt: now,
    };
  });
}

export function formatLineRef(item) {
  const filePath = String(item?.filePath || '').replace(/\\/g, '/').trim() || '(未指定文件)';
  const start = normalizeLineNumber(item?.lineStart);
  const end = normalizeLineNumber(item?.lineEnd);
  if (start !== null) {
    if (end !== null && end > start) {
      return `${filePath}:L${start}-L${end}`;
    }
    return `${filePath}:L${start}`;
  }
  return filePath;
}

function compareAnnotations(a, b) {
  const weightDiff = getSeverityMeta(b?.severity).weight - getSeverityMeta(a?.severity).weight;
  if (weightDiff !== 0) return weightDiff;
  const lineA = normalizeLineNumber(a?.lineStart);
  const lineB = normalizeLineNumber(b?.lineStart);
  if (lineA !== null && lineB !== null && lineA !== lineB) return lineA - lineB;
  if (lineA !== null && lineB === null) return -1;
  if (lineA === null && lineB !== null) return 1;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

export function groupAnnotationsByFile(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const buckets = new Map();
  for (const raw of items) {
    if (!raw) continue;
    const key = String(raw.filePath || '').replace(/\\/g, '/').trim() || '(未指定文件)';
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(raw);
  }
  const groups = [];
  for (const [filePath, list] of buckets.entries()) {
    const sorted = [...list].sort(compareAnnotations);
    const maxWeight = sorted.reduce(
      (max, item) => Math.max(max, getSeverityMeta(item?.severity).weight),
      0,
    );
    groups.push({ filePath, items: sorted, maxWeight });
  }
  groups.sort((a, b) => {
    if (b.maxWeight !== a.maxWeight) return b.maxWeight - a.maxWeight;
    return a.filePath.localeCompare(b.filePath);
  });
  return groups.map(({ filePath, items: groupItems }) => ({ filePath, items: groupItems }));
}

function inferCodeFenceLang(filePath) {
  const clean = String(filePath || '').toLowerCase();
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx < 0) return '';
  const ext = clean.slice(dotIdx + 1);
  const map = {
    js: 'js',
    jsx: 'jsx',
    mjs: 'js',
    cjs: 'js',
    ts: 'ts',
    tsx: 'tsx',
    json: 'json',
    css: 'css',
    scss: 'scss',
    html: 'html',
    htm: 'html',
    md: 'md',
    py: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    ps1: 'powershell',
    yml: 'yaml',
    yaml: 'yaml',
    sql: 'sql',
    xml: 'xml',
    svg: 'xml',
  };
  return map[ext] || '';
}

function pickFence(content) {
  const matches = String(content || '').match(/`{3,}/g);
  if (!matches) return '```';
  const maxLen = matches.reduce((max, seq) => Math.max(max, seq.length), 3);
  return '`'.repeat(maxLen + 1);
}

export function dedupeFileNotesAgainstAnnotations(fileNotes = [], annotations = []) {
  if (!Array.isArray(fileNotes) || fileNotes.length === 0) return [];
  const annKeys = new Set();
  if (Array.isArray(annotations)) {
    for (const item of annotations) {
      if (!item) continue;
      const fp = String(item.filePath || '').replace(/\\/g, '/').trim();
      const body = String(item.body || '').trim();
      if (fp && body) annKeys.add(`${fp}::${body}`);
    }
  }
  const seen = new Set();
  const result = [];
  for (const raw of fileNotes) {
    if (!raw) continue;
    const filePath = String(raw.filePath || '').replace(/\\/g, '/').trim();
    const note = String(raw.note || raw.body || '').trim();
    if (!filePath || !note) continue;
    const key = `${filePath}::${note}`;
    if (annKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push({ filePath, note });
  }
  return result;
}

export function compileTriagePrompt({
  repo = null,
  scopeLabel = '',
  annotations = [],
  mode = 'triage-and-fix',
  extraInstructions = '',
  reviewSummary = null,
  includeFileNotes = true,
  includeChangedFiles = true,
} = {}) {
  const list = Array.isArray(annotations) ? annotations.filter(Boolean) : [];
  const modeMeta = getDispatchModeMeta(mode);
  const groups = groupAnnotationsByFile(list);

  const dedupedFileNotes = includeFileNotes && Array.isArray(reviewSummary?.fileNotes)
    ? dedupeFileNotesAgainstAnnotations(reviewSummary.fileNotes, list)
    : [];

  const changedFiles = includeChangedFiles && Array.isArray(reviewSummary?.changedFiles)
    ? reviewSummary.changedFiles
        .filter((f) => f && typeof f.path === 'string' && f.path.trim())
        .map((f) => ({
          path: String(f.path).replace(/\\/g, '/').trim(),
          status: String(f.status || '').trim(),
          added: Number(f.added || 0),
          deleted: Number(f.deleted || 0),
          binary: Boolean(f.binary),
          conflict: Boolean(f.conflict),
          staged: Boolean(f.staged),
          reviewed: Boolean(f.reviewed),
        }))
    : [];

  const reviewedCount = Number.isFinite(Number(reviewSummary?.reviewedCount)) && includeChangedFiles
    ? Number(reviewSummary.reviewedCount)
    : changedFiles.filter((f) => f.reviewed).length;
  const totalChangedCount = Number.isFinite(Number(reviewSummary?.totalChangedCount)) && includeChangedFiles
    ? Math.max(Number(reviewSummary.totalChangedCount), changedFiles.length)
    : changedFiles.length;

  const severityCounts = new Map();
  const tagCounts = new Map();
  for (const item of list) {
    const sevId = getSeverityMeta(item.severity).id;
    const tagId = getTagMeta(item.tag).id;
    severityCounts.set(sevId, (severityCounts.get(sevId) || 0) + 1);
    tagCounts.set(tagId, (tagCounts.get(tagId) || 0) + 1);
  }

  const severitySummary = TRIAGE_SEVERITIES
    .filter((s) => (severityCounts.get(s.id) || 0) > 0)
    .map((s) => `${s.label} ${severityCounts.get(s.id)}`)
    .join(' · ') || '无';

  const tagSummary = TRIAGE_TAGS
    .filter((t) => (tagCounts.get(t.id) || 0) > 0)
    .map((t) => `${t.label} ${tagCounts.get(t.id)}`)
    .join(' · ') || '无';

  const lines = [
    '# Code Review Triage 任务',
    '',
    '## 仓库与上下文',
    `- **仓库**: ${repo?.name || '未命名仓库'}`,
    `- **路径**: ${repo?.path || '未知路径'}`,
    `- **分支**: ${repo?.branch || 'HEAD'}`,
    `- **审查范围**: ${scopeLabel || '当前工作区'}`,
    `- **执行模式**: ${modeMeta.label} (\`${modeMeta.id}\` / sandbox: \`${modeMeta.sandbox}\`)`,
    `- **标注统计**: 共 ${list.length} 条（严重度：${severitySummary}；标签：${tagSummary}）`,
  ];

  if (changedFiles.length > 0) {
    lines.push(`- **审查进度**: 已审查 ${reviewedCount} / ${totalChangedCount} 个变更文件`);
  }
  if (dedupedFileNotes.length > 0) {
    lines.push(`- **文件级备注**: 共 ${dedupedFileNotes.length} 条`);
  }

  lines.push(
    '',
    '## 执行要求',
    `- ${modeMeta.description}`,
  );

  const trimmedExtra = String(extraInstructions || '').trim();
  if (trimmedExtra) {
    lines.push(`- **补充说明**: ${trimmedExtra}`);
  }

  if (changedFiles.length > 0) {
    lines.push('', '## 本次审查变更总览', '');
    const maxFiles = 60;
    const shown = changedFiles.slice(0, maxFiles);
    for (const file of shown) {
      const mark = file.reviewed ? '✓ 已审' : '○ 待审';
      const metaParts = [];
      if (file.status) metaParts.push(file.status);
      if (file.conflict) metaParts.push('冲突');
      if (file.staged) metaParts.push('已暂存');
      if (file.binary) {
        metaParts.push('BINARY');
      } else {
        metaParts.push(`+${file.added} -${file.deleted}`);
      }
      lines.push(`- [${mark}] \`${file.path}\` (${metaParts.join(', ')})`);
    }
    if (changedFiles.length > maxFiles) {
      lines.push(`- …其余 ${changedFiles.length - maxFiles} 个变更文件未展开`);
    }
  }

  if (dedupedFileNotes.length > 0) {
    lines.push('', '## 文件级审查备注（Review Notes）', '');
    for (const entry of dedupedFileNotes) {
      lines.push(`### \`${entry.filePath}\``, '', entry.note, '');
    }
  }

  lines.push('', '## 标注清单（按文件分组）', '');

  if (groups.length === 0) {
    if (dedupedFileNotes.length > 0 || changedFiles.length > 0) {
      lines.push('_当前无行内标注，请重点结合上方的变更总览与文件级审查备注处理。_');
    } else {
      lines.push('_当前没有待处理的标注项。_');
    }
  } else {
    for (const group of groups) {
      lines.push(`### \`${group.filePath}\``, '');
      for (const item of group.items) {
        const tagMeta = getTagMeta(item.tag);
        const sevMeta = getSeverityMeta(item.severity);
        const actionMeta = getActionMeta(item.action);
        const ref = formatLineRef(item);
        const sideHint = item.side && item.side !== 'file' ? ` (${item.side})` : '';
        lines.push(`#### [${item.id}] [${tagMeta.label}] [${sevMeta.label}] [${actionMeta.label}] ${ref}${sideHint}`);

        const excerpt = String(item.codeExcerpt || '').replace(/\s+$/, '');
        if (excerpt) {
          const fence = pickFence(excerpt);
          const lang = inferCodeFenceLang(item.filePath);
          lines.push('', `${fence}${lang}`, excerpt, fence);
        }

        const body = String(item.body || '').trim();
        lines.push('', `**审查意见**: ${body || '（未填写详细说明，请结合代码片段核实）'}`, '');
      }
    }
  }

  lines.push('', '## 完成反馈清单', '');
  lines.push('处理结束后，请按以下标注 ID 逐条汇报结果（例如：已修复 / 已分析 / 待确认），并说明修改文件与验证情况：', '');

  if (groups.length === 0 && dedupedFileNotes.length === 0) {
    lines.push('- [ ] 整体变更审查结论、风险清单与修复建议');
  } else {
    for (const group of groups) {
      for (const item of group.items) {
        lines.push(`- [ ] [${item.id}] ${formatLineRef(item)} — 状态 / 说明`);
      }
    }
    for (const entry of dedupedFileNotes) {
      lines.push(`- [ ] [note] ${entry.filePath} — 状态 / 说明`);
    }
  }

  return lines.join('\n');
}
