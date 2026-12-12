// How command output is shown everywhere (Console tabs and the command cards in chats): its text size and whether long
// lines wrap. Both are kept in the browser, shared by all projects, and applied to the whole page at once (a CSS variable
// and a marker on the page, read by `.run-output` in styles.css), so every output matches and running jobs change live.

export const DEFAULT_SIZE = 12;
export const MIN_SIZE = 8;
export const MAX_SIZE = 20;
const KEYS = { size: 'branch-space:output-size', wrap: 'branch-space:output-wrap' };

/** `n` as a size in px: whole, and kept between the least and the most. */
export const clampSize = (n) => Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(n)));

/** The text size kept in the browser, or the usual one. */
export function keptSize(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(KEYS.size);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) ? clampSize(n) : DEFAULT_SIZE;
  } catch {
    return DEFAULT_SIZE;
  }
}

/** Whether long lines wrap, as kept in the browser (they do, unless the person turned it off). */
export function keptWrap(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(KEYS.wrap) !== 'off';
  } catch {
    return true;
  }
}

function keep(key, value, storage) {
  try {
    if (value == null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch {
    /* kept for this page only */
  }
}

let state = { size: keptSize(), wrap: keptWrap() };
const listeners = new Set();

/** Puts `{ size, wrap }` on the page: the `--output-size` variable and the `data-output-wrap` marker. */
export function applyOutputText(s = state, root = globalThis.document?.documentElement) {
  if (!root) return;
  root.style.setProperty('--output-size', `${s.size}px`);
  root.dataset.outputWrap = s.wrap ? 'on' : 'off';
}

function set(next, storage) {
  state = next;
  keep(KEYS.size, next.size === DEFAULT_SIZE ? null : String(next.size), storage);
  keep(KEYS.wrap, next.wrap ? null : 'off', storage);
  applyOutputText();
  listeners.forEach((fn) => fn());
}

export const outputText = () => state;
export const subscribeOutputText = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
/** Changes the text size by `by` px (kept between the least and the most), or back to the usual one with `null`. */
export const stepOutputSize = (by, storage = globalThis.localStorage) => set({ ...state, size: by == null ? DEFAULT_SIZE : clampSize(state.size + by) }, storage);
export const setOutputWrap = (wrap, storage = globalThis.localStorage) => set({ ...state, wrap: !!wrap }, storage);
