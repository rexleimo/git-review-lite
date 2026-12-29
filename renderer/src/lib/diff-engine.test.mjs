import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  WHITESPACE_MODES,
  splitLines,
  normalizeLine,
  computeDiffBlocks,
  computeIntralineDiff,
  buildDisplayBlocks,
  findDiffMatches,
  computeDiffStats,
  computeThreeWayBlocks,
  createInitialBlockState,
  applyBlockAction,
  applyNonConflicting,
  normalizeBlockState,
  getBlockResultLines,
  assembleThreeWayResult,
  buildSingleBlockUnifiedPatch,
} from './diff-engine.js';

describe('splitLines & normalizeLine', () => {
  it('handles empty input, CRLF, CR, and single trailing newline', () => {
    assert.deepEqual(splitLines(''), []);
    assert.deepEqual(splitLines(null), []);
    assert.deepEqual(splitLines('a\nb\n'), ['a', 'b']);
    assert.deepEqual(splitLines('a\r\nb\r\nc'), ['a', 'b', 'c']);
    assert.deepEqual(splitLines('a\rb\r'), ['a', 'b']);
    assert.deepEqual(splitLines('a\n\n'), ['a', '']);
  });

  it('normalizes according to all 4 whitespace modes', () => {
    assert.equal(normalizeLine('  a   b \t', 'none'), '  a   b \t');
    assert.equal(normalizeLine('  a   b \t', 'trim'), 'a   b');
    assert.equal(normalizeLine('  a   b \t', 'ignore-all'), 'ab');
    assert.equal(normalizeLine('  a   b \t', 'ignore-blank'), 'ab');
    assert.equal(WHITESPACE_MODES.length, 4);
  });
});

describe('computeDiffBlocks', () => {
  it('handles empty and identical files', () => {
    assert.deepEqual(computeDiffBlocks('', ''), []);
    const same = computeDiffBlocks('line1\nline2\n', 'line1\nline2\n');
    assert.equal(same.length, 1);
    assert.equal(same[0].type, 'equal');
    assert.equal(same[0].leftLines.length, 2);
    assert.equal(same[0].rightLines.length, 2);
    assert.equal(computeDiffStats(same).totalChanges, 0);
  });

  it('detects pure insertions', () => {
    const blocks = computeDiffBlocks('a\nb\n', 'a\nx\ny\nb\n');
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['equal', 'insert', 'equal']
    );
    assert.deepEqual(
      blocks[1].rightLines.map((l) => [l.number, l.text]),
      [
        [2, 'x'],
        [3, 'y'],
      ]
    );
    assert.equal(blocks[1].leftLines.length, 0);
    assert.equal(blocks[1].leftStart, 2);
  });

  it('detects pure deletions', () => {
    const blocks = computeDiffBlocks('a\nx\ny\nb\n', 'a\nb\n');
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['equal', 'delete', 'equal']
    );
    assert.deepEqual(
      blocks[1].leftLines.map((l) => [l.number, l.text]),
      [
        [2, 'x'],
        [3, 'y'],
      ]
    );
    assert.equal(blocks[1].rightLines.length, 0);
    assert.equal(blocks[1].rightStart, 2);
  });

  it('detects modifications and multiple hunks with accurate line numbers', () => {
    const left = ['l1', 'l2', 'oldA', 'l4', 'l5', 'oldB', 'l7'].join('\n');
    const right = ['l1', 'l2', 'newA1', 'newA2', 'l4', 'l5', 'newB', 'l7'].join('\n');
    const blocks = computeDiffBlocks(left, right);
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['equal', 'modify', 'equal', 'modify', 'equal']
    );
    assert.equal(blocks[1].leftStart, 3);
    assert.equal(blocks[1].rightStart, 3);
    assert.equal(blocks[1].leftLines.length, 1);
    assert.equal(blocks[1].rightLines.length, 2);
    assert.equal(blocks[3].leftStart, 6);
    assert.equal(blocks[3].rightStart, 7);
    assert.equal(blocks[3].leftLines[0].rawText, 'oldB');
    assert.equal(blocks[3].rightLines[0].rawText, 'newB');
  });

  it('respects all 4 IDEA whitespace modes', () => {
    const left = ['const x = 1;', '  return x + 1;', '', 'end'].join('\n');
    const right = ['const x = 1;', 'return x + 1;', 'end'].join('\n');

    const modeNone = computeDiffBlocks(left, right, { whitespaceMode: 'none' });
    assert.ok(modeNone.some((b) => b.type === 'modify' || b.type === 'delete'));

    // trim ignores indent change on line 2, still catches deleted blank line
    const modeTrim = computeDiffBlocks(left, right, { whitespaceMode: 'trim' });
    assert.deepEqual(
      modeTrim.filter((b) => b.type !== 'equal').map((b) => b.type),
      ['delete']
    );

    // ignore-all ignores internal spacing change too
    const leftSpaced = 'const x =   1;\n  return x+1;\n\nend\n';
    const rightSpaced = 'const x=1;\nreturn x + 1;\nend\n';
    const modeAll = computeDiffBlocks(leftSpaced, rightSpaced, {
      whitespaceMode: 'ignore-all',
    });
    assert.deepEqual(
      modeAll.filter((b) => b.type !== 'equal').map((b) => b.type),
      ['delete']
    );

    // ignore-blank ignores BOTH spacing and empty lines
    const modeBlank = computeDiffBlocks(leftSpaced, rightSpaced, {
      whitespaceMode: 'ignore-blank',
    });
    assert.ok(modeBlank.every((b) => b.type === 'equal'));
    assert.equal(modeBlank[0].leftLines.length, 4);
    assert.equal(modeBlank[0].rightLines.length, 3);
    // rawText stays untouched for display
    assert.equal(modeBlank[0].leftLines[0].rawText, 'const x =   1;');
  });

  it('handles added/deleted files completely from empty side', () => {
    const added = computeDiffBlocks('', 'one\ntwo\n');
    assert.equal(added.length, 1);
    assert.equal(added[0].type, 'insert');
    assert.equal(added[0].rightLines.length, 2);

    const deleted = computeDiffBlocks('one\ntwo\n', '');
    assert.equal(deleted.length, 1);
    assert.equal(deleted[0].type, 'delete');
    assert.equal(deleted[0].leftLines.length, 2);
  });

  it('handles large multi-thousand-line files quickly and deterministically', () => {
    const makeLines = (n, mutateAt) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        out.push(mutateAt.has(i) ? `line_${i}_modified` : `line_${i}_payload_${i % 17}`);
      }
      return out.join('\n');
    };
    const left = makeLines(3000, new Set());
    const right = makeLines(3000, new Set([50, 1200, 2950]));
    const blocks = computeDiffBlocks(left, right);
    const changes = blocks.filter((b) => b.type !== 'equal');
    assert.equal(changes.length, 3);
  });
});

describe('computeIntralineDiff', () => {
  it('highlights multiple separate edits on the same line distinctly', () => {
    const left = 'const foo = getOldValue(bar, 10);';
    const right = 'const baz = getNewValue(bar, 42);';
    const res = computeIntralineDiff(left, right);

    const leftChanged = res.left.filter((s) => s.changed).map((s) => s.text);
    const rightChanged = res.right.filter((s) => s.changed).map((s) => s.text);

    assert.deepEqual(leftChanged, ['foo', 'getOldValue', '10']);
    assert.deepEqual(rightChanged, ['baz', 'getNewValue', '42']);

    // Unchanged anchors must stay unhighlighted
    assert.equal(res.left.map((s) => s.text).join(''), left);
    assert.equal(res.right.map((s) => s.text).join(''), right);
    assert.ok(res.left.some((s) => !s.changed && s.text.includes('(bar, ')));
  });

  it('handles Chinese / CJK character-level edits cleanly', () => {
    const res = computeIntralineDiff('这是一个旧版本说明', '这是一个新版本文档');
    assert.deepEqual(
      res.left.filter((s) => s.changed).map((s) => s.text),
      ['旧', '说明']
    );
    assert.deepEqual(
      res.right.filter((s) => s.changed).map((s) => s.text),
      ['新', '文档']
    );
  });

  it('handles empty and identical strings', () => {
    assert.deepEqual(computeIntralineDiff('abc', 'abc'), {
      left: [{ text: 'abc', changed: false }],
      right: [{ text: 'abc', changed: false }],
    });
    assert.deepEqual(computeIntralineDiff('', 'new'), {
      left: [],
      right: [{ text: 'new', changed: true }],
    });
    assert.deepEqual(computeIntralineDiff('old', ''), {
      left: [{ text: 'old', changed: true }],
      right: [],
    });
  });
});

describe('buildDisplayBlocks (fold / collapse)', () => {
  it('collapses long equal regions with context lines and expands individual foldIds', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `row-${i + 1}`);
    const rightLines = [...lines];
    rightLines[15] = 'row-16-updated';
    const blocks = computeDiffBlocks(lines.join('\n'), rightLines.join('\n'));

    const collapsed = buildDisplayBlocks(blocks, {
      collapseUnchanged: true,
      contextLines: 3,
    });

    const folds = collapsed.filter((b) => b.type === 'fold');
    assert.equal(folds.length, 2);
    // First equal block: lines 1..15 -> keep 0 start, 3 end -> 12 hidden
    assert.equal(folds[0].count, 12);
    assert.equal(folds[0].hiddenLines.length, 12);
    assert.equal(folds[0].leftStart, 1);
    // Trailing equal block: lines 17..30 (14 lines) -> keep 3 start, 0 end -> 11 hidden
    assert.equal(folds[1].count, 11);
    assert.equal(folds[1].leftStart, 20);

    // Expanding first fold reveals block 0 while keeping second fold collapsed
    const expandedOne = buildDisplayBlocks(blocks, {
      collapseUnchanged: true,
      contextLines: 3,
      expandedIds: new Set([folds[0].id]),
    });
    const remainingFolds = expandedOne.filter((b) => b.type === 'fold');
    assert.equal(remainingFolds.length, 1);
    assert.equal(remainingFolds[0].id, folds[1].id);
  });

  it('does not collapse an identical file with no changes', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `same-${i}`).join('\n');
    const blocks = computeDiffBlocks(lines, lines);
    const display = buildDisplayBlocks(blocks, {
      collapseUnchanged: true,
      contextLines: 3,
    });
    assert.equal(display.length, 1);
    assert.equal(display[0].type, 'equal');
  });

  it('splits middle equal block into head context, fold, and tail context', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `m-${i + 1}`);
    const right = [...lines];
    right[0] = 'm-1-mod';
    right[19] = 'm-20-mod';
    const blocks = computeDiffBlocks(lines.join('\n'), right.join('\n'));
    const display = buildDisplayBlocks(blocks, {
      collapseUnchanged: true,
      contextLines: 2,
    });
    assert.deepEqual(
      display.map((b) => b.type),
      ['modify', 'equal', 'fold', 'equal', 'modify']
    );
    assert.equal(display[1].leftLines.length, 2);
    assert.equal(display[2].count, 14);
    assert.equal(display[3].leftLines.length, 2);
  });
});

describe('findDiffMatches', () => {
  it('finds ordered case-insensitive and case-sensitive matches across sides', () => {
    const blocks = computeDiffBlocks(
      'const Alpha = 1;\nalpha + Alpha\n',
      'const Alpha = 2;\nBETA + alpha\n'
    );
    const ci = findDiffMatches(blocks, 'alpha');
    assert.ok(ci.length >= 4);
    assert.equal(ci[0].side, 'left');
    assert.equal(ci[0].lineNumber, 1);
    assert.equal(ci[0].text, 'Alpha');

    const cs = findDiffMatches(blocks, 'Alpha', { caseSensitive: true });
    assert.equal(cs.length, 3);
    assert.ok(cs.every((m) => m.text === 'Alpha'));

    // Empty query returns []
    assert.deepEqual(findDiffMatches(blocks, ''), []);
  });
});

describe('computeThreeWayBlocks', () => {
  it('wraps 2-revision diffs when baseText is null/undefined with defaultDecision=right', () => {
    const blocks = computeThreeWayBlocks(
      null,
      'a\nold\nb\nc\n',
      'a\nnew1\nnew2\nb\n'
    );
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['equal', 'modify', 'equal', 'delete']
    );
    assert.equal(blocks[0].defaultDecision, 'equal');
    assert.equal(blocks[1].defaultDecision, 'right');
    assert.equal(blocks[2].defaultDecision, 'equal');
    assert.equal(blocks[3].defaultDecision, 'right');
    assert.deepEqual(blocks[1].baseLines, []);
    assert.equal(blocks[1].leftLines[0].text, 'old');
    assert.deepEqual(
      blocks[1].rightLines.map((l) => l.text),
      ['new1', 'new2']
    );
  });

  it('detects non-overlapping left-change and right-change in true 3-way diff', () => {
    const base = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'].join('\n');
    const left = ['l1', 'L2_LEFT', 'l3', 'l4', 'l5', 'l6'].join('\n');
    const right = ['l1', 'l2', 'l3', 'l4', 'R5_RIGHT', 'l6'].join('\n');

    const blocks = computeThreeWayBlocks(base, left, right);
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['equal', 'left-change', 'equal', 'right-change', 'equal']
    );
    assert.equal(blocks[1].defaultDecision, 'left');
    assert.equal(blocks[1].baseLines[0].text, 'l2');
    assert.equal(blocks[1].leftLines[0].text, 'L2_LEFT');
    assert.equal(blocks[1].rightLines[0].text, 'l2');
    assert.equal(blocks[3].defaultDecision, 'right');
    assert.equal(blocks[3].baseLines[0].text, 'l5');
    assert.equal(blocks[3].leftLines[0].text, 'l5');
    assert.equal(blocks[3].rightLines[0].text, 'R5_RIGHT');
  });

  it('detects overlapping edits as unresolved conflict', () => {
    const base = ['head', 'a', 'b', 'c', 'tail'].join('\n');
    const left = ['head', 'LEFT_A', 'LEFT_B', 'c', 'tail'].join('\n');
    const right = ['head', 'a', 'RIGHT_B', 'RIGHT_C', 'tail'].join('\n');

    const blocks = computeThreeWayBlocks(base, left, right);
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['equal', 'conflict', 'equal']
    );
    const conflict = blocks[1];
    assert.equal(conflict.defaultDecision, 'unresolved');
    assert.deepEqual(
      conflict.baseLines.map((l) => l.text),
      ['a', 'b', 'c']
    );
    assert.deepEqual(
      conflict.leftLines.map((l) => l.text),
      ['LEFT_A', 'LEFT_B', 'c']
    );
    assert.deepEqual(
      conflict.rightLines.map((l) => l.text),
      ['a', 'RIGHT_B', 'RIGHT_C']
    );
  });

  it('treats identical changes on both sides as equal (no false conflict)', () => {
    const base = 'a\nold\nb\n';
    const left = 'a\nsame\nb\n';
    const right = 'a\nsame\nb\n';
    const blocks = computeThreeWayBlocks(base, left, right);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, 'equal');
    assert.deepEqual(
      blocks[0].rightLines.map((l) => l.text),
      ['a', 'same', 'b']
    );
  });

  it('detects colliding insertions at the same base line as conflict', () => {
    const base = 'top\nbottom\n';
    const left = 'top\nfrom-left\nbottom\n';
    const right = 'top\nfrom-right\nbottom\n';
    const blocks = computeThreeWayBlocks(base, left, right);
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['equal', 'conflict', 'equal']
    );
    assert.equal(blocks[1].baseLines.length, 0);
    assert.deepEqual(
      blocks[1].leftLines.map((l) => l.text),
      ['from-left']
    );
    assert.deepEqual(
      blocks[1].rightLines.map((l) => l.text),
      ['from-right']
    );
  });

  it('handles delete vs modify overlap as conflict', () => {
    const base = 'a\ntarget\nb\n';
    const left = 'a\nb\n';
    const right = 'a\ntarget-modified\nb\n';
    const blocks = computeThreeWayBlocks(base, left, right);
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['equal', 'conflict', 'equal']
    );
    assert.equal(blocks[1].leftLines.length, 0);
    assert.deepEqual(
      blocks[1].rightLines.map((l) => l.text),
      ['target-modified']
    );
  });
});

describe('IDEA per-block state machine & smart insertion', () => {
  it('handles one-sided right insert lifecycle (accept-right, ignore-right, reopen)', () => {
    const blocks = computeThreeWayBlocks(null, 'a\nb\n', 'a\nx\ny\nb\n');
    const ins = blocks.find((b) => b.type === 'insert');
    assert.ok(ins);

    const init = createInitialBlockState(ins);
    assert.deepEqual(init, { leftState: 'none', rightState: 'pending', order: [] });

    // Initially empty seam in Middle
    const pendingRes = assembleThreeWayResult(blocks, {});
    assert.equal(pendingRes.resultText, 'a\nb');
    assert.equal(pendingRes.byId[ins.id].isPending, true);
    assert.equal(pendingRes.byId[ins.id].resolved, false);
    assert.equal(pendingRes.stats.pendingChanges, 1);

    // Accept right inserts x, y and resolves
    const accepted = applyBlockAction(ins, init, 'accept-right');
    assert.deepEqual(accepted, {
      leftState: 'none',
      rightState: 'accepted',
      order: ['right'],
    });
    const accRes = assembleThreeWayResult(blocks, { [ins.id]: accepted });
    assert.equal(accRes.resultText, 'a\nx\ny\nb');
    assert.deepEqual(accRes.resultLines.map((l) => l.number), [1, 2, 3, 4]);
    assert.equal(accRes.byId[ins.id].resolved, true);
    assert.equal(accRes.stats.pendingChanges, 0);
    assert.equal(accRes.stats.resolvedChanges, 1);

    // Ignore right keeps empty and resolves
    const ignored = applyBlockAction(ins, init, 'ignore-right');
    assert.deepEqual(ignored, { leftState: 'none', rightState: 'ignored', order: [] });
    const ignRes = assembleThreeWayResult(blocks, { [ins.id]: ignored });
    assert.equal(ignRes.resultText, 'a\nb');
    assert.equal(ignRes.byId[ins.id].resolved, true);

    // Reopen returns initial pending state
    assert.deepEqual(applyBlockAction(ins, accepted, 'reopen'), init);
  });

  it('handles 2-rev delete lifecycle (bidirectional triggers, pending shows Left/Base)', () => {
    const blocks = computeThreeWayBlocks(null, 'a\ndel1\ndel2\nb\n', 'a\nb\n');
    const del = blocks.find((b) => b.type === 'delete');
    assert.ok(del);

    const init = createInitialBlockState(del);
    assert.deepEqual(init, { leftState: 'pending', rightState: 'pending', order: [] });

    // Pending shows Left (Base)
    const pendingRes = assembleThreeWayResult(blocks, {});
    assert.equal(pendingRes.resultText, 'a\ndel1\ndel2\nb');
    assert.equal(pendingRes.byId[del.id].resolved, false);

    // Accept right (accept deletion) removes lines & resolves cleanly
    const accDel = applyBlockAction(del, init, 'accept-right');
    assert.deepEqual(accDel, {
      leftState: 'ignored',
      rightState: 'accepted',
      order: [],
    });
    const accRes = assembleThreeWayResult(blocks, { [del.id]: accDel });
    assert.equal(accRes.resultText, 'a\nb');
    assert.deepEqual(accRes.resultLines.map((l) => l.number), [1, 2]);
    assert.equal(accRes.byId[del.id].resolved, true);

    // Ignore left also removes lines & resolves cleanly
    const ignLeft = applyBlockAction(del, init, 'ignore-left');
    assert.deepEqual(ignLeft, {
      leftState: 'ignored',
      rightState: 'accepted',
      order: [],
    });

    // Accept left / Ignore right keeps Left/Base & resolves cleanly
    const accLeft = applyBlockAction(del, init, 'accept-left');
    assert.deepEqual(accLeft, {
      leftState: 'accepted',
      rightState: 'ignored',
      order: ['left'],
    });
    const keepLeft = applyBlockAction(del, init, 'ignore-right');
    assert.deepEqual(keepLeft, {
      leftState: 'accepted',
      rightState: 'ignored',
      order: ['left'],
    });
    const keepRes = assembleThreeWayResult(blocks, { [del.id]: keepLeft });
    assert.equal(keepRes.resultText, 'a\ndel1\ndel2\nb');
    assert.deepEqual(keepRes.resultLines.map((l) => l.number), [1, 2, 3, 4]);
    assert.equal(keepRes.byId[del.id].resolved, true);

    // Reopen returns initial bidirectional pending state
    assert.deepEqual(applyBlockAction(del, accDel, 'reopen'), init);
  });

  it('handles 2-rev modify with bidirectional triggers, replace, Shift+Click append, and ignore', () => {
    const blocks = computeThreeWayBlocks(null, 'head\nold1\ntail\n', 'head\nnew1\nnew2\ntail\n');
    const mod = blocks.find((b) => b.type === 'modify');
    assert.ok(mod);

    const init = createInitialBlockState(mod);
    assert.deepEqual(init, { leftState: 'pending', rightState: 'pending', order: [] });

    // Starts showing Left (Base)
    assert.equal(assembleThreeWayResult(blocks, {}).resultText, 'head\nold1\ntail');

    // Accept right replaces with Right and resolves cleanly
    const accR = applyBlockAction(mod, init, 'accept-right');
    assert.deepEqual(accR, {
      leftState: 'ignored',
      rightState: 'accepted',
      order: ['right'],
    });
    const accRes = assembleThreeWayResult(blocks, { [mod.id]: accR });
    assert.equal(accRes.resultText, 'head\nnew1\nnew2\ntail');
    assert.deepEqual(accRes.resultLines.map((l) => l.number), [1, 2, 3, 4]);
    assert.equal(accRes.byId[mod.id].resolved, true);

    // Shift+Click accept-right appends both (left then right) and resolves
    const bothLR = applyBlockAction(mod, init, 'accept-right', { append: true });
    assert.deepEqual(bothLR, {
      leftState: 'accepted',
      rightState: 'accepted',
      order: ['left', 'right'],
    });
    const bothRes = assembleThreeWayResult(blocks, { [mod.id]: bothLR });
    assert.equal(bothRes.resultText, 'head\nold1\nnew1\nnew2\ntail');
    assert.deepEqual(bothRes.resultLines.map((l) => l.number), [1, 2, 3, 4, 5]);
    assert.equal(bothRes.byId[mod.id].sourceLabel, '左侧+右侧');
    assert.equal(bothRes.byId[mod.id].resolved, true);

    // accept-left and ignore-right both keep Left/Base & resolve
    const accL = applyBlockAction(mod, init, 'accept-left');
    assert.deepEqual(accL, {
      leftState: 'accepted',
      rightState: 'ignored',
      order: ['left'],
    });
    const ignR = applyBlockAction(mod, init, 'ignore-right');
    assert.deepEqual(ignR, {
      leftState: 'accepted',
      rightState: 'ignored',
      order: ['left'],
    });
    assert.equal(
      assembleThreeWayResult(blocks, { [mod.id]: ignR }).resultText,
      'head\nold1\ntail'
    );

    // ignore-left adopts Right
    const ignL = applyBlockAction(mod, init, 'ignore-left');
    assert.deepEqual(ignL, {
      leftState: 'ignored',
      rightState: 'accepted',
      order: ['right'],
    });
    assert.equal(
      assembleThreeWayResult(blocks, { [mod.id]: ignL }).resultText,
      'head\nnew1\nnew2\ntail'
    );
  });

  it('applyNonConflicting handles 2-rev left (keep left/base) and right/both (accept right)', () => {
    const blocks = computeThreeWayBlocks(
      null,
      'top\nold\nkeep\ndel\nend\n',
      'top\nnew\nins\nkeep\nend\n'
    );
    const changes = blocks.filter((b) => b.type !== 'equal');
    assert.ok(changes.length >= 2);

    // side='left' keeps Left/Base for all pending 2-rev blocks
    const keepBase = applyNonConflicting(blocks, {}, 'left');
    const keepRes = assembleThreeWayResult(blocks, keepBase);
    assert.equal(keepRes.resultText, 'top\nold\nkeep\ndel\nend');
    assert.equal(keepRes.stats.pendingChanges, 0);
    assert.equal(keepRes.stats.resolvedChanges, changes.length);
    for (const b of changes) {
      if (b.type === 'insert') {
        assert.equal(keepBase[b.id].leftState, 'none');
      } else {
        assert.equal(keepBase[b.id].leftState, 'accepted');
      }
      assert.equal(keepBase[b.id].rightState, 'ignored');
    }

    // side='right' accepts Right for all pending 2-rev blocks
    const takeRight = applyNonConflicting(blocks, {}, 'right');
    assert.equal(
      assembleThreeWayResult(blocks, takeRight).resultText,
      'top\nnew\nins\nkeep\nend'
    );

    // side='both' also accepts Right for all pending 2-rev blocks
    const takeBoth = applyNonConflicting(blocks, {}, 'both');
    assert.equal(
      assembleThreeWayResult(blocks, takeBoth).resultText,
      'top\nnew\nins\nkeep\nend'
    );
  });

  it('true 3-way left-change and right-change stay strictly 1-sided', () => {
    const base = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'].join('\n');
    const left = ['l1', 'L2_LEFT', 'l3', 'l4', 'l5', 'l6'].join('\n');
    const right = ['l1', 'l2', 'l3', 'l4', 'R5_RIGHT', 'l6'].join('\n');

    const blocks = computeThreeWayBlocks(base, left, right);
    const lc = blocks.find((b) => b.type === 'left-change');
    const rc = blocks.find((b) => b.type === 'right-change');
    assert.ok(lc && rc);

    assert.deepEqual(createInitialBlockState(lc), {
      leftState: 'pending',
      rightState: 'none',
      order: [],
    });
    assert.deepEqual(createInitialBlockState(rc), {
      leftState: 'none',
      rightState: 'pending',
      order: [],
    });

    // Pending Middle shows Base
    assert.equal(assembleThreeWayResult(blocks, {}).resultText, base);

    // Accept left-change + ignore right-change
    const sLC = applyBlockAction(lc, createInitialBlockState(lc), 'accept-left');
    const sRC = applyBlockAction(rc, createInitialBlockState(rc), 'ignore-right');
    assert.equal(
      assembleThreeWayResult(blocks, { [lc.id]: sLC, [rc.id]: sRC }).resultText,
      left
    );
  });

  it('handles true 3-way conflict with per-side lifecycle and smart append', () => {
    const base = 'start\nbase-line\nend\n';
    const left = 'start\nleft-val\nend\n';
    const right = 'start\nright-1\nright-2\nend\n';
    const blocks = computeThreeWayBlocks(base, left, right);
    const conflict = blocks.find((b) => b.type === 'conflict');
    assert.ok(conflict);

    const init = createInitialBlockState(conflict);
    const r0 = assembleThreeWayResult(blocks, {});
    assert.equal(r0.stats.unresolvedConflicts, 1);
    assert.equal(r0.byId[conflict.id].isConflict, true);
    assert.equal(r0.byId[conflict.id].isPending, true);
    assert.equal(r0.byId[conflict.id].isPartiallyResolved, false);
    assert.equal(r0.byId[conflict.id].resolved, false);
    assert.equal(r0.resultText, 'start\nbase-line\nend');

    // Step 1: accept left -> clears left arrows, keeps right pending!
    const step1 = applyBlockAction(conflict, init, 'accept-left');
    assert.deepEqual(step1, {
      leftState: 'accepted',
      rightState: 'pending',
      order: ['left'],
    });
    const r1 = assembleThreeWayResult(blocks, { [conflict.id]: step1 });
    assert.equal(r1.byId[conflict.id].isPartiallyResolved, true);
    assert.equal(r1.byId[conflict.id].resolved, false);
    assert.equal(r1.stats.unresolvedConflicts, 1);
    assert.equal(r1.resultText, 'start\nleft-val\nend');

    // Step 2a: accept right -> smartly APPENDS right right after left & resolves!
    const step2Append = applyBlockAction(conflict, step1, 'accept-right');
    assert.deepEqual(step2Append, {
      leftState: 'accepted',
      rightState: 'accepted',
      order: ['left', 'right'],
    });
    const r2 = assembleThreeWayResult(blocks, { [conflict.id]: step2Append });
    assert.equal(r2.byId[conflict.id].resolved, true);
    assert.equal(r2.byId[conflict.id].isPartiallyResolved, false);
    assert.equal(r2.stats.unresolvedConflicts, 0);
    assert.equal(r2.resultText, 'start\nleft-val\nright-1\nright-2\nend');
    assert.deepEqual(r2.resultLines.map((l) => l.number), [1, 2, 3, 4, 5]);

    // Step 2b: ignore right -> keeps left only & resolves!
    const step2Ignore = applyBlockAction(conflict, step1, 'ignore-right');
    assert.deepEqual(step2Ignore, {
      leftState: 'accepted',
      rightState: 'ignored',
      order: ['left'],
    });
    assert.equal(
      assembleThreeWayResult(blocks, { [conflict.id]: step2Ignore }).byId[conflict.id]
        .resolved,
      true
    );

    // Symmetric: accept right first, then accept left appends left after right!
    const sym1 = applyBlockAction(conflict, init, 'accept-right');
    const sym2 = applyBlockAction(conflict, sym1, 'accept-left');
    assert.deepEqual(sym2.order, ['right', 'left']);
    assert.equal(
      assembleThreeWayResult(blocks, { [conflict.id]: sym2 }).resultText,
      'start\nright-1\nright-2\nleft-val\nend'
    );
  });

  it('applyNonConflicting resolves non-conflicts without touching true conflicts', () => {
    const base = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7'].join('\n');
    const left = ['l1', 'L2', 'l3', 'L_CONFLICT', 'l5', 'l6', 'l7'].join('\n');
    const right = ['l1', 'l2', 'l3', 'R_CONFLICT', 'l5', 'R6', 'l7'].join('\n');

    const blocks = computeThreeWayBlocks(base, left, right);
    const conflict = blocks.find((b) => b.type === 'conflict');
    const leftChange = blocks.find((b) => b.type === 'left-change');
    const rightChange = blocks.find((b) => b.type === 'right-change');
    assert.ok(conflict && leftChange && rightChange);

    // Apply left non-conflicting only (applies left-change; leaves right-change and conflict untouched)
    const afterLeft = applyNonConflicting(blocks, {}, 'left');
    assert.equal(afterLeft[conflict.id], undefined);
    assert.equal(afterLeft[leftChange.id].leftState, 'accepted');
    assert.equal(afterLeft[rightChange.id], undefined);

    // Apply both (Magic Merge): left-change takes left, right-change takes right, conflict untouched
    const afterBoth = applyNonConflicting(blocks, {}, 'both');
    assert.equal(afterBoth[conflict.id], undefined);
    const res = assembleThreeWayResult(blocks, afterBoth);
    assert.equal(res.stats.resolvedChanges, 2);
    assert.equal(res.stats.pendingChanges, 1);
    assert.equal(res.stats.unresolvedConflicts, 1);
    assert.equal(res.byId[leftChange.id].order[0], 'left');
    assert.equal(res.byId[rightChange.id].order[0], 'right');
  });

  it('gracefully reads legacy string decisions from localStorage and supports Map lookups', () => {
    const blocks = computeThreeWayBlocks(
      null,
      'a\nold\nb\n',
      'a\nnew\nb\n'
    );
    const mod = blocks.find((b) => b.type === 'modify');

    const normalized = normalizeBlockState(mod, 'left+right');
    assert.deepEqual(normalized, {
      leftState: 'accepted',
      rightState: 'accepted',
      order: ['left', 'right'],
    });

    const legacyRes = assembleThreeWayResult(blocks, { [mod.id]: 'left' });
    assert.equal(legacyRes.resultText, 'a\nold\nb');
    assert.equal(legacyRes.byId[mod.id].resolved, true);
    assert.equal(legacyRes.stats.overriddenCount, 1);

    const mapRes = assembleThreeWayResult(blocks, new Map([[mod.id, 'right']]));
    assert.equal(mapRes.resultText, 'a\nnew\nb');
    assert.equal(mapRes.byId[mod.id].resolved, true);
  });

  it('getBlockResultLines supports both legacy string values and state objects', () => {
    const sampleBlock = {
      id: 'b-1',
      type: 'modify',
      leftStart: 2,
      leftLines: [{ number: 2, text: 'L1', rawText: 'L1' }],
      rightStart: 2,
      rightLines: [
        { number: 2, text: 'R1', rawText: 'R1' },
        { number: 3, text: 'R2', rawText: 'R2' },
      ],
      defaultDecision: 'right',
    };
    assert.deepEqual(getBlockResultLines(sampleBlock, 'left').map((l) => l.text), ['L1']);
    assert.deepEqual(getBlockResultLines(sampleBlock, 'right').map((l) => l.text), ['R1', 'R2']);
    assert.deepEqual(
      getBlockResultLines(sampleBlock, 'left+right').map((l) => l.text),
      ['L1', 'R1', 'R2']
    );
    assert.deepEqual(
      getBlockResultLines(sampleBlock, 'right+left').map((l) => l.text),
      ['R1', 'R2', 'L1']
    );
    assert.deepEqual(getBlockResultLines(sampleBlock, 'none'), []);
    assert.deepEqual(
      getBlockResultLines(sampleBlock, {
        leftState: 'accepted',
        rightState: 'accepted',
        order: ['left', 'right'],
      }).map((l) => l.text),
      ['L1', 'R1', 'R2']
    );
  });
});

describe('buildSingleBlockUnifiedPatch', () => {
  it('builds a valid unified patch for modify, insert, and delete blocks', () => {
    const modBlocks = computeDiffBlocks('a\nb\nc\nd\ne\n', 'a\nb\nC_NEW\nd\ne\n');
    const mod = modBlocks.find((b) => b.type === 'modify');
    const modPatch = buildSingleBlockUnifiedPatch('src/demo.js', modBlocks, mod.id, { contextLines: 1 });
    assert.ok(modPatch.includes('--- a/src/demo.js\n+++ b/src/demo.js\n@@ -2,3 +2,3 @@'));
    assert.ok(modPatch.includes(' b\n-c\n+C_NEW\n d\n'));

    const insBlocks = computeDiffBlocks('a\nb\n', 'a\nADDED\nb\n');
    const ins = insBlocks.find((b) => b.type === 'insert');
    const insPatch = buildSingleBlockUnifiedPatch('src/ins.js', insBlocks, ins.id, { contextLines: 1 });
    assert.ok(insPatch.includes('@@ -1,2 +1,3 @@'));
    assert.ok(insPatch.includes(' a\n+ADDED\n b\n'));

    const delBlocks = computeDiffBlocks('ONE\nTWO\n', 'TWO\n');
    const del = delBlocks.find((b) => b.type === 'delete');
    const delPatch = buildSingleBlockUnifiedPatch('src/del.js', delBlocks, del.id, { contextLines: 1 });
    assert.ok(delPatch.includes('@@ -1,2 +1,1 @@'));
    assert.ok(delPatch.includes('-ONE\n TWO\n'));

    assert.equal(buildSingleBlockUnifiedPatch('src/del.js', delBlocks, 'missing'), null);
  });
});
