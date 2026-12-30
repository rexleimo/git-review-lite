import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  Badge,
  Button,
  Empty,
  IconButton,
  Input,
  Kbd,
  Popover,
  Segmented,
  Separator,
  Spinner,
  Switch,
  ThemedSelect,
} from 'wild-ui';
import {
  WHITESPACE_MODES,
  applyBlockAction,
  applyNonConflicting,
  assembleThreeWayResult,
  blockStatesEqual,
  buildDisplayBlocks,
  buildSingleBlockUnifiedPatch,
  computeDiffBlocks,
  computeDiffStats,
  computeIntralineDiff,
  computeThreeWayBlocks,
  createInitialBlockState,
  findDiffMatches,
  normalizeBlockState,
} from '../lib/diff-engine.js';
import { gitClient } from '../lib/git-client.js';
import {
  TRIAGE_ACTIONS,
  TRIAGE_SEVERITIES,
  TRIAGE_TAGS,
  getSeverityMeta,
  getTagMeta,
} from '../lib/review-triage.js';
import { detectLanguage, tokenizeSyntaxLine } from '../lib/syntax-highlight.js';

const BRIDGE_WIDTH_2WAY = 28;
const BRIDGE_MID_2WAY = BRIDGE_WIDTH_2WAY / 2;
const BRIDGE_WIDTH_3WAY = 28;
const BRIDGE_MID_3WAY = BRIDGE_WIDTH_3WAY / 2;
const BRIDGE_OFFSCREEN_PAD = 48;

function isMarkdownPath(filePath) {
  return /\.(md|mdx|markdown)$/i.test(filePath || '');
}

function isPreviewableDiffPath(filePath) {
  return /\.(md|mdx|markdown|csv|tsv|svg|html|htm|xhtml|mmd|mermaid|log)$/i.test(filePath || '');
}

const DECISION_STORAGE_PREFIX = 'git-review-lite:decisions-v3:';
const VALID_SIDE_STATES = new Set(['pending', 'accepted', 'ignored', 'none']);
const VALID_LEGACY_DECISIONS = new Set([
  'left',
  'right',
  'left+right',
  'right+left',
  'none',
  'unresolved',
]);

const VIEW_MODE_OPTIONS = [
  { value: 'three-way', label: '三栏' },
  { value: 'side-by-side', label: '双栏' },
  { value: 'unified', label: '统一' },
];

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = target.tagName ? target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return false;
}

function getBasename(filePath) {
  if (!filePath) return '';
  const parts = String(filePath).split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function isStoredStateEntry(v) {
  if (typeof v === 'string' && VALID_LEGACY_DECISIONS.has(v)) return true;
  if (
    v != null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    typeof v.leftState === 'string' &&
    typeof v.rightState === 'string' &&
    VALID_SIDE_STATES.has(v.leftState) &&
    VALID_SIDE_STATES.has(v.rightState)
  ) {
    return true;
  }
  return false;
}

function loadStoredStates(storageKey) {
  if (!storageKey || typeof window === 'undefined' || !window.localStorage) {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(`${DECISION_STORAGE_PREFIX}${storageKey}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const cleaned = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (isStoredStateEntry(v)) {
        cleaned[k] = v;
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

function saveStoredStates(storageKey, stateMap) {
  if (!storageKey || typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    const fullKey = `${DECISION_STORAGE_PREFIX}${storageKey}`;
    const keys = stateMap ? Object.keys(stateMap) : [];
    if (keys.length === 0) {
      window.localStorage.removeItem(fullKey);
    } else {
      window.localStorage.setItem(fullKey, JSON.stringify(stateMap));
    }
  } catch {
    // Ignore storage quota or privacy-mode errors gracefully
  }
}

function stateMapsEqual(a, b) {
  const aKeys = Object.keys(a || {});
  const bKeys = Object.keys(b || {});
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    const av = a[k];
    const bv = b[k];
    if (av === bv) continue;
    if (typeof av === 'object' && typeof bv === 'object') {
      if (!blockStatesEqual(av, bv)) return false;
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Map a diff block to IDEA's strict 4-color semantics:
 * - conflict -> Red ONLY
 * - insert   -> Green
 * - delete   -> Gray (NEVER red!)
 * - modify   -> Blue
 */
function semanticBridgeKind(block) {
  if (!block) return 'modify';
  if (block.type === 'conflict') return 'conflict';
  if (block.type === 'insert') return 'insert';
  if (block.type === 'delete') return 'delete';
  const leftLen = Array.isArray(block.leftLines) ? block.leftLines.length : 0;
  const rightLen = Array.isArray(block.rightLines) ? block.rightLines.length : 0;
  const baseLen = Array.isArray(block.baseLines) ? block.baseLines.length : 0;
  if (block.type === 'right-change') {
    if (leftLen === 0 && rightLen > 0) return 'insert';
    if (leftLen > 0 && rightLen === 0) return 'delete';
    return 'modify';
  }
  if (block.type === 'left-change') {
    if (baseLen === 0 && leftLen > 0) return 'insert';
    if (baseLen > 0 && leftLen === 0) return 'delete';
    return 'modify';
  }
  return 'modify';
}

function semanticIntralineClass(block) {
  const kind = semanticBridgeKind(block);
  if (kind === 'conflict') return 'diff-word-conflict';
  if (kind === 'insert') return 'diff-word-ins';
  if (kind === 'delete') return 'diff-word-del';
  return 'diff-word-mod';
}

async function copyTextToClipboard(text) {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to selection fallback
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const pre = document.createElement('pre');
    pre.textContent = text;
    pre.style.position = 'fixed';
    pre.style.top = '-9999px';
    pre.style.left = '-9999px';
    pre.style.whiteSpace = 'pre';
    pre.style.userSelect = 'text';
    document.body.appendChild(pre);
    const range = document.createRange();
    range.selectNodeContents(pre);
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    const ok = document.execCommand('copy');
    if (selection) selection.removeAllRanges();
    document.body.removeChild(pre);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Render a text slice optionally substituting spaces/tabs with visible glyphs.
 */
function renderWhitespaceText(text, showWhitespace, keyPrefix) {
  if (!showWhitespace || !text) return text;
  const nodes = [];
  let buf = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === ' ') {
      if (buf) {
        nodes.push(buf);
        buf = '';
      }
      nodes.push(
        <span key={`${keyPrefix}-sp-${i}`} className="diff-ws" aria-hidden="true">
          ·
        </span>
      );
    } else if (ch === '\t') {
      if (buf) {
        nodes.push(buf);
        buf = '';
      }
      nodes.push(
        <span key={`${keyPrefix}-tab-${i}`} className="diff-ws" aria-hidden="true">
          →
        </span>
      );
    } else {
      buf += ch;
    }
  }
  if (buf) nodes.push(buf);
  return nodes;
}

/**
 * Layer syntax tokens underneath intraline `<mark>` and search `<mark>` highlights.
 */
function renderLineContent(
  text,
  {
    language = null,
    intralineSegments = null,
    intralineClass = 'diff-word-mod',
    lineMatches = null,
    activeMatchId = null,
    showWhitespace = false,
  } = {}
) {
  if (!text) return '\u00A0';

  const syntaxTokens = language ? tokenizeSyntaxLine(text, language) : [];
  const hasSyntax = syntaxTokens.length > 0;
  const hasIntraline = Array.isArray(intralineSegments) && intralineSegments.length > 0;
  const hasMatches = Array.isArray(lineMatches) && lineMatches.length > 0;

  if (!hasSyntax && !hasIntraline && !hasMatches) {
    return renderWhitespaceText(text, showWhitespace, 'p');
  }

  const breaks = new Set([0, text.length]);
  if (hasSyntax) {
    for (const tok of syntaxTokens) {
      breaks.add(Math.max(0, Math.min(text.length, tok.start)));
      breaks.add(Math.max(0, Math.min(text.length, tok.end)));
    }
  }
  const intralineRanges = [];
  if (hasIntraline) {
    let cursor = 0;
    for (const seg of intralineSegments) {
      const start = cursor;
      const end = cursor + seg.text.length;
      cursor = end;
      if (seg.changed && end > start) {
        intralineRanges.push({ start, end });
        breaks.add(start);
        breaks.add(end);
      }
    }
  }
  if (hasMatches) {
    for (const m of lineMatches) {
      if (m.end > m.start) {
        breaks.add(Math.max(0, Math.min(text.length, m.start)));
        breaks.add(Math.max(0, Math.min(text.length, m.end)));
      }
    }
  }

  const points = Array.from(breaks).sort((a, b) => a - b);
  const out = [];
  let synIdx = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const s = points[i];
    const e = points[i + 1];
    if (e <= s) continue;
    const chunk = text.slice(s, e);

    while (synIdx < syntaxTokens.length && syntaxTokens[synIdx].end <= s) {
      synIdx++;
    }
    const synTok =
      synIdx < syntaxTokens.length &&
      syntaxTokens[synIdx].start <= s &&
      syntaxTokens[synIdx].end >= e
        ? syntaxTokens[synIdx]
        : null;

    const inWord =
      intralineRanges.length > 0 &&
      intralineRanges.some((r) => r.start <= s && r.end >= e);

    let matched = null;
    if (hasMatches) {
      for (const m of lineMatches) {
        if (m.start <= s && m.end >= e) {
          matched = m;
          break;
        }
      }
    }

    let node = renderWhitespaceText(chunk, showWhitespace, `c-${s}`);
    if (synTok) {
      node = (
        <span key={`s-${s}`} className={`syn-${synTok.kind}`}>
          {node}
        </span>
      );
    }
    if (matched) {
      const isActive = matched.id === activeMatchId;
      node = (
        <mark
          key={`m-${s}`}
          className={
            isActive ? 'diff-search-hit diff-search-hit-active' : 'diff-search-hit'
          }
          data-match-id={matched.id}
        >
          {node}
        </mark>
      );
    }
    if (inWord) {
      node = (
        <mark key={`w-${s}`} className={intralineClass}>
          {node}
        </mark>
      );
    }
    out.push(
      typeof node === 'string' || Array.isArray(node) ? (
        <React.Fragment key={`t-${s}`}>{node}</React.Fragment>
      ) : (
        node
      )
    );
  }

  return out;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function collapseBridgeSide(y1, y2) {
  // Keep 0-line collapsed seams near the top edge unclipped (0..2, never -1..1).
  if (y1 >= -2 && y1 <= 1 && y2 - y1 <= 4) {
    return [0, 2];
  }
  const mid = (y1 + y2) / 2;
  return [mid - 1, mid + 1];
}

function normalizeBridgeBounds(yA1, yA2, yB1, yB2, aCollapsed, bCollapsed, bHeight) {
  let a1 = yA1;
  let a2 = yA2;
  let b1 = yB1;
  let b2 = yB2;

  if (aCollapsed) [a1, a2] = collapseBridgeSide(a1, a2);
  if (bCollapsed) [b1, b2] = collapseBridgeSide(b1, b2);

  const minTop = Math.min(a1, b1);
  const maxBot = Math.max(a2, b2);
  if (maxBot < -20 || minTop > bHeight + 20) {
    return null;
  }

  // Clamp extreme off-screen endpoints gently so tall new/deleted files form a graceful sweeping funnel
  const lo = -BRIDGE_OFFSCREEN_PAD;
  const hi = bHeight + BRIDGE_OFFSCREEN_PAD;
  return {
    yA1: clamp(a1, lo, hi),
    yA2: clamp(a2, lo, hi),
    yB1: clamp(b1, lo, hi),
    yB2: clamp(b2, lo, hi),
  };
}

function findScrollAnchor(pane, blockMap, displayBlocks) {
  const scrollTop = pane.scrollTop;
  const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
  if (scrollTop <= 1) return { edge: 'top' };
  if (maxScroll > 0 && scrollTop >= maxScroll - 1) return { edge: 'bottom' };

  for (const block of displayBlocks) {
    const el = blockMap.get(block.id);
    if (!el) continue;
    const top = el.offsetTop;
    const height = el.offsetHeight;
    if (top + height > scrollTop) {
      const ratio = height > 0 ? clamp((scrollTop - top) / height, 0, 1) : 0;
      return { blockId: block.id, ratio };
    }
  }
  return { edge: 'bottom' };
}

function applyScrollAnchor(pane, blockMap, anchor) {
  if (!pane) return;
  const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
  if (anchor.edge === 'top') {
    pane.scrollTop = 0;
    return;
  }
  if (anchor.edge === 'bottom') {
    pane.scrollTop = maxScroll;
    return;
  }
  const el = blockMap.get(anchor.blockId);
  if (!el) return;
  const target = el.offsetTop + anchor.ratio * el.offsetHeight;
  pane.scrollTop = clamp(target, 0, maxScroll);
}

function buildIntralineMap(blocks, enabled) {
  const map = new Map();
  if (!enabled || !Array.isArray(blocks)) return map;

  for (const block of blocks) {
    if (
      block.type !== 'modify' &&
      block.type !== 'left-change' &&
      block.type !== 'right-change' &&
      block.type !== 'conflict'
    ) {
      continue;
    }
    const pairCount = Math.min(block.leftLines.length, block.rightLines.length);
    for (let i = 0; i < pairCount; i++) {
      const lLine = block.leftLines[i];
      const rLine = block.rightLines[i];
      if (lLine.rawText === rLine.rawText) continue;
      const result = computeIntralineDiff(lLine.rawText, rLine.rawText);
      map.set(`${block.id}:L:${i}`, result.left);
      map.set(`${block.id}:R:${i}`, result.right);
    }
  }
  return map;
}

function groupMatchesByLine(matches) {
  const map = new Map();
  for (const m of matches) {
    const key = `${m.blockId}:${m.side}:${m.lineNumber}`;
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(m);
  }
  return map;
}

function buildBridgePolygon(yA1, yA2, yB1, yB2, width, mid) {
  const fillPath =
    `M 0 ${yA1.toFixed(1)} ` +
    `C ${mid} ${yA1.toFixed(1)}, ${mid} ${yB1.toFixed(1)}, ${width} ${yB1.toFixed(1)} ` +
    `L ${width} ${yB2.toFixed(1)} ` +
    `C ${mid} ${yB2.toFixed(1)}, ${mid} ${yA2.toFixed(1)}, 0 ${yA2.toFixed(1)} Z`;

  const topEdge = `M 0 ${yA1.toFixed(1)} C ${mid} ${yA1.toFixed(1)}, ${mid} ${yB1.toFixed(1)}, ${width} ${yB1.toFixed(1)}`;
  const bottomEdge = `M 0 ${yA2.toFixed(1)} C ${mid} ${yA2.toFixed(1)}, ${mid} ${yB2.toFixed(1)}, ${width} ${yB2.toFixed(1)}`;

  return { fillPath, topEdge, bottomEdge };
}

function LockIcon() {
  return (
    <svg
      className="diff-header-lock"
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="square"
      aria-hidden="true"
    >
      <rect x="3" y="7" width="10" height="7" />
      <path d="M5 7V5a3 3 0 0 1 6 0v2" />
    </svg>
  );
}

function buildCodeExcerpt(lines, idx) {
  if (!Array.isArray(lines) || lines.length === 0) return '';
  const start = Math.max(0, idx - 1);
  const end = Math.min(lines.length - 1, idx + 1);
  const out = [];
  for (let i = start; i <= end; i += 1) {
    const line = lines[i];
    if (line && typeof line.rawText === 'string') {
      out.push(line.rawText);
    }
  }
  return out.join('\n');
}

function buildBlockExcerpt(block, side) {
  if (!block) return '';
  const lines = side === 'left' ? block.leftLines : block.rightLines;
  if (!Array.isArray(lines) || lines.length === 0) return '';
  return lines
    .slice(0, 8)
    .map((l) => l.rawText || '')
    .join('\n');
}

function formatQuickLineRange(item) {
  if (!item) return '';
  if (item.lineStart == null) return item.filePath || '';
  if (item.lineEnd != null && item.lineEnd !== item.lineStart) {
    return `${item.filePath}:L${item.lineStart}-L${item.lineEnd}`;
  }
  return `${item.filePath}:L${item.lineStart}`;
}

export default function IdeaDiffViewer({
  diff = null,
  loading = false,
  error = null,
  fileIndex = 0,
  fileCount = 0,
  onPrevFile,
  onNextFile,
  reviewed = false,
  onToggleReviewed,
  hasNote = false,
  notesOpen = false,
  onToggleNotes,
  decisionKey = '',
  sidebarOpen = true,
  onToggleSidebar,
  onSwitchToPreview,
  canApplyToFile = false,
  applyingFile = false,
  onApplyToFile,
  blameScopeRef = '',
  onJumpToCommit,
  canStageHunk = false,
  canUnstageHunk = false,
  hunkBusy = false,
  onStageHunk,
  onUnstageHunk,
  annotations = [],
  onAddAnnotation,
  onOpenTriage,
  totalReviewBundleCount = 0,
}) {
  // Sticky IDEA viewer preferences — 3-column IDEA viewer is DEFAULT
  const [viewMode, setViewMode] = useState('three-way');
  const [whitespaceMode, setWhitespaceMode] = useState('none');
  const [collapseUnchanged, setCollapseUnchanged] = useState(false);
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [showIntraline, setShowIntraline] = useState(true);
  const [wrapLines, setWrapLines] = useState(false);
  const [showWhitespace, setShowWhitespace] = useState(false);

  // Git Blame inline annotations (Winc-inspired)
  const [showBlame, setShowBlame] = useState(false);
  const [blameData, setBlameData] = useState(null);
  const [blameLoading, setBlameLoading] = useState(false);

  // Per-file UI state
  const [expandedIds, setExpandedIds] = useState(() => new Set());
  const [activeChangeIdx, setActiveChangeIdx] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  // Hover target-range preview for IDEA bridge triggers
  const [hoveredAction, setHoveredAction] = useState(null);

  // Quick-Annotate single floating popover state
  const [quickAnnotate, setQuickAnnotate] = useState(null);
  const [annotationRulerMarkers, setAnnotationRulerMarkers] = useState([]);
  const quickAnnotateTextareaRef = useRef(null);

  // Per-file 3-column resolution state map & undo/redo stack (versioned v2 key)
  const storageKey = decisionKey || diff?.path || '';
  const [stateMap, setStateMap] = useState(() => loadStoredStates(storageKey));
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const [notice, setNotice] = useState('');
  const [copiedFeedback, setCopiedFeedback] = useState(false);

  const noticeTimerRef = useRef(0);
  const copyTimerRef = useRef(0);
  const stateMapRef = useRef(stateMap);
  const undoStackRef = useRef(undoStack);
  const redoStackRef = useRef(redoStack);
  stateMapRef.current = stateMap;
  undoStackRef.current = undoStack;
  redoStackRef.current = redoStack;

  // Layout measurement state for SVG bridges, button overlays & overview ruler
  const [bridgeShapes, setBridgeShapes] = useState([]);
  const [leftBridgeShapes, setLeftBridgeShapes] = useState([]);
  const [rightBridgeShapes, setRightBridgeShapes] = useState([]);
  const [rulerMarkers, setRulerMarkers] = useState([]);
  const [viewportThumb, setViewportThumb] = useState({ top: 0, height: 100 });

  // DOM refs
  const viewerRef = useRef(null);
  const findInputRef = useRef(null);
  const leftPaneRef = useRef(null);
  const middlePaneRef = useRef(null);
  const rightPaneRef = useRef(null);
  const unifiedPaneRef = useRef(null);
  const bridgeRef = useRef(null);
  const leftBridgeRef = useRef(null);
  const rightBridgeRef = useRef(null);
  const leftBlockRefs = useRef(new Map());
  const middleBlockRefs = useRef(new Map());
  const rightBlockRefs = useRef(new Map());
  const unifiedBlockRefs = useRef(new Map());
  const syncSourceRef = useRef(null);
  const syncRafRef = useRef(0);
  const measureRafRef = useRef(0);

  const diffKey = diff
    ? `${diff.path}::${diff.leftLabel}::${diff.rightLabel}::${diff.conflict ? 'conflict' : 'std'}`
    : '';
  const hasBaseText = diff != null && diff.baseText != null;
  const language = useMemo(() => detectLanguage(diff?.path), [diff?.path]);

  // Fast annotation lookup maps keyed by `${side}:${lineNumber}` and by lineNumber
  const { annotationsBySideLine, annotationsByLine } = useMemo(() => {
    const bySide = new Map();
    const byLine = new Map();
    const list = Array.isArray(annotations) ? annotations : [];
    const pushMap = (map, key, ann) => {
      let arr = map.get(key);
      if (!arr) {
        arr = [];
        map.set(key, arr);
      }
      arr.push(ann);
    };
    for (const ann of list) {
      if (!ann || ann.lineStart == null) continue;
      const start = Math.max(1, Number(ann.lineStart));
      const end = ann.lineEnd != null ? Math.max(start, Number(ann.lineEnd)) : start;
      const side = ann.side === 'left' ? 'left' : 'right';
      const cappedEnd = Math.min(end, start + 200);
      for (let ln = start; ln <= cappedEnd; ln += 1) {
        pushMap(bySide, `${side}:${ln}`, ann);
        pushMap(byLine, ln, ann);
      }
    }
    return { annotationsBySideLine: bySide, annotationsByLine: byLine };
  }, [annotations]);

  const getLineAnnotations = useCallback(
    (side, lineNumber) => {
      if (lineNumber == null) return [];
      const exact = annotationsBySideLine.get(`${side}:${lineNumber}`);
      if (exact && exact.length > 0) return exact;
      return [];
    },
    [annotationsBySideLine]
  );

  const openQuickAnnotate = useCallback(
    ({ filePath, lineStart, lineEnd, side, codeExcerpt, anchorEvent }) => {
      if (!onAddAnnotation || !filePath) return;
      let anchorTop = 54;
      let anchorLeft = null;
      const viewerRect = viewerRef.current?.getBoundingClientRect();
      if (anchorEvent?.currentTarget && viewerRect) {
        const rect = anchorEvent.currentTarget.getBoundingClientRect();
        const cardW = 360;
        const cardH = 310;
        anchorTop = clamp(
          rect.bottom - viewerRect.top + 6,
          44,
          Math.max(44, viewerRect.height - cardH - 12)
        );
        anchorLeft = clamp(
          rect.left - viewerRect.left,
          12,
          Math.max(12, viewerRect.width - cardW - 16)
        );
      }
      setQuickAnnotate({
        filePath,
        lineStart: lineStart ?? null,
        lineEnd: lineEnd ?? lineStart ?? null,
        side: side === 'left' ? 'left' : 'right',
        codeExcerpt: codeExcerpt || '',
        tag: 'fix',
        severity: 'major',
        action: 'auto-fix',
        body: '',
        anchorTop,
        anchorLeft,
      });
      requestAnimationFrame(() => {
        quickAnnotateTextareaRef.current?.focus();
      });
    },
    [onAddAnnotation]
  );

  const showNotice = useCallback((text) => {
    setNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setNotice('');
      noticeTimerRef.current = 0;
    }, 2200);
  }, []);

  useEffect(() => {
    setExpandedIds(new Set());
    setActiveChangeIdx(0);
    setActiveMatchIdx(0);
    setHoveredAction(null);
    setBlameData(null);
    setQuickAnnotate(null);
  }, [diffKey]);

  useEffect(() => {
    if (!showBlame || !diff?.path || diff.binary) return undefined;
    let cancelled = false;
    setBlameLoading(true);
    gitClient
      .fileBlame(diff.path, blameScopeRef || undefined)
      .then((res) => {
        if (!cancelled) setBlameData(res);
      })
      .catch(() => {
        if (!cancelled) {
          setBlameData({
            supported: false,
            path: diff.path,
            lines: [],
            reason: '获取 Git Blame 失败',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setBlameLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showBlame, diff?.path, diff?.binary, blameScopeRef]);

  const blameByLine = useMemo(() => {
    const map = new Map();
    if (!showBlame || !blameData?.supported || !Array.isArray(blameData.lines)) return map;
    for (const entry of blameData.lines) {
      map.set(entry.line, entry);
    }
    return map;
  }, [showBlame, blameData]);

  const formatBlameDate = (unixSec) => {
    const n = Number(unixSec);
    if (!Number.isFinite(n) || n <= 0) return '';
    const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - n));
    if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))}m`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
    if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d`;
    return new Date(n * 1000).toISOString().slice(0, 10);
  };

  useEffect(() => {
    const loaded = loadStoredStates(storageKey);
    stateMapRef.current = loaded;
    undoStackRef.current = [];
    redoStackRef.current = [];
    setStateMap(loaded);
    setUndoStack([]);
    setRedoStack([]);
    setHoveredAction(null);
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey) return;
    saveStoredStates(storageKey, stateMap);
  }, [storageKey, stateMap]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // Compute diff blocks (2-way or 3-way memoized)
  const rawTwoWayBlocks = useMemo(() => {
    if (!diff || diff.binary) return [];
    return computeDiffBlocks(diff.leftText || '', diff.rightText || '', {
      whitespaceMode,
    });
  }, [diff, whitespaceMode]);

  const rawThreeWayBlocks = useMemo(() => {
    if (!diff || diff.binary) return [];
    return computeThreeWayBlocks(
      hasBaseText ? diff.baseText : null,
      diff.leftText || '',
      diff.rightText || '',
      { whitespaceMode }
    );
  }, [diff, hasBaseText, whitespaceMode]);

  const rawBlocks = viewMode === 'three-way' ? rawThreeWayBlocks : rawTwoWayBlocks;

  const stats = useMemo(() => computeDiffStats(rawTwoWayBlocks), [rawTwoWayBlocks]);

  // Assemble full 3-way result from unfolded blocks so line numbers & copy text stay exact
  const assembled = useMemo(
    () => assembleThreeWayResult(rawThreeWayBlocks, stateMap),
    [rawThreeWayBlocks, stateMap]
  );

  const displayBlocks = useMemo(
    () =>
      buildDisplayBlocks(rawBlocks, {
        collapseUnchanged,
        contextLines: 3,
        expandedIds,
      }),
    [rawBlocks, collapseUnchanged, expandedIds]
  );

  const changeBlocks = useMemo(
    () => displayBlocks.filter((b) => b.type !== 'equal' && b.type !== 'fold'),
    [displayBlocks]
  );

  const activeChangeBlock =
    changeBlocks.length > 0
      ? changeBlocks[clamp(activeChangeIdx, 0, changeBlocks.length - 1)]
      : null;

  const openQuickAnnotateForActiveBlock = useCallback(() => {
    if (!onAddAnnotation || !diff?.path) return;
    if (activeChangeBlock) {
      const hasRight = Array.isArray(activeChangeBlock.rightLines) && activeChangeBlock.rightLines.length > 0;
      const side = hasRight ? 'right' : 'left';
      const lines = hasRight ? activeChangeBlock.rightLines : activeChangeBlock.leftLines;
      const lineStart = lines?.[0]?.number ?? null;
      const lineEnd = lines?.[lines.length - 1]?.number ?? lineStart;
      openQuickAnnotate({
        filePath: diff.path,
        lineStart,
        lineEnd,
        side,
        codeExcerpt: buildBlockExcerpt(activeChangeBlock, side),
        anchorEvent: null,
      });
      return;
    }
    openQuickAnnotate({
      filePath: diff.path,
      lineStart: null,
      lineEnd: null,
      side: 'right',
      codeExcerpt: '',
      anchorEvent: null,
    });
  }, [activeChangeBlock, diff?.path, onAddAnnotation, openQuickAnnotate]);

  const submitQuickAnnotate = useCallback(
    (openTriageAfter = false) => {
      if (!quickAnnotate || !onAddAnnotation) return;
      const created = onAddAnnotation({
        filePath: quickAnnotate.filePath,
        lineStart: quickAnnotate.lineStart,
        lineEnd: quickAnnotate.lineEnd,
        side: quickAnnotate.side,
        codeExcerpt: quickAnnotate.codeExcerpt,
        tag: quickAnnotate.tag,
        severity: quickAnnotate.severity,
        action: quickAnnotate.action,
        body: quickAnnotate.body.trim(),
      });
      setQuickAnnotate(null);
      if (openTriageAfter) {
        onOpenTriage?.(created?.id || null);
      } else {
        showNotice('已添加到 Codex Triage 队列');
      }
    },
    [onAddAnnotation, onOpenTriage, quickAnnotate, showNotice]
  );

  const intralineMap = useMemo(
    () => buildIntralineMap(displayBlocks, showIntraline),
    [displayBlocks, showIntraline]
  );

  const matches = useMemo(() => {
    if (!findOpen || !findQuery) return [];
    return findDiffMatches(displayBlocks, findQuery, { caseSensitive });
  }, [displayBlocks, findOpen, findQuery, caseSensitive]);

  const matchesByLine = useMemo(() => groupMatchesByLine(matches), [matches]);

  useEffect(() => {
    if (matches.length === 0) {
      setActiveMatchIdx(0);
    } else if (activeMatchIdx >= matches.length) {
      setActiveMatchIdx(0);
    }
  }, [matches.length, activeMatchIdx]);

  const activeMatch =
    matches.length > 0 ? matches[clamp(activeMatchIdx, 0, matches.length - 1)] : null;

  // Bind block element refs cleanly
  const setBlockRef = useCallback((mapRef, id) => {
    return (el) => {
      if (el) mapRef.current.set(id, el);
      else mapRef.current.delete(id);
    };
  }, []);

  // State mutation helpers with StrictMode-safe undo/redo
  const commitStateMap = useCallback((updater) => {
    const prev = stateMapRef.current;
    const next = typeof updater === 'function' ? updater(prev) : updater;
    if (stateMapsEqual(prev, next)) return false;
    const nextUndo = [...undoStackRef.current.slice(-49), prev];
    stateMapRef.current = next;
    undoStackRef.current = nextUndo;
    redoStackRef.current = [];
    setStateMap(next);
    setUndoStack(nextUndo);
    setRedoStack([]);
    return true;
  }, []);

  const handleBlockAction = useCallback(
    (block, action, options = {}) => {
      if (!block) return;
      const changed = commitStateMap((prev) => {
        const current = normalizeBlockState(block, prev[block.id]);
        const updated = applyBlockAction(block, current, action, options);
        const initial = createInitialBlockState(block);
        const next = { ...prev };
        if (blockStatesEqual(updated, initial)) {
          delete next[block.id];
        } else {
          next[block.id] = updated;
        }
        return next;
      });
      if (changed) {
        setHoveredAction(null);
        const idx = changeBlocks.findIndex((b) => b.id === block.id);
        if (idx !== -1) setActiveChangeIdx(idx);
        if (action === 'reopen') showNotice('已重新打开变更块');
        else if (action === 'accept-left') showNotice(options.append ? '已追加合并两侧' : '已采用左侧变更');
        else if (action === 'accept-right') showNotice(options.append ? '已追加合并两侧' : '已采用右侧变更');
        else if (action === 'ignore-left') showNotice('已忽略左侧变更');
        else if (action === 'ignore-right') showNotice('已忽略右侧变更');
      }
    },
    [commitStateMap, changeBlocks, showNotice]
  );

  // IDEA Magic Merge toolbar actions (leaves true conflicts untouched!)
  const handleApplyNonConflicting = useCallback(
    (side) => {
      const changed = commitStateMap((prev) =>
        applyNonConflicting(rawThreeWayBlocks, prev, side)
      );
      setHoveredAction(null);
      if (changed) {
        if (side === 'left') showNotice('已应用非冲突左侧变更');
        else if (side === 'right') showNotice('已应用非冲突右侧变更');
        else showNotice('已应用全部非冲突变更');
      } else {
        showNotice('无待应用的非冲突变更');
      }
    },
    [commitStateMap, rawThreeWayBlocks, showNotice]
  );

  // Footer Accept All Left / Right (resolves ALL blocks, including conflicts)
  const handleAcceptAll = useCallback(
    (side) => {
      const changed = commitStateMap(() => {
        const next = {};
        for (const b of rawThreeWayBlocks) {
          if (b.type === 'equal') continue;
          const initial = createInitialBlockState(b);
          let updated;
          if (side === 'left') {
            if (b.type === 'conflict') {
              updated = { leftState: 'accepted', rightState: 'ignored', order: ['left'] };
            } else if (b.type === 'left-change') {
              updated = applyBlockAction(b, initial, 'accept-left');
            } else {
              // 2-rev & right-change: keep Base/Left by ignoring Right
              updated = applyBlockAction(b, initial, 'ignore-right');
            }
          } else {
            if (b.type === 'conflict') {
              updated = { leftState: 'ignored', rightState: 'accepted', order: ['right'] };
            } else if (b.type === 'left-change') {
              updated = applyBlockAction(b, initial, 'ignore-left');
            } else {
              // 2-rev & right-change: accept Right
              updated = applyBlockAction(b, initial, 'accept-right');
            }
          }
          if (!blockStatesEqual(updated, initial)) {
            next[b.id] = updated;
          }
        }
        return next;
      });
      setHoveredAction(null);
      if (changed) {
        showNotice(side === 'left' ? '已全部采用左侧版本' : '已全部采用右侧版本');
      }
    },
    [commitStateMap, rawThreeWayBlocks, showNotice]
  );

  const handleResetDecisions = useCallback(() => {
    const changed = commitStateMap({});
    setHoveredAction(null);
    if (changed) showNotice('已重置全部选择');
  }, [commitStateMap, showNotice]);

  const handleUndo = useCallback(() => {
    const prevUndo = undoStackRef.current;
    if (prevUndo.length === 0) return;
    const cur = stateMapRef.current;
    const target = prevUndo[prevUndo.length - 1];
    const nextUndo = prevUndo.slice(0, -1);
    const nextRedo = [...redoStackRef.current.slice(-49), cur];
    stateMapRef.current = target;
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setStateMap(target);
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    setHoveredAction(null);
    showNotice('已撤销上一步');
  }, [showNotice]);

  const handleRedo = useCallback(() => {
    const prevRedo = redoStackRef.current;
    if (prevRedo.length === 0) return;
    const cur = stateMapRef.current;
    const target = prevRedo[prevRedo.length - 1];
    const nextRedo = prevRedo.slice(0, -1);
    const nextUndo = [...undoStackRef.current.slice(-49), cur];
    stateMapRef.current = target;
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setStateMap(target);
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    setHoveredAction(null);
    showNotice('已重做');
  }, [showNotice]);

  const handleCopyResult = useCallback(async () => {
    const ok = await copyTextToClipboard(assembled.resultText);
    if (ok) {
      setCopiedFeedback(true);
      showNotice('已复制最终版本 ✓');
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedFeedback(false);
        copyTimerRef.current = 0;
      }, 1800);
    }
  }, [assembled.resultText, showNotice]);

  // Measure SVG Gutter Bridge polygons, arrow overlay positions & Overview Ruler markers
  const measureGeometry = useCallback(() => {
    if (!diff || diff.binary) {
      setBridgeShapes([]);
      setLeftBridgeShapes([]);
      setRightBridgeShapes([]);
      setRulerMarkers([]);
      setAnnotationRulerMarkers([]);
      return;
    }

    const computeAnnMarkers = (paneEl, fallbackTotalLines) => {
      if (!paneEl || !Array.isArray(annotations) || annotations.length === 0) {
        return [];
      }
      const total = Math.max(1, paneEl.scrollHeight);
      const out = [];
      for (const ann of annotations) {
        if (!ann || ann.lineStart == null) continue;
        const ln = Math.max(1, Number(ann.lineStart));
        const el = paneEl.querySelector(`[data-line-number="${ln}"]`);
        let topPct = 0;
        if (el) {
          topPct = (el.offsetTop / total) * 100;
        } else if (fallbackTotalLines > 0) {
          topPct = ((ln - 1) / fallbackTotalLines) * 100;
        } else {
          continue;
        }
        const tagMeta = getTagMeta(ann.tag);
        const sevMeta = getSeverityMeta(ann.severity);
        out.push({
          id: ann.id,
          severity: ann.severity || 'major',
          tag: ann.tag || 'fix',
          status: ann.status || 'open',
          top: clamp(topPct, 0, 99),
          title: `[${tagMeta.label}/${sevMeta.label}] L${ln}: ${ann.body || ''}`,
        });
      }
      return out;
    };

    if (viewMode === 'three-way') {
      const lBridge = leftBridgeRef.current;
      const rBridge = rightBridgeRef.current;
      const lPane = leftPaneRef.current;
      const mPane = middlePaneRef.current;
      const rPane = rightPaneRef.current;

      if (lBridge && lPane && mPane) {
        const bRect = lBridge.getBoundingClientRect();
        const bHeight = bRect.height;
        const shapes = [];

        for (const block of changeBlocks) {
          const lEl = leftBlockRefs.current.get(block.id);
          const mEl = middleBlockRefs.current.get(block.id);
          if (!lEl || !mEl) continue;

          const meta = assembled.byId[block.id];
          const initial = createInitialBlockState(block);
          const leftState = meta ? meta.leftState : initial.leftState;
          const rightState = meta ? meta.rightState : initial.rightState;
          // Only draw funnels on sides that actually participate (keeps normal 2-rev Left bridge calm)
          if (leftState === 'none') continue;

          const lRect = lEl.getBoundingClientRect();
          const mRect = mEl.getBoundingClientRect();
          const resolved = Boolean(meta && meta.resolved);
          const isPartiallyResolved = Boolean(meta && meta.isPartiallyResolved);
          const isPending = Boolean(meta && meta.isPending);
          const kind = semanticBridgeKind(block);

          const yL1 = lRect.top - bRect.top;
          const yL2 = lRect.bottom - bRect.top;
          const yM1 = mRect.top - bRect.top;
          const yM2 = mRect.bottom - bRect.top;

          const leftIsEmpty = block.leftLines.length === 0;
          const midIsCollapsed = yM2 - yM1 < 2;

          const bounds = normalizeBridgeBounds(
            yL1,
            yL2,
            yM1,
            yM2,
            leftIsEmpty,
            midIsCollapsed,
            bHeight
          );
          if (!bounds) continue;

          const poly = buildBridgePolygon(
            bounds.yA1,
            bounds.yA2,
            bounds.yB1,
            bounds.yB2,
            BRIDGE_WIDTH_3WAY,
            BRIDGE_MID_3WAY
          );

          const isAcceptedLeft = leftState === 'accepted';
          const isDimmed =
            leftState === 'ignored' || (resolved && !isAcceptedLeft);

          shapes.push({
            id: block.id,
            block,
            kind,
            leftState,
            rightState,
            resolved,
            isPending,
            isPartiallyResolved,
            isDimmed,
            ...poly,
          });
        }
        setLeftBridgeShapes(shapes);
      } else {
        setLeftBridgeShapes([]);
      }

      if (rBridge && mPane && rPane) {
        const bRect = rBridge.getBoundingClientRect();
        const bHeight = bRect.height;
        const shapes = [];

        for (const block of changeBlocks) {
          const mEl = middleBlockRefs.current.get(block.id);
          const rEl = rightBlockRefs.current.get(block.id);
          if (!mEl || !rEl) continue;

          const meta = assembled.byId[block.id];
          const initial = createInitialBlockState(block);
          const leftState = meta ? meta.leftState : initial.leftState;
          const rightState = meta ? meta.rightState : initial.rightState;
          // Only draw funnels on sides that actually participate
          if (rightState === 'none') continue;

          const mRect = mEl.getBoundingClientRect();
          const rRect = rEl.getBoundingClientRect();
          const resolved = Boolean(meta && meta.resolved);
          const isPartiallyResolved = Boolean(meta && meta.isPartiallyResolved);
          const isPending = Boolean(meta && meta.isPending);
          const kind = semanticBridgeKind(block);

          const yM1 = mRect.top - bRect.top;
          const yM2 = mRect.bottom - bRect.top;
          const yR1 = rRect.top - bRect.top;
          const yR2 = rRect.bottom - bRect.top;

          const rightIsEmpty = block.rightLines.length === 0;
          const midIsCollapsed = yM2 - yM1 < 2;

          const bounds = normalizeBridgeBounds(
            yM1,
            yM2,
            yR1,
            yR2,
            midIsCollapsed,
            rightIsEmpty,
            bHeight
          );
          if (!bounds) continue;

          const poly = buildBridgePolygon(
            bounds.yA1,
            bounds.yA2,
            bounds.yB1,
            bounds.yB2,
            BRIDGE_WIDTH_3WAY,
            BRIDGE_MID_3WAY
          );

          const isAcceptedRight = rightState === 'accepted';
          const isDimmed =
            rightState === 'ignored' || (resolved && !isAcceptedRight);

          shapes.push({
            id: block.id,
            block,
            kind,
            leftState,
            rightState,
            resolved,
            isPending,
            isPartiallyResolved,
            isDimmed,
            ...poly,
          });
        }
        setRightBridgeShapes(shapes);
      } else {
        setRightBridgeShapes([]);
      }

      setBridgeShapes([]);

      // Overview ruler tracks Middle Result proportions
      const refPane = middlePaneRef.current;
      if (refPane) {
        const total = Math.max(1, refPane.scrollHeight);
        const markers = [];
        for (const block of changeBlocks) {
          const el = middleBlockRefs.current.get(block.id);
          if (!el) continue;
          const meta = assembled.byId[block.id];
          const topPct = (el.offsetTop / total) * 100;
          const heightPct = Math.max(0.6, (Math.max(4, el.offsetHeight) / total) * 100);
          const kind = semanticBridgeKind(block);
          markers.push({
            id: block.id,
            type: kind,
            resolved: Boolean(meta && meta.resolved),
            isOverridden: Boolean(meta && meta.isOverridden),
            top: clamp(topPct, 0, 99.4),
            height: clamp(heightPct, 0.6, 100 - clamp(topPct, 0, 99.4)),
          });
        }
        setRulerMarkers(markers);
        setAnnotationRulerMarkers(
          computeAnnMarkers(
            rightPaneRef.current || refPane,
            assembled.totalResultLines || 0
          )
        );
        setViewportThumb({
          top: (refPane.scrollTop / total) * 100,
          height: clamp((refPane.clientHeight / total) * 100, 4, 100),
        });
      }
      return;
    }

    setLeftBridgeShapes([]);
    setRightBridgeShapes([]);

    if (viewMode === 'side-by-side') {
      const bridgeEl = bridgeRef.current;
      const rightPane = rightPaneRef.current;
      const leftPane = leftPaneRef.current;

      if (bridgeEl && leftPane && rightPane) {
        const bRect = bridgeEl.getBoundingClientRect();
        const bHeight = bRect.height;
        const shapes = [];

        for (const block of changeBlocks) {
          const lEl = leftBlockRefs.current.get(block.id);
          const rEl = rightBlockRefs.current.get(block.id);
          if (!lEl || !rEl) continue;

          const lRect = lEl.getBoundingClientRect();
          const rRect = rEl.getBoundingClientRect();

          const yL1 = lRect.top - bRect.top;
          const yL2 = lRect.bottom - bRect.top;
          const yR1 = rRect.top - bRect.top;
          const yR2 = rRect.bottom - bRect.top;

          const bounds = normalizeBridgeBounds(
            yL1,
            yL2,
            yR1,
            yR2,
            block.type === 'insert',
            block.type === 'delete',
            bHeight
          );
          if (!bounds) continue;

          const poly = buildBridgePolygon(
            bounds.yA1,
            bounds.yA2,
            bounds.yB1,
            bounds.yB2,
            BRIDGE_WIDTH_2WAY,
            BRIDGE_MID_2WAY
          );

          shapes.push({
            id: block.id,
            type: semanticBridgeKind(block),
            ...poly,
          });
        }
        setBridgeShapes(shapes);
      }

      const refPane = rightPaneRef.current;
      if (refPane) {
        const total = Math.max(1, refPane.scrollHeight);
        const markers = [];
        for (const block of changeBlocks) {
          const el = rightBlockRefs.current.get(block.id);
          if (!el) continue;
          const topPct = (el.offsetTop / total) * 100;
          const heightPct = Math.max(0.6, (Math.max(4, el.offsetHeight) / total) * 100);
          markers.push({
            id: block.id,
            type: semanticBridgeKind(block),
            resolved: false,
            isOverridden: false,
            top: clamp(topPct, 0, 99.4),
            height: clamp(heightPct, 0.6, 100 - clamp(topPct, 0, 99.4)),
          });
        }
        setRulerMarkers(markers);
        setAnnotationRulerMarkers(computeAnnMarkers(refPane, 0));
        setViewportThumb({
          top: (refPane.scrollTop / total) * 100,
          height: clamp((refPane.clientHeight / total) * 100, 4, 100),
        });
      }
    } else {
      setBridgeShapes([]);
      const pane = unifiedPaneRef.current;
      if (pane) {
        const total = Math.max(1, pane.scrollHeight);
        const markers = [];
        for (const block of changeBlocks) {
          const el = unifiedBlockRefs.current.get(block.id);
          if (!el) continue;
          const topPct = (el.offsetTop / total) * 100;
          const heightPct = Math.max(0.6, (Math.max(4, el.offsetHeight) / total) * 100);
          markers.push({
            id: block.id,
            type: semanticBridgeKind(block),
            resolved: false,
            isOverridden: false,
            top: clamp(topPct, 0, 99.4),
            height: clamp(heightPct, 0.6, 100 - clamp(topPct, 0, 99.4)),
          });
        }
        setRulerMarkers(markers);
        setAnnotationRulerMarkers(computeAnnMarkers(pane, 0));
        setViewportThumb({
          top: (pane.scrollTop / total) * 100,
          height: clamp((pane.clientHeight / total) * 100, 4, 100),
        });
      }
    }
  }, [diff, viewMode, changeBlocks, assembled.byId, assembled.totalResultLines, annotations]);

  const scheduleMeasure = useCallback(() => {
    if (measureRafRef.current) return;
    measureRafRef.current = requestAnimationFrame(() => {
      measureRafRef.current = 0;
      measureGeometry();
    });
  }, [measureGeometry]);

  const handleThreeWayScroll = useCallback(
    (sourceSide) => {
      if (syncSourceRef.current && syncSourceRef.current !== sourceSide) {
        return;
      }
      const paneMap = {
        left: { pane: leftPaneRef.current, blocks: leftBlockRefs.current },
        middle: { pane: middlePaneRef.current, blocks: middleBlockRefs.current },
        right: { pane: rightPaneRef.current, blocks: rightBlockRefs.current },
      };
      const source = paneMap[sourceSide];
      if (source && source.pane) {
        syncSourceRef.current = sourceSide;
        const anchor = findScrollAnchor(source.pane, source.blocks, displayBlocks);
        for (const [side, target] of Object.entries(paneMap)) {
          if (side === sourceSide || !target.pane) continue;
          applyScrollAnchor(target.pane, target.blocks, anchor);
          if (Math.abs(target.pane.scrollLeft - source.pane.scrollLeft) > 1) {
            target.pane.scrollLeft = source.pane.scrollLeft;
          }
        }
        if (syncRafRef.current) cancelAnimationFrame(syncRafRef.current);
        syncRafRef.current = requestAnimationFrame(() => {
          syncSourceRef.current = null;
          syncRafRef.current = 0;
        });
      }
      scheduleMeasure();
    },
    [displayBlocks, scheduleMeasure]
  );

  const handleSideScroll = useCallback(
    (sourceSide) => {
      if (syncSourceRef.current && syncSourceRef.current !== sourceSide) {
        return;
      }
      const sourcePane =
        sourceSide === 'left' ? leftPaneRef.current : rightPaneRef.current;
      const targetPane =
        sourceSide === 'left' ? rightPaneRef.current : leftPaneRef.current;
      const sourceMap =
        sourceSide === 'left' ? leftBlockRefs.current : rightBlockRefs.current;
      const targetMap =
        sourceSide === 'left' ? rightBlockRefs.current : leftBlockRefs.current;

      if (sourcePane && targetPane) {
        syncSourceRef.current = sourceSide;
        const anchor = findScrollAnchor(sourcePane, sourceMap, displayBlocks);
        applyScrollAnchor(targetPane, targetMap, anchor);
        if (Math.abs(targetPane.scrollLeft - sourcePane.scrollLeft) > 1) {
          targetPane.scrollLeft = sourcePane.scrollLeft;
        }
        if (syncRafRef.current) cancelAnimationFrame(syncRafRef.current);
        syncRafRef.current = requestAnimationFrame(() => {
          syncSourceRef.current = null;
          syncRafRef.current = 0;
        });
      }
      scheduleMeasure();
    },
    [displayBlocks, scheduleMeasure]
  );

  useLayoutEffect(() => {
    measureGeometry();
  }, [
    measureGeometry,
    displayBlocks,
    assembled,
    stateMap,
    viewMode,
    wrapLines,
    showLineNumbers,
    showIntraline,
    showWhitespace,
    findOpen,
    diffKey,
  ]);

  useEffect(() => {
    const nodes = [
      viewerRef.current,
      leftPaneRef.current,
      middlePaneRef.current,
      rightPaneRef.current,
      unifiedPaneRef.current,
    ].filter(Boolean);

    if (typeof ResizeObserver === 'undefined' || nodes.length === 0) return undefined;
    const ro = new ResizeObserver(() => scheduleMeasure());
    for (const n of nodes) ro.observe(n);
    return () => ro.disconnect();
  }, [scheduleMeasure, viewMode, diffKey]);

  useEffect(() => {
    return () => {
      if (syncRafRef.current) cancelAnimationFrame(syncRafRef.current);
      if (measureRafRef.current) cancelAnimationFrame(measureRafRef.current);
    };
  }, []);

  const scrollToChangeBlock = useCallback(
    (blockId) => {
      const idx = changeBlocks.findIndex((b) => b.id === blockId);
      if (idx !== -1) setActiveChangeIdx(idx);

      if (viewMode === 'three-way') {
        const panes = [
          [leftPaneRef.current, leftBlockRefs.current.get(blockId)],
          [middlePaneRef.current, middleBlockRefs.current.get(blockId)],
          [rightPaneRef.current, rightBlockRefs.current.get(blockId)],
        ];
        syncSourceRef.current = 'jump';
        for (const [pane, el] of panes) {
          if (pane && el) {
            const target = Math.max(0, el.offsetTop - Math.floor(pane.clientHeight * 0.25));
            pane.scrollTop = target;
            pane.scrollLeft = 0;
          }
        }
        if (syncRafRef.current) cancelAnimationFrame(syncRafRef.current);
        syncRafRef.current = requestAnimationFrame(() => {
          syncSourceRef.current = null;
          syncRafRef.current = 0;
        });
      } else if (viewMode === 'side-by-side') {
        const lPane = leftPaneRef.current;
        const rPane = rightPaneRef.current;
        const lEl = leftBlockRefs.current.get(blockId);
        const rEl = rightBlockRefs.current.get(blockId);
        if (lPane && lEl) {
          lPane.scrollTop = Math.max(0, lEl.offsetTop - Math.floor(lPane.clientHeight * 0.25));
          lPane.scrollLeft = 0;
        }
        if (rPane && rEl) {
          rPane.scrollTop = Math.max(0, rEl.offsetTop - Math.floor(rPane.clientHeight * 0.25));
          rPane.scrollLeft = 0;
        }
      } else {
        const uPane = unifiedPaneRef.current;
        const uEl = unifiedBlockRefs.current.get(blockId);
        if (uPane && uEl) {
          uPane.scrollTop = Math.max(0, uEl.offsetTop - Math.floor(uPane.clientHeight * 0.25));
          uPane.scrollLeft = 0;
        }
      }
      scheduleMeasure();
    },
    [changeBlocks, viewMode, scheduleMeasure]
  );

  const jumpChange = useCallback(
    (delta) => {
      if (changeBlocks.length === 0) return;
      const nextIdx =
        (activeChangeIdx + delta + changeBlocks.length) % changeBlocks.length;
      const target = changeBlocks[nextIdx];
      if (target) scrollToChangeBlock(target.id);
    },
    [changeBlocks, activeChangeIdx, scrollToChangeBlock]
  );

  const handleExpandFold = useCallback((foldId) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      next.add(foldId);
      return next;
    });
  }, []);

  const handleToggleCollapse = useCallback(() => {
    setCollapseUnchanged((prev) => {
      if (!prev) setExpandedIds(new Set());
      return !prev;
    });
  }, []);

  const scrollToMatch = useCallback(
    (match) => {
      if (!match) return;
      const selector = `[data-match-id="${CSS.escape ? CSS.escape(match.id) : match.id}"]`;
      const container =
        viewMode === 'unified'
          ? unifiedPaneRef.current
          : match.side === 'left'
            ? leftPaneRef.current
            : rightPaneRef.current;
      if (!container) return;
      const el = container.querySelector(selector);
      if (el) {
        const cRect = container.getBoundingClientRect();
        const eRect = el.getBoundingClientRect();
        const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
        container.scrollTop = clamp(
          container.scrollTop + (eRect.top - cRect.top) - container.clientHeight * 0.45,
          0,
          maxTop
        );

        const gutterReserve = showLineNumbers
          ? viewMode === 'three-way'
            ? match.side === 'left'
              ? 16
              : 76
            : match.side === 'right'
              ? 76
              : 92
          : 16;
        const visLeft = cRect.left + gutterReserve;
        const visRight = cRect.right - 24;
        const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth);
        if (eRect.left < visLeft || eRect.right > visRight) {
          container.scrollLeft = clamp(
            container.scrollLeft + (eRect.left - cRect.left) - gutterReserve - 24,
            0,
            maxLeft
          );
        }

        if (viewMode === 'three-way') {
          handleThreeWayScroll(match.side);
        } else if (viewMode === 'side-by-side') {
          handleSideScroll(match.side);
        } else {
          scheduleMeasure();
        }
      }
    },
    [viewMode, showLineNumbers, handleThreeWayScroll, handleSideScroll, scheduleMeasure]
  );

  const jumpMatch = useCallback(
    (delta) => {
      if (matches.length === 0) return;
      const nextIdx = (activeMatchIdx + delta + matches.length) % matches.length;
      setActiveMatchIdx(nextIdx);
      requestAnimationFrame(() => scrollToMatch(matches[nextIdx]));
    },
    [matches, activeMatchIdx, scrollToMatch]
  );

  const openFind = useCallback(() => {
    setFindOpen(true);
    requestAnimationFrame(() => {
      if (findInputRef.current) {
        findInputRef.current.focus();
        findInputRef.current.select();
      }
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && quickAnnotate) {
        e.preventDefault();
        setQuickAnnotate(null);
        return;
      }

      if (e.key === 'Escape' && findOpen) {
        e.preventDefault();
        setFindOpen(false);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openFind();
        return;
      }

      if (isEditableTarget(e.target)) return;

      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'c' &&
        onAddAnnotation &&
        diff &&
        !diff.binary
      ) {
        e.preventDefault();
        openQuickAnnotateForActiveBlock();
        return;
      }

      if (
        viewMode === 'three-way' &&
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'z'
      ) {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if (e.key === 'F7') {
        e.preventDefault();
        jumpChange(e.shiftKey ? -1 : 1);
      } else if (e.altKey && e.key === 'ArrowDown') {
        e.preventDefault();
        jumpChange(1);
      } else if (e.altKey && e.key === 'ArrowUp') {
        e.preventDefault();
        jumpChange(-1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    findOpen,
    quickAnnotate,
    viewMode,
    jumpChange,
    openFind,
    handleUndo,
    handleRedo,
    onAddAnnotation,
    diff,
    openQuickAnnotateForActiveBlock,
  ]);

  const handleRulerClick = useCallback(
    (e) => {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratio = clamp((e.clientY - rect.top) / rect.height, 0, 1);

      if (viewMode === 'three-way') {
        const pane = middlePaneRef.current;
        if (!pane) return;
        const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
        pane.scrollTop = clamp(
          ratio * pane.scrollHeight - pane.clientHeight / 2,
          0,
          maxScroll
        );
        handleThreeWayScroll('middle');
      } else if (viewMode === 'side-by-side') {
        const pane = rightPaneRef.current;
        if (!pane) return;
        const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
        pane.scrollTop = clamp(
          ratio * pane.scrollHeight - pane.clientHeight / 2,
          0,
          maxScroll
        );
        handleSideScroll('right');
      } else {
        const pane = unifiedPaneRef.current;
        if (!pane) return;
        const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
        pane.scrollTop = clamp(
          ratio * pane.scrollHeight - pane.clientHeight / 2,
          0,
          maxScroll
        );
        scheduleMeasure();
      }
    },
    [viewMode, handleThreeWayScroll, handleSideScroll, scheduleMeasure]
  );

  // Render borderless inline gutter controls (`× »` on Left, `« ×` on Right, `↺` when resolved, `»`/`«` in 2-way)
  const renderGutterControls = (block, side, meta, initial) => {
    if (block.type === 'equal') return null;

    if (viewMode === 'side-by-side') {
      const isLeft = side === 'left';
      return (
        <button
          type="button"
          className="diff-gutter-action diff-gutter-chevron diff-gutter-nav"
          data-block-id={block.id}
          aria-label={isLeft ? '定位此变更' : '定位此变更'}
          title="定位此变更"
          onClick={(e) => {
            e.stopPropagation();
            scrollToChangeBlock(block.id);
          }}
        >
          {isLeft ? '»' : '«'}
        </button>
      );
    }

    const sideState = meta
      ? side === 'left'
        ? meta.leftState
        : meta.rightState
      : side === 'left'
        ? initial.leftState
        : initial.rightState;
    const resolved = Boolean(meta && meta.resolved);
    const isPartiallyResolved = Boolean(meta && meta.isPartiallyResolved);
    const kind = semanticBridgeKind(block);
    const isAppendMode = isPartiallyResolved && kind === 'conflict';
    const isAcceptHovered = Boolean(
      hoveredAction &&
        hoveredAction.blockId === block.id &&
        hoveredAction.side === side &&
        hoveredAction.kind === 'accept'
    );

    if (sideState === 'pending') {
      const isTwoRev =
        block.type === 'modify' || block.type === 'insert' || block.type === 'delete';
      if (side === 'left') {
        const ignoreTitle = isTwoRev
          ? block.type === 'delete'
            ? '确认删除左侧内容 ×'
            : '忽略左侧（改用右侧）×'
          : '忽略左侧 ×';
        const acceptTitle = isAppendMode
          ? '将追加到该范围 (+»)'
          : isTwoRev
            ? block.type === 'delete'
              ? '保留左侧被删内容 »'
              : '采用左侧（保留旧版）» (Shift+点击追加两侧)'
            : '采用左侧 » (Shift+点击追加两侧)';
        return (
          <>
            <button
              type="button"
              className="diff-gutter-action diff-gutter-ignore"
              data-block-id={block.id}
              data-action="ignore-left"
              aria-label="忽略左侧变更"
              title={ignoreTitle}
              onMouseEnter={() =>
                setHoveredAction({ blockId: block.id, side: 'left', kind: 'ignore' })
              }
              onMouseLeave={() => setHoveredAction(null)}
              onFocus={() =>
                setHoveredAction({ blockId: block.id, side: 'left', kind: 'ignore' })
              }
              onBlur={() => setHoveredAction(null)}
              onClick={(e) => {
                e.stopPropagation();
                handleBlockAction(block, 'ignore-left');
              }}
            >
              ×
            </button>
            <button
              type="button"
              className={[
                'diff-gutter-action',
                'diff-gutter-chevron',
                kind === 'conflict' ? 'is-conflict' : '',
                isAppendMode ? 'is-append' : '',
                isAcceptHovered ? 'is-preview' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-block-id={block.id}
              data-action="accept-left"
              aria-label={isAppendMode ? '将左侧追加到该范围' : '采用左侧变更'}
              title={acceptTitle}
              onMouseEnter={() =>
                setHoveredAction({ blockId: block.id, side: 'left', kind: 'accept' })
              }
              onMouseLeave={() => setHoveredAction(null)}
              onFocus={() =>
                setHoveredAction({ blockId: block.id, side: 'left', kind: 'accept' })
              }
              onBlur={() => setHoveredAction(null)}
              onClick={(e) => {
                e.stopPropagation();
                handleBlockAction(block, 'accept-left', {
                  append: e.shiftKey,
                });
              }}
            >
              {isAppendMode ? '+»' : '»'}
            </button>
          </>
        );
      }

      const rightAcceptTitle = isAppendMode
        ? '将追加到该范围 (+«)'
        : isTwoRev
          ? block.type === 'delete'
            ? '确认删除（采用右侧）«'
            : '采用右侧（应用新版）« (Shift+点击追加两侧)'
          : '采用右侧 « (Shift+点击追加两侧)';
      const rightIgnoreTitle = isTwoRev
        ? block.type === 'insert'
          ? '忽略右侧新增 ×'
          : block.type === 'delete'
            ? '取消删除（保留左侧）×'
            : '忽略右侧（保留左侧）×'
        : '忽略右侧 ×';

      return (
        <>
          <button
            type="button"
            className={[
              'diff-gutter-action',
              'diff-gutter-chevron',
              kind === 'conflict' ? 'is-conflict' : '',
              isAppendMode ? 'is-append' : '',
              isAcceptHovered ? 'is-preview' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-block-id={block.id}
            data-action="accept-right"
            aria-label={isAppendMode ? '将右侧追加到该范围' : '采用右侧变更'}
            title={rightAcceptTitle}
            onMouseEnter={() =>
              setHoveredAction({ blockId: block.id, side: 'right', kind: 'accept' })
            }
            onMouseLeave={() => setHoveredAction(null)}
            onFocus={() =>
              setHoveredAction({ blockId: block.id, side: 'right', kind: 'accept' })
            }
            onBlur={() => setHoveredAction(null)}
            onClick={(e) => {
              e.stopPropagation();
              handleBlockAction(block, 'accept-right', {
                append: e.shiftKey,
              });
            }}
          >
            {isAppendMode ? '+«' : '«'}
          </button>
          <button
            type="button"
            className="diff-gutter-action diff-gutter-ignore"
            data-block-id={block.id}
            data-action="ignore-right"
            aria-label="忽略右侧变更"
            title={rightIgnoreTitle}
            onMouseEnter={() =>
              setHoveredAction({ blockId: block.id, side: 'right', kind: 'ignore' })
            }
            onMouseLeave={() => setHoveredAction(null)}
            onFocus={() =>
              setHoveredAction({ blockId: block.id, side: 'right', kind: 'ignore' })
            }
            onBlur={() => setHoveredAction(null)}
            onClick={(e) => {
              e.stopPropagation();
              handleBlockAction(block, 'ignore-right');
            }}
          >
            ×
          </button>
        </>
      );
    }

    const initialSideState = side === 'left' ? initial.leftState : initial.rightState;
    const sideLines = side === 'left' ? block.leftLines : block.rightLines;
    const otherInitial = side === 'left' ? initial.rightState : initial.leftState;
    const showReopen =
      resolved &&
      initialSideState === 'pending' &&
      (sideLines.length > 0 || otherInitial === 'none');

    if (showReopen) {
      return (
        <button
          type="button"
          className="diff-gutter-action diff-gutter-reopen"
          data-block-id={block.id}
          data-action="reopen"
          aria-label="撤销此块选择，重新决定"
          title="撤销此块选择，重新决定"
          onClick={(e) => {
            e.stopPropagation();
            handleBlockAction(block, 'reopen');
          }}
        >
          ↺
        </button>
      );
    }

    return null;
  };

  // Render helper for a single line in side-by-side / 3-column left & right panes
  // with mirrored inner gutters facing the 28px continuous SVG bridge
  const renderSideLine = (block, side, line, idx) => {
    const isChange = block.type !== 'equal';
    const sideKey = side === 'left' ? 'L' : 'R';
    const hasPairedIntra =
      block.type === 'modify' ||
      block.type === 'left-change' ||
      block.type === 'right-change' ||
      block.type === 'conflict';
    const intraSegs =
      showIntraline && hasPairedIntra
        ? intralineMap.get(`${block.id}:${sideKey}:${idx}`) || null
        : null;
    const lineKey = `${block.id}:${side}:${line.number}`;
    const lineMatches = matchesByLine.get(lineKey) || null;
    const hasMatch = Boolean(lineMatches && lineMatches.length > 0);
    const hasActiveMatch = Boolean(
      hasMatch && activeMatch && lineMatches.some((m) => m.id === activeMatch.id)
    );

    const meta = viewMode === 'three-way' ? assembled.byId[block.id] : null;
    const initial = viewMode === 'three-way' ? createInitialBlockState(block) : null;
    const sideParticipates =
      viewMode !== 'three-way' ||
      (initial &&
        (side === 'left' ? initial.leftState : initial.rightState) !== 'none');
    const visualKind =
      block.type === 'equal' || !sideParticipates
        ? 'equal'
        : semanticBridgeKind(block);
    const isResolved = Boolean(meta && meta.resolved);
    const isFirstLine = idx === 0;
    const controls =
      isChange && isFirstLine
        ? renderGutterControls(block, side, meta, initial)
        : null;

    const lineClasses = [
      'diff-line',
      `diff-line-${visualKind}`,
      isResolved ? 'is-resolved' : '',
      wrapLines ? 'is-wrap' : '',
      hasMatch ? 'is-search-match' : '',
      hasActiveMatch ? 'is-active-match' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const codeNode = (
      <div className="diff-code">
        {renderLineContent(line.rawText, {
          language,
          intralineSegments: isChange && sideParticipates ? intraSegs : null,
          intralineClass: semanticIntralineClass(block),
          lineMatches,
          activeMatchId: activeMatch ? activeMatch.id : null,
          showWhitespace,
        })}
      </div>
    );

    const blameEntry = showBlame && side === 'right' ? blameByLine.get(line.number) : null;
    const prevBlameEntry = showBlame && side === 'right' ? blameByLine.get(line.number - 1) : null;
    const isBlameRunStart = Boolean(
      blameEntry && (!prevBlameEntry || prevBlameEntry.hash !== blameEntry.hash)
    );
    const blameNode =
      showBlame && side === 'right' ? (
        blameEntry && isBlameRunStart ? (
          <Popover.Root>
            <Popover.Trigger
              render={
                <button
                  type="button"
                  className="diff-blame-chip"
                  title={`${blameEntry.shortHash} · ${blameEntry.author}: ${blameEntry.summary}`}
                  onClick={(e) => e.stopPropagation()}
                >
                  {blameEntry.author} {formatBlameDate(blameEntry.authorTime)}
                </button>
              }
            />
            <Popover.Content side="bottom" align="start" sideOffset={4}>
              <div className="diff-blame-popover">
                <div className="diff-blame-summary">{blameEntry.summary || '(无提交说明)'}</div>
                <div className="diff-blame-meta">
                  <span>{blameEntry.shortHash}</span>
                  <span>{blameEntry.author}</span>
                  <span>{formatBlameDate(blameEntry.authorTime) || '本地改动'}</span>
                </div>
                {!blameEntry.uncommitted && onJumpToCommit ? (
                  <Button
                    size="xs"
                    variant="primary"
                    onClick={() => onJumpToCommit(blameEntry.hash, diff?.path)}
                  >
                    查看此提交 Diff
                  </Button>
                ) : null}
              </div>
            </Popover.Content>
          </Popover.Root>
        ) : (
          <span className="diff-blame-chip is-empty" aria-hidden="true" />
        )
      ) : null;

    const showGutter = showLineNumbers || controls != null || Boolean(onAddAnnotation);
    const lineAnns = getLineAnnotations(side, line.number);
    const hasLineAnns = lineAnns.length > 0;
    const firstAnn = hasLineAnns ? lineAnns[0] : null;
    const firstAnnTag = firstAnn ? getTagMeta(firstAnn.tag) : null;
    const hasGutterControls = controls != null;
    const annTrigger = onAddAnnotation ? (
      hasLineAnns ? (
        <button
          type="button"
          className={`diff-line-ann-badge is-${side}${hasGutterControls ? ' has-controls' : ''} is-tone-${firstAnnTag.tone || 'warning'}`}
          title={lineAnns
            .map((a) => `[${getTagMeta(a.tag).label}/${getSeverityMeta(a.severity).label}] ${a.body || '(无说明)'}`)
            .join('\n')}
          aria-label={`查看第 ${line.number} 行标注 (${lineAnns.length} 条)`}
          onClick={(e) => {
            e.stopPropagation();
            onOpenTriage?.(firstAnn.id);
          }}
        >
          {lineAnns.length > 1 ? lineAnns.length : '●'}
        </button>
      ) : (
        <button
          type="button"
          className={`diff-line-annotate-btn is-${side}${hasGutterControls ? ' has-controls' : ''}`}
          title={`标注第 ${line.number} 行 (发送到 Codex Triage)`}
          aria-label={`标注第 ${line.number} 行`}
          onClick={(e) => {
            e.stopPropagation();
            const linesArr = side === 'left' ? block.leftLines : block.rightLines;
            openQuickAnnotate({
              filePath: diff?.path || '',
              lineStart: line.number,
              lineEnd: line.number,
              side,
              codeExcerpt: buildCodeExcerpt(linesArr, idx),
              anchorEvent: e,
            });
          }}
        >
          +
        </button>
      )
    ) : null;

    if (side === 'left') {
      return (
        <div
          key={`${block.id}-${side}-${line.number}`}
          className={`${lineClasses}${hasLineAnns ? ' has-annotation' : ''}`}
          data-line-number={line.number}
        >
          {codeNode}
          {showGutter && (
            <div className="diff-gutter diff-gutter-mirror-right">
              {annTrigger}
              {controls}
              {showLineNumbers && (
                <span className="diff-ln diff-ln-left">{line.number}</span>
              )}
            </div>
          )}
        </div>
      );
    }

    return (
      <div
        key={`${block.id}-${side}-${line.number}`}
        className={`${lineClasses}${hasLineAnns ? ' has-annotation' : ''}`}
        data-line-number={line.number}
      >
        {showGutter && (
          <div className="diff-gutter diff-gutter-mirror-left">
            {showLineNumbers && (
              <span className="diff-ln diff-ln-right">{line.number}</span>
            )}
            {controls}
            {annTrigger}
          </div>
        )}
        {blameNode}
        {codeNode}
      </div>
    );
  };

  // Render helper for left/right blocks in both 2-way and 3-way modes
  const renderSideBlocks = (side) => {
    const mapRef = side === 'left' ? leftBlockRefs : rightBlockRefs;

    return displayBlocks.map((block, displayIdx) => {
      if (block.type === 'fold') {
        return (
          <div
            key={`${block.id}-${side}`}
            ref={setBlockRef(mapRef, block.id)}
            className="diff-block diff-block-fold"
            data-block-id={block.id}
            data-side={side}
          >
            <button
              type="button"
              className="diff-fold"
              onClick={() => handleExpandFold(block.id)}
              title="点击展开此段未变更内容"
            >
              <span className="diff-fold-label">
                ··· 展开 {block.count} 行未变更内容 ···
              </span>
            </button>
          </div>
        );
      }

      const lines = side === 'left' ? block.leftLines : block.rightLines;
      const isActive = activeChangeBlock && activeChangeBlock.id === block.id;
      const meta = viewMode === 'three-way' ? assembled.byId[block.id] : null;
      const initial = viewMode === 'three-way' ? createInitialBlockState(block) : null;
      const sideParticipates =
        viewMode !== 'three-way' ||
        (initial &&
          (side === 'left' ? initial.leftState : initial.rightState) !== 'none');
      const visualKind =
        block.type === 'equal' || !sideParticipates
          ? 'equal'
          : semanticBridgeKind(block);
      const isResolved = Boolean(meta && meta.resolved);
      const blockClasses = [
        'diff-block',
        `diff-block-${visualKind}`,
        block.type === 'conflict' ? 'is-conflict' : '',
        isResolved ? 'is-resolved' : '',
        meta && meta.isPartiallyResolved ? 'is-partial' : '',
        meta && meta.isPending ? 'is-pending' : '',
        isActive ? 'is-active' : '',
      ]
        .filter(Boolean)
        .join(' ');

      if (lines.length === 0) {
        const isAtTop = displayIdx === 0;
        const isAtBottom = displayIdx === displayBlocks.length - 1;
        const isPreview = Boolean(
          hoveredAction &&
            hoveredAction.blockId === block.id &&
            hoveredAction.kind === 'accept'
        );
        const anchorControls =
          block.type !== 'equal' && sideParticipates
            ? renderGutterControls(block, side, meta, initial)
            : null;
        return (
          <div
            key={`${block.id}-${side}`}
            ref={setBlockRef(mapRef, block.id)}
            className={`${blockClasses} diff-block-anchor`}
            data-block-id={block.id}
            data-side={side}
          >
            {block.type !== 'equal' && sideParticipates && (
              <div
                className={[
                  'diff-seam-anchor',
                  `is-${visualKind}`,
                  isResolved ? 'is-resolved' : '',
                  isPreview ? 'is-preview' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-hidden="true"
              />
            )}
            {anchorControls != null && (
              <div
                className={[
                  'diff-seam-gutter-anchor',
                  side === 'left' ? 'is-left' : 'is-right',
                  isAtTop ? 'is-at-top' : '',
                  isAtBottom ? 'is-at-bottom' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {side === 'left' ? (
                  <>
                    <span className="diff-seam-action-pill">{anchorControls}</span>
                    {showLineNumbers && (
                      <span
                        className="diff-ln diff-ln-left diff-ln-anchor"
                        aria-hidden="true"
                      />
                    )}
                  </>
                ) : (
                  <>
                    {showLineNumbers && (
                      <span
                        className="diff-ln diff-ln-right diff-ln-anchor"
                        aria-hidden="true"
                      />
                    )}
                    <span className="diff-seam-action-pill">{anchorControls}</span>
                  </>
                )}
              </div>
            )}
          </div>
        );
      }

      return (
        <div
          key={`${block.id}-${side}`}
          ref={setBlockRef(mapRef, block.id)}
          className={blockClasses}
          data-block-id={block.id}
          data-side={side}
          onClick={
            block.type !== 'equal'
              ? () => {
                  const idx = changeBlocks.findIndex((b) => b.id === block.id);
                  if (idx !== -1) setActiveChangeIdx(idx);
                }
              : undefined
          }
        >
          {lines.map((line, idx) => renderSideLine(block, side, line, idx))}
        </div>
      );
    });
  };

  // Render helper for Middle READ-ONLY assembled result pane with hover target-range preview
  const renderMiddleBlocks = () => {
    let fallbackLineNo = 1;

    return displayBlocks.map((block) => {
      if (block.type === 'fold') {
        fallbackLineNo += block.count || 0;
        return (
          <div
            key={`${block.id}-middle`}
            ref={setBlockRef(middleBlockRefs, block.id)}
            className="diff-block diff-block-fold"
            data-block-id={block.id}
            data-side="middle"
          >
            <button
              type="button"
              className="diff-fold"
              onClick={() => handleExpandFold(block.id)}
              title="点击展开此段未变更内容"
            >
              <span className="diff-fold-label">
                ··· 展开 {block.count} 行未变更内容 ···
              </span>
            </button>
          </div>
        );
      }

      const meta = assembled.byId[block.id];
      const resultLines = meta
        ? meta.resultLines
        : (block.rightLines.length > 0 ? block.rightLines : block.leftLines).map(
            (l) => ({
              number: fallbackLineNo++,
              text: l.rawText,
              rawText: l.rawText,
              source: block.type === 'equal' ? 'equal' : 'pending',
            })
          );
      const decision = meta ? meta.decision : block.defaultDecision || 'equal';
      const isOverridden = Boolean(meta && meta.isOverridden);
      const isResolved = Boolean(meta && meta.resolved);
      const isPending = Boolean(meta && meta.isPending);
      const isPartiallyResolved = Boolean(meta && meta.isPartiallyResolved);
      const isUnresolvedConflict = Boolean(meta && meta.isUnresolved);
      const isActive = activeChangeBlock && activeChangeBlock.id === block.id;
      const visualKind = block.type === 'equal' ? 'equal' : semanticBridgeKind(block);

      // Compute hover target-range preview state
      const isHoverAccept =
        hoveredAction &&
        hoveredAction.blockId === block.id &&
        hoveredAction.kind === 'accept';
      const incomingCount = isHoverAccept
        ? hoveredAction.side === 'left'
          ? block.leftLines.length
          : block.rightLines.length
        : 0;
      const isAppendPreview =
        Boolean(isHoverAccept && isPartiallyResolved && meta && meta.isConflict && incomingCount > 0);
      const isInsertSeamPreview =
        Boolean(isHoverAccept && resultLines.length === 0 && incomingCount > 0);
      const isReplacePreview =
        Boolean(isHoverAccept && !isAppendPreview && !isInsertSeamPreview && resultLines.length > 0);

      let sourceStateClass = '';
      if (block.type !== 'equal') {
        if (isUnresolvedConflict && !isPartiallyResolved) {
          sourceStateClass = 'is-unresolved-conflict';
        } else if (isResolved && resultLines.length === 0) {
          sourceStateClass = 'is-empty-choice';
        } else if (meta && meta.order.length === 2) {
          sourceStateClass = 'is-from-both';
        } else if (meta && meta.order[0] === 'left') {
          sourceStateClass = 'is-from-left';
        } else if (meta && meta.order[0] === 'right') {
          sourceStateClass = 'is-from-right';
        }
      }

      const blockClasses = [
        'diff-block',
        `diff-block-${visualKind}`,
        sourceStateClass,
        isPending ? 'is-pending' : '',
        isPartiallyResolved ? 'is-partial' : '',
        isResolved ? 'is-resolved' : '',
        isOverridden ? 'is-overridden' : '',
        isActive ? 'is-active' : '',
        isReplacePreview ? 'is-drop-preview-replace' : '',
        isAppendPreview ? 'is-drop-preview-append' : '',
      ]
        .filter(Boolean)
        .join(' ');

      if (resultLines.length === 0) {
        return (
          <div
            key={`${block.id}-middle`}
            ref={setBlockRef(middleBlockRefs, block.id)}
            className={`${blockClasses} diff-block-anchor diff-middle-empty-anchor`}
            data-block-id={block.id}
            data-side="middle"
            data-decision={decision}
            onClick={() => {
              const idx = changeBlocks.findIndex((b) => b.id === block.id);
              if (idx !== -1) setActiveChangeIdx(idx);
            }}
          >
            {block.type !== 'equal' && !isUnresolvedConflict && (
              <div
                className={[
                  'diff-seam-anchor',
                  `is-${visualKind}`,
                  isResolved ? 'is-resolved' : '',
                  isHoverAccept ? 'is-preview' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-hidden="true"
              />
            )}
            {isInsertSeamPreview ? (
              <div className="diff-insert-guide" role="status">
                <span className="diff-insert-guide-pill">
                  ▸ 将插入到此处 (+{incomingCount} 行)
                </span>
              </div>
            ) : isUnresolvedConflict ? (
              <div className="diff-conflict-placeholder" role="status">
                ⚠ 冲突待处理：点击左侧 » 或右侧 « 决定最终内容
              </div>
            ) : null}
          </div>
        );
      }

      return (
        <div
          key={`${block.id}-middle`}
          ref={setBlockRef(middleBlockRefs, block.id)}
          className={blockClasses}
          data-block-id={block.id}
          data-side="middle"
          data-decision={decision}
          onClick={
            block.type !== 'equal'
              ? () => {
                  const idx = changeBlocks.findIndex((b) => b.id === block.id);
                  if (idx !== -1) setActiveChangeIdx(idx);
                }
              : undefined
          }
        >
          {resultLines.map((line, idx) => {
            const isChange = block.type !== 'equal';
            let sourceClass = 'diff-line-equal';
            let intraSegs = null;
            const intraClass = semanticIntralineClass(block);

            if (isChange) {
              if (line.source === 'base' || line.source === 'pending') {
                sourceClass = `diff-line-middle-pending diff-line-${visualKind}`;
              } else if (line.source === 'left') {
                sourceClass =
                  meta && meta.order.length === 2
                    ? 'diff-line-middle-both diff-line-middle-left'
                    : 'diff-line-middle-left';
                if (showIntraline) {
                  const localIdx =
                    meta && meta.order[0] === 'right'
                      ? idx - block.rightLines.length
                      : idx;
                  intraSegs = intralineMap.get(`${block.id}:L:${localIdx}`) || null;
                }
              } else if (line.source === 'right') {
                sourceClass =
                  meta && meta.order.length === 2
                    ? 'diff-line-middle-both diff-line-middle-right'
                    : 'diff-line-middle-right';
                if (showIntraline) {
                  const localIdx =
                    meta && meta.order[0] === 'left'
                      ? idx - block.leftLines.length
                      : idx;
                  intraSegs = intralineMap.get(`${block.id}:R:${localIdx}`) || null;
                }
              }
            }

            return (
              <div
                key={`${block.id}-m-${line.number}-${idx}`}
                className={[
                  'diff-line',
                  sourceClass,
                  isResolved ? 'is-resolved' : '',
                  wrapLines ? 'is-wrap' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-line-number={line.number}
              >
                {showLineNumbers && (
                  <div className="diff-gutter diff-gutter-middle" aria-hidden="true">
                    <span className="diff-ln diff-ln-middle">{line.number}</span>
                  </div>
                )}
                <div className="diff-code">
                  {renderLineContent(line.rawText, {
                    language,
                    intralineSegments: intraSegs,
                    intralineClass: intraClass,
                    showWhitespace,
                  })}
                </div>
              </div>
            );
          })}
          {isAppendPreview && (
            <div className="diff-insert-guide" role="status">
              <span className="diff-insert-guide-pill">
                ▸ 将追加到此处 (+{incomingCount} 行)
              </span>
            </div>
          )}
        </div>
      );
    });
  };

  // Render helper for unified diff view
  const renderUnifiedBlocks = () => {
    const renderUnifiedAnnTrigger = (side, lineNumber, linesArr, idx) => {
      if (!onAddAnnotation || lineNumber == null) return null;
      const lineAnns = getLineAnnotations(side, lineNumber);
      if (lineAnns.length > 0) {
        const firstAnn = lineAnns[0];
        const firstAnnTag = getTagMeta(firstAnn.tag);
        return (
          <button
            type="button"
            className={`diff-line-ann-badge is-unified is-tone-${firstAnnTag.tone || 'warning'}`}
            title={lineAnns
              .map((a) => `[${getTagMeta(a.tag).label}/${getSeverityMeta(a.severity).label}] ${a.body || '(无说明)'}`)
              .join('\n')}
            aria-label={`查看第 ${lineNumber} 行标注 (${lineAnns.length} 条)`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenTriage?.(firstAnn.id);
            }}
          >
            {lineAnns.length > 1 ? lineAnns.length : '●'}
          </button>
        );
      }
      return (
        <button
          type="button"
          className="diff-line-annotate-btn is-unified"
          title={`标注第 ${lineNumber} 行 (发送到 Codex Triage)`}
          aria-label={`标注第 ${lineNumber} 行`}
          onClick={(e) => {
            e.stopPropagation();
            openQuickAnnotate({
              filePath: diff?.path || '',
              lineStart: lineNumber,
              lineEnd: lineNumber,
              side,
              codeExcerpt: buildCodeExcerpt(linesArr, idx),
              anchorEvent: e,
            });
          }}
        >
          +
        </button>
      );
    };

    return displayBlocks.map((block) => {
      if (block.type === 'fold') {
        return (
          <div
            key={`u-${block.id}`}
            ref={setBlockRef(unifiedBlockRefs, block.id)}
            className="diff-block diff-block-fold"
            data-block-id={block.id}
          >
            <button
              type="button"
              className="diff-fold"
              onClick={() => handleExpandFold(block.id)}
              title="点击展开此段未变更内容"
            >
              <span className="diff-fold-label">
                ··· 展开 {block.count} 行未变更内容 ···
              </span>
            </button>
          </div>
        );
      }

      const isActive = activeChangeBlock && activeChangeBlock.id === block.id;
      const visualKind = block.type === 'equal' ? 'equal' : semanticBridgeKind(block);
      const blockClasses = [
        'diff-block',
        `diff-block-${visualKind}`,
        isActive ? 'is-active' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const rows = [];
      if (block.type === 'equal') {
        for (let i = 0; i < block.leftLines.length || i < block.rightLines.length; i++) {
          const lLine = block.leftLines[i] || null;
          const rLine = block.rightLines[i] || null;
          const displayLine = rLine || lLine;
          const lKey = lLine ? `${block.id}:left:${lLine.number}` : '';
          const rKey = rLine ? `${block.id}:right:${rLine.number}` : '';
          const lineMatches =
            (rKey && matchesByLine.get(rKey)) ||
            (lKey && matchesByLine.get(lKey)) ||
            null;
          const hasMatch = Boolean(lineMatches && lineMatches.length > 0);
          const hasActiveMatch = Boolean(
            hasMatch && activeMatch && lineMatches.some((m) => m.id === activeMatch.id)
          );

          const uLineNum = rLine ? rLine.number : lLine?.number ?? null;
          const uSide = rLine ? 'right' : 'left';
          const uHasAnn = uLineNum != null && getLineAnnotations(uSide, uLineNum).length > 0;
          rows.push(
            <div
              key={`u-eq-${block.id}-${i}`}
              className={[
                'diff-line',
                'diff-line-equal',
                wrapLines ? 'is-wrap' : '',
                hasMatch ? 'is-search-match' : '',
                hasActiveMatch ? 'is-active-match' : '',
                uHasAnn ? 'has-annotation' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-line-number={uLineNum ?? undefined}
            >
              {(showLineNumbers || onAddAnnotation) && (
                <div className="diff-gutter">
                  {showLineNumbers && (
                    <>
                      <span className="diff-ln diff-ln-left">
                        {lLine ? lLine.number : ''}
                      </span>
                      <span className="diff-ln diff-ln-right">
                        {rLine ? rLine.number : ''}
                      </span>
                    </>
                  )}
                  {renderUnifiedAnnTrigger(
                    uSide,
                    uLineNum,
                    rLine ? block.rightLines : block.leftLines,
                    i
                  )}
                </div>
              )}
              <span className="diff-sign" aria-hidden="true">
                {' '}
              </span>
              <div className="diff-code">
                {renderLineContent(displayLine ? displayLine.rawText : '', {
                  language,
                  lineMatches,
                  activeMatchId: activeMatch ? activeMatch.id : null,
                  showWhitespace,
                })}
              </div>
            </div>
          );
        }
      } else {
        block.leftLines.forEach((line, idx) => {
          const intraSegs =
            showIntraline && block.type === 'modify'
              ? intralineMap.get(`${block.id}:L:${idx}`) || null
              : null;
          const lineMatches =
            matchesByLine.get(`${block.id}:left:${line.number}`) || null;
          const hasMatch = Boolean(lineMatches && lineMatches.length > 0);
          const hasActiveMatch = Boolean(
            hasMatch && activeMatch && lineMatches.some((m) => m.id === activeMatch.id)
          );

          const lHasAnn = getLineAnnotations('left', line.number).length > 0;
          rows.push(
            <div
              key={`u-l-${block.id}-${line.number}`}
              className={[
                'diff-line',
                'diff-line-delete',
                wrapLines ? 'is-wrap' : '',
                hasMatch ? 'is-search-match' : '',
                hasActiveMatch ? 'is-active-match' : '',
                lHasAnn ? 'has-annotation' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-line-number={line.number}
            >
              {(showLineNumbers || onAddAnnotation) && (
                <div className="diff-gutter">
                  {showLineNumbers && (
                    <>
                      <span className="diff-ln diff-ln-left">{line.number}</span>
                      <span className="diff-ln diff-ln-right" />
                    </>
                  )}
                  {renderUnifiedAnnTrigger('left', line.number, block.leftLines, idx)}
                </div>
              )}
              <span className="diff-sign diff-sign-del" aria-hidden="true">
                -
              </span>
              <div className="diff-code">
                {renderLineContent(line.rawText, {
                  language,
                  intralineSegments: intraSegs,
                  intralineClass: 'diff-word-del',
                  lineMatches,
                  activeMatchId: activeMatch ? activeMatch.id : null,
                  showWhitespace,
                })}
              </div>
            </div>
          );
        });

        block.rightLines.forEach((line, idx) => {
          const intraSegs =
            showIntraline && block.type === 'modify'
              ? intralineMap.get(`${block.id}:R:${idx}`) || null
              : null;
          const lineMatches =
            matchesByLine.get(`${block.id}:right:${line.number}`) || null;
          const hasMatch = Boolean(lineMatches && lineMatches.length > 0);
          const hasActiveMatch = Boolean(
            hasMatch && activeMatch && lineMatches.some((m) => m.id === activeMatch.id)
          );

          const rHasAnn = getLineAnnotations('right', line.number).length > 0;
          rows.push(
            <div
              key={`u-r-${block.id}-${line.number}`}
              className={[
                'diff-line',
                'diff-line-insert',
                wrapLines ? 'is-wrap' : '',
                hasMatch ? 'is-search-match' : '',
                hasActiveMatch ? 'is-active-match' : '',
                rHasAnn ? 'has-annotation' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-line-number={line.number}
            >
              {(showLineNumbers || onAddAnnotation) && (
                <div className="diff-gutter">
                  {showLineNumbers && (
                    <>
                      <span className="diff-ln diff-ln-left" />
                      <span className="diff-ln diff-ln-right">{line.number}</span>
                    </>
                  )}
                  {renderUnifiedAnnTrigger('right', line.number, block.rightLines, idx)}
                </div>
              )}
              <span className="diff-sign diff-sign-add" aria-hidden="true">
                +
              </span>
              <div className="diff-code">
                {renderLineContent(line.rawText, {
                  language,
                  intralineSegments: intraSegs,
                  intralineClass: 'diff-word-ins',
                  lineMatches,
                  activeMatchId: activeMatch ? activeMatch.id : null,
                  showWhitespace,
                })}
              </div>
            </div>
          );
        });
      }

      return (
        <div
          key={`u-${block.id}`}
          ref={setBlockRef(unifiedBlockRefs, block.id)}
          className={blockClasses}
          data-block-id={block.id}
          onClick={
            block.type !== 'equal'
              ? () => {
                  const idx = changeBlocks.findIndex((b) => b.id === block.id);
                  if (idx !== -1) setActiveChangeIdx(idx);
                }
              : undefined
          }
        >
          {rows}
        </div>
      );
    });
  };

  // Single sleek IDEA top toolbar
  const renderToolbar = () => {
    const isThreeWay = viewMode === 'three-way';
    const { totalChanges, pendingChanges, unresolvedConflicts } = assembled.stats;
    const hasChanges = totalChanges > 0;

    return (
      <div className="diff-toolbar" role="toolbar" aria-label="差异查看工具栏">
        <div className="diff-toolbar-left">
          {!sidebarOpen && onToggleSidebar && (
            <>
              <Button
                variant="secondary"
                size="sm"
                className="diff-sidebar-expand-btn"
                onClick={onToggleSidebar}
                title="展开变更文件列表"
                aria-label="展开变更文件列表"
              >
                » 文件
              </Button>
              <div className="diff-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
            </>
          )}
          <div className="diff-toolbar-group">
            <IconButton
              variant="secondary"
              size="icon-sm"
              aria-label="上一处变更"
              title="上一处变更 (Shift+F7 / Alt+↑)"
              disabled={changeBlocks.length === 0}
              onClick={() => jumpChange(-1)}
            >
              ↑
            </IconButton>
            <span className="diff-nav-counter">
              {changeBlocks.length > 0
                ? `${Math.min(activeChangeIdx + 1, changeBlocks.length)}/${changeBlocks.length}`
                : '0/0'}
            </span>
            <IconButton
              variant="secondary"
              size="icon-sm"
              aria-label="下一处变更"
              title="下一处变更 (F7 / Alt+↓)"
              disabled={changeBlocks.length === 0}
              onClick={() => jumpChange(1)}
            >
              ↓
            </IconButton>
          </div>

          <div className="diff-toolbar-sep" aria-hidden="true">
            <Separator orientation="vertical" decorative />
          </div>

          <div className="diff-toolbar-group">
            <IconButton
              variant="secondary"
              size="icon-sm"
              aria-label="上一个文件"
              title="上一个文件 (Alt+←)"
              disabled={!onPrevFile || fileCount <= 0 || fileIndex <= 0}
              onClick={onPrevFile}
            >
              ←
            </IconButton>
            <span className="diff-nav-counter">
              {fileCount > 0 ? `${fileIndex + 1}/${fileCount}` : '0/0'}
            </span>
            <IconButton
              variant="secondary"
              size="icon-sm"
              aria-label="下一个文件"
              title="下一个文件 (Alt+→)"
              disabled={!onNextFile || fileCount <= 0 || fileIndex >= fileCount - 1}
              onClick={onNextFile}
            >
              →
            </IconButton>
          </div>

          {isThreeWay && (
            <>
              <div className="diff-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <div className="diff-toolbar-group">
                <Button
                  variant="secondary"
                  size="sm"
                  className="diff-magic-btn"
                  disabled={!hasChanges || !diff || diff.binary}
                  onClick={() => handleApplyNonConflicting('left')}
                  title="应用非冲突左侧变更"
                  aria-label="应用非冲突左侧变更"
                >
                  »
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="diff-magic-btn"
                  disabled={!hasChanges || !diff || diff.binary}
                  onClick={() => handleApplyNonConflicting('both')}
                  title="应用全部非冲突变更 (Magic Merge)"
                  aria-label="应用全部非冲突变更"
                >
                  »«
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="diff-magic-btn"
                  disabled={!hasChanges || !diff || diff.binary}
                  onClick={() => handleApplyNonConflicting('right')}
                  title="应用非冲突右侧变更"
                  aria-label="应用非冲突右侧变更"
                >
                  «
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="diff-magic-btn"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  title="撤销 (Ctrl+Z)"
                  aria-label="撤销"
                >
                  ↶
                </Button>
              </div>
            </>
          )}

          <div className="diff-toolbar-sep" aria-hidden="true">
            <Separator orientation="vertical" decorative />
          </div>

          <div className="diff-toolbar-group">
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={showBlame}
              disabled={!diff || diff.binary || blameLoading}
              onClick={() => setShowBlame((v) => !v)}
              title="显示行级 Git Blame 提交归属，点击查看提交并跳转"
            >
              {blameLoading ? 'Blame…' : 'Blame'}
            </Button>

            {canStageHunk && onStageHunk && (
              <Button
                variant="secondary"
                size="sm"
                className="diff-hunk-btn"
                disabled={!diff || diff.binary || !activeChangeBlock || hunkBusy}
                onClick={() => {
                  const patch = buildSingleBlockUnifiedPatch(
                    diff.path,
                    rawTwoWayBlocks,
                    activeChangeBlock.id
                  );
                  if (patch) onStageHunk(patch);
                  else showNotice('当前选块无法生成独立 Patch');
                }}
                title="仅暂存当前高亮的单个变更块 (Hunk Staging)"
              >
                + 暂存此块
              </Button>
            )}

            {canUnstageHunk && onUnstageHunk && (
              <Button
                variant="secondary"
                size="sm"
                className="diff-hunk-btn"
                disabled={!diff || diff.binary || !activeChangeBlock || hunkBusy}
                onClick={() => {
                  const patch = buildSingleBlockUnifiedPatch(
                    diff.path,
                    rawTwoWayBlocks,
                    activeChangeBlock.id
                  );
                  if (patch) onUnstageHunk(patch);
                  else showNotice('当前选块无法生成独立 Patch');
                }}
                title="仅取消暂存当前高亮的单个变更块"
              >
                − 撤回此块
              </Button>
            )}

            <Button
              variant="secondary"
              size="sm"
              aria-pressed={collapseUnchanged}
              onClick={handleToggleCollapse}
              title={
                collapseUnchanged
                  ? '展开所有未变更的代码行'
                  : '折叠较长的未变更片段'
              }
            >
              {collapseUnchanged ? '展开' : '折叠'}
            </Button>

            <Popover.Root>
              <Popover.Trigger
                render={
                  <Button
                    variant="secondary"
                    size="sm"
                    title="显示与空白对比设置"
                    aria-label="设置"
                  >
                    ⚙
                  </Button>
                }
              />
              <Popover.Content side="bottom" align="start" sideOffset={6}>
                <div className="diff-settings-popover">
                  <div className="diff-settings-title">差异对比与显示选项</div>
                  <div className="diff-settings-select">
                    <ThemedSelect
                      label="空白对比"
                      options={WHITESPACE_MODES}
                      value={whitespaceMode}
                      onValueChange={(val) => {
                        if (val) setWhitespaceMode(val);
                      }}
                    />
                  </div>
                  <div className="diff-settings-row">
                    <Switch
                      label="显示行号"
                      checked={showLineNumbers}
                      onChange={(e) => setShowLineNumbers(e.target.checked)}
                    />
                  </div>
                  <div className="diff-settings-row">
                    <Switch
                      label="词级高亮"
                      checked={showIntraline}
                      onChange={(e) => setShowIntraline(e.target.checked)}
                    />
                  </div>
                  <div className="diff-settings-row">
                    <Switch
                      label="自动换行"
                      checked={wrapLines}
                      onChange={(e) => setWrapLines(e.target.checked)}
                    />
                  </div>
                  <div className="diff-settings-row">
                    <Switch
                      label="显示空白符"
                      checked={showWhitespace}
                      onChange={(e) => setShowWhitespace(e.target.checked)}
                    />
                  </div>
                </div>
              </Popover.Content>
            </Popover.Root>

            <Button
              variant="secondary"
              size="sm"
              aria-pressed={findOpen}
              onClick={() => (findOpen ? setFindOpen(false) : openFind())}
              title="在差异中查找 (Ctrl/Cmd+F)"
            >
              查找
            </Button>
          </div>
        </div>

        <div className="diff-toolbar-spacer" />

        <div className="diff-toolbar-right">
          <Segmented
            label="视图模式"
            options={VIEW_MODE_OPTIONS}
            value={viewMode}
            onValueChange={setViewMode}
          />

          {onSwitchToPreview && isPreviewableDiffPath(diff?.path) && (
            <Button
              variant="secondary"
              size="sm"
              className="diff-preview-btn"
              onClick={onSwitchToPreview}
              title={isMarkdownPath(diff?.path) ? '切换到 Markdown 渲染预览' : '切换到直接预览视图'}
            >
              {isMarkdownPath(diff?.path) ? '渲染预览' : '预览'}
            </Button>
          )}

          {isThreeWay && diff && !diff.binary && hasChanges && (
            <>
              {unresolvedConflicts > 0 && (
                <Badge tone="danger">{unresolvedConflicts} 处冲突</Badge>
              )}
              {pendingChanges > 0 ? (
                <Badge tone="info">剩余 {pendingChanges} 处</Badge>
              ) : (
                <Badge tone="success">已处理 ✓</Badge>
              )}
            </>
          )}

          {onAddAnnotation && (
            <Button
              variant="secondary"
              size="sm"
              className="diff-annotate-toolbar-btn"
              disabled={!diff || diff.binary}
              onClick={openQuickAnnotateForActiveBlock}
              title="标注当前变更块并加入 Codex Agent 汇总队列 (C)"
            >
              + 标注 (C)
            </Button>
          )}

          {onOpenTriage && (
            <Button
              variant="secondary"
              size="sm"
              className="diff-agent-toolbar-btn"
              onClick={() => onOpenTriage(null)}
              title="打开 Codex Agent 汇总并发送本次 Review"
            >
              <span>⚡ Codex</span>
              {totalReviewBundleCount > 0 ? (
                <span className="diff-agent-count-dot">{totalReviewBundleCount}</span>
              ) : null}
            </Button>
          )}

          {onToggleNotes && (
            <Button
              variant="secondary"
              size="sm"
              className="diff-notes-btn"
              aria-pressed={notesOpen}
              onClick={onToggleNotes}
              title="打开/收起当前文件审查备注"
            >
              备注
              {hasNote && <span className="diff-notes-dot" aria-label="已有备注" />}
            </Button>
          )}

          {!isThreeWay && onToggleReviewed && (
            <Button
              variant={reviewed ? 'secondary' : 'primary'}
              size="sm"
              aria-pressed={reviewed}
              aria-label={reviewed ? '已审查，点击取消标记' : '标记为已审查'}
              disabled={!diff}
              onClick={onToggleReviewed}
              title="切换已审查状态 (R)"
            >
              {reviewed ? '✓ 已审查' : '标为已审'}
            </Button>
          )}

          <Popover.Root>
            <Popover.Trigger
              render={
                <Button
                  variant="secondary"
                  size="sm"
                  className="diff-help-btn"
                  aria-label="差异颜色与操作说明"
                  title="差异颜色与操作说明"
                >
                  ?
                </Button>
              }
            />
            <Popover.Content side="bottom" align="end" sideOffset={6}>
              <div className="diff-legend-popover">
                <div className="diff-legend-title">差异颜色与操作说明</div>
                <div className="diff-legend-list">
                  <div className="diff-legend-item">
                    <span className="diff-legend-swatch is-modify" aria-hidden="true" />
                    <div className="diff-legend-body">
                      <strong>蓝色 · 修改</strong>
                      <span>该侧相对基准版修改了内容；点 «/» 替换中间「最终版本」对应行。</span>
                    </div>
                  </div>
                  <div className="diff-legend-item">
                    <span className="diff-legend-swatch is-insert" aria-hidden="true" />
                    <div className="diff-legend-body">
                      <strong>绿色 · 新增</strong>
                      <span>该侧多出来的新行，绿色漏斗指向中间绿细线；点 «/» 智能插入到该位置。</span>
                    </div>
                  </div>
                  <div className="diff-legend-item">
                    <span className="diff-legend-swatch is-delete" aria-hidden="true" />
                    <div className="diff-legend-body">
                      <strong>灰色 · 删除</strong>
                      <span>最终版本中有、但对面删掉的行；点 «/» 确认删除，点 × 保留原行。</span>
                    </div>
                  </div>
                  <div className="diff-legend-item">
                    <span className="diff-legend-swatch is-conflict" aria-hidden="true" />
                    <div className="diff-legend-body">
                      <strong>红色 · 冲突</strong>
                      <span>三方合并时左右同时改动同一区域；先点一侧插入，再点另一侧可智能追加，或点 × 忽略。</span>
                    </div>
                  </div>
                </div>
                <div className="diff-legend-keys">
                  « / » 采纳 · × 忽略 · ↺ 重开 · Ctrl+Z 撤销 · Shift+点 保留双方
                </div>
              </div>
            </Popover.Content>
          </Popover.Root>
        </div>
      </div>
    );
  };

  const renderFindBar = () => {
    if (!findOpen) return null;
    return (
      <div className="diff-find-bar" role="search" aria-label="差异查找栏">
        <div className="diff-find-input">
          <Input
            ref={findInputRef}
            type="search"
            value={findQuery}
            placeholder="在当前差异中查找…"
            aria-label="在当前差异中查找"
            onChange={(e) => {
              setFindQuery(e.target.value);
              setActiveMatchIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                jumpMatch(e.shiftKey ? -1 : 1);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setFindOpen(false);
              }
            }}
          />
        </div>
        <Button
          variant="secondary"
          size="sm"
          aria-pressed={caseSensitive}
          onClick={() => setCaseSensitive((v) => !v)}
          title="区分大小写"
        >
          Aa
        </Button>
        <span className="diff-find-count">
          {findQuery
            ? matches.length > 0
              ? `${activeMatchIdx + 1} / ${matches.length}`
              : '0 匹配'
            : '输入关键字'}
        </span>
        <IconButton
          variant="secondary"
          size="icon-sm"
          aria-label="上一个匹配"
          disabled={matches.length === 0}
          onClick={() => jumpMatch(-1)}
        >
          ↑
        </IconButton>
        <IconButton
          variant="secondary"
          size="icon-sm"
          aria-label="下一个匹配"
          disabled={matches.length === 0}
          onClick={() => jumpMatch(1)}
        >
          ↓
        </IconButton>
        <span className="diff-find-hint">
          <Kbd>Enter</Kbd> 下一个 · <Kbd>Esc</Kbd> 关闭
        </span>
        <div className="diff-toolbar-spacer" />
        <IconButton
          variant="quiet"
          size="icon-sm"
          aria-label="关闭查找栏"
          onClick={() => setFindOpen(false)}
        >
          ×
        </IconButton>
      </div>
    );
  };

  const renderDetailsPopover = (sideLabel, revLabel, metaText, lineCount, statText) => (
    <Popover.Root>
      <Popover.Trigger
        render={
          <Button
            variant="quiet"
            size="sm"
            className="diff-header-detail-btn"
            title={`查看${sideLabel}详情`}
          >
            详情
          </Button>
        }
      />
      <Popover.Content side="bottom" align="end" sideOffset={6}>
        <div className="diff-details-popover">
          <div className="diff-details-title">{sideLabel}</div>
          <div className="diff-details-row">
            <span className="diff-details-key">路径</span>
            <span className="diff-details-val">{diff?.path || '—'}</span>
          </div>
          <div className="diff-details-row">
            <span className="diff-details-key">版本</span>
            <span className="diff-details-val">{revLabel || '—'}</span>
          </div>
          {metaText && (
            <div className="diff-details-row">
              <span className="diff-details-key">说明</span>
              <span className="diff-details-val">{metaText}</span>
            </div>
          )}
          <div className="diff-details-row">
            <span className="diff-details-key">行数</span>
            <span className="diff-details-val">{lineCount} 行</span>
          </div>
          <div className="diff-details-row">
            <span className="diff-details-key">变更</span>
            <span className="diff-details-val">{statText}</span>
          </div>
        </div>
      </Popover.Content>
    </Popover.Root>
  );

  const renderBridgeSvgShapes = (shapes, side = null) =>
    shapes.map((shape) => {
      const isActive = activeChangeBlock && activeChangeBlock.id === shape.id;
      const isPreview = Boolean(
        side &&
          hoveredAction &&
          hoveredAction.blockId === shape.id &&
          hoveredAction.side === side &&
          hoveredAction.kind === 'accept'
      );
      const cls = [
        'diff-bridge-shape',
        `is-${shape.kind}`,
        isActive ? 'is-active' : '',
        shape.resolved ? 'is-resolved' : '',
        shape.isPartiallyResolved ? 'is-partial' : '',
        shape.isPending ? 'is-pending' : '',
        shape.isDimmed ? 'is-dimmed' : '',
        isPreview ? 'is-preview' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const edgeCls = [
        'diff-bridge-edge',
        `is-${shape.kind}`,
        isActive ? 'is-active' : '',
        shape.resolved ? 'is-resolved' : '',
        shape.isPartiallyResolved ? 'is-partial' : '',
        shape.isPending ? 'is-pending' : '',
        shape.isDimmed ? 'is-dimmed' : '',
        isPreview ? 'is-preview' : '',
      ]
        .filter(Boolean)
        .join(' ');

      return (
        <g
          key={shape.id}
          style={{ cursor: 'pointer' }}
          onClick={() => scrollToChangeBlock(shape.id)}
        >
          <path className={cls} d={shape.fillPath} />
          <path className={edgeCls} d={shape.topEdge} />
          <path className={edgeCls} d={shape.bottomEdge} />
        </g>
      );
    });

  const renderFooter = () => {
    if (!diff || diff.binary || loading || error) {
      return null;
    }
    const isThreeWay = viewMode === 'three-way';
    if (!isThreeWay && !onAddAnnotation && !onOpenTriage && !onToggleReviewed) {
      return null;
    }
    const { totalChanges, unresolvedConflicts } = assembled.stats;
    const hasChanges = totalChanges > 0;
    const hasOverrides = Object.keys(stateMap).length > 0;

    return (
      <div className="diff-footer" role="region" aria-label={isThreeWay ? '三栏操作底栏' : '审查操作底栏'}>
        <div className="diff-footer-left">
          {isThreeWay && (
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={!hasChanges}
                onClick={() => handleAcceptAll('left')}
                title="将全部变更（含冲突）采用左侧版本"
              >
                采用全部左侧
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!hasChanges}
                onClick={() => handleAcceptAll('right')}
                title="将全部变更（含冲突）采用右侧版本"
              >
                采用全部右侧
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!hasOverrides}
                onClick={handleResetDecisions}
                title="重置全部变更块到待处理状态"
              >
                重置
              </Button>
            </>
          )}
          {notice && (
            <span className="diff-footer-notice" role="status">
              {notice}
            </span>
          )}
        </div>

        <div className="diff-footer-right">
          {onAddAnnotation && (
            <Button
              variant="secondary"
              size="sm"
              className="diff-footer-annotate-btn"
              onClick={openQuickAnnotateForActiveBlock}
              title="为当前变更块添加标注 (C)"
            >
              + 标注当前块
            </Button>
          )}
          {onOpenTriage && (
            <Button
              variant="secondary"
              size="sm"
              className="diff-footer-agent-btn"
              onClick={() => onOpenTriage(null)}
              title="打开 Codex Agent，汇总标注、文件备注与变更总览后发送"
            >
              ⚡ 汇总发给 Codex
              {totalReviewBundleCount > 0 ? ` (${totalReviewBundleCount})` : ''}
            </Button>
          )}
          {isThreeWay && (
            <Button
              variant="secondary"
              size="sm"
              onClick={handleCopyResult}
              title="复制最终版本全文到剪贴板"
            >
              {copiedFeedback ? '已复制 ✓' : '复制最终版本'}
            </Button>
          )}
          {isThreeWay && canApplyToFile && onApplyToFile && (
            <Button
              variant="secondary"
              size="sm"
              className="diff-apply-file-btn"
              disabled={applyingFile || unresolvedConflicts > 0}
              onClick={() => onApplyToFile(assembled.resultText, Boolean(diff?.conflict))}
              title={
                unresolvedConflicts > 0
                  ? `尚有 ${unresolvedConflicts} 处未解决冲突，请先处理冲突后再应用到文件`
                  : applyingFile
                  ? '正在写入磁盘文件…'
                  : '将中间「最终版本」内容写入磁盘文件'
              }
            >
              {applyingFile ? '应用中…' : '应用到文件'}
            </Button>
          )}
          {onToggleReviewed && (
            <Button
              variant={reviewed ? 'secondary' : 'primary'}
              size="sm"
              aria-pressed={reviewed}
              aria-label={reviewed ? '已审查，点击取消标记' : '标记为已审查'}
              onClick={onToggleReviewed}
              title="切换已审查状态 (R)"
            >
              {reviewed ? '✓ 已审查' : '标记为已审查'}
            </Button>
          )}
        </div>
      </div>
    );
  };

  const renderContent = () => {
    if (loading) {
      return (
        <div className="diff-state">
          <div className="diff-state-card">
            <Spinner label="正在加载文件差异…" size="md" />
          </div>
        </div>
      );
    }

    if (error) {
      return (
        <div className="diff-state">
          <div className="diff-state-card">
            <Alert tone="danger" title="无法读取差异">
              {String(error)}
            </Alert>
          </div>
        </div>
      );
    }

    if (!diff) {
      return (
        <div className="diff-state">
          <div className="diff-state-card">
            <Empty
              variant="empty"
              title="请选择要审查的文件"
              description="从左侧变更文件列表中选择任意文件，查看 IDEA 三栏只读对比与智能插入预览。"
            />
          </div>
        </div>
      );
    }

    if (diff.binary) {
      return (
        <div className="diff-state">
          <div className="diff-state-card">
            <Empty
              variant="empty"
              title="二进制文件"
              description={`${diff.path} 为二进制文件，无法进行文本行级对比。`}
            />
          </div>
        </div>
      );
    }

    const displayAdded = diff.stats ? diff.stats.added : stats.added;
    const displayDeleted = diff.stats ? diff.stats.deleted : stats.deleted;
    const leftLineCount = diff.leftText ? diff.leftText.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length : 0;
    const rightLineCount = diff.rightText ? diff.rightText.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length : 0;
    const noChanges =
      viewMode === 'three-way'
        ? assembled.stats.totalChanges === 0
        : stats.totalChanges === 0;
    const basename = getBasename(diff.path);

    return (
      <>
        {viewMode === 'three-way' ? (
          <div className="diff-headers diff-headers-3way">
            <div className="diff-header diff-header-left">
              <LockIcon />
              <span className="diff-header-label" title={diff.leftLabel}>
                {diff.leftLabel || '基准版本'}
              </span>
              <div className="diff-header-stats">
                {displayDeleted > 0 && (
                  <Badge tone="neutral">-{displayDeleted}</Badge>
                )}
              </div>
              {renderDetailsPopover(
                '左侧基准版本',
                diff.leftLabel,
                diff.leftMeta,
                leftLineCount,
                `-${displayDeleted} 行`
              )}
            </div>

            <div className="diff-header-bridge-spacer" aria-hidden="true" />

            <div className="diff-header diff-header-middle">
              <span className="diff-middle-badge">最终版本</span>
              <span className="diff-header-label" title={diff.path}>
                {basename || '预览'}
              </span>
              <span className="diff-header-meta">
                {assembled.totalResultLines} 行
              </span>
            </div>

            <div className="diff-header-bridge-spacer" aria-hidden="true" />

            <div className="diff-header diff-header-right">
              <LockIcon />
              <span className="diff-header-label" title={diff.rightLabel}>
                {diff.rightLabel || '目标版本'}
              </span>
              <div className="diff-header-stats">
                {displayAdded > 0 && (
                  <Badge tone="success">+{displayAdded}</Badge>
                )}
                {displayAdded === 0 && displayDeleted === 0 && (
                  <Badge tone="neutral">无增删</Badge>
                )}
              </div>
              {renderDetailsPopover(
                '右侧目标版本',
                diff.rightLabel,
                diff.rightMeta,
                rightLineCount,
                `+${displayAdded} 行`
              )}
            </div>

            <div className="diff-header-ruler-spacer" aria-hidden="true" />
          </div>
        ) : viewMode === 'side-by-side' ? (
          <div className="diff-headers">
            <div className="diff-header diff-header-left">
              <LockIcon />
              <span className="diff-header-label" title={diff.leftLabel}>
                {diff.leftLabel || '基准版本'}
              </span>
              {diff.leftMeta && (
                <span className="diff-header-meta">{diff.leftMeta}</span>
              )}
              <div className="diff-toolbar-spacer" />
              <div className="diff-header-stats">
                {displayDeleted > 0 && (
                  <Badge tone="neutral">-{displayDeleted}</Badge>
                )}
              </div>
            </div>
            <div className="diff-header-bridge-spacer" aria-hidden="true" />
            <div className="diff-header diff-header-right">
              <LockIcon />
              <span className="diff-header-label" title={diff.rightLabel}>
                {diff.rightLabel || '目标版本'}
              </span>
              {diff.rightMeta && (
                <span className="diff-header-meta">{diff.rightMeta}</span>
              )}
              <div className="diff-toolbar-spacer" />
              <div className="diff-header-stats">
                {displayAdded > 0 && (
                  <Badge tone="success">+{displayAdded}</Badge>
                )}
                {displayAdded === 0 && displayDeleted === 0 && (
                  <Badge tone="neutral">无增删</Badge>
                )}
              </div>
            </div>
            <div className="diff-header-ruler-spacer" aria-hidden="true" />
          </div>
        ) : (
          <div className="diff-headers">
            <div className="diff-header diff-header-unified">
              <LockIcon />
              <span className="diff-header-label" title={diff.leftLabel}>
                {diff.leftLabel || '基准版本'}
              </span>
              <span className="diff-header-meta">→</span>
              <span className="diff-header-label" title={diff.rightLabel}>
                {diff.rightLabel || '目标版本'}
              </span>
              {diff.path && (
                <span className="diff-header-meta">{diff.path}</span>
              )}
              <div className="diff-toolbar-spacer" />
              <div className="diff-header-stats">
                {displayAdded > 0 && (
                  <Badge tone="success">+{displayAdded}</Badge>
                )}
                {displayDeleted > 0 && (
                  <Badge tone="neutral">-{displayDeleted}</Badge>
                )}
                {displayAdded === 0 && displayDeleted === 0 && (
                  <Badge tone="neutral">无增删</Badge>
                )}
              </div>
            </div>
            <div className="diff-header-ruler-spacer" aria-hidden="true" />
          </div>
        )}

        {noChanges && (
          <div className="diff-no-diff-banner">
            <Alert tone="info" title="无文本差异">
              当前对比模式下两侧内容完全一致
              {whitespaceMode !== 'none'
                ? '（已按空白忽略规则比较）。'
                : '。'}
            </Alert>
          </div>
        )}

        <div
          className={`diff-viewport${
            viewMode === 'three-way' ? ' diff-viewport-3way' : ''
          }`}
        >
          {viewMode === 'three-way' ? (
            <>
              <div
                ref={leftPaneRef}
                className="diff-pane diff-pane-left"
                onScroll={() => handleThreeWayScroll('left')}
                role="region"
                aria-label="左侧基准版本代码"
              >
                <div className="diff-pane-content">
                  {renderSideBlocks('left')}
                </div>
              </div>

              <div
                ref={leftBridgeRef}
                className="diff-bridge diff-bridge-left"
                aria-hidden="true"
              >
                <svg
                  className="diff-bridge-svg"
                  width={BRIDGE_WIDTH_3WAY}
                  height="100%"
                  preserveAspectRatio="none"
                >
                  <line className="diff-bridge-divider" x1="0.5" y1="0" x2="0.5" y2="100%" />
                  <line
                    className="diff-bridge-divider"
                    x1={BRIDGE_WIDTH_3WAY - 0.5}
                    y1="0"
                    x2={BRIDGE_WIDTH_3WAY - 0.5}
                    y2="100%"
                  />
                  {renderBridgeSvgShapes(leftBridgeShapes, 'left')}
                </svg>
              </div>

              <div
                ref={middlePaneRef}
                className="diff-pane diff-pane-middle"
                onScroll={() => handleThreeWayScroll('middle')}
                role="region"
                aria-label="中间最终版本只读预览"
              >
                <div className="diff-pane-content">
                  {renderMiddleBlocks()}
                </div>
              </div>

              <div
                ref={rightBridgeRef}
                className="diff-bridge diff-bridge-right"
                aria-hidden="true"
              >
                <svg
                  className="diff-bridge-svg"
                  width={BRIDGE_WIDTH_3WAY}
                  height="100%"
                  preserveAspectRatio="none"
                >
                  <line className="diff-bridge-divider" x1="0.5" y1="0" x2="0.5" y2="100%" />
                  <line
                    className="diff-bridge-divider"
                    x1={BRIDGE_WIDTH_3WAY - 0.5}
                    y1="0"
                    x2={BRIDGE_WIDTH_3WAY - 0.5}
                    y2="100%"
                  />
                  {renderBridgeSvgShapes(rightBridgeShapes, 'right')}
                </svg>
              </div>

              <div
                ref={rightPaneRef}
                className="diff-pane diff-pane-right"
                onScroll={() => handleThreeWayScroll('right')}
                role="region"
                aria-label="右侧目标版本代码"
              >
                <div className="diff-pane-content">
                  {renderSideBlocks('right')}
                </div>
              </div>
            </>
          ) : viewMode === 'side-by-side' ? (
            <>
              <div
                ref={leftPaneRef}
                className="diff-pane diff-pane-left"
                onScroll={() => handleSideScroll('left')}
                role="region"
                aria-label="左侧基准版本代码"
              >
                <div className="diff-pane-content">
                  {renderSideBlocks('left')}
                </div>
              </div>

              <div
                ref={bridgeRef}
                className="diff-bridge"
                aria-hidden="true"
              >
                <svg
                  className="diff-bridge-svg"
                  width={BRIDGE_WIDTH_2WAY}
                  height="100%"
                  preserveAspectRatio="none"
                >
                  <line className="diff-bridge-divider" x1="0.5" y1="0" x2="0.5" y2="100%" />
                  <line
                    className="diff-bridge-divider"
                    x1={BRIDGE_WIDTH_2WAY - 0.5}
                    y1="0"
                    x2={BRIDGE_WIDTH_2WAY - 0.5}
                    y2="100%"
                  />
                  {bridgeShapes.map((shape) => {
                    const isActive =
                      activeChangeBlock && activeChangeBlock.id === shape.id;
                    const cls = [
                      'diff-bridge-shape',
                      `is-${shape.type}`,
                      isActive ? 'is-active' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    const edgeCls = [
                      'diff-bridge-edge',
                      `is-${shape.type}`,
                      isActive ? 'is-active' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return (
                      <g
                        key={shape.id}
                        style={{ cursor: 'pointer' }}
                        onClick={() => scrollToChangeBlock(shape.id)}
                      >
                        <path className={cls} d={shape.fillPath} />
                        <path className={edgeCls} d={shape.topEdge} />
                        <path className={edgeCls} d={shape.bottomEdge} />
                      </g>
                    );
                  })}
                </svg>
              </div>

              <div
                ref={rightPaneRef}
                className="diff-pane diff-pane-right"
                onScroll={() => handleSideScroll('right')}
                role="region"
                aria-label="右侧目标版本代码"
              >
                <div className="diff-pane-content">
                  {renderSideBlocks('right')}
                </div>
              </div>
            </>
          ) : (
            <div
              ref={unifiedPaneRef}
              className="diff-unified-pane"
              onScroll={scheduleMeasure}
              role="region"
              aria-label="统一差异视图"
            >
              <div className="diff-pane-content">{renderUnifiedBlocks()}</div>
            </div>
          )}

          <div
            className="diff-ruler"
            onClick={handleRulerClick}
            title="点击跳转到对应位置"
            aria-label="差异概览标尺"
          >
            {rulerMarkers.map((m) => {
              const isActive =
                activeChangeBlock && activeChangeBlock.id === m.id;
              return (
                <div
                  key={m.id}
                  className={[
                    'diff-ruler-marker',
                    `is-${m.type}`,
                    m.resolved ? 'is-resolved' : '',
                    m.isOverridden ? 'is-overridden' : '',
                    isActive ? 'is-active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={{ top: `${m.top}%`, height: `${m.height}%` }}
                  onClick={(e) => {
                    e.stopPropagation();
                    scrollToChangeBlock(m.id);
                  }}
                />
              );
            })}
            {annotationRulerMarkers.map((am) => (
              <div
                key={`ann-${am.id}`}
                className={`diff-ruler-marker is-annotation is-sev-${am.severity}${am.status === 'resolved' ? ' is-resolved' : ''}`}
                style={{ top: `${am.top}%` }}
                title={am.title}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenTriage?.(am.id);
                }}
              />
            ))}
            <div
              className="diff-ruler-viewport"
              style={{
                top: `${viewportThumb.top}%`,
                height: `${viewportThumb.height}%`,
              }}
            />
          </div>
        </div>

        {renderFooter()}
      </>
    );
  };

  const renderQuickAnnotateCard = () => {
    if (!quickAnnotate) return null;
    const style =
      quickAnnotate.anchorLeft != null
        ? { top: `${quickAnnotate.anchorTop}px`, left: `${quickAnnotate.anchorLeft}px` }
        : { top: `${quickAnnotate.anchorTop}px`, left: '50%', transform: 'translateX(-50%)' };
    return (
      <div
        className="diff-quick-annotate-card"
        style={style}
        role="dialog"
        aria-label="快速添加 Triage 标注"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            setQuickAnnotate(null);
          } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            submitQuickAnnotate(false);
          }
        }}
      >
        <div className="diff-qa-header">
          <span className="diff-qa-ref" title={formatQuickLineRange(quickAnnotate)}>
            ⚡ {formatQuickLineRange(quickAnnotate)}
          </span>
          <button
            type="button"
            className="diff-qa-close"
            aria-label="关闭快速标注"
            title="关闭快速标注 (Esc)"
            onClick={() => setQuickAnnotate(null)}
          >
            ×
          </button>
        </div>

        {quickAnnotate.codeExcerpt ? (
          <pre className="diff-qa-excerpt">{quickAnnotate.codeExcerpt}</pre>
        ) : null}

        <div className="diff-qa-group">
          <span className="diff-qa-label">标签</span>
          <div className="diff-qa-chips">
            {TRIAGE_TAGS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`diff-qa-chip is-tone-${t.tone}${quickAnnotate.tag === t.id ? ' is-selected' : ''}`}
                onClick={() => setQuickAnnotate((prev) => ({ ...prev, tag: t.id }))}
                title={t.description}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="diff-qa-row">
          <div className="diff-qa-group">
            <span className="diff-qa-label">严重度</span>
            <div className="diff-qa-chips">
              {TRIAGE_SEVERITIES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`diff-qa-chip is-tone-${s.tone}${quickAnnotate.severity === s.id ? ' is-selected' : ''}`}
                  onClick={() => setQuickAnnotate((prev) => ({ ...prev, severity: s.id }))}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="diff-qa-group">
          <span className="diff-qa-label">动作</span>
          <div className="diff-qa-chips">
            {TRIAGE_ACTIONS.map((a) => (
              <button
                key={a.id}
                type="button"
                className={`diff-qa-chip${quickAnnotate.action === a.id ? ' is-selected' : ''}`}
                onClick={() => setQuickAnnotate((prev) => ({ ...prev, action: a.id }))}
              >
                {a.label}
              </button>
            ))}
          </div>
        </div>

        <textarea
          ref={quickAnnotateTextareaRef}
          className="diff-qa-textarea"
          rows={3}
          value={quickAnnotate.body}
          placeholder="描述问题、期望修复方式或上下文… (Ctrl/Cmd+Enter 快速保存)"
          onChange={(e) => setQuickAnnotate((prev) => ({ ...prev, body: e.target.value }))}
        />

        <div className="diff-qa-footer">
          <Button size="xs" variant="secondary" onClick={() => setQuickAnnotate(null)}>
            取消
          </Button>
          <Button size="xs" variant="secondary" onClick={() => submitQuickAnnotate(true)}>
            保存并打开 Triage
          </Button>
          <Button size="xs" variant="primary" onClick={() => submitQuickAnnotate(false)}>
            保存标注
          </Button>
        </div>
      </div>
    );
  };

  return (
    <section
      ref={viewerRef}
      className={`diff-viewer${wrapLines ? ' is-wrap' : ''}`}
      aria-label="只读差异查看器"
    >
      {renderToolbar()}
      {renderFindBar()}
      {renderContent()}
      {renderQuickAnnotateCard()}
    </section>
  );
}
