/**
 * Pure JS parsers for GitReviewLite dev-native file viewers:
 * 1. JSON & YAML structured tree data (`parseStructuredData`)
 * 2. Log level & timestamp classifier (`parseLogLines`)
 */

function stripBom(text) {
  if (typeof text !== 'string') return '';
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function detectStructuredFormat(filePath, text) {
  const lower = String(filePath || '').toLowerCase();
  if (/\.json$/i.test(lower)) return 'json';
  if (/\.(yaml|yml)$/i.test(lower)) return 'yaml';
  const trimmed = String(text || '').trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'json';
  return 'yaml';
}

function computeStats(value, depth = 1) {
  if (value === null || typeof value !== 'object') {
    return { keys: 0, nodes: 1, depth };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return { keys: 0, nodes: 1, depth };
    let keys = 0;
    let nodes = 1;
    let maxDepth = depth;
    for (let i = 0; i < value.length; i += 1) {
      const sub = computeStats(value[i], depth + 1);
      keys += sub.keys;
      nodes += sub.nodes;
      if (sub.depth > maxDepth) maxDepth = sub.depth;
    }
    return { keys, nodes, depth: maxDepth };
  }
  const entries = Object.keys(value);
  if (entries.length === 0) return { keys: 0, nodes: 1, depth };
  let keys = entries.length;
  let nodes = 1;
  let maxDepth = depth;
  for (let i = 0; i < entries.length; i += 1) {
    const sub = computeStats(value[entries[i]], depth + 1);
    keys += sub.keys;
    nodes += sub.nodes;
    if (sub.depth > maxDepth) maxDepth = sub.depth;
  }
  return { keys, nodes, depth: maxDepth };
}

/**
 * Strip inline `# comment` outside quotes.
 * Requires preceding whitespace before `#` (unless `#` is at index 0),
 * so values like `#ff0000` or `https://example.com#frag` are preserved.
 */
function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (line[i + 1] === "'") {
          i += 1;
          continue;
        }
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '#') {
      if (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t') {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function unescapeDoubleQuoted(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= raw.length) {
      out += '\\';
      break;
    }
    const next = raw[i + 1];
    i += 1;
    switch (next) {
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case '\\':
        out += '\\';
        break;
      case '"':
        out += '"';
        break;
      case '/':
        out += '/';
        break;
      case 'b':
        out += '\b';
        break;
      case 'f':
        out += '\f';
        break;
      case '0':
        out += '\0';
        break;
      case 'u': {
        const hex = raw.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        } else {
          out += '\\u';
        }
        break;
      }
      default:
        out += next;
        break;
    }
  }
  return out;
}

function parseQuotedString(str, start = 0) {
  const quote = str[start];
  let i = start + 1;
  if (quote === "'") {
    let out = '';
    while (i < str.length) {
      if (str[i] === "'") {
        if (str[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        return { value: out, end: i + 1 };
      }
      out += str[i];
      i += 1;
    }
    throw new Error('未闭合的单引号字符串');
  }
  if (quote === '"') {
    let buf = '';
    while (i < str.length) {
      if (str[i] === '\\' && i + 1 < str.length) {
        buf += str[i] + str[i + 1];
        i += 2;
        continue;
      }
      if (str[i] === '"') {
        return { value: unescapeDoubleQuoted(buf), end: i + 1 };
      }
      buf += str[i];
      i += 1;
    }
    throw new Error('未闭合的双引号字符串');
  }
  return null;
}

function parseInlineValue(raw) {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === 'Null' || s === 'NULL' || s === '~') {
    return null;
  }
  if (s === 'true' || s === 'True' || s === 'TRUE') return true;
  if (s === 'false' || s === 'False' || s === 'FALSE') return false;

  if ((s[0] === '"' || s[0] === "'")) {
    const q = parseQuotedString(s, 0);
    if (q && q.end === s.length) return q.value;
  }

  if (s[0] === '[') {
    const parsed = parseFlowArray(s, 0);
    if (parsed.end !== s.length) {
      throw new Error(`无效的内联数组: ${s}`);
    }
    return parsed.value;
  }

  if (s[0] === '{') {
    const parsed = parseFlowObject(s, 0);
    if (parsed.end !== s.length) {
      throw new Error(`无效的内联对象: ${s}`);
    }
    return parsed.value;
  }

  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s)) {
    const num = Number(s);
    if (Number.isFinite(num)) return num;
  }
  if (/^0x[0-9a-fA-F]+$/.test(s)) {
    return parseInt(s, 16);
  }

  return s;
}

function skipWs(s, pos) {
  let i = pos;
  while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i += 1;
  return i;
}

function parseFlowItem(s, start) {
  const i = skipWs(s, start);
  if (i >= s.length) throw new Error('内联结构意外结束');
  const ch = s[i];
  if (ch === '[') return parseFlowArray(s, i);
  if (ch === '{') return parseFlowObject(s, i);
  if (ch === '"' || ch === "'") return parseQuotedString(s, i);

  // Plain scalar until , ] }
  let j = i;
  while (j < s.length && s[j] !== ',' && s[j] !== ']' && s[j] !== '}') {
    j += 1;
  }
  return { value: parseInlineValue(s.slice(i, j)), end: j };
}

function parseFlowArray(s, start) {
  let i = start + 1;
  const arr = [];
  i = skipWs(s, i);
  if (i < s.length && s[i] === ']') return { value: arr, end: i + 1 };

  while (i < s.length) {
    const item = parseFlowItem(s, i);
    arr.push(item.value);
    i = skipWs(s, item.end);
    if (s[i] === ',') {
      i = skipWs(s, i + 1);
      if (s[i] === ']') return { value: arr, end: i + 1 };
      continue;
    }
    if (s[i] === ']') return { value: arr, end: i + 1 };
    throw new Error(`内联数组缺少逗号或右括号: ${s}`);
  }
  throw new Error('未闭合的内联数组');
}

function parseFlowObject(s, start) {
  let i = start + 1;
  const obj = {};
  i = skipWs(s, i);
  if (i < s.length && s[i] === '}') return { value: obj, end: i + 1 };

  while (i < s.length) {
    i = skipWs(s, i);
    let key;
    if (s[i] === '"' || s[i] === "'") {
      const q = parseQuotedString(s, i);
      key = q.value;
      i = skipWs(s, q.end);
      if (s[i] !== ':') throw new Error(`内联对象键后缺少冒号: ${s}`);
      i += 1;
    } else {
      let j = i;
      while (j < s.length && s[j] !== ':' && s[j] !== '}' && s[j] !== ',') {
        j += 1;
      }
      if (s[j] !== ':') throw new Error(`内联对象键后缺少冒号: ${s}`);
      key = s.slice(i, j).trim();
      i = j + 1;
    }
    const valPos = skipWs(s, i);
    if (s[valPos] === ',' || s[valPos] === '}') {
      obj[key] = null;
      i = valPos;
    } else {
      const val = parseFlowItem(s, valPos);
      obj[key] = val.value;
      i = skipWs(s, val.end);
    }
    if (s[i] === ',') {
      i = skipWs(s, i + 1);
      if (s[i] === '}') return { value: obj, end: i + 1 };
      continue;
    }
    if (s[i] === '}') return { value: obj, end: i + 1 };
    throw new Error(`内联对象缺少逗号或右花括号: ${s}`);
  }
  throw new Error('未闭合的内联对象');
}

/**
 * Split a YAML mapping line into `{ key, valueText }` or return null if not a mapping entry.
 */
function splitYamlMapping(content) {
  const trimmed = content.trim();
  if (!trimmed) return null;

  if (trimmed[0] === '"' || trimmed[0] === "'") {
    const q = parseQuotedString(trimmed, 0);
    if (!q) return null;
    const after = trimmed.slice(q.end);
    const match = after.match(/^[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/);
    if (!match) return null;
    return { key: q.value, valueText: (match[1] ?? '').trim() };
  }

  // Find first `:` followed by whitespace or end-of-line, ignoring colons inside [] / {}
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
    else if (ch === ':' && bracketDepth === 0 && braceDepth === 0) {
      const next = trimmed[i + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        const key = trimmed.slice(0, i).trim();
        if (!key) return null;
        return { key, valueText: trimmed.slice(i + 1).trim() };
      }
    }
  }
  return null;
}

function parseBlockScalar(rawLines, startIdx, parentIndent, indicator) {
  const isFolded = indicator[0] === '>';
  const chomp = indicator.includes('-') ? 'strip' : indicator.includes('+') ? 'keep' : 'clip';

  let idx = startIdx;
  let blockIndent = -1;
  const collected = [];

  while (idx < rawLines.length) {
    const line = rawLines[idx];
    const trimmed = line.trim();
    if (trimmed === '') {
      collected.push({ empty: true, text: '' });
      idx += 1;
      continue;
    }
    const indent = countIndent(line);
    if (blockIndent === -1) {
      if (indent <= parentIndent) break;
      blockIndent = indent;
    } else if (indent < blockIndent) {
      break;
    }
    collected.push({ empty: false, text: line.slice(blockIndent) });
    idx += 1;
  }

  let trailingEmpty = 0;
  while (collected.length > 0 && collected[collected.length - 1].empty) {
    collected.pop();
    trailingEmpty += 1;
  }

  if (collected.length === 0) {
    return {
      value: chomp === 'keep' ? '\n'.repeat(trailingEmpty) : '',
      nextIdx: idx,
    };
  }

  let result = '';
  if (!isFolded) {
    result = collected.map((c) => c.text).join('\n');
  } else {
    const parts = [];
    let emptyRun = 0;
    for (let i = 0; i < collected.length; i += 1) {
      const c = collected[i];
      if (c.empty) {
        emptyRun += 1;
        continue;
      }
      if (parts.length > 0) {
        parts.push(emptyRun > 0 ? '\n'.repeat(emptyRun) : ' ');
      }
      emptyRun = 0;
      parts.push(c.text);
    }
    result = parts.join('');
  }

  if (chomp === 'clip') {
    result += '\n';
  } else if (chomp === 'keep') {
    result += '\n' + '\n'.repeat(trailingEmpty);
  }

  return { value: result, nextIdx: idx };
}

function countIndent(line) {
  let i = 0;
  while (i < line.length) {
    if (line[i] === ' ') {
      i += 1;
    } else if (line[i] === '\t') {
      throw new Error('YAML 缩进不支持制表符 (Tab)');
    } else {
      break;
    }
  }
  return i;
}

function parseYaml(text) {
  const normalized = stripBom(text).replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');

  const items = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    const withoutComment = stripYamlComment(raw);
    const trimmed = withoutComment.trim();
    if (!trimmed) continue;
    if (trimmed === '---' || trimmed === '...') continue;
    const indent = countIndent(withoutComment);
    items.push({ rawIdx: i, indent, content: withoutComment.slice(indent).trimEnd(), lineNo: i + 1 });
  }

  if (items.length === 0) return null;

  function skipItemsAfterRaw(currentPos, targetRawIdx) {
    let p = currentPos;
    while (p < items.length && items[p].rawIdx < targetRawIdx) p += 1;
    return p;
  }

  function isSequenceItem(content) {
    return content === '-' || content.startsWith('- ') || content.startsWith('-\t');
  }

  function parseBlock(pos, minIndent) {
    if (pos >= items.length) return { value: null, nextPos: pos };
    const first = items[pos];
    if (first.indent < minIndent) return { value: null, nextPos: pos };

    if (isSequenceItem(first.content)) {
      return parseSequence(pos, first.indent);
    }

    const mapping = splitYamlMapping(first.content);
    if (mapping) {
      return parseMapping(pos, first.indent);
    }

    // Standalone scalar or flow structure
    if (first.content.startsWith('|') || first.content.startsWith('>')) {
      const m = first.content.match(/^([|>][+-]?)$/);
      if (m) {
        const scalar = parseBlockScalar(rawLines, first.rawIdx + 1, first.indent, m[1]);
        return { value: scalar.value, nextPos: skipItemsAfterRaw(pos + 1, scalar.nextIdx) };
      }
    }
    return { value: parseInlineValue(first.content), nextPos: pos + 1 };
  }

  function parseMapping(pos, expectedIndent) {
    const obj = {};
    let p = pos;

    while (p < items.length) {
      const item = items[p];
      if (item.indent < expectedIndent) break;
      if (item.indent > expectedIndent) {
        throw new Error(`第 ${item.lineNo} 行缩进异常`);
      }
      if (isSequenceItem(item.content)) break;

      const pair = splitYamlMapping(item.content);
      if (!pair) {
        throw new Error(`第 ${item.lineNo} 行无法解析为键值对: ${item.content}`);
      }

      const { key, valueText } = pair;
      if (valueText === '') {
        if (p + 1 < items.length && items[p + 1].indent > expectedIndent) {
          const child = parseBlock(p + 1, expectedIndent + 1);
          obj[key] = child.value;
          p = child.nextPos;
        } else if (
          p + 1 < items.length &&
          items[p + 1].indent === expectedIndent &&
          isSequenceItem(items[p + 1].content)
        ) {
          // Common YAML style: sequences aligned with parent mapping key
          const child = parseSequence(p + 1, expectedIndent);
          obj[key] = child.value;
          p = child.nextPos;
        } else {
          obj[key] = null;
          p += 1;
        }
      } else if (/^[|>][+-]?$/.test(valueText)) {
        const scalar = parseBlockScalar(rawLines, item.rawIdx + 1, expectedIndent, valueText);
        obj[key] = scalar.value;
        p = skipItemsAfterRaw(p + 1, scalar.nextIdx);
      } else {
        obj[key] = parseInlineValue(valueText);
        p += 1;
      }
    }

    return { value: obj, nextPos: p };
  }

  function parseSequence(pos, expectedIndent) {
    const arr = [];
    let p = pos;

    while (p < items.length) {
      const item = items[p];
      if (item.indent < expectedIndent) break;
      if (item.indent > expectedIndent) {
        throw new Error(`第 ${item.lineNo} 行列表缩进异常`);
      }
      if (!isSequenceItem(item.content)) break;

      const restRaw = item.content === '-' ? '' : item.content.slice(1);
      const leadingSpaces = restRaw.length - restRaw.trimStart().length;
      const rest = restRaw.trimStart();
      const virtualIndent = expectedIndent + 1 + leadingSpaces;

      if (rest === '') {
        if (p + 1 < items.length && items[p + 1].indent > expectedIndent) {
          const child = parseBlock(p + 1, expectedIndent + 1);
          arr.push(child.value);
          p = child.nextPos;
        } else {
          arr.push(null);
          p += 1;
        }
        continue;
      }

      if (/^[|>][+-]?$/.test(rest)) {
        const scalar = parseBlockScalar(rawLines, item.rawIdx + 1, expectedIndent, rest);
        arr.push(scalar.value);
        p = skipItemsAfterRaw(p + 1, scalar.nextIdx);
        continue;
      }

      if (isSequenceItem(rest)) {
        // Nested inline sequence: `- - a`
        const saved = items[p];
        items[p] = { ...saved, indent: virtualIndent, content: rest };
        const child = parseSequence(p, virtualIndent);
        items[p] = saved;
        arr.push(child.value);
        p = child.nextPos;
        continue;
      }

      const inlinePair = splitYamlMapping(rest);
      if (inlinePair) {
        // Inline mapping inside sequence item: `- name: foo`
        const entryObj = {};
        if (inlinePair.valueText === '') {
          if (p + 1 < items.length && items[p + 1].indent > virtualIndent) {
            const sub = parseBlock(p + 1, virtualIndent + 1);
            entryObj[inlinePair.key] = sub.value;
            p = sub.nextPos;
          } else {
            entryObj[inlinePair.key] = null;
            p += 1;
          }
        } else if (/^[|>][+-]?$/.test(inlinePair.valueText)) {
          const scalar = parseBlockScalar(
            rawLines,
            item.rawIdx + 1,
            virtualIndent,
            inlinePair.valueText
          );
          entryObj[inlinePair.key] = scalar.value;
          p = skipItemsAfterRaw(p + 1, scalar.nextIdx);
        } else {
          entryObj[inlinePair.key] = parseInlineValue(inlinePair.valueText);
          p += 1;
        }

        // Pull sibling keys aligned at `virtualIndent` into the same object
        while (p < items.length && items[p].indent >= virtualIndent) {
          const sib = items[p];
          if (sib.indent > virtualIndent || isSequenceItem(sib.content)) break;
          const sibPair = splitYamlMapping(sib.content);
          if (!sibPair) break;
          if (sibPair.valueText === '') {
            if (p + 1 < items.length && items[p + 1].indent > virtualIndent) {
              const sub = parseBlock(p + 1, virtualIndent + 1);
              entryObj[sibPair.key] = sub.value;
              p = sub.nextPos;
            } else {
              entryObj[sibPair.key] = null;
              p += 1;
            }
          } else if (/^[|>][+-]?$/.test(sibPair.valueText)) {
            const scalar = parseBlockScalar(
              rawLines,
              sib.rawIdx + 1,
              virtualIndent,
              sibPair.valueText
            );
            entryObj[sibPair.key] = scalar.value;
            p = skipItemsAfterRaw(p + 1, scalar.nextIdx);
          } else {
            entryObj[sibPair.key] = parseInlineValue(sibPair.valueText);
            p += 1;
          }
        }

        arr.push(entryObj);
        continue;
      }

      arr.push(parseInlineValue(rest));
      p += 1;
    }

    return { value: arr, nextPos: p };
  }

  const parsed = parseBlock(0, items[0].indent);
  return parsed.value;
}

/**
 * Parse JSON or YAML text into structured tree data with node/key/depth stats.
 *
 * @param {string} text
 * @param {string} filePath
 * @returns {{ ok: boolean, format: 'json'|'yaml', root: any, stats: { keys: number, nodes: number, depth: number }, error?: string }}
 */
export function parseStructuredData(text, filePath = '') {
  const cleaned = stripBom(typeof text === 'string' ? text : '');
  const format = detectStructuredFormat(filePath, cleaned);

  try {
    const root = format === 'json' ? JSON.parse(cleaned) : parseYaml(cleaned);
    const stats = computeStats(root, 1);
    return { ok: true, format, root, stats };
  } catch (err) {
    return {
      ok: false,
      format,
      root: null,
      stats: { keys: 0, nodes: 0, depth: 0 },
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const TIMESTAMP_RE =
  /^\s*\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?|\d{2}:\d{2}:\d{2}(?:[.,]\d{1,6})?)\]?/;

const BRACKET_LEVEL_RE =
  /\[\s*(ERROR|ERR|FATAL|CRIT|CRITICAL|EXCEPTION|PANIC|SEVERE|WARN|WARNING|INFO|NOTICE|DEBUG|TRACE|VERBOSE)\s*\]/i;

const KV_LEVEL_RE =
  /(?:["']?level["']?|["']?lvl["']?)\s*[:=]\s*["']?(ERROR|ERR|FATAL|CRIT|CRITICAL|EXCEPTION|PANIC|SEVERE|WARN|WARNING|INFO|NOTICE|DEBUG|TRACE|VERBOSE)\b["']?/i;

const TOKEN_LEVEL_RE =
  /(?:^|[\s|;:,()\[\]-])(ERROR|ERR|FATAL|CRIT|CRITICAL|EXCEPTION|PANIC|SEVERE|WARN|WARNING|INFO|NOTICE|DEBUG|TRACE|VERBOSE)(?=$|[\s|;:,()\[\]-])/i;

function mapLevelToken(token) {
  const upper = String(token || '').toUpperCase();
  if (
    upper === 'ERROR' ||
    upper === 'ERR' ||
    upper === 'FATAL' ||
    upper === 'CRIT' ||
    upper === 'CRITICAL' ||
    upper === 'EXCEPTION' ||
    upper === 'PANIC' ||
    upper === 'SEVERE'
  ) {
    return 'error';
  }
  if (upper === 'WARN' || upper === 'WARNING') {
    return 'warn';
  }
  if (upper === 'INFO' || upper === 'NOTICE') {
    return 'info';
  }
  if (upper === 'DEBUG' || upper === 'TRACE' || upper === 'VERBOSE') {
    return 'debug';
  }
  return 'other';
}

function classifyLogLine(text) {
  const tsMatch = text.match(TIMESTAMP_RE);
  const timestamp = tsMatch ? tsMatch[1] : undefined;
  const afterTs = tsMatch ? text.slice(tsMatch[0].length) : text;

  // Prefer explicit structured markers before broad word search
  const kvMatch = text.match(KV_LEVEL_RE);
  if (kvMatch) {
    return { level: mapLevelToken(kvMatch[1]), timestamp };
  }

  const bracketMatch = afterTs.match(BRACKET_LEVEL_RE);
  if (bracketMatch) {
    return { level: mapLevelToken(bracketMatch[1]), timestamp };
  }

  // Check leading header portion first (e.g. `INFO  server started with 0 errors`)
  const head = afterTs.slice(0, 48);
  const headToken = head.match(TOKEN_LEVEL_RE);
  if (headToken) {
    return { level: mapLevelToken(headToken[1]), timestamp };
  }

  const anyToken = afterTs.match(TOKEN_LEVEL_RE);
  if (anyToken) {
    return { level: mapLevelToken(anyToken[1]), timestamp };
  }

  return { level: 'other', timestamp };
}

/**
 * Parse raw log text into classified line entries and level counts.
 *
 * @param {string} text
 * @returns {{ lines: Array<{ lineNumber: number, text: string, level: 'error'|'warn'|'info'|'debug'|'other', timestamp?: string }>, counts: { error: number, warn: number, info: number, debug: number, other: number } }}
 */
export function parseLogLines(text) {
  const counts = { error: 0, warn: 0, info: 0, debug: 0, other: 0 };
  if (typeof text !== 'string' || text.length === 0) {
    return { lines: [], counts };
  }

  const rawLines = text.replace(/\r\n?/g, '\n').split('\n');
  const lines = new Array(rawLines.length);

  for (let i = 0; i < rawLines.length; i += 1) {
    const lineText = rawLines[i];
    const { level, timestamp } = classifyLogLine(lineText);
    counts[level] += 1;
    const entry = { lineNumber: i + 1, text: lineText, level };
    if (timestamp) entry.timestamp = timestamp;
    lines[i] = entry;
  }

  return { lines, counts };
}
