import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildCommitGraph, GRAPH_LANE_COLORS } from './commit-graph.js';

describe('buildCommitGraph', () => {
  it('handles empty commit list', () => {
    const graph = buildCommitGraph([]);
    assert.deepEqual(graph, { rows: [], maxCols: 0 });
  });

  it('lays out a linear 3-commit history in a single lane', () => {
    const commits = [
      { hash: 'c3', parents: ['c2'], isHead: true },
      { hash: 'c2', parents: ['c1'], isHead: false },
      { hash: 'c1', parents: [], isHead: false },
    ];
    const graph = buildCommitGraph(commits);
    assert.equal(graph.maxCols, 1);
    assert.equal(graph.rows.length, 3);
    assert.ok(GRAPH_LANE_COLORS.length >= 6);

    assert.equal(graph.rows[0].col, 0);
    assert.equal(graph.rows[0].hasIncomingTop, false);
    assert.equal(graph.rows[0].hasOutgoingBottom, true);
    assert.equal(graph.rows[0].isHead, true);

    assert.equal(graph.rows[1].col, 0);
    assert.equal(graph.rows[1].hasIncomingTop, true);
    assert.equal(graph.rows[1].hasOutgoingBottom, true);

    assert.equal(graph.rows[2].col, 0);
    assert.equal(graph.rows[2].hasIncomingTop, true);
    assert.equal(graph.rows[2].hasOutgoingBottom, false);
  });

  it('allocates a second lane for a merge commit and merges back to the base', () => {
    // M merges F into B; both M's first parent and F's parent reach B.
    const commits = [
      { hash: 'M', parents: ['A', 'F'], isHead: true },
      { hash: 'F', parents: ['B'], isHead: false },
      { hash: 'A', parents: ['B'], isHead: false },
      { hash: 'B', parents: [], isHead: false },
    ];
    const graph = buildCommitGraph(commits);
    assert.equal(graph.maxCols, 2);

    const [rowM, rowF, rowA, rowB] = graph.rows;
    assert.equal(rowM.col, 0);
    assert.equal(rowM.isMerge, true);
    assert.equal(rowM.outgoingEdges.length, 1);
    assert.deepEqual(
      { fromCol: rowM.outgoingEdges[0].fromCol, toCol: rowM.outgoingEdges[0].toCol },
      { fromCol: 0, toCol: 1 }
    );

    assert.equal(rowF.col, 1);
    assert.equal(rowF.passThrough.length, 1);
    assert.equal(rowF.passThrough[0].col, 0);
    assert.equal(rowF.hasOutgoingBottom, true);

    assert.equal(rowA.col, 0);
    assert.equal(rowA.outgoingEdges.length, 1);
    assert.equal(rowA.outgoingEdges[0].toCol, 1);
    assert.equal(rowA.hasOutgoingBottom, false);

    assert.equal(rowB.col, 1);
    assert.equal(rowB.hasIncomingTop, true);
    assert.equal(rowB.hasOutgoingBottom, false);
  });

  it('converges multiple branch tips onto the same base commit', () => {
    const commits = [
      { hash: 'tip1', parents: ['base'], isHead: true },
      { hash: 'tip2', parents: ['base'], isHead: false },
      { hash: 'base', parents: [], isHead: false },
    ];
    const graph = buildCommitGraph(commits);
    assert.equal(graph.maxCols, 2);
    assert.equal(graph.rows[0].col, 0);
    assert.equal(graph.rows[1].col, 1);
    assert.equal(graph.rows[1].outgoingEdges.length, 1);
    assert.equal(graph.rows[1].outgoingEdges[0].toCol, 0);
    assert.equal(graph.rows[2].col, 0);
    assert.equal(graph.rows[2].hasIncomingTop, true);
  });
});
