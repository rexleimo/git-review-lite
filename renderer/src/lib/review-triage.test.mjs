import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  TRIAGE_TAGS,
  TRIAGE_SEVERITIES,
  TRIAGE_ACTIONS,
  DISPATCH_MODES,
  loadAnnotations,
  saveAnnotations,
  createAnnotation,
  updateAnnotation,
  deleteAnnotation,
  toggleAnnotationResolved,
  markAnnotationsDispatched,
  getTagMeta,
  getSeverityMeta,
  getActionMeta,
  getDispatchModeMeta,
  formatLineRef,
  groupAnnotationsByFile,
  dedupeFileNotesAgainstAnnotations,
  compileTriagePrompt,
} from './review-triage.js';

function installMockLocalStorage() {
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
      clear: () => { store.clear(); },
    },
  };
  return () => {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  };
}

describe('metadata constants and helpers', () => {
  it('defines expected tags, severities, actions, and dispatch modes', () => {
    assert.deepEqual(
      TRIAGE_TAGS.map((t) => [t.id, t.label, t.tone]),
      [
        ['bug', '缺陷', 'danger'],
        ['fix', '待修复', 'warning'],
        ['refactor', '重构', 'info'],
        ['perf', '性能', 'accent'],
        ['security', '安全', 'danger'],
        ['question', '待确认', 'neutral'],
      ],
    );
    assert.deepEqual(
      TRIAGE_SEVERITIES.map((s) => [s.id, s.weight]),
      [
        ['blocker', 4],
        ['major', 3],
        ['minor', 2],
        ['nit', 1],
      ],
    );
    assert.deepEqual(
      TRIAGE_ACTIONS.map((a) => a.id),
      ['auto-fix', 'triage', 'explain'],
    );
    assert.deepEqual(
      DISPATCH_MODES.map((m) => [m.id, m.sandbox, m.approvalPolicy]),
      [
        ['triage-and-fix', 'workspace-write', 'on-request'],
        ['fix-all', 'workspace-write', 'on-request'],
        ['triage-only', 'read-only', 'on-request'],
      ],
    );
  });

  it('resolves metadata with safe fallbacks for unknown ids', () => {
    assert.equal(getTagMeta('security').label, '安全');
    assert.equal(getTagMeta('unknown-tag').id, 'fix');
    assert.equal(getSeverityMeta('blocker').weight, 4);
    assert.equal(getSeverityMeta('unknown-sev').id, 'major');
    assert.equal(getActionMeta('explain').label, '解释原因');
    assert.equal(getActionMeta('nope').id, 'auto-fix');
    assert.equal(getDispatchModeMeta('triage-only').sandbox, 'read-only');
    assert.equal(getDispatchModeMeta('nope').id, 'triage-and-fix');
  });
});

describe('storage persistence', () => {
  let restoreWindow;

  beforeEach(() => {
    restoreWindow = installMockLocalStorage();
  });

  afterEach(() => {
    restoreWindow();
  });

  it('saves and loads annotations scoped by repoPath', () => {
    const a1 = createAnnotation({
      filePath: 'src\\main.js',
      lineStart: 12,
      lineEnd: 18,
      body: 'Check null branch',
    });
    assert.equal(saveAnnotations('/repo/a', [a1]), true);
    assert.deepEqual(loadAnnotations('/repo/b'), []);

    const loaded = loadAnnotations('/repo/a');
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, a1.id);
    assert.equal(loaded[0].filePath, 'src/main.js');
    assert.equal(loaded[0].lineStart, 12);
    assert.equal(loaded[0].lineEnd, 18);
  });

  it('handles missing window/localStorage gracefully in Node', () => {
    restoreWindow();
    restoreWindow = () => {};
    assert.deepEqual(loadAnnotations('/repo/node'), []);
    assert.equal(saveAnnotations('/repo/node', []), false);
  });
});

describe('CRUD and status transitions', () => {
  it('creates unique ids and defaults', () => {
    const a = createAnnotation({ filePath: 'a.js', body: 'first' });
    const b = createAnnotation({ filePath: 'a.js', body: 'second' });
    assert.match(a.id, /^ann_/);
    assert.notEqual(a.id, b.id);
    assert.equal(a.tag, 'fix');
    assert.equal(a.severity, 'major');
    assert.equal(a.action, 'auto-fix');
    assert.equal(a.status, 'open');
    assert.equal(a.threadId, null);
  });

  it('updates, deletes, toggles resolved, and marks dispatched immutably', () => {
    const a1 = createAnnotation({ id: 'ann_1', filePath: 'a.js', lineStart: 5, body: 'one' });
    const a2 = createAnnotation({ id: 'ann_2', filePath: 'b.js', lineStart: 10, body: 'two' });
    const initial = [a1, a2];

    const updated = updateAnnotation(initial, 'ann_1', { tag: 'bug', severity: 'blocker', body: 'updated' });
    assert.equal(initial[0].tag, 'fix');
    assert.equal(updated[0].tag, 'bug');
    assert.equal(updated[0].severity, 'blocker');
    assert.equal(updated[0].body, 'updated');

    const dispatched = markAnnotationsDispatched(updated, ['ann_1'], 'thread_123');
    assert.equal(dispatched[0].status, 'dispatched');
    assert.equal(dispatched[0].threadId, 'thread_123');
    assert.equal(dispatched[1].status, 'open');
    assert.equal(dispatched[1].threadId, null);

    const resolved = toggleAnnotationResolved(dispatched, 'ann_1');
    assert.equal(resolved[0].status, 'resolved');
    const reopened = toggleAnnotationResolved(resolved, 'ann_1');
    assert.equal(reopened[0].status, 'open');

    const remaining = deleteAnnotation(reopened, 'ann_1');
    assert.deepEqual(remaining.map((x) => x.id), ['ann_2']);
  });
});

describe('formatLineRef & groupAnnotationsByFile', () => {
  it('formats line ranges, single line, and file-level refs', () => {
    assert.equal(formatLineRef({ filePath: 'src/a.js', lineStart: 12, lineEnd: 18 }), 'src/a.js:L12-L18');
    assert.equal(formatLineRef({ filePath: 'src/a.js', lineStart: 12, lineEnd: 12 }), 'src/a.js:L12');
    assert.equal(formatLineRef({ filePath: 'src/a.js', lineStart: 12 }), 'src/a.js:L12');
    assert.equal(formatLineRef({ filePath: 'src/a.js', lineStart: null, lineEnd: null }), 'src/a.js');
    assert.equal(formatLineRef({ filePath: 'src\\sub\\a.js' }), 'src/sub/a.js');
  });

  it('groups by file and sorts items by severity weight desc then lineStart asc', () => {
    const items = [
      createAnnotation({ id: 'ann_c', filePath: 'z.js', lineStart: 20, severity: 'minor' }),
      createAnnotation({ id: 'ann_a', filePath: 'a.js', lineStart: 30, severity: 'nit' }),
      createAnnotation({ id: 'ann_b', filePath: 'a.js', lineStart: 15, severity: 'blocker' }),
      createAnnotation({ id: 'ann_d', filePath: 'a.js', lineStart: 5, severity: 'blocker' }),
    ];
    const groups = groupAnnotationsByFile(items);
    assert.deepEqual(
      groups.map((g) => g.filePath),
      ['a.js', 'z.js'],
    );
    assert.deepEqual(
      groups[0].items.map((i) => i.id),
      ['ann_d', 'ann_b', 'ann_a'],
    );
  });
});

describe('compileTriagePrompt', () => {
  it('produces structured markdown grouped by file with metadata, excerpts, mode instructions, and checklist', () => {
    const annotations = [
      createAnnotation({
        id: 'ann_low',
        filePath: 'src/utils.js',
        lineStart: 40,
        lineEnd: 42,
        tag: 'perf',
        severity: 'minor',
        action: 'explain',
        codeExcerpt: 'const out = arr.map(fn);',
        body: 'Avoid reallocating on hot path',
      }),
      createAnnotation({
        id: 'ann_high',
        filePath: 'src/auth.js',
        lineStart: 12,
        lineEnd: 15,
        side: 'right',
        tag: 'security',
        severity: 'blocker',
        action: 'auto-fix',
        codeExcerpt: 'if (token == input) return true;',
        body: 'Use timing-safe comparison',
      }),
      createAnnotation({
        id: 'ann_same_file',
        filePath: 'src/auth.js',
        lineStart: 8,
        tag: 'bug',
        severity: 'blocker',
        action: 'triage',
        body: 'Missing null guard',
      }),
    ];

    const prompt = compileTriagePrompt({
      repo: { name: 'demo-repo', path: 'E:/code/demo-repo', branch: 'feat/triage' },
      scopeLabel: '工作区改动',
      annotations,
      mode: 'triage-only',
      extraInstructions: '优先给出回归测试建议',
    });

    assert.match(prompt, /demo-repo/);
    assert.match(prompt, /E:\/code\/demo-repo/);
    assert.match(prompt, /feat\/triage/);
    assert.match(prompt, /工作区改动/);
    assert.match(prompt, /仅分析与排期（只读）/);
    assert.match(prompt, /read-only/);
    assert.match(prompt, /保持仓库只读，不要修改任何文件/);
    assert.match(prompt, /优先给出回归测试建议/);

    // Breakdown stats
    assert.match(prompt, /共 3 条/);
    assert.match(prompt, /阻塞 2/);
    assert.match(prompt, /安全 1/);
    assert.match(prompt, /缺陷 1/);
    assert.match(prompt, /性能 1/);

    // File ordering & item ordering (auth.js blocker line 8 before line 12, before utils.js minor)
    const idxSame = prompt.indexOf('#### [ann_same_file] [缺陷] [阻塞] [排查并规划] src/auth.js:L8');
    const idxHigh = prompt.indexOf('#### [ann_high] [安全] [阻塞] [直接修复] src/auth.js:L12-L15');
    const idxLow = prompt.indexOf('#### [ann_low] [性能] [一般] [解释原因] src/utils.js:L40-L42');
    assert.ok(idxSame > -1 && idxHigh > -1 && idxLow > -1);
    assert.ok(idxSame < idxHigh && idxHigh < idxLow);

    // Excerpt fences included
    assert.match(prompt, /```js\nif \(token == input\) return true;\n```/);
    assert.match(prompt, /```js\nconst out = arr\.map\(fn\);\n```/);

    // Checklist contains all IDs
    assert.match(prompt, /- \[ \] \[ann_same_file\] src\/auth\.js:L8/);
    assert.match(prompt, /- \[ \] \[ann_high\] src\/auth\.js:L12-L15/);
    assert.match(prompt, /- \[ \] \[ann_low\] src\/utils\.js:L40-L42/);
  });

  it('escapes nested triple backticks inside code excerpts', () => {
    const prompt = compileTriagePrompt({
      repo: { name: 'docs', path: '/docs', branch: 'main' },
      scopeLabel: 'HEAD',
      annotations: [
        createAnnotation({
          id: 'ann_md',
          filePath: 'README.md',
          lineStart: 3,
          codeExcerpt: '```js\nconsole.log(1)\n```',
          body: 'Check snippet',
        }),
      ],
      mode: 'fix-all',
    });
    assert.match(prompt, /````md\n```js\nconsole\.log\(1\)\n```\n````/);
    assert.match(prompt, /直接自动修复/);
  });

  it('bundles changed files and deduplicated file-level review notes into the prompt', () => {
    const prompt = compileTriagePrompt({
      repo: { name: 'review-repo', path: 'E:/code/review-repo', branch: 'main' },
      scopeLabel: '未暂存',
      annotations: [
        createAnnotation({
          id: 'ann_dup',
          filePath: 'src/dup.js',
          lineStart: 1,
          body: 'Already imported note',
        }),
      ],
      mode: 'triage-and-fix',
      reviewSummary: {
        changedFiles: [
          { path: 'src/pricing.js', status: 'M', added: 5, deleted: 3, reviewed: true },
          { path: 'src/search.js', status: 'M', added: 5, deleted: 5, reviewed: false },
        ],
        fileNotes: [
          { filePath: 'src/dup.js', note: 'Already imported note' },
          { filePath: 'src/pricing.js', note: '检查折扣为负数时的边界' },
        ],
        reviewedCount: 1,
        totalChangedCount: 2,
      },
    });

    assert.match(prompt, /- \*\*审查进度\*\*: 已审查 1 \/ 2 个变更文件/);
    assert.match(prompt, /- \*\*文件级备注\*\*: 共 1 条/);
    assert.match(prompt, /## 本次审查变更总览/);
    assert.match(prompt, /- \[✓ 已审\] `src\/pricing\.js` \(M, \+5 -3\)/);
    assert.match(prompt, /- \[○ 待审\] `src\/search\.js` \(M, \+5 -5\)/);
    assert.match(prompt, /## 文件级审查备注（Review Notes）/);
    assert.match(prompt, /### `src\/pricing\.js`\n\n检查折扣为负数时的边界/);
    assert.doesNotMatch(prompt, /### `src\/dup\.js`\n\nAlready imported note/);
    assert.match(prompt, /- \[ \] \[note\] src\/pricing\.js — 状态 \/ 说明/);
  });

  it('respects includeFileNotes=false and includeChangedFiles=false', () => {
    const prompt = compileTriagePrompt({
      repo: { name: 'r', path: '/r', branch: 'main' },
      annotations: [],
      reviewSummary: {
        changedFiles: [{ path: 'a.js', status: 'M', added: 1, deleted: 0, reviewed: false }],
        fileNotes: [{ filePath: 'a.js', note: 'Check edge case' }],
      },
      includeFileNotes: false,
      includeChangedFiles: false,
    });
    assert.doesNotMatch(prompt, /## 本次审查变更总览/);
    assert.doesNotMatch(prompt, /## 文件级审查备注（Review Notes）/);
  });

  it('produces an actionable whole-review prompt even when there are zero inline annotations', () => {
    const prompt = compileTriagePrompt({
      repo: { name: 'whole-repo', path: '/whole', branch: 'dev' },
      scopeLabel: '工作区改动',
      annotations: [],
      reviewSummary: {
        changedFiles: [
          { path: 'src/a.js', status: 'M', added: 4, deleted: 2, reviewed: true },
          { path: 'src/b.js', status: 'A', added: 12, deleted: 0, reviewed: false },
        ],
        fileNotes: [],
      },
    });
    assert.match(prompt, /当前无行内标注，请重点结合上方的变更总览与文件级审查备注处理/);
    assert.match(prompt, /## 本次审查变更总览/);
    assert.match(prompt, /- \[ \] 整体变更审查结论、风险清单与修复建议/);
  });

  it('dedupeFileNotesAgainstAnnotations normalizes slashes and skips blanks/duplicates', () => {
    const out = dedupeFileNotesAgainstAnnotations(
      [
        { filePath: 'src\\a.js', note: '  Same note  ' },
        { filePath: 'src/b.js', note: 'Unique note' },
        { filePath: 'src/b.js', note: 'Unique note' },
        { filePath: 'src/c.js', note: '   ' },
      ],
      [{ filePath: 'src/a.js', body: 'Same note' }]
    );
    assert.deepEqual(out, [{ filePath: 'src/b.js', note: 'Unique note' }]);
  });
});
