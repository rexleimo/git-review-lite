/**
 * Zero-dependency, XSS-safe Markdown block + inline parser for GitReviewLite.
 * Produces a structured AST rendered declaratively as React elements (never HTML strings).
 */

const SAFE_LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const SAFE_IMAGE_SCHEMES = new Set(['http:', 'https:']);

function stripControlAndSpace(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    // Strip ASCII controls (0..31, 127) and whitespace when sniffing URI schemes
    if (code <= 32 || code === 127) continue;
    out += raw[i];
  }
  return out;
}

/**
 * Sanitize a Markdown link href.
 * Allows ONLY http://, https://, mailto:, #anchors, and single-slash/relative paths.
 * Rejects javascript:, vbscript:, data:, file:, protocol-relative //, and unknown schemes.
 */
export function sanitizeLinkUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // Check for dangerous control-char-obfuscated schemes first
  const sniff = stripControlAndSpace(trimmed);
  if (!sniff) return null;

  if (sniff.startsWith('#')) return trimmed;
  if (sniff.startsWith('//')) return null;

  const schemeMatch = sniff.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)/);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (!SAFE_LINK_SCHEMES.has(scheme)) return null;
    if (scheme === 'http:' || scheme === 'https:') {
      if (!/^https?:\/\//i.test(sniff)) return null;
    }
    return trimmed;
  }

  // Relative path or query/anchor — ensure no colon precedes the first path/query/hash delimiter
  const colonIdx = sniff.indexOf(':');
  if (colonIdx !== -1) {
    const delimIdx = sniff.search(/[/?#]/);
    if (delimIdx === -1 || colonIdx < delimIdx) return null;
  }
  return trimmed;
}

/**
 * Sanitize a Markdown image src.
 * Allows ONLY http://, https://, and safe relative paths.
 * Rejects javascript:, vbscript:, data:, mailto:, file:, and protocol-relative // URLs.
 */
export function sanitizeImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const sniff = stripControlAndSpace(trimmed);
  if (!sniff || sniff.startsWith('#') || sniff.startsWith('//')) return null;

  const schemeMatch = sniff.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)/);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (!SAFE_IMAGE_SCHEMES.has(scheme)) return null;
    if (!/^https?:\/\//i.test(sniff)) return null;
    return trimmed;
  }

  const colonIdx = sniff.indexOf(':');
  if (colonIdx !== -1) {
    const delimIdx = sniff.search(/[/?#]/);
    if (delimIdx === -1 || colonIdx < delimIdx) return null;
  }
  return trimmed;
}

function pushText(tokens, value) {
  if (!value) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === 'text') {
    last.value += value;
  } else {
    tokens.push({ type: 'text', value });
  }
}

function isWordChar(ch) {
  if (!ch) return false;
  return /[a-zA-Z0-9_]/.test(ch);
}

/**
 * Parse link/image destination after `](`, supporting balanced parentheses
 * and optional quoted title `"..."` or `'...'`.
 */
function parseDestination(text, startIdx) {
  const len = text.length;
  let i = startIdx;
  while (i < len && (text[i] === ' ' || text[i] === '\t')) i++;
  if (i >= len) return null;

  // Angle-bracketed destination `<...>`
  if (text[i] === '<') {
    const close = text.indexOf('>', i + 1);
    if (close === -1) return null;
    const url = text.slice(i + 1, close).trim();
    let j = close + 1;
    while (j < len && (text[j] === ' ' || text[j] === '\t')) j++;
    if (j < len && (text[j] === '"' || text[j] === "'")) {
      const q = text[j];
      const qEnd = text.indexOf(q, j + 1);
      if (qEnd === -1) return null;
      j = qEnd + 1;
      while (j < len && (text[j] === ' ' || text[j] === '\t')) j++;
    }
    if (j >= len || text[j] !== ')') return null;
    return { url, nextIndex: j + 1 };
  }

  let depth = 0;
  let urlEnd = i;
  while (urlEnd < len) {
    const ch = text[urlEnd];
    if (ch === '\\' && urlEnd + 1 < len) {
      urlEnd += 2;
      continue;
    }
    if (ch === '(') {
      depth++;
      urlEnd++;
      continue;
    }
    if (ch === ')') {
      if (depth === 0) break;
      depth--;
      urlEnd++;
      continue;
    }
    if (ch === ' ' || ch === '\t') break;
    urlEnd++;
  }

  const url = text.slice(i, urlEnd);
  let j = urlEnd;
  while (j < len && (text[j] === ' ' || text[j] === '\t')) j++;

  // Optional title `"..."` or `'...'`
  if (j < len && (text[j] === '"' || text[j] === "'")) {
    const q = text[j];
    j++;
    while (j < len) {
      if (text[j] === '\\' && j + 1 < len) {
        j += 2;
        continue;
      }
      if (text[j] === q) {
        j++;
        break;
      }
      j++;
    }
    while (j < len && (text[j] === ' ' || text[j] === '\t')) j++;
  }

  if (j >= len || text[j] !== ')') return null;
  return { url, nextIndex: j + 1 };
}

/**
 * Find matching closing `]` for a bracket opened at `openIdx`, respecting escapes & code spans.
 */
function findClosingBracket(text, openIdx) {
  const len = text.length;
  let depth = 1;
  let i = openIdx + 1;
  while (i < len) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < len && text[i + tickLen] === '`') tickLen++;
      const closeTick = text.indexOf('`'.repeat(tickLen), i + tickLen);
      i = closeTick === -1 ? i + tickLen : closeTick + tickLen;
      continue;
    }
    if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/**
 * Find closing delimiter marker (`**`, `*`, `__`, `_`, `~~`), respecting escapes & code spans.
 */
function findClosingMarker(text, startIdx, marker) {
  const len = text.length;
  const mLen = marker.length;
  let i = startIdx;

  while (i <= len - mLen) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < len && text[i + tickLen] === '`') tickLen++;
      const closeTick = text.indexOf('`'.repeat(tickLen), i + tickLen);
      i = closeTick === -1 ? i + tickLen : closeTick + tickLen;
      continue;
    }
    if (text.startsWith(marker, i)) {
      // Do not close with trailing whitespace immediately before marker
      if (i > startIdx && !/\s/.test(text[i - 1])) {
        // Guard single `*` against matching inside `**`
        if (mLen === 1 && text[i + 1] === marker) {
          i += 2;
          continue;
        }
        // Guard `_` / `__` against closing mid-identifier
        if (marker[0] === '_' && isWordChar(text[i + mLen])) {
          i += mLen;
          continue;
        }
        return i;
      }
    }
    i++;
  }
  return -1;
}

/**
 * Parse inline Markdown formatting into XSS-safe token objects.
 *
 * @param {string} input
 * @returns {Array<object>}
 */
export function parseInlineMarkdown(input) {
  if (!input) return [];
  const text = String(input);
  const len = text.length;
  const tokens = [];
  let i = 0;

  while (i < len) {
    const ch = text[i];

    // Backslash escape for ASCII punctuation
    if (ch === '\\' && i + 1 < len && /[\\`*_{}[\]()#+\-.!~|>]/.test(text[i + 1])) {
      pushText(tokens, text[i + 1]);
      i += 2;
      continue;
    }

    // Inline code span (supports single and multi-backtick fences)
    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < len && text[i + tickLen] === '`') tickLen++;
      const fence = '`'.repeat(tickLen);
      let searchFrom = i + tickLen;
      let found = -1;
      while (searchFrom < len) {
        const idx = text.indexOf(fence, searchFrom);
        if (idx === -1) break;
        // Ensure exact fence length (not part of longer backtick run)
        if (text[idx + tickLen] !== '`' && text[idx - 1] !== '`') {
          found = idx;
          break;
        }
        searchFrom = idx + 1;
      }
      if (found !== -1) {
        let code = text.slice(i + tickLen, found);
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
          code = code.slice(1, -1);
        }
        tokens.push({ type: 'code', value: code });
        i = found + tickLen;
        continue;
      }
      pushText(tokens, fence);
      i += tickLen;
      continue;
    }

    // Image `![alt](src)`
    if (ch === '!' && text[i + 1] === '[') {
      const closeBracket = findClosingBracket(text, i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const dest = parseDestination(text, closeBracket + 2);
        if (dest) {
          const alt = text.slice(i + 2, closeBracket);
          const safeSrc = sanitizeImageUrl(dest.url);
          if (safeSrc) {
            tokens.push({ type: 'image', src: safeSrc, alt });
          } else {
            pushText(tokens, alt || '');
          }
          i = dest.nextIndex;
          continue;
        }
      }
    }

    // Link `[label](href)`
    if (ch === '[') {
      const closeBracket = findClosingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const dest = parseDestination(text, closeBracket + 2);
        if (dest) {
          const label = text.slice(i + 1, closeBracket);
          const children = parseInlineMarkdown(label);
          const safeHref = sanitizeLinkUrl(dest.url);
          if (safeHref) {
            tokens.push({ type: 'link', href: safeHref, children });
          } else {
            // Unsafe scheme (e.g. javascript:, data:, vbscript:) — degrade to plain text children
            for (const child of children) {
              if (child.type === 'text') pushText(tokens, child.value);
              else tokens.push(child);
            }
          }
          i = dest.nextIndex;
          continue;
        }
      }
    }

    // Strikethrough `~~...~~`
    if (ch === '~' && text[i + 1] === '~' && !/\s/.test(text[i + 2] || ' ')) {
      const close = findClosingMarker(text, i + 2, '~~');
      if (close !== -1) {
        tokens.push({
          type: 'del',
          children: parseInlineMarkdown(text.slice(i + 2, close)),
        });
        i = close + 2;
        continue;
      }
    }

    // Strong `**...**` or `__...__`
    if (
      (ch === '*' && text[i + 1] === '*') ||
      (ch === '_' && text[i + 1] === '_' && !isWordChar(text[i - 1]))
    ) {
      const marker = ch + ch;
      if (!/\s/.test(text[i + 2] || ' ')) {
        const close = findClosingMarker(text, i + 2, marker);
        if (close !== -1) {
          tokens.push({
            type: 'strong',
            children: parseInlineMarkdown(text.slice(i + 2, close)),
          });
          i = close + 2;
          continue;
        }
      }
    }

    // Emphasis `*...*` or `_..._`
    if (
      (ch === '*' && text[i + 1] !== '*') ||
      (ch === '_' && text[i + 1] !== '_' && !isWordChar(text[i - 1]))
    ) {
      if (!/\s/.test(text[i + 1] || ' ')) {
        const close = findClosingMarker(text, i + 1, ch);
        if (close !== -1) {
          tokens.push({
            type: 'em',
            children: parseInlineMarkdown(text.slice(i + 1, close)),
          });
          i = close + 1;
          continue;
        }
      }
    }

    pushText(tokens, ch);
    i++;
  }

  return tokens;
}

function isBlankLine(line) {
  return /^\s*$/.test(line);
}

function matchFenceOpen(line) {
  const m = line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/);
  if (!m) return null;
  const char = m[1][0];
  const length = m[1].length;
  const info = m[2].trim();
  const lang = info ? info.split(/\s+/)[0] : '';
  // Backtick info strings cannot contain backticks per CommonMark
  if (char === '`' && info.includes('`')) return null;
  return { char, length, lang };
}

function isFenceClose(line, fence) {
  const m = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
  if (!m) return false;
  return m[1][0] === fence.char && m[1].length >= fence.length;
}

function matchHeading(line) {
  const m = line.match(/^ {0,3}(#{1,6})(?:\s+(.*)|\s*)$/);
  if (!m) return null;
  const level = m[1].length;
  let raw = (m[2] || '').trim();
  // Strip optional closing hash sequence ` ##`
  raw = raw.replace(/(?:^|\s)#+\s*$/, '').trim();
  return { level, raw };
}

function isHorizontalRule(line) {
  return /^ {0,3}(?:(\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line);
}

function isBlockquoteLine(line) {
  return /^ {0,3}>/.test(line);
}

function matchListItem(line) {
  const unordered = line.match(/^([ \t]*)([-*+])[ \t]+(.*)$/);
  if (unordered) {
    return {
      indent: unordered[1].replace(/\t/g, '  ').length,
      ordered: false,
      marker: unordered[2],
      content: unordered[3],
    };
  }
  const ordered = line.match(/^([ \t]*)(\d+)[.)][ \t]+(.*)$/);
  if (ordered) {
    return {
      indent: ordered[1].replace(/\t/g, '  ').length,
      ordered: true,
      marker: ordered[2],
      content: ordered[3],
    };
  }
  return null;
}

function splitTableCells(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells = [];
  let buf = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      buf += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

function parseTableSeparator(line) {
  if (!line || !line.includes('-')) return null;
  if (!/^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(line)) {
    return null;
  }
  const rawCells = splitTableCells(line);
  if (rawCells.length === 0) return null;
  const aligns = [];
  for (const cell of rawCells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) aligns.push('center');
    else if (right) aligns.push('right');
    else if (left) aligns.push('left');
    else aligns.push(null);
  }
  return aligns;
}

function isTableStart(lines, idx) {
  if (idx + 1 >= lines.length) return false;
  const headerLine = lines[idx];
  const sepLine = lines[idx + 1];
  if (!headerLine.includes('|')) return false;
  const aligns = parseTableSeparator(sepLine);
  if (!aligns) return false;
  const headerCells = splitTableCells(headerLine);
  return headerCells.length > 0 && headerCells.length === aligns.length;
}

function startsOtherBlock(lines, idx) {
  const line = lines[idx];
  if (isBlankLine(line)) return true;
  if (matchFenceOpen(line)) return true;
  if (matchHeading(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (isBlockquoteLine(line)) return true;
  if (matchListItem(line)) return true;
  if (isTableStart(lines, idx)) return true;
  return false;
}

function parseTaskPrefix(content) {
  const m = content.match(/^\[([ xX])\][ \t]+(.*)$/);
  if (!m) return { checked: null, text: content };
  return {
    checked: m[1].toLowerCase() === 'x',
    text: m[2],
  };
}

/**
 * Parse a Markdown document into block AST nodes.
 *
 * @param {string} input
 * @returns {Array<object>}
 */
export function parseMarkdown(input) {
  if (!input) return [];
  const normalized = String(input).replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (isBlankLine(line)) {
      i++;
      continue;
    }

    // 1. Fenced code block
    const fence = matchFenceOpen(line);
    if (fence) {
      i++;
      const codeLines = [];
      while (i < lines.length && !isFenceClose(lines[i], fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence
      blocks.push({
        type: 'code',
        lang: fence.lang,
        code: codeLines.join('\n'),
      });
      continue;
    }

    // 2. ATX heading
    const heading = matchHeading(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading.level,
        text: heading.raw,
        tokens: parseInlineMarkdown(heading.raw),
      });
      i++;
      continue;
    }

    // 3. Horizontal rule
    if (isHorizontalRule(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // 4. Blockquote (supports nested blocks)
    if (isBlockquoteLine(line)) {
      const quoteLines = [];
      while (i < lines.length && isBlockquoteLine(lines[i])) {
        quoteLines.push(lines[i].replace(/^ {0,3}> ?/, ''));
        i++;
      }
      blocks.push({
        type: 'blockquote',
        blocks: parseMarkdown(quoteLines.join('\n')),
      });
      continue;
    }

    // 5. GFM Table
    if (isTableStart(lines, i)) {
      const headerCells = splitTableCells(lines[i]);
      const align = parseTableSeparator(lines[i + 1]);
      i += 2;
      const rows = [];
      while (i < lines.length && !isBlankLine(lines[i]) && lines[i].includes('|')) {
        if (matchFenceOpen(lines[i]) || matchHeading(lines[i]) || isBlockquoteLine(lines[i])) {
          break;
        }
        const cells = splitTableCells(lines[i]);
        const normalizedRow = [];
        for (let c = 0; c < headerCells.length; c++) {
          normalizedRow.push(parseInlineMarkdown(cells[c] ?? ''));
        }
        rows.push(normalizedRow);
        i++;
      }
      blocks.push({
        type: 'table',
        headers: headerCells.map((h) => parseInlineMarkdown(h)),
        align,
        rows,
      });
      continue;
    }

    // 6. Ordered / Unordered / Task List (supports nested indented lists/blocks)
    const firstItem = matchListItem(line);
    if (firstItem) {
      const ordered = firstItem.ordered;
      const baseIndent = firstItem.indent;
      const items = [];

      while (i < lines.length) {
        const cur = matchListItem(lines[i]);
        if (!cur || cur.ordered !== ordered || cur.indent !== baseIndent) {
          break;
        }
        const { checked, text } = parseTaskPrefix(cur.content);
        i++;

        // Collect nested indented lines belonging to this list item
        const childLines = [];
        while (i < lines.length) {
          const nextLine = lines[i];
          if (isBlankLine(nextLine)) {
            // Peek ahead: keep blank line only if next non-blank line is indented further
            let peek = i + 1;
            while (peek < lines.length && isBlankLine(lines[peek])) peek++;
            const peekIndent =
              peek < lines.length
                ? (lines[peek].match(/^([ \t]*)/)?.[1] || '').replace(/\t/g, '  ').length
                : 0;
            if (peek < lines.length && peekIndent > baseIndent) {
              childLines.push('');
              i++;
              continue;
            }
            break;
          }
          const nextItem = matchListItem(nextLine);
          if (nextItem && nextItem.indent === baseIndent) break;
          const lineIndent = (nextLine.match(/^([ \t]*)/)?.[1] || '').replace(/\t/g, '  ').length;
          if (lineIndent > baseIndent) {
            const stripSpaces = Math.min(nextLine.length, baseIndent + 2);
            const stripped = nextLine
              .replace(/^\t/, '  ')
              .slice(stripSpaces);
            childLines.push(stripped);
            i++;
            continue;
          }
          break;
        }

        const item = {
          checked,
          tokens: parseInlineMarkdown(text),
        };
        if (childLines.length > 0) {
          item.blocks = parseMarkdown(childLines.join('\n'));
        }
        items.push(item);

        // Allow tight continuation across a single blank line only when next item matches same list
        if (i < lines.length && isBlankLine(lines[i])) {
          let peek = i + 1;
          while (peek < lines.length && isBlankLine(lines[peek])) peek++;
          const peekItem = peek < lines.length ? matchListItem(lines[peek]) : null;
          if (peekItem && peekItem.ordered === ordered && peekItem.indent === baseIndent) {
            i = peek;
          } else {
            break;
          }
        }
      }

      blocks.push({
        type: 'list',
        ordered,
        items,
      });
      continue;
    }

    // 7. Paragraph
    const paraLines = [];
    while (i < lines.length && !startsOtherBlock(lines, i)) {
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({
        type: 'paragraph',
        tokens: parseInlineMarkdown(paraLines.join(' ')),
      });
    } else {
      i++;
    }
  }

  return blocks;
}
