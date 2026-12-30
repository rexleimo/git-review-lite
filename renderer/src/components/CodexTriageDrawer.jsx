import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Empty,
  Input,
  Segmented,
  Spinner,
  Textarea,
} from 'wild-ui';
import { codexClient } from '../lib/codex-client.js';
import {
  createInitialStreamState,
  hydrateThreadHistory,
  reduceCodexStreamEvent,
  switchActiveThread,
} from '../lib/codex-stream.js';
import {
  DISPATCH_MODES,
  TRIAGE_ACTIONS,
  TRIAGE_SEVERITIES,
  TRIAGE_TAGS,
  compileTriagePrompt,
  createAnnotation,
  dedupeFileNotesAgainstAnnotations,
  deleteAnnotation,
  formatLineRef,
  getActionMeta,
  getDispatchModeMeta,
  getSeverityMeta,
  getTagMeta,
  groupAnnotationsByFile,
  markAnnotationsDispatched,
  toggleAnnotationResolved,
  updateAnnotation,
} from '../lib/review-triage.js';

const DRAWER_TAB_OPTIONS = [
  { value: 'queue', label: '标注队列' },
  { value: 'session', label: '实时会话' },
  { value: 'threads', label: '项目会话' },
];

const STATUS_FILTER_OPTIONS = [
  { value: 'active', label: '待处理' },
  { value: 'all', label: '全部' },
  { value: 'resolved', label: '已解决' },
];

function toBadgeTone(tone) {
  if (tone === 'danger' || tone === 'warning' || tone === 'info' || tone === 'success') {
    return tone;
  }
  if (tone === 'accent') return 'info';
  return 'neutral';
}

function normalizeThreadsPayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.threads)) return payload.threads;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function normalizeModelOption(entry) {
  if (typeof entry === 'string') {
    return { value: entry, label: entry };
  }
  if (entry && typeof entry === 'object') {
    const value = entry.model || entry.id || entry.name || '';
    const label = entry.displayName || entry.name || value;
    if (value) return { value, label };
  }
  return null;
}

function formatRelativeTime(value) {
  if (!value) return '';
  let ms = 0;
  if (typeof value === 'number') {
    ms = value < 1e12 ? value * 1000 : value;
  } else {
    const parsed = Date.parse(String(value));
    if (Number.isNaN(parsed)) return String(value);
    ms = parsed;
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  return new Date(ms).toLocaleDateString();
}

async function copyText(text) {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function CodexTriageDrawer({
  open,
  onClose,
  repo = null,
  scopeLabel = '当前工作区',
  currentFilePath = '',
  annotations = [],
  onAnnotationsChange,
  focusAnnotationId = null,
  onJumpToAnnotation,
  onRefreshRepo,
  fileNotesCount = 0,
  reviewSummary = null,
  onImportFileNotes,
  onNotify,
}) {
  const [activeTab, setActiveTab] = useState('queue');
  const [tagFilter, setTagFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('active');
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [editingId, setEditingId] = useState(null);
  const [editingBody, setEditingBody] = useState('');
  const [highlightedId, setHighlightedId] = useState(null);

  // Quick file-level annotation form
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickTag, setQuickTag] = useState('fix');
  const [quickSeverity, setQuickSeverity] = useState('major');
  const [quickAction, setQuickAction] = useState('auto-fix');
  const [quickBody, setQuickBody] = useState('');

  // Dispatch controls
  const [dispatchMode, setDispatchMode] = useState('triage-and-fix');
  const [targetThreadId, setTargetThreadId] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [extraInstructions, setExtraInstructions] = useState('');
  const [includeFileNotes, setIncludeFileNotes] = useState(true);
  const [includeChangedFiles, setIncludeChangedFiles] = useState(true);
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [dispatching, setDispatching] = useState(false);

  // Codex backend state
  const [codexStatus, setCodexStatus] = useState(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [threads, setThreads] = useState([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [showAllThreads, setShowAllThreads] = useState(false);

  // Live session state (reduced atomically for retry-safe dedup & convergence)
  const [streamState, setStreamState] = useState(() => createInitialStreamState());
  const {
    activeThreadId,
    activeTurnId,
    turnRunning,
    streamEntries,
    pendingApprovals,
    sessionError,
    reconnectingNotice,
  } = streamState;
  const [followUpText, setFollowUpText] = useState('');
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);

  const cardRefs = useRef(new Map());
  const streamEndRef = useRef(null);
  const prevAnnotationIdsRef = useRef(new Set());
  const lastFocusedKeyRef = useRef('');
  const lastRepoPathRef = useRef(repo?.path || '');
  const historyRequestIdRef = useRef(0);
  const threadOptionsRef = useRef(new Map());
  const onRefreshRepoRef = useRef(onRefreshRepo);
  const onNotifyRef = useRef(onNotify);

  useEffect(() => {
    onRefreshRepoRef.current = onRefreshRepo;
  }, [onRefreshRepo]);

  useEffect(() => {
    onNotifyRef.current = onNotify;
  }, [onNotify]);

  const notify = useCallback((tone, message) => {
    if (onNotifyRef.current) {
      onNotifyRef.current(tone, message);
    }
  }, []);

  const activeThreadStorageKey = `git-review-lite:codex-active-thread:${repo?.path || 'default-repo'}`;

  const persistActiveThreadId = useCallback((threadId) => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        if (threadId) window.localStorage.setItem(activeThreadStorageKey, threadId);
        else window.localStorage.removeItem(activeThreadStorageKey);
      }
    } catch {
      // Ignore storage errors
    }
  }, [activeThreadStorageKey]);

  const loadThreadHistory = useCallback(async (threadId) => {
    const trimmedId = threadId ? String(threadId).trim() : '';
    if (!trimmedId || typeof codexClient?.threadHistory !== 'function') return;
    const reqId = ++historyRequestIdRef.current;
    setHistoryLoading(true);
    try {
      const history = await codexClient.threadHistory({ threadId: trimmedId, limit: 50 });
      if (historyRequestIdRef.current !== reqId) return;
      setStreamState((prev) => hydrateThreadHistory(prev, history));
    } catch (error) {
      if (historyRequestIdRef.current !== reqId) return;
      notify('warning', `加载会话历史失败：${error?.message || '未知错误'}`);
    } finally {
      if (historyRequestIdRef.current === reqId) {
        setHistoryLoading(false);
      }
    }
  }, [notify]);

  const selectActiveThread = useCallback((threadId, { hydrate = true } = {}) => {
    const nextId = threadId ? String(threadId).trim() : '';
    persistActiveThreadId(nextId);
    setStreamState((prev) => switchActiveThread(prev, nextId));
    if (hydrate && nextId) {
      loadThreadHistory(nextId);
    } else {
      historyRequestIdRef.current += 1;
      setHistoryLoading(false);
    }
  }, [loadThreadHistory, persistActiveThreadId]);

  const refreshStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const result = await codexClient.status();
      setCodexStatus(result || null);
    } catch (error) {
      setCodexStatus({
        installed: false,
        desktopAppAvailable: false,
        connected: false,
        models: [],
        error: error?.message || '无法连接 Codex 服务',
      });
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const refreshThreads = useCallback(async () => {
    setThreadsLoading(true);
    try {
      const result = await codexClient.listThreads({ limit: 30, repoRoot: repo?.path });
      setThreads(normalizeThreadsPayload(result));
    } catch {
      setThreads([]);
    } finally {
      setThreadsLoading(false);
    }
  }, [repo?.path]);

  // Load status and threads when drawer opens or repo changes; restore saved thread cleanly
  useEffect(() => {
    const currentRepo = repo?.path || '';
    if (lastRepoPathRef.current !== currentRepo) {
      lastRepoPathRef.current = currentRepo;
      historyRequestIdRef.current += 1;
      setHistoryLoading(false);
      setTargetThreadId('');
      setStreamState((prev) => switchActiveThread(prev, ''));
    }
    if (!open) return;
    refreshStatus();
    refreshThreads();
  }, [open, repo?.path, refreshStatus, refreshThreads]);

  // Restore last active thread for this repo once on open after refresh/restart
  useEffect(() => {
    if (!open || activeThreadId) return;
    let saved = '';
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        saved = window.localStorage.getItem(activeThreadStorageKey) || '';
      }
    } catch {
      saved = '';
    }
    if (saved) {
      selectActiveThread(saved, { hydrate: true });
    }
  }, [open, activeThreadId, activeThreadStorageKey, selectActiveThread]);

  // Subscribe to Codex live events on mount
  useEffect(() => {
    if (typeof codexClient?.subscribe !== 'function') return undefined;
    const unsubscribe = codexClient.subscribe((event) => {
      if (!event || typeof event !== 'object') return;
      const type = event.type;

      setStreamState((prev) => {
        const next = reduceCodexStreamEvent(prev, event);
        if (type === 'approval-request' && next.pendingApprovals.length > prev.pendingApprovals.length) {
          setActiveTab('session');
          notify('warning', `Codex 请求授权：${event.title || event.kind || '操作确认'}`);
        }
        return next;
      });

      if (type === 'turn-completed') {
        onRefreshRepoRef.current?.();
      }
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [notify]);

  // Keep selectedIds synced: auto-select newly created open items, drop deleted/resolved items
  useEffect(() => {
    const currentIds = new Set(annotations.map((item) => item.id));
    setSelectedIds((prev) => {
      const next = new Set();
      for (const id of prev) {
        const item = annotations.find((a) => a.id === id);
        if (item && item.status !== 'resolved') next.add(id);
      }
      for (const item of annotations) {
        if (!prevAnnotationIdsRef.current.has(item.id) && item.status === 'open') {
          next.add(item.id);
        }
      }
      return next;
    });
    prevAnnotationIdsRef.current = currentIds;
  }, [annotations]);

  // Scroll stream to bottom when new streaming chunks arrive
  useEffect(() => {
    if (activeTab === 'session' && streamEndRef.current) {
      streamEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [activeTab, streamEntries]);

  // Focus requested annotation card ONLY when drawer opens for a new focusAnnotationId
  useEffect(() => {
    if (!open) {
      lastFocusedKeyRef.current = '';
      return;
    }
    if (!focusAnnotationId) return;
    const focusKey = `${open ? '1' : '0'}:${focusAnnotationId}`;
    if (lastFocusedKeyRef.current === focusKey) return;

    const target = annotations.find((item) => item.id === focusAnnotationId);
    if (!target) return;

    lastFocusedKeyRef.current = focusKey;
    setActiveTab('queue');
    setHighlightedId(target.id);
    setTagFilter((prev) => (prev !== 'all' && target.tag !== prev ? 'all' : prev));
    setStatusFilter((prev) => {
      if (prev === 'active' && target.status === 'resolved') return 'all';
      if (prev === 'resolved' && target.status !== 'resolved') return 'all';
      return prev;
    });
    if (target.status !== 'resolved') {
      setSelectedIds((prev) => new Set([...prev, target.id]));
    }
    const timer = window.setTimeout(() => {
      const el = cardRefs.current.get(target.id);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, focusAnnotationId, annotations]);

  const modelOptions = useMemo(() => {
    const raw = Array.isArray(codexStatus?.models) ? codexStatus.models : [];
    const seen = new Set();
    const list = [];
    for (const entry of raw) {
      const opt = normalizeModelOption(entry);
      if (opt && !seen.has(opt.value)) {
        seen.add(opt.value);
        list.push(opt);
      }
    }
    return list;
  }, [codexStatus?.models]);

  const repoThreads = useMemo(() => threads.filter((t) => Boolean(t?.matchesRepo)), [threads]);
  const visibleThreads = showAllThreads ? threads : repoThreads.length > 0 ? repoThreads : threads;

  const tagCounts = useMemo(() => {
    const counts = new Map();
    for (const item of annotations) {
      if (statusFilter === 'active' && item.status === 'resolved') continue;
      if (statusFilter === 'resolved' && item.status !== 'resolved') continue;
      counts.set(item.tag, (counts.get(item.tag) || 0) + 1);
    }
    return counts;
  }, [annotations, statusFilter]);

  const openCount = useMemo(
    () => annotations.filter((item) => item.status !== 'resolved').length,
    [annotations],
  );

  const filteredAnnotations = useMemo(() => {
    return annotations.filter((item) => {
      if (statusFilter === 'active' && item.status === 'resolved') return false;
      if (statusFilter === 'resolved' && item.status !== 'resolved') return false;
      if (tagFilter !== 'all' && item.tag !== tagFilter) return false;
      return true;
    });
  }, [annotations, statusFilter, tagFilter]);

  const groupedAnnotations = useMemo(
    () => groupAnnotationsByFile(filteredAnnotations),
    [filteredAnnotations],
  );

  const selectedAnnotations = useMemo(
    () => annotations.filter((item) => selectedIds.has(item.id)),
    [annotations, selectedIds],
  );

  const dedupedFileNotes = useMemo(
    () => dedupeFileNotesAgainstAnnotations(
      reviewSummary?.fileNotes || [],
      selectedAnnotations.length > 0 ? selectedAnnotations : annotations,
    ),
    [reviewSummary?.fileNotes, selectedAnnotations, annotations],
  );

  const changedFiles = useMemo(
    () => (Array.isArray(reviewSummary?.changedFiles) ? reviewSummary.changedFiles : []),
    [reviewSummary?.changedFiles],
  );

  const reviewedCount = useMemo(
    () => (Number.isFinite(Number(reviewSummary?.reviewedCount))
      ? Number(reviewSummary.reviewedCount)
      : changedFiles.filter((f) => f?.reviewed).length),
    [reviewSummary?.reviewedCount, changedFiles],
  );

  const effectiveFileNotesCount = includeFileNotes ? dedupedFileNotes.length : 0;
  const effectiveChangedCount = includeChangedFiles ? changedFiles.length : 0;
  const canDispatch =
    selectedAnnotations.length > 0 ||
    effectiveFileNotesCount > 0 ||
    effectiveChangedCount > 0 ||
    Boolean(extraInstructions.trim());

  const bundleSummaryLabel = useMemo(() => {
    const parts = [];
    if (selectedAnnotations.length > 0) parts.push(`${selectedAnnotations.length} 标注`);
    if (effectiveFileNotesCount > 0) parts.push(`${effectiveFileNotesCount} 备注`);
    if (effectiveChangedCount > 0) parts.push(`${effectiveChangedCount} 变更文件`);
    if (parts.length === 0 && extraInstructions.trim()) parts.push('补充说明');
    return parts.join(' + ') || '未选内容';
  }, [selectedAnnotations.length, effectiveFileNotesCount, effectiveChangedCount, extraInstructions]);

  const compiledPromptPreview = useMemo(
    () => compileTriagePrompt({
      repo,
      scopeLabel,
      annotations: selectedAnnotations,
      mode: dispatchMode,
      extraInstructions,
      reviewSummary,
      includeFileNotes,
      includeChangedFiles,
    }),
    [repo, scopeLabel, selectedAnnotations, dispatchMode, extraInstructions, reviewSummary, includeFileNotes, includeChangedFiles],
  );

  const tabOptions = useMemo(
    () => [
      { value: 'queue', label: `标注队列 (${openCount})` },
      {
        value: 'session',
        label: pendingApprovals.length > 0 ? `实时会话 (${pendingApprovals.length})` : '实时会话',
      },
      { value: 'threads', label: '项目会话' },
    ],
    [openCount, pendingApprovals.length],
  );

  const toggleSelect = useCallback((id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectAllFiltered = useCallback(() => {
    const ids = filteredAnnotations.filter((item) => item.status !== 'resolved').map((item) => item.id);
    setSelectedIds((prev) => {
      const allChecked = ids.length > 0 && ids.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allChecked) {
        for (const id of ids) next.delete(id);
      } else {
        for (const id of ids) next.add(id);
      }
      return next;
    });
  }, [filteredAnnotations]);

  const handleCreateQuickAnnotation = useCallback(() => {
    if (!currentFilePath) {
      notify('warning', '请先选择一个文件');
      return;
    }
    const trimmed = quickBody.trim();
    if (!trimmed) {
      notify('warning', '请填写标注内容');
      return;
    }
    const item = createAnnotation({
      filePath: currentFilePath,
      lineStart: null,
      lineEnd: null,
      side: 'file',
      codeExcerpt: '',
      tag: quickTag,
      severity: quickSeverity,
      action: quickAction,
      body: trimmed,
    });
    const next = [item, ...annotations];
    onAnnotationsChange?.(next);
    setQuickBody('');
    setQuickOpen(false);
    setSelectedIds((prev) => new Set([...prev, item.id]));
    notify('success', `已添加文件级标注：${currentFilePath}`);
  }, [currentFilePath, quickBody, quickTag, quickSeverity, quickAction, annotations, onAnnotationsChange, notify]);

  const startEdit = useCallback((item) => {
    setEditingId(item.id);
    setEditingBody(item.body || '');
  }, []);

  const saveEdit = useCallback((id) => {
    const next = updateAnnotation(annotations, id, { body: editingBody.trim() });
    onAnnotationsChange?.(next);
    setEditingId(null);
    setEditingBody('');
  }, [annotations, editingBody, onAnnotationsChange]);

  const handleToggleResolved = useCallback((id) => {
    const next = toggleAnnotationResolved(annotations, id);
    onAnnotationsChange?.(next);
  }, [annotations, onAnnotationsChange]);

  const handleDelete = useCallback((id) => {
    const next = deleteAnnotation(annotations, id);
    onAnnotationsChange?.(next);
    setSelectedIds((prev) => {
      const copy = new Set(prev);
      copy.delete(id);
      return copy;
    });
  }, [annotations, onAnnotationsChange]);

  const handleCopyPrompt = useCallback(async () => {
    if (!canDispatch) {
      notify('warning', '请至少选择标注、文件备注、变更总览或填写补充说明');
      return;
    }
    const ok = await copyText(compiledPromptPreview);
    if (ok) notify('success', `已复制汇总 Prompt（${bundleSummaryLabel}）`);
    else notify('danger', '复制 Prompt 失败');
  }, [canDispatch, compiledPromptPreview, bundleSummaryLabel, notify]);

  const handleDispatch = useCallback(async (openDesktop = false) => {
    if (!canDispatch) {
      notify('warning', '请至少选择标注、文件备注、变更总览或填写补充说明');
      return;
    }
    if (!repo?.path) {
      notify('warning', '当前未打开仓库');
      return;
    }
    const modeMeta = getDispatchModeMeta(dispatchMode);
    const effectiveModel = selectedModel || codexStatus?.defaultModel || undefined;
    const prompt = compiledPromptPreview;

    setDispatching(true);
    setStreamState((prev) => ({
      ...prev,
      sessionError: '',
      reconnectingNotice: '',
    }));
    try {
      const result = await codexClient.dispatch({
        repoRoot: repo.path,
        prompt,
        threadId: targetThreadId || undefined,
        mode: dispatchMode,
        model: effectiveModel,
        sandbox: modeMeta.sandbox,
        approvalPolicy: modeMeta.approvalPolicy,
        openDesktop,
      });
      const resolvedThreadId = result?.threadId || targetThreadId || '';
      if (resolvedThreadId) {
        threadOptionsRef.current.set(resolvedThreadId, {
          sandbox: modeMeta.sandbox,
          approvalPolicy: modeMeta.approvalPolicy,
          model: effectiveModel,
        });
      }
      const ids = selectedAnnotations.map((item) => item.id);
      if (ids.length > 0) {
        const next = markAnnotationsDispatched(annotations, ids, resolvedThreadId);
        onAnnotationsChange?.(next);
      }

      if (resolvedThreadId) {
        setTargetThreadId(resolvedThreadId);
        persistActiveThreadId(resolvedThreadId);
      }
      const dispatchIntoDifferentThread = Boolean(
        resolvedThreadId && activeThreadId && resolvedThreadId !== activeThreadId
      );
      setStreamState((prev) => {
        const base = dispatchIntoDifferentThread
          ? switchActiveThread(prev, resolvedThreadId)
          : prev;
        return {
          ...base,
          activeThreadId: resolvedThreadId || base.activeThreadId,
          activeTurnId: result?.turnId || base.activeTurnId,
          turnRunning: Boolean(result?.turnId) || base.turnRunning,
          streamEntries: [
            ...base.streamEntries,
            {
              id: `dispatch_${result?.turnId || Date.now()}`,
              key: `dispatch:${result?.turnId || Date.now()}`,
              kind: 'status',
              threadId: resolvedThreadId || null,
              turnId: result?.turnId || null,
              title: `已汇总派发（${bundleSummaryLabel} · ${modeMeta.label}）`,
              text: resolvedThreadId ? `会话：${resolvedThreadId}` : '',
            },
          ],
        };
      });
      if (resolvedThreadId && targetThreadId && (dispatchIntoDifferentThread || streamEntries.length === 0)) {
        loadThreadHistory(resolvedThreadId);
      }
      setActiveTab('session');
      refreshThreads();
      if (openDesktop && result?.openedDesktop) {
        notify('success', '已汇总派发并在 Codex 桌面端打开');
      } else {
        notify('success', `已汇总发送（${bundleSummaryLabel}）到 Codex`);
      }
    } catch (error) {
      const msg = error?.message || '派发到 Codex 失败';
      setStreamState((prev) => ({ ...prev, sessionError: msg }));
      notify('danger', msg);
    } finally {
      setDispatching(false);
    }
  }, [
    canDispatch,
    compiledPromptPreview,
    bundleSummaryLabel,
    selectedAnnotations,
    repo,
    dispatchMode,
    targetThreadId,
    selectedModel,
    codexStatus?.defaultModel,
    annotations,
    onAnnotationsChange,
    activeThreadId,
    streamEntries.length,
    persistActiveThreadId,
    loadThreadHistory,
    refreshThreads,
    notify,
  ]);

  const handleOpenDesktop = useCallback(async (threadId) => {
    try {
      await codexClient.openDesktop({
        threadId: threadId || undefined,
        repoRoot: repo?.path || undefined,
      });
      notify('success', '正在打开 Codex 桌面端…');
    } catch (error) {
      notify('danger', error?.message || '打开 Codex 桌面端失败');
    }
  }, [repo?.path, notify]);

  const handleRespondApproval = useCallback(async (requestId, decision) => {
    try {
      await codexClient.respondApproval({ requestId, decision });
      setStreamState((prev) => ({
        ...prev,
        pendingApprovals: prev.pendingApprovals.filter((item) => item.requestId !== requestId),
      }));
      const label = decision === 'accept' ? '已允许一次' : decision === 'acceptForSession' ? '已本会话允许' : '已拒绝';
      notify('info', label);
    } catch (error) {
      notify('danger', error?.message || '发送授权决策失败');
    }
  }, [notify]);

  const handleInterrupt = useCallback(async () => {
    if (!activeThreadId) return;
    try {
      await codexClient.interrupt({
        threadId: activeThreadId,
        turnId: activeTurnId || undefined,
      });
      setStreamState((prev) => ({
        ...prev,
        turnRunning: false,
        reconnectingNotice: '',
      }));
      notify('info', '已请求停止当前回合');
    } catch (error) {
      notify('danger', error?.message || '停止失败');
    }
  }, [activeThreadId, activeTurnId, notify]);

  const handleSendFollowUp = useCallback(async () => {
    const text = followUpText.trim();
    if (!text) return;
    if (!activeThreadId) {
      notify('warning', '请先派发或选择一个会话');
      return;
    }
    const savedOpts = threadOptionsRef.current.get(activeThreadId);
    const modeMeta = getDispatchModeMeta(dispatchMode);
    const effectiveModel = selectedModel || savedOpts?.model || codexStatus?.defaultModel || undefined;
    const sandbox = savedOpts?.sandbox || modeMeta.sandbox;
    const approvalPolicy = savedOpts?.approvalPolicy || modeMeta.approvalPolicy;

    setSendingFollowUp(true);
    setStreamState((prev) => ({
      ...prev,
      sessionError: '',
      reconnectingNotice: '',
    }));
    try {
      const result = await codexClient.sendFollowUp({
        repoRoot: repo?.path,
        threadId: activeThreadId,
        text,
        model: effectiveModel,
        sandbox,
        approvalPolicy,
      });
      setFollowUpText('');
      setStreamState((prev) => ({
        ...prev,
        activeTurnId: result?.turnId || prev.activeTurnId,
        turnRunning: Boolean(result?.turnId) || prev.turnRunning,
        streamEntries: [
          ...prev.streamEntries,
          {
            id: `user_${result?.turnId || Date.now()}`,
            key: `user:${result?.turnId || Date.now()}`,
            kind: 'user',
            threadId: activeThreadId,
            turnId: result?.turnId || null,
            title: '追问',
            text,
          },
        ],
      }));
    } catch (error) {
      const msg = error?.message || '发送追问失败';
      setStreamState((prev) => ({ ...prev, sessionError: msg }));
      notify('danger', msg);
    } finally {
      setSendingFollowUp(false);
    }
  }, [followUpText, activeThreadId, repo?.path, dispatchMode, selectedModel, codexStatus?.defaultModel, notify]);

  if (!open) return null;

  const isCodexReady = Boolean(codexStatus?.installed);
  const statusPillClass = statusLoading
    ? 'is-checking'
    : isCodexReady
      ? 'is-ready'
      : 'is-missing';
  const statusLabel = statusLoading
    ? '检测中…'
    : isCodexReady
      ? 'Codex 就绪'
      : '未检测到 Codex';

  return (
    <aside
      className="triage-drawer"
      aria-label="Codex Review Triage"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || editingId) return;
        const tag = e.target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.stopPropagation();
        onClose?.();
      }}
    >
      <header className="triage-header">
        <div className="triage-header-title">
          <h3>Codex Agent · Review</h3>
          <span
            className={`triage-status-pill ${statusPillClass}`}
            title={codexStatus?.error || codexStatus?.cliPath || ''}
          >
            {statusLabel}
          </span>
        </div>
        <div className="triage-header-actions">
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              refreshStatus();
              refreshThreads();
              if (activeThreadId) loadThreadHistory(activeThreadId);
            }}
            disabled={statusLoading}
            aria-label="刷新 Codex 状态"
          >
            刷新
          </Button>
          <Button
            size="xs"
            variant="secondary"
            className="triage-close-btn"
            onClick={onClose}
            aria-label="关闭 Triage 抽屉"
            title="关闭 Codex Agent 面板 (Esc)"
          >
            × 关闭
          </Button>
        </div>
      </header>

      <div className="triage-tabs">
        <Segmented
          label="Triage 面板视图"
          options={tabOptions}
          value={activeTab}
          onValueChange={setActiveTab}
        />
      </div>

      {activeTab === 'queue' ? (
        <>
          <div className="triage-body">
            {fileNotesCount > 0 && onImportFileNotes ? (
              <div className="triage-import-banner">
                <span>发现 {fileNotesCount} 条本地文件备注</span>
                <Button size="xs" variant="secondary" onClick={onImportFileNotes}>
                  导入 {fileNotesCount} 条文件备注到队列
                </Button>
              </div>
            ) : null}

            <div className="triage-filters">
              <div className="triage-status-filters">
                <Segmented
                  label="标注状态筛选"
                  options={STATUS_FILTER_OPTIONS}
                  value={statusFilter}
                  onValueChange={setStatusFilter}
                />
                {filteredAnnotations.some((item) => item.status !== 'resolved') ? (
                  <Button size="xs" variant="quiet" onClick={selectAllFiltered}>
                    全选/取消
                  </Button>
                ) : null}
              </div>

              <div className="triage-filter-row" role="group" aria-label="按标签筛选">
                <button
                  type="button"
                  className={`triage-chip ${tagFilter === 'all' ? 'is-active' : ''}`}
                  onClick={() => setTagFilter('all')}
                >
                  全部
                  <span className="triage-chip-count">
                    {annotations.filter((item) => {
                      if (statusFilter === 'active') return item.status !== 'resolved';
                      if (statusFilter === 'resolved') return item.status === 'resolved';
                      return true;
                    }).length}
                  </span>
                </button>
                {TRIAGE_TAGS.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    title={tag.description}
                    className={`triage-chip is-tone-${tag.tone} ${tagFilter === tag.id ? 'is-active' : ''}`}
                    onClick={() => setTagFilter(tagFilter === tag.id ? 'all' : tag.id)}
                  >
                    {tag.label}
                    <span className="triage-chip-count">{tagCounts.get(tag.id) || 0}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="triage-quick-form">
              <button
                type="button"
                className="triage-quick-form-toggle"
                onClick={() => setQuickOpen((prev) => !prev)}
                aria-expanded={quickOpen}
              >
                <span>{quickOpen ? '▾' : '▸'} 为当前文件添加文件级标注</span>
                <span className="triage-quick-file">{currentFilePath || '未选择文件'}</span>
              </button>
              {quickOpen ? (
                <div className="triage-quick-form-body">
                  <div className="triage-quick-meta-row">
                    <select
                      className="triage-select"
                      aria-label="选择标签"
                      value={quickTag}
                      onChange={(e) => setQuickTag(e.target.value)}
                    >
                      {TRIAGE_TAGS.map((tag) => (
                        <option key={tag.id} value={tag.id}>{tag.label}</option>
                      ))}
                    </select>
                    <select
                      className="triage-select"
                      aria-label="选择严重度"
                      value={quickSeverity}
                      onChange={(e) => setQuickSeverity(e.target.value)}
                    >
                      {TRIAGE_SEVERITIES.map((sev) => (
                        <option key={sev.id} value={sev.id}>{sev.label}</option>
                      ))}
                    </select>
                    <select
                      className="triage-select"
                      aria-label="选择处理方式"
                      value={quickAction}
                      onChange={(e) => setQuickAction(e.target.value)}
                    >
                      {TRIAGE_ACTIONS.map((action) => (
                        <option key={action.id} value={action.id}>{action.label}</option>
                      ))}
                    </select>
                  </div>
                  <Textarea
                    rows={2}
                    placeholder="填写审查意见（Ctrl+Enter 快速添加）…"
                    value={quickBody}
                    onChange={(e) => setQuickBody(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                        e.preventDefault();
                        handleCreateQuickAnnotation();
                      }
                    }}
                  />
                  <div className="triage-quick-actions">
                    <Button size="xs" variant="primary" onClick={handleCreateQuickAnnotation}>
                      添加标注
                    </Button>
                    <Button size="xs" variant="quiet" onClick={() => setQuickOpen(false)}>
                      取消
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>

            {groupedAnnotations.length === 0 ? (
              <Empty
                title="暂无匹配标注"
                description="点击 Diff 行号旁黄色 +、工具栏「+ 标注」或按 C 添加行内标签；下方已自动勾选变更总览与文件备注，可直接汇总发送给 Codex Agent。"
              />
            ) : (
              groupedAnnotations.map((group) => (
                <section key={group.filePath} className="triage-file-group">
                  <div className="triage-file-group-header">
                    <span>{group.filePath}</span>
                    <Badge tone="neutral">{group.items.length}</Badge>
                  </div>
                  {group.items.map((item) => {
                    const tagMeta = getTagMeta(item.tag);
                    const sevMeta = getSeverityMeta(item.severity);
                    const actionMeta = getActionMeta(item.action);
                    const isSelected = selectedIds.has(item.id);
                    const isResolved = item.status === 'resolved';
                    const isDispatched = item.status === 'dispatched';
                    const isFocused = highlightedId === item.id;
                    const isEditing = editingId === item.id;

                    return (
                      <article
                        key={item.id}
                        ref={(el) => {
                          if (el) cardRefs.current.set(item.id, el);
                          else cardRefs.current.delete(item.id);
                        }}
                        className={[
                          'triage-card',
                          `is-sev-${sevMeta.id}`,
                          isSelected ? 'is-selected' : '',
                          isResolved ? 'is-resolved' : '',
                          isDispatched ? 'is-dispatched' : '',
                          isFocused ? 'is-focused' : '',
                        ].filter(Boolean).join(' ')}
                      >
                        <div className="triage-card-top">
                          <label className="triage-card-check">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              disabled={isResolved}
                              onChange={() => toggleSelect(item.id)}
                              aria-label={`选择标注 ${item.id}`}
                            />
                          </label>
                          <div className="triage-card-badges">
                            <Badge tone={toBadgeTone(tagMeta.tone)} className={`is-tone-${tagMeta.tone}`}>
                              {tagMeta.label}
                            </Badge>
                            <Badge tone={toBadgeTone(sevMeta.tone)} className={`is-tone-${sevMeta.tone}`}>
                              {sevMeta.label}
                            </Badge>
                            <Badge tone="neutral">{actionMeta.label}</Badge>
                          </div>
                        </div>

                        <button
                          type="button"
                          className="triage-card-link"
                          onClick={() => onJumpToAnnotation?.(item)}
                          title="跳转到对应文件与行号"
                        >
                          {formatLineRef(item)}
                        </button>

                        {item.codeExcerpt ? (
                          <pre className="triage-excerpt"><code>{item.codeExcerpt}</code></pre>
                        ) : null}

                        <div className="triage-card-body">
                          {isEditing ? (
                            <div className="triage-card-edit">
                              <Textarea
                                rows={2}
                                value={editingBody}
                                onChange={(e) => setEditingBody(e.target.value)}
                                onKeyDown={(e) => {
                                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                                    e.preventDefault();
                                    saveEdit(item.id);
                                  }
                                  if (e.key === 'Escape') {
                                    setEditingId(null);
                                  }
                                }}
                              />
                              <div className="triage-card-edit-actions">
                                <Button size="xs" variant="primary" onClick={() => saveEdit(item.id)}>
                                  保存
                                </Button>
                                <Button size="xs" variant="quiet" onClick={() => setEditingId(null)}>
                                  取消
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <p
                              className="triage-card-text"
                              onClick={() => startEdit(item)}
                              title="点击编辑备注"
                            >
                              {item.body || '（点击补充审查意见）'}
                            </p>
                          )}
                        </div>

                        <div className="triage-card-actions">
                          {item.threadId ? (
                            <button
                              type="button"
                              className="triage-thread-pill"
                              onClick={() => {
                                selectActiveThread(item.threadId);
                                setActiveTab('session');
                              }}
                              title="查看关联 Codex 会话"
                            >
                              会话 {item.threadId.slice(0, 8)}
                            </button>
                          ) : null}
                          <div className="triage-card-btn-group">
                            <Button
                              size="xs"
                              variant={isResolved ? 'secondary' : 'quiet'}
                              onClick={() => handleToggleResolved(item.id)}
                            >
                              {isResolved ? '重新打开' : '✓ 已解决'}
                            </Button>
                            <Button
                              size="xs"
                              variant="quiet"
                              onClick={() => handleDelete(item.id)}
                            >
                              删除
                            </Button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </section>
              ))
            )}
          </div>

          <footer className="triage-footer">
            {!isCodexReady && !statusLoading ? (
              <Alert tone="warning" title="未检测到本地 Codex CLI">
                {codexStatus?.error || '仍可复制 Prompt，或确认本机已安装 codex。'}
              </Alert>
            ) : null}
            {codexStatus?.modelMismatchWarning && !selectedModel ? (
              <Alert tone="warning" title="已自动回退到可用模型">
                {codexStatus.modelMismatchWarning}
              </Alert>
            ) : null}
            <div className="triage-footer-grid">
              <label className="triage-footer-field">
                <span>执行模式</span>
                <select
                  className="triage-select"
                  value={dispatchMode}
                  onChange={(e) => setDispatchMode(e.target.value)}
                >
                  {DISPATCH_MODES.map((mode) => (
                    <option key={mode.id} value={mode.id}>{mode.label}</option>
                  ))}
                </select>
              </label>

              <label className="triage-footer-field">
                <span>目标会话</span>
                <select
                  className="triage-select"
                  value={targetThreadId}
                  onChange={(e) => setTargetThreadId(e.target.value)}
                >
                  <option value="">+ 新建 Codex 项目会话</option>
                  {repoThreads.map((t) => (
                    <option key={t.id} value={t.id}>
                      {(t.preview || t.id).slice(0, 32)}
                    </option>
                  ))}
                </select>
              </label>

              {modelOptions.length > 0 ? (
                <label className="triage-footer-field">
                  <span>模型（可选）</span>
                  <select
                    className="triage-select"
                    value={selectedModel}
                    onChange={(e) => setSelectedModel(e.target.value)}
                  >
                    <option value="">默认 ({codexStatus?.defaultModel || 'Codex 配置'})</option>
                    {modelOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            <div className="triage-footer-extra">
              <Input
                value={extraInstructions}
                onChange={(e) => setExtraInstructions(e.target.value)}
                placeholder="补充全局要求，如：修完跑一次单测…"
                aria-label="补充全局要求"
              />
            </div>

            <div className="triage-bundle-bar" aria-label="汇总发送内容">
              <span className="triage-bundle-label">汇总内容:</span>
              <span className={`triage-bundle-chip is-static${selectedAnnotations.length > 0 ? ' is-on' : ''}`}>
                行内标注 ({selectedAnnotations.length})
              </span>
              <label className={`triage-bundle-chip${includeFileNotes && dedupedFileNotes.length > 0 ? ' is-on' : ''}`}>
                <input
                  type="checkbox"
                  checked={includeFileNotes}
                  onChange={(e) => setIncludeFileNotes(e.target.checked)}
                />
                <span>文件备注 ({dedupedFileNotes.length})</span>
              </label>
              <label className={`triage-bundle-chip${includeChangedFiles && changedFiles.length > 0 ? ' is-on' : ''}`}>
                <input
                  type="checkbox"
                  checked={includeChangedFiles}
                  onChange={(e) => setIncludeChangedFiles(e.target.checked)}
                />
                <span>变更总览 ({reviewedCount}/{changedFiles.length})</span>
              </label>
              <Button
                size="xs"
                variant="quiet"
                className="triage-bundle-preview-btn"
                onClick={() => setShowPromptPreview((prev) => !prev)}
              >
                {showPromptPreview ? '收起预览' : '预览汇总'}
              </Button>
            </div>

            {showPromptPreview ? (
              <pre className="triage-prompt-preview" aria-label="汇总 Prompt 预览">{compiledPromptPreview}</pre>
            ) : null}

            <div className="triage-footer-actions">
              <Button
                size="sm"
                variant="primary"
                disabled={dispatching || !canDispatch || !isCodexReady}
                loading={dispatching}
                onClick={() => handleDispatch(false)}
              >
                ⚡ 汇总发送给 Codex ({bundleSummaryLabel})
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={dispatching || !canDispatch || !isCodexReady}
                onClick={() => handleDispatch(true)}
              >
                ↗ 派发并在 Codex 桌面端打开
              </Button>
              <Button
                size="xs"
                variant="quiet"
                disabled={!canDispatch}
                onClick={handleCopyPrompt}
              >
                复制汇总 Prompt
              </Button>
            </div>
          </footer>
        </>
      ) : null}

      {activeTab === 'session' ? (
        <div className="triage-session">
          <div className="triage-session-bar">
            <div className="triage-session-meta">
              {turnRunning ? <Spinner size="sm" decorative /> : null}
              <span>
                {activeThreadId ? `会话 ${activeThreadId.slice(0, 12)}` : '尚未关联会话'}
              </span>
              {turnRunning ? <Badge tone="warning">执行中</Badge> : null}
            </div>
            <div className="triage-session-actions">
              {activeThreadId ? (
                <Button size="xs" variant="secondary" onClick={() => handleOpenDesktop(activeThreadId)}>
                  ↗ 在 Codex 桌面端打开此会话
                </Button>
              ) : null}
              {turnRunning ? (
                <Button size="xs" variant="danger" onClick={handleInterrupt}>
                  停止
                </Button>
              ) : null}
              {activeThreadId ? (
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={historyLoading}
                  onClick={() => loadThreadHistory(activeThreadId)}
                >
                  {historyLoading ? '加载中…' : '刷新历史'}
                </Button>
              ) : null}
              <Button size="xs" variant="quiet" onClick={() => onRefreshRepo?.()}>
                刷新 Diff
              </Button>
            </div>
          </div>

          {pendingApprovals.length > 0 ? (
            <div className="triage-approval-list">
              {pendingApprovals.map((req) => (
                <div key={req.requestId} className="triage-approval-card" role="alert">
                  <div className="triage-approval-title">
                    <Badge tone="warning">
                      {req.kind === 'file-change' ? '文件修改授权' : req.kind === 'permissions' ? '权限请求' : '命令执行授权'}
                    </Badge>
                    {req.threadId ? (
                      <Badge tone="neutral">{String(req.threadId).slice(0, 12)}</Badge>
                    ) : null}
                    <strong>{req.title || '需要你的确认'}</strong>
                  </div>
                  {req.detail ? (
                    <pre className="triage-approval-detail">{String(req.detail)}</pre>
                  ) : null}
                  <div className="triage-approval-actions">
                    <Button
                      size="xs"
                      variant="primary"
                      onClick={() => handleRespondApproval(req.requestId, 'accept')}
                    >
                      允许一次
                    </Button>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => handleRespondApproval(req.requestId, 'acceptForSession')}
                    >
                      本会话允许
                    </Button>
                    <Button
                      size="xs"
                      variant="danger"
                      onClick={() => handleRespondApproval(req.requestId, 'decline')}
                    >
                      拒绝
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className="triage-body">
            {reconnectingNotice ? (
              <div className="triage-reconnecting-bar" role="status">
                <Spinner size="sm" decorative />
                <span>{reconnectingNotice}</span>
              </div>
            ) : null}

            {sessionError ? (
              <Alert tone="danger" title="会话错误">{sessionError}</Alert>
            ) : null}

            <div className="triage-stream">
              {historyLoading && streamEntries.length === 0 ? (
                <div className="triage-loading-row">
                  <Spinner size="sm" label="正在加载会话历史…" />
                </div>
              ) : streamEntries.length === 0 ? (
                <Empty
                  title="等待 Codex 输出"
                  description="从「标注队列」派发任务后，推理摘要、回复与变更会在此实时显示"
                />
              ) : (
                streamEntries.map((entry) => {
                  if (entry.kind === 'reasoning') {
                    return (
                      <details key={entry.id} className="triage-stream-entry triage-stream-reasoning">
                        <summary>{entry.title || '推理摘要'}</summary>
                        <pre>{entry.text}</pre>
                      </details>
                    );
                  }
                  if (entry.kind === 'command') {
                    return (
                      <details key={entry.id} className="triage-stream-entry triage-stream-command">
                        <summary>{entry.title || '命令输出'}</summary>
                        <pre>{entry.text}</pre>
                      </details>
                    );
                  }
                  if (entry.kind === 'file-change') {
                    return (
                      <details key={entry.id} className="triage-stream-entry triage-stream-file-change">
                        <summary>
                          <Badge tone="info">变更</Badge> {entry.title}
                        </summary>
                        {entry.text ? <pre>{entry.text}</pre> : null}
                      </details>
                    );
                  }
                  if (entry.kind === 'error') {
                    return (
                      <div key={entry.id} className="triage-stream-entry triage-stream-error">
                        <strong>{entry.title}</strong>
                        <p>{entry.text}</p>
                      </div>
                    );
                  }
                  if (entry.kind === 'status' || entry.kind === 'user') {
                    return (
                      <div key={entry.id} className={`triage-stream-entry is-${entry.kind}`}>
                        <strong>{entry.title}</strong>
                        {entry.text ? <p>{entry.text}</p> : null}
                      </div>
                    );
                  }
                  return (
                    <div key={entry.id} className="triage-stream-entry triage-stream-agent">
                      <pre>{entry.text}</pre>
                    </div>
                  );
                })
              )}
              <div ref={streamEndRef} />
            </div>
          </div>

          <div className="triage-composer">
            <div className="triage-composer-tools">
              <Button
                size="xs"
                variant="secondary"
                className="triage-attach-summary-btn"
                disabled={!canDispatch}
                onClick={() => {
                  setFollowUpText((prev) => (prev.trim() ? `${prev.trim()}\n\n${compiledPromptPreview}` : compiledPromptPreview));
                  notify('info', `已插入当前 Review 汇总（${bundleSummaryLabel}）`);
                }}
              >
                + 附带当前 Review 汇总 ({bundleSummaryLabel})
              </Button>
            </div>
            <Textarea
              rows={2}
              value={followUpText}
              onChange={(e) => setFollowUpText(e.target.value)}
              placeholder="输入追问或补充指示…（Ctrl+Enter 发送）"
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  handleSendFollowUp();
                }
              }}
            />
            <Button
              size="sm"
              variant="primary"
              disabled={!activeThreadId || !followUpText.trim() || sendingFollowUp}
              loading={sendingFollowUp}
              onClick={handleSendFollowUp}
            >
              发送
            </Button>
          </div>
        </div>
      ) : null}

      {activeTab === 'threads' ? (
        <div className="triage-threads">
          <div className="triage-threads-toolbar">
            <span>
              {repoThreads.length > 0 && !showAllThreads
                ? `当前仓库会话 (${repoThreads.length})`
                : `最近会话 (${visibleThreads.length})`}
            </span>
            <div className="triage-threads-toolbar-actions">
              <Button
                size="xs"
                variant="quiet"
                onClick={() => setShowAllThreads((prev) => !prev)}
              >
                {showAllThreads ? '仅看当前仓库' : '显示全部'}
              </Button>
              <Button
                size="xs"
                variant="secondary"
                disabled={threadsLoading}
                onClick={refreshThreads}
              >
                刷新
              </Button>
            </div>
          </div>

          <div className="triage-body">
            {threadsLoading ? (
              <div className="triage-loading-row">
                <Spinner size="sm" label="加载会话…" />
              </div>
            ) : visibleThreads.length === 0 ? (
              <Empty
                title="暂无 Codex 会话"
                description="派发一条标注后会自动创建并关联到当前仓库"
              />
            ) : (
              visibleThreads.map((thread) => {
                const isTarget = targetThreadId === thread.id;
                return (
                  <article
                    key={thread.id}
                    className={[
                      'triage-thread-card',
                      thread.matchesRepo ? 'is-repo-match' : '',
                      isTarget ? 'is-target' : '',
                    ].filter(Boolean).join(' ')}
                  >
                    <div className="triage-thread-head">
                      <div className="triage-thread-badges">
                        {thread.matchesRepo ? <Badge tone="success">当前仓库</Badge> : null}
                        {isTarget ? <Badge tone="info">派发目标</Badge> : null}
                        <Badge tone="neutral">{String(thread.id || '').slice(0, 12)}</Badge>
                      </div>
                      <span className="triage-thread-time">
                        {formatRelativeTime(thread.updatedAt || thread.recencyAt)}
                      </span>
                    </div>
                    <p className="triage-thread-preview">
                      {thread.preview || `会话 ${thread.id}`}
                    </p>
                    {thread.cwd ? (
                      <div className="triage-thread-cwd" title={thread.cwd}>{thread.cwd}</div>
                    ) : null}
                    <div className="triage-thread-actions">
                      <Button
                        size="xs"
                        variant={isTarget ? 'primary' : 'secondary'}
                        onClick={() => {
                          setTargetThreadId(thread.id);
                          notify('info', '已设为派发目标会话');
                        }}
                      >
                        设为派发目标
                      </Button>
                      <Button
                        size="xs"
                        variant="quiet"
                        onClick={() => {
                          selectActiveThread(thread.id);
                          setTargetThreadId(thread.id);
                          setActiveTab('session');
                        }}
                      >
                        查看/追问
                      </Button>
                      <Button
                        size="xs"
                        variant="quiet"
                        onClick={() => handleOpenDesktop(thread.id)}
                      >
                        桌面端打开 ↗
                      </Button>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </aside>
  );
}

export default CodexTriageDrawer;
