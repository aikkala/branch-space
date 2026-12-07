// Where the chat panel sits: in its usual place on the left ("docked"), moved or resized somewhere else
// ("floating", with a box), or filling the window ("full"). The box sums are also used by every other movable window
// (Window.jsx), each with its own smallest size (`min`). Pure, so the tests can check the sums.

export const MIN_W = 300;
export const MIN_H = 260;
const KEY = 'branch-space:chat-placement';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const CHAT_MIN = { w: MIN_W, h: MIN_H };

/** Keep a box inside a W×H area and no smaller than the minimum size (or the area, if that is smaller). */
export function clampBox({ x, y, w, h }, W, H, min = CHAT_MIN) {
  const width = clamp(Math.round(w), Math.min(min.w, W), Math.max(W, 0));
  const height = clamp(Math.round(h), Math.min(min.h, H), Math.max(H, 0));
  return { x: clamp(Math.round(x), 0, Math.max(W - width, 0)), y: clamp(Math.round(y), 0, Math.max(H - height, 0)), w: width, h: height };
}

/** The box moved by (dx, dy). */
export function moveBox(box, dx, dy, W, H, min = CHAT_MIN) {
  return clampBox({ ...box, x: box.x + dx, y: box.y + dy }, W, H, min);
}

/**
 * The box resized by dragging an edge or corner: `dir` holds the edges that move ('n', 's', 'e', 'w', or a corner
 * like 'se'). The opposite edge stays put, also when the box hits its minimum size or the edge of the area.
 */
export function resizeBox(box, dir, dx, dy, W, H, min = CHAT_MIN) {
  let { x, y, w, h } = box;
  const right = x + w;
  const bottom = y + h;
  if (dir.includes('e')) w = clamp(w + dx, min.w, W - x);
  if (dir.includes('s')) h = clamp(h + dy, min.h, H - y);
  if (dir.includes('w')) {
    x = clamp(x + dx, 0, right - min.w);
    w = right - x;
  }
  if (dir.includes('n')) {
    y = clamp(y + dy, 0, bottom - min.h);
    h = bottom - y;
  }
  return clampBox({ x, y, w, h }, W, H, min);
}

/** How wide the chat's console panel is drawn beside it, the gap between them, and the narrowest the chat itself gets. */
export const CONSOLE_W = 640;
export const CONSOLE_GAP = 14;
export const CONSOLE_MIN_CHAT = MIN_W;

/**
 * Where a chat moved or resized by the person (`box`) is drawn while its console panel is open: as wide again as the
 * panel (and the gap) on its right, at most the width of the area `W` (less a small margin), moved left if it would
 * stick out. Its height and top stay.
 */
export function withConsolesBox(box, W, margin = 8) {
  const w = Math.max(box.w, Math.min(box.w + CONSOLE_GAP + CONSOLE_W, W - 2 * margin));
  const x = Math.max(Math.min(box.x, W - w - margin), Math.min(margin, box.x));
  return { ...box, x, w };
}

/** The narrowest either side gets when the line between the chat and its consoles is dragged. */
export const SPLIT_MIN = 260;
const SPLIT_KEY = 'branch-space:chat-consoles-width';

/**
 * How wide the console panel becomes when the person asks for `w`, in a chat whose two sides and gap are `bodyW` wide:
 * neither side gets narrower than SPLIT_MIN (when both can't have that, they share the room equally).
 */
export function clampConsolesWidth(w, bodyW) {
  const room = Math.max(bodyW - CONSOLE_GAP, 0);
  const min = Math.min(SPLIT_MIN, Math.floor(room / 2));
  return clamp(Math.round(w), min, room - min);
}

/** The console panel's width the person chose, or null for the usual one. */
export function loadConsolesWidth(storage = globalThis.localStorage) {
  try {
    const w = Number(storage?.getItem(SPLIT_KEY));
    return Number.isFinite(w) && w > 0 ? w : null;
  } catch {
    return null;
  }
}

/** Remember the chosen width (null: the usual one again). */
export function saveConsolesWidth(w, storage = globalThis.localStorage) {
  try {
    if (w) storage?.setItem(SPLIT_KEY, String(w));
    else storage?.removeItem(SPLIT_KEY);
  } catch {
    // Private windows may refuse; the panel then just forgets its width.
  }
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

/** A window's saved box (see Window.jsx), or null. */
export function loadBox(id, storage = globalThis.localStorage) {
  try {
    const b = JSON.parse(storage?.getItem(`branch-space:window:${id}`) ?? 'null');
    return b && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(b[k])) ? b : null;
  } catch {
    return null;
  }
}

/** Remember a window's box (null: back in its usual place). */
export function saveBox(id, box, storage = globalThis.localStorage) {
  try {
    if (box) storage?.setItem(`branch-space:window:${id}`, JSON.stringify(box));
    else storage?.removeItem(`branch-space:window:${id}`);
  } catch {
    // Private windows may refuse; the window then just forgets where it was.
  }
}
