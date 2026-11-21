/**
 * Positions for the code map's diagram: one box per changed file, arrows from a file to the files it uses.
 *
 * Files that are connected (one uses another) are put in columns: a file sits one column to the right of the
 * right-most file that uses it, so arrows mostly point right ("uses →"). Files connected to no other changed file
 * are laid out in rows underneath, grouped by folder. Pure function: easy to test.
 */

export const NODE_W = 196;
export const NODE_H = 46;
export const COL_GAP = 64;
export const ROW_GAP = 12;
export const PAD = 12;
export const MAX_NODES = 40;
const LOOSE_PER_ROW = 4;
const SECTION_GAP = 34;

const basename = (p) => p.slice(p.lastIndexOf('/') + 1);

/**
 * `files` from the code map ({ path, folder, imports, usedBy, added, removed, … }).
 * Returns { nodes: [{ file, x, y, w, h }], edges: [{ from, to, d }], width, height, looseTop, hidden }.
 * `hidden` is how many files were left out (only the MAX_NODES biggest changes are drawn).
 */
export function codeMapLayout(files, { maxNodes = MAX_NODES } = {}) {
  const ranked = [...files].sort((a, b) => b.added + b.removed - (a.added + a.removed));
  const shown = new Set(ranked.slice(0, maxNodes).map((f) => f.path));
  const list = files.filter((f) => shown.has(f.path));
  const byPath = new Map(list.map((f) => [f.path, f]));
  const uses = (f) => (f.imports ?? []).filter((p) => byPath.has(p) && p !== f.path);
  const users = (f) => (f.usedBy ?? []).filter((p) => byPath.has(p) && p !== f.path);

  const connected = list.filter((f) => uses(f).length || users(f).length);
  const loose = list.filter((f) => !uses(f).length && !users(f).length);

  // Column = longest chain of users above a file (cycles are cut by not revisiting a file on the current path).
  const depth = new Map();
  const depthOf = (f, path = new Set()) => {
    if (depth.has(f.path)) return depth.get(f.path);
    if (path.has(f.path)) return 0;
    path.add(f.path);
    let d = 0;
    for (const u of users(f)) d = Math.max(d, depthOf(byPath.get(u), path) + 1);
    path.delete(f.path);
    depth.set(f.path, d);
    return d;
  };
  for (const f of connected) depthOf(f);

  const columns = [];
  for (const f of connected) (columns[depth.get(f.path)] ??= []).push(f);
  const order = (a, b) => a.folder.localeCompare(b.folder) || basename(a.path).localeCompare(basename(b.path));
  const nodes = [];
  let height = PAD;
  columns.forEach((col = [], c) => {
    col.sort(order).forEach((f, r) => {
      nodes.push({ file: f, x: PAD + c * (NODE_W + COL_GAP), y: PAD + r * (NODE_H + ROW_GAP), w: NODE_W, h: NODE_H });
    });
    height = Math.max(height, PAD + col.length * (NODE_H + ROW_GAP));
  });
  let width = PAD + Math.max(columns.length, connected.length ? 1 : 0) * (NODE_W + COL_GAP) - (columns.length ? COL_GAP : 0);

  // Files on their own: rows underneath.
  const looseTop = connected.length ? height - ROW_GAP + SECTION_GAP : PAD;
  loose.sort(order).forEach((f, i) => {
    const c = i % LOOSE_PER_ROW;
    const r = Math.floor(i / LOOSE_PER_ROW);
    nodes.push({ file: f, x: PAD + c * (NODE_W + ROW_GAP * 2), y: looseTop + r * (NODE_H + ROW_GAP), w: NODE_W, h: NODE_H, loose: true });
  });
  if (loose.length) {
    width = Math.max(width, PAD + Math.min(loose.length, LOOSE_PER_ROW) * (NODE_W + ROW_GAP * 2) - ROW_GAP * 2);
    height = looseTop + Math.ceil(loose.length / LOOSE_PER_ROW) * (NODE_H + ROW_GAP) - ROW_GAP;
  } else {
    height -= ROW_GAP;
  }

  const at = new Map(nodes.map((n) => [n.file.path, n]));
  const edges = [];
  for (const f of connected) {
    for (const p of uses(f)) {
      const a = at.get(f.path);
      const b = at.get(p);
      if (!a || !b) continue;
      edges.push({ from: f.path, to: p, d: edgePath(a, b) });
    }
  }
  return { nodes, edges, width: width + PAD, height: height + PAD, looseTop: loose.length && connected.length ? looseTop : null, hidden: files.length - list.length };
}

/** A curve from the right side of box `a` to the left side of box `b` (looping round when b isn't to the right). */
export function edgePath(a, b) {
  const x1 = a.x + a.w;
  const y1 = a.y + a.h / 2;
  const x2 = b.x;
  const y2 = b.y + b.h / 2;
  if (x2 > x1) {
    const mid = (x2 - x1) / 2;
    return `M${x1},${y1} C${x1 + mid},${y1} ${x2 - mid},${y2} ${x2},${y2}`;
  }
  // Same column or to the left: leave to the right, come back round into b's left side.
  const out = 28;
  return `M${x1},${y1} C${x1 + out},${y1} ${x1 + out},${(y1 + y2) / 2} ${(x1 + x2) / 2},${(y1 + y2) / 2} S${x2 - out},${y2} ${x2},${y2}`;
}
