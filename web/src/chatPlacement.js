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

/**
 * The Console window (ConsoleWindow.jsx): how wide it is put beside the chat, the gap between the two, and the narrowest
 * it is put there (with less room on both sides it takes its usual place instead).
 */
export const CONSOLE_W = 680;
export const CONSOLE_GAP = 12;
export const CONSOLE_MIN_BESIDE = 420;

/**
 * Where the Console window goes while it has no place of its own yet and the chat is open at `chat` (its box, in a
 * W×H area): on the chat's right when there is room for it, else on its left, as high as the chat and never over it.
 * Null when there is no chat, or no room on either side (the Console then takes its usual place).
 */
export function besideChatBox(chat, W, H, { w = CONSOLE_W, gap = CONSOLE_GAP, margin = 8, min = CONSOLE_MIN_BESIDE } = {}) {
  if (!chat || !(W > 0) || !(H > 0)) return null;
  const y = clamp(Math.round(chat.y), 0, Math.max(H - MIN_H, 0));
  const h = clamp(Math.round(chat.h), Math.min(MIN_H, H), H - y);
  const right = Math.floor(W - margin - (chat.x + chat.w + gap));
  if (right >= min) return { x: Math.round(chat.x + chat.w + gap), y, w: Math.min(w, right), h };
  const left = Math.floor(chat.x - gap - margin);
  if (left >= min) {
    const width = Math.min(w, left);
    return { x: Math.round(chat.x - gap - width), y, w: width, h };
  }
  return null;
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

// While the chat is dragged it tells whoever follows it (the Console window, see ConsoleWindow.jsx) where it is drawn
// at each movement, without telling the page: the page only hears where the chat ended up, when the mouse is let go,
// so the branch picture isn't redrawn on every movement.
const chatMoveListeners = new Set();

/** Where the chat is drawn now while it is being dragged (`{ box, W, H }`: its box in a W×H area), or null once the drag ends. */
export function tellChatMoving(live) {
  for (const listener of [...chatMoveListeners]) listener(live);
}

/** Hear where the chat is while it is being dragged (see tellChatMoving). Returns the function that stops listening. */
export function onChatMoving(listener) {
  chatMoveListeners.add(listener);
  return () => {
    chatMoveListeners.delete(listener);
  };
}
