import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  classifyFile,
  parseBlamePorcelain,
  parseWorktreePorcelain,
  parseCommitDecorations,
  getCommits,
  readSqliteDatabase,
  stageHunk,
  unstageHunk,
  getWorkingGroups,
  getFileDiff,
} = require('./git-service.cjs');

import { computeDiffBlocks, buildSingleBlockUnifiedPatch } from '../renderer/src/lib/diff-engine.js';

describe('git-service Winc-inspired capabilities', () => {
  it('classifies SQLite database files cleanly', () => {
    assert.equal(classifyFile('data/app.sqlite3').kind, 'sqlite');
    assert.equal(classifyFile('local.db').kind, 'sqlite');
    assert.equal(classifyFile('cache.sqlite').kind, 'sqlite');
  });

  it('parses git blame porcelain output with repeated commit hashes and uncommitted lines', () => {
    const sample = [
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 2',
      'author Alice',
      'author-time 1700000000',
      'summary Initial commit',
      '\tline one',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2 2',
      '\tline two',
      '0000000000000000000000000000000000000000 3 3 1',
      'author Not Committed Yet',
      'author-time 1700000100',
      'summary Working change',
      '\tline three',
    ].join('\n');

    const lines = parseBlamePorcelain(sample);
    assert.equal(lines.length, 3);
    assert.equal(lines[0].author, 'Alice');
    assert.equal(lines[0].shortHash, 'aaaaaaa');
    assert.equal(lines[0].summary, 'Initial commit');
    assert.equal(lines[1].author, 'Alice');
    assert.equal(lines[1].line, 2);
    assert.equal(lines[2].uncommitted, true);
    assert.equal(lines[2].shortHash, '工作区');
  });

  it('parses git worktree list porcelain output', () => {
    const mainDir = path.resolve(os.tmpdir(), 'demo-main');
    const wtDir = path.resolve(os.tmpdir(), 'demo-wt');
    const sample = [
      `worktree ${mainDir}`,
      'HEAD 1111111111111111111111111111111111111111',
      'branch refs/heads/main',
      '',
      `worktree ${wtDir}`,
      'HEAD 2222222222222222222222222222222222222222',
      'branch refs/heads/feat/ai-review',
    ].join('\n');

    const list = parseWorktreePorcelain(sample, wtDir);
    assert.equal(list.length, 2);
    assert.equal(list[0].branch, 'main');
    assert.equal(list[0].isMain, true);
    assert.equal(list[0].isCurrent, false);
    assert.equal(list[1].branch, 'feat/ai-review');
    assert.equal(list[1].isMain, false);
    assert.equal(list[1].isCurrent, true);
  });

  it('reads SQLite tables, schema, and paginated rows in read-only mode', () => {
    const { DatabaseSync } = require('node:sqlite');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grl-sqlite-test-'));
    try {
      execFileSync('git', ['init'], { cwd: tmpDir, stdio: 'ignore' });
      const dbPath = path.join(tmpDir, 'sample.sqlite');
      const db = new DatabaseSync(dbPath);
      db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, raw BLOB);');
      db.prepare('INSERT INTO users (id, name, raw) VALUES (?, ?, ?)').run(
        1,
        'Ada',
        new Uint8Array([1, 2, 3])
      );
      db.prepare('INSERT INTO users (id, name, raw) VALUES (?, ?, ?)').run(
        2,
        'Linus',
        new Uint8Array([4, 5])
      );
      db.close();

      const res = readSqliteDatabase(tmpDir, 'sample.sqlite', { limit: 1, offset: 0 });
      assert.equal(res.activeTable, 'users');
      assert.equal(res.totalRows, 2);
      assert.deepEqual(res.columns, ['id', 'name', 'raw']);
      assert.deepEqual(res.rows, [[1, 'Ada', '[BLOB 3 B]']]);
      assert.equal(res.tables[0].rowCount, 2);
      assert.equal(res.tables[0].columns[0].pk, 1);

      const page2 = readSqliteDatabase(tmpDir, 'sample.sqlite', { table: 'users', limit: 1, offset: 1 });
      assert.deepEqual(page2.rows, [[2, 'Linus', '[BLOB 2 B]']]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('stages and unstages a single hunk without touching other hunks in the same file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grl-hunk-test-'));
    try {
      const git = (args) =>
        execFileSync('git', args, {
          cwd: tmpDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });

      git(['init']);
      git(['config', 'user.email', 'test@example.com']);
      git(['config', 'user.name', 'Test User']);
      git(['config', 'core.autocrlf', 'false']);

      const original = [
        'line1', 'line2', 'line3', 'line4', 'line5',
        'line6', 'line7', 'line8', 'line9', 'line10',
        'line11', 'line12', 'line13', 'line14', 'line15',
      ].join('\n') + '\n';

      const targetFile = path.join(tmpDir, 'app.txt');
      fs.writeFileSync(targetFile, original, 'utf8');
      git(['add', 'app.txt']);
      git(['commit', '-m', 'init']);

      const modified = original
        .replace('line2', 'line2-MOD-ONE')
        .replace('line14', 'line14-MOD-TWO');
      fs.writeFileSync(targetFile, modified, 'utf8');

      const unstagedDiff = getFileDiff(tmpDir, 'app.txt', { mode: 'unstaged' });
      const blocks = computeDiffBlocks(unstagedDiff.leftText, unstagedDiff.rightText);
      const changeBlocks = blocks.filter((b) => b.type !== 'equal');
      assert.equal(changeBlocks.length, 2);

      const patch1 = buildSingleBlockUnifiedPatch('app.txt', blocks, changeBlocks[0].id);
      assert.ok(patch1 && patch1.includes('-line2') && patch1.includes('+line2-MOD-ONE'));
      assert.ok(!patch1.includes('line14-MOD-TWO'));

      // Stage hunk 1 only
      stageHunk(tmpDir, 'app.txt', patch1);
      const groups1 = getWorkingGroups(tmpDir);
      assert.equal(groups1.staged.length, 1);
      assert.equal(groups1.unstaged.length, 1);

      const stagedText = git(['show', ':app.txt']);
      assert.ok(stagedText.includes('line2-MOD-ONE'));
      assert.ok(!stagedText.includes('line14-MOD-TWO'));

      // Unstage hunk 1 only -> index matches original again
      const stagedDiff = getFileDiff(tmpDir, 'app.txt', { mode: 'staged' });
      const sBlocks = computeDiffBlocks(stagedDiff.leftText, stagedDiff.rightText);
      const sChanges = sBlocks.filter((b) => b.type !== 'equal');
      assert.equal(sChanges.length, 1);
      const unstagePatch = buildSingleBlockUnifiedPatch('app.txt', sBlocks, sChanges[0].id);
      unstageHunk(tmpDir, 'app.txt', unstagePatch);

      const groups2 = getWorkingGroups(tmpDir);
      assert.equal(groups2.staged.length, 0);
      assert.equal(groups2.unstaged.length, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parses git commit decoration refs accurately', () => {
    const refs = parseCommitDecorations('HEAD -> main, tag: v0.5.0, origin/HEAD -> origin/main, origin/main, feat/ui');
    assert.deepEqual(refs, [
      { name: 'main', kind: 'head', isCurrent: true },
      { name: 'v0.5.0', kind: 'tag', isCurrent: false },
      { name: 'origin/main', kind: 'remote', isCurrent: false },
      { name: 'feat/ui', kind: 'local', isCurrent: false },
    ]);
    assert.deepEqual(parseCommitDecorations(''), []);
  });

  it('returns parent hashes, refs, and isHead for merge commits in getCommits', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grl-graph-test-'));
    try {
      const git = (args) =>
        execFileSync('git', args, {
          cwd: tmpDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });

      git(['init', '-b', 'main']);
      git(['config', 'user.email', 'test@example.com']);
      git(['config', 'user.name', 'Test User']);

      fs.writeFileSync(path.join(tmpDir, 'base.txt'), 'base\n', 'utf8');
      git(['add', 'base.txt']);
      git(['commit', '-m', 'base commit']);

      git(['checkout', '-b', 'feat/branch']);
      fs.writeFileSync(path.join(tmpDir, 'feat.txt'), 'feat\n', 'utf8');
      git(['add', 'feat.txt']);
      git(['commit', '-m', 'feat commit']);

      git(['checkout', 'main']);
      fs.writeFileSync(path.join(tmpDir, 'main.txt'), 'main\n', 'utf8');
      git(['add', 'main.txt']);
      git(['commit', '-m', 'main commit']);

      git(['merge', '--no-ff', 'feat/branch', '-m', 'merge feat']);
      git(['tag', 'v0.5.0-demo']);

      const commits = getCommits(tmpDir, 20, { all: true });
      assert.equal(commits.length, 4);
      const mergeCommit = commits[0];
      assert.equal(mergeCommit.subject, 'merge feat');
      assert.equal(mergeCommit.parents.length, 2);
      assert.equal(mergeCommit.isHead, true);
      assert.ok(mergeCommit.refs.some((r) => r.kind === 'head' && r.name === 'main'));
      assert.ok(mergeCommit.refs.some((r) => r.kind === 'tag' && r.name === 'v0.5.0-demo'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
