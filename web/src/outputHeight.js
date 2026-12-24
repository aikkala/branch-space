// How tall a job's output is when the person dragged its bottom edge (see JobOutput in JobCard.jsx), kept in the browser
// for next time. The Console's halves have a height of their own, as one that suits the whole Console is often wrong there.

const KEYS = { full: 'branch-space:job-output-height', half: 'branch-space:job-output-height:split' };
/** The least height (px) it can be dragged to (styles.css has the same for a half, `.job-output-wrap.sized`). */
export const MIN_HEIGHT = 80;

/** The height kept for `view` ('half': in a split Console; 'full': everywhere else), or null for the usual height. */
export function keptHeight(view, storage = globalThis.localStorage) {
  try {
    const n = Number(storage?.getItem(KEYS[view]));
    return Number.isFinite(n) && n >= MIN_HEIGHT ? n : null;
  } catch {
    return null;
  }
}

/** Keep `height` for `view` only; null: back to the usual height. */
export function keepHeight(view, height, storage = globalThis.localStorage) {
  try {
    if (height == null) storage?.removeItem(KEYS[view]);
    else storage?.setItem(KEYS[view], String(height));
  } catch {
    /* kept for this page only */
  }
}

/** The height once the edge of an output `start` px tall was dragged `by` px down (up: negative). */
export const draggedHeight = (start, by) => Math.max(MIN_HEIGHT, Math.round(start + by));

/**
 * The empty space to hold under an output that was dragged `shrunk` px shorter, so its edge stays under the pointer: in a
 * half that is scrolled down (by `scrolled` px, with `below` px left), the contents would otherwise slide back down as
 * they get shorter.
 */
export const heldSpace = (shrunk, scrolled, below) => (scrolled > 0 ? Math.max(0, Math.round(shrunk - below)) : 0);

/** The least height (px) an output is made to fit into a Console tab (styles.css has the same, `.console-job .job-output`). */
export const FIT_MIN = 120;

/**
 * How tall a job's output can be so that its end shows in the Console tab it is in (see JobOutput in JobCard.jsx):
 * the output starts at `top` and the tab's visible room ends at `bottom` (both from the top of the screen), with `below`
 * px still to keep under it (its grip, the tab's padding, the answer box). Returns { height, scrollBy }: the most it may
 * be, and, when even the least height (`min`) doesn't fit, how far to scroll the tab once so its end comes into sight.
 * Without it the output grew to 70% of the screen, its end below the tab's edge: it opened scrolled to its last line,
 * but the lines in sight were from partway through, with nothing showing that more was above or below.
 */
export function fitHeight({ top, bottom, below = 0, min = FIT_MIN }) {
  const room = Math.floor(bottom - top - below);
  if (!Number.isFinite(room)) return { height: null, scrollBy: 0 };
  return room >= min ? { height: room, scrollBy: 0 } : { height: min, scrollBy: Math.ceil(min - room) };
}
