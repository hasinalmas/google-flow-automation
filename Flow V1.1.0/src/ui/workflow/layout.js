/**
 * Layered topological auto-arrange layout for Flow V1 workflow nodes.
 */

export function arrangeWorkflowNodes(nodes, edges, getDimensions) {
  if (!nodes || nodes.length === 0) return new Map();

  const nodeIds = new Set(nodes.map((n) => n.id));
  const incoming = new Map(nodes.map((n) => [n.id, []]));
  const outgoing = new Map(nodes.map((n) => [n.id, []]));

  for (const e of edges) {
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target) || e.source === e.target) continue;
    incoming.get(e.target).push(e.source);
    outgoing.get(e.source).push(e.target);
  }

  // Compute longest-path layer (column) for each node
  const layer = new Map();
  const inDegree = new Map(nodes.map((n) => [n.id, incoming.get(n.id).length]));
  const queue = nodes.filter((n) => inDegree.get(n.id) === 0).map((n) => n.id);
  for (const id of queue) layer.set(id, 0);

  const visited = new Set();
  while (queue.length > 0) {
    const id = queue.shift();
    visited.add(id);
    const curLayer = layer.get(id) ?? 0;
    for (const nextId of outgoing.get(id)) {
      layer.set(nextId, Math.max(layer.get(nextId) ?? 0, curLayer + 1));
      inDegree.set(nextId, inDegree.get(nextId) - 1);
      if (inDegree.get(nextId) === 0) queue.push(nextId);
    }
  }

  // Fallback for any nodes in cycles
  for (const n of nodes) {
    if (!visited.has(n.id)) layer.set(n.id, 0);
  }

  const columns = new Map();
  for (const n of nodes) {
    const col = layer.get(n.id) ?? 0;
    if (!columns.has(col)) columns.set(col, []);
    columns.get(col).push(n);
  }

  const sortedCols = Array.from(columns.keys()).sort((a, b) => a - b);
  const positions = new Map();
  const colGap = 110;
  const rowGap = 44;

  let curX = 60;
  for (const col of sortedCols) {
    const colNodes = columns.get(col);
    // Order by average Y of incoming neighbors (or existing Y) to minimize wire crossings
    colNodes.sort((a, b) => {
      const avgY = (node) => {
        const srcs = incoming.get(node.id).map((id) => positions.get(id)?.y).filter((v) => v !== undefined);
        if (srcs.length > 0) return srcs.reduce((s, v) => s + v, 0) / srcs.length;
        return node.position.y;
      };
      return avgY(a) - avgY(b) || a.position.x - b.position.x;
    });

    let maxWidth = 0;
    let curY = 60;
    for (const node of colNodes) {
      const dim = getDimensions(node);
      positions.set(node.id, { x: Math.round(curX), y: Math.round(curY) });
      curY += dim.height + rowGap;
      maxWidth = Math.max(maxWidth, dim.width);
    }
    curX += maxWidth + colGap;
  }

  return positions;
}
