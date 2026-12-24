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
 * How the chat panel (ChatPanel.jsx) is drawn for its placement: the classes after `chat` (' phone', ' full',
 * ' floating' or none for its built-in place), its inline style, and the box it is drawn in (`shown`, null when not
 * floating). The open and the closed chat share it, so a closed chat fades out where it was rather than at the
 * built-in place, and opens there again. `box`/`full` are its placement, `liveBox` where it is while dragged, `area`
 * the page it is in ({ W, H }, null before it was measured: the saved box is used as it is) and `belowBar` how far down
 * the top bar reaches (the built-in place starts below it).
 */
export function chatFrame({ box = null, full = false, liveBox = null, phone = false, area = null, belowBar = null } = {}) {
  if (phone) return { className: ' phone', style: undefined, shown: null };
  const shown = liveBox ?? (box && !full ? (area ? clampBox(box, area.W, area.H) : box) : null);
  if (shown) return { className: ' floating', style: { left: shown.x, top: shown.y, width: shown.w, height: shown.h, bottom: 'auto' }, shown };
  if (full) return { className: ' full', style: undefined, shown: null };
  return { className: '', style: belowBar && belowBar + 8 > 56 ? { top: belowBar + 8 } : undefined, shown: null };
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

/**
 * Whether a box (the Console window, with a place of its own) sits right next to the chat's box: touching or nearly so
 * on the chat's right or left, with some height in common. Gives how it is attached (`side`, the `gap` between the two
 * and how far below the chat's top it starts), or null when it is somewhere else.
 */
export function attachedToChat(box, chat, tolerance = 24) {
  if (!box || !chat) return null;
  if (Math.min(box.y + box.h, chat.y + chat.h) - Math.max(box.y, chat.y) < 40) return null;
  const right = box.x - (chat.x + chat.w);
  const left = chat.x - (box.x + box.w);
  const ok = (g) => g >= -4 && g <= tolerance;
  if (ok(right) && (!ok(left) || right <= left)) return { side: 'right', gap: Math.max(right, 0), dy: box.y - chat.y };
  if (ok(left)) return { side: 'left', gap: Math.max(left, 0), dy: box.y - chat.y };
  return null;
}

/**
 * Where a box attached to the chat (see attachedToChat) goes once the chat is at `chat`: the same side, gap and height
 * below the chat's top, with its own size kept, and inside the W×H area.
 */
export function followChatBox(attach, size, chat, W, H, min = CHAT_MIN) {
  const x = attach.side === 'right' ? chat.x + chat.w + attach.gap : chat.x - attach.gap - size.w;
  return clampBox({ x, y: chat.y + attach.dy, w: size.w, h: size.h }, W, H, min);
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

/**
 * The chat's built-in width on a desktop page `W` wide: `--chat-w` in styles.css, clamp(380px, 32vw, 560px). The
 * branch picture leaves this much room on the left while the chat is in its built-in place.
 */
export function builtInChatWidth(W) {
  return clamp(Math.round(W * 0.32), 380, 560);
}

// A window's usual place set by the person ("Make this its usual place" on its put-back button, see UsualPlace.jsx):
// one box per window (`id`: 'chat', or a Window's id such as 'console', 'tasks', 'side-panel'), in this browser, for
// every project. Without one the window's usual place is its built-in one (where styles.css puts it).
const usualKey = (id) => `branch-space:usual-place:${id}`;

/** The usual place the person set for a window, or null (its built-in place). */
export function loadUsual(id, storage = globalThis.localStorage) {
  try {
    const b = JSON.parse(storage?.getItem(usualKey(id)) ?? 'null');
    return b && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(b[k])) && b.w > 0 && b.h > 0 ? b : null;
  } catch {
    return null;
  }
}

/** Make a box a window's usual place. */
export function saveUsual(id, box, storage = globalThis.localStorage) {
  try {
    if (box) storage?.setItem(usualKey(id), JSON.stringify({ x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) }));
  } catch {
    // Private windows may refuse; the window then keeps its built-in usual place.
  }
}

/** Forget a window's usual place: its built-in one is its usual place again. */
export function clearUsual(id, storage = globalThis.localStorage) {
  try {
    storage?.removeItem(usualKey(id));
  } catch {
    // (Nothing to forget then.)
  }
}

/**
 * Where a window's put-back button sends it in a W×H area: the usual place the person set, fitted into the area (so a
 * place set on a big monitor still fits a laptop), or null for its built-in place.
 */
export function usualBox(id, W, H, min = CHAT_MIN, storage = globalThis.localStorage) {
  const usual = loadUsual(id, storage);
  return usual && W > 0 && H > 0 ? clampBox(usual, W, H, min) : null;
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
