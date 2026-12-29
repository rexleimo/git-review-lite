'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const EMPTY_TREE_HASH = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const VALID_MODES = new Set(['working', 'staged', 'unstaged', 'commit']);
const MAX_DIFF_BUFFER = 24 * 1024 * 1024;
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_PREVIEW_TEXT_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_REPO_FILES = 5000;
const BINARY_CHECK_BYTES = 8192;

const SKIP_REPO_ENTRIES = new Set([
  '.git',
  'node_modules',
  '.DS_Store',
  'dist',
  'bin',
  '.next',
  '.nuxt',
  'target',
  '__pycache__',
  '.venv',
]);

const VIDEO_MIME_BY_EXT = new Map([
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
  ['.m4v', 'video/mp4'],
  ['.ogv', 'video/ogg'],
  ['.mkv', 'video/x-matroska'],
  ['.avi', 'video/x-msvideo'],
]);

const IMAGE_MIME_BY_EXT = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.jfif', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
  ['.ico', 'image/x-icon'],
  ['.avif', 'image/avif'],
  ['.tif', 'image/tiff'],
  ['.tiff', 'image/tiff'],
]);

const AUDIO_MIME_BY_EXT = new Map([
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.m4a', 'audio/mp4'],
  ['.flac', 'audio/flac'],
  ['.aac', 'audio/aac'],
  ['.opus', 'audio/opus'],
  ['.wma', 'audio/x-ms-wma'],
]);

const FONT_MIME_BY_EXT = new Map([
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
]);

const TABLE_MIME_BY_EXT = new Map([
  ['.csv', 'text/csv; charset=utf-8'],
  ['.tsv', 'text/tab-separated-values; charset=utf-8'],
]);

const HTML_EXTS = new Set(['.html', '.htm', '.xhtml']);
const SVG_EXTS = new Set(['.svg']);
const MARKDOWN_EXTS = new Set(['.md', '.mdx', '.markdown']);
const MERMAID_EXTS = new Set(['.mmd', '.mermaid']);
const LOG_EXTS = new Set(['.log']);
const SQLITE_EXTS = new Set(['.db', '.sqlite', '.sqlite3', '.db3']);
const CODE_EXTS = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs',
  '.json', '.jsonc', '.css', '.scss', '.sass', '.less',
  '.xml', '.plist', '.py', '.pyw', '.go', '.rs',
  '.java', '.kt', '.kts', '.swift', '.m', '.mm',
  '.c', '.h', '.cpp', '.cc', '.cxx', '.hpp', '.cs',
  '.php', '.rb', '.lua', '.dart', '.ex', '.exs', '.erl',
  '.hs', '.scala', '.r', '.sql', '.graphql', '.gql', '.proto',
  '.vue', '.svelte', '.astro',
  '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.properties',
  '.sh', '.bash', '.zsh', '.fish', '.ps1', '.bat', '.cmd',
  '.tf', '.hcl', '.cmake', '.gradle', '.nix', '.zig', '.sol',
  '.diff', '.patch',
]);
const TEXT_EXTS = new Set([
  '.txt', '.rst', '.adoc', '.env', '.gitignore', '.gitattributes',
  '.npmrc', '.nvmrc', '.editorconfig', '.dockerignore', '.lock',
]);
const CODE_BASENAMES = new Set([
  'Makefile', 'Dockerfile', 'Jenkinsfile', 'Procfile',
  'Vagrantfile', 'Gemfile', 'Rakefile', 'Taskfile',
]);
const TEXT_BASENAMES = new Set(['LICENSE', 'README', 'AUTHORS', 'NOTICE', 'CHANGELOG']);
const BINARY_FORMAT_LABELS = new Map([
  ['.zip', 'ZIP 压缩包'],
  ['.tar', 'TAR 归档'],
  ['.gz', 'GZIP 压缩包'],
  ['.tgz', 'TGZ 压缩包'],
  ['.7z', '7-Zip 压缩包'],
  ['.rar', 'RAR 压缩包'],
  ['.docx', 'Word 文档'],
  ['.xlsx', 'Excel 表格'],
  ['.pptx', 'PowerPoint 演示文稿'],
  ['.sqlite', 'SQLite 数据库'],
  ['.db', '数据库文件'],
  ['.wasm', 'WebAssembly 模块'],
  ['.dmg', 'macOS 磁盘镜像'],
  ['.exe', 'Windows 可执行文件'],
  ['.dll', '动态链接库'],
  ['.so', '共享库'],
  ['.dylib', 'macOS 动态库'],
  ['.pyc', 'Python 字节码'],
  ['.class', 'Java 字节码'],
  ['.jar', 'JAR 归档'],
]);
const NON_TEXT_KINDS = new Set(['video', 'image', 'audio', 'pdf', 'font', 'binary', 'sqlite']);

let cachedGitBinary = null;

function resolveGitBinary() {
  if (cachedGitBinary) return cachedGitBinary;

  const candidates = ['git'];
  if (process.platform === 'darwin') candidates.push('/usr/bin/git');

  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['--version'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      cachedGitBinary = candidate;
      return candidate;
    } catch {
      // Try next candidate.
    }
  }

  throw new Error('未找到可用的 Git 可执行文件，请先安装 Git 并确保它在 PATH 中。');
}

function runGitRaw(repoPath, args, options = {}) {
  const gitBinary = resolveGitBinary();
  const fullArgs = ['-c', 'core.quotepath=false', ...args];
  const env = {
    ...process.env,
    GIT_OPTIONAL_LOCKS: '0',
    LC_ALL: process.env.LC_ALL || 'C.UTF-8',
  };

  try {
    return execFileSync(gitBinary, fullArgs, {
      cwd: repoPath || undefined,
      maxBuffer: options.maxBuffer || MAX_DIFF_BUFFER,
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      windowsHide: true,
    });
  } catch (error) {
    if (options.allowFail) return null;
    const stderr = error.stderr ? Buffer.from(error.stderr).toString('utf8').trim() : '';
    const stdout = error.stdout ? Buffer.from(error.stdout).toString('utf8').trim() : '';
    const message = stderr || stdout || error.message || 'Git 命令执行失败';
    throw new Error(message);
  }
}

function runGit(repoPath, args, options = {}) {
  const buf = runGitRaw(repoPath, args, options);
  if (buf === null) return null;
  return buf.toString('utf8');
}

function runGitWrite(repoPath, args, options = {}) {
  const gitBinary = resolveGitBinary();
  const fullArgs = ['-c', 'core.quotepath=false', ...args];
  const env = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C.UTF-8',
  };

  try {
    const stdinBuf =
      options.input !== undefined
        ? typeof options.input === 'string'
          ? Buffer.from(options.input, 'utf8')
          : options.input
        : undefined;
    const buf = execFileSync(gitBinary, fullArgs, {
      cwd: repoPath || undefined,
      maxBuffer: options.maxBuffer || MAX_DIFF_BUFFER,
      encoding: 'buffer',
      input: stdinBuf,
      stdio: [stdinBuf !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env,
      windowsHide: true,
    });
    return buf.toString('utf8');
  } catch (error) {
    if (options.allowFail) return null;
    const stderr = error.stderr ? Buffer.from(error.stderr).toString('utf8').trim() : '';
    const stdout = error.stdout ? Buffer.from(error.stdout).toString('utf8').trim() : '';
    const message = stderr || stdout || error.message || 'Git 写入命令执行失败';
    throw new Error(message);
  }
}

function toPosixPath(value) {
  return String(value || '').replace(/\\/g, '/');
}

function assertValidRef(ref) {
  if (typeof ref !== 'string') throw new Error('提交引用无效');
  const trimmed = ref.trim();
  if (!trimmed) throw new Error('缺少提交引用');
  if (trimmed.startsWith('-')) throw new Error('提交引用不能以 "-" 开头');
  if (/[\0\s\\:]/.test(trimmed)) throw new Error('提交引用包含非法字符');
  if (trimmed.includes('..') || trimmed.includes('@{')) throw new Error('提交引用格式无效');
  if (trimmed.endsWith('/') || trimmed.endsWith('.lock')) throw new Error('提交引用格式无效');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/~^]{0,199}$/.test(trimmed)) {
    throw new Error('提交引用包含不支持的字符');
  }
  return trimmed;
}

function normalizeScope(scope) {
  if (scope == null) return { mode: 'working' };
  const raw = typeof scope === 'string' ? { mode: scope } : scope;
  const mode = VALID_MODES.has(raw.mode) ? raw.mode : 'working';
  if (raw.mode != null && !VALID_MODES.has(raw.mode)) {
    throw new Error(`不支持的审查范围：${String(raw.mode)}`);
  }
  if (mode === 'commit') {
    const commit = assertValidRef(raw.commit);
    return { mode, commit };
  }
  return { mode };
}

function createCodedError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validateRelativePath(repoRoot, filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw createCodedError('文件路径无效', 'INVALID_PATH');
  }
  if (filePath.includes('\0')) {
    throw createCodedError('文件路径包含非法字符', 'INVALID_PATH');
  }
  if (path.isAbsolute(filePath) || /^[/\\]/.test(filePath) || /^[A-Za-z]:/.test(filePath)) {
    throw createCodedError('文件路径不能为绝对路径', 'INVALID_PATH');
  }

  const posix = toPosixPath(filePath).replace(/^\.\//, '');
  const segments = posix.split('/');
  if (segments.some(seg => seg === '..')) {
    throw createCodedError('文件路径不能越界访问上级目录', 'INVALID_PATH');
  }

  const rootResolved = path.resolve(repoRoot);
  const fullResolved = path.resolve(rootResolved, posix);
  const relative = path.relative(rootResolved, fullResolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw createCodedError('文件路径超出仓库根目录', 'INVALID_PATH');
  }

  return {
    posixPath: toPosixPath(relative),
    fullPath: fullResolved,
  };
}

function probeFileIsBinary(fullPath) {
  let fd;
  try {
    fd = fs.openSync(fullPath, 'r');
    const probe = Buffer.allocUnsafe(BINARY_CHECK_BYTES);
    const bytesRead = fs.readSync(fd, probe, 0, BINARY_CHECK_BYTES, 0);
    return isBinaryBuffer(probe.subarray(0, bytesRead));
  } catch {
    return true;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors on read-only probe.
      }
    }
  }
}

function formatHexPreview(buf) {
  if (!buf || buf.length === 0) return '';
  const rows = [];
  for (let offset = 0; offset < buf.length; offset += 16) {
    const slice = buf.subarray(offset, Math.min(offset + 16, buf.length));
    const offsetStr = offset.toString(16).padStart(4, '0');
    const hexParts = [];
    let ascii = '';
    for (let i = 0; i < 16; i += 1) {
      if (i < slice.length) {
        const b = slice[i];
        hexParts.push(b.toString(16).padStart(2, '0'));
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
      } else {
        hexParts.push('  ');
      }
    }
    const leftHex = hexParts.slice(0, 8).join(' ');
    const rightHex = hexParts.slice(8, 16).join(' ');
    rows.push(`${offsetStr}  ${leftHex}  ${rightHex}  |${ascii}|`);
  }
  return rows.join('\n');
}

function readHexPreview(fullPath, size, maxBytes = 256) {
  if (!Number.isFinite(size) || size <= 0) return '';
  let fd;
  try {
    const len = Math.min(size, maxBytes);
    fd = fs.openSync(fullPath, 'r');
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, 0);
    return formatHexPreview(buf.subarray(0, bytesRead));
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function classifyFile(filePath, fullPathOpt) {
  const baseName = path.basename(String(filePath || ''));
  const rawExt = path.extname(baseName).toLowerCase();
  const dotfileKey = !rawExt && baseName.startsWith('.') ? baseName.toLowerCase() : '';
  const ext = rawExt || dotfileKey;

  if (VIDEO_MIME_BY_EXT.has(rawExt)) {
    return { ext: rawExt, kind: 'video', mime: VIDEO_MIME_BY_EXT.get(rawExt), formatLabel: `${rawExt.slice(1).toUpperCase()} 视频` };
  }
  if (SVG_EXTS.has(rawExt)) {
    return { ext: rawExt, kind: 'svg', mime: 'image/svg+xml', formatLabel: 'SVG 矢量图' };
  }
  if (IMAGE_MIME_BY_EXT.has(rawExt)) {
    return { ext: rawExt, kind: 'image', mime: IMAGE_MIME_BY_EXT.get(rawExt), formatLabel: `${rawExt.slice(1).toUpperCase()} 图片` };
  }
  if (AUDIO_MIME_BY_EXT.has(rawExt)) {
    return { ext: rawExt, kind: 'audio', mime: AUDIO_MIME_BY_EXT.get(rawExt), formatLabel: `${rawExt.slice(1).toUpperCase()} 音频` };
  }
  if (FONT_MIME_BY_EXT.has(rawExt)) {
    return { ext: rawExt, kind: 'font', mime: FONT_MIME_BY_EXT.get(rawExt), formatLabel: `${rawExt.slice(1).toUpperCase()} 字体` };
  }
  if (rawExt === '.pdf') {
    return { ext: rawExt, kind: 'pdf', mime: 'application/pdf', formatLabel: 'PDF 文档' };
  }
  if (MARKDOWN_EXTS.has(rawExt)) {
    return { ext: rawExt, kind: 'markdown', mime: 'text/markdown; charset=utf-8', formatLabel: 'Markdown 文档' };
  }
  if (MERMAID_EXTS.has(rawExt)) {
    return { ext: rawExt, kind: 'mermaid', mime: 'text/plain; charset=utf-8', formatLabel: 'Mermaid 图表' };
  }
  if (LOG_EXTS.has(rawExt)) {
    return { ext: rawExt, kind: 'log', mime: 'text/plain; charset=utf-8', formatLabel: 'LOG 日志' };
  }
  if (SQLITE_EXTS.has(rawExt)) {
    return { ext: rawExt, kind: 'sqlite', mime: 'application/x-sqlite3', formatLabel: 'SQLite 数据库' };
  }
  if (TABLE_MIME_BY_EXT.has(rawExt)) {
    return { ext: rawExt, kind: 'table', mime: TABLE_MIME_BY_EXT.get(rawExt), formatLabel: `${rawExt.slice(1).toUpperCase()} 表格` };
  }
  if (HTML_EXTS.has(rawExt)) {
    return { ext: rawExt, kind: 'html', mime: 'text/html; charset=utf-8', formatLabel: 'HTML 页面' };
  }
  if (CODE_EXTS.has(rawExt) || CODE_BASENAMES.has(baseName)) {
    return { ext, kind: 'code', mime: 'text/plain; charset=utf-8', formatLabel: rawExt ? `${rawExt.slice(1).toUpperCase()} 源码` : baseName };
  }
  if (TEXT_EXTS.has(rawExt) || TEXT_EXTS.has(dotfileKey) || TEXT_BASENAMES.has(baseName)) {
    return { ext, kind: 'text', mime: 'text/plain; charset=utf-8', formatLabel: rawExt ? `${rawExt.slice(1).toUpperCase()} 文本` : baseName };
  }
  const binaryLabel = BINARY_FORMAT_LABELS.get(rawExt) || (rawExt ? `${rawExt.slice(1).toUpperCase()} 二进制` : '二进制文件');
  if (fullPathOpt) {
    const isBinary = probeFileIsBinary(fullPathOpt);
    return isBinary
      ? { ext, kind: 'binary', mime: 'application/octet-stream', formatLabel: binaryLabel }
      : { ext, kind: 'text', mime: 'text/plain; charset=utf-8', formatLabel: '纯文本' };
  }
  return { ext, kind: 'binary', mime: 'application/octet-stream', formatLabel: binaryLabel };
}

function listRepoFiles(repoPath, options = {}) {
  const root = resolveRepoRoot(repoPath);
  const rawMax = options && options.maxFiles !== undefined ? Number(options.maxFiles) : DEFAULT_MAX_REPO_FILES;
  const maxFiles = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : DEFAULT_MAX_REPO_FILES;
  const results = [];

  function walkDir(dirFullPath, relPrefix) {
    if (results.length >= maxFiles) return;
    let dirents;
    try {
      dirents = fs.readdirSync(dirFullPath, { withFileTypes: true });
    } catch {
      return;
    }

    const dirs = [];
    const files = [];

    for (const dirent of dirents) {
      const name = dirent.name;
      if (SKIP_REPO_ENTRIES.has(name)) continue;
      if (dirent.isSymbolicLink()) continue;
      if (dirent.isDirectory()) {
        dirs.push(name);
      } else if (dirent.isFile()) {
        files.push(name);
      }
    }

    dirs.sort((a, b) => a.localeCompare(b));
    files.sort((a, b) => a.localeCompare(b));

    for (const dirName of dirs) {
      if (results.length >= maxFiles) return;
      const nextRel = relPrefix ? `${relPrefix}/${dirName}` : dirName;
      walkDir(path.join(dirFullPath, dirName), nextRel);
    }

    for (const fileName of files) {
      if (results.length >= maxFiles) return;
      const fullPath = path.join(dirFullPath, fileName);
      let stat;
      try {
        stat = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      const relPosix = relPrefix ? `${relPrefix}/${fileName}` : fileName;
      const info = classifyFile(relPosix, fullPath);
      results.push({
        path: relPosix,
        name: fileName,
        ext: info.ext,
        kind: info.kind,
        formatLabel: info.formatLabel,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    }
  }

  walkDir(root, '');
  return results;
}

function assertRealPathInsideRoot(root, fullPath) {
  let rootReal;
  let fileReal;
  try {
    rootReal = fs.realpathSync(root);
    fileReal = fs.realpathSync(fullPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw createCodedError('文件不存在', 'ENOENT');
    }
    throw error;
  }
  const rel = path.relative(rootReal, fileReal);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw createCodedError('文件路径超出仓库根目录', 'INVALID_PATH');
  }
  return fileReal;
}

function resolveSafeRepoFilePath(repoPath, filePath) {
  const root = resolveRepoRoot(repoPath);
  const { posixPath, fullPath } = validateRelativePath(root, filePath);
  if (!posixPath) {
    throw createCodedError('文件路径无效', 'INVALID_PATH');
  }

  let lstat;
  try {
    lstat = fs.lstatSync(fullPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw createCodedError('文件不存在', 'ENOENT');
    }
    throw error;
  }

  if (lstat.isSymbolicLink()) {
    throw createCodedError('不支持访问符号链接文件', 'INVALID_PATH');
  }

  assertRealPathInsideRoot(root, fullPath);

  let stat;
  try {
    stat = fs.statSync(fullPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw createCodedError('文件不存在', 'ENOENT');
    }
    throw error;
  }

  if (stat.isDirectory()) {
    throw createCodedError('目标路径是目录，不能作为文件读取', 'EISDIR');
  }
  if (!stat.isFile()) {
    throw createCodedError('目标路径不是常规文件', 'INVALID_PATH');
  }

  const info = classifyFile(posixPath, fullPath);
  return {
    fullPath,
    mime: info.mime,
    size: stat.size,
    kind: info.kind,
    formatLabel: info.formatLabel,
    name: path.basename(posixPath),
    ext: info.ext,
  };
}

function readBoundedTextFile(fullPath, size) {
  const truncated = size > MAX_PREVIEW_TEXT_BYTES;
  const readLength = Math.min(size, MAX_PREVIEW_TEXT_BYTES);
  let buf;
  if (readLength === 0) {
    buf = Buffer.alloc(0);
  } else if (truncated) {
    const fd = fs.openSync(fullPath, 'r');
    try {
      buf = Buffer.allocUnsafe(readLength);
      const bytesRead = fs.readSync(fd, buf, 0, readLength, 0);
      buf = buf.subarray(0, bytesRead);
    } finally {
      fs.closeSync(fd);
    }
  } else {
    buf = fs.readFileSync(fullPath);
  }
  const text = decodeTextBuffer(buf);
  return {
    text,
    truncated,
    lineCount: countTextLines(text),
  };
}

function readRepoFile(repoPath, filePath) {
  const root = resolveRepoRoot(repoPath);
  const { posixPath } = validateRelativePath(root, filePath);
  const resolved = resolveSafeRepoFilePath(root, filePath);
  const stat = fs.statSync(resolved.fullPath);

  const base = {
    path: posixPath,
    name: resolved.name,
    ext: resolved.ext,
    kind: resolved.kind,
    formatLabel: resolved.formatLabel,
    mime: resolved.mime,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };

  if (resolved.kind === 'binary') {
    return {
      ...base,
      hexPreview: readHexPreview(resolved.fullPath, stat.size, 256),
    };
  }

  if (NON_TEXT_KINDS.has(resolved.kind)) {
    return base;
  }

  const { text, truncated, lineCount } = readBoundedTextFile(resolved.fullPath, stat.size);
  return {
    ...base,
    text,
    truncated,
    lineCount,
  };
}

function parseHttpRange(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') {
    return { type: 'none' };
  }
  if (!/^bytes=/i.test(rangeHeader.trim())) {
    return { type: 'invalid' };
  }
  const spec = rangeHeader.trim().slice(6).trim();
  if (!spec || spec.includes(',')) {
    return { type: 'invalid' };
  }
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) {
    return { type: 'invalid' };
  }
  const [, startStr, endStr] = match;
  if (startStr === '' && endStr === '') {
    return { type: 'invalid' };
  }
  if (!Number.isFinite(totalSize) || totalSize <= 0) {
    return { type: 'invalid' };
  }

  let start;
  let end;

  if (startStr === '') {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return { type: 'invalid' };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    if (!Number.isInteger(start) || start < 0 || start >= totalSize) return { type: 'invalid' };
    if (endStr === '') {
      end = totalSize - 1;
    } else {
      end = Number(endStr);
      if (!Number.isInteger(end) || end < start) return { type: 'invalid' };
      end = Math.min(end, totalSize - 1);
    }
  }

  return { type: 'ok', start, end };
}

function resolveRepoRoot(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') {
    throw new Error('仓库路径无效');
  }
  const selected = path.resolve(dirPath);
  if (!fs.existsSync(selected)) {
    throw new Error(`目录不存在：${selected}`);
  }
  const out = runGit(undefined, ['-C', selected, 'rev-parse', '--show-toplevel']);
  const root = String(out || '').trim();
  if (!root) throw new Error('所选目录不是 Git 仓库');
  return path.resolve(root);
}

function getHeadInfo(repoRoot) {
  const full = runGit(repoRoot, ['rev-parse', '--verify', 'HEAD'], { allowFail: true });
  if (!full) return { hasHead: false, fullHash: '', shortHash: '' };
  const fullHash = full.trim();
  const shortHash = fullHash.slice(0, 7);
  return { hasHead: Boolean(fullHash), fullHash, shortHash };
}

function assertNoSymlinkEscape(root, fullPath) {
  const rootResolved = path.resolve(root);
  const rootReal = fs.realpathSync(rootResolved);
  const relative = path.relative(rootResolved, fullPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw createCodedError('文件路径超出仓库根目录', 'INVALID_PATH');
  }

  const segments = relative ? relative.split(path.sep).filter(Boolean) : [];
  let current = rootResolved;
  let deepestExisting = rootReal;

  for (const seg of segments) {
    current = path.join(current, seg);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        break;
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw createCodedError('不支持操作符号链接路径', 'INVALID_PATH');
    }
    deepestExisting = fs.realpathSync(current);
  }

  const checkRel = path.relative(rootReal, deepestExisting);
  if (checkRel.startsWith('..') || path.isAbsolute(checkRel)) {
    throw createCodedError('文件路径超出仓库根目录', 'INVALID_PATH');
  }
  return { rootReal };
}

function getLastCommitInfo(repoRoot) {
  const out = runGit(repoRoot, ['log', '-1', '--format=%H%x1f%h%x1f%s'], { allowFail: true });
  if (!out) return null;
  const cleaned = out.replace(/\r?\n$/, '');
  if (!cleaned) return null;
  const [hash, shortHash, subject] = cleaned.split('\x1f');
  if (!hash) return null;
  return {
    hash: hash.trim(),
    shortHash: (shortHash || hash.slice(0, 7)).trim(),
    subject: subject || '(无提交说明)',
  };
}

function getUpstreamInfo(repoRoot) {
  const upstream = String(
    runGit(repoRoot, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], { allowFail: true }) || ''
  ).trim();
  if (!upstream) {
    return { upstream: '', ahead: 0, behind: 0 };
  }
  const countsRaw = String(
    runGit(repoRoot, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'], { allowFail: true }) || ''
  ).trim();
  const match = /^(\d+)\s+(\d+)$/.exec(countsRaw);
  return {
    upstream,
    ahead: match ? Number(match[1]) || 0 : 0,
    behind: match ? Number(match[2]) || 0 : 0,
  };
}

function getRemoteNames(repoRoot) {
  const out = String(runGit(repoRoot, ['remote'], { allowFail: true }) || '').trim();
  if (!out) return [];
  return out.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function hasParentCommit(repoRoot) {
  return Boolean(runGit(repoRoot, ['rev-parse', '--verify', 'HEAD~1'], { allowFail: true }));
}

function getRepositoryInfo(repoPath) {
  if (!repoPath) return null;
  const root = resolveRepoRoot(repoPath);
  const head = getHeadInfo(root);

  let branch = String(runGit(root, ['branch', '--show-current'], { allowFail: true }) || '').trim();
  if (!branch) {
    if (head.hasHead) {
      branch = 'detached HEAD';
    } else {
      const sym = String(runGit(root, ['symbolic-ref', '--short', 'HEAD'], { allowFail: true }) || '').trim();
      branch = sym || '未初始化分支';
    }
  }

  const statusOut = String(
    runGit(root, ['status', '--porcelain=v1', '--untracked-files=all'], { allowFail: true }) || ''
  );
  const { upstream, ahead, behind } = head.hasHead
    ? getUpstreamInfo(root)
    : { upstream: '', ahead: 0, behind: 0 };
  const hasRemote = getRemoteNames(root).length > 0;
  const canUndoCommit = head.hasHead ? hasParentCommit(root) : false;
  const lastCommit = head.hasHead ? getLastCommitInfo(root) : null;

  return {
    path: root,
    name: path.basename(root),
    branch,
    commit: head.hasHead ? head.shortHash : '未提交',
    clean: statusOut.trim().length === 0,
    ahead,
    behind,
    upstream,
    hasRemote,
    canUndoCommit,
    lastCommit,
  };
}

const KNOWN_REMOTE_PREFIXES = new Set(['origin', 'upstream', 'github', 'gitlab', 'bitbucket']);

function parseCommitDecorations(raw, remoteNames = null) {
  if (!raw || typeof raw !== 'string') return [];
  const remotes =
    remoteNames instanceof Set
      ? remoteNames
      : Array.isArray(remoteNames)
        ? new Set(remoteNames)
        : KNOWN_REMOTE_PREFIXES;
  const tokens = raw.split(',').map(part => part.trim()).filter(Boolean);
  const refs = [];
  for (const token of tokens) {
    if (token.startsWith('HEAD -> ')) {
      const name = token.slice('HEAD -> '.length).trim();
      if (name) refs.push({ name, kind: 'head', isCurrent: true });
      continue;
    }
    if (token === 'HEAD') {
      refs.push({ name: 'HEAD', kind: 'head', isCurrent: true });
      continue;
    }
    if (token.startsWith('tag: ')) {
      const name = token.slice('tag: '.length).trim();
      if (name) refs.push({ name, kind: 'tag', isCurrent: false });
      continue;
    }
    if (token.includes('/HEAD') || token.includes(' -> ')) {
      continue;
    }
    const slashIdx = token.indexOf('/');
    if (slashIdx > 0 && remotes.has(token.slice(0, slashIdx))) {
      refs.push({ name: token, kind: 'remote', isCurrent: false });
      continue;
    }
    refs.push({ name: token, kind: 'local', isCurrent: false });
  }
  return refs;
}

function getCommits(repoPath, limit = 20, options = {}) {
  const root = resolveRepoRoot(repoPath);
  const head = getHeadInfo(root);
  if (!head.hasHead) return [];

  let resolvedLimit = limit;
  let resolvedOptions = options;
  if (limit && typeof limit === 'object') {
    resolvedLimit = limit.limit;
    resolvedOptions = limit;
  }

  const parsedLimit = Number.isFinite(Number(resolvedLimit)) ? Math.floor(Number(resolvedLimit)) : 20;
  const safeLimit = Math.max(1, Math.min(200, parsedLimit));
  const includeAll = Boolean(resolvedOptions && resolvedOptions.all);

  const format = '%H%x1f%h%x1f%P%x1f%D%x1f%s%x1f%an%x1f%cr%x1e';
  const remoteNames = new Set(getRemoteNames(root));
  const args = ['log', '--topo-order'];
  if (includeAll) args.push('--all');
  args.push('-n', String(safeLimit), `--format=${format}`);
  const out = runGit(root, args, { allowFail: true });
  if (!out) return [];

  const commits = [];
  for (const record of out.split('\x1e')) {
    const cleaned = record.replace(/^\r?\n/, '');
    if (!cleaned) continue;
    const [hash, shortHash, parentsRaw, decorationsRaw, subject, author, relativeDate] = cleaned.split('\x1f');
    if (!hash) continue;
    const cleanHash = hash.trim();
    const parents = String(parentsRaw || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const refs = parseCommitDecorations(decorationsRaw, remoteNames);
    commits.push({
      hash: cleanHash,
      shortHash: (shortHash || cleanHash.slice(0, 7)).trim(),
      parents,
      refs,
      isHead: Boolean(head.fullHash && cleanHash === head.fullHash),
      subject: subject || '(无提交说明)',
      author: author || 'Unknown',
      relativeDate: relativeDate || '',
    });
  }
  return commits;
}

function normalizeStatusCode(rawStatus) {
  const code = String(rawStatus || '').trim().charAt(0).toUpperCase();
  if (code === 'A') return 'A';
  if (code === 'D') return 'D';
  if (code === 'R') return 'R';
  if (code === 'C') return 'C';
  if (code === 'U') return 'U';
  if (code === '?') return '?';
  return 'M';
}

const UNMERGED_STATUS_CODES = new Set(['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']);
const CONFLICT_START_RE = /^<{7}(?: (.*))?$/;
const CONFLICT_BASE_RE = /^\|{7}(?: (.*))?$/;
const CONFLICT_SEP_RE = /^={7}$/;
const CONFLICT_END_RE = /^>{7}(?: (.*))?$/;
const CONFLICT_START_BYTES = Buffer.from('<'.repeat(7));
const CONFLICT_SEP_BYTES = Buffer.from('='.repeat(7));
const CONFLICT_END_BYTES = Buffer.from('>'.repeat(7));

function parseConflictMarkers(content) {
  const empty = {
    hasConflict: false,
    leftText: '',
    rightText: '',
    leftLabel: '',
    rightLabel: '',
    baseText: null,
  };
  if (typeof content !== 'string' || content.length === 0) return empty;

  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  const leftLines = [];
  const rightLines = [];
  const baseLines = [];

  let state = 'normal'; // 'normal' | 'left' | 'base' | 'right'
  let hasConflict = false;
  let sawBaseMarker = false;
  let leftLabel = '';
  let rightLabel = '';

  let pendingStartLine = '';
  let pendingBaseMarkerLine = '';
  let pendingSepLine = '';
  let pendingLeftLabel = '';
  let hunkLeft = [];
  let hunkBase = [];
  let hunkRight = [];
  let hunkSawBase = false;

  const resetPending = () => {
    pendingStartLine = '';
    pendingBaseMarkerLine = '';
    pendingSepLine = '';
    pendingLeftLabel = '';
    hunkLeft = [];
    hunkBase = [];
    hunkRight = [];
    hunkSawBase = false;
  };

  const flushPendingAsLiteral = () => {
    if (state === 'normal') return;
    const raw = [pendingStartLine, ...hunkLeft];
    if (hunkSawBase) {
      raw.push(pendingBaseMarkerLine, ...hunkBase);
    }
    if (state === 'right') {
      raw.push(pendingSepLine, ...hunkRight);
    }
    leftLines.push(...raw);
    rightLines.push(...raw);
    baseLines.push(...raw);
    resetPending();
    state = 'normal';
  };

  for (const line of lines) {
    const startMatch = CONFLICT_START_RE.exec(line);
    if (startMatch) {
      if (state !== 'normal') {
        flushPendingAsLiteral();
      }
      state = 'left';
      pendingStartLine = line;
      pendingLeftLabel = (startMatch[1] || '').trim();
      continue;
    }

    if (state === 'left') {
      if (CONFLICT_BASE_RE.test(line)) {
        state = 'base';
        pendingBaseMarkerLine = line;
        hunkSawBase = true;
        continue;
      }
      if (CONFLICT_SEP_RE.test(line)) {
        state = 'right';
        pendingSepLine = line;
        continue;
      }
      hunkLeft.push(line);
      continue;
    }

    if (state === 'base') {
      if (CONFLICT_SEP_RE.test(line)) {
        state = 'right';
        pendingSepLine = line;
        continue;
      }
      hunkBase.push(line);
      continue;
    }

    if (state === 'right') {
      const endMatch = CONFLICT_END_RE.exec(line);
      if (endMatch) {
        hasConflict = true;
        if (!leftLabel && pendingLeftLabel) leftLabel = pendingLeftLabel;
        const currentRightLabel = (endMatch[1] || '').trim();
        if (!rightLabel && currentRightLabel) rightLabel = currentRightLabel;

        leftLines.push(...hunkLeft);
        rightLines.push(...hunkRight);
        if (hunkSawBase) {
          sawBaseMarker = true;
          baseLines.push(...hunkBase);
        } else {
          baseLines.push(...hunkLeft);
        }
        resetPending();
        state = 'normal';
        continue;
      }
      hunkRight.push(line);
      continue;
    }

    leftLines.push(line);
    rightLines.push(line);
    baseLines.push(line);
  }

  if (state !== 'normal') {
    flushPendingAsLiteral();
  }

  if (!hasConflict) return empty;

  return {
    hasConflict: true,
    leftText: leftLines.join('\n'),
    rightText: rightLines.join('\n'),
    leftLabel,
    rightLabel,
    baseText: sawBaseMarker ? baseLines.join('\n') : null,
  };
}

function bufferHasPotentialConflictMarkers(buf) {
  if (!buf || !Buffer.isBuffer(buf) || buf.length === 0 || isBinaryBuffer(buf)) return false;
  return (
    buf.includes(CONFLICT_START_BYTES) &&
    buf.includes(CONFLICT_SEP_BYTES) &&
    buf.includes(CONFLICT_END_BYTES)
  );
}

function getUnmergedPaths(repoRoot) {
  const raw = runGitRaw(repoRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=no'], {
    allowFail: true,
  });
  const unmerged = new Map();
  if (!raw || raw.length === 0) return unmerged;

  const tokens = raw.toString('utf8').split('\0');
  if (tokens[tokens.length - 1] === '') tokens.pop();

  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    i += 1;
    if (!token || token.length < 4) continue;
    const xy = token.slice(0, 2);
    const filePath = toPosixPath(token.slice(3));
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      i += 1; // skip original path
    }
    if (UNMERGED_STATUS_CODES.has(xy) && filePath) {
      unmerged.set(filePath, xy);
    }
  }
  return unmerged;
}

function estimateConflictStats(leftText, rightText) {
  const leftLines = leftText ? leftText.replace(/\n$/, '').split('\n') : [];
  const rightLines = rightText ? rightText.replace(/\n$/, '').split('\n') : [];
  let start = 0;
  const minLen = Math.min(leftLines.length, rightLines.length);
  while (start < minLen && leftLines[start] === rightLines[start]) start += 1;
  let leftEnd = leftLines.length - 1;
  let rightEnd = rightLines.length - 1;
  while (leftEnd >= start && rightEnd >= start && leftLines[leftEnd] === rightLines[rightEnd]) {
    leftEnd -= 1;
    rightEnd -= 1;
  }
  return {
    deleted: Math.max(0, leftEnd - start + 1),
    added: Math.max(0, rightEnd - start + 1),
  };
}

function isBinaryBuffer(buf) {
  if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) return false;
  const sample = buf.length > BINARY_CHECK_BYTES ? buf.subarray(0, BINARY_CHECK_BYTES) : buf;
  return sample.includes(0);
}

function decodeTextBuffer(buf) {
  if (!buf || buf.length === 0) return '';
  return buf.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function countTextLines(text) {
  if (!text) return 0;
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTextMeta(text, buf, fallback) {
  if (!buf) return fallback;
  const lines = countTextLines(text);
  const size = formatBytes(buf.length);
  return size ? `${lines} 行 · ${size}` : `${lines} 行`;
}

function parseNameStatusZ(rawBuffer) {
  if (!rawBuffer || rawBuffer.length === 0) return [];
  const tokens = rawBuffer.toString('utf8').split('\0');
  if (tokens[tokens.length - 1] === '') tokens.pop();

  const entries = [];
  let i = 0;
  while (i < tokens.length) {
    const rawStatus = tokens[i];
    i += 1;
    if (!rawStatus) continue;
    const status = normalizeStatusCode(rawStatus);
    if ((status === 'R' || status === 'C') && i + 1 < tokens.length) {
      const oldPath = toPosixPath(tokens[i]);
      const newPath = toPosixPath(tokens[i + 1]);
      i += 2;
      entries.push({ path: newPath, oldPath, status });
    } else if (i < tokens.length) {
      const filePath = toPosixPath(tokens[i]);
      i += 1;
      entries.push({ path: filePath, status });
    }
  }
  return entries;
}

function parseNumstatZ(rawBuffer) {
  const map = new Map();
  if (!rawBuffer || rawBuffer.length === 0) return map;

  const tokens = rawBuffer.toString('utf8').split('\0');
  if (tokens[tokens.length - 1] === '') tokens.pop();

  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    i += 1;
    if (!token) continue;
    const firstTab = token.indexOf('\t');
    const secondTab = firstTab === -1 ? -1 : token.indexOf('\t', firstTab + 1);
    if (firstTab === -1 || secondTab === -1) continue;

    const addedRaw = token.slice(0, firstTab);
    const deletedRaw = token.slice(firstTab + 1, secondTab);
    const rest = token.slice(secondTab + 1);

    let filePath = '';
    if (rest === '' && i + 1 < tokens.length) {
      // Rename/copy format in -z mode: "<add>\t<del>\t\0<old>\0<new>\0"
      i += 1; // skip oldPath
      filePath = toPosixPath(tokens[i]);
      i += 1;
    } else {
      filePath = toPosixPath(rest);
    }

    if (!filePath) continue;
    const binary = addedRaw === '-' || deletedRaw === '-';
    map.set(filePath, {
      added: binary ? 0 : (Number(addedRaw) || 0),
      deleted: binary ? 0 : (Number(deletedRaw) || 0),
      binary,
    });
  }
  return map;
}

function readWorkingFileBuffer(repoRoot, posixPath) {
  const { fullPath } = validateRelativePath(repoRoot, posixPath);
  try {
    const stat = fs.lstatSync(fullPath);
    if (stat.isDirectory()) return null;
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(fullPath);
      return Buffer.from(target, 'utf8');
    }
    if (stat.size > MAX_FILE_BYTES) {
      const fd = fs.openSync(fullPath, 'r');
      try {
        const probe = Buffer.allocUnsafe(BINARY_CHECK_BYTES);
        const bytesRead = fs.readSync(fd, probe, 0, BINARY_CHECK_BYTES, 0);
        const slice = probe.subarray(0, bytesRead);
        if (isBinaryBuffer(slice)) return slice;
      } finally {
        fs.closeSync(fd);
      }
      throw new Error(`文件过大（${formatBytes(stat.size)}），超出审查预览上限`);
    }
    return fs.readFileSync(fullPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

function readGitBlobBuffer(repoRoot, objectSpec) {
  return runGitRaw(repoRoot, ['show', objectSpec], {
    allowFail: true,
    maxBuffer: MAX_DIFF_BUFFER,
  });
}

function resolveCommitContext(repoRoot, commitRef) {
  const safeRef = assertValidRef(commitRef);
  const resolved = runGit(repoRoot, ['rev-parse', '--verify', `${safeRef}^{commit}`]);
  const fullHash = String(resolved || '').trim();
  if (!fullHash) throw new Error(`找不到提交：${safeRef}`);

  const parentsLine = String(runGit(repoRoot, ['rev-list', '--parents', '-n', '1', fullHash]) || '').trim();
  const parts = parentsLine.split(/\s+/).filter(Boolean);
  const parentHash = parts.length > 1 ? parts[1] : '';

  return {
    hash: fullHash,
    shortHash: fullHash.slice(0, 7),
    parentHash,
    parentShort: parentHash ? parentHash.slice(0, 7) : '',
    leftRef: parentHash || EMPTY_TREE_HASH,
    rightRef: fullHash,
  };
}

function getDiffArgsForScope(repoRoot, normalizedScope) {
  const head = getHeadInfo(repoRoot);

  if (normalizedScope.mode === 'working') {
    const baseRef = head.hasHead ? 'HEAD' : EMPTY_TREE_HASH;
    return {
      mode: 'working',
      head,
      leftRef: baseRef,
      rightRef: null, // working tree
      diffArgs: ['diff', '-M', '--find-renames', '--no-ext-diff', baseRef],
      includeUntracked: true,
    };
  }

  if (normalizedScope.mode === 'staged') {
    const baseRef = head.hasHead ? 'HEAD' : EMPTY_TREE_HASH;
    return {
      mode: 'staged',
      head,
      leftRef: baseRef,
      rightRef: ':0',
      diffArgs: ['diff', '--cached', '-M', '--find-renames', '--no-ext-diff', baseRef],
      includeUntracked: false,
    };
  }

  if (normalizedScope.mode === 'unstaged') {
    return {
      mode: 'unstaged',
      head,
      leftRef: ':0',
      rightRef: null,
      diffArgs: ['diff', '-M', '--find-renames', '--no-ext-diff'],
      includeUntracked: false,
    };
  }

  const commit = resolveCommitContext(repoRoot, normalizedScope.commit);
  return {
    mode: 'commit',
    head,
    commit,
    leftRef: commit.leftRef,
    rightRef: commit.rightRef,
    diffArgs: ['diff', '-M', '--find-renames', '--no-ext-diff', commit.leftRef, commit.rightRef],
    includeUntracked: false,
  };
}

function getChangesFromContext(repoRoot, ctx) {
  const nameStatusRaw = runGitRaw(repoRoot, [ctx.diffArgs[0], '--name-status', '-z', ...ctx.diffArgs.slice(1)], {
    allowFail: true,
  });
  const numstatRaw = runGitRaw(repoRoot, [ctx.diffArgs[0], '--numstat', '-z', ...ctx.diffArgs.slice(1)], {
    allowFail: true,
  });

  const entries = parseNameStatusZ(nameStatusRaw);
  const statsMap = parseNumstatZ(numstatRaw);
  const unmergedMap = ctx.mode === 'working' ? getUnmergedPaths(repoRoot) : new Map();

  const results = entries.map(entry => {
    const stats = statsMap.get(entry.path) || { added: 0, deleted: 0, binary: false };
    let status = entry.status;
    let conflict = false;

    if (ctx.mode === 'working') {
      if (unmergedMap.has(entry.path) || status === 'U') {
        status = 'U';
        conflict = true;
      } else if (!stats.binary && status !== 'D') {
        try {
          const buf = readWorkingFileBuffer(repoRoot, entry.path);
          if (bufferHasPotentialConflictMarkers(buf)) {
            const parsed = parseConflictMarkers(decodeTextBuffer(buf));
            if (parsed.hasConflict) {
              status = 'U';
              conflict = true;
            }
          }
        } catch {
          conflict = false;
        }
      }
    }

    const item = {
      path: entry.path,
      status,
      added: stats.added,
      deleted: stats.deleted,
      binary: stats.binary,
      conflict,
    };
    if (entry.oldPath) item.oldPath = entry.oldPath;
    return item;
  });

  if (ctx.mode === 'working' && unmergedMap.size > 0) {
    const seenUnmerged = new Set(results.map(item => item.path));
    for (const filePath of unmergedMap.keys()) {
      if (seenUnmerged.has(filePath)) continue;
      let binary = false;
      try {
        const workBuf = readWorkingFileBuffer(repoRoot, filePath);
        const s1 = workBuf ? null : readGitBlobBuffer(repoRoot, `:1:${filePath}`);
        const s2 = workBuf ? null : readGitBlobBuffer(repoRoot, `:2:${filePath}`);
        const s3 = workBuf ? null : readGitBlobBuffer(repoRoot, `:3:${filePath}`);
        binary =
          isBinaryBuffer(workBuf) ||
          isBinaryBuffer(s1) ||
          isBinaryBuffer(s2) ||
          isBinaryBuffer(s3);
      } catch {
        binary = false;
      }
      results.push({
        path: filePath,
        status: 'U',
        added: 0,
        deleted: 0,
        binary,
        conflict: true,
      });
      seenUnmerged.add(filePath);
    }
  }

  if (ctx.includeUntracked) {
    const seen = new Set(results.map(item => item.path));
    const untrackedRaw = runGitRaw(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z'], {
      allowFail: true,
    });
    if (untrackedRaw && untrackedRaw.length > 0) {
      const untrackedFiles = untrackedRaw.toString('utf8').split('\0').filter(Boolean);
      for (const rawFile of untrackedFiles) {
        const filePath = toPosixPath(rawFile);
        if (seen.has(filePath)) continue;
        let added = 0;
        let binary = false;
        let status = '?';
        let conflict = false;
        try {
          const buf = readWorkingFileBuffer(repoRoot, filePath);
          if (buf) {
            binary = isBinaryBuffer(buf);
            if (!binary) {
              const text = decodeTextBuffer(buf);
              added = countTextLines(text);
              if (bufferHasPotentialConflictMarkers(buf)) {
                const parsed = parseConflictMarkers(text);
                if (parsed.hasConflict) {
                  status = 'U';
                  conflict = true;
                }
              }
            }
          }
        } catch {
          binary = false;
        }
        results.push({
          path: filePath,
          status,
          added,
          deleted: 0,
          binary,
          conflict,
        });
      }
    }
  }

  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

function getChanges(repoPath, scope = { mode: 'working' }) {
  const root = resolveRepoRoot(repoPath);
  const normalizedScope = normalizeScope(scope);
  const ctx = getDiffArgsForScope(root, normalizedScope);
  return getChangesFromContext(root, ctx);
}

function getWorkingGroups(repoPath) {
  const root = resolveRepoRoot(repoPath);
  const head = getHeadInfo(root);
  const baseRef = head.hasHead ? 'HEAD' : EMPTY_TREE_HASH;
  const unmergedMap = getUnmergedPaths(root);

  // Staged changes (index vs HEAD/empty tree)
  const stagedNameStatusRaw = runGitRaw(
    root,
    ['diff', '--cached', '--name-status', '-z', '-M', '--find-renames', '--no-ext-diff', baseRef],
    { allowFail: true }
  );
  const stagedNumstatRaw = runGitRaw(
    root,
    ['diff', '--cached', '--numstat', '-z', '-M', '--find-renames', '--no-ext-diff', baseRef],
    { allowFail: true }
  );
  const stagedEntries = parseNameStatusZ(stagedNameStatusRaw);
  const stagedStats = parseNumstatZ(stagedNumstatRaw);

  const staged = [];
  for (const entry of stagedEntries) {
    if (unmergedMap.has(entry.path) || entry.status === 'U') continue;
    const stats = stagedStats.get(entry.path) || { added: 0, deleted: 0, binary: false };
    const item = {
      path: entry.path,
      status: entry.status,
      added: stats.added,
      deleted: stats.deleted,
      binary: stats.binary,
      conflict: false,
      untracked: false,
    };
    if (entry.oldPath) item.oldPath = entry.oldPath;
    staged.push(item);
  }
  staged.sort((a, b) => a.path.localeCompare(b.path));

  // Unstaged changes (working tree vs index) + unmerged conflicts + untracked files
  const unstagedNameStatusRaw = runGitRaw(
    root,
    ['diff', '--name-status', '-z', '-M', '--find-renames', '--no-ext-diff'],
    { allowFail: true }
  );
  const unstagedNumstatRaw = runGitRaw(
    root,
    ['diff', '--numstat', '-z', '-M', '--find-renames', '--no-ext-diff'],
    { allowFail: true }
  );
  const unstagedEntries = parseNameStatusZ(unstagedNameStatusRaw);
  const unstagedStats = parseNumstatZ(unstagedNumstatRaw);

  const unstaged = [];
  const seenUnstaged = new Set();

  for (const entry of unstagedEntries) {
    const stats = unstagedStats.get(entry.path) || { added: 0, deleted: 0, binary: false };
    let status = entry.status;
    let conflict = false;

    if (unmergedMap.has(entry.path) || status === 'U') {
      status = 'U';
      conflict = true;
    } else if (!stats.binary && status !== 'D') {
      try {
        const buf = readWorkingFileBuffer(root, entry.path);
        if (bufferHasPotentialConflictMarkers(buf)) {
          const parsed = parseConflictMarkers(decodeTextBuffer(buf));
          if (parsed.hasConflict) {
            status = 'U';
            conflict = true;
          }
        }
      } catch {
        conflict = false;
      }
    }

    const item = {
      path: entry.path,
      status,
      added: stats.added,
      deleted: stats.deleted,
      binary: stats.binary,
      conflict,
      untracked: false,
    };
    if (entry.oldPath) item.oldPath = entry.oldPath;
    unstaged.push(item);
    seenUnstaged.add(entry.path);
  }

  for (const filePath of unmergedMap.keys()) {
    if (seenUnstaged.has(filePath)) continue;
    let binary = false;
    try {
      const workBuf = readWorkingFileBuffer(root, filePath);
      const s1 = workBuf ? null : readGitBlobBuffer(root, `:1:${filePath}`);
      const s2 = workBuf ? null : readGitBlobBuffer(root, `:2:${filePath}`);
      const s3 = workBuf ? null : readGitBlobBuffer(root, `:3:${filePath}`);
      binary =
        isBinaryBuffer(workBuf) ||
        isBinaryBuffer(s1) ||
        isBinaryBuffer(s2) ||
        isBinaryBuffer(s3);
    } catch {
      binary = false;
    }
    unstaged.push({
      path: filePath,
      status: 'U',
      added: 0,
      deleted: 0,
      binary,
      conflict: true,
      untracked: false,
    });
    seenUnstaged.add(filePath);
  }

  const untrackedRaw = runGitRaw(root, ['ls-files', '--others', '--exclude-standard', '-z'], {
    allowFail: true,
  });
  if (untrackedRaw && untrackedRaw.length > 0) {
    const untrackedFiles = untrackedRaw.toString('utf8').split('\0').filter(Boolean);
    for (const rawFile of untrackedFiles) {
      const filePath = toPosixPath(rawFile);
      if (seenUnstaged.has(filePath)) continue;
      let added = 0;
      let binary = false;
      let status = '?';
      let conflict = false;
      try {
        const buf = readWorkingFileBuffer(root, filePath);
        if (buf) {
          binary = isBinaryBuffer(buf);
          if (!binary) {
            const text = decodeTextBuffer(buf);
            added = countTextLines(text);
            if (bufferHasPotentialConflictMarkers(buf)) {
              const parsed = parseConflictMarkers(text);
              if (parsed.hasConflict) {
                status = 'U';
                conflict = true;
              }
            }
          }
        }
      } catch {
        binary = false;
      }
      unstaged.push({
        path: filePath,
        status,
        added,
        deleted: 0,
        binary,
        conflict,
        untracked: true,
      });
      seenUnstaged.add(filePath);
    }
  }

  unstaged.sort((a, b) => a.path.localeCompare(b.path));
  return { staged, unstaged };
}

function assertValidBranchName(repoRoot, name) {
  if (typeof name !== 'string') {
    throw createCodedError('分支名称无效', 'INVALID_BRANCH');
  }
  if (!name || !name.trim()) {
    throw createCodedError('分支名称不能为空', 'INVALID_BRANCH');
  }
  if (name.startsWith('-')) {
    throw createCodedError('分支名称不能以 "-" 开头', 'INVALID_BRANCH');
  }
  if (/[\0\s]/.test(name)) {
    throw createCodedError('分支名称不能包含空白字符', 'INVALID_BRANCH');
  }
  const ok = runGit(repoRoot, ['check-ref-format', '--branch', name], { allowFail: true });
  if (ok === null) {
    throw createCodedError(`分支名称格式无效：${name}`, 'INVALID_BRANCH');
  }
  return name;
}

function parseUpstreamTrack(track) {
  const raw = String(track || '');
  const aheadMatch = /ahead (\d+)/.exec(raw);
  const behindMatch = /behind (\d+)/.exec(raw);
  return {
    ahead: aheadMatch ? Number(aheadMatch[1]) || 0 : 0,
    behind: behindMatch ? Number(behindMatch[1]) || 0 : 0,
  };
}

function getBranches(repoPath) {
  const root = resolveRepoRoot(repoPath);
  const format = '%(refname:short)%1f%(HEAD)%1f%(upstream:short)%1f%(upstream:track)%1e';
  const out = runGit(root, ['for-each-ref', `--format=${format}`, 'refs/heads'], { allowFail: true }) || '';

  const locals = [];
  let current = '';

  for (const record of out.split('\x1e')) {
    const cleaned = record.replace(/^\r?\n/, '');
    if (!cleaned) continue;
    const [nameRaw, headFlag, upstreamRaw, trackRaw] = cleaned.split('\x1f');
    const name = String(nameRaw || '').trim();
    if (!name) continue;
    const isCurrent = String(headFlag || '').trim() === '*';
    if (isCurrent) current = name;
    const { ahead, behind } = parseUpstreamTrack(trackRaw);
    locals.push({
      name,
      current: isCurrent,
      upstream: String(upstreamRaw || '').trim(),
      ahead,
      behind,
    });
  }

  locals.sort((a, b) => a.name.localeCompare(b.name));
  if (!current) {
    current = String(runGit(root, ['branch', '--show-current'], { allowFail: true }) || '').trim();
  }
  return { current, locals };
}

function checkoutBranch(repoPath, name) {
  const root = resolveRepoRoot(repoPath);
  const safeName = assertValidBranchName(root, name);
  runGitWrite(root, ['checkout', safeName, '--']);
  const branch = String(runGit(root, ['branch', '--show-current'], { allowFail: true }) || '').trim() || safeName;
  return { branch };
}

function createBranch(repoPath, name, startPoint) {
  const root = resolveRepoRoot(repoPath);
  const safeName = assertValidBranchName(root, name);
  const hasStart = startPoint !== undefined && startPoint !== null && String(startPoint).trim() !== '';
  if (hasStart) {
    const safeStart = assertValidRef(String(startPoint));
    runGitWrite(root, ['checkout', '-b', safeName, safeStart]);
  } else {
    runGitWrite(root, ['checkout', '-b', safeName]);
  }
  return { branch: safeName };
}

function validatePathArray(repoRoot, paths) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw createCodedError('请提供有效的文件路径列表', 'INVALID_PATH');
  }
  return paths.map((p) => {
    const { posixPath } = validateRelativePath(repoRoot, p);
    if (!posixPath) throw createCodedError('文件路径无效', 'INVALID_PATH');
    return posixPath;
  });
}

function stageFiles(repoPath, paths) {
  const root = resolveRepoRoot(repoPath);
  if (paths === 'all') {
    runGitWrite(root, ['add', '-A']);
    return { ok: true };
  }
  const safePaths = validatePathArray(root, paths);
  runGitWrite(root, ['add', '--', ...safePaths]);
  return { ok: true };
}

function unstageFiles(repoPath, paths) {
  const root = resolveRepoRoot(repoPath);
  const head = getHeadInfo(root);
  if (paths === 'all') {
    if (head.hasHead) {
      runGitWrite(root, ['reset', 'HEAD']);
    } else {
      runGitWrite(root, ['rm', '-r', '--cached', '--ignore-unmatch', '--', '.']);
    }
    return { ok: true };
  }
  const safePaths = validatePathArray(root, paths);
  if (head.hasHead) {
    runGitWrite(root, ['reset', 'HEAD', '--', ...safePaths]);
  } else {
    runGitWrite(root, ['rm', '--cached', '--ignore-unmatch', '--', ...safePaths]);
  }
  return { ok: true };
}

function discardFiles(repoPath, items) {
  const root = resolveRepoRoot(repoPath);
  if (!Array.isArray(items) || items.length === 0) {
    throw createCodedError('请提供要放弃变更的文件列表', 'INVALID_PATH');
  }

  for (const item of items) {
    if (!item || typeof item !== 'object') {
      throw createCodedError('放弃变更的参数项无效', 'INVALID_PATH');
    }
    const { posixPath, fullPath } = validateRelativePath(root, item.path);
    if (!posixPath) throw createCodedError('文件路径无效', 'INVALID_PATH');

    assertNoSymlinkEscape(root, fullPath);

    if (item.untracked === true) {
      let stat;
      try {
        stat = fs.lstatSync(fullPath);
      } catch (error) {
        if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
          continue;
        }
        throw error;
      }
      if (stat.isSymbolicLink()) {
        throw createCodedError('不支持删除符号链接文件', 'INVALID_PATH');
      }
      if (stat.isDirectory()) {
        throw createCodedError('不能直接删除目录，仅支持放弃单个未跟踪文件', 'EISDIR');
      }
      assertRealPathInsideRoot(root, fullPath);
      fs.rmSync(fullPath, { force: true });
    } else {
      runGitWrite(root, ['checkout', '--', posixPath]);
    }
  }

  return { ok: true };
}

function commitChanges(repoPath, options = {}) {
  const root = resolveRepoRoot(repoPath);
  const summary = String(options?.summary ?? '').trim();
  const description = String(options?.description ?? '').trim();
  const amend = Boolean(options?.amend);
  const stageAllIfEmpty = Boolean(options?.stageAllIfEmpty);

  if (!summary && !amend) {
    throw createCodedError('请输入提交摘要', 'INVALID_COMMIT_MESSAGE');
  }

  if (stageAllIfEmpty) {
    const head = getHeadInfo(root);
    const baseRef = head.hasHead ? 'HEAD' : EMPTY_TREE_HASH;
    const stagedRaw = runGitRaw(root, ['diff', '--cached', '--name-status', '-z', baseRef], {
      allowFail: true,
    });
    if (!stagedRaw || stagedRaw.length === 0) {
      runGitWrite(root, ['add', '-A']);
    }
  }

  const args = ['commit'];
  if (amend) args.push('--amend');
  if (summary) {
    args.push('-m', summary);
    if (description) args.push('-m', description);
  } else {
    args.push('--no-edit');
  }

  runGitWrite(root, args);
  const last = getLastCommitInfo(root);
  if (!last) {
    throw new Error('提交已完成，但无法读取最新提交信息');
  }
  return last;
}

function undoLastCommit(repoPath) {
  const root = resolveRepoRoot(repoPath);
  if (!hasParentCommit(root)) {
    throw new Error('当前没有可撤销的上一次提交（至少需要 2 个提交）');
  }
  runGitWrite(root, ['reset', '--soft', 'HEAD~1']);
  return { ok: true };
}

function revertCommit(repoPath, hash) {
  const root = resolveRepoRoot(repoPath);
  const safeHash = assertValidRef(hash);
  runGitWrite(root, ['revert', '--no-edit', safeHash]);
  return { ok: true };
}

function pullRemote(repoPath) {
  const root = resolveRepoRoot(repoPath);
  const output = runGitWrite(root, ['pull', '--ff-only']);
  return { output: String(output || '').trim() };
}

function pushRemote(repoPath) {
  const root = resolveRepoRoot(repoPath);
  const { upstream } = getUpstreamInfo(root);
  let output;
  if (upstream) {
    output = runGitWrite(root, ['push']);
  } else {
    const remotes = getRemoteNames(root);
    if (!remotes.includes('origin')) {
      throw new Error('当前分支未关联上游分支，且未配置名为 origin 的远程仓库');
    }
    const currentBranch = String(runGit(root, ['branch', '--show-current'], { allowFail: true }) || '').trim();
    if (!currentBranch) {
      throw new Error('当前处于分离 HEAD 状态，无法自动推送到 origin');
    }
    output = runGitWrite(root, ['push', '-u', 'origin', currentBranch]);
  }
  return { output: String(output || '').trim() };
}

function fetchRemote(repoPath) {
  const root = resolveRepoRoot(repoPath);
  const output = runGitWrite(root, ['fetch', '--prune']);
  return { output: String(output || '').trim() };
}

function applyFileContent(repoPath, filePath, content, markResolved = false) {
  const root = resolveRepoRoot(repoPath);
  const { posixPath, fullPath } = validateRelativePath(root, filePath);
  if (!posixPath) throw createCodedError('文件路径无效', 'INVALID_PATH');

  assertNoSymlinkEscape(root, fullPath);

  let exists = false;
  try {
    const stat = fs.lstatSync(fullPath);
    exists = true;
    if (stat.isSymbolicLink()) {
      throw createCodedError('不支持写入符号链接文件', 'INVALID_PATH');
    }
    if (stat.isDirectory()) {
      throw createCodedError('目标路径是目录，不能作为文件写入', 'EISDIR');
    }
  } catch (error) {
    if (!(error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))) {
      throw error;
    }
  }

  if (!exists) {
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    assertNoSymlinkEscape(root, fullPath);
  }

  const buf = Buffer.from(String(content ?? ''), 'utf8');
  fs.writeFileSync(fullPath, buf);

  if (markResolved) {
    runGitWrite(root, ['add', '--', posixPath]);
  }
  return { ok: true, bytes: buf.length };
}

function readSideBuffer(repoRoot, ref, filePath) {
  if (!ref || !filePath) return null;
  if (ref === EMPTY_TREE_HASH) return null;
  if (ref === ':0') return readGitBlobBuffer(repoRoot, `:0:${filePath}`);
  return readGitBlobBuffer(repoRoot, `${ref}:${filePath}`);
}

function buildLabels(ctx) {
  if (ctx.mode === 'working') {
    return {
      leftLabel: ctx.head.hasHead ? `HEAD · ${ctx.head.shortHash}` : '空基准 (Empty)',
      rightLabel: '工作区 (Working Tree)',
    };
  }
  if (ctx.mode === 'staged') {
    return {
      leftLabel: ctx.head.hasHead ? `HEAD · ${ctx.head.shortHash}` : '空基准 (Empty)',
      rightLabel: '暂存区 (Index)',
    };
  }
  if (ctx.mode === 'unstaged') {
    return {
      leftLabel: '暂存区 (Index)',
      rightLabel: '工作区 (Working Tree)',
    };
  }
  return {
    leftLabel: ctx.commit.parentHash ? `父提交 · ${ctx.commit.parentShort}` : '空树 (Initial)',
    rightLabel: `提交 · ${ctx.commit.shortHash}`,
  };
}

function getFileDiff(repoPath, filePath, scope = { mode: 'working' }) {
  const root = resolveRepoRoot(repoPath);
  const { posixPath } = validateRelativePath(root, filePath);
  const normalizedScope = normalizeScope(scope);
  const ctx = getDiffArgsForScope(root, normalizedScope);

  const changeList = getChangesFromContext(root, ctx);
  const entry = changeList.find(item => item.path === posixPath) || null;
  const status = entry ? entry.status : 'M';
  const oldPath = entry && entry.oldPath ? entry.oldPath : undefined;
  const leftPath = oldPath || posixPath;
  const labels = buildLabels(ctx);

  if (ctx.mode === 'working') {
    const unmergedMap = getUnmergedPaths(root);
    const unmergedCode = unmergedMap.get(posixPath) || null;
    const workingBuf = status === 'D' ? null : readWorkingFileBuffer(root, posixPath);
    const parsedMarkers =
      workingBuf && bufferHasPotentialConflictMarkers(workingBuf)
        ? parseConflictMarkers(decodeTextBuffer(workingBuf))
        : null;
    const isConflict = Boolean(unmergedCode) || Boolean(parsedMarkers && parsedMarkers.hasConflict);

    if (isConflict) {
      const stage1Buf = unmergedCode ? readGitBlobBuffer(root, `:1:${posixPath}`) : null;
      const stage2Buf = unmergedCode ? readGitBlobBuffer(root, `:2:${posixPath}`) : null;
      const stage3Buf = unmergedCode ? readGitBlobBuffer(root, `:3:${posixPath}`) : null;

      const conflictBinary =
        Boolean(entry && entry.binary) ||
        isBinaryBuffer(workingBuf) ||
        isBinaryBuffer(stage1Buf) ||
        isBinaryBuffer(stage2Buf) ||
        isBinaryBuffer(stage3Buf);

      const markerLeftLabel = parsedMarkers && parsedMarkers.hasConflict ? parsedMarkers.leftLabel : '';
      const markerRightLabel = parsedMarkers && parsedMarkers.hasConflict ? parsedMarkers.rightLabel : '';
      const conflictLeftLabel = markerLeftLabel ? `本地 · ${markerLeftLabel}` : '本地 · HEAD (Ours)';
      const conflictRightLabel = markerRightLabel ? `传入 · ${markerRightLabel}` : '传入 · Incoming (Theirs)';

      if (conflictBinary) {
        const result = {
          path: posixPath,
          status: 'U',
          binary: true,
          conflict: true,
          baseText: null,
          leftLabel: conflictLeftLabel,
          rightLabel: conflictRightLabel,
          leftMeta: stage2Buf ? `二进制文件 · ${formatBytes(stage2Buf.length)}` : '无本地内容',
          rightMeta: stage3Buf ? `二进制文件 · ${formatBytes(stage3Buf.length)}` : '无传入内容',
          leftText: '',
          rightText: '',
          stats: entry ? { added: entry.added, deleted: entry.deleted } : { added: 0, deleted: 0 },
        };
        if (oldPath) result.oldPath = oldPath;
        return result;
      }

      const baseText =
        stage1Buf !== null
          ? decodeTextBuffer(stage1Buf)
          : parsedMarkers && parsedMarkers.baseText !== null
            ? parsedMarkers.baseText
            : '';

      const leftText =
        stage2Buf !== null
          ? decodeTextBuffer(stage2Buf)
          : parsedMarkers && parsedMarkers.hasConflict
            ? parsedMarkers.leftText
            : '';

      const rightText =
        stage3Buf !== null
          ? decodeTextBuffer(stage3Buf)
          : parsedMarkers && parsedMarkers.hasConflict
            ? parsedMarkers.rightText
            : '';

      const leftMeta =
        stage2Buf !== null
          ? formatTextMeta(leftText, stage2Buf, '空内容')
          : parsedMarkers && parsedMarkers.hasConflict
            ? `${countTextLines(leftText)} 行 · 冲突标记`
            : '本地已删除 / 无内容';
      const rightMeta =
        stage3Buf !== null
          ? formatTextMeta(rightText, stage3Buf, '空内容')
          : parsedMarkers && parsedMarkers.hasConflict
            ? `${countTextLines(rightText)} 行 · 冲突标记`
            : '传入已删除 / 无内容';

      const stats = estimateConflictStats(leftText, rightText);

      const result = {
        path: posixPath,
        status: 'U',
        binary: false,
        conflict: true,
        baseText,
        leftLabel: conflictLeftLabel,
        rightLabel: conflictRightLabel,
        leftMeta,
        rightMeta,
        leftText,
        rightText,
        stats,
      };
      if (oldPath) result.oldPath = oldPath;
      return result;
    }
  }

  let leftBuf = null;
  let rightBuf = null;

  if (status === '?' || status === 'A') {
    leftBuf = null;
  } else {
    leftBuf = readSideBuffer(root, ctx.leftRef, leftPath);
  }

  if (status === 'D') {
    rightBuf = null;
  } else if (ctx.rightRef === null) {
    rightBuf = readWorkingFileBuffer(root, posixPath);
  } else {
    rightBuf = readSideBuffer(root, ctx.rightRef, posixPath);
  }

  const binary = Boolean(entry && entry.binary) || isBinaryBuffer(leftBuf) || isBinaryBuffer(rightBuf);
  const stats = entry
    ? { added: entry.added, deleted: entry.deleted }
    : { added: 0, deleted: 0 };

  if (binary) {
    const result = {
      path: posixPath,
      status,
      binary: true,
      conflict: false,
      baseText: null,
      leftLabel: labels.leftLabel,
      rightLabel: labels.rightLabel,
      leftMeta: leftBuf ? `二进制文件 · ${formatBytes(leftBuf.length)}` : '无基准内容',
      rightMeta: rightBuf ? `二进制文件 · ${formatBytes(rightBuf.length)}` : '已删除',
      leftText: '',
      rightText: '',
      stats,
    };
    if (oldPath) result.oldPath = oldPath;
    return result;
  }

  const leftText = decodeTextBuffer(leftBuf);
  const rightText = decodeTextBuffer(rightBuf);

  const leftFallback = status === '?' || status === 'A' ? '新文件 · 无基准内容' : '空内容';
  const rightFallback = status === 'D' ? '已删除' : '空内容';
  const leftBaseMeta = formatTextMeta(leftText, leftBuf, leftFallback);
  const leftMeta = oldPath ? `${oldPath} · ${leftBaseMeta}` : leftBaseMeta;
  const rightMeta = formatTextMeta(rightText, rightBuf, rightFallback);

  const result = {
    path: posixPath,
    status,
    binary: false,
    conflict: false,
    baseText: null,
    leftLabel: labels.leftLabel,
    rightLabel: labels.rightLabel,
    leftMeta,
    rightMeta,
    leftText,
    rightText,
    stats,
  };
  if (oldPath) result.oldPath = oldPath;
  return result;
}

function normalizePathForCompare(p) {
  return path.resolve(String(p || '')).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function parseBlamePorcelain(output) {
  if (!output || typeof output !== 'string') return [];
  const rawLines = output.replace(/\r\n/g, '\n').split('\n');
  const commits = new Map();
  const lines = [];
  let currentHash = '';
  let currentLine = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const row = rawLines[i];
    if (!row) continue;

    if (row.startsWith('\t')) {
      const meta = commits.get(currentHash) || {
        hash: currentHash,
        shortHash: currentHash.slice(0, 7),
        author: '',
        authorTime: 0,
        summary: '',
      };
      const isZero = /^0{40}$/.test(currentHash);
      lines.push({
        line: currentLine,
        hash: currentHash,
        shortHash: isZero ? '工作区' : currentHash.slice(0, 7),
        author: isZero ? '未提交改动' : (meta.author || 'Unknown'),
        authorTime: meta.authorTime || 0,
        summary: isZero ? '当前工作区尚未提交的修改' : (meta.summary || ''),
        uncommitted: isZero,
      });
      continue;
    }

    const headerMatch = /^([0-9a-f]{40})\s+\d+\s+(\d+)/.exec(row);
    if (headerMatch) {
      currentHash = headerMatch[1];
      currentLine = Number(headerMatch[2]);
      if (!commits.has(currentHash)) {
        commits.set(currentHash, {
          hash: currentHash,
          shortHash: currentHash.slice(0, 7),
          author: '',
          authorTime: 0,
          summary: '',
        });
      }
      continue;
    }

    if (currentHash) {
      const meta = commits.get(currentHash);
      if (row.startsWith('author ')) {
        meta.author = row.slice(7);
      } else if (row.startsWith('author-time ')) {
        const ts = Number(row.slice(12));
        if (Number.isFinite(ts)) meta.authorTime = ts;
      } else if (row.startsWith('summary ')) {
        meta.summary = row.slice(8);
      }
    }
  }

  return lines;
}

function getFileBlame(repoPath, filePath, ref) {
  const root = resolveRepoRoot(repoPath);
  const { posixPath } = validateRelativePath(root, filePath);
  const args = ['blame', '--porcelain'];
  let resolvedRef = 'WORKING';
  if (typeof ref === 'string' && ref.trim() && ref.trim() !== 'WORKING') {
    const cleanRef = ref.trim();
    if (!/^[A-Za-z0-9._/^~:-]+$/.test(cleanRef) || cleanRef.startsWith('-')) {
      throw createCodedError('无效的 Git 引用', 'INVALID_REF');
    }
    args.push(cleanRef);
    resolvedRef = cleanRef;
  }
  args.push('--', posixPath);

  const output = runGit(root, args, { allowFail: true });
  if (output === null) {
    return {
      supported: false,
      path: posixPath,
      ref: resolvedRef,
      lines: [],
      reason: '此文件尚未提交或无法执行 Git Blame',
    };
  }
  return {
    supported: true,
    path: posixPath,
    ref: resolvedRef,
    lines: parseBlamePorcelain(output),
  };
}

function parseWorktreePorcelain(output, currentRoot = '') {
  if (!output || typeof output !== 'string') return [];
  const normCurrent = currentRoot ? normalizePathForCompare(currentRoot) : '';
  const blocks = output.replace(/\r\n/g, '\n').trim().split(/\n\n+/);
  const worktrees = [];

  blocks.forEach((block, idx) => {
    const rows = block.split('\n').filter(Boolean);
    const entry = {
      path: '',
      name: '',
      branch: '',
      head: '',
      shortHash: '',
      bare: false,
      detached: false,
      isCurrent: false,
      isMain: idx === 0,
    };
    for (const row of rows) {
      if (row.startsWith('worktree ')) {
        entry.path = row.slice(9).trim();
        entry.name = path.basename(entry.path) || entry.path;
      } else if (row.startsWith('HEAD ')) {
        entry.head = row.slice(5).trim();
        entry.shortHash = entry.head.slice(0, 7);
      } else if (row.startsWith('branch ')) {
        const ref = row.slice(7).trim();
        entry.branch = ref.replace(/^refs\/heads\//, '');
      } else if (row === 'bare') {
        entry.bare = true;
      } else if (row === 'detached') {
        entry.detached = true;
      }
    }
    if (entry.path) {
      if (!entry.branch) {
        entry.branch = entry.detached ? (entry.shortHash || 'HEAD') : (entry.bare ? 'bare' : 'HEAD');
      }
      entry.isCurrent = normCurrent ? normalizePathForCompare(entry.path) === normCurrent : false;
      worktrees.push(entry);
    }
  });

  return worktrees;
}

function getWorktrees(repoPath) {
  const root = resolveRepoRoot(repoPath);
  const output = runGit(root, ['worktree', 'list', '--porcelain'], { allowFail: true });
  if (output === null) {
    return [];
  }
  return parseWorktreePorcelain(output, root);
}

function quoteSqliteIdent(ident) {
  return `"${String(ident).replace(/"/g, '""')}"`;
}

function serializeSqliteCell(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return `[BLOB ${value.byteLength} B]`;
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return value;
}

function readSqliteDatabase(repoPath, filePath, options = {}) {
  const root = resolveRepoRoot(repoPath);
  const { posixPath } = validateRelativePath(root, filePath);
  const resolved = resolveSafeRepoFilePath(root, filePath);
  const stat = fs.statSync(resolved.fullPath);

  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (error) {
    throw createCodedError(
      `当前运行环境不支持内置 SQLite 读取：${error.message || error}`,
      'SQLITE_UNAVAILABLE'
    );
  }

  const rawLimit = options && options.limit !== undefined ? Number(options.limit) : 100;
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 100;
  const rawOffset = options && options.offset !== undefined ? Number(options.offset) : 0;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;

  let db;
  try {
    db = new DatabaseSync(resolved.fullPath, { readOnly: true });
    const tableRows = db
      .prepare(
        "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name"
      )
      .all();

    const tables = tableRows.map((row) => {
      const name = String(row.name);
      const qName = quoteSqliteIdent(name);
      let rowCount = 0;
      try {
        const countRes = db.prepare(`SELECT COUNT(*) AS cnt FROM ${qName}`).get();
        rowCount = Number(countRes?.cnt ?? 0);
      } catch {
        rowCount = 0;
      }
      let columns = [];
      try {
        columns = db
          .prepare(`PRAGMA table_info(${qName})`)
          .all()
          .map((col) => ({
            cid: Number(col.cid),
            name: String(col.name),
            type: String(col.type || ''),
            notnull: Boolean(col.notnull),
            pk: Number(col.pk || 0),
            defaultValue: col.dflt_value === null ? null : String(col.dflt_value),
          }));
      } catch {
        columns = [];
      }
      return {
        name,
        type: String(row.type || 'table'),
        rowCount,
        columns,
      };
    });

    const requested = typeof options?.table === 'string' ? options.table : '';
    const activeMeta = tables.find((t) => t.name === requested) || tables[0] || null;

    let columns = [];
    let rows = [];
    let totalRows = 0;
    if (activeMeta) {
      columns = activeMeta.columns.map((c) => c.name);
      totalRows = activeMeta.rowCount;
      const qActive = quoteSqliteIdent(activeMeta.name);
      const rawData = db
        .prepare(`SELECT * FROM ${qActive} LIMIT ? OFFSET ?`)
        .all(limit, offset);
      if (columns.length === 0 && rawData.length > 0) {
        columns = Object.keys(rawData[0]);
      }
      rows = rawData.map((item) => columns.map((col) => serializeSqliteCell(item[col])));
    }

    return {
      path: posixPath,
      name: resolved.name,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      tables,
      activeTable: activeMeta ? activeMeta.name : '',
      columns,
      rows,
      totalRows,
      limit,
      offset,
    };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close errors on read-only handle
      }
    }
  }
}

function validateSingleFilePatch(posixPath, patchText) {
  if (typeof patchText !== 'string' || !patchText.trim()) {
    throw createCodedError('Patch 内容不能为空', 'INVALID_PATCH');
  }
  const normalized = patchText.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  let headerCount = 0;
  for (const line of lines) {
    if (line.startsWith('--- a/') || line.startsWith('+++ b/')) {
      headerCount += 1;
      const referenced = line.slice(6).trim();
      if (referenced !== posixPath) {
        throw createCodedError(`Patch 文件路径不匹配：${referenced}`, 'INVALID_PATCH');
      }
    }
  }
  if (headerCount < 2) {
    throw createCodedError('Patch 缺少标准文件头', 'INVALID_PATCH');
  }
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`;
}

function matchIndexLineEndings(root, posixPath, patchText) {
  const indexBuf = runGitRaw(root, ['show', `:${posixPath}`], { allowFail: true });
  const usesCrlf = Boolean(indexBuf && indexBuf.includes(Buffer.from('\r\n')));
  if (!usesCrlf) return patchText;
  // Convert only hunk body lines (space / + / -) to CRLF, keep patch headers clean or CRLF-compatible
  return patchText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('@@ ')) {
        return line;
      }
      return line;
    })
    .join('\r\n');
}

function stageHunk(repoPath, filePath, patchText) {
  const root = resolveRepoRoot(repoPath);
  const { posixPath } = validateRelativePath(root, filePath);
  const safePatch = validateSingleFilePatch(posixPath, patchText);
  const alignedPatch = matchIndexLineEndings(root, posixPath, safePatch);
  runGitWrite(root, ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', '-'], {
    input: alignedPatch,
  });
  return { ok: true, path: posixPath, action: 'stage-hunk' };
}

function unstageHunk(repoPath, filePath, patchText) {
  const root = resolveRepoRoot(repoPath);
  const { posixPath } = validateRelativePath(root, filePath);
  const safePatch = validateSingleFilePatch(posixPath, patchText);
  const alignedPatch = matchIndexLineEndings(root, posixPath, safePatch);
  runGitWrite(root, ['apply', '--cached', '--reverse', '--unidiff-zero', '--whitespace=nowarn', '-'], {
    input: alignedPatch,
  });
  return { ok: true, path: posixPath, action: 'unstage-hunk' };
}

module.exports = {
  resolveGitBinary,
  resolveRepoRoot,
  getRepositoryInfo,
  parseCommitDecorations,
  getCommits,
  getChanges,
  getWorkingGroups,
  getFileDiff,
  getBranches,
  checkoutBranch,
  createBranch,
  stageFiles,
  unstageFiles,
  discardFiles,
  commitChanges,
  undoLastCommit,
  revertCommit,
  pullRemote,
  pushRemote,
  fetchRemote,
  applyFileContent,
  parseConflictMarkers,
  classifyFile,
  listRepoFiles,
  readRepoFile,
  resolveSafeRepoFilePath,
  parseHttpRange,
  parseBlamePorcelain,
  getFileBlame,
  parseWorktreePorcelain,
  getWorktrees,
  readSqliteDatabase,
  stageHunk,
  unstageHunk,
};
