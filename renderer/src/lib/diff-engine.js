/**
 * Pure JavaScript line- and word-level diff engine for GitReviewLite's
 * read-only IntelliJ IDEA-style diff viewer.
 */

export const WHITESPACE_MODES = Object.freeze([
  { value: 'none', label: '不忽略空白' },
  { value: 'trim', label: '忽略首尾空白' },
  { value: 'ignore-all', label: '忽略所有空白' },
  { value: 'ignore-blank', label: '忽略空白与空行' },
]);

const DEFAULT_MAX_EDIT_DISTANCE = 4000;
const DEFAULT_MAX_INTRALINE_CELLS = 160_000; // 400 x 400 tokens
const DEFAULT_FOLD_MIN_LINES = 2;

const TOKEN_RE =
  /[\p{Script=Han}]|(?:(?!\p{Script=Han})[\p{L}_])+(?:[0-9]|(?!\p{Script=Han})[\p{L}_])*|[0-9]+|[ \t]+|./gu;

/**
 * Split source text into lines, normalizing CRLF/CR and ignoring a single
 * trailing newline so line counts match git's line numbering.
 */
export function splitLines(text) {
  if (text == null || text === '') return [];
  const normalized = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

/**
 * Normalize a single line according to IDEA's whitespace comparison mode.
 */
export function normalizeLine(line, whitespaceMode = 'none') {
  switch (whitespaceMode) {
    case 'trim':
      return line.trim();
    case 'ignore-all':
    case 'ignore-blank':
      return line.replace(/\s+/g, '');
    case 'none':
    default:
      return line;
  }
}

/**
 * Intern strings into integer IDs so Myers/LCS loops compare integers.
 */
function internSequences(leftValues, rightValues) {
  const table = new Map();
  let nextId = 1;
  const intern = (s) => {
    let id = table.get(s);
    if (id === undefined) {
      id = nextId++;
      table.set(s, id);
    }
    return id;
  };
  const a = new Int32Array(leftValues.length);
  for (let i = 0; i < leftValues.length; i++) a[i] = intern(leftValues[i]);
  const b = new Int32Array(rightValues.length);
  for (let i = 0; i < rightValues.length; i++) b[i] = intern(rightValues[i]);
  return { a, b };
}

/**
 * Compute matched index pairs `[aIdx, bIdx]` using Myers O(ND) diff.
 * Returns `null` if the edit distance exceeds `maxD` so callers can fall back.
 */
function myersMatch(a, aStart, aEnd, b, bStart, bEnd, maxD) {
  const n = aEnd - aStart;
  const m = bEnd - bStart;
  if (n === 0 || m === 0) return [];

  const max = Math.min(n + m, maxD);
  const offset = max;
  const size = 2 * max + 1;
  const v = new Int32Array(size);
  v.fill(-1);
  v[offset + 1] = 0;

  const trace = [];
  let foundD = -1;

  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const idx = offset + k;
      let x;
      if (k === -d || (k !== d && v[idx - 1] < v[idx + 1])) {
        x = v[idx + 1];
      } else {
        x = v[idx - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[aStart + x] === b[bStart + y]) {
        x++;
        y++;
      }
      v[idx] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
  }

  if (foundD === -1) return null;

  const matches = [];
  let x = n;
  let y = m;
  for (let d = foundD; d >= 0; d--) {
    const prev = trace[d];
    const k = x - y;
    const idx = offset + k;
    let prevK;
    if (d === 0) {
      prevK = 0;
    } else if (k === -d || (k !== d && prev[idx - 1] < prev[idx + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = d === 0 ? 0 : prev[offset + prevK];
    const prevY = d === 0 ? 0 : prevX - prevK;

    while (x > prevX && y > prevY) {
      x--;
      y--;
      matches.push([aStart + x, bStart + y]);
    }
    if (d > 0) {
      x = prevX;
      y = prevY;
    }
  }

  matches.reverse();
  return matches;
}

/**
 * Longest increasing subsequence on an array of `{ aIdx, bIdx }` anchors sorted by `aIdx`.
 */
function lisAnchors(anchors) {
  const len = anchors.length;
  if (len === 0) return [];
  const tails = [];
  const tailIndices = [];
  const prev = new Int32Array(len);
  prev.fill(-1);

  for (let i = 0; i < len; i++) {
    const val = anchors[i].bIdx;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < val) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tailIndices[lo - 1];
    tails[lo] = val;
    tailIndices[lo] = i;
  }

  const out = [];
  let idx = tailIndices[tailIndices.length - 1];
  while (idx !== -1) {
    out.push([anchors[idx].aIdx, anchors[idx].bIdx]);
    idx = prev[idx];
  }
  out.reverse();
  return out;
}

/**
 * Fallback deterministic anchor matcher (patience-style) for very large files
 * where full Myers O(ND) would exceed `maxEditDistance`.
 */
function anchorMatchFallback(a, aStart, aEnd, b, bStart, bEnd, depth = 0) {
  // Trim common prefix and suffix
  const prefix = [];
  while (aStart < aEnd && bStart < bEnd && a[aStart] === b[bStart]) {
    prefix.push([aStart, bStart]);
    aStart++;
    bStart++;
  }
  const suffix = [];
  while (aEnd > aStart && bEnd > bStart && a[aEnd - 1] === b[bEnd - 1]) {
    suffix.push([aEnd - 1, bEnd - 1]);
    aEnd--;
    bEnd--;
  }
  suffix.reverse();

  const n = aEnd - aStart;
  const m = bEnd - bStart;
  if (n === 0 || m === 0) return [...prefix, ...suffix];

  // Try fast Myers on small sub-slices
  if (n + m <= 400) {
    const res = myersMatch(a, aStart, aEnd, b, bStart, bEnd, 200);
    if (res) return [...prefix, ...res, ...suffix];
  }

  if (depth >= 8) {
    return [...prefix, ...suffix];
  }

  // Find lines unique in both slices
  const leftCounts = new Map();
  for (let i = aStart; i < aEnd; i++) {
    const id = a[i];
    const info = leftCounts.get(id);
    if (!info) leftCounts.set(id, { count: 1, index: i });
    else info.count++;
  }
  const rightCounts = new Map();
  for (let j = bStart; j < bEnd; j++) {
    const id = b[j];
    const info = rightCounts.get(id);
    if (!info) rightCounts.set(id, { count: 1, index: j });
    else info.count++;
  }

  const unique = [];
  for (let i = aStart; i < aEnd; i++) {
    const id = a[i];
    const lc = leftCounts.get(id);
    const rc = rightCounts.get(id);
    if (lc && lc.count === 1 && rc && rc.count === 1) {
      unique.push({ aIdx: i, bIdx: rc.index });
    }
  }

  const anchors = lisAnchors(unique);
  if (anchors.length === 0) {
    return [...prefix, ...suffix];
  }

  const middle = [];
  let curA = aStart;
  let curB = bStart;
  for (const [ai, bi] of anchors) {
    if (curA < ai && curB < bi) {
      const sub = anchorMatchFallback(a, curA, ai, b, curB, bi, depth + 1);
      for (const p of sub) middle.push(p);
    }
    middle.push([ai, bi]);
    curA = ai + 1;
    curB = bi + 1;
  }
  if (curA < aEnd && curB < bEnd) {
    const sub = anchorMatchFallback(a, curA, aEnd, b, curB, bEnd, depth + 1);
    for (const p of sub) middle.push(p);
  }

  return [...prefix, ...middle, ...suffix];
}

function makeLineEntry(rawLines, index) {
  const raw = rawLines[index];
  return { number: index + 1, text: raw, rawText: raw };
}

function sliceLineEntries(rawLines, start, end) {
  const out = [];
  for (let i = start; i < end; i++) {
    out.push(makeLineEntry(rawLines, i));
  }
  return out;
}

function allBlank(rawLines, start, end) {
  for (let i = start; i < end; i++) {
    if (rawLines[i].trim() !== '') return false;
  }
  return true;
}

/**
 * Compute ordered line-level diff blocks between `leftText` and `rightText`.
 *
 * Each block has shape:
 * {
 *   id: string,
 *   type: 'equal' | 'modify' | 'insert' | 'delete',
 *   leftStart: number,   // 1-based line number
 *   leftLines: [{ number, text, rawText }],
 *   rightStart: number,  // 1-based line number
 *   rightLines: [{ number, text, rawText }]
 * }
 */
export function computeDiffBlocks(leftText, rightText, options = {}) {
  const {
    whitespaceMode = 'none',
    maxEditDistance = DEFAULT_MAX_EDIT_DISTANCE,
  } = options;

  const leftRaw = splitLines(leftText);
  const rightRaw = splitLines(rightText);

  if (leftRaw.length === 0 && rightRaw.length === 0) {
    return [];
  }

  const ignoreBlank = whitespaceMode === 'ignore-blank';
  const leftComp = [];
  const leftMap = [];
  for (let i = 0; i < leftRaw.length; i++) {
    if (ignoreBlank && leftRaw[i].trim() === '') continue;
    leftComp.push(normalizeLine(leftRaw[i], whitespaceMode));
    leftMap.push(i);
  }

  const rightComp = [];
  const rightMap = [];
  for (let i = 0; i < rightRaw.length; i++) {
    if (ignoreBlank && rightRaw[i].trim() === '') continue;
    rightComp.push(normalizeLine(rightRaw[i], whitespaceMode));
    rightMap.push(i);
  }

  // Trim common prefix and suffix on comparison arrays
  let pStart = 0;
  const maxPrefix = Math.min(leftComp.length, rightComp.length);
  while (pStart < maxPrefix && leftComp[pStart] === rightComp[pStart]) {
    pStart++;
  }
  let leftEnd = leftComp.length;
  let rightEnd = rightComp.length;
  while (
    leftEnd > pStart &&
    rightEnd > pStart &&
    leftComp[leftEnd - 1] === rightComp[rightEnd - 1]
  ) {
    leftEnd--;
    rightEnd--;
  }

  const compMatches = [];
  for (let i = 0; i < pStart; i++) compMatches.push([i, i]);

  if (leftEnd > pStart && rightEnd > pStart) {
    const { a, b } = internSequences(
      leftComp.slice(pStart, leftEnd),
      rightComp.slice(pStart, rightEnd)
    );
    const n = a.length;
    const m = b.length;
    let midMatches = null;
    if (n + m <= maxEditDistance * 2) {
      midMatches = myersMatch(a, 0, n, b, 0, m, maxEditDistance);
    }
    if (!midMatches) {
      midMatches = anchorMatchFallback(a, 0, n, b, 0, m);
    }
    for (const [ai, bi] of midMatches) {
      compMatches.push([pStart + ai, pStart + bi]);
    }
  }

  const suffixLen = leftComp.length - leftEnd;
  for (let i = 0; i < suffixLen; i++) {
    compMatches.push([leftEnd + i, rightEnd + i]);
  }

  // Map matches back to raw line indices and build merged blocks
  const blocks = [];
  const pushBlock = (type, lStart, lEnd, rStart, rEnd) => {
    if (lStart === lEnd && rStart === rEnd) return;
    const prev = blocks[blocks.length - 1];
    if (prev && prev.type === 'equal' && type === 'equal') {
      for (let i = lStart; i < lEnd; i++) {
        prev.leftLines.push(makeLineEntry(leftRaw, i));
      }
      for (let j = rStart; j < rEnd; j++) {
        prev.rightLines.push(makeLineEntry(rightRaw, j));
      }
      return;
    }
    blocks.push({
      id: `b-${blocks.length}`,
      type,
      leftStart: lStart + 1,
      leftLines: sliceLineEntries(leftRaw, lStart, lEnd),
      rightStart: rStart + 1,
      rightLines: sliceLineEntries(rightRaw, rStart, rEnd),
    });
  };

  const emitGap = (lStart, lEnd, rStart, rEnd) => {
    if (lStart === lEnd && rStart === rEnd) return;
    if (
      ignoreBlank &&
      allBlank(leftRaw, lStart, lEnd) &&
      allBlank(rightRaw, rStart, rEnd)
    ) {
      pushBlock('equal', lStart, lEnd, rStart, rEnd);
      return;
    }
    const hasLeft = lEnd > lStart;
    const hasRight = rEnd > rStart;
    const type = hasLeft && hasRight ? 'modify' : hasRight ? 'insert' : 'delete';
    pushBlock(type, lStart, lEnd, rStart, rEnd);
  };

  let curL = 0;
  let curR = 0;
  for (const [ciL, ciR] of compMatches) {
    const rawL = leftMap[ciL];
    const rawR = rightMap[ciR];
    emitGap(curL, rawL, curR, rawR);
    pushBlock('equal', rawL, rawL + 1, rawR, rawR + 1);
    curL = rawL + 1;
    curR = rawR + 1;
  }
  emitGap(curL, leftRaw.length, curR, rightRaw.length);

  // Re-index IDs cleanly after merging
  for (let i = 0; i < blocks.length; i++) {
    blocks[i].id = `b-${i}`;
  }

  return blocks;
}

/**
 * Tokenize a line into words, numbers, whitespace runs, Han chars, and punctuation.
 */
export function tokenizeLine(text) {
  if (!text) return [];
  const matches = String(text).match(TOKEN_RE);
  return matches || [];
}

function mergeSegments(segments) {
  const out = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.changed === seg.changed) {
      prev.text += seg.text;
    } else {
      out.push({ text: seg.text, changed: seg.changed });
    }
  }
  return out;
}

/**
 * Compute word/token-level intraline diff between two lines using LCS on tokens
 * so multiple separate edits on the same line each get their own highlight range.
 *
 * Returns `{ left: [{ text, changed }], right: [{ text, changed }] }`.
 */
export function computeIntralineDiff(leftText, rightText, options = {}) {
  const { maxCells = DEFAULT_MAX_INTRALINE_CELLS } = options;
  const lt = leftText == null ? '' : String(leftText);
  const rt = rightText == null ? '' : String(rightText);

  if (lt === rt) {
    return {
      left: lt ? [{ text: lt, changed: false }] : [],
      right: rt ? [{ text: rt, changed: false }] : [],
    };
  }
  if (!lt) {
    return {
      left: [],
      right: [{ text: rt, changed: true }],
    };
  }
  if (!rt) {
    return {
      left: [{ text: lt, changed: true }],
      right: [],
    };
  }

  const aTokens = tokenizeLine(lt);
  const bTokens = tokenizeLine(rt);

  let prefix = 0;
  const maxP = Math.min(aTokens.length, bTokens.length);
  while (prefix < maxP && aTokens[prefix] === bTokens[prefix]) {
    prefix++;
  }

  let aEnd = aTokens.length;
  let bEnd = bTokens.length;
  while (
    aEnd > prefix &&
    bEnd > prefix &&
    aTokens[aEnd - 1] === bTokens[bEnd - 1]
  ) {
    aEnd--;
    bEnd--;
  }

  const leftSegs = [];
  const rightSegs = [];

  for (let i = 0; i < prefix; i++) {
    leftSegs.push({ text: aTokens[i], changed: false });
    rightSegs.push({ text: bTokens[i], changed: false });
  }

  const n = aEnd - prefix;
  const m = bEnd - prefix;

  if (n > 0 && m > 0) {
    if (n * m <= maxCells) {
      const aMid = aTokens.slice(prefix, aEnd);
      const bMid = bTokens.slice(prefix, bEnd);
      const { a, b } = internSequences(aMid, bMid);

      // Standard LCS DP table (Uint32Array rows for low memory overhead)
      const cols = m + 1;
      const dp = new Int32Array((n + 1) * cols);
      for (let i = n - 1; i >= 0; i--) {
        const row = i * cols;
        const nextRow = (i + 1) * cols;
        const ai = a[i];
        for (let j = m - 1; j >= 0; j--) {
          if (ai === b[j]) {
            dp[row + j] = dp[nextRow + j + 1] + 1;
          } else {
            const down = dp[nextRow + j];
            const right = dp[row + j + 1];
            dp[row + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (a[i] === b[j]) {
          leftSegs.push({ text: aMid[i], changed: false });
          rightSegs.push({ text: bMid[j], changed: false });
          i++;
          j++;
        } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
          leftSegs.push({ text: aMid[i], changed: true });
          i++;
        } else {
          rightSegs.push({ text: bMid[j], changed: true });
          j++;
        }
      }
      while (i < n) {
        leftSegs.push({ text: aMid[i], changed: true });
        i++;
      }
      while (j < m) {
        rightSegs.push({ text: bMid[j], changed: true });
        j++;
      }
    } else {
      // Guard fallback for extremely long single lines
      for (let i = prefix; i < aEnd; i++) {
        leftSegs.push({ text: aTokens[i], changed: true });
      }
      for (let j = prefix; j < bEnd; j++) {
        rightSegs.push({ text: bTokens[j], changed: true });
      }
    }
  } else if (n > 0) {
    for (let i = prefix; i < aEnd; i++) {
      leftSegs.push({ text: aTokens[i], changed: true });
    }
  } else if (m > 0) {
    for (let j = prefix; j < bEnd; j++) {
      rightSegs.push({ text: bTokens[j], changed: true });
    }
  }

  for (let i = aEnd; i < aTokens.length; i++) {
    leftSegs.push({ text: aTokens[i], changed: false });
  }
  for (let j = bEnd; j < bTokens.length; j++) {
    rightSegs.push({ text: bTokens[j], changed: false });
  }

  return {
    left: mergeSegments(leftSegs),
    right: mergeSegments(rightSegs),
  };
}

function hasExpandedId(expandedIds, id) {
  if (!expandedIds) return false;
  if (expandedIds instanceof Set) return expandedIds.has(id);
  if (Array.isArray(expandedIds)) return expandedIds.includes(id);
  return Boolean(expandedIds[id]);
}

/**
 * Transform diff blocks into display blocks by collapsing long `'equal'`
 * runs into `{ type: 'fold', id, count, hiddenLines, ... }` placeholders.
 */
export function buildDisplayBlocks(
  blocks,
  {
    collapseUnchanged = false,
    contextLines = 3,
    minFoldLines = DEFAULT_FOLD_MIN_LINES,
    expandedIds = new Set(),
  } = {}
) {
  if (!Array.isArray(blocks) || blocks.length === 0) return [];
  if (!collapseUnchanged) return blocks;

  const hasChanges = blocks.some((b) => b.type !== 'equal');
  if (!hasChanges) return blocks;

  const ctx = Math.max(0, Math.floor(contextLines));
  const out = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.type !== 'equal') {
      out.push(block);
      continue;
    }

    const isFirst = i === 0;
    const isLast = i === blocks.length - 1;
    const keepStart = isFirst ? 0 : ctx;
    const keepEnd = isLast ? 0 : ctx;

    const lLen = block.leftLines.length;
    const rLen = block.rightLines.length;
    const hiddenLeftCount = lLen - keepStart - keepEnd;
    const hiddenRightCount = rLen - keepStart - keepEnd;
    const minHidden = Math.min(hiddenLeftCount, hiddenRightCount);
    const maxHidden = Math.max(hiddenLeftCount, hiddenRightCount);

    if (maxHidden < minFoldLines || minHidden < 0) {
      out.push(block);
      continue;
    }

    const foldId = `fold-${block.id}`;
    if (hasExpandedId(expandedIds, foldId)) {
      out.push({ ...block, foldId, expanded: true });
      continue;
    }

    const lHeadEnd = Math.min(keepStart, lLen);
    const rHeadEnd = Math.min(keepStart, rLen);
    const lTailStart = Math.max(lHeadEnd, lLen - keepEnd);
    const rTailStart = Math.max(rHeadEnd, rLen - keepEnd);

    if (lHeadEnd > 0 || rHeadEnd > 0) {
      out.push({
        id: `${block.id}-head`,
        type: 'equal',
        leftStart: block.leftStart,
        leftLines: block.leftLines.slice(0, lHeadEnd),
        rightStart: block.rightStart,
        rightLines: block.rightLines.slice(0, rHeadEnd),
      });
    }

    const hiddenLeftLines = block.leftLines.slice(lHeadEnd, lTailStart);
    const hiddenRightLines = block.rightLines.slice(rHeadEnd, rTailStart);
    const count = Math.max(hiddenLeftLines.length, hiddenRightLines.length);

    out.push({
      id: foldId,
      type: 'fold',
      count,
      leftStart:
        hiddenLeftLines.length > 0
          ? hiddenLeftLines[0].number
          : block.leftStart + lHeadEnd,
      rightStart:
        hiddenRightLines.length > 0
          ? hiddenRightLines[0].number
          : block.rightStart + rHeadEnd,
      hiddenLines:
        hiddenRightLines.length >= hiddenLeftLines.length
          ? hiddenRightLines
          : hiddenLeftLines,
      hiddenLeftLines,
      hiddenRightLines,
    });

    if (lTailStart < lLen || rTailStart < rLen) {
      const tailLeft = block.leftLines.slice(lTailStart);
      const tailRight = block.rightLines.slice(rTailStart);
      out.push({
        id: `${block.id}-tail`,
        type: 'equal',
        leftStart:
          tailLeft.length > 0 ? tailLeft[0].number : block.leftStart + lLen,
        leftLines: tailLeft,
        rightStart:
          tailRight.length > 0 ? tailRight[0].number : block.rightStart + rLen,
        rightLines: tailRight,
      });
    }
  }

  return out;
}

/**
 * Find all occurrences of `query` across diff blocks (both left and right sides).
 * Skips `fold` blocks so match navigation targets visible lines.
 */
export function findDiffMatches(blocks, query, { caseSensitive = false } = {}) {
  if (!Array.isArray(blocks) || !query) return [];
  const rawQuery = String(query);
  const needle = caseSensitive ? rawQuery : rawQuery.toLowerCase();
  const matches = [];

  const scanLines = (blockId, side, lines) => {
    if (!Array.isArray(lines)) return;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const text = line.rawText ?? line.text ?? '';
      const haystack = caseSensitive ? text : text.toLowerCase();
      let from = 0;
      while (from <= haystack.length - needle.length) {
        const idx = haystack.indexOf(needle, from);
        if (idx === -1) break;
        matches.push({
          id: `${blockId}:${side}:${line.number}:${idx}`,
          blockId,
          side,
          lineNumber: line.number,
          lineIndex: li,
          start: idx,
          end: idx + needle.length,
          text: text.slice(idx, idx + needle.length),
        });
        from = idx + Math.max(1, needle.length);
      }
    }
  };

  for (const block of blocks) {
    if (!block || block.type === 'fold') continue;
    scanLines(block.id, 'left', block.leftLines);
    scanLines(block.id, 'right', block.rightLines);
  }

  return matches;
}

/**
 * Summarize added/deleted line counts and change block counts from blocks.
 */
export function computeDiffStats(blocks) {
  let added = 0;
  let deleted = 0;
  let modifiedBlocks = 0;
  let totalChanges = 0;

  if (!Array.isArray(blocks)) {
    return { added, deleted, modifiedBlocks, totalChanges };
  }

  for (const block of blocks) {
    if (!block || block.type === 'equal' || block.type === 'fold') continue;
    totalChanges++;
    if (block.type === 'insert') {
      added += block.rightLines.length;
    } else if (block.type === 'delete') {
      deleted += block.leftLines.length;
    } else if (block.type === 'modify') {
      modifiedBlocks++;
      added += block.rightLines.length;
      deleted += block.leftLines.length;
    }
  }

  return { added, deleted, modifiedBlocks, totalChanges };
}

const VALID_DECISIONS = new Set([
  'left',
  'right',
  'left+right',
  'right+left',
  'none',
  'unresolved',
]);

const VALID_SIDE_STATES = new Set(['pending', 'accepted', 'ignored', 'none']);

function readDecision(decisions, id) {
  if (!decisions) return undefined;
  if (decisions instanceof Map) return decisions.get(id);
  return Object.prototype.hasOwnProperty.call(decisions, id)
    ? decisions[id]
    : undefined;
}

function getBlockLinesSafe(block) {
  const base = Array.isArray(block?.baseLines) ? block.baseLines : [];
  const left = Array.isArray(block?.leftLines) ? block.leftLines : [];
  const right = Array.isArray(block?.rightLines) ? block.rightLines : [];
  return { base, left, right };
}

function isPlainStateObject(value) {
  return (
    value != null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.leftState === 'string' &&
    typeof value.rightState === 'string' &&
    VALID_SIDE_STATES.has(value.leftState) &&
    VALID_SIDE_STATES.has(value.rightState)
  );
}

export function blockStatesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.leftState !== b.leftState || a.rightState !== b.rightState) return false;
  const ao = Array.isArray(a.order) ? a.order : [];
  const bo = Array.isArray(b.order) ? b.order : [];
  if (ao.length !== bo.length) return false;
  for (let i = 0; i < ao.length; i++) {
    if (ao[i] !== bo[i]) return false;
  }
  return true;
}

/**
 * Create the initial IDEA-style per-block resolution state.
 *
 * State shape:
 * `{ leftState: 'pending'|'accepted'|'ignored'|'none', rightState: 'pending'|'accepted'|'ignored'|'none', order: ('left'|'right')[] }`
 *
 * - Normal 2-rev diffs:
 *   - Pure `insert` (`leftLines.length === 0`): Left stays calm (`leftState: 'none'`)
 *     and Right drives the funnel & trigger (`rightState: 'pending'`).
 *   - `modify` and `delete` (Left has lines): BOTH sides participate
 *     (`leftState: 'pending', rightState: 'pending'`) so users see arrows and
 *     funnels on both sides and can choose Left or Right directly.
 * - True 3-way diffs (`baseText != null`):
 *   - `left-change`: `leftState: 'pending', rightState: 'none'`
 *   - `right-change`: `leftState: 'none', rightState: 'pending'`
 *   - `conflict`: `leftState: 'pending', rightState: 'pending'`
 */
export function createInitialBlockState(block) {
  if (!block || block.type === 'equal' || block.type === 'fold') {
    return { leftState: 'none', rightState: 'none', order: [] };
  }

  if (block.type === 'conflict') {
    return { leftState: 'pending', rightState: 'pending', order: [] };
  }

  if (block.type === 'left-change') {
    return { leftState: 'pending', rightState: 'none', order: [] };
  }

  if (block.type === 'right-change') {
    return { leftState: 'none', rightState: 'pending', order: [] };
  }

  // Normal 2-rev diffs: pure insert stays 1-sided right; modify/delete are bidirectional
  const { left } = getBlockLinesSafe(block);
  if (block.type === 'insert' && left.length === 0) {
    return { leftState: 'none', rightState: 'pending', order: [] };
  }

  return { leftState: 'pending', rightState: 'pending', order: [] };
}

/**
 * Normalize either a new state object or a legacy string decision into a
 * valid per-block resolution state object.
 */
export function normalizeBlockState(block, rawState) {
  const initial = createInitialBlockState(block);
  if (!block || block.type === 'equal' || block.type === 'fold') {
    return initial;
  }

  if (isPlainStateObject(rawState)) {
    const order = Array.isArray(rawState.order)
      ? rawState.order.filter((s) => s === 'left' || s === 'right')
      : [];
    // Deduplicate order while preserving insertion order
    const dedupOrder = [];
    for (const s of order) {
      if (!dedupOrder.includes(s)) dedupOrder.push(s);
    }
    return {
      leftState: rawState.leftState,
      rightState: rawState.rightState,
      order: dedupOrder,
    };
  }

  if (typeof rawState === 'string' && VALID_DECISIONS.has(rawState)) {
    const { left, right } = getBlockLinesSafe(block);
    const hasLeft = left.length > 0;
    const hasRight = right.length > 0;
    switch (rawState) {
      case 'left':
        return {
          leftState: hasLeft || initial.leftState !== 'none' ? 'accepted' : 'none',
          rightState: initial.rightState !== 'none' ? 'ignored' : 'none',
          order: hasLeft ? ['left'] : [],
        };
      case 'right':
        return {
          leftState: initial.leftState !== 'none' ? 'ignored' : 'none',
          rightState: hasRight || initial.rightState !== 'none' ? 'accepted' : 'none',
          order: hasRight ? ['right'] : [],
        };
      case 'left+right':
        return {
          leftState: 'accepted',
          rightState: 'accepted',
          order: [
            ...(hasLeft ? ['left'] : []),
            ...(hasRight ? ['right'] : []),
          ],
        };
      case 'right+left':
        return {
          leftState: 'accepted',
          rightState: 'accepted',
          order: [
            ...(hasRight ? ['right'] : []),
            ...(hasLeft ? ['left'] : []),
          ],
        };
      case 'none':
        return {
          leftState: initial.leftState !== 'none' ? 'ignored' : 'none',
          rightState: initial.rightState !== 'none' ? 'ignored' : 'none',
          order: [],
        };
      case 'unresolved':
      default:
        return initial;
    }
  }

  return initial;
}

function isBlockResolved(state) {
  return state.leftState !== 'pending' && state.rightState !== 'pending';
}

function isBlockFullyPending(block, state) {
  const initial = createInitialBlockState(block);
  const leftPending = initial.leftState === 'pending' && state.leftState === 'pending';
  const rightPending = initial.rightState === 'pending' && state.rightState === 'pending';
  const applicableLeft = initial.leftState === 'pending';
  const applicableRight = initial.rightState === 'pending';
  if (!applicableLeft && !applicableRight) return false;
  if (applicableLeft && !leftPending) return false;
  if (applicableRight && !rightPending) return false;
  return state.order.length === 0;
}

function isBlockPartiallyResolved(block, state) {
  const initial = createInitialBlockState(block);
  const hasAnyPending = state.leftState === 'pending' || state.rightState === 'pending';
  if (!hasAnyPending) return false;
  return !isBlockFullyPending(block, state);
}

/**
 * Apply an IDEA bridge action to a single block state.
 *
 * Actions: `'accept-left' | 'ignore-left' | 'accept-right' | 'ignore-right' | 'reopen' | 'reset'`.
 * Options: `{ append?: boolean }` (for Shift+Click smart append on modify/conflict blocks).
 */
export function applyBlockAction(block, currentState, action, options = {}) {
  const initial = createInitialBlockState(block);
  if (!block || block.type === 'equal' || block.type === 'fold') {
    return initial;
  }

  if (action === 'reopen' || action === 'reset') {
    return initial;
  }

  const state = normalizeBlockState(block, currentState);
  const append = Boolean(options && options.append);
  const { left, right } = getBlockLinesSafe(block);
  const hasLeft = left.length > 0;
  const hasRight = right.length > 0;
  const isConflict = block.type === 'conflict';
  const isLeftChange = block.type === 'left-change';
  const isRightChange = block.type === 'right-change';
  const isTwoRev = !isConflict && !isLeftChange && !isRightChange;

  // Normal 2-rev diffs: pure right insert stays 1-sided; modify/delete are bidirectional.
  if (isTwoRev) {
    if (!hasLeft && hasRight) {
      if (action === 'accept-right') {
        return {
          leftState: 'none',
          rightState: 'accepted',
          order: ['right'],
        };
      }
      if (action === 'ignore-right') {
        return {
          leftState: 'none',
          rightState: 'ignored',
          order: [],
        };
      }
      if (action === 'accept-left') {
        return {
          leftState: 'none',
          rightState: 'ignored',
          order: [],
        };
      }
      if (action === 'ignore-left') {
        return {
          leftState: 'none',
          rightState: 'accepted',
          order: ['right'],
        };
      }
      return state;
    }

    if (action === 'accept-right') {
      if (append && hasLeft && hasRight) {
        return { leftState: 'accepted', rightState: 'accepted', order: ['left', 'right'] };
      }
      return {
        leftState: 'ignored',
        rightState: 'accepted',
        order: hasRight ? ['right'] : [],
      };
    }
    if (action === 'ignore-right') {
      return {
        leftState: 'accepted',
        rightState: 'ignored',
        order: hasLeft ? ['left'] : [],
      };
    }
    if (action === 'accept-left') {
      if (append && hasLeft && hasRight) {
        return { leftState: 'accepted', rightState: 'accepted', order: ['left', 'right'] };
      }
      return {
        leftState: 'accepted',
        rightState: 'ignored',
        order: hasLeft ? ['left'] : [],
      };
    }
    if (action === 'ignore-left') {
      return {
        leftState: 'ignored',
        rightState: 'accepted',
        order: hasRight ? ['right'] : [],
      };
    }
    return state;
  }

  // True 3-way left-change: Left drives all actions (insert, delete, or modify)
  if (isLeftChange) {
    if (action === 'accept-left') {
      if (append && hasLeft && hasRight) {
        return { leftState: 'accepted', rightState: 'none', order: ['right', 'left'] };
      }
      return {
        leftState: 'accepted',
        rightState: 'none',
        order: hasLeft ? ['left'] : [],
      };
    }
    if (action === 'ignore-left') {
      return {
        leftState: 'ignored',
        rightState: 'none',
        order: hasRight ? ['right'] : [],
      };
    }
    return state;
  }

  // True 3-way right-change: Right drives all actions (insert, delete, or modify)
  if (isRightChange) {
    if (action === 'accept-right') {
      if (append && hasLeft && hasRight) {
        return { leftState: 'none', rightState: 'accepted', order: ['left', 'right'] };
      }
      return {
        leftState: 'none',
        rightState: 'accepted',
        order: hasRight ? ['right'] : [],
      };
    }
    if (action === 'ignore-right') {
      return {
        leftState: 'none',
        rightState: 'ignored',
        order: hasLeft ? ['left'] : [],
      };
    }
    return state;
  }

  // True 3-way conflict: per-side lifecycle + smart append when accepting second side
  const baseOrder = state.order.filter((s) => s === 'left' || s === 'right');

  if (action === 'accept-left') {
    if (state.leftState !== 'pending') return state;
    if (append && state.rightState === 'pending') {
      return {
        leftState: 'accepted',
        rightState: 'accepted',
        order: ['left', 'right'],
      };
    }
    const nextOrder = baseOrder.includes('left')
      ? baseOrder
      : [...baseOrder, 'left'];
    return {
      leftState: 'accepted',
      rightState: state.rightState,
      order: nextOrder,
    };
  }

  if (action === 'accept-right') {
    if (state.rightState !== 'pending') return state;
    if (append && state.leftState === 'pending') {
      return {
        leftState: 'accepted',
        rightState: 'accepted',
        order: ['right', 'left'],
      };
    }
    const nextOrder = baseOrder.includes('right')
      ? baseOrder
      : [...baseOrder, 'right'];
    return {
      leftState: state.leftState,
      rightState: 'accepted',
      order: nextOrder,
    };
  }

  if (action === 'ignore-left') {
    if (state.leftState !== 'pending') return state;
    return {
      leftState: 'ignored',
      rightState: state.rightState,
      order: baseOrder.filter((s) => s !== 'left'),
    };
  }

  if (action === 'ignore-right') {
    if (state.rightState !== 'pending') return state;
    return {
      leftState: state.leftState,
      rightState: 'ignored',
      order: baseOrder.filter((s) => s !== 'right'),
    };
  }

  return state;
}

/**
 * Apply all pending non-conflicting changes from `'left'`, `'right'`, or `'both'`.
 * Leaves `block.type === 'conflict'` untouched (exact IDEA Magic-Merge behavior).
 */
export function applyNonConflicting(blocks, stateMap = {}, side = 'both') {
  const next = {};
  if (stateMap instanceof Map) {
    for (const [k, v] of stateMap.entries()) next[k] = v;
  } else if (stateMap && typeof stateMap === 'object') {
    for (const [k, v] of Object.entries(stateMap)) next[k] = v;
  }

  if (!Array.isArray(blocks)) return next;

  for (const block of blocks) {
    if (!block || block.type === 'equal' || block.type === 'fold') continue;
    if (block.type === 'conflict') continue;

    const current = normalizeBlockState(block, next[block.id]);
    if (isBlockResolved(current)) continue;

    let action = null;
    const isTwoRev =
      block.type === 'modify' || block.type === 'insert' || block.type === 'delete';

    if (side === 'left') {
      if (isTwoRev) {
        if (current.leftState === 'pending') action = 'accept-left';
        else if (current.rightState === 'pending') action = 'ignore-right';
      } else if (current.leftState === 'pending') {
        action = 'accept-left';
      }
    } else if (side === 'right') {
      if (current.rightState === 'pending') action = 'accept-right';
    } else {
      // 'both': apply whichever non-conflicting side owns the change
      if (block.type === 'left-change') {
        if (current.leftState === 'pending') action = 'accept-left';
      } else if (current.rightState === 'pending') {
        action = 'accept-right';
      } else if (current.leftState === 'pending') {
        action = 'accept-left';
      }
    }

    if (!action) continue;
    const updated = applyBlockAction(block, current, action);
    const initial = createInitialBlockState(block);
    if (blockStatesEqual(updated, initial)) {
      delete next[block.id];
    } else {
      next[block.id] = updated;
    }
  }

  return next;
}

function normalizedLinesEqual(linesA, linesB, whitespaceMode) {
  if (linesA.length !== linesB.length) {
    if (whitespaceMode !== 'ignore-blank') return false;
    const fA = linesA
      .map((l) => l.rawText ?? l.text ?? '')
      .filter((t) => t.trim() !== '')
      .map((t) => normalizeLine(t, whitespaceMode));
    const fB = linesB
      .map((l) => l.rawText ?? l.text ?? '')
      .filter((t) => t.trim() !== '')
      .map((t) => normalizeLine(t, whitespaceMode));
    if (fA.length !== fB.length) return false;
    for (let i = 0; i < fA.length; i++) {
      if (fA[i] !== fB[i]) return false;
    }
    return true;
  }
  for (let i = 0; i < linesA.length; i++) {
    const a = normalizeLine(linesA[i].rawText ?? linesA[i].text ?? '', whitespaceMode);
    const b = normalizeLine(linesB[i].rawText ?? linesB[i].text ?? '', whitespaceMode);
    if (a !== b) return false;
  }
  return true;
}

function extractBaseHunks(blocks, side) {
  const hunks = [];
  for (const b of blocks) {
    if (b.type === 'equal') continue;
    const bStart = b.leftStart - 1;
    const bLen = b.leftLines.length;
    const bEnd = bStart + bLen;
    const tStart = b.rightStart - 1;
    const tLen = b.rightLines.length;
    hunks.push({
      side,
      bStart,
      bEnd,
      bLen,
      tStart,
      tLen,
      tEnd: tStart + tLen,
    });
  }
  return hunks;
}

function hunksConflict(a, b) {
  // Pure insertions at the exact same base position collide
  if (a.bStart === a.bEnd && b.bStart === b.bEnd) {
    return a.bStart === b.bStart;
  }
  // Standard strict overlap in base line coordinates (also catches insert strictly inside range)
  return a.bStart < b.bEnd && b.bStart < a.bEnd;
}

/**
 * Compute ordered 3-way blocks for IDEA's 3-column viewer (`Left | Result | Right`).
 *
 * - When `baseText != null` (true 3-way merge/conflict): diffs `base -> left` and
 *   `base -> right`, merges overlapping base intervals, and emits blocks with
 *   `type` in `'equal' | 'left-change' | 'right-change' | 'conflict'`.
 * - When `baseText == null` (standard 2-revision review in 3-column mode): wraps
 *   `computeDiffBlocks(leftText, rightText, options)` and sets `defaultDecision: 'right'`
 *   on every non-equal block so the middle pane starts as the incoming/right version.
 */
export function computeThreeWayBlocks(baseText, leftText, rightText, options = {}) {
  const { whitespaceMode = 'none' } = options;

  if (baseText == null) {
    const twoWay = computeDiffBlocks(leftText, rightText, options);
    return twoWay.map((block) => ({
      ...block,
      baseStart: 1,
      baseLines: [],
      defaultDecision: block.type === 'equal' ? 'equal' : 'right',
    }));
  }

  const baseRaw = splitLines(baseText);
  const leftRaw = splitLines(leftText);
  const rightRaw = splitLines(rightText);

  if (baseRaw.length === 0 && leftRaw.length === 0 && rightRaw.length === 0) {
    return [];
  }

  const baseToLeft = computeDiffBlocks(baseText, leftText, options);
  const baseToRight = computeDiffBlocks(baseText, rightText, options);

  const leftHunks = extractBaseHunks(baseToLeft, 'left');
  const rightHunks = extractBaseHunks(baseToRight, 'right');

  // Combine and sort hunks by base start, then base end, then side
  const allHunks = [...leftHunks, ...rightHunks].sort((a, b) => {
    if (a.bStart !== b.bStart) return a.bStart - b.bStart;
    if (a.bEnd !== b.bEnd) return a.bEnd - b.bEnd;
    return a.side === 'left' ? -1 : 1;
  });

  // Group overlapping / colliding hunks into clusters
  const clusters = [];
  for (const hunk of allHunks) {
    let target = clusters.length > 0 ? clusters[clusters.length - 1] : null;
    if (
      target &&
      (hunksConflict(
        { bStart: target.bStart, bEnd: target.bEnd },
        hunk
      ) ||
        target.hunks.some((existing) => hunksConflict(existing, hunk)))
    ) {
      target.bStart = Math.min(target.bStart, hunk.bStart);
      target.bEnd = Math.max(target.bEnd, hunk.bEnd);
      target.hunks.push(hunk);
    } else {
      clusters.push({
        bStart: hunk.bStart,
        bEnd: hunk.bEnd,
        hunks: [hunk],
      });
    }
  }

  const blocks = [];
  const pushEqual = (bStart, bEnd, lStart, lEnd, rStart, rEnd) => {
    if (bStart === bEnd && lStart === lEnd && rStart === rEnd) return;
    const prev = blocks[blocks.length - 1];
    if (prev && prev.type === 'equal') {
      for (let i = bStart; i < bEnd; i++) prev.baseLines.push(makeLineEntry(baseRaw, i));
      for (let i = lStart; i < lEnd; i++) prev.leftLines.push(makeLineEntry(leftRaw, i));
      for (let i = rStart; i < rEnd; i++) prev.rightLines.push(makeLineEntry(rightRaw, i));
      return;
    }
    blocks.push({
      id: `b-${blocks.length}`,
      type: 'equal',
      baseStart: bStart + 1,
      baseLines: sliceLineEntries(baseRaw, bStart, bEnd),
      leftStart: lStart + 1,
      leftLines: sliceLineEntries(leftRaw, lStart, lEnd),
      rightStart: rStart + 1,
      rightLines: sliceLineEntries(rightRaw, rStart, rEnd),
      defaultDecision: 'equal',
    });
  };

  let curB = 0;
  let curL = 0;
  let curR = 0;

  for (const cluster of clusters) {
    const gap = cluster.bStart - curB;
    if (gap > 0) {
      pushEqual(curB, curB + gap, curL, curL + gap, curR, curR + gap);
      curB += gap;
      curL += gap;
      curR += gap;
    }

    const bLen = cluster.bEnd - cluster.bStart;
    const cLeftHunks = cluster.hunks.filter((h) => h.side === 'left');
    const cRightHunks = cluster.hunks.filter((h) => h.side === 'right');

    let lDelta = 0;
    for (const h of cLeftHunks) lDelta += h.tLen - h.bLen;
    let rDelta = 0;
    for (const h of cRightHunks) rDelta += h.tLen - h.bLen;

    const lEnd = Math.max(curL, curL + bLen + lDelta);
    const rEnd = Math.max(curR, curR + bLen + rDelta);

    const bLines = sliceLineEntries(baseRaw, cluster.bStart, cluster.bEnd);
    const lLines = sliceLineEntries(leftRaw, curL, lEnd);
    const rLines = sliceLineEntries(rightRaw, curR, rEnd);

    const hasLeft = cLeftHunks.length > 0;
    const hasRight = cRightHunks.length > 0;

    if (hasLeft && hasRight && normalizedLinesEqual(lLines, rLines, whitespaceMode)) {
      pushEqual(cluster.bStart, cluster.bEnd, curL, lEnd, curR, rEnd);
    } else {
      let type;
      let defaultDecision;
      if (hasLeft && hasRight) {
        type = 'conflict';
        defaultDecision = 'unresolved';
      } else if (hasLeft) {
        type = 'left-change';
        defaultDecision = 'left';
      } else {
        type = 'right-change';
        defaultDecision = 'right';
      }
      blocks.push({
        id: `b-${blocks.length}`,
        type,
        baseStart: cluster.bStart + 1,
        baseLines: bLines,
        leftStart: curL + 1,
        leftLines: lLines,
        rightStart: curR + 1,
        rightLines: rLines,
        defaultDecision,
      });
    }

    curB = cluster.bEnd;
    curL = lEnd;
    curR = rEnd;
  }

  // Trailing equal lines
  const tailB = baseRaw.length - curB;
  const tailL = leftRaw.length - curL;
  const tailR = rightRaw.length - curR;
  if (tailB > 0 || tailL > 0 || tailR > 0) {
    pushEqual(
      curB,
      baseRaw.length,
      curL,
      leftRaw.length,
      curR,
      rightRaw.length
    );
  }

  for (let i = 0; i < blocks.length; i++) {
    blocks[i].id = `b-${i}`;
  }

  return blocks;
}

/**
 * Derive a concise legacy-compatible decision string from a resolution state.
 */
function deriveDecisionCode(block, state) {
  if (!block || block.type === 'equal' || block.type === 'fold') return 'equal';
  const order = Array.isArray(state.order) ? state.order : [];
  if (order.length === 2) {
    return order[0] === 'left' ? 'left+right' : 'right+left';
  }
  if (order.length === 1) {
    return order[0];
  }
  if (!isBlockResolved(state)) {
    return 'unresolved';
  }
  return 'none';
}

/**
 * Return the resolved line entries for a 3-way block given a state object
 * or legacy decision string.
 */
export function getBlockResultLines(block, decisionOrState) {
  if (!block) return [];
  const { base, left, right } = getBlockLinesSafe(block);

  if (block.type === 'equal' || decisionOrState === 'equal') {
    return right.length > 0 ? right : left;
  }

  if (typeof decisionOrState === 'string') {
    switch (decisionOrState) {
      case 'left':
        return left;
      case 'right':
        return right;
      case 'left+right':
        return [...left, ...right];
      case 'right+left':
        return [...right, ...left];
      case 'none':
      case 'unresolved':
        return [];
      default: {
        const fallback = block.defaultDecision;
        if (fallback && fallback !== decisionOrState && VALID_DECISIONS.has(fallback)) {
          return getBlockResultLines(block, fallback);
        }
        return right;
      }
    }
  }

  const state = normalizeBlockState(block, decisionOrState);
  if (state.order.length > 0) {
    const out = [];
    for (const side of state.order) {
      if (side === 'left') {
        for (const l of left) out.push(l);
      } else if (side === 'right') {
        for (const r of right) out.push(r);
      }
    }
    return out;
  }

  // Nothing accepted yet
  if (isBlockResolved(state)) {
    return [];
  }

  // Pending / unresolved display content in Middle (true IDEA Base-in-Middle feel):
  // - 2-rev insert: empty seam (0 lines)
  // - 2-rev delete / modify: show Left (Base)
  // - 3-way left-change: show Right (which equals Base; empty seam if pure insert)
  // - 3-way right-change: show Left (which equals Base; empty seam if pure insert)
  // - 3-way conflict: show Base lines if present (else 0-line red conflict banner)
  if (block.type === 'conflict') {
    return base;
  }
  if (block.type === 'left-change') {
    return right; // base === right for left-change
  }
  if (block.type === 'right-change') {
    return left; // base === left for right-change
  }
  if (left.length === 0 && right.length > 0) {
    return []; // one-sided right insert starts empty
  }
  return left;
}

function stateSourceLabel(block, state) {
  if (!block || block.type === 'equal' || block.type === 'fold') return '一致';
  const order = Array.isArray(state.order) ? state.order : [];
  const resolved = isBlockResolved(state);
  if (block.type === 'conflict' && !resolved) {
    if (order.length === 1) {
      return order[0] === 'left' ? '已采左侧 · 待处理右侧' : '已采右侧 · 待处理左侧';
    }
    if (state.leftState === 'ignored' || state.rightState === 'ignored') {
      return '待处理冲突';
    }
    return '冲突待选';
  }
  if (!resolved) {
    return '待处理';
  }
  if (order.length === 2) {
    return order[0] === 'left' ? '左侧+右侧' : '右侧+左侧';
  }
  if (order.length === 1) {
    return order[0] === 'left' ? '左侧' : '右侧';
  }
  return '已忽略';
}

/**
 * Assemble sequential middle-pane final output from 3-way blocks + per-block
 * resolution state map (also gracefully accepting legacy string decisions).
 */
export function assembleThreeWayResult(blocks, stateMap = {}) {
  const assembledBlocks = [];
  const byId = Object.create(null);
  const allResultLines = [];
  let nextLineNumber = 1;

  const stats = {
    totalChanges: 0,
    pendingChanges: 0,
    resolvedChanges: 0,
    unresolvedConflicts: 0,
    overriddenCount: 0,
  };

  if (!Array.isArray(blocks) || blocks.length === 0) {
    return {
      blocks: assembledBlocks,
      byId,
      resultLines: allResultLines,
      resultText: '',
      totalResultLines: 0,
      stats,
    };
  }

  for (const block of blocks) {
    if (!block) continue;

    if (block.type === 'fold') {
      const hidden = Array.isArray(block.hiddenLines) ? block.hiddenLines : [];
      const resultStart = nextLineNumber;
      const resultLines = hidden.map((entry) => {
        const rawText = entry.rawText ?? entry.text ?? '';
        const item = {
          number: nextLineNumber++,
          text: rawText,
          rawText,
          source: 'equal',
          blockId: block.id,
        };
        allResultLines.push(item);
        return item;
      });
      const state = { leftState: 'none', rightState: 'none', order: [] };
      const meta = {
        block,
        state,
        decision: 'equal',
        leftState: 'none',
        rightState: 'none',
        order: [],
        resolved: true,
        isConflict: false,
        isPending: false,
        isPartiallyResolved: false,
        isUnresolved: false,
        isOverridden: false,
        resultStart,
        resultLines,
        sourceLabel: '一致',
      };
      assembledBlocks.push(meta);
      byId[block.id] = meta;
      continue;
    }

    if (block.type === 'equal') {
      const sourceEntries =
        Array.isArray(block.rightLines) && block.rightLines.length > 0
          ? block.rightLines
          : Array.isArray(block.leftLines)
            ? block.leftLines
            : [];
      const resultStart = nextLineNumber;
      const resultLines = sourceEntries.map((entry) => {
        const rawText = entry.rawText ?? entry.text ?? '';
        const item = {
          number: nextLineNumber++,
          text: rawText,
          rawText,
          source: 'equal',
          blockId: block.id,
        };
        allResultLines.push(item);
        return item;
      });
      const state = { leftState: 'none', rightState: 'none', order: [] };
      const meta = {
        block,
        state,
        decision: 'equal',
        leftState: 'none',
        rightState: 'none',
        order: [],
        resolved: true,
        isConflict: false,
        isPending: false,
        isPartiallyResolved: false,
        isUnresolved: false,
        isOverridden: false,
        resultStart,
        resultLines,
        sourceLabel: '一致',
      };
      assembledBlocks.push(meta);
      byId[block.id] = meta;
      continue;
    }

    // Non-equal block
    const initial = createInitialBlockState(block);
    const rawEntry = readDecision(stateMap, block.id);
    const state = normalizeBlockState(block, rawEntry);
    const isConflict = block.type === 'conflict';
    const resolved = isBlockResolved(state);
    const isPending = isBlockFullyPending(block, state);
    const isPartiallyResolved = isBlockPartiallyResolved(block, state);
    const isOverridden = !blockStatesEqual(state, initial);
    const isUnresolved = isConflict && !resolved;
    const decision = deriveDecisionCode(block, state);

    stats.totalChanges++;
    if (resolved) stats.resolvedChanges++;
    else stats.pendingChanges++;
    if (isConflict && !resolved) stats.unresolvedConflicts++;
    if (isOverridden) stats.overriddenCount++;

    const resultStart = nextLineNumber;
    const { left, right } = getBlockLinesSafe(block);
    const resultLines = [];

    if (state.order.length > 0) {
      for (const side of state.order) {
        const entries = side === 'left' ? left : right;
        for (const entry of entries) {
          const rawText = entry.rawText ?? entry.text ?? '';
          const item = {
            number: nextLineNumber++,
            text: rawText,
            rawText,
            source: side,
            blockId: block.id,
          };
          resultLines.push(item);
          allResultLines.push(item);
        }
      }
    } else if (!resolved) {
      const pendingLines = getBlockResultLines(block, state);
      const pendingSource = isConflict ? 'base' : 'pending';
      for (const entry of pendingLines) {
        const rawText = entry.rawText ?? entry.text ?? '';
        const item = {
          number: nextLineNumber++,
          text: rawText,
          rawText,
          source: pendingSource,
          blockId: block.id,
        };
        resultLines.push(item);
        allResultLines.push(item);
      }
    }

    const meta = {
      block,
      state,
      decision,
      leftState: state.leftState,
      rightState: state.rightState,
      order: state.order,
      resolved,
      isConflict,
      isPending,
      isPartiallyResolved,
      isUnresolved,
      isOverridden,
      resultStart,
      resultLines,
      sourceLabel: stateSourceLabel(block, state),
    };
    assembledBlocks.push(meta);
    byId[block.id] = meta;
  }

  return {
    blocks: assembledBlocks,
    byId,
    resultLines: allResultLines,
    resultText: allResultLines.map((l) => l.rawText).join('\n'),
    totalResultLines: allResultLines.length,
    stats,
  };
}

/**
 * Build a minimal valid unified diff patch targeting ONLY `targetBlockId`
 * from `computeDiffBlocks` output so `git apply --cached` can stage/unstage
 * a single hunk cleanly.
 */
export function buildSingleBlockUnifiedPatch(
  filePath,
  twoWayBlocks,
  targetBlockId,
  { contextLines = 3 } = {}
) {
  if (!filePath || !Array.isArray(twoWayBlocks) || !targetBlockId) return null;
  const idx = twoWayBlocks.findIndex((b) => b && b.id === targetBlockId);
  if (idx === -1) return null;
  const target = twoWayBlocks[idx];
  if (target.type === 'equal' || target.type === 'fold') return null;

  const cleanPath = String(filePath).replace(/\\/g, '/').replace(/^\.\//, '');
  const ctx = Math.max(0, Math.floor(contextLines));

  const prevBlock = idx > 0 ? twoWayBlocks[idx - 1] : null;
  const nextBlock = idx < twoWayBlocks.length - 1 ? twoWayBlocks[idx + 1] : null;

  const beforeLines =
    prevBlock && prevBlock.type === 'equal' && ctx > 0
      ? prevBlock.leftLines.slice(-ctx)
      : [];
  const afterLines =
    nextBlock && nextBlock.type === 'equal' && ctx > 0
      ? nextBlock.leftLines.slice(0, ctx)
      : [];

  const leftChanged = Array.isArray(target.leftLines) ? target.leftLines : [];
  const rightChanged = Array.isArray(target.rightLines) ? target.rightLines : [];

  const oldCount = beforeLines.length + leftChanged.length + afterLines.length;
  const newCount = beforeLines.length + rightChanged.length + afterLines.length;

  const oldStartBase =
    beforeLines.length > 0
      ? beforeLines[0].number
      : leftChanged.length > 0
        ? leftChanged[0].number
        : afterLines.length > 0
          ? afterLines[0].number
          : Math.max(0, (target.leftStart || 1) - 1);
  const newStartBase =
    beforeLines.length > 0
      ? prevBlock.rightLines[prevBlock.rightLines.length - beforeLines.length].number
      : rightChanged.length > 0
        ? rightChanged[0].number
        : afterLines.length > 0
          ? (nextBlock.rightLines[0]?.number || 1)
          : Math.max(0, (target.rightStart || 1) - 1);

  const oldStart = oldCount === 0 ? Math.max(0, (target.leftStart || 1) - 1) : oldStartBase;
  const newStart = newCount === 0 ? Math.max(0, (target.rightStart || 1) - 1) : newStartBase;

  const hunkLines = [];
  for (const l of beforeLines) hunkLines.push(` ${l.rawText ?? l.text ?? ''}`);
  for (const l of leftChanged) hunkLines.push(`-${l.rawText ?? l.text ?? ''}`);
  for (const l of rightChanged) hunkLines.push(`+${l.rawText ?? l.text ?? ''}`);
  for (const l of afterLines) hunkLines.push(` ${l.rawText ?? l.text ?? ''}`);

  return [
    `--- a/${cleanPath}`,
    `+++ b/${cleanPath}`,
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
    ...hunkLines,
    '',
  ].join('\n');
}
