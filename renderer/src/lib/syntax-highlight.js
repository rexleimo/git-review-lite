/**
 * Zero-dependency, fast O(N) single-line syntax tokenizer for GitReviewLite.
 * Emits sorted, non-overlapping spans compatible with IntelliJ IDEA Light/Dark themes.
 */

const MAX_LINE_CHARS = 2000;

const EXT_TO_LANG = new Map([
  ['.js', 'js'],
  ['.jsx', 'js'],
  ['.mjs', 'js'],
  ['.cjs', 'js'],
  ['.ts', 'ts'],
  ['.tsx', 'ts'],
  ['.mts', 'ts'],
  ['.cts', 'ts'],
  ['.css', 'css'],
  ['.scss', 'css'],
  ['.sass', 'css'],
  ['.less', 'css'],
  ['.json', 'json'],
  ['.jsonc', 'json'],
  ['.html', 'html'],
  ['.htm', 'html'],
  ['.xml', 'html'],
  ['.svg', 'html'],
  ['.vue', 'html'],
  ['.md', 'markdown'],
  ['.mdx', 'markdown'],
  ['.markdown', 'markdown'],
  ['.py', 'python'],
  ['.pyi', 'python'],
  ['.go', 'go'],
  ['.rs', 'rust'],
  ['.java', 'java'],
  ['.kt', 'java'],
  ['.kts', 'java'],
  ['.c', 'c'],
  ['.h', 'c'],
  ['.cc', 'c'],
  ['.cpp', 'c'],
  ['.cxx', 'c'],
  ['.hpp', 'c'],
  ['.cs', 'c'],
  ['.sh', 'shell'],
  ['.bash', 'shell'],
  ['.zsh', 'shell'],
  ['.ps1', 'shell'],
  ['.yml', 'yaml'],
  ['.yaml', 'yaml'],
  ['.toml', 'yaml'],
]);

const BASENAME_TO_LANG = new Map([
  ['dockerfile', 'shell'],
  ['makefile', 'shell'],
  ['.bashrc', 'shell'],
  ['.zshrc', 'shell'],
  ['.env', 'shell'],
  ['.gitignore', 'shell'],
]);

const KEYWORDS = {
  js: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
    'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends',
    'false', 'finally', 'for', 'from', 'function', 'get', 'if', 'import', 'in',
    'instanceof', 'let', 'new', 'null', 'of', 'return', 'set', 'static', 'super',
    'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var',
    'void', 'while', 'with', 'yield', 'as', 'satisfies',
  ]),
  ts: new Set([
    'abstract', 'any', 'as', 'asserts', 'async', 'await', 'boolean', 'break',
    'case', 'catch', 'class', 'const', 'continue', 'debugger', 'declare', 'default',
    'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
    'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'infer',
    'instanceof', 'interface', 'is', 'keyof', 'let', 'module', 'namespace', 'never',
    'new', 'null', 'number', 'object', 'of', 'override', 'private', 'protected',
    'public', 'readonly', 'return', 'satisfies', 'set', 'static', 'string', 'super',
    'switch', 'symbol', 'this', 'throw', 'true', 'try', 'type', 'typeof',
    'undefined', 'unknown', 'var', 'void', 'while', 'with', 'yield',
  ]),
  python: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def',
    'del', 'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global',
    'if', 'import', 'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass',
    'raise', 'return', 'True', 'try', 'while', 'with', 'yield', 'match', 'case',
  ]),
  go: new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else',
    'fallthrough', 'false', 'for', 'func', 'go', 'goto', 'if', 'import',
    'interface', 'iota', 'map', 'nil', 'package', 'range', 'return', 'select',
    'struct', 'switch', 'true', 'type', 'var',
  ]),
  rust: new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else',
    'enum', 'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop',
    'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self',
    'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use',
    'where', 'while',
  ]),
  java: new Set([
    'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char',
    'class', 'const', 'continue', 'data', 'default', 'do', 'double', 'else',
    'enum', 'extends', 'false', 'final', 'finally', 'float', 'for', 'fun',
    'goto', 'if', 'implements', 'import', 'in', 'instanceof', 'int', 'interface',
    'is', 'long', 'native', 'new', 'null', 'object', 'override', 'package',
    'private', 'protected', 'public', 'return', 'sealed', 'short', 'static',
    'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws',
    'transient', 'true', 'try', 'val', 'var', 'void', 'volatile', 'when', 'while',
  ]),
  c: new Set([
    'auto', 'bool', 'break', 'case', 'catch', 'char', 'class', 'const',
    'constexpr', 'continue', 'default', 'delete', 'do', 'double', 'else', 'enum',
    'explicit', 'extern', 'false', 'float', 'for', 'friend', 'goto', 'if',
    'inline', 'int', 'long', 'namespace', 'new', 'noexcept', 'null', 'nullptr',
    'NULL', 'operator', 'override', 'private', 'protected', 'public', 'readonly',
    'register', 'return', 'short', 'signed', 'sizeof', 'static', 'string',
    'struct', 'switch', 'template', 'this', 'throw', 'true', 'try', 'typedef',
    'typename', 'union', 'unsigned', 'using', 'var', 'virtual', 'void', 'volatile',
    'while',
  ]),
  shell: new Set([
    'if', 'then', 'elif', 'else', 'fi', 'for', 'in', 'do', 'done', 'while',
    'until', 'case', 'esac', 'function', 'return', 'exit', 'export', 'local',
    'readonly', 'unset', 'shift', 'source', 'true', 'false', 'echo', 'set',
    'param', 'foreach', 'try', 'catch', 'finally', 'switch',
  ]),
  css: new Set([
    'important', 'from', 'to', 'and', 'not', 'only', 'or', 'inherit', 'initial',
    'unset', 'none', 'auto', 'solid', 'dashed', 'dotted', 'flex', 'grid', 'block',
    'inline', 'inline-flex', 'inline-block', 'relative', 'absolute', 'fixed',
    'sticky', 'hidden', 'visible', 'scroll', 'center', 'left', 'right', 'top',
    'bottom', 'bold', 'normal', 'nowrap', 'wrap', 'pointer', 'transparent',
  ]),
  json: new Set(['true', 'false', 'null']),
  yaml: new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off', 'True', 'False', 'Null']),
};

const BUILTIN_TYPES = new Set([
  'Array', 'Boolean', 'Date', 'Error', 'Function', 'Map', 'Math', 'Number',
  'Object', 'Promise', 'RegExp', 'Set', 'String', 'Symbol', 'WeakMap', 'WeakSet',
  'Int32Array', 'Uint8Array', 'BigInt', 'JSON', 'CSS', 'console', 'window',
  'document', 'globalThis', 'process', 'Buffer', 'React',
  'bool', 'byte', 'char', 'float', 'float32', 'float64', 'i8', 'i16', 'i32',
  'i64', 'i128', 'isize', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize', 'f32',
  'f64', 'str', 'rune', 'error', 'any', 'int', 'int8', 'int16', 'int32', 'int64',
  'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'Vec', 'Option', 'Result',
  'Box', 'Rc', 'Arc', 'List', 'Dict', 'Tuple', 'Optional',
]);

/**
 * Detect syntax highlighting language key from a file path.
 * Returns `null` for unsupported/plain-text files.
 */
export function detectLanguage(filePath) {
  if (!filePath || typeof filePath !== 'string') return null;
  const cleaned = filePath.split(/[?#]/)[0];
  const base = cleaned.split(/[\\/]/).pop() || '';
  const lowerBase = base.toLowerCase();
  if (BASENAME_TO_LANG.has(lowerBase)) {
    return BASENAME_TO_LANG.get(lowerBase);
  }
  const dot = lowerBase.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = lowerBase.slice(dot);
  return EXT_TO_LANG.get(ext) || null;
}

function isIdentStart(ch) {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    c === 95 || // _
    c === 36    // $
  );
}

function isIdentPart(ch) {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 36
  );
}

function isDigit(ch) {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

function isHexDigit(ch) {
  const c = ch.charCodeAt(0);
  return (
    (c >= 48 && c <= 57) ||
    (c >= 65 && c <= 70) ||
    (c >= 97 && c <= 102)
  );
}

function isWhitespace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f';
}

function pushToken(tokens, start, end, kind) {
  if (end <= start) return;
  const prev = tokens[tokens.length - 1];
  if (prev && start < prev.end) return;
  tokens.push({ start, end, kind });
}

function scanQuoted(text, start, quote, allowBackslash) {
  let i = start + 1;
  const len = text.length;
  while (i < len) {
    const ch = text[i];
    if (allowBackslash && ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i++;
  }
  return len;
}

function scanNumber(text, start) {
  const len = text.length;
  let i = start;
  if (text[i] === '0' && i + 1 < len) {
    const next = text[i + 1];
    if (next === 'x' || next === 'X') {
      i += 2;
      while (i < len && (isHexDigit(text[i]) || text[i] === '_')) i++;
      return i;
    }
    if (next === 'b' || next === 'B' || next === 'o' || next === 'O') {
      i += 2;
      while (i < len && (isDigit(text[i]) || text[i] === '_')) i++;
      return i;
    }
  }
  while (i < len && (isDigit(text[i]) || text[i] === '_')) i++;
  if (i < len && text[i] === '.' && i + 1 < len && isDigit(text[i + 1])) {
    i++;
    while (i < len && (isDigit(text[i]) || text[i] === '_')) i++;
  }
  if (i < len && (text[i] === 'e' || text[i] === 'E')) {
    let j = i + 1;
    if (j < len && (text[j] === '+' || text[j] === '-')) j++;
    if (j < len && isDigit(text[j])) {
      i = j;
      while (i < len && isDigit(text[i])) i++;
    }
  }
  if (i < len && (text[i] === 'n' || text[i] === 'f' || text[i] === 'L')) {
    i++;
  }
  return i;
}

function tokenizeCssLine(text, len) {
  const tokens = [];
  const kw = KEYWORDS.css;
  let i = 0;

  while (i < len) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? len : end + 2;
      pushToken(tokens, i, stop, 'comment');
      i = stop;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      pushToken(tokens, i, len, 'comment');
      break;
    }
    if (ch === '"' || ch === "'") {
      const stop = scanQuoted(text, i, ch, true);
      pushToken(tokens, i, stop, 'string');
      i = stop;
      continue;
    }
    if (ch === '@') {
      let j = i + 1;
      while (j < len && (isIdentPart(text[j]) || text[j] === '-')) j++;
      pushToken(tokens, i, j, 'keyword');
      i = j;
      continue;
    }
    if (ch === '-' && text[i + 1] === '-' && i + 2 < len && isIdentStart(text[i + 2])) {
      let j = i + 2;
      while (j < len && (isIdentPart(text[j]) || text[j] === '-')) j++;
      pushToken(tokens, i, j, 'prop');
      i = j;
      continue;
    }
    if (ch === '#' && i + 1 < len && isHexDigit(text[i + 1])) {
      let j = i + 1;
      while (j < len && isHexDigit(text[j])) j++;
      const hexLen = j - i - 1;
      if (hexLen === 3 || hexLen === 4 || hexLen === 6 || hexLen === 8) {
        pushToken(tokens, i, j, 'number');
        i = j;
        continue;
      }
    }
    if (isDigit(ch) || (ch === '.' && i + 1 < len && isDigit(text[i + 1]))) {
      let j = scanNumber(text, i);
      // Include CSS unit suffix (px, rem, em, %, vh, vw, ms, s, deg)
      while (j < len && ((text[j] >= 'a' && text[j] <= 'z') || text[j] === '%')) j++;
      pushToken(tokens, i, j, 'number');
      i = j;
      continue;
    }
    if (ch === '.' && i + 1 < len && isIdentStart(text[i + 1])) {
      let j = i + 1;
      while (j < len && (isIdentPart(text[j]) || text[j] === '-')) j++;
      pushToken(tokens, i, j, 'type');
      i = j;
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < len && (isIdentPart(text[j]) || text[j] === '-')) j++;
      const word = text.slice(i, j);
      let k = j;
      while (k < len && isWhitespace(text[k])) k++;
      if (k < len && text[k] === ':' && text[k + 1] !== ':') {
        pushToken(tokens, i, j, 'prop');
      } else if (k < len && text[k] === '(') {
        pushToken(tokens, i, j, 'fn');
      } else if (kw.has(word)) {
        pushToken(tokens, i, j, 'keyword');
      }
      i = j;
      continue;
    }
    i++;
  }

  return tokens;
}

function tokenizeJsonLine(text, len) {
  const tokens = [];
  let i = 0;

  while (i < len) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      pushToken(tokens, i, len, 'comment');
      break;
    }
    if (ch === '"') {
      const stop = scanQuoted(text, i, '"', true);
      let k = stop;
      while (k < len && isWhitespace(text[k])) k++;
      const kind = k < len && text[k] === ':' ? 'prop' : 'string';
      pushToken(tokens, i, stop, kind);
      i = stop;
      continue;
    }
    if (isDigit(ch) || (ch === '-' && i + 1 < len && isDigit(text[i + 1]))) {
      const stop = scanNumber(text, ch === '-' ? i + 1 : i);
      pushToken(tokens, i, stop, 'number');
      i = stop;
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < len && isIdentPart(text[j])) j++;
      const word = text.slice(i, j);
      if (KEYWORDS.json.has(word)) {
        pushToken(tokens, i, j, 'keyword');
      }
      i = j;
      continue;
    }
    i++;
  }

  return tokens;
}

function tokenizeHtmlLine(text, len) {
  const tokens = [];
  let i = 0;

  while (i < len) {
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      const stop = end === -1 ? len : end + 3;
      pushToken(tokens, i, stop, 'comment');
      i = stop;
      continue;
    }
    if (text[i] === '<') {
      let j = i + 1;
      if (j < len && (text[j] === '/' || text[j] === '!' || text[j] === '?')) j++;
      const nameStart = j;
      while (j < len && (isIdentPart(text[j]) || text[j] === '-' || text[j] === ':')) j++;
      if (j > nameStart) {
        pushToken(tokens, nameStart, j, 'keyword');
      }
      // Scan attributes until `>`
      while (j < len && text[j] !== '>') {
        const ch = text[j];
        if (ch === '"' || ch === "'") {
          const stop = scanQuoted(text, j, ch, false);
          pushToken(tokens, j, stop, 'string');
          j = stop;
          continue;
        }
        if (isIdentStart(ch)) {
          let k = j + 1;
          while (k < len && (isIdentPart(text[k]) || text[k] === '-' || text[k] === ':')) k++;
          pushToken(tokens, j, k, 'prop');
          j = k;
          continue;
        }
        j++;
      }
      i = j < len ? j + 1 : len;
      continue;
    }
    i++;
  }

  return tokens;
}

function tokenizeMarkdownLine(text, len) {
  const tokens = [];
  let i = 0;
  while (i < len && isWhitespace(text[i])) i++;

  if (text[i] === '#') {
    pushToken(tokens, i, len, 'keyword');
    return tokens;
  }
  if (text.startsWith('```', i)) {
    pushToken(tokens, i, len, 'comment');
    return tokens;
  }
  if (text[i] === '>') {
    pushToken(tokens, i, len, 'comment');
    return tokens;
  }

  while (i < len) {
    const ch = text[i];
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end !== -1) {
        pushToken(tokens, i, end + 1, 'string');
        i = end + 1;
        continue;
      }
    }
    if (ch === '[' && text.indexOf('](', i + 1) !== -1) {
      const mid = text.indexOf('](', i + 1);
      const end = text.indexOf(')', mid + 2);
      if (end !== -1) {
        pushToken(tokens, i, mid + 1, 'fn');
        pushToken(tokens, mid + 2, end, 'string');
        i = end + 1;
        continue;
      }
    }
    i++;
  }

  return tokens;
}

function tokenizeYamlLine(text, len) {
  const tokens = [];
  let i = 0;
  while (i < len && isWhitespace(text[i])) i++;
  if (i >= len) return tokens;

  if (text[i] === '#') {
    pushToken(tokens, i, len, 'comment');
    return tokens;
  }
  if (text[i] === '-' && (i + 1 === len || isWhitespace(text[i + 1]))) {
    i++;
    while (i < len && isWhitespace(text[i])) i++;
  }

  // Detect `key:` at start of YAML/TOML entry
  let keyEnd = i;
  while (
    keyEnd < len &&
    (isIdentPart(text[keyEnd]) || text[keyEnd] === '-' || text[keyEnd] === '.')
  ) {
    keyEnd++;
  }
  if (keyEnd > i) {
    let k = keyEnd;
    while (k < len && isWhitespace(text[k])) k++;
    if (k < len && (text[k] === ':' || text[k] === '=')) {
      pushToken(tokens, i, keyEnd, 'prop');
      i = k + 1;
    }
  }

  while (i < len) {
    const ch = text[i];
    if (ch === '#' && (i === 0 || isWhitespace(text[i - 1]))) {
      pushToken(tokens, i, len, 'comment');
      break;
    }
    if (ch === '"' || ch === "'") {
      const stop = scanQuoted(text, i, ch, ch === '"');
      pushToken(tokens, i, stop, 'string');
      i = stop;
      continue;
    }
    if (isDigit(ch) || (ch === '-' && i + 1 < len && isDigit(text[i + 1]))) {
      const stop = scanNumber(text, ch === '-' ? i + 1 : i);
      pushToken(tokens, i, stop, 'number');
      i = stop;
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < len && isIdentPart(text[j])) j++;
      const word = text.slice(i, j);
      if (KEYWORDS.yaml.has(word)) {
        pushToken(tokens, i, j, 'keyword');
      }
      i = j;
      continue;
    }
    i++;
  }

  return tokens;
}

function tokenizeCodeLine(text, len, language) {
  const tokens = [];
  const kw = KEYWORDS[language] || KEYWORDS.js;
  const usesHashComment = language === 'python' || language === 'shell';
  const usesSlashComment = language !== 'python' && language !== 'shell';
  const allowBacktick = language === 'js' || language === 'ts' || language === 'go' || language === 'shell';
  const isRust = language === 'rust';
  let i = 0;

  // C / C++ / C# preprocessor directive
  let firstNonWs = 0;
  while (firstNonWs < len && isWhitespace(text[firstNonWs])) firstNonWs++;
  if (language === 'c' && text[firstNonWs] === '#') {
    let j = firstNonWs + 1;
    while (j < len && isIdentPart(text[j])) j++;
    pushToken(tokens, firstNonWs, j, 'keyword');
    i = j;
  }

  while (i < len) {
    const ch = text[i];

    // Comments
    if (usesSlashComment && ch === '/' && text[i + 1] === '/') {
      pushToken(tokens, i, len, 'comment');
      break;
    }
    if (usesSlashComment && ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? len : end + 2;
      pushToken(tokens, i, stop, 'comment');
      i = stop;
      continue;
    }
    if (usesHashComment && ch === '#') {
      pushToken(tokens, i, len, 'comment');
      break;
    }

    // Strings
    if (ch === '"' || ch === "'") {
      // Avoid treating Rust lifetime annotations ('a) as strings
      if (isRust && ch === "'" && i + 1 < len && isIdentStart(text[i + 1]) && text[i + 2] !== "'") {
        let j = i + 2;
        while (j < len && isIdentPart(text[j])) j++;
        pushToken(tokens, i, j, 'type');
        i = j;
        continue;
      }
      const stop = scanQuoted(text, i, ch, true);
      pushToken(tokens, i, stop, 'string');
      i = stop;
      continue;
    }
    if (allowBacktick && ch === '`') {
      const stop = scanQuoted(text, i, '`', true);
      pushToken(tokens, i, stop, 'string');
      i = stop;
      continue;
    }

    // Decorators / annotations
    if (ch === '@' && i + 1 < len && isIdentStart(text[i + 1])) {
      let j = i + 1;
      while (j < len && isIdentPart(text[j])) j++;
      pushToken(tokens, i, j, 'type');
      i = j;
      continue;
    }

    // Numbers
    if (isDigit(ch) || (ch === '.' && i + 1 < len && isDigit(text[i + 1]))) {
      const prev = i > 0 ? text[i - 1] : ' ';
      if (!isIdentPart(prev)) {
        const stop = scanNumber(text, i);
        pushToken(tokens, i, stop, 'number');
        i = stop;
        continue;
      }
    }

    // Identifiers, keywords, types, functions, properties
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < len && isIdentPart(text[j])) j++;
      const word = text.slice(i, j);

      // Check preceding non-whitespace character for member access (`.prop`)
      let p = i - 1;
      while (p >= 0 && isWhitespace(text[p])) p--;
      const afterDot = p >= 0 && text[p] === '.';

      // Check following non-whitespace character for call (`fn(`) or object key (`prop:`)
      let k = j;
      while (k < len && isWhitespace(text[k])) k++;
      const nextCh = k < len ? text[k] : '';

      if (kw.has(word) && !afterDot) {
        pushToken(tokens, i, j, 'keyword');
      } else if (nextCh === '(') {
        pushToken(tokens, i, j, 'fn');
      } else if (afterDot) {
        pushToken(tokens, i, j, 'prop');
      } else if (
        BUILTIN_TYPES.has(word) ||
        (word.length >= 2 && word[0] >= 'A' && word[0] <= 'Z' && /[a-z]/.test(word))
      ) {
        pushToken(tokens, i, j, 'type');
      } else if (
        (language === 'js' || language === 'ts') &&
        nextCh === ':' &&
        text[k + 1] !== ':'
      ) {
        pushToken(tokens, i, j, 'prop');
      }

      i = j;
      continue;
    }

    i++;
  }

  return tokens;
}

/**
 * Tokenize a single source line into sorted, non-overlapping syntax spans.
 * Caps scanning at 2000 characters per line to guarantee fast O(N) rendering.
 *
 * @param {string} text
 * @param {string | null} language
 * @returns {Array<{ start: number, end: number, kind: 'comment'|'string'|'keyword'|'number'|'type'|'fn'|'prop' }>}
 */
export function tokenizeSyntaxLine(text, language) {
  if (!text || !language) return [];
  const src = String(text);
  const len = Math.min(src.length, MAX_LINE_CHARS);
  if (len === 0) return [];

  switch (language) {
    case 'css':
      return tokenizeCssLine(src, len);
    case 'json':
      return tokenizeJsonLine(src, len);
    case 'html':
      return tokenizeHtmlLine(src, len);
    case 'markdown':
      return tokenizeMarkdownLine(src, len);
    case 'yaml':
      return tokenizeYamlLine(src, len);
    case 'js':
    case 'ts':
    case 'python':
    case 'go':
    case 'rust':
    case 'java':
    case 'c':
    case 'shell':
      return tokenizeCodeLine(src, len, language);
    default:
      return [];
  }
}
