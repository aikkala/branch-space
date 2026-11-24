// Where the chat panel sits: in its usual place on the left ("docked"), moved or resized somewhere else
// ("floating", with a box), or filling the window ("full"). Pure, so the tests can check the sums.

export const MIN_W = 300;
export const MIN_H = 260;
const KEY = 'branch-space:chat-placement';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Keep a box inside a W×H area and no smaller than the minimum size (or the area, if that is smaller). */
export function clampBox({ x, y, w, h }, W, H) {
  const width = clamp(Math.round(w), Math.min(MIN_W, W), Math.max(W, 0));
  const height = clamp(Math.round(h), Math.min(MIN_H, H), Math.max(H, 0));
  return { x: clamp(Math.round(x), 0, Math.max(W - width, 0)), y: clamp(Math.round(y), 0, Math.max(H - height, 0)), w: width, h: height };
}

/** The box moved by (dx, dy). */
export function moveBox(box, dx, dy, W, H) {
  return clampBox({ ...box, x: box.x + dx, y: box.y + dy }, W, H);
}

/**
 * The box resized by dragging an edge or corner: `dir` holds the edges that move ('n', 's', 'e', 'w', or a corner
 * like 'se'). The opposite edge stays put, also when the box hits its minimum size or the edge of the area.
 */
export function resizeBox(box, dir, dx, dy, W, H) {
  let { x, y, w, h } = box;
  const right = x + w;
  const bottom = y + h;
  if (dir.includes('e')) w = clamp(w + dx, MIN_W, W - x);
  if (dir.includes('s')) h = clamp(h + dy, MIN_H, H - y);
  if (dir.includes('w')) {
    x = clamp(x + dx, 0, right - MIN_W);
    w = right - x;
  }
  if (dir.includes('n')) {
    y = clamp(y + dy, 0, bottom - MIN_H);
    h = bottom - y;
  }
  return clampBox({ x, y, w, h }, W, H);
}

/** The placement saved last time (or the usual one). */
export function loadPlacement(storage = globalThis.localStorage) {
  try {
    const p = JSON.parse(storage?.getItem(KEY) ?? 'null');
    const box = p?.box && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(p.box[k])) ? p.box : null;
    return { box, full: !!p?.full };
  } catch {
    return { box: null, full: false };
  }
}

export function savePlacement(placement, storage = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, JSON.stringify(placement));
  } catch {
    // Private windows may refuse; the panel then just forgets where it was.
  }
}
