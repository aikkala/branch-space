/**
 * Positions for Code Space (see docs/code-space.md): subsystems are clusters, files are bodies inside them, and a
 * file's classes and functions sit on a small spiral around it.
 *
 * The layout is stable: where a file goes is worked out from its path alone (a hash), then nudged to the nearest
 * free spot. Files are placed in path order, so adding or removing a file only moves the few files right next to
 * where it lands, and the same file sits in the same place on every branch. Sizes are rounded to a few steps so a
 * file gaining a function doesn't push its neighbours around. Pure functions: easy to test.
 */

// ---- hashing ----------------------------------------------------------------------------------------------

/** FNV-1a: a small, fast, deterministic hash of a string (unsigned 32-bit). */
export function hash32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // A final mix so that strings differing only in their last letter still spread out.
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h >>> 0;
}
const unit = (s) => hash32(s) / 2 ** 32;
const direction = (s) => {
  const a = unit(s) * Math.PI * 2;
  return [Math.cos(a), Math.sin(a)];
};

// ---- sizes ------------------------------------------------------------------------------------------------

export const SYMBOL_STEP = 11; // distance between neighbouring classes/functions on a file's spiral
export const SYMBOL_START = 13; // where the spiral starts (around the file's own dot)
export const FILE_GAP = 14; // space between two files
export const GROUP_GAP = 110; // space between two clusters
const GROUP_PAD = 30; // space between a cluster's edge and its outermost file
const CENTRE_GRID = 40; // a cluster's middle is rounded to this
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Round `v` up to the next of a few fixed steps (×√2 apart), so small changes in size don't move anything. */
export function roundUp(v, base) {
  let s = base;
  while (s < v) s *= Math.SQRT2;
  return Math.round(s);
}

/** How much room a file takes (its own dot and the spiral of its `n` classes and functions). */
export function fileRadius(n) {
  const raw = Math.sqrt(SYMBOL_START ** 2 + (Math.max(0, n) * SYMBOL_STEP ** 2) / Math.PI) + 6;
  return roundUp(raw, 24);
}

// ---- placing circles without overlaps ---------------------------------------------------------------------

/** A grid of placed circles, to find overlaps quickly. */
class Grid {
  constructor(cell) {
    this.cell = cell;
    this.cells = new Map();
  }
  keys(x, y, r) {
    const c = this.cell;
    const out = [];
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++) {
      for (let j = Math.floor((y - r) / c); j <= Math.floor((y + r) / c); j++) out.push(i * 1048576 + j);
    }
    return out;
  }
  add(circle) {
    for (const k of this.keys(circle.x, circle.y, circle.r)) {
      if (!this.cells.has(k)) this.cells.set(k, []);
      this.cells.get(k).push(circle);
    }
  }
  free(x, y, r, gap) {
    for (const k of this.keys(x, y, r + gap)) {
      for (const c of this.cells.get(k) ?? []) {
        if (Math.hypot(c.x - x, c.y - y) < c.r + r + gap) return false;
      }
    }
    return true;
  }
}

/** The free spot nearest to (sx, sy) for a circle of radius r: tries points on a spiral around the seed. */
function settle(grid, sx, sy, r, gap, step, turn) {
  for (let i = 0; i < 200000; i++) {
    const d = i === 0 ? 0 : step * Math.sqrt(i);
    const a = turn + i * GOLDEN;
    const x = sx + Math.cos(a) * d;
    const y = sy + Math.sin(a) * d;
    if (grid.free(x, y, r, gap)) return { x, y };
  }
  return { x: sx, y: sy };
}

// ---- files inside a cluster -------------------------------------------------------------------------------

/** Whether a node is a ghost: something that is gone, shown when comparing. */
export const isGhost = (n) => n?.change === 'removed';

const folderOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** The folder all of `paths` share ('' when none). */
export function commonFolder(paths) {
  if (!paths.length) return '';
  let parts = folderOf(paths[0]).split('/').filter(Boolean);
  for (const p of paths.slice(1)) {
    const q = folderOf(p).split('/').filter(Boolean);
    let i = 0;
    while (i < parts.length && i < q.length && parts[i] === q[i]) i++;
    parts = parts.slice(0, i);
    if (!parts.length) break;
  }
  return parts.join('/');
}

/**
 * Where each file of one cluster goes, around the cluster's middle (0, 0). `files`: [{ id, path, symbolCount }].
 * Files of the same folder are seeded near each other: each folder level moves the seed a hashed way out from its
 * parent folder's seed. Returns { at: Map id -> { x, y, r }, radius }.
 */
export function placeFiles(files) {
  const ghosts = new Set(files.filter(isGhost).map((f) => f.id));
  // Sizes and the cluster's middle come from the files that are there (all of them in a cluster of only ghosts).
  const basis = files.every(isGhost) ? files : files.filter((f) => !isGhost(f));
  const root = commonFolder(basis.map((f) => f.path));
  // How far apart folders are seeded depends on the cluster's size, rounded to steps so it rarely changes.
  const spread = roundUp(Math.sqrt(Math.max(basis.length, 1)) * 34, 60);
  const grid = new Grid(64);
  const at = new Map();
  let radius = 0;
  const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  // Files that are gone (comparing) go last, into whatever room is left, so they never move the files that are there.
  const present = files.filter((f) => !isGhost(f)).sort(byPath);
  const sorted = [...present, ...files.filter(isGhost).sort(byPath)];
  const seeds = []; // each file's folder seed (of the files that are there)
  const inFolder = new Map();
  for (const f of basis) inFolder.set(folderOf(f.path), (inFolder.get(folderOf(f.path)) ?? 0) + 1);
  const ghostOnly = !present.length;
  for (const f of sorted) {
    const below = folderOf(f.path).slice(root.length).split('/').filter(Boolean);
    let sx = 0;
    let sy = 0;
    let step = spread * 0.55;
    for (let i = 0; i < below.length; i++) {
      const [dx, dy] = direction(`${root}|${below.slice(0, i + 1).join('/')}`);
      sx += dx * step;
      sy += dy * step;
      step *= 0.5;
    }
    if (!isGhost(f) || ghostOnly) seeds.push([sx, sy]);
    // Each file has its own spot in a disk around its folder's seed (sized to the folder, in steps), so a new
    // file only pushes the files whose spots are right next to its own.
    const count = inFolder.get(folderOf(f.path)) ?? 1;
    const disk = count > 1 ? roundUp(Math.sqrt(count) * 60, 40) : 0;
    const [fx, fy] = direction(`file|${f.path}`);
    const off = disk * Math.sqrt(unit(`off|${f.path}`));
    sx += fx * off;
    sy += fy * off;
    const r = fileRadius(f.symbolCount ?? 0);
    const p = settle(grid, sx, sy, r, FILE_GAP, Math.max(8, r * 0.35), unit(`turn|${f.path}`) * Math.PI * 2);
    const c = { x: p.x, y: p.y, r };
    grid.add(c);
    at.set(f.id, c);
  }
  // Centre the cluster on its folders (their seeds, weighted by how many files each has), rounded to a coarse grid:
  // one more file barely moves that point, so the cluster stays put.
  const mx = seeds.length ? Math.round(seeds.reduce((t, p) => t + p[0], 0) / seeds.length / CENTRE_GRID) * CENTRE_GRID : 0;
  const my = seeds.length ? Math.round(seeds.reduce((t, p) => t + p[1], 0) / seeds.length / CENTRE_GRID) * CENTRE_GRID : 0;
  for (const [id, c] of at) {
    c.x -= mx;
    c.y -= my;
    if (ghostOnly || !ghosts.has(id)) radius = Math.max(radius, Math.hypot(c.x, c.y) + c.r);
  }
  return { at, radius: roundUp(radius + GROUP_PAD, 60) };
}

// ---- the whole space --------------------------------------------------------------------------------------

/**
 * Positions for a Code Space model (from the server: { nodes }). Clusters are seeded in a hashed direction from the
 * middle and settled in name order, like files inside them.
 *
 * Returns { groups: Map id -> { x, y, r }, files: Map id -> { x, y, r }, bounds: { minX, minY, maxX, maxY } }.
 * File positions are absolute (cluster position + position inside the cluster).
 */
export function codeSpaceLayout(model) {
  const nodes = model?.nodes ?? [];
  const groupNodes = nodes.filter((n) => n.kind === 'subsystem');
  const filesOf = new Map(groupNodes.map((g) => [g.id, []]));
  for (const n of nodes) if (n.kind === 'file' && filesOf.has(n.parent)) filesOf.get(n.parent).push(n);

  const local = new Map([...filesOf].map(([id, files]) => [id, placeFiles(files)]));
  const grid = new Grid(400);
  const groups = new Map();
  const files = new Map();
  // Clusters with only files that are gone (comparing) go last, so they never push the others.
  const onlyGhosts = (id) => filesOf.get(id).length > 0 && filesOf.get(id).every(isGhost);
  const ids = [...filesOf.keys()].sort((a, b) => onlyGhosts(a) - onlyGhosts(b) || (a < b ? -1 : a > b ? 1 : 0));
  for (const id of ids) {
    const { at, radius } = local.get(id);
    // Seeded a hashed way out from the middle, then pushed straight outwards until it is clear of the clusters
    // placed before it (so a cluster only moves when one in its way changes size).
    const [dx, dy] = direction(`group|${id}`);
    let d = ids.length > 1 ? 200 : 0;
    while (!grid.free(dx * d, dy * d, radius, GROUP_GAP)) d += 25;
    const p = { x: dx * d, y: dy * d };
    const g = { x: p.x, y: p.y, r: radius };
    grid.add(g);
    groups.set(id, g);
    for (const [fid, c] of at) files.set(fid, { x: g.x + c.x, y: g.y + c.y, r: c.r });
  }
  let bounds = { minX: -100, minY: -100, maxX: 100, maxY: 100 };
  if (groups.size) {
    bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const g of groups.values()) {
      bounds.minX = Math.min(bounds.minX, g.x - g.r);
      bounds.minY = Math.min(bounds.minY, g.y - g.r);
      bounds.maxX = Math.max(bounds.maxX, g.x + g.r);
      bounds.maxY = Math.max(bounds.maxY, g.y + g.r);
    }
  }
  return { groups, files, bounds };
}

/**
 * Where a file's classes and functions go: one after another along a spiral around the file, each class followed
 * by its methods (so they stay together). `file`: { id, x, y }; `symbols`: the file's symbol nodes ({ id, kind,
 * name, qualified, parent }). Returns Map id -> { x, y, depth } (depth 0 for the file's own classes and functions,
 * 1 for methods, …), in spiral order.
 */
export function placeSymbols(file, symbols) {
  const kids = new Map();
  for (const s of symbols) {
    if (!kids.has(s.parent)) kids.set(s.parent, []);
    kids.get(s.parent).push(s);
  }
  const byName = (a, b) => (a.qualified < b.qualified ? -1 : a.qualified > b.qualified ? 1 : 0);
  const order = [];
  // Classes and functions that are gone (comparing) go after all the others, so they don't move them.
  const walk = (parent, depth, ghosts) => {
    for (const s of (kids.get(parent) ?? []).sort(byName)) {
      if (isGhost(s) === ghosts) order.push([s, depth]);
      walk(s.id, depth + 1, ghosts);
    }
  };
  walk(file.id, 0, false);
  walk(file.id, 0, true);
  // Symbols whose parent isn't in the list (shouldn't happen): at the end.
  const placed = new Set(order.map(([s]) => s.id));
  for (const s of symbols) if (!placed.has(s.id)) order.push([s, 0]);

  const out = new Map();
  const b = SYMBOL_STEP / (Math.PI * 2);
  let theta = 0;
  const start = unit(`spin|${file.id}`) * Math.PI * 2;
  for (const [s, depth] of order) {
    const r = SYMBOL_START + b * theta;
    out.set(s.id, { x: file.x + Math.cos(start + theta) * r, y: file.y + Math.sin(start + theta) * r, depth });
    theta += SYMBOL_STEP / r;
  }
  return out;
}

// ---- search -----------------------------------------------------------------------------------------------

const KIND_BONUS = { subsystem: 6, file: 4, class: 3, function: 2, method: 1 };

/**
 * Nodes matching `query`: every word must appear in the name, path or description. Names count most (exact, then
 * starting with, then containing), then paths, then descriptions. Returns up to `limit` nodes, best first.
 */
export function searchNodes(nodes, query, limit = 8) {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const found = [];
  for (const n of nodes) {
    const name = String(n.name ?? '').toLowerCase();
    const qualified = String(n.qualified ?? n.name ?? '').toLowerCase();
    const where = String(n.path ?? '').toLowerCase();
    const text = `${n.description ?? ''} ${(n.responsibilities ?? []).join(' ')} ${n.notes ?? ''}`.toLowerCase();
    let score = 0;
    let all = true;
    for (const w of words) {
      let s = 0;
      if (name === w || qualified === w) s = 100;
      else if (name.startsWith(w)) s = 80;
      else if (qualified.includes(w)) s = 60;
      else if (where.includes(w)) s = 35;
      else if (text.includes(w)) s = 20;
      if (!s) {
        all = false;
        break;
      }
      score += s;
    }
    if (all) found.push({ n, score: score + (KIND_BONUS[n.kind] ?? 0) });
  }
  found.sort((a, b) => b.score - a.score || String(a.n.name).length - String(b.n.name).length || String(a.n.id).localeCompare(String(b.n.id)));
  return found.slice(0, limit).map((f) => f.n);
}

// ---- camera -----------------------------------------------------------------------------------------------

export const MIN_K = 0.03;
export const MAX_K = 14;
export const clampK = (k) => Math.min(MAX_K, Math.max(MIN_K, k));

/**
 * The view ({ x, y, k }: screen = world × k + (x, y)) that shows world box `b` inside a screen area
 * { left, top, width, height }.
 */
export function fitView(b, area, maxK = 2.5) {
  const w = Math.max(b.maxX - b.minX, 1);
  const h = Math.max(b.maxY - b.minY, 1);
  const k = clampK(Math.min(maxK, (area.width * 0.9) / w, (area.height * 0.9) / h));
  return {
    k,
    x: area.left + area.width / 2 - ((b.minX + b.maxX) / 2) * k,
    y: area.top + area.height / 2 - ((b.minY + b.maxY) / 2) * k,
  };
}

/** The view centred on world point (cx, cy) at zoom k, in screen area `area`. */
export function viewAt(cx, cy, k, area) {
  return { k, x: area.left + area.width / 2 - cx * k, y: area.top + area.height / 2 - cy * k };
}

/**
 * The view at time t (0…1) of a flight from view `a` to view `b`: the camera glides between the two middles and
 * pulls back a little on the way when they are far apart, so you see where you are going.
 */
export function flightView(a, b, t, area) {
  const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  const mid = (v) => ({ x: (area.left + area.width / 2 - v.x) / v.k, y: (area.top + area.height / 2 - v.y) / v.k });
  const ca = mid(a);
  const cb = mid(b);
  const dist = Math.hypot(cb.x - ca.x, cb.y - ca.y);
  const kMin = Math.min(a.k, b.k);
  // Pull back when the distance is bigger than the screen at the smaller zoom.
  const dip = Math.min(2.2, Math.max(0, Math.log((dist * kMin) / Math.max(area.width, 1) + 1)));
  const logK = Math.log(a.k) + (Math.log(b.k) - Math.log(a.k)) * e - dip * Math.sin(Math.PI * e);
  const k = Math.exp(logK);
  return viewAt(ca.x + (cb.x - ca.x) * e, ca.y + (cb.y - ca.y) * e, k, area);
}
