import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Empty,
  Input,
  Segmented,
  Separator,
  Spinner,
} from 'wild-ui';
import { renderMermaidSVG } from 'beautiful-mermaid';
import { gitClient } from '../lib/git-client.js';
import { parseMarkdown } from '../lib/markdown-render.js';
import { parseLogLines, parseStructuredData } from '../lib/structured-view.js';
import { detectLanguage, tokenizeSyntaxLine } from '../lib/syntax-highlight.js';

const VIDEO_SPEED_OPTIONS = [
  { value: '0.5', label: '0.5×' },
  { value: '1', label: '1×' },
  { value: '1.5', label: '1.5×' },
  { value: '2', label: '2×' },
];

const MARKDOWN_MODE_OPTIONS = [
  { value: 'preview', label: '预览' },
  { value: 'source', label: '源码' },
];

const MERMAID_MODE_OPTIONS = [
  { value: 'diagram', label: '图表' },
  { value: 'source', label: '源码' },
];

const TREE_MODE_OPTIONS = [
  { value: 'tree', label: '树形' },
  { value: 'source', label: '源码' },
];

const LOG_MODE_OPTIONS = [
  { value: 'log', label: '日志' },
  { value: 'source', label: '源码' },
];

const MERMAID_THEME_OPTIONS = {
  bg: 'var(--rw-paper)',
  fg: 'var(--rw-ink)',
  accent: 'var(--rw-product-brand)',
  surface: 'var(--rw-recessed)',
  border: 'var(--rw-frame)',
  transparent: true,
};

const LOG_LEVEL_FILTERS = [
  { key: 'all', label: '全部', cls: 'is-all' },
  { key: 'error', label: 'ERROR', cls: 'is-error' },
  { key: 'warn', label: 'WARN', cls: 'is-warn' },
  { key: 'info', label: 'INFO', cls: 'is-info' },
  { key: 'debug', label: 'DEBUG', cls: 'is-debug' },
];

const MAX_TREE_ROWS = 3000;

const KIND_LABELS = {
  video: '视频',
  image: '图片',
  svg: 'SVG',
  audio: '音频',
  font: '字体',
  markdown: 'Markdown',
  mermaid: 'Mermaid',
  table: '表格',
  html: 'HTML',
  pdf: 'PDF',
  log: '日志',
  sqlite: 'SQLite',
  code: '源码',
  text: '文本',
  binary: '二进制',
};

const KIND_BADGE_TONES = {
  video: 'info',
  image: 'success',
  svg: 'success',
  audio: 'info',
  font: 'warning',
  markdown: 'info',
  mermaid: 'info',
  table: 'success',
  html: 'warning',
  pdf: 'danger',
  log: 'warning',
  sqlite: 'info',
  code: 'neutral',
  text: 'neutral',
  binary: 'neutral',
};

const SQLITE_VIEW_OPTIONS = [
  { value: 'data', label: '数据表' },
  { value: 'schema', label: '表结构' },
];

const TABLE_MODE_OPTIONS = [
  { value: 'table', label: '表格' },
  { value: 'source', label: '源码' },
];

const PREVIEW_SOURCE_OPTIONS = [
  { value: 'preview', label: '预览' },
  { value: 'source', label: '源码' },
];

const MAX_TABLE_ROWS = 2000;

function parseDelimitedText(text, delimiter = ',') {
  if (!text) return { headers: [], rows: [], totalRows: 0, truncatedRows: false };
  const input = String(text).replace(/\r\n?/g, '\n');
  const allRows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      allRows.push(row);
      row = [];
      cell = '';
      if (allRows.length > MAX_TABLE_ROWS + 1) break;
    } else {
      cell += ch;
    }
  }

  if (cell !== '' || row.length > 0) {
    row.push(cell);
    allRows.push(row);
  }

  while (allRows.length > 0 && allRows[allRows.length - 1].length === 1 && allRows[allRows.length - 1][0] === '') {
    allRows.pop();
  }

  if (allRows.length === 0) return { headers: [], rows: [], totalRows: 0, truncatedRows: false };
  const headers = allRows[0];
  const body = allRows.slice(1);
  const truncatedRows = body.length > MAX_TABLE_ROWS;
  return {
    headers,
    rows: truncatedRows ? body.slice(0, MAX_TABLE_ROWS) : body,
    totalRows: body.length,
    truncatedRows,
  };
}

function isJsonFile(filePath) {
  return /\.(json)$/i.test(filePath || '');
}

function isStructuredFile(filePath) {
  return /\.(json|yaml|yml)$/i.test(filePath || '');
}

function sanitizeMermaidSvg(rawSvg) {
  if (typeof rawSvg !== 'string') return '';
  let cleaned = rawSvg
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  if (!/<svg\b/i.test(cleaned)) return '';
  return cleaned;
}

function renderMermaidSafe(source) {
  const input = String(source || '').trim();
  if (!input) {
    return { svg: '', error: '空 Mermaid 图表内容' };
  }
  try {
    const raw = renderMermaidSVG(input, MERMAID_THEME_OPTIONS);
    const svg = sanitizeMermaidSvg(raw);
    if (!svg) return { svg: '', error: 'Mermaid 未生成有效的 SVG' };
    return { svg, error: null };
  } catch (err) {
    return {
      svg: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function MermaidInlineBlock({ source, blockKey }) {
  const result = useMemo(() => renderMermaidSafe(source), [source]);

  if (result.error || !result.svg) {
    const lines = String(source || '').split('\n');
    return (
      <div className="md-mermaid-block is-error">
        <div className="md-mermaid-header">
          <span className="md-mermaid-lang">mermaid</span>
          <span className="md-mermaid-error-note" title={result.error || ''}>
            渲染失败，已回退源码
          </span>
        </div>
        <pre className="md-code-pre">
          <code>
            {lines.map((line, lineIdx) => (
              <span key={`${blockKey}-ml-${lineIdx}`} className="md-code-line">
                {line || '\u00A0'}
              </span>
            ))}
          </code>
        </pre>
      </div>
    );
  }

  return (
    <div className="md-mermaid-block">
      <div className="md-mermaid-header">
        <span className="md-mermaid-lang">mermaid</span>
      </div>
      <div
        className="md-mermaid-canvas"
        // Safe: SVG generated synchronously by beautiful-mermaid and stripped of scripts/handlers
        dangerouslySetInnerHTML={{ __html: result.svg }}
      />
    </div>
  );
}

function getValueType(val) {
  if (val === null || val === undefined) return 'null';
  if (Array.isArray(val)) return 'array';
  const t = typeof val;
  if (t === 'object') return 'object';
  if (t === 'number') return 'number';
  if (t === 'boolean') return 'boolean';
  return 'string';
}

function collectDefaultExpandedPaths(root, maxDepth = 2) {
  const set = new Set();
  function walk(val, path, depth) {
    if (val === null || typeof val !== 'object') return;
    if (depth >= maxDepth) return;
    set.add(path);
    if (Array.isArray(val)) {
      const limit = Math.min(val.length, 40);
      for (let i = 0; i < limit; i += 1) {
        walk(val[i], `${path}[${i}]`, depth + 1);
      }
    } else {
      const keys = Object.keys(val);
      const limit = Math.min(keys.length, 40);
      for (let i = 0; i < limit; i += 1) {
        const k = keys[i];
        walk(val[k], `${path}.${k}`, depth + 1);
      }
    }
  }
  walk(root, '$', 0);
  return set;
}

function collectAllContainerPaths(root) {
  const set = new Set();
  function walk(val, path) {
    if (val === null || typeof val !== 'object') return;
    set.add(path);
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) {
        walk(val[i], `${path}[${i}]`);
      }
    } else {
      const keys = Object.keys(val);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        walk(val[k], `${path}.${k}`);
      }
    }
  }
  walk(root, '$');
  return set;
}

function flattenStructuredTree(root, expandedPaths, rawQuery) {
  const query = String(rawQuery || '').trim().toLowerCase();
  const hasQuery = query.length > 0;
  const rows = [];
  let truncated = false;

  const matchCache = new Map();
  function nodeMatchesSelf(key, val) {
    if (!hasQuery) return false;
    if (key !== null && String(key).toLowerCase().includes(query)) return true;
    if (val === null || typeof val !== 'object') {
      return String(val).toLowerCase().includes(query);
    }
    return false;
  }

  function hasMatchingDescendant(val, path) {
    if (!hasQuery) return false;
    if (matchCache.has(path)) return matchCache.get(path);
    let found = false;
    if (val !== null && typeof val === 'object') {
      if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i += 1) {
          const childPath = `${path}[${i}]`;
          if (nodeMatchesSelf(`[${i}]`, val[i]) || hasMatchingDescendant(val[i], childPath)) {
            found = true;
            break;
          }
        }
      } else {
        const keys = Object.keys(val);
        for (let i = 0; i < keys.length; i += 1) {
          const k = keys[i];
          const childPath = `${path}.${k}`;
          if (nodeMatchesSelf(k, val[k]) || hasMatchingDescendant(val[k], childPath)) {
            found = true;
            break;
          }
        }
      }
    }
    matchCache.set(path, found);
    return found;
  }

  function visit(val, key, path, depth, isArrayItem) {
    if (rows.length >= MAX_TREE_ROWS) {
      truncated = true;
      return;
    }
    const type = getValueType(val);
    const isContainer = type === 'object' || type === 'array';
    const selfMatch = nodeMatchesSelf(key, val);
    const descMatch = isContainer ? hasMatchingDescendant(val, path) : false;

    if (hasQuery && !selfMatch && !descMatch) return;

    const size = type === 'array' ? val.length : type === 'object' ? Object.keys(val).length : 0;
    const isExpanded = isContainer && size > 0 && (hasQuery ? descMatch : expandedPaths.has(path));

    rows.push({
      path,
      key,
      isArrayItem,
      depth,
      type,
      size,
      value: isContainer ? null : val,
      isExpanded,
      isMatch: selfMatch,
    });

    if (isExpanded) {
      if (type === 'array') {
        for (let i = 0; i < val.length; i += 1) {
          if (rows.length >= MAX_TREE_ROWS) {
            truncated = true;
            return;
          }
          visit(val[i], `[${i}]`, `${path}[${i}]`, depth + 1, true);
        }
      } else {
        const keys = Object.keys(val);
        for (let i = 0; i < keys.length; i += 1) {
          if (rows.length >= MAX_TREE_ROWS) {
            truncated = true;
            return;
          }
          const k = keys[i];
          visit(val[k], k, `${path}.${k}`, depth + 1, false);
        }
      }
    }
  }

  visit(root, null, '$', 0, false);
  return { rows, truncated };
}

function formatLogDisplayText(text, timestamp) {
  if (!timestamp || !text) return text;
  const escaped = timestamp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\s*\\[?${escaped}\\]?\\s*`);
  const stripped = text.replace(re, '');
  return stripped || text;
}

function formatTreePrimitive(val, type) {
  if (type === 'string') return JSON.stringify(val);
  if (type === 'null') return 'null';
  if (type === 'boolean') return val ? 'true' : 'false';
  return String(val);
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

const FENCE_LANG_ALIASES = {
  js: 'js',
  javascript: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'js',
  ts: 'ts',
  typescript: 'ts',
  tsx: 'ts',
  py: 'python',
  python: 'python',
  go: 'go',
  golang: 'go',
  rs: 'rust',
  rust: 'rust',
  java: 'java',
  kt: 'java',
  kotlin: 'java',
  c: 'c',
  h: 'c',
  cpp: 'c',
  cc: 'c',
  cxx: 'c',
  cs: 'c',
  csharp: 'c',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  shell: 'shell',
  ps1: 'shell',
  powershell: 'shell',
  css: 'css',
  scss: 'css',
  less: 'css',
  html: 'html',
  htm: 'html',
  xml: 'html',
  svg: 'html',
  vue: 'html',
  json: 'json',
  jsonc: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'yaml',
  md: 'markdown',
  mdx: 'markdown',
  markdown: 'markdown',
};

function resolveFenceLanguage(rawLang) {
  if (!rawLang) return null;
  const key = String(rawLang).trim().toLowerCase();
  return FENCE_LANG_ALIASES[key] || detectLanguage(`file.${key}`) || null;
}

function getBasename(filePath) {
  if (!filePath) return '';
  const parts = String(filePath).split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function formatBytes(bytes) {
  if (bytes == null || Number.isNaN(Number(bytes))) return '—';
  const n = Math.max(0, Number(bytes));
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (v) => String(v).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function formatMtime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString('zh-CN', { hour12: false });
}

function inferFileKind(file) {
  if (!file) return 'text';
  if (file.kind && KIND_LABELS[file.kind]) return file.kind;
  const name = String(file.path || file.name || '').toLowerCase();
  if (/\.(mp4|webm|mov|mkv|m4v|ogg|ogv|avi)$/.test(name)) return 'video';
  if (/\.svg$/.test(name)) return 'svg';
  if (/\.(png|jpe?g|jfif|gif|webp|bmp|ico|avif|tiff?)$/.test(name)) return 'image';
  if (/\.(mp3|wav|flac|aac|m4a|opus|wma)$/.test(name)) return 'audio';
  if (/\.(ttf|otf|woff2?)$/.test(name)) return 'font';
  if (/\.pdf$/.test(name)) return 'pdf';
  if (/\.(md|mdx|markdown)$/.test(name)) return 'markdown';
  if (/\.(mmd|mermaid)$/.test(name)) return 'mermaid';
  if (/\.log$/.test(name)) return 'log';
  if (/\.(csv|tsv)$/.test(name)) return 'table';
  if (/\.(db|sqlite|sqlite3|db3)$/.test(name)) return 'sqlite';
  if (/\.(html?|xhtml)$/.test(name)) return 'html';
  if (file.binary) return 'binary';
  if (detectLanguage(name)) return 'code';
  return 'text';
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

function renderSyntaxLine(text, language, keyPrefix) {
  if (!text) return '\u00A0';
  if (!language) return text;
  const tokens = tokenizeSyntaxLine(text, language);
  if (tokens.length === 0) return text;

  const nodes = [];
  let cursor = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.start > cursor) {
      nodes.push(text.slice(cursor, tok.start));
    }
    nodes.push(
      <span key={`${keyPrefix}-t-${i}`} className={`syn-${tok.kind}`}>
        {text.slice(tok.start, tok.end)}
      </span>
    );
    cursor = tok.end;
  }
  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return nodes;
}

function renderInlineTokens(tokens, resolveMediaUrl, keyPrefix) {
  if (!Array.isArray(tokens) || tokens.length === 0) return null;

  return tokens.map((tok, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (tok.type) {
      case 'text':
        return <React.Fragment key={key}>{tok.value}</React.Fragment>;
      case 'code':
        return (
          <code key={key} className="md-inline-code">
            {tok.value}
          </code>
        );
      case 'strong':
        return (
          <strong key={key}>
            {renderInlineTokens(tok.children, resolveMediaUrl, key)}
          </strong>
        );
      case 'em':
        return (
          <em key={key}>
            {renderInlineTokens(tok.children, resolveMediaUrl, key)}
          </em>
        );
      case 'del':
        return (
          <del key={key}>
            {renderInlineTokens(tok.children, resolveMediaUrl, key)}
          </del>
        );
      case 'link': {
        const isExternal = /^https?:\/\//i.test(tok.href);
        return (
          <a
            key={key}
            className="md-link"
            href={tok.href}
            target={isExternal ? '_blank' : undefined}
            rel={isExternal ? 'noopener noreferrer' : undefined}
            title={tok.href}
          >
            {renderInlineTokens(tok.children, resolveMediaUrl, key)}
          </a>
        );
      }
      case 'image': {
        const isRemote = /^https?:\/\//i.test(tok.src);
        const resolved =
          !isRemote && resolveMediaUrl ? resolveMediaUrl(tok.src) : tok.src;
        return (
          <span key={key} className="md-image-wrap">
            <img
              className="md-image"
              src={resolved}
              alt={tok.alt || ''}
              loading="lazy"
            />
            {tok.alt ? (
              <span className="md-image-caption">{tok.alt}</span>
            ) : null}
          </span>
        );
      }
      default:
        return null;
    }
  });
}

function renderMarkdownBlocks(blocks, resolveMediaUrl, keyPrefix) {
  if (!Array.isArray(blocks) || blocks.length === 0) return null;

  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-b-${idx}`;
    switch (block.type) {
      case 'heading': {
        const Tag = `h${Math.min(6, Math.max(1, block.level || 1))}`;
        return (
          <Tag key={key} className={`md-h${block.level}`}>
            {renderInlineTokens(block.tokens, resolveMediaUrl, key)}
          </Tag>
        );
      }
      case 'paragraph':
        return (
          <p key={key} className="md-p">
            {renderInlineTokens(block.tokens, resolveMediaUrl, key)}
          </p>
        );
      case 'hr':
        return <hr key={key} className="md-hr" />;
      case 'code': {
        if (String(block.lang || '').trim().toLowerCase() === 'mermaid') {
          return <MermaidInlineBlock key={key} source={block.code} blockKey={key} />;
        }
        const lang = resolveFenceLanguage(block.lang);
        const lines = String(block.code || '').split('\n');
        return (
          <div key={key} className="md-code-block">
            {block.lang ? (
              <div className="md-code-header">
                <span className="md-code-lang">{block.lang}</span>
              </div>
            ) : null}
            <pre className="md-code-pre">
              <code>
                {lines.map((line, lineIdx) => (
                  <span key={`${key}-l-${lineIdx}`} className="md-code-line">
                    {renderSyntaxLine(line, lang, `${key}-l-${lineIdx}`)}
                  </span>
                ))}
              </code>
            </pre>
          </div>
        );
      }
      case 'blockquote':
        return (
          <blockquote key={key} className="md-blockquote">
            {renderMarkdownBlocks(block.blocks, resolveMediaUrl, key)}
          </blockquote>
        );
      case 'list': {
        const ListTag = block.ordered ? 'ol' : 'ul';
        const hasTasks = block.items.some((item) => item.checked !== null);
        const listClass = [
          'md-list',
          block.ordered ? 'md-list-ordered' : 'md-list-unordered',
          hasTasks ? 'md-list-task' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <ListTag key={key} className={listClass}>
            {block.items.map((item, itemIdx) => {
              const itemKey = `${key}-i-${itemIdx}`;
              const isTask = item.checked !== null;
              return (
                <li
                  key={itemKey}
                  className={isTask ? 'md-list-item md-task-item' : 'md-list-item'}
                >
                  {isTask ? (
                    <input
                      type="checkbox"
                      className="md-task-check"
                      checked={Boolean(item.checked)}
                      readOnly
                      disabled
                      aria-label={item.checked ? '已完成' : '未完成'}
                    />
                  ) : null}
                  <span>
                    {renderInlineTokens(item.tokens, resolveMediaUrl, itemKey)}
                  </span>
                  {item.blocks
                    ? renderMarkdownBlocks(item.blocks, resolveMediaUrl, itemKey)
                    : null}
                </li>
              );
            })}
          </ListTag>
        );
      }
      case 'table':
        return (
          <div key={key} className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>
                  {block.headers.map((cellTokens, ci) => {
                    const align = block.align?.[ci];
                    const cls = align ? `md-align-${align}` : undefined;
                    return (
                      <th key={`${key}-th-${ci}`} className={cls}>
                        {renderInlineTokens(cellTokens, resolveMediaUrl, `${key}-th-${ci}`)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, ri) => (
                  <tr key={`${key}-tr-${ri}`}>
                    {row.map((cellTokens, ci) => {
                      const align = block.align?.[ci];
                      const cls = align ? `md-align-${align}` : undefined;
                      return (
                        <td key={`${key}-td-${ri}-${ci}`} className={cls}>
                          {renderInlineTokens(
                            cellTokens,
                            resolveMediaUrl,
                            `${key}-td-${ri}-${ci}`
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      default:
        return null;
    }
  });
}

export default function MediaFileViewer({
  file = null,
  rawUrl = '',
  loading = false,
  error = null,
  hasDiff = false,
  onSwitchToDiff,
  sidebarOpen = true,
  onToggleSidebar,
  reviewed = false,
  onToggleReviewed,
  hasNote = false,
  notesOpen = false,
  onToggleNotes,
  resolveMediaUrl,
}) {
  const kind = useMemo(() => inferFileKind(file), [file]);
  const filePath = file?.path || '';
  const fileName = file?.name || getBasename(filePath) || '未命名文件';
  const fileSize = file?.size ?? file?.bytes ?? null;
  const fileMime = file?.mime || file?.mimeType || file?.contentType || '';
  const fileMtime = file?.mtime || file?.modifiedAt || file?.mtimeMs || null;
  const language = useMemo(() => detectLanguage(filePath || fileName), [filePath, fileName]);

  // Mode-specific interactive state (strictly read-only viewer state)
  const [videoSpeed, setVideoSpeed] = useState('1');
  const [videoLoop, setVideoLoop] = useState(false);
  const [videoMeta, setVideoMeta] = useState({ width: 0, height: 0, duration: NaN });
  const [videoError, setVideoError] = useState(false);

  const [imageZoom, setImageZoom] = useState(1);
  const [checkerboard, setCheckerboard] = useState(false);
  const [imageMeta, setImageMeta] = useState({ width: 0, height: 0 });
  const [imageError, setImageError] = useState(false);

  const [markdownMode, setMarkdownMode] = useState('preview');
  const [mermaidMode, setMermaidMode] = useState('diagram');
  const [mermaidZoom, setMermaidZoom] = useState(1);
  const [treeMode, setTreeMode] = useState('tree');
  const [treeQuery, setTreeQuery] = useState('');
  const [treeExpanded, setTreeExpanded] = useState(() => new Set(['$']));
  const [logMode, setLogMode] = useState('log');
  const [logLevel, setLogLevel] = useState('all');
  const [logQuery, setLogQuery] = useState('');
  const [tableMode, setTableMode] = useState('table');
  const [previewMode, setPreviewMode] = useState('preview');
  const [prettyJson, setPrettyJson] = useState(false);
  const [fontFamily, setFontFamily] = useState('');
  const [fontError, setFontError] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);
  const [copiedFeedback, setCopiedFeedback] = useState(false);

  // SQLite read-only viewer state
  const [sqliteData, setSqliteData] = useState(null);
  const [sqliteLoading, setSqliteLoading] = useState(false);
  const [sqliteError, setSqliteError] = useState('');
  const [sqliteTable, setSqliteTable] = useState('');
  const [sqliteOffset, setSqliteOffset] = useState(0);
  const [sqliteView, setSqliteView] = useState('data');
  const SQLITE_PAGE_SIZE = 100;

  useEffect(() => {
    setSqliteTable('');
    setSqliteOffset(0);
    setSqliteView('data');
    setSqliteData(null);
    setSqliteError('');
  }, [filePath]);

  useEffect(() => {
    if (kind !== 'sqlite' || !filePath) return undefined;
    let cancelled = false;
    setSqliteLoading(true);
    setSqliteError('');
    gitClient
      .readSqlite(filePath, { table: sqliteTable, limit: SQLITE_PAGE_SIZE, offset: sqliteOffset })
      .then((res) => {
        if (cancelled) return;
        setSqliteData(res);
        if (!sqliteTable && res?.activeTable) {
          setSqliteTable(res.activeTable);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setSqliteError(err?.message || String(err));
        setSqliteData(null);
      })
      .finally(() => {
        if (!cancelled) setSqliteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, filePath, sqliteTable, sqliteOffset]);

  const videoRef = useRef(null);
  const copyTimerRef = useRef(0);

  // Reset per-file ephemeral media state when switching files
  useEffect(() => {
    setVideoMeta({ width: 0, height: 0, duration: NaN });
    setVideoError(false);
    setImageZoom(1);
    setImageMeta({ width: 0, height: 0 });
    setImageError(false);
    setMarkdownMode('preview');
    setMermaidMode('diagram');
    setMermaidZoom(1);
    setTreeMode('tree');
    setTreeQuery('');
    setLogMode('log');
    setLogLevel('all');
    setLogQuery('');
    setTableMode('table');
    setPreviewMode('preview');
    setPrettyJson(false);
    setFontError(false);
    setCopiedFeedback(false);
  }, [filePath, rawUrl]);

  // Dynamically load font files via FontFace for live specimen preview
  useEffect(() => {
    if (kind !== 'font' || !rawUrl || typeof FontFace === 'undefined') {
      setFontFamily('');
      return;
    }
    let cancelled = false;
    const family = `grl-preview-${Date.now()}-${Math.floor(Math.random() * 1e5)}`;
    const face = new FontFace(family, `url("${rawUrl}")`);
    face
      .load()
      .then((loaded) => {
        if (cancelled) return;
        document.fonts.add(loaded);
        setFontFamily(family);
        setFontError(false);
      })
      .catch(() => {
        if (!cancelled) setFontError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, rawUrl]);

  // Sync video playbackRate cleanly
  useEffect(() => {
    const rate = Number(videoSpeed);
    if (videoRef.current && Number.isFinite(rate) && rate > 0) {
      videoRef.current.playbackRate = rate;
    }
  }, [videoSpeed, rawUrl]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const parsedMarkdown = useMemo(() => {
    if (kind !== 'markdown' || !file?.text) return [];
    return parseMarkdown(file.text);
  }, [kind, file?.text]);

  const parsedTable = useMemo(() => {
    if (kind !== 'table' || !file?.text) return { headers: [], rows: [], totalRows: 0, truncatedRows: false };
    const delim = /\.tsv$/i.test(filePath || fileName) ? '\t' : ',';
    return parseDelimitedText(file.text, delim);
  }, [kind, file?.text, filePath, fileName]);

  const isJson = isJsonFile(filePath || fileName);
  const isStructured = kind === 'code' && isStructuredFile(filePath || fileName);

  const mermaidResult = useMemo(() => {
    if (kind !== 'mermaid' || typeof file?.text !== 'string') {
      return { svg: '', error: null };
    }
    return renderMermaidSafe(file.text);
  }, [kind, file?.text]);

  const structuredResult = useMemo(() => {
    if (!isStructured || typeof file?.text !== 'string') return null;
    return parseStructuredData(file.text, filePath || fileName);
  }, [isStructured, file?.text, filePath, fileName]);

  useEffect(() => {
    if (structuredResult && structuredResult.ok) {
      setTreeExpanded(collectDefaultExpandedPaths(structuredResult.root, 2));
    } else {
      setTreeExpanded(new Set(['$']));
    }
  }, [filePath, rawUrl, structuredResult]);

  const treeFlattened = useMemo(() => {
    if (!structuredResult || !structuredResult.ok) {
      return { rows: [], truncated: false };
    }
    return flattenStructuredTree(structuredResult.root, treeExpanded, treeQuery);
  }, [structuredResult, treeExpanded, treeQuery]);

  const logResult = useMemo(() => {
    if (kind !== 'log' || typeof file?.text !== 'string') {
      return {
        lines: [],
        counts: { error: 0, warn: 0, info: 0, debug: 0, other: 0 },
      };
    }
    return parseLogLines(file.text);
  }, [kind, file?.text]);

  const filteredLogLines = useMemo(() => {
    if (kind !== 'log') return [];
    const q = logQuery.trim().toLowerCase();
    return logResult.lines.filter((entry) => {
      if (logLevel !== 'all' && entry.level !== logLevel) return false;
      if (q && !entry.text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [kind, logResult.lines, logLevel, logQuery]);

  const formattedJsonResult = useMemo(() => {
    if (!isJson || !prettyJson || typeof file?.text !== 'string') return { text: null, error: false };
    try {
      const cleaned = file.text.replace(/^\uFEFF/, '');
      return { text: JSON.stringify(JSON.parse(cleaned), null, 2), error: false };
    } catch {
      return { text: null, error: true };
    }
  }, [isJson, prettyJson, file?.text]);

  const codeLines = useMemo(() => {
    if (
      kind !== 'code' &&
      kind !== 'text' &&
      kind !== 'markdown' &&
      kind !== 'mermaid' &&
      kind !== 'log' &&
      kind !== 'table' &&
      kind !== 'svg' &&
      kind !== 'html'
    ) {
      return [];
    }
    const text =
      formattedJsonResult.text !== null
        ? formattedJsonResult.text
        : typeof file?.text === 'string'
        ? file.text
        : '';
    if (!text) return [''];
    return text.replace(/\r\n?/g, '\n').split('\n');
  }, [kind, file?.text, formattedJsonResult.text]);

  const handleToggleTreeNode = useCallback((path) => {
    setTreeExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const handleExpandAllTree = useCallback(() => {
    if (!structuredResult || !structuredResult.ok) return;
    setTreeExpanded(collectAllContainerPaths(structuredResult.root));
  }, [structuredResult]);

  const handleCollapseAllTree = useCallback(() => {
    setTreeExpanded(new Set(['$']));
  }, []);

  const handleZoomOut = useCallback(() => {
    setImageZoom((cur) => {
      const prev = [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.001);
      return prev ?? ZOOM_STEPS[0];
    });
  }, []);

  const handleZoomIn = useCallback(() => {
    setImageZoom((cur) => {
      const next = ZOOM_STEPS.find((s) => s > cur + 0.001);
      return next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
    });
  }, []);

  const handleMermaidZoomOut = useCallback(() => {
    setMermaidZoom((cur) => {
      const prev = [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.001);
      return prev ?? ZOOM_STEPS[0];
    });
  }, []);

  const handleMermaidZoomIn = useCallback(() => {
    setMermaidZoom((cur) => {
      const next = ZOOM_STEPS.find((s) => s > cur + 0.001);
      return next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
    });
  }, []);

  const handleCopyText = useCallback(async () => {
    const text = typeof file?.text === 'string' ? file.text : '';
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedFeedback(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedFeedback(false);
        copyTimerRef.current = 0;
      }, 1800);
    }
  }, [file?.text]);

  const renderToolbar = () => {
    const isCodeView =
      (kind === 'code' && (!isStructured || treeMode === 'source')) ||
      kind === 'text' ||
      (kind === 'markdown' && markdownMode === 'source') ||
      (kind === 'mermaid' && mermaidMode === 'source') ||
      (kind === 'log' && logMode === 'source') ||
      (kind === 'table' && tableMode === 'source') ||
      (kind === 'svg' && previewMode === 'source') ||
      (kind === 'html' && previewMode === 'source');
    const isTreeView = isStructured && treeMode === 'tree';
    const isLogView = kind === 'log' && logMode === 'log';
    const isMermaidCanvas = kind === 'mermaid' && mermaidMode === 'diagram';
    const isImageCanvas =
      kind === 'image' || (kind === 'svg' && previewMode === 'preview');

    return (
      <div className="media-toolbar" role="toolbar" aria-label="文件只读预览工具栏">
        <div className="media-toolbar-left">
          {!sidebarOpen && onToggleSidebar && (
            <>
              <Button
                variant="secondary"
                size="sm"
                className="media-sidebar-expand-btn"
                onClick={onToggleSidebar}
                title="展开文件列表"
                aria-label="展开文件列表"
              >
                » 文件
              </Button>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
            </>
          )}

          <Badge
            tone={KIND_BADGE_TONES[kind] || 'neutral'}
            className="media-kind-badge"
          >
            {KIND_LABELS[kind] || '文件'}
          </Badge>
          <span className="media-filename" title={filePath || fileName}>
            {fileName}
          </span>
          {fileSize != null && (
            <span className="media-filesize">{formatBytes(fileSize)}</span>
          )}

          {kind === 'video' && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <div className="media-toolbar-group">
                <Segmented
                  label="播放倍速"
                  options={VIDEO_SPEED_OPTIONS}
                  value={videoSpeed}
                  onValueChange={(val) => {
                    if (val) setVideoSpeed(val);
                  }}
                  className="media-speed-segmented"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  aria-pressed={videoLoop}
                  onClick={() => setVideoLoop((v) => !v)}
                  title="切换循环播放"
                >
                  循环
                </Button>
              </div>
            </>
          )}

          {kind === 'svg' && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <Segmented
                label="SVG 显示模式"
                options={PREVIEW_SOURCE_OPTIONS}
                value={previewMode}
                onValueChange={(val) => {
                  if (val) setPreviewMode(val);
                }}
                className="media-mode-segmented"
              />
            </>
          )}

          {kind === 'html' && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <Segmented
                label="HTML 显示模式"
                options={PREVIEW_SOURCE_OPTIONS}
                value={previewMode}
                onValueChange={(val) => {
                  if (val) setPreviewMode(val);
                }}
                className="media-mode-segmented"
              />
            </>
          )}

          {kind === 'table' && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <Segmented
                label="表格显示模式"
                options={TABLE_MODE_OPTIONS}
                value={tableMode}
                onValueChange={(val) => {
                  if (val) setTableMode(val);
                }}
                className="media-mode-segmented"
              />
            </>
          )}

          {isImageCanvas && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <div className="media-toolbar-group">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleZoomOut}
                  disabled={imageZoom <= ZOOM_STEPS[0]}
                  aria-label="缩小"
                  title="缩小"
                >
                  −
                </Button>
                <span className="media-zoom-readout">
                  {Math.round(imageZoom * 100)}%
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleZoomIn}
                  disabled={imageZoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                  aria-label="放大"
                  title="放大"
                >
                  +
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setImageZoom(1)}
                  title="适应窗口"
                >
                  适应
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-pressed={checkerboard}
                  onClick={() => setCheckerboard((v) => !v)}
                  title="切换透明棋盘底"
                >
                  棋盘底
                </Button>
              </div>
            </>
          )}

          {kind === 'markdown' && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <Segmented
                label="Markdown 显示模式"
                options={MARKDOWN_MODE_OPTIONS}
                value={markdownMode}
                onValueChange={(val) => {
                  if (val) setMarkdownMode(val);
                }}
                className="media-mode-segmented"
              />
            </>
          )}

          {kind === 'mermaid' && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <Segmented
                label="Mermaid 显示模式"
                options={MERMAID_MODE_OPTIONS}
                value={mermaidMode}
                onValueChange={(val) => {
                  if (val) setMermaidMode(val);
                }}
                className="media-mode-segmented"
              />
            </>
          )}

          {isMermaidCanvas && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <div className="media-toolbar-group">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleMermaidZoomOut}
                  disabled={mermaidZoom <= ZOOM_STEPS[0]}
                  aria-label="缩小图表"
                  title="缩小"
                >
                  −
                </Button>
                <span className="media-zoom-readout">
                  {Math.round(mermaidZoom * 100)}%
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleMermaidZoomIn}
                  disabled={mermaidZoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                  aria-label="放大图表"
                  title="放大"
                >
                  +
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setMermaidZoom(1)}
                  title="适应窗口"
                >
                  适应
                </Button>
              </div>
            </>
          )}

          {isStructured && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <Segmented
                label="结构化显示模式"
                options={TREE_MODE_OPTIONS}
                value={treeMode}
                onValueChange={(val) => {
                  if (val) setTreeMode(val);
                }}
                className="media-mode-segmented"
              />
            </>
          )}

          {kind === 'log' && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <Segmented
                label="日志显示模式"
                options={LOG_MODE_OPTIONS}
                value={logMode}
                onValueChange={(val) => {
                  if (val) setLogMode(val);
                }}
                className="media-mode-segmented"
              />
            </>
          )}

          {(isCodeView || isTreeView || isLogView) && (
            <>
              <div className="media-toolbar-sep" aria-hidden="true">
                <Separator orientation="vertical" decorative />
              </div>
              <div className="media-toolbar-group">
                {isCodeView && kind === 'code' && isJson && (
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-pressed={prettyJson}
                    onClick={() => setPrettyJson((v) => !v)}
                    title={formattedJsonResult.error ? 'JSON 格式无法解析' : '格式化 JSON 缩进'}
                  >
                    {prettyJson ? '原始' : '格式化'}
                  </Button>
                )}
                {(isCodeView || isLogView) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-pressed={wrapLines}
                    onClick={() => setWrapLines((v) => !v)}
                    title="切换自动换行"
                  >
                    换行
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCopyText}
                  disabled={!file || typeof file.text !== 'string'}
                  title="复制全文到剪贴板"
                >
                  {copiedFeedback ? '已复制 ✓' : '复制'}
                </Button>
              </div>
            </>
          )}

          {hasDiff &&
            onSwitchToDiff &&
            (kind === 'markdown' ||
              kind === 'mermaid' ||
              kind === 'log' ||
              kind === 'table' ||
              kind === 'svg' ||
              kind === 'html' ||
              kind === 'code' ||
              kind === 'text') && (
              <>
                <div className="media-toolbar-sep" aria-hidden="true">
                  <Separator orientation="vertical" decorative />
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  className="media-switch-diff-btn"
                  onClick={onSwitchToDiff}
                  title="切换到 IDEA 差异对比视图"
                >
                  对比差异
                </Button>
              </>
            )}
        </div>

        <div className="media-toolbar-spacer" />

        <div className="media-toolbar-right">
          {onToggleNotes && (
            <Button
              variant="secondary"
              size="sm"
              className="media-notes-btn"
              aria-pressed={notesOpen}
              onClick={onToggleNotes}
              title="打开/收起当前文件审查备注"
            >
              备注
              {hasNote && <span className="diff-notes-dot" aria-label="已有备注" />}
            </Button>
          )}
          {onToggleReviewed && (
            <Button
              variant={reviewed ? 'secondary' : 'primary'}
              size="sm"
              aria-pressed={reviewed}
              aria-label={reviewed ? '已审查，点击取消标记' : '标记为已审查'}
              disabled={!file}
              onClick={onToggleReviewed}
              title="切换已审查状态 (R)"
            >
              {reviewed ? '✓ 已审查' : '标为已审'}
            </Button>
          )}
        </div>
      </div>
    );
  };

  const renderCodeView = () => (
    <>
      {file?.truncated && (
        <div className="media-truncated-banner">
          <Alert tone="warning" title="内容已截断">
            文件体积较大，当前仅以只读方式展示前部内容。
          </Alert>
        </div>
      )}
      <div
        className={`media-code-view${wrapLines ? ' is-wrap' : ''}`}
        role="region"
        aria-label="只读源码与文本视图"
      >
        <div className="media-code-lines">
          {codeLines.map((line, idx) => (
            <div key={idx} className="media-code-line">
              <span className="media-code-ln" aria-hidden="true">
                {idx + 1}
              </span>
              <span className="media-code-text">
                {renderSyntaxLine(line, language, `ln-${idx}`)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </>
  );

  const renderBody = () => {
    if (loading) {
      return (
        <div className="media-state">
          <div className="media-state-card">
            <Spinner label="正在加载文件内容…" size="md" />
          </div>
        </div>
      );
    }

    if (error) {
      return (
        <div className="media-state">
          <div className="media-state-card">
            <Empty
              variant="error"
              title="无法读取文件"
              description={String(error)}
            />
          </div>
        </div>
      );
    }

    if (!file) {
      return (
        <div className="media-state">
          <div className="media-state-card">
            <Empty
              variant="empty"
              title="请选择要预览的文件"
              description="从左侧文件列表中选择任意视频、图片、音频、PDF、Markdown 或代码文件进行只读预览。"
            />
          </div>
        </div>
      );
    }

    if (kind === 'video') {
      return (
        <div className="media-video-wrap">
          <div className="media-video-frame">
            {videoError ? (
              <div className="media-video-fallback">
                <Alert tone="warning" title="无法播放该视频编码">
                  当前浏览器内核不支持此视频格式或编码 ({fileMime || fileName})，文件仍保持只读未修改。
                </Alert>
              </div>
            ) : (
              <video
                ref={videoRef}
                className="media-video-el"
                src={rawUrl}
                controls
                playsInline
                loop={videoLoop}
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget;
                  setVideoMeta({
                    width: el.videoWidth || 0,
                    height: el.videoHeight || 0,
                    duration: el.duration,
                  });
                  const rate = Number(videoSpeed);
                  if (Number.isFinite(rate) && rate > 0) el.playbackRate = rate;
                }}
                onError={() => setVideoError(true)}
              />
            )}
          </div>
          <div className="media-meta-strip">
            <span className="media-meta-item">
              分辨率：{videoMeta.width && videoMeta.height ? `${videoMeta.width} × ${videoMeta.height}` : '—'}
            </span>
            <span className="media-meta-item">
              时长：{formatDuration(videoMeta.duration)}
            </span>
            <span className="media-meta-item">
              大小：{formatBytes(fileSize)}
            </span>
            {fileMime && (
              <span className="media-meta-item">类型：{fileMime}</span>
            )}
          </div>
        </div>
      );
    }

    if (kind === 'image' || (kind === 'svg' && previewMode === 'preview')) {
      return (
        <>
          <div
            className={`media-image-stage${checkerboard ? ' is-checkerboard' : ''}`}
            role="region"
            aria-label="只读图片预览"
          >
            {imageError ? (
              <div className="media-state-card">
                <Empty
                  variant="error"
                  title="图片加载失败"
                  description={`无法解码或读取 ${fileName}。`}
                />
              </div>
            ) : (
              <div
                className="media-image-zoom-box"
                style={{
                  transform: imageZoom === 1 ? undefined : `scale(${imageZoom})`,
                  transformOrigin: 'center center',
                }}
              >
                <img
                  className="media-image-el"
                  src={rawUrl}
                  alt={fileName}
                  onLoad={(e) => {
                    const el = e.currentTarget;
                    setImageMeta({
                      width: el.naturalWidth || 0,
                      height: el.naturalHeight || 0,
                    });
                  }}
                  onError={() => setImageError(true)}
                />
              </div>
            )}
          </div>
          <div className="media-meta-strip">
            <span className="media-meta-item">
              原始尺寸：{imageMeta.width && imageMeta.height ? `${imageMeta.width} × ${imageMeta.height}` : '—'}
            </span>
            <span className="media-meta-item">
              缩放：{Math.round(imageZoom * 100)}%
            </span>
            <span className="media-meta-item">
              大小：{formatBytes(fileSize)}
            </span>
            {fileMime && (
              <span className="media-meta-item">类型：{fileMime}</span>
            )}
          </div>
        </>
      );
    }

    if (kind === 'audio') {
      return (
        <div className="media-audio-stage">
          <div className="media-audio-card">
            <div className="media-audio-header">
              <strong className="media-audio-title">{fileName}</strong>
              <span className="media-audio-meta">
                {fileMime || '音频文件'} · {formatBytes(fileSize)}
              </span>
            </div>
            <audio className="media-audio-el" src={rawUrl} controls preload="metadata" />
          </div>
        </div>
      );
    }

    if (kind === 'pdf') {
      return (
        <div className="media-pdf-stage">
          <iframe
            className="media-pdf-frame"
            src={rawUrl}
            title={fileName}
          />
        </div>
      );
    }

    if (kind === 'markdown') {
      if (markdownMode === 'source') {
        return renderCodeView();
      }
      return (
        <div className="media-md-stage" role="region" aria-label="Markdown 渲染预览">
          <article className="md-prose">
            {parsedMarkdown.length > 0 ? (
              renderMarkdownBlocks(parsedMarkdown, resolveMediaUrl, 'md')
            ) : (
              <p className="md-p">（空 Markdown 文档）</p>
            )}
          </article>
        </div>
      );
    }

    if (kind === 'mermaid') {
      if (mermaidMode === 'source') {
        return renderCodeView();
      }
      if (mermaidResult.error || !mermaidResult.svg) {
        return (
          <div className="media-mermaid-error" role="region" aria-label="Mermaid 错误回退">
            <Alert tone="warning" title="Mermaid 图表渲染失败">
              {mermaidResult.error || '无法解析图表语法'}，以下展示原始源码。
            </Alert>
            <pre className="media-mermaid-fallback-pre">
              {typeof file?.text === 'string' ? file.text : ''}
            </pre>
          </div>
        );
      }
      return (
        <>
          <div className="media-mermaid-stage" role="region" aria-label="Mermaid 图表预览">
            <div
              className="media-mermaid-canvas"
              style={{
                transform: mermaidZoom === 1 ? undefined : `scale(${mermaidZoom})`,
                transformOrigin: 'top center',
              }}
            >
              <div
                className="media-mermaid-svg"
                // Safe: SVG generated synchronously by beautiful-mermaid and stripped of scripts/handlers
                dangerouslySetInnerHTML={{ __html: mermaidResult.svg }}
              />
            </div>
          </div>
          <div className="media-meta-strip">
            <span className="media-meta-item">缩放：{Math.round(mermaidZoom * 100)}%</span>
            <span className="media-meta-item">大小：{formatBytes(fileSize)}</span>
            <span className="media-meta-item">引擎：beautiful-mermaid</span>
          </div>
        </>
      );
    }

    if (isStructured && treeMode === 'tree') {
      if (!structuredResult || !structuredResult.ok) {
        return (
          <>
            <div className="media-tree-error">
              <Alert tone="warning" title={`${structuredResult?.format?.toUpperCase() || '结构化'} 解析失败`}>
                {structuredResult?.error || '无法解析文件内容'}，已回退为只读源码视图。
              </Alert>
            </div>
            {renderCodeView()}
          </>
        );
      }
      const { stats, format } = structuredResult;
      return (
        <div className="media-tree-view" role="region" aria-label="结构化树形视图">
          <div className="media-tree-toolbar">
            <div className="media-tree-search">
              <Input
                type="search"
                value={treeQuery}
                onChange={(e) => setTreeQuery(e.target.value)}
                placeholder="筛选 Key 或值…"
                aria-label="筛选 Key 或值"
              />
            </div>
            <div className="media-tree-actions">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleExpandAllTree}
                title="展开全部节点"
              >
                全部展开
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleCollapseAllTree}
                title="收起全部节点"
              >
                全部收起
              </Button>
            </div>
            <div className="media-tree-stats">
              <Badge tone="neutral">{format.toUpperCase()}</Badge>
              <Badge tone="info">{stats.nodes} 节点</Badge>
              <span className="media-meta-item">
                {stats.keys} 键 · 深 {stats.depth}
              </span>
            </div>
          </div>

          <div className="media-tree-scroll">
            {treeFlattened.rows.length === 0 ? (
              <div className="media-tree-empty">
                未找到匹配「{treeQuery}」的键或值。
              </div>
            ) : (
              <div className="media-tree-rows">
                {treeFlattened.rows.map((row) => {
                  const isContainer = row.type === 'object' || row.type === 'array';
                  const canToggle = isContainer && row.size > 0 && !treeQuery.trim();
                  return (
                    <div
                      key={row.path}
                      className={`media-tree-row${row.isMatch ? ' is-match' : ''}`}
                      style={{ '--tree-depth': row.depth }}
                    >
                      <button
                        type="button"
                        className={`media-tree-toggle${canToggle ? '' : ' is-leaf'}`}
                        disabled={!canToggle}
                        aria-label={canToggle ? (row.isExpanded ? '收起' : '展开') : undefined}
                        aria-expanded={canToggle ? row.isExpanded : undefined}
                        onClick={() => canToggle && handleToggleTreeNode(row.path)}
                      >
                        {isContainer && row.size > 0 ? (row.isExpanded ? '▾' : '▸') : ''}
                      </button>

                      {row.key !== null ? (
                        <>
                          <span
                            className="media-tree-key"
                            onClick={() => canToggle && handleToggleTreeNode(row.path)}
                          >
                            {row.key}
                          </span>
                          <span className="media-tree-sep">:</span>
                        </>
                      ) : (
                        <span
                          className="media-tree-key"
                          onClick={() => canToggle && handleToggleTreeNode(row.path)}
                        >
                          root
                        </span>
                      )}

                      {isContainer ? (
                        <span
                          className="media-tree-badge"
                          onClick={() => canToggle && handleToggleTreeNode(row.path)}
                        >
                          {row.type === 'object' ? `{${row.size}}` : `[${row.size}]`}
                        </span>
                      ) : (
                        <span className={`media-tree-val is-${row.type}`}>
                          {formatTreePrimitive(row.value, row.type)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {treeFlattened.truncated && (
              <div className="media-tree-empty">
                节点较多，仅展示前 {MAX_TREE_ROWS} 行；可使用上方筛选框精确定位。
              </div>
            )}
          </div>
        </div>
      );
    }

    if (kind === 'log') {
      if (logMode === 'source') {
        return renderCodeView();
      }
      const totalCount = logResult.lines.length;
      return (
        <div className="media-log-view" role="region" aria-label="日志分级视图">
          {file?.truncated && (
            <div className="media-truncated-banner">
              <Alert tone="warning" title="内容已截断">
                日志文件体积较大，当前仅以只读方式展示前部内容。
              </Alert>
            </div>
          )}
          <div className="media-log-toolbar">
            <div className="media-log-filters" role="group" aria-label="日志级别筛选">
              {LOG_LEVEL_FILTERS.map((f) => {
                const count = f.key === 'all' ? totalCount : logResult.counts[f.key] || 0;
                const active = logLevel === f.key;
                return (
                  <button
                    key={f.key}
                    type="button"
                    className={`media-log-pill ${f.cls}${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => setLogLevel(f.key)}
                  >
                    <span>{f.label}</span>
                    <span className="media-log-pill-count">{count}</span>
                  </button>
                );
              })}
            </div>
            <div className="media-log-search">
              <Input
                type="search"
                value={logQuery}
                onChange={(e) => setLogQuery(e.target.value)}
                placeholder="筛选关键字…"
                aria-label="筛选日志关键字"
              />
            </div>
          </div>

          <div className="media-log-scroll">
            {filteredLogLines.length === 0 ? (
              <div className="media-log-empty">
                {totalCount === 0 ? '（空日志文件）' : '没有符合当前筛选条件的日志行。'}
              </div>
            ) : (
              <div className={`media-log-rows${wrapLines ? ' is-wrap' : ''}`}>
                {filteredLogLines.map((entry) => (
                  <div
                    key={entry.lineNumber}
                    className={`media-log-row level-${entry.level}`}
                  >
                    <span className="media-log-ln" aria-hidden="true">
                      {entry.lineNumber}
                    </span>
                    <span className={`media-log-level level-${entry.level}`}>
                      {entry.level === 'error'
                        ? 'ERROR'
                        : entry.level === 'warn'
                        ? 'WARN'
                        : entry.level === 'info'
                        ? 'INFO'
                        : entry.level === 'debug'
                        ? 'DEBUG'
                        : '—'}
                    </span>
                    {entry.timestamp && (
                      <span className="media-log-ts">{entry.timestamp}</span>
                    )}
                    <span className="media-log-text">
                      {formatLogDisplayText(entry.text, entry.timestamp) || '\u00A0'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      );
    }

    if (kind === 'table') {
      if (tableMode === 'source') {
        return renderCodeView();
      }
      return (
        <>
          {parsedTable.truncatedRows && (
            <div className="media-truncated-banner">
              <Alert tone="warning" title="表格行已截断">
                共 {parsedTable.totalRows} 行，当前仅展示前 {parsedTable.rows.length} 行。
              </Alert>
            </div>
          )}
          <div className="media-table-wrap" role="region" aria-label="表格只读预览">
            {parsedTable.headers.length === 0 ? (
              <div className="media-state">
                <div className="media-state-card">
                  <Empty variant="empty" title="空表格" description="文件中没有可解析的数据行。" />
                </div>
              </div>
            ) : (
              <table className="media-table">
                <thead>
                  <tr>
                    <th className="media-table-rownum">#</th>
                    {parsedTable.headers.map((header, idx) => (
                      <th key={idx}>{header}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {parsedTable.rows.map((row, rowIdx) => (
                    <tr key={rowIdx}>
                      <td className="media-table-rownum">{rowIdx + 1}</td>
                      {parsedTable.headers.map((_, colIdx) => (
                        <td key={colIdx}>{row[colIdx] ?? ''}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="media-meta-strip">
            <span className="media-meta-item">列数：{parsedTable.headers.length}</span>
            <span className="media-meta-item">数据行：{parsedTable.totalRows}</span>
            <span className="media-meta-item">大小：{formatBytes(fileSize)}</span>
            {fileMime && <span className="media-meta-item">类型：{fileMime}</span>}
          </div>
        </>
      );
    }

    if (kind === 'html') {
      if (previewMode === 'source') {
        return renderCodeView();
      }
      return (
        <>
          <div className="media-truncated-banner">
            <Alert tone="info" title="沙箱只读预览">
              HTML 在禁用脚本的安全沙箱中预览；如需查看源代码请切换「源码」。
            </Alert>
          </div>
          <div className="media-pdf-stage">
            <iframe
              className="media-html-frame"
              sandbox=""
              srcDoc={typeof file?.text === 'string' ? file.text : ''}
              title={fileName}
            />
          </div>
        </>
      );
    }

    if (kind === 'font') {
      return (
        <div className="media-font-stage" role="region" aria-label="字体样式预览">
          <div className="media-font-specimen">
            <div className="media-font-header">
              <strong>{fileName}</strong>
              <span>{file?.formatLabel || fileMime} · {formatBytes(fileSize)}</span>
            </div>
            {fontError ? (
              <Alert tone="warning" title="无法加载字体预览">
                浏览器未能解析此字体文件，但文件未受任何修改。
              </Alert>
            ) : (
              <div
                className="media-font-samples"
                style={fontFamily ? { fontFamily: `"${fontFamily}", sans-serif` } : undefined}
              >
                <p className="media-font-sample-lg">Aa Bb Cc 0123456789 永字八法</p>
                <p className="media-font-sample-md">
                  The quick brown fox jumps over the lazy dog.
                </p>
                <p className="media-font-sample-sm">
                  永和九年岁在癸丑，暮春之初，会于会稽山阴之兰亭，修禊事也。
                </p>
                <p className="media-font-sample-symbols">
                  !@#$%^&amp;*()_+-=[]&#123;&#125;|;:,./&lt;&gt;?
                </p>
              </div>
            )}
          </div>
        </div>
      );
    }

    if (kind === 'sqlite') {
      if (sqliteLoading && !sqliteData) {
        return (
          <div className="media-state">
            <div className="media-state-card">
              <Spinner label="正在读取 SQLite 数据库…" size="md" />
            </div>
          </div>
        );
      }
      if (sqliteError) {
        return (
          <div className="media-state">
            <div className="media-state-card">
              <Empty variant="error" title="无法读取 SQLite 数据库" description={sqliteError} />
            </div>
          </div>
        );
      }
      const tables = Array.isArray(sqliteData?.tables) ? sqliteData.tables : [];
      const activeMeta = tables.find((t) => t.name === (sqliteData?.activeTable || sqliteTable)) || tables[0] || null;
      const totalRows = Number(sqliteData?.totalRows ?? 0);
      const startRow = totalRows === 0 ? 0 : sqliteOffset + 1;
      const endRow = Math.min(totalRows, sqliteOffset + (sqliteData?.rows?.length || 0));
      return (
        <div className="sqlite-viewer" role="region" aria-label="SQLite 只读数据库查看器">
          <aside className="sqlite-sidebar">
            <div className="sqlite-sidebar-head">
              <span>数据表</span>
              <Badge tone="neutral">{tables.length}</Badge>
            </div>
            <div className="sqlite-table-list">
              {tables.length === 0 ? (
                <div className="media-log-empty">数据库中暂无用户表</div>
              ) : (
                tables.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    className={'sqlite-table-btn' + (activeMeta?.name === t.name ? ' is-active' : '')}
                    onClick={() => {
                      setSqliteTable(t.name);
                      setSqliteOffset(0);
                    }}
                    title={`${t.name} (${t.type})`}
                  >
                    <span className="sqlite-table-name">{t.name}</span>
                    <span className="sqlite-table-count">{t.rowCount}</span>
                  </button>
                ))
              )}
            </div>
          </aside>
          <div className="sqlite-main">
            <div className="sqlite-toolbar">
              <div className="sqlite-pager">
                <strong>{activeMeta?.name || '未选择表'}</strong>
                <Segmented
                  label="SQLite 视图"
                  options={SQLITE_VIEW_OPTIONS}
                  value={sqliteView}
                  onValueChange={setSqliteView}
                />
              </div>
              {sqliteView === 'data' && activeMeta ? (
                <div className="sqlite-pager">
                  <span>{startRow}–{endRow} / {totalRows}</span>
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={sqliteOffset <= 0 || sqliteLoading}
                    onClick={() => setSqliteOffset((o) => Math.max(0, o - SQLITE_PAGE_SIZE))}
                  >
                    上一页
                  </Button>
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={sqliteOffset + SQLITE_PAGE_SIZE >= totalRows || sqliteLoading}
                    onClick={() => setSqliteOffset((o) => o + SQLITE_PAGE_SIZE)}
                  >
                    下一页
                  </Button>
                </div>
              ) : null}
            </div>
            <div className="media-table-wrap">
              {!activeMeta ? (
                <div className="media-log-empty">请选择左侧数据表查看内容</div>
              ) : sqliteView === 'schema' ? (
                <table className="media-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>列名</th>
                      <th>类型</th>
                      <th>非空</th>
                      <th>主键</th>
                      <th>默认值</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeMeta.columns.map((col, idx) => (
                      <tr key={col.name}>
                        <td className="media-table-rownum">{idx + 1}</td>
                        <td><strong>{col.name}</strong></td>
                        <td>{col.type || 'ANY'}</td>
                        <td>{col.notnull ? 'NOT NULL' : 'NULL'}</td>
                        <td>{col.pk ? `PK (${col.pk})` : ''}</td>
                        <td>{col.defaultValue ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (sqliteData?.rows || []).length === 0 ? (
                <div className="media-log-empty">此表当前无数据行</div>
              ) : (
                <table className="media-table">
                  <thead>
                    <tr>
                      <th className="media-table-rownum">#</th>
                      {(sqliteData?.columns || []).map((col) => (
                        <th key={col}>{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(sqliteData?.rows || []).map((row, rIdx) => (
                      <tr key={rIdx}>
                        <td className="media-table-rownum">{sqliteOffset + rIdx + 1}</td>
                        {row.map((val, cIdx) => (
                          <td key={cIdx}>
                            {val === null ? (
                              <span className="sqlite-null-cell">NULL</span>
                            ) : (
                              String(val)
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="media-meta-strip">
              <span className="media-meta-item">只读模式</span>
              <span className="media-meta-item">大小：{formatBytes(fileSize)}</span>
              {activeMeta && <span className="media-meta-item">列数：{activeMeta.columns.length}</span>}
              {activeMeta && <span className="media-meta-item">总行数：{activeMeta.rowCount}</span>}
            </div>
          </div>
        </div>
      );
    }

    if (kind === 'binary') {
      return (
        <div className="media-binary-stage">
          <div className="media-binary-card">
            <div className="media-binary-head">
              <h3 className="media-binary-title">{file?.formatLabel || '二进制文件'}</h3>
              <Badge tone="neutral">{file?.ext || 'BIN'}</Badge>
            </div>
            <p className="media-binary-desc">
              此文件无法直接以文本方式渲染，以下为只读元信息{file?.hexPreview ? '与前 256 字节 Hex/ASCII 预览' : ''}。
            </p>
            <dl className="media-binary-grid">
              <div className="media-binary-row">
                <dt className="media-binary-key">路径</dt>
                <dd className="media-binary-val">{filePath || fileName}</dd>
              </div>
              <div className="media-binary-row">
                <dt className="media-binary-key">类型</dt>
                <dd className="media-binary-val">{fileMime || 'application/octet-stream'}</dd>
              </div>
              <div className="media-binary-row">
                <dt className="media-binary-key">大小</dt>
                <dd className="media-binary-val">{formatBytes(fileSize)}</dd>
              </div>
              <div className="media-binary-row">
                <dt className="media-binary-key">修改时间</dt>
                <dd className="media-binary-val">{formatMtime(fileMtime)}</dd>
              </div>
            </dl>
            {file?.hexPreview && (
              <pre className="media-hex-pre" aria-label="Hex/ASCII 预览">
                {file.hexPreview}
              </pre>
            )}
          </div>
        </div>
      );
    }

    return renderCodeView();
  };

  return (
    <section className="media-viewer" aria-label="只读文件预览器">
      {renderToolbar()}
      <div className="media-stage">{renderBody()}</div>
    </section>
  );
}
