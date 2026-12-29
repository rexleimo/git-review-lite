const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

let mainWindow;
let repositoryPath = '';

function storagePath() {
  return path.join(app.getPath('userData'), 'state.json');
}

function loadStoredRepository() {
  try {
    const value = JSON.parse(fs.readFileSync(storagePath(), 'utf8'));
    repositoryPath = typeof value.repositoryPath === 'string' ? value.repositoryPath : '';
  } catch {
    repositoryPath = '';
  }
}

function saveStoredRepository() {
  fs.mkdirSync(path.dirname(storagePath()), { recursive: true });
  fs.writeFileSync(storagePath(), JSON.stringify({ repositoryPath }, null, 2));
}

function runGit(args) {
  try {
    return execFileSync('/usr/bin/git', args, {
      encoding: 'utf8',
      cwd: repositoryPath || undefined,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    const message = String(error.stdout || error.stderr || error.message || 'Git command failed').trim();
    throw new Error(message);
  }
}

function repositoryInfo() {
  if (!repositoryPath) return null;
  const branch = runGit(['branch', '--show-current']).trim() || 'detached HEAD';
  const commit = runGit(['rev-parse', '--short', 'HEAD']).trim() || '未提交';
  return { path: repositoryPath, branch, commit };
}

function parseStatus(output) {
  return output.split('\n').filter(Boolean).map(line => ({
    status: line.slice(0, 2),
    path: line.slice(3).trim(),
    editable: true,
    added: 0,
    deleted: 0,
  }));
}

function parseNameStatus(output) {
  return output.split('\n').filter(Boolean).map(line => {
    const [status, filePath] = line.split('\t');
    return { status, path: filePath, editable: false, added: 0, deleted: 0 };
  }).filter(change => change.path);
}

function countLines(value) {
  return value ? value.split('\n').length : 0;
}

function changes() {
  let result = parseStatus(runGit(['status', '--short', '--untracked-files=all']));
  if (!result.length) {
    try { result = parseNameStatus(runGit(['diff', 'HEAD^', 'HEAD', '--name-status'])); } catch {}
  }
  for (const change of result) {
    if (change.status === '??') {
      try { change.added = countLines(fs.readFileSync(path.join(repositoryPath, change.path), 'utf8')); } catch {}
    } else {
      try {
        const [added, deleted] = runGit(['diff', 'HEAD', '--numstat', '--', change.path]).trim().split(/\s+/);
        change.added = Number(added) || 0;
        change.deleted = Number(deleted) || 0;
      } catch {}
    }
  }
  return result;
}

function diff(filePath) {
  if (!filePath || path.isAbsolute(filePath) || filePath.includes('..')) throw new Error('文件路径无效');
  let patch = '';
  try { patch = runGit(['diff', '--no-ext-diff', '--unified=3', 'HEAD', '--', filePath]); } catch {}
  if (!patch) {
    try { patch = runGit(['diff', '--no-ext-diff', '--unified=3', 'HEAD^', 'HEAD', '--', filePath]); } catch {}
  }
  if (!patch) {
    const content = fs.readFileSync(path.join(repositoryPath, filePath), 'utf8');
    const lines = content.split('\n');
    if (lines.at(-1) === '') lines.pop();
    patch = `diff --git a/${filePath} b/${filePath}\n--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}\n`;
  }
  return { path: filePath, patch };
}

function readGitBlob(reference) {
  try { return runGit(['show', reference]); } catch { return ''; }
}

function diffText(leftText, rightText) {
  const temporaryDirectory = fs.mkdtempSync(path.join(app.getPath('temp'), 'git-review-lite-'));
  const leftPath = path.join(temporaryDirectory, 'left');
  const rightPath = path.join(temporaryDirectory, 'right');
  fs.writeFileSync(leftPath, leftText, 'utf8');
  fs.writeFileSync(rightPath, rightText, 'utf8');
  try {
    return execFileSync('/usr/bin/diff', ['-u', '--label', 'left', '--label', 'right', leftPath, rightPath], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    if (error.status === 1) return String(error.stdout || '');
    throw error;
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function parseUnifiedHunks(patch) {
  const hunks = [];
  let current = null;
  for (const line of String(patch || '').split('\n')) {
    if (line.startsWith('@@')) {
      const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (!match) continue;
      current = {
        oldStart: Number(match[1]),
        oldCount: Number(match[2] ?? 1),
        newStart: Number(match[3]),
        newCount: Number(match[4] ?? 1),
        lines: [],
      };
      hunks.push(current);
      continue;
    }
    if (current && (line.startsWith(' ') || line.startsWith('+') || line.startsWith('-') || line.startsWith('\\'))) current.lines.push(line);
  }
  return hunks;
}

function sourceLine(text, number) {
  return { text, number };
}

function makeContextSection(leftLines, rightLines, leftStart, rightStart) {
  const count = Math.max(leftLines.length, rightLines.length);
  const left = [];
  const right = [];
  const result = [];
  for (let index = 0; index < count; index += 1) {
    const leftText = leftLines[index] ?? rightLines[index] ?? '';
    const rightText = rightLines[index] ?? leftLines[index] ?? '';
    left.push(sourceLine(leftText, leftLines[index] === undefined ? '' : leftStart + index));
    right.push(sourceLine(rightText, rightLines[index] === undefined ? '' : rightStart + index));
    result.push(sourceLine(rightText, rightLines[index] === undefined ? '' : rightStart + index));
  }
  return { type: 'context', left, right, result };
}

function makeChangeSection(removed, added) {
  return {
    type: 'change',
    left: removed,
    right: added,
    result: (added.length ? added : removed).map(line => sourceLine(line.text, '')),
  };
}

function appendContextSection(sections, leftLines, rightLines, leftStart, rightStart) {
  if (!leftLines.length && !rightLines.length) return;
  const count = Math.max(leftLines.length, rightLines.length);
  if (count > 10) {
    const head = 3;
    const tail = 3;
    sections.push(makeContextSection(leftLines.slice(0, head), rightLines.slice(0, head), leftStart, rightStart));
    sections.push({
      type: 'gap',
      count: count - head - tail,
      result: (rightLines.length ? rightLines : leftLines).slice(head, -tail).map(text => sourceLine(text, '')),
    });
    sections.push(makeContextSection(leftLines.slice(-tail), rightLines.slice(-tail), leftStart + leftLines.length - tail, rightStart + rightLines.length - tail));
    return;
  }
  sections.push(makeContextSection(leftLines, rightLines, leftStart, rightStart));
}

function buildMergeSections(leftText, rightText) {
  const leftLines = splitFileLines(leftText);
  const rightLines = splitFileLines(rightText);
  const hunks = parseUnifiedHunks(diffText(leftText, rightText));
  if (!hunks.length) return [makeContextSection(leftLines, rightLines, 1, 1)];
  const sections = [];
  let leftCursor = 0;
  let rightCursor = 0;
  for (const hunk of hunks) {
    const leftStart = Math.max(0, hunk.oldStart - 1);
    const rightStart = Math.max(0, hunk.newStart - 1);
    appendContextSection(sections, leftLines.slice(leftCursor, leftStart), rightLines.slice(rightCursor, rightStart), leftCursor + 1, rightCursor + 1);
    let oldNumber = leftStart + 1;
    let newNumber = rightStart + 1;
    let removed = [];
    let added = [];
    const flushChange = () => {
      if (removed.length || added.length) sections.push(makeChangeSection(removed, added));
      removed = [];
      added = [];
    };
    for (const line of hunk.lines) {
      if (line.startsWith('-')) {
        removed.push(sourceLine(line.slice(1), oldNumber));
        oldNumber += 1;
        continue;
      }
      if (line.startsWith('+')) {
        added.push(sourceLine(line.slice(1), newNumber));
        newNumber += 1;
        continue;
      }
      flushChange();
      if (line.startsWith(' ')) {
        sections.push(makeContextSection([line.slice(1)], [line.slice(1)], oldNumber, newNumber));
        oldNumber += 1;
        newNumber += 1;
      }
    }
    flushChange();
    leftCursor = leftStart + hunk.oldCount;
    rightCursor = rightStart + hunk.newCount;
  }
  appendContextSection(sections, leftLines.slice(leftCursor), rightLines.slice(rightCursor), leftCursor + 1, rightCursor + 1);
  return sections;
}

function parseConflictSections(content) {
  const lines = splitFileLines(content);
  const sections = [];
  let context = [];
  let conflict = null;
  let foundConflict = false;
  let leftLineNumber = 1;
  let rightLineNumber = 1;
  const flushContext = () => {
    if (context.length) {
      sections.push({
        type: 'context',
        left: context.map(line => sourceLine(line.text, line.leftNumber)),
        right: context.map(line => sourceLine(line.text, line.rightNumber)),
        result: context.map(line => sourceLine(line.text, line.rightNumber)),
      });
      context = [];
    }
  };
  for (const line of lines) {
    if (line.startsWith('<<<<<<<')) {
      flushContext();
      conflict = { left: [], right: [], side: 'left', leftStart: leftLineNumber, rightStart: rightLineNumber };
      foundConflict = true;
      continue;
    }
    if (conflict && line.startsWith('=======')) {
      conflict.side = 'right';
      continue;
    }
    if (conflict && line.startsWith('>>>>>>>')) {
      sections.push({
        type: 'conflict',
        left: conflict.left.map((text, index) => sourceLine(text, conflict.leftStart + index)),
        right: conflict.right.map((text, index) => sourceLine(text, conflict.rightStart + index)),
        result: conflict.left.map(text => sourceLine(text, '')),
      });
      leftLineNumber += conflict.left.length;
      rightLineNumber += conflict.right.length;
      conflict = null;
      continue;
    }
    if (conflict) conflict[conflict.side].push(line);
    else {
      context.push({ text: line, leftNumber: leftLineNumber, rightNumber: rightLineNumber });
      leftLineNumber += 1;
      rightLineNumber += 1;
    }
  }
  if (conflict) return null;
  flushContext();
  return foundConflict ? sections : null;
}

function parseConflictMetadata(content) {
  const lines = splitFileLines(content);
  const conflicts = [];
  const resolved = [];
  let conflict = null;
  for (const line of lines) {
    if (line.startsWith('<<<<<<<')) {
      conflict = { left: [], right: [], side: 'left' };
      continue;
    }
    if (conflict && line.startsWith('=======')) {
      conflict.side = 'right';
      continue;
    }
    if (conflict && line.startsWith('>>>>>>>')) {
      conflicts.push({ left: conflict.left.slice(), right: conflict.right.slice() });
      resolved.push(...conflict.left);
      conflict = null;
      continue;
    }
    if (conflict) conflict[conflict.side].push(line);
    else resolved.push(line);
  }
  return { conflicts, resolved };
}

function lineTexts(lines) {
  return (lines || []).map(line => typeof line === 'string' ? line : line.text);
}

function sameLineTexts(lines, texts) {
  const actual = lineTexts(lines);
  return actual.length === texts.length && actual.every((line, index) => line === texts[index]);
}

function buildConflictMergeSections(leftText, rightText, currentText) {
  const sections = buildMergeSections(leftText, rightText);
  const metadata = parseConflictMetadata(currentText);
  let conflictCursor = 0;
  for (const section of sections) {
    if (section.type !== 'change') continue;
    const pairIndex = metadata.conflicts.findIndex((pair, index) => index >= conflictCursor && sameLineTexts(section.left, pair.left) && sameLineTexts(section.right, pair.right));
    if (pairIndex < 0) continue;
    section.type = 'conflict';
    section.result = section.left.map(line => sourceLine(line.text, ''));
    conflictCursor = pairIndex + 1;
  }

  let currentCursor = 0;
  for (const section of sections) {
    if (section.type === 'gap') {
      currentCursor += section.result?.length || section.count || 0;
      continue;
    }
    if (section.type === 'conflict') {
      currentCursor += section.result?.length || 0;
      continue;
    }
    if (section.type === 'context') {
      const count = Math.max(section.left?.length || 0, section.right?.length || 0);
      const currentLines = metadata.resolved.slice(currentCursor, currentCursor + count);
      if (currentLines.length === count) section.result = currentLines.map((text, index) => sourceLine(text, section.result?.[index]?.number || ''));
      currentCursor += count;
      continue;
    }
    const left = section.left || [];
    const right = section.right || [];
    const leftTexts = lineTexts(left);
    const rightTexts = lineTexts(right);
    const leftMatch = sameLineTexts(metadata.resolved.slice(currentCursor, currentCursor + leftTexts.length), leftTexts);
    const rightMatch = sameLineTexts(metadata.resolved.slice(currentCursor, currentCursor + rightTexts.length), rightTexts);
    if (leftMatch && !rightMatch) {
      section.result = left.map(line => sourceLine(line.text, ''));
    } else if (rightMatch) {
      section.result = right.map(line => sourceLine(line.text, ''));
    }
    currentCursor += section.result?.length || 0;
  }
  return sections;
}

function flattenSections(sections, endsWithNewline) {
  const lines = [];
  for (const section of sections || []) {
    for (const line of section.result || []) lines.push(typeof line === 'string' ? line : line.text);
  }
  return lines.join('\n') + (endsWithNewline && lines.length ? '\n' : '');
}

function mergeModel(filePath) {
  if (!filePath || path.isAbsolute(filePath) || filePath.includes('..')) throw new Error('文件路径无效');
  const currentPath = path.join(repositoryPath, filePath);
  const current = fs.existsSync(currentPath) ? fs.readFileSync(currentPath, 'utf8') : '';
  const status = parseStatus(runGit(['status', '--short', '--untracked-files=all'])).find(item => item.path === filePath);
  const conflict = Boolean(status?.status?.includes('U')) || current.includes('<<<<<<<');
  const left = conflict ? readGitBlob(`:2:${filePath}`) : readGitBlob(`HEAD:${filePath}`);
  const right = conflict ? readGitBlob(`:3:${filePath}`) : current;
  const sections = conflict ? buildConflictMergeSections(left, right, current) : buildMergeSections(left, right);
  const endsWithNewline = current.endsWith('\n') || left.endsWith('\n') || right.endsWith('\n');
  const result = flattenSections(sections, endsWithNewline);
  const leftMarker = current.match(/^<<<<<<<\s*(.+)$/m)?.[1]?.trim();
  const rightMarker = current.match(/^>>>>>>>\s*(.+)$/m)?.[1]?.trim();
  return {
    path: filePath,
    conflict,
    leftLabel: conflict ? (leftMarker || 'HEAD') : '基准版本',
    rightLabel: conflict ? (rightMarker || 'Incoming') : '工作区版本',
    left,
    right,
    result,
    endsWithNewline,
    sections,
    stats: {
      changes: sections.filter(section => section.type === 'change' || section.type === 'conflict').length,
      conflicts: sections.filter(section => section.type === 'conflict').length,
    },
  };
}

function saveMergeResult(filePath, content) {
  if (!filePath || path.isAbsolute(filePath) || filePath.includes('..')) throw new Error('文件路径无效');
  const currentPath = path.join(repositoryPath, filePath);
  fs.writeFileSync(currentPath, String(content ?? ''), 'utf8');
  const status = runGit(['status', '--short', '--', filePath]);
  if (status.includes('U')) runGit(['add', '--', filePath]);
  return mergeModel(filePath);
}

function splitFileLines(value) {
  const lines = String(value || '').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function parseHunks(patch) {
  const hunks = [];
  let current = null;
  for (const line of String(patch || '').split('\n')) {
    if (line.startsWith('@@')) {
      const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (!match) continue;
      current = {
        oldStart: Number(match[1]),
        oldCount: Number(match[2] || 1),
        lines: [],
      };
      hunks.push(current);
      continue;
    }
    if (current && (line.startsWith(' ') || line.startsWith('+') || line.startsWith('-') || line.startsWith('\\'))) current.lines.push(line);
  }
  return hunks;
}

function mergedHunkLines(hunk, choices, choiceCursor) {
  const result = [];
  let removed = [];
  let added = [];
  const flush = () => {
    const count = Math.max(removed.length, added.length);
    for (let index = 0; index < count; index += 1) {
      const side = choices[choiceCursor.value] || (added[index] ? 'right' : 'left');
      choiceCursor.value += 1;
      const left = removed[index] ?? null;
      const right = added[index] ?? null;
      const selected = side === 'left' ? left : right;
      if (selected !== null) result.push(selected);
    }
    removed = [];
    added = [];
  };
  for (const line of hunk.lines) {
    if (line.startsWith('-')) { removed.push(line.slice(1)); continue; }
    if (line.startsWith('+')) { added.push(line.slice(1)); continue; }
    flush();
    if (line.startsWith(' ')) {
      result.push(line.slice(1));
      choiceCursor.value += 1;
    }
  }
  flush();
  return result;
}

function saveMerge(filePath, choices) {
  if (!filePath || path.isAbsolute(filePath) || filePath.includes('..')) throw new Error('文件路径无效');
  if (!runGit(['status', '--short', '--', filePath]).trim()) throw new Error('当前文件没有工作区变更，无法保存历史差异');
  const currentPath = path.join(repositoryPath, filePath);
  const current = fs.existsSync(currentPath) ? fs.readFileSync(currentPath, 'utf8') : '';
  let base = '';
  try { base = runGit(['show', `HEAD:${filePath}`]); } catch {}
  const patch = diff(filePath).patch;
  const hunks = parseHunks(patch);
  if (!hunks.length) throw new Error('这个文件没有可保存的文本变更');
  const baseLines = splitFileLines(base);
  const output = [];
  const choiceCursor = { value: 0 };
  let cursor = 0;
  for (const hunk of hunks) {
    const start = hunk.oldStart === 0 ? 0 : hunk.oldStart - 1;
    output.push(...baseLines.slice(cursor, start));
    output.push(...mergedHunkLines(hunk, Array.isArray(choices) ? choices : [], choiceCursor));
    cursor = start + hunk.oldCount;
  }
  output.push(...baseLines.slice(cursor));
  const endsWithNewline = current.endsWith('\n') || base.endsWith('\n');
  const content = output.join('\n') + (endsWithNewline && output.length ? '\n' : '');
  fs.writeFileSync(currentPath, content, 'utf8');
  return { path: filePath, bytes: Buffer.byteLength(content) };
}

function registerIpc() {
  ipcMain.handle('repository', () => repositoryPath ? repositoryInfo() : null);
  ipcMain.handle('changes', () => changes());
  ipcMain.handle('diff', (_event, filePath) => diff(filePath));
  ipcMain.handle('save-merge', (_event, payload) => saveMerge(payload?.filePath, payload?.choices));
  ipcMain.handle('merge-model', (_event, filePath) => mergeModel(filePath));
  ipcMain.handle('save-merge-result', (_event, payload) => saveMergeResult(payload?.filePath, payload?.content));
  ipcMain.handle('choose-repository', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Git 仓库',
      buttonLabel: '打开',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const selected = path.resolve(result.filePaths[0]);
    const root = execFileSync('/usr/bin/git', ['-C', selected, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    repositoryPath = root;
    saveStoredRepository();
    return repositoryInfo();
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 620,
    title: 'GitReviewLite',
    backgroundColor: '#11110f',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => { console.log(`[renderer:${level}] ${sourceId}:${line} ${message}`); });
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => { console.error(`[renderer-load] ${code} ${description} ${url}`); });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'dist', 'index.html'));
}

app.whenReady().then(() => {
  loadStoredRepository();
  registerIpc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
