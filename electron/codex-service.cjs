'use strict';

const { EventEmitter } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let appVersion = '0.5.1';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  if (typeof pkg?.version === 'string' && pkg.version.trim()) {
    appVersion = pkg.version.trim();
  }
} catch {
  // Keep fallback version
}

const CLIENT_INFO = {
  name: 'git-review-lite',
  version: appVersion,
};

const VALID_APPROVAL_DECISIONS = new Set(['accept', 'acceptForSession', 'decline']);
const MAX_DESKTOP_URL_LENGTH = 1800;
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;

let cachedDesktopApp = null;
let cachedAppxInstallLocation = undefined;
let cachedVersionByPath = new Map();

function isElectronRuntime() {
  return Boolean(process.versions && process.versions.electron);
}

function getCodexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function fileExists(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findRealNodeExecutable() {
  if (!isElectronRuntime()) {
    return { command: process.execPath, env: {} };
  }
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(cmd, ['node'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    const first = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && fileExists(line));
    if (first) {
      return { command: first, env: {} };
    }
  } catch {
    // Fall back to Electron binary with ELECTRON_RUN_AS_NODE=1
  }
  return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

function getWindowsAppxInstallLocation(forceRefresh = false) {
  if (process.platform !== 'win32') return null;
  if (!forceRefresh && cachedAppxInstallLocation !== undefined) {
    return cachedAppxInstallLocation;
  }
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-AppxPackage OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1).InstallLocation',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 6000,
      }
    );
    const loc = out.trim();
    cachedAppxInstallLocation = loc || null;
  } catch {
    cachedAppxInstallLocation = null;
  }
  return cachedAppxInstallLocation;
}

function buildSpecForJsEntry(jsPath) {
  const node = findRealNodeExecutable();
  return {
    command: node.command,
    baseArgs: [jsPath],
    args: [jsPath, 'app-server', '--listen', 'stdio://'],
    env: node.env,
    cliPath: jsPath,
    kind: 'node-script',
  };
}

function buildSpecForBinary(binPath) {
  return {
    command: binPath,
    baseArgs: [],
    args: ['app-server', '--listen', 'stdio://'],
    env: {},
    cliPath: binPath,
    kind: 'binary',
  };
}

function buildSpecForWindowsCmd(cmdPath) {
  const dir = path.dirname(cmdPath);
  const siblingJs = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  if (fileExists(siblingJs)) {
    return buildSpecForJsEntry(siblingJs);
  }
  const comSpec = process.env.ComSpec || 'cmd.exe';
  return {
    command: comSpec,
    baseArgs: ['/d', '/s', '/c', cmdPath],
    args: ['/d', '/s', '/c', cmdPath, 'app-server', '--listen', 'stdio://'],
    env: {},
    cliPath: cmdPath,
    kind: 'cmd-wrapper',
  };
}

function specFromPath(candidate) {
  if (!fileExists(candidate)) return null;
  const lower = candidate.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.cjs') || lower.endsWith('.mjs')) {
    return buildSpecForJsEntry(candidate);
  }
  if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
    return buildSpecForWindowsCmd(candidate);
  }
  return buildSpecForBinary(candidate);
}

function resolveCodexLaunchSpec() {
  const envBin = process.env.CODEX_BIN ? process.env.CODEX_BIN.trim() : '';
  if (envBin) {
    const spec = specFromPath(envBin);
    if (spec) return spec;
  }

  if (process.platform === 'win32') {
    if (process.env.APPDATA) {
      const npmJs = path.join(
        process.env.APPDATA,
        'npm',
        'node_modules',
        '@openai',
        'codex',
        'bin',
        'codex.js'
      );
      if (fileExists(npmJs)) {
        return buildSpecForJsEntry(npmJs);
      }
    }

    const appxLoc = getWindowsAppxInstallLocation();
    if (appxLoc) {
      const appxExe = path.join(appxLoc, 'app', 'resources', 'codex.exe');
      if (fileExists(appxExe)) {
        return buildSpecForBinary(appxExe);
      }
    }

    try {
      const out = execFileSync('where.exe', ['codex'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      });
      const lines = out
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

      // Prefer native .exe or sibling codex.js before cmd wrapper
      for (const line of lines) {
        if (line.toLowerCase().endsWith('.exe') && fileExists(line)) {
          return buildSpecForBinary(line);
        }
      }
      for (const line of lines) {
        const lower = line.toLowerCase();
        if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
          const siblingJs = path.join(path.dirname(line), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
          if (fileExists(siblingJs)) {
            return buildSpecForJsEntry(siblingJs);
          }
        } else if (fileExists(line)) {
          const siblingJs = path.join(path.dirname(line), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
          if (fileExists(siblingJs)) {
            return buildSpecForJsEntry(siblingJs);
          }
        }
      }
      for (const line of lines) {
        const spec = specFromPath(line);
        if (spec) return spec;
      }
    } catch {
      // Not found on PATH
    }

    return null;
  }

  // macOS / Linux
  try {
    const out = execFileSync('which', ['codex'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const first = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && fileExists(line));
    if (first) return specFromPath(first);
  } catch {
    // Check common install paths
  }

  for (const fallback of ['/opt/homebrew/bin/codex', '/usr/local/bin/codex']) {
    if (fileExists(fallback)) {
      return specFromPath(fallback);
    }
  }

  return null;
}

function getCodexVersion(spec) {
  if (!spec) return null;
  if (cachedVersionByPath.has(spec.cliPath)) {
    return cachedVersionByPath.get(spec.cliPath);
  }
  try {
    const out = execFileSync(spec.command, [...spec.baseArgs, '--version'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      env: { ...process.env, ...(spec.env || {}) },
    });
    const version = out.trim().split(/\r?\n/)[0] || null;
    cachedVersionByPath.set(spec.cliPath, version);
    return version;
  } catch {
    return null;
  }
}

function detectDesktopApp(options = {}) {
  const forceRefresh = Boolean(options && options.refresh);
  if (!forceRefresh && cachedDesktopApp !== null) {
    return cachedDesktopApp;
  }

  let available = false;
  if (process.platform === 'win32') {
    const appxLoc = getWindowsAppxInstallLocation(forceRefresh);
    if (appxLoc) {
      available = true;
    } else {
      for (const regKey of ['HKCU\\Software\\Classes\\codex', 'HKCR\\codex']) {
        try {
          execFileSync('reg.exe', ['query', regKey], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 4000,
          });
          available = true;
          break;
        } catch {
          // Continue checking
        }
      }
    }
  } else if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/Codex.app',
      '/Applications/ChatGPT.app',
      path.join(os.homedir(), 'Applications', 'Codex.app'),
      path.join(os.homedir(), 'Applications', 'ChatGPT.app'),
    ];
    available = candidates.some((candidate) => {
      try {
        return fs.existsSync(candidate);
      } catch {
        return false;
      }
    });
  }

  cachedDesktopApp = available;
  return available;
}

function normalizeRepoPath(inputPath, platform = process.platform) {
  if (!inputPath || typeof inputPath !== 'string') return '';
  let value = inputPath.trim();
  if (!value) return '';

  const looksWindows = platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(value);
  value = value.replace(/\\/g, '/');

  // Remove trailing slashes except for root "/" or "C:/"
  if (/^[a-zA-Z]:\/+$/.test(value)) {
    value = `${value[0].toLowerCase()}:/`;
  } else {
    while (value.length > 1 && value.endsWith('/')) {
      value = value.slice(0, -1);
    }
  }

  if (looksWindows) {
    value = value.toLowerCase();
  }
  return value;
}

function toTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Heuristic: values under 1e12 are Unix seconds
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
    const num = Number(value);
    if (Number.isFinite(num)) {
      return num < 1e12 ? num * 1000 : num;
    }
  }
  return 0;
}

function normalizeThreadList(rawList, repoRoot = '', limit = undefined) {
  const arr = Array.isArray(rawList)
    ? rawList
    : (Array.isArray(rawList?.data) ? rawList.data : (Array.isArray(rawList?.threads) ? rawList.threads : []));

  const normRepo = normalizeRepoPath(repoRoot);

  const normalized = arr.map((item) => {
    const id = item?.id || item?.threadId || '';
    const cwd = item?.cwd || '';
    const normCwd = normalizeRepoPath(cwd);
    const matchesRepo = Boolean(
      normRepo &&
      normCwd &&
      (normCwd === normRepo || (normRepo !== '/' && normCwd.startsWith(`${normRepo}/`)))
    );
    const updatedAt = item?.updatedAt ?? item?.recencyAt ?? item?.createdAt ?? null;
    const preview = item?.preview || item?.title || item?.summary || item?.name || '';
    return {
      ...item,
      id,
      cwd,
      preview,
      updatedAt,
      status: item?.status || 'idle',
      matchesRepo,
    };
  });

  normalized.sort((a, b) => {
    if (a.matchesRepo !== b.matchesRepo) {
      return a.matchesRepo ? -1 : 1;
    }
    return toTimestampMs(b.updatedAt) - toTimestampMs(a.updatedAt);
  });

  if (typeof limit === 'number' && limit > 0) {
    return normalized.slice(0, limit);
  }
  return normalized;
}

function normalizeModels(raw) {
  const list = Array.isArray(raw)
    ? raw
    : (Array.isArray(raw?.data) ? raw.data : (Array.isArray(raw?.models) ? raw.models : []));

  return list
    .map((item) => {
      if (typeof item === 'string') {
        return {
          id: item,
          model: item,
          displayName: item,
          description: '',
          isDefault: false,
        };
      }
      const id = item?.id || item?.model || item?.slug || item?.name || '';
      const displayName = item?.displayName || item?.display_name || item?.name || id;
      return {
        ...item,
        id,
        model: item?.model || id,
        displayName,
        description: item?.description || '',
        isDefault: Boolean(item?.isDefault || item?.is_default),
      };
    })
    .filter((m) => m.id);
}

function extractUserMessageText(item) {
  if (!item || typeof item !== 'object') return '';
  if (typeof item.text === 'string' && item.text.trim()) return item.text;
  if (Array.isArray(item.content)) {
    return item.content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && part.type === 'text' && typeof part.text === 'string') return part.text;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function extractReasoningText(item) {
  if (!item || typeof item !== 'object') return '';
  const parts = [];
  if (Array.isArray(item.summary)) {
    for (const s of item.summary) {
      if (typeof s === 'string' && s.trim()) parts.push(s.trim());
    }
  } else if (typeof item.summary === 'string' && item.summary.trim()) {
    parts.push(item.summary.trim());
  }
  if (Array.isArray(item.content)) {
    for (const c of item.content) {
      if (typeof c === 'string' && c.trim()) parts.push(c.trim());
      else if (c && typeof c.text === 'string' && c.text.trim()) parts.push(c.text.trim());
    }
  } else if (typeof item.content === 'string' && item.content.trim()) {
    parts.push(item.content.trim());
  }
  return parts.join('\n');
}

function normalizeHistoryError(err) {
  if (!err) return null;
  if (typeof err === 'string') return err;
  if (typeof err.message === 'string' && err.message) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function normalizeHistoryItem(item) {
  if (!item || typeof item !== 'object') return null;
  const type = item.type;
  const id = item.id || '';

  if (type === 'userMessage') {
    const text = extractUserMessageText(item);
    return text ? { id, type: 'userMessage', text } : null;
  }

  if (type === 'agentMessage') {
    const text = typeof item.text === 'string' ? item.text : '';
    return text ? { id, type: 'agentMessage', text } : null;
  }

  if (type === 'reasoning') {
    const text = extractReasoningText(item);
    return text ? { id, type: 'reasoning', text } : null;
  }

  if (type === 'commandExecution') {
    const title = Array.isArray(item.command) ? item.command.join(' ') : (item.command || '命令输出');
    const text = typeof item.output === 'string' ? item.output : (typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '');
    if (!title && !text) return null;
    return { id, type: 'commandExecution', title, text };
  }

  if (type === 'fileChange') {
    const summary = Array.isArray(item.changes)
      ? item.changes.map((c) => c?.path).filter(Boolean).join(', ')
      : '';
    const title = item.summary || summary || '文件变更';
    const text = typeof item.patch === 'string' ? item.patch : (typeof item.diff === 'string' ? item.diff : '');
    return { id, type: 'fileChange', title, text };
  }

  return null;
}

function normalizeThreadHistory(threadId, rawResponse) {
  const rawTurns = Array.isArray(rawResponse)
    ? rawResponse
    : Array.isArray(rawResponse?.data)
      ? rawResponse.data
      : Array.isArray(rawResponse?.thread?.turns)
        ? rawResponse.thread.turns
        : [];

  const turnsCopy = [...rawTurns];
  if (turnsCopy.length >= 2) {
    const firstTs = toTimestampMs(turnsCopy[0]?.startedAt ?? turnsCopy[0]?.createdAt);
    const lastTs = toTimestampMs(turnsCopy[turnsCopy.length - 1]?.startedAt ?? turnsCopy[turnsCopy.length - 1]?.createdAt);
    if (firstTs > 0 && lastTs > 0 && firstTs > lastTs) {
      turnsCopy.reverse();
    }
  }

  const turns = turnsCopy.map((turn) => {
    const rawStatus = turn?.status;
    const status =
      rawStatus && typeof rawStatus === 'object'
        ? String(rawStatus.type || '')
        : String(rawStatus || '');
    const items = (Array.isArray(turn?.items) ? turn.items : [])
      .map(normalizeHistoryItem)
      .filter(Boolean);
    return {
      id: turn?.id || '',
      status,
      error: normalizeHistoryError(turn?.error),
      startedAt: turn?.startedAt ?? null,
      completedAt: turn?.completedAt ?? null,
      items,
    };
  });

  return {
    threadId: threadId || rawResponse?.thread?.id || '',
    turns,
  };
}

function buildCodexDesktopUrl({ threadId, repoRoot, prompt } = {}) {
  const trimmedThreadId = threadId ? String(threadId).trim() : '';
  if (trimmedThreadId) {
    return `codex://threads/${encodeURIComponent(trimmedThreadId)}`;
  }

  const trimmedRepo = repoRoot ? String(repoRoot).trim() : '';
  let baseUrl = 'codex://new';
  if (trimmedRepo) {
    baseUrl += `?path=${encodeURIComponent(trimmedRepo)}`;
  }

  const trimmedPrompt = prompt ? String(prompt).trim() : '';
  if (trimmedPrompt) {
    const separator = trimmedRepo ? '&' : '?';
    const withPrompt = `${baseUrl}${separator}prompt=${encodeURIComponent(trimmedPrompt)}`;
    if (withPrompt.length <= MAX_DESKTOP_URL_LENGTH) {
      return withPrompt;
    }
  }

  return baseUrl;
}

function extractThreadId(result) {
  return result?.thread?.id || result?.threadId || result?.id || null;
}

function extractTurnId(result) {
  return result?.turn?.id || result?.turnId || result?.id || null;
}

function extractIds(params) {
  const p = params && typeof params === 'object' ? params : {};
  return {
    threadId: p.threadId ?? p.thread_id ?? p.thread?.id ?? null,
    turnId: p.turnId ?? p.turn_id ?? p.turn?.id ?? null,
    itemId: p.itemId ?? p.item_id ?? p.item?.id ?? null,
  };
}

function extractDelta(params) {
  const p = params && typeof params === 'object' ? params : {};
  if (typeof p.delta === 'string') return p.delta;
  if (typeof p.text === 'string') return p.text;
  if (typeof p.output === 'string') return p.output;
  return '';
}

function normalizeNotification(method, params) {
  const p = params && typeof params === 'object' ? params : {};
  const { threadId, turnId, itemId } = extractIds(p);

  switch (method) {
    case 'turn/started':
      return { type: 'turn-started', threadId, turnId };

    case 'item/agentMessage/delta':
      return { type: 'agent-delta', threadId, turnId, itemId, delta: extractDelta(p) };

    case 'item/reasoning/summaryTextDelta':
    case 'item/reasoning/textDelta':
      return { type: 'reasoning-delta', threadId, turnId, itemId, delta: extractDelta(p) };

    case 'item/commandExecution/outputDelta':
    case 'command/exec/outputDelta':
      return { type: 'command-delta', threadId, turnId, itemId, delta: extractDelta(p) };

    case 'item/fileChange/patchUpdated':
    case 'item/fileChange/outputDelta':
    case 'turn/diff/updated': {
      const patch = p.patch ?? p.diff ?? p.delta ?? '';
      const summary =
        p.summary ??
        p.message ??
        (Array.isArray(p.changes)
          ? p.changes.map((c) => c?.path).filter(Boolean).join(', ')
          : '');
      return { type: 'file-change', threadId, turnId, itemId, summary, patch };
    }

    case 'item/started':
      return { type: 'item-started', threadId, turnId, item: p.item ?? null };

    case 'item/completed':
      return { type: 'item-completed', threadId, turnId, item: p.item ?? null };

    case 'turn/completed': {
      const status = p.turn?.status ?? p.status ?? 'completed';
      const error = p.turn?.error ?? p.error ?? null;
      return { type: 'turn-completed', threadId, turnId, status, error };
    }

    case 'error': {
      const message =
        p.error?.message ||
        p.message ||
        (typeof p.error === 'string' ? p.error : JSON.stringify(p));
      const willRetry = typeof p.willRetry === 'boolean' ? p.willRetry : undefined;
      const errorInfo = p.error?.codexErrorInfo ?? p.codexErrorInfo ?? null;
      return {
        type: 'error',
        threadId,
        turnId,
        message,
        ...(willRetry !== undefined ? { willRetry } : {}),
        ...(errorInfo !== null ? { errorInfo } : {}),
      };
    }

    default:
      return null;
  }
}

function normalizeApprovalRequest(id, method, params) {
  const p = params && typeof params === 'object' ? params : {};
  const { threadId, turnId } = extractIds(p);

  let kind = null;
  let title = '';
  let detail = '';

  if (method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval') {
    kind = 'command';
    const cmd = Array.isArray(p.command) ? p.command.join(' ') : (p.command || p.cmd || '');
    title = p.reason || '请求执行命令权限';
    detail = cmd || p.cwd || p.message || '';
  } else if (method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval') {
    kind = 'file-change';
    title = p.reason || '请求修改文件权限';
    detail =
      p.patch ||
      p.diff ||
      (Array.isArray(p.fileChanges)
        ? p.fileChanges.map((c) => c?.path).filter(Boolean).join('\n')
        : '') ||
      (p.grantRoot ? `目录: ${p.grantRoot}` : '') ||
      p.message ||
      '';
  } else if (method === 'item/permissions/requestApproval') {
    kind = 'permissions';
    title = p.reason || '请求额外权限';
    detail =
      typeof p.permissions === 'string'
        ? p.permissions
        : (p.permissions ? JSON.stringify(p.permissions, null, 2) : (p.message || ''));
  }

  if (!kind) return null;

  return {
    type: 'approval-request',
    requestId: id,
    kind,
    threadId,
    turnId,
    title,
    detail,
    rawParams: params,
  };
}

class CodexAppServerClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this._launchSpec = options.launchSpec || null;
    this._spawnFn = options.spawnFn || spawn;
    this._clientInfo = options.clientInfo || CLIENT_INFO;
    this._requestTimeoutMs = options.requestTimeoutMs || DEFAULT_REQUEST_TIMEOUT_MS;
    this._writer = options.stdin || null;
    this._reader = options.stdout || null;
    this._usesExternalStreams = Boolean(options.stdin && options.stdout);
    this._child = null;
    this._buffer = '';
    this._stderrLines = [];
    this._nextId = 1;
    this._pending = new Map();
    this._pendingApprovals = new Set();
    this._connectPromise = null;
    this._shuttingDown = false;
    this._readerAttached = false;
    this.connected = false;
  }

  attachStreams(writer, reader) {
    this._writer = writer;
    this._reader = reader;
    this._usesExternalStreams = Boolean(writer && reader);
    this._buffer = '';
    this._readerAttached = false;
    this._attachReaderListeners(reader);
  }

  _attachReaderListeners(reader) {
    if (!reader || this._readerAttached) return;
    this._readerAttached = true;
    reader.on('data', (chunk) => {
      this._buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      let newlineIdx = this._buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = this._buffer.slice(0, newlineIdx).replace(/\r$/, '');
        this._buffer = this._buffer.slice(newlineIdx + 1);
        if (line.trim()) {
          this._handleLine(line);
        }
        newlineIdx = this._buffer.indexOf('\n');
      }
    });
    reader.on('end', () => {
      if (this._buffer.trim()) {
        this._handleLine(this._buffer.trim());
        this._buffer = '';
      }
    });
  }

  _writeMessage(msg) {
    if (!this._writer || this._writer.destroyed || this._writer.writableEnded) {
      throw new Error('Codex app-server 连接已关闭');
    }
    this._writer.write(`${JSON.stringify(msg)}\n`);
  }

  _rejectAllPending(reason) {
    for (const [, entry] of this._pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this._pending.clear();
    this._pendingApprovals.clear();
  }

  _handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    // JSON-RPC Response
    if (msg.id != null && msg.method == null) {
      const entry = this._pending.get(msg.id);
      if (!entry) return;
      this._pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const errMsg = msg.error.message || JSON.stringify(msg.error);
        const err = new Error(errMsg);
        err.code = msg.error.code;
        err.data = msg.error.data;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // ServerRequest (expects response from client)
    if (msg.id != null && typeof msg.method === 'string') {
      const approval = normalizeApprovalRequest(msg.id, msg.method, msg.params);
      if (approval) {
        this._pendingApprovals.add(msg.id);
        this.emit('event', approval);
      } else {
        this.emit('server-request', msg);
      }
      return;
    }

    // ServerNotification
    if (typeof msg.method === 'string') {
      const normalized = normalizeNotification(msg.method, msg.params);
      if (normalized) {
        this.emit('event', normalized);
      }
    }
  }

  _rawRequest(method, params = {}, timeoutMs = this._requestTimeoutMs) {
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._pending.has(id)) {
          this._pending.delete(id);
          reject(new Error(`Codex RPC 超时: ${method}`));
        }
      }, timeoutMs);

      this._pending.set(id, { resolve, reject, timer });

      try {
        this._writeMessage({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  async connect() {
    if (this.connected) return;
    if (this._connectPromise) return this._connectPromise;

    this._shuttingDown = false;
    this._connectPromise = (async () => {
      if (this._writer && this._reader) {
        this._attachReaderListeners(this._reader);
      } else {
        const spec = this._launchSpec || resolveCodexLaunchSpec();
        if (!spec) {
          throw new Error('未检测到 Codex CLI，请先安装 @openai/codex 或 Codex 桌面端。');
        }
        const child = this._spawnFn(spec.command, spec.args, {
          shell: false,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: { ...process.env, ...(spec.env || {}) },
        });
        this._child = child;
        this._writer = child.stdin;
        this._reader = child.stdout;
        this._stderrLines = [];
        this._attachReaderListeners(child.stdout);

        if (child.stderr) {
          child.stderr.on('data', (chunk) => {
            const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
            for (const line of text.split(/\r?\n/)) {
              if (line.trim()) {
                this._stderrLines.push(line.trim());
                if (this._stderrLines.length > 20) this._stderrLines.shift();
              }
            }
          });
        }

        child.on('error', (err) => {
          const wasConnected = this.connected;
          const expected = this._shuttingDown;
          this.connected = false;
          this._child = null;
          this._writer = null;
          this._reader = null;
          this._readerAttached = false;
          this._buffer = '';
          this._connectPromise = null;
          this._rejectAllPending(err.message || 'Codex app-server 启动失败');
          if (wasConnected || !expected) {
            this.emit('disconnected', { code: null, signal: null, expected, error: err.message || null });
          }
        });

        child.on('exit', (code, signal) => {
          const wasConnected = this.connected;
          const expected = this._shuttingDown;
          this.connected = false;
          this._child = null;
          this._writer = null;
          this._reader = null;
          this._readerAttached = false;
          this._buffer = '';
          this._connectPromise = null;
          const stderrTail = this._stderrLines.slice(-3).join(' | ');
          const suffix = stderrTail ? `: ${stderrTail}` : '';
          this._rejectAllPending(`Codex app-server 已退出 (code=${code}, signal=${signal})${suffix}`);
          if (wasConnected || !expected) {
            this.emit('disconnected', { code, signal, expected, error: suffix ? suffix.slice(2) : null });
          }
        });
      }

      const initResult = await this._rawRequest('initialize', {
        clientInfo: this._clientInfo,
        capabilities: {},
      });

      this._writeMessage({
        jsonrpc: '2.0',
        method: 'initialized',
        params: {},
      });

      this.connected = true;
      this.emit('connected', initResult);
      return initResult;
    })().catch((err) => {
      this._connectPromise = null;
      this.connected = false;
      throw err;
    });

    return this._connectPromise;
  }

  async request(method, params = {}, timeoutMs = this._requestTimeoutMs) {
    if (!this.connected) {
      await this.connect();
    }
    return this._rawRequest(method, params, timeoutMs);
  }

  async listThreads(limit = 20) {
    const requestLimit = Math.max((Number(limit) || 20) * 2, 30);
    return this.request('thread/list', { limit: requestLimit });
  }

  async getThreadHistory(threadId, { limit = 50 } = {}) {
    const trimmedId = threadId ? String(threadId).trim() : '';
    if (!trimmedId) {
      throw new Error('缺少 threadId');
    }
    const safeLimit = Number(limit) > 0 ? Math.min(Number(limit), 100) : 50;
    try {
      const res = await this.request('thread/turns/list', {
        threadId: trimmedId,
        limit: safeLimit,
        sortDirection: 'asc',
        itemsView: 'summary',
      });
      if (Array.isArray(res?.data)) {
        return normalizeThreadHistory(trimmedId, res);
      }
    } catch {
      // Fallback to thread/read below for older servers
    }
    const fallback = await this.request('thread/read', {
      threadId: trimmedId,
      includeTurns: true,
    });
    return normalizeThreadHistory(trimmedId, fallback);
  }

  async listModels() {
    return this.request('model/list', {});
  }

  async readConfig() {
    return this.request('config/read', {});
  }

  async startThread({ cwd, sandbox = 'workspace-write', approvalPolicy = 'on-request', model } = {}) {
    const params = {
      cwd,
      ephemeral: false,
      sandbox,
      approvalPolicy,
      ...(model ? { model } : {}),
    };
    const result = await this.request('thread/start', params);
    return {
      result,
      threadId: extractThreadId(result),
    };
  }

  async resumeThread({ threadId, cwd, sandbox = 'workspace-write', approvalPolicy = 'on-request', model } = {}) {
    const params = {
      threadId,
      cwd,
      sandbox,
      approvalPolicy,
      ...(model ? { model } : {}),
    };
    const result = await this.request('thread/resume', params);
    return {
      result,
      threadId: extractThreadId(result) || threadId,
    };
  }

  async startTurn({ threadId, cwd, text, model } = {}) {
    const params = {
      threadId,
      cwd,
      input: [{ type: 'text', text }],
      ...(model ? { model } : {}),
    };
    const result = await this.request('turn/start', params);
    return {
      result,
      turnId: extractTurnId(result),
    };
  }

  async interruptTurn({ threadId, turnId } = {}) {
    if (!threadId) {
      return { ok: false, error: '缺少 threadId' };
    }
    try {
      await this.request('turn/interrupt', { threadId, turnId });
      return { ok: true, threadId, turnId };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  respondApproval(requestId, decision) {
    if (requestId == null) {
      throw new Error('缺少 requestId');
    }
    if (!VALID_APPROVAL_DECISIONS.has(decision)) {
      throw new Error(`无效的审批决定: ${decision}`);
    }
    this._writeMessage({
      jsonrpc: '2.0',
      id: requestId,
      result: { decision },
    });
    this._pendingApprovals.delete(requestId);
    return { ok: true, requestId, decision };
  }

  shutdown() {
    this._shuttingDown = true;
    this.connected = false;
    this._connectPromise = null;
    this._rejectAllPending('Codex app-server shutting down');

    try {
      if (this._writer && !this._writer.destroyed && !this._writer.writableEnded) {
        this._writer.end();
      }
    } catch {
      // Ignore stream close errors
    }

    const child = this._child;
    this._child = null;
    this._readerAttached = false;
    if (!this._usesExternalStreams) {
      this._writer = null;
      this._reader = null;
      this._buffer = '';
    }
    if (child && child.exitCode === null && !child.killed) {
      try {
        child.kill();
      } catch {
        // Ignore kill errors
      }
      try {
        child.unref?.();
      } catch {
        // Ignore unref errors
      }
    }
  }
}

// Singleton service instance
const defaultClient = new CodexAppServerClient();
const activeThreads = new Set();

async function getStatus(repoRoot = '') {
  const desktopAppAvailable = detectDesktopApp();
  const codexHome = getCodexHome();
  const spec = resolveCodexLaunchSpec();

  if (!spec) {
    return {
      installed: false,
      cliPath: null,
      version: null,
      desktopAppAvailable,
      connected: false,
      codexHome,
      defaultModel: null,
      models: [],
      error: '未检测到 Codex CLI',
    };
  }

  const version = getCodexVersion(spec);
  let configModel = null;
  let defaultModel = null;
  let modelMismatchWarning = null;
  let models = [];
  let error = null;

  try {
    await defaultClient.connect();
    try {
      const configRes = await defaultClient.readConfig();
      configModel = configRes?.config?.model || configRes?.model || null;
      defaultModel = configModel;
    } catch {
      // Config read is optional
    }
    try {
      const modelsRes = await defaultClient.listModels();
      models = normalizeModels(modelsRes);
      const catalogDefault = models.find((m) => m.isDefault)?.id || models[0]?.id || null;
      if (!defaultModel) {
        defaultModel = catalogDefault;
      } else if (models.length > 0 && !models.some((m) => m.id === defaultModel || m.model === defaultModel)) {
        modelMismatchWarning = `config.toml 模型 "${configModel}" 不在当前账号可用模型列表中，已默认切换为 "${catalogDefault || defaultModel}"`;
        defaultModel = catalogDefault || defaultModel;
      }
    } catch {
      // Model list is optional
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  return {
    installed: true,
    cliPath: spec.cliPath,
    version,
    desktopAppAvailable,
    connected: defaultClient.connected,
    codexHome,
    configModel,
    defaultModel,
    modelMismatchWarning,
    models,
    repoRoot: repoRoot || '',
    error,
  };
}

async function listThreads(repoRoot = '', limit = 20) {
  const numericLimit = Number(limit) > 0 ? Number(limit) : 20;
  const res = await defaultClient.listThreads(numericLimit);
  return normalizeThreadList(res, repoRoot, numericLimit);
}

async function getThreadHistory(threadId, options = {}) {
  return defaultClient.getThreadHistory(threadId, options);
}

function openUrlViaOs(url) {
  return new Promise((resolve) => {
    try {
      let child;
      if (process.platform === 'win32') {
        child = spawn('cmd.exe', ['/d', '/s', '/c', 'start', '', url], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
      } else if (process.platform === 'darwin') {
        child = spawn('open', [url], {
          detached: true,
          stdio: 'ignore',
        });
      } else {
        child = spawn('xdg-open', [url], {
          detached: true,
          stdio: 'ignore',
        });
      }

      let settled = false;
      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, url, error: err.message });
      });
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        child.unref?.();
        resolve({ ok: true, url });
      });
    } catch (err) {
      resolve({ ok: false, url, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

async function openInCodexDesktop({ threadId, repoRoot, prompt, openUrlFn } = {}) {
  const url = buildCodexDesktopUrl({ threadId, repoRoot, prompt });
  if (typeof openUrlFn === 'function') {
    await openUrlFn(url);
    return { ok: true, url };
  }
  return openUrlViaOs(url);
}

async function dispatchTask({
  repoRoot,
  prompt,
  threadId,
  mode,
  model,
  sandbox,
  approvalPolicy,
  openDesktop = false,
  openUrlFn,
} = {}) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text) {
    throw new Error('派发内容 prompt 不能为空');
  }

  const cwd = repoRoot ? path.resolve(repoRoot) : process.cwd();
  const resolvedSandbox = sandbox || (mode === 'triage-only' ? 'read-only' : 'workspace-write');
  const resolvedApproval = approvalPolicy || 'on-request';
  const resolvedModel = model ? String(model).trim() : undefined;

  let targetThreadId = threadId ? String(threadId).trim() : '';
  if (targetThreadId) {
    const resumed = await defaultClient.resumeThread({
      threadId: targetThreadId,
      cwd,
      sandbox: resolvedSandbox,
      approvalPolicy: resolvedApproval,
      model: resolvedModel,
    });
    targetThreadId = resumed.threadId || targetThreadId;
  } else {
    const started = await defaultClient.startThread({
      cwd,
      sandbox: resolvedSandbox,
      approvalPolicy: resolvedApproval,
      model: resolvedModel,
    });
    if (!started.threadId) {
      throw new Error('Codex 未返回有效的 threadId');
    }
    targetThreadId = started.threadId;
  }

  activeThreads.add(targetThreadId);

  const turn = await defaultClient.startTurn({
    threadId: targetThreadId,
    cwd,
    text,
    model: resolvedModel,
  });

  const desktopUrl = buildCodexDesktopUrl({ threadId: targetThreadId, repoRoot: cwd });
  let openedDesktop = false;
  if (openDesktop) {
    const openRes = await openInCodexDesktop({
      threadId: targetThreadId,
      repoRoot: cwd,
      openUrlFn,
    });
    openedDesktop = Boolean(openRes && openRes.ok);
  }

  return {
    ok: true,
    threadId: targetThreadId,
    turnId: turn.turnId,
    openedDesktop,
    desktopUrl,
  };
}

async function sendFollowUp({ repoRoot, threadId, text, model, sandbox, approvalPolicy } = {}) {
  const trimmedThreadId = threadId ? String(threadId).trim() : '';
  const trimmedText = typeof text === 'string' ? text.trim() : '';
  if (!trimmedThreadId) throw new Error('缺少 threadId');
  if (!trimmedText) throw new Error('追问内容不能为空');

  const cwd = repoRoot ? path.resolve(repoRoot) : process.cwd();
  const resolvedModel = model ? String(model).trim() : undefined;

  if (!activeThreads.has(trimmedThreadId)) {
    await defaultClient.resumeThread({
      threadId: trimmedThreadId,
      cwd,
      sandbox: sandbox || 'workspace-write',
      approvalPolicy: approvalPolicy || 'on-request',
      model: resolvedModel,
    });
    activeThreads.add(trimmedThreadId);
  }

  const turn = await defaultClient.startTurn({
    threadId: trimmedThreadId,
    cwd,
    text: trimmedText,
    model: resolvedModel,
  });

  return {
    ok: true,
    threadId: trimmedThreadId,
    turnId: turn.turnId,
  };
}

function respondApproval(requestId, decision) {
  return defaultClient.respondApproval(requestId, decision);
}

function interruptTurn({ threadId, turnId } = {}) {
  return defaultClient.interruptTurn({ threadId, turnId });
}

const MAX_EVENT_HISTORY = 500;
let eventSeq = 0;
const eventHistory = [];
const eventListeners = new Set();

function recordAndBroadcastEvent(ev) {
  const stamped = { ...ev, seq: ++eventSeq };
  eventHistory.push(stamped);
  if (eventHistory.length > MAX_EVENT_HISTORY) {
    eventHistory.splice(0, eventHistory.length - MAX_EVENT_HISTORY);
  }
  for (const listener of eventListeners) {
    try {
      listener(stamped);
    } catch {
      // Isolate failing listener from others
    }
  }
}

let needsReconnectOpenNotice = false;

defaultClient.on('event', recordAndBroadcastEvent);
defaultClient.on('disconnected', ({ expected } = {}) => {
  activeThreads.clear();
  if (!expected) {
    needsReconnectOpenNotice = true;
    recordAndBroadcastEvent({
      type: 'connection',
      state: 'reconnecting',
      message: 'Codex 后台进程意外退出，下次请求将自动重连并恢复会话…',
    });
  }
});
defaultClient.on('connected', () => {
  if (needsReconnectOpenNotice) {
    needsReconnectOpenNotice = false;
    recordAndBroadcastEvent({
      type: 'connection',
      state: 'open',
    });
  }
});

function getEventsSince(lastSeq = 0) {
  const cursor = Number(lastSeq);
  if (!Number.isFinite(cursor) || cursor < 0 || cursor >= eventSeq) {
    return [];
  }
  return eventHistory.filter((ev) => ev.seq > cursor);
}

function onEvent(listener) {
  if (typeof listener !== 'function') return () => {};
  eventListeners.add(listener);
  return () => eventListeners.delete(listener);
}

function shutdown() {
  activeThreads.clear();
  eventHistory.length = 0;
  defaultClient.shutdown();
}

module.exports = {
  CodexAppServerClient,
  resolveCodexLaunchSpec,
  detectDesktopApp,
  buildCodexDesktopUrl,
  normalizeRepoPath,
  normalizeThreadList,
  normalizeThreadHistory,
  getStatus,
  listThreads,
  getThreadHistory,
  dispatchTask,
  sendFollowUp,
  respondApproval,
  interruptTurn,
  openInCodexDesktop,
  getEventsSince,
  onEvent,
  shutdown,
};
