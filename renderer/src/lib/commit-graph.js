export const GRAPH_LANE_COLORS = [
  '#2563EB', // blue
  '#D97706', // amber
  '#16A34A', // green
  '#DC2626', // red
  '#7C3AED', // violet
  '#0891B2', // cyan
];

/**
 * Compute deterministic lane topology for a list of Git commits
 * ordered with `--topo-order`.
 *
 * Each row describes vertical pass-through rails, incoming merge curves
 * (from top edge into the commit node), and outgoing branch/merge curves
 * (from the commit node to the bottom edge).
 */
export function buildCommitGraph(commits = []) {
  if (!Array.isArray(commits) || commits.length === 0) {
    return { rows: [], maxCols: 0 };
  }

  const lanes = [];
  const laneColorIds = [];
  let nextColorId = 0;
  let maxCols = 1;
  const rows = [];

  const allocLane = (hash) => {
    let idx = lanes.indexOf(null);
    if (idx === -1) {
      idx = lanes.length;
      lanes.push(hash);
      laneColorIds.push(nextColorId % GRAPH_LANE_COLORS.length);
    } else {
      lanes[idx] = hash;
      laneColorIds[idx] = nextColorId % GRAPH_LANE_COLORS.length;
    }
    nextColorId += 1;
    return idx;
  };

  for (const commit of commits) {
    const hash = commit?.hash;
    const parents = Array.isArray(commit?.parents) ? commit.parents.filter(Boolean) : [];
    const incomingMerges = [];
    const outgoingEdges = [];
    const passThrough = [];

    let col = lanes.indexOf(hash);
    let hasIncomingTop = false;

    if (col === -1) {
      col = allocLane(hash);
    } else {
      hasIncomingTop = true;
    }

    const nodeColorIndex = laneColorIds[col] ?? 0;

    // Inspect all other active lanes before mutating for parents
    for (let l = 0; l < lanes.length; l += 1) {
      if (l === col || lanes[l] === null) continue;
      if (lanes[l] === hash) {
        incomingMerges.push({
          fromCol: l,
          toCol: col,
          colorIndex: laneColorIds[l] ?? 0,
        });
        lanes[l] = null;
      } else {
        passThrough.push({
          col: l,
          colorIndex: laneColorIds[l] ?? 0,
        });
      }
    }

    const colsInRow = [col];
    for (const edge of incomingMerges) colsInRow.push(edge.fromCol, edge.toCol);
    for (const lane of passThrough) colsInRow.push(lane.col);

    let hasOutgoingBottom = false;

    if (parents.length === 0) {
      lanes[col] = null;
    } else {
      const firstParent = parents[0];
      const existingFirst = lanes.indexOf(firstParent);
      if (existingFirst >= 0 && existingFirst !== col) {
        lanes[col] = null;
        outgoingEdges.push({
          fromCol: col,
          toCol: existingFirst,
          colorIndex: nodeColorIndex,
        });
        colsInRow.push(existingFirst);
      } else {
        lanes[col] = firstParent;
        hasOutgoingBottom = true;
      }

      for (let i = 1; i < parents.length; i += 1) {
        const parentHash = parents[i];
        const existingIdx = lanes.indexOf(parentHash);
        if (existingIdx >= 0) {
          outgoingEdges.push({
            fromCol: col,
            toCol: existingIdx,
            colorIndex: laneColorIds[existingIdx] ?? 0,
          });
          colsInRow.push(existingIdx);
        } else {
          const newCol = allocLane(parentHash);
          outgoingEdges.push({
            fromCol: col,
            toCol: newCol,
            colorIndex: laneColorIds[newCol] ?? 0,
          });
          colsInRow.push(newCol);
        }
      }
    }

    // Track row width before trimming trailing null slots
    const rowMaxCol = colsInRow.reduce((max, val) => (val > max ? val : max), 0);
    if (rowMaxCol + 1 > maxCols) {
      maxCols = rowMaxCol + 1;
    }

    // Trim trailing empty lanes to keep subsequent rows compact
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
      laneColorIds.pop();
    }

    rows.push({
      hash,
      col,
      colorIndex: nodeColorIndex,
      isMerge: parents.length > 1,
      isHead: Boolean(commit?.isHead),
      hasIncomingTop,
      hasOutgoingBottom,
      passThrough,
      incomingMerges,
      outgoingEdges,
    });
  }

  return { rows, maxCols };
}
