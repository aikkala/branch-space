/**
 * Code Space's focus view (see docs/code-space.md, "The view"): one thing in the middle, what it uses on the right,
 * what uses it on the left, one or two steps out. This file works out what goes where; `CodeFocus.jsx` draws it.
 * Pure functions, so they can be tested.
 *
 * Connections come from the model's `uses` / `usedBy`: imports between files, and calls between classes and
 * functions where the model works them out (files with `callLinks`: JavaScript/TypeScript and Python). In other
 * files a class or function borrows its file's connections.
 */

export const isSymbolKind = (kind) => kind === 'class' || kind === 'function' || kind === 'method';

/** Whether the model links classes and functions to each other (and not only files). */
export function hasSymbolLinks(nodes) {
  for (const n of nodes) if (isSymbolKind(n.kind) && (n.uses?.length || n.usedBy?.length)) return true;
  return false;
}

/**
 * The connections of `node`: { uses, usedBy, viaFile }. `viaFile` is the file node whose connections stand in for a
 * class's or function's own, otherwise null: when its file says whether its calls are worked out (`callLinks`), that
 * decides; otherwise (older models) whether the model links any classes and functions at all (`symbolLinks`).
 */
export function linksOf(node, byId, symbolLinks) {
  if (!node) return { uses: [], usedBy: [], viaFile: null };
  if (isSymbolKind(node.kind)) {
    const file = byId.get(node.path);
    if (!(file?.callLinks ?? symbolLinks)) return { uses: file?.uses ?? [], usedBy: file?.usedBy ?? [], viaFile: file ?? null };
  }
  return { uses: node.uses ?? [], usedBy: node.usedBy ?? [], viaFile: null };
}

export const FOCUS_MAX = 12; // boxes in one column; the rest are summed up in an "and N more" box

const nameOf = (byId, id) => String(byId.get(id)?.qualified ?? byId.get(id)?.name ?? id);

/**
 * What the focus view on `centreId` shows. `depth`: 1 or 2 steps out. Columns are numbered from -depth (what uses
 * the things that use it) through 0 (the centre) to +depth (what the things it uses use in turn).
 *
 * Returns null when the centre isn't in the model, otherwise { centre, viaFile, columns, edges }:
 * - columns: Map column -> { ids: shown, more: left out (past FOCUS_MAX) };
 * - edges: [{ from, to, a, b }]: `from` uses `to`; a is the box on the left, b the one on the right (they are always
 *   in neighbouring columns). Two things that use each other give two edges.
 * A thing shows up once: nearest the centre, on the right if it both uses and is used.
 */
export function focusGraph(centreId, byId, { depth = 1, symbolLinks = false, max = FOCUS_MAX } = {}) {
  const centre = byId.get(centreId);
  if (!centre) return null;
  const steps = depth >= 2 ? 2 : 1;
  const links = (id) => linksOf(byId.get(id), byId, symbolLinks);
  const placed = new Map([[centreId, 0]]);
  const columns = new Map([[0, { ids: [centreId], more: [] }]]);
  const viaFile = links(centreId).viaFile;
  // The centre's own file isn't a neighbour of it.
  const skip = (id) => !byId.has(id) || placed.has(id) || (viaFile && id === viaFile.id);

  let rightPrev = [centreId];
  let leftPrev = [centreId];
  for (let step = 1; step <= steps; step++) {
    const pick = (prev, side) => {
      const found = new Map(); // id -> rows of the boxes in the previous column it connects to
      prev.forEach((p, row) => {
        for (const id of side === 'right' ? links(p).uses : links(p).usedBy) {
          if (skip(id)) continue;
          if (!found.has(id)) found.set(id, []);
          found.get(id).push(row);
        }
      });
      return found;
    };
    const right = pick(rightPrev, 'right');
    const left = pick(leftPrev, 'left');
    for (const id of right.keys()) left.delete(id);
    const order = (found) => [...found.keys()].sort((x, y) => {
      // Step 1 by name; further out, next to what they connect to (fewer crossing lines).
      if (step > 1) {
        const mean = (rows) => rows.reduce((t, r) => t + r, 0) / rows.length;
        const d = mean(found.get(x)) - mean(found.get(y));
        if (d) return d;
      }
      return nameOf(byId, x).localeCompare(nameOf(byId, y)) || x.localeCompare(y);
    });
    const r = order(right);
    const l = order(left);
    columns.set(step, { ids: r.slice(0, max), more: r.slice(max) });
    columns.set(-step, { ids: l.slice(0, max), more: l.slice(max) });
    for (const id of r) placed.set(id, step);
    for (const id of l) placed.set(id, -step);
    rightPrev = columns.get(step).ids;
    leftPrev = columns.get(-step).ids;
  }

  // Lines between boxes in neighbouring columns.
  const shown = new Map();
  for (const [col, c] of columns) for (const id of c.ids) shown.set(id, col);
  const edges = [];
  for (const [id, col] of shown) {
    for (const to of links(id).uses) {
      const toCol = shown.get(to);
      if (toCol === undefined || Math.abs(toCol - col) !== 1) continue;
      edges.push({ from: id, to, a: col < toCol ? id : to, b: col < toCol ? to : id });
    }
  }
  return { centre, viaFile, columns, edges };
}

export const FOCUS_BOX = { w: 230, h: 84, colGap: 110, rowGap: 16, pad: 24, head: 34 };

/**
 * Where the boxes of `graph` (from focusGraph) go, in a picture of its own: columns left to right, each column's
 * boxes stacked and centred on the middle. Returns { boxes: [{ id, col, x, y }], more: [{ col, ids, x, y }],
 * heads: [{ col, x }], width, height } (x, y: a box's top-left corner).
 */
export function focusLayout(graph, box = FOCUS_BOX) {
  const cols = [...graph.columns.keys()].sort((a, b) => a - b);
  const first = cols[0];
  const rowsOf = (c) => c.ids.length + (c.more.length ? 1 : 0);
  const rows = Math.max(1, ...[...graph.columns.values()].map(rowsOf));
  const pitch = box.h + box.rowGap;
  const inner = rows * pitch - box.rowGap;
  const width = box.pad * 2 + cols.length * box.w + (cols.length - 1) * box.colGap;
  const height = box.pad * 2 + box.head + inner;
  const boxes = [];
  const more = [];
  const heads = [];
  for (const col of cols) {
    const c = graph.columns.get(col);
    const x = box.pad + (col - first) * (box.w + box.colGap);
    const top = box.pad + box.head + (inner - (rowsOf(c) * pitch - box.rowGap)) / 2;
    heads.push({ col, x });
    c.ids.forEach((id, i) => boxes.push({ id, col, x, y: top + i * pitch }));
    if (c.more.length) more.push({ col, ids: c.more, x, y: top + c.ids.length * pitch });
  }
  return { boxes, more, heads, width, height };
}

/** A soft S-curve from the right side of box a to the left side of box b (both { x, y } top-left corners). */
export function focusCurve(a, b, box = FOCUS_BOX) {
  const x1 = a.x + box.w;
  const y1 = a.y + box.h / 2;
  const x2 = b.x;
  const y2 = b.y + box.h / 2;
  const d = (x2 - x1) * 0.5;
  return `M${x1},${y1} C${x1 + d},${y1} ${x2 - d},${y2} ${x2},${y2}`;
}

/** The heading above a column, in plain words. */
export function columnHeading(col) {
  return { '-2': 'Uses those', '-1': 'Uses this', 0: '', 1: 'This uses', 2: 'Those use' }[col] ?? '';
}
