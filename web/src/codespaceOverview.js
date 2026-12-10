/**
 * Code Space's overview (see docs/code-space.md): how the project is put together. Its parts (the subsystems of
 * .branch-space/system.yaml, or a group per folder) are boxes in rows: parts that use others higher up, the parts
 * they rely on lower down. Kept apart from the page so it can be tested.
 *
 * The rows are worked out from the links between parts. Parts that use each other in a loop can't all sit above one
 * another, so a few links are taken as going "against the flow" (the lighter ones, see overviewRows) and drawn as
 * dashed arrows pointing up.
 */
import { isSymbolKind } from './codespaceFocus.js';

/**
 * The parts and the links between them, from Code Space's nodes. `calls`: also count calls between classes and
 * functions (when the model works them out and sent them all).
 *
 * Returns { parts: [{ id, node, files, changed }], edges: [{ from, to, files, calls, weight }] }: `files` how many
 * files the part has (and, per link, how often a file in one part uses a file in the other), `changed` how many of
 * its files have changes (comparing), `calls` how many calls go from its classes and functions into the other's.
 */
export function overviewGraph(nodes, { calls = true } = {}) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parts = new Map();
  for (const n of nodes) {
    if (n.kind === 'subsystem') parts.set(n.id, { id: n.id, node: n, files: 0, changed: 0, any: false });
  }
  for (const n of nodes) {
    if (n.kind !== 'file') continue;
    const p = parts.get(n.parent);
    if (!p) continue;
    p.any = true;
    if (n.change !== 'removed') p.files++;
    if (n.change || n.changedInside || n.descriptionChanged) p.changed++;
  }
  const edges = new Map();
  const count = (fromPart, toPart, what) => {
    if (!fromPart || !toPart || fromPart === toPart || !parts.has(fromPart) || !parts.has(toPart)) return;
    const key = `${fromPart}>${toPart}`;
    if (!edges.has(key)) edges.set(key, { from: fromPart, to: toPart, files: 0, calls: 0, weight: 0 });
    const e = edges.get(key);
    e[what]++;
    e.weight++;
  };
  for (const n of nodes) {
    if (n.change === 'removed') continue;
    if (n.kind === 'file') {
      for (const to of n.uses ?? []) count(n.parent, byId.get(to)?.parent, 'files');
    } else if (calls && isSymbolKind(n.kind)) {
      const from = byId.get(n.path)?.parent;
      for (const to of n.uses ?? []) count(from, byId.get(String(to).split('#')[0])?.parent, 'calls');
    }
  }
  return {
    parts: [...parts.values()].filter((p) => p.any).map(({ any, ...p }) => p), // eslint-disable-line no-unused-vars
    edges: [...edges.values()].filter((e) => parts.get(e.from).any && parts.get(e.to).any),
  };
}

/**
 * Rows of parts, top first: a part sits above every part it uses. Loops are broken by taking the lighter links as
 * going against the flow (a weighted greedy ordering: parts that mostly use others come first, parts that are mostly
 * used come last), so the heavier direction decides which part is higher.
 *
 * Returns { rows: [[id…]…], back: Set of `${from}>${to}` for the links that go against the flow (up, or sideways). }
 */
export function overviewRows(ids, edges) {
  const alive = new Set(ids);
  const out = new Map(ids.map((id) => [id, new Map()]));
  const inn = new Map(ids.map((id) => [id, new Map()]));
  for (const e of edges) {
    if (!alive.has(e.from) || !alive.has(e.to) || e.from === e.to) continue;
    out.get(e.from).set(e.to, e.weight);
    inn.get(e.to).set(e.from, e.weight);
  }
  const sum = (m) => {
    let s = 0;
    for (const [id, w] of m) if (alive.has(id)) s += w;
    return s;
  };
  const has = (m) => [...m.keys()].some((id) => alive.has(id));
  const stable = [...ids].sort(); // ties go by name, so the picture doesn't jump about
  // Parts linked to nothing at all go at the very bottom.
  const lonely = ids.filter((id) => !out.get(id).size && !inn.get(id).size);
  for (const id of lonely) alive.delete(id);
  const head = [];
  const tail = [];
  while (alive.size) {
    let progress = true;
    while (progress) {
      progress = false;
      for (const id of stable) {
        if (!alive.has(id)) continue;
        if (!has(out.get(id))) { // uses nothing that is left: as low as it goes
          tail.unshift(id);
          alive.delete(id);
          progress = true;
        } else if (!has(inn.get(id)) && has(out.get(id))) { // only uses: as high as it goes
          head.push(id);
          alive.delete(id);
          progress = true;
        }
      }
    }
    if (!alive.size) break;
    // Left: loops. Take the part that most uses rather than is used.
    let best = null;
    let bestScore = -Infinity;
    for (const id of stable) {
      if (!alive.has(id)) continue;
      const score = sum(out.get(id)) - sum(inn.get(id));
      if (score > bestScore) {
        best = id;
        bestScore = score;
      }
    }
    if (best) {
      head.push(best);
      alive.delete(best);
    }
  }
  const order = [...head, ...tail, ...lonely];
  const at = new Map(order.map((id, i) => [id, i]));
  const back = new Set();
  // How high each part sits: one above the highest part it uses (along the flow); parts that use nothing at the bottom.
  const height = new Map();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    let h = 0;
    for (const to of out.get(id).keys()) {
      if (at.get(to) > i) h = Math.max(h, height.get(to) + 1);
      else back.add(`${id}>${to}`);
    }
    height.set(id, h);
  }
  const top = Math.max(0, ...height.values());
  const rows = Array.from({ length: top + 1 }, () => []);
  for (const id of order) rows[top - height.get(id)].push(id);
  return { rows: orderRows(rows.filter((r) => r.length), edges), back };
}

/** Orders each row so linked parts sit near each other (a few sweeps of averaging the neighbours' places). */
function orderRows(rows, edges) {
  const pos = new Map();
  const place = () => rows.forEach((r) => r.forEach((id, i) => pos.set(id, (i + 0.5) / r.length)));
  place();
  const near = new Map();
  for (const e of edges) {
    if (!pos.has(e.from) || !pos.has(e.to)) continue;
    if (!near.has(e.from)) near.set(e.from, []);
    if (!near.has(e.to)) near.set(e.to, []);
    near.get(e.from).push([e.to, e.weight]);
    near.get(e.to).push([e.from, e.weight]);
  }
  for (let sweep = 0; sweep < 6; sweep++) {
    const list = sweep % 2 ? [...rows].reverse() : rows;
    for (const r of list) {
      const want = new Map(r.map((id) => {
        const ns = (near.get(id) ?? []).filter(([o]) => !r.includes(o));
        const total = ns.reduce((s, [, w]) => s + w, 0);
        return [id, total ? ns.reduce((s, [o, w]) => s + pos.get(o) * w, 0) / total : pos.get(id)];
      }));
      r.sort((a, b) => want.get(a) - want.get(b) || pos.get(a) - pos.get(b));
      r.forEach((id, i) => pos.set(id, (i + 0.5) / r.length));
    }
  }
  return rows;
}

export const OVERVIEW_BOX = { w: 230, h: 108, gapX: 44, gapY: 76, pad: 28 };

// The room kept free at the bottom of the screen for the hint there ("Each box is a part of the project…"), so the
// overview's lowest boxes are never hidden behind it. The hint sits 24px up and is one or two lines tall.
export const HINT_ROOM = 84;
const OVERVIEW_TOP = 150; // on narrow screens, the overview starts below the box that explains it…
const OVERVIEW_LEFT = 400; // …on wide ones, beside it
const PHONE_GAP = 8; // on a phone, just a little room under the bar and at the bottom

/**
 * Where the overview goes on screen, given the room below the top bar (`a`: { left, top, width, height }): beside
 * the box that explains it on wide screens, below it on narrow ones, and always above the hint at the bottom. On a
 * phone (`phone`) that box is folded into the bar's "Key & summary" button and the hint is hidden, so the overview
 * fills everything under the bar.
 */
export function overviewArea(a, { phone = false } = {}) {
  if (phone) return { ...a, top: a.top + PHONE_GAP, height: Math.max(a.height - 2 * PHONE_GAP, 100) };
  const room = (top) => Math.max(a.height - top - HINT_ROOM, 100);
  return a.width > 1100
    ? { ...a, left: OVERVIEW_LEFT, width: a.width - OVERVIEW_LEFT, top: a.top + 8, height: room(8) }
    : { ...a, top: a.top + OVERVIEW_TOP, height: room(OVERVIEW_TOP) };
}

/**
 * Where each box and arrow goes: rows centred under each other. Arrows leave the bottom of the part that uses and
 * arrive at the top of the part used (spread along the edge, so they don't all meet in one point); against the flow
 * they go from the top of the lower box to the bottom of the upper one, and within a row they arc above it.
 *
 * Returns { boxes: [{ id, x, y, row }], lines: [{ key, from, to, back, d, mid: { x, y } }], width, height }.
 */
export function overviewLayout(rows, edges, back = new Set(), box = OVERVIEW_BOX) {
  const widest = Math.max(1, ...rows.map((r) => r.length));
  const width = widest * box.w + (widest - 1) * box.gapX + box.pad * 2;
  const height = rows.length * box.h + Math.max(0, rows.length - 1) * box.gapY + box.pad * 2;
  const boxes = [];
  const at = new Map();
  rows.forEach((r, row) => {
    const rowW = r.length * box.w + (r.length - 1) * box.gapX;
    const x0 = (width - rowW) / 2;
    r.forEach((id, i) => {
      const b = { id, row, x: x0 + i * (box.w + box.gapX), y: box.pad + row * (box.h + box.gapY) };
      boxes.push(b);
      at.set(id, b);
    });
  });
  const cx = (b) => b.x + box.w / 2;
  // Each arrow's two ends: which side of which box, and where the other end is (to sort them along the side).
  const ends = new Map(); // `${id}:top|bottom` -> [{ key, end: 'a'|'b', other }]
  const lines = [];
  for (const e of edges) {
    const a = at.get(e.from);
    const b = at.get(e.to);
    if (!a || !b) continue;
    const key = `${e.from}>${e.to}`;
    const up = b.row < a.row;
    const sideA = a.row === b.row || up ? 'top' : 'bottom';
    const sideB = a.row === b.row || !up ? 'top' : 'bottom';
    for (const [id, side, end, other] of [[e.from, sideA, 'a', cx(b)], [e.to, sideB, 'b', cx(a)]]) {
      const k = `${id}:${side}`;
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k).push({ key, end, other });
    }
    lines.push({ key, from: e.from, to: e.to, back: back.has(key) || a.row >= b.row, sideA, sideB });
  }
  const point = new Map(); // `${key}:a|b` -> { x, y }
  for (const [k, list] of ends) {
    const [id, side] = k.split(/:(?=top$|bottom$)/);
    const b = at.get(id);
    list.sort((p, q) => p.other - q.other);
    const step = Math.min(22, (box.w * 0.7) / Math.max(1, list.length));
    list.forEach((p, i) => point.set(`${p.key}:${p.end}`, {
      x: cx(b) + (i - (list.length - 1) / 2) * step,
      y: side === 'top' ? b.y : b.y + box.h,
    }));
  }
  for (const l of lines) {
    const a = point.get(`${l.key}:a`);
    const b = point.get(`${l.key}:b`);
    let d;
    let mid;
    if (l.sideA === 'top' && l.sideB === 'top') {
      const lift = Math.min(box.gapY * 0.7, 30 + Math.abs(b.x - a.x) * 0.12);
      d = `M${a.x},${a.y} C${a.x},${a.y - lift} ${b.x},${b.y - lift} ${b.x},${b.y}`;
      mid = { x: (a.x + b.x) / 2, y: a.y - lift * 0.75 };
    } else {
      const bend = (b.y - a.y) * 0.5;
      d = `M${a.x},${a.y} C${a.x},${a.y + bend} ${b.x},${b.y - bend} ${b.x},${b.y}`;
      mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
    delete l.sideA;
    delete l.sideB;
    Object.assign(l, { d, mid });
  }
  return { boxes, lines, width, height };
}

/** How thick an arrow is: from thin (one link) to thick (the most linked pair of parts). */
export function lineWidth(weight, maxWeight) {
  if (!(weight > 0) || !(maxWeight > 0)) return 1.2;
  return 1.2 + 7 * Math.sqrt(Math.min(1, weight / maxWeight));
}

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** What an arrow stands for, in plain words: "12 links from Web page to Server", and what they are. */
export function edgeText(e, nameOf, { back = false, mutual = false } = {}) {
  const lines = [`${plural(e.weight, 'link', 'links')} from ${nameOf(e.from)} to ${nameOf(e.to)}`];
  const what = [];
  if (e.files) what.push(`${plural(e.files, 'time a file uses a file', 'times a file uses a file')} there`);
  if (e.calls) what.push(`${plural(e.calls, 'call', 'calls')} from its classes and functions to ones there`);
  if (what.length) lines.push(what.join(', '));
  if (mutual) lines.push(`${nameOf(e.to)} also uses ${nameOf(e.from)}: the two depend on each other.`);
  if (back) lines.push('This goes against the usual direction (from higher parts down), so it is dashed.');
  return lines.join('\n');
}

/** What a box stands for, in plain words: its files, what it uses and what uses it (heaviest first). */
export function partText(part, edges, nameOf, { comparing = false } = {}) {
  const uses = edges.filter((e) => e.from === part.id).sort((a, b) => b.weight - a.weight);
  const usedBy = edges.filter((e) => e.to === part.id).sort((a, b) => b.weight - a.weight);
  const list = (es, end) => es.map((e) => `${nameOf(e[end])} (${plural(e.weight, 'link', 'links')})`).join(', ');
  const lines = [`${nameOf(part.id)}: ${plural(part.files, 'file', 'files')}`];
  if (comparing) lines.push(part.changed ? `${plural(part.changed, 'file has', 'files have')} changes` : 'No changes here');
  lines.push(uses.length ? `Uses ${list(uses, 'to')}` : 'Uses no other part');
  lines.push(usedBy.length ? `Used by ${list(usedBy, 'from')}` : 'No other part uses it');
  lines.push('Click to fly into it in the space.');
  return lines.join('\n');
}

// ---- zooming and moving the overview ------------------------------------------------------------------------------

const FIT_MARGIN = 12; // room around the picture when it is fitted to the screen
const FIT_MIN = 0.72; // fitting never shrinks it more than this (still readable); wider than the room, it starts at its middle
/** How far the overview zooms in, and at least how far out (further when the whole picture needs it to fit). */
export const OVERVIEW_ZOOM = { min: 0.5, max: 3 };
/** A press that moves less than this many pixels is a tap (or click), not a drag. */
export const TAP_SLOP = 6;
const IN_SIGHT = 80; // at least this much of the picture stays on screen, however far it is dragged
const DOUBLE_TAP = { ms: 350, px: 30 };

/**
 * The overview fitted to its room (`area`: { width, height }): the picture (`lay`: { width, height }) shrunk to fit
 * but never below FIT_MIN, and centred; when it is taller than the room it starts at its top. Returns the view
 * { x, y, k }: the picture's top left corner on screen, in the room's pixels, and its scale.
 */
export function overviewFit(lay, area) {
  const k = Math.max(FIT_MIN, Math.min(1, (area.width - 2 * FIT_MARGIN) / lay.width, (area.height - 2 * FIT_MARGIN) / lay.height));
  const w = lay.width * k;
  const h = lay.height * k;
  return { k, x: (area.width - w) / 2, y: h + 2 * FIT_MARGIN <= area.height ? (area.height - h) / 2 : FIT_MARGIN };
}

/** How far the overview may zoom out and in: out at least far enough to see the whole picture. */
export function overviewZoomLimits(lay, area) {
  const whole = Math.min((area.width - 2 * FIT_MARGIN) / lay.width, (area.height - 2 * FIT_MARGIN) / lay.height);
  return { min: Math.max(0.05, Math.min(OVERVIEW_ZOOM.min, whole)), max: OVERVIEW_ZOOM.max };
}

/** `view` zoomed by `factor` around the point (`px`, `py`) of the room, which stays where it is; kept within `limits`. */
export function zoomAt(view, px, py, factor, limits = OVERVIEW_ZOOM) {
  const k = Math.min(limits.max, Math.max(limits.min, view.k * factor));
  return { k, x: px - ((px - view.x) * k) / view.k, y: py - ((py - view.y) * k) / view.k };
}

/** `view` moved just enough that some of the picture stays on screen, so it can never be dragged out of sight. */
export function keepInSight(view, lay, area) {
  const along = (pos, size, room) => {
    const keep = Math.min(IN_SIGHT, size, room);
    return Math.min(room - keep, Math.max(keep - size, pos));
  };
  return { k: view.k, x: along(view.x, lay.width * view.k, area.width), y: along(view.y, lay.height * view.k, area.height) };
}

/** Whether a tap (`now`: { t, x, y }, t in milliseconds) follows the one before (`prev`) quickly and close by. */
export function isDoubleTap(prev, now) {
  return !!prev && now.t - prev.t >= 0 && now.t - prev.t <= DOUBLE_TAP.ms
    && Math.hypot(now.x - prev.x, now.y - prev.y) <= DOUBLE_TAP.px;
}
