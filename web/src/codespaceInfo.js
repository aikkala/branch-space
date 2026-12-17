// Code Space's info box (the box beside the map): when it folds down to a small tab, and what the tab says.
// Pure logic, so it can be tested without the page (server/codespaceInfo.test.js).

/** Once zoomed in past the fold line, it counts as zoomed out again only below this share of it, so scrolling
 * near the line doesn't fold and unfold the box. */
export const INFO_UNFOLD_SHARE = 0.85;

export const INFO_START = Object.freeze({ zoomedIn: false, opened: false });

/**
 * Follows the zoom `k`; zoomed in to `foldK` or further, the box folds down to a tab. `opened` (the person opened the box from its tab) lasts while they stay zoomed in and is
 * forgotten once they zoom back out, so zooming in again folds it once more. Returns `state` itself when
 * nothing changed.
 */
export function infoZoom(state, k, foldK) {
  const zoomedIn = k >= (state.zoomedIn ? foldK * INFO_UNFOLD_SHARE : foldK);
  if (zoomedIn === state.zoomedIn) return state;
  return { zoomedIn, opened: zoomedIn ? state.opened : false };
}

/** The person opened (true) or closed (false) the box from the tab. */
export function infoOpen(state, opened) {
  return state.opened === opened ? state : { ...state, opened };
}

/** Whether the box shows only its tab. Errors are never folded away. */
export function infoFolded(state, hasError) {
  return state.zoomedIn && !state.opened && !hasError;
}

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * The tab's short summary, as parts to join with " · ": the number of files, then either "not described yet"
 * or how many descriptions are up to date (and how many may be out of date, marked `stale`). Without
 * descriptions it points at the box behind the tab (`canDescribe`: where they get made).
 */
export function infoTabText(counts, hasFolder, canDescribe = false) {
  const parts = [];
  if (counts) parts.push({ text: plural(counts.files, 'file', 'files') });
  if (!hasFolder) parts.push({ text: canDescribe ? 'not described yet · click to add' : 'not described yet' });
  else if (counts?.described > 0) {
    parts.push({ text: `${plural(counts.fresh, 'description', 'descriptions')} up to date` });
    if (counts.stale > 0) parts.push({ text: `${counts.stale.toLocaleString()} may be out of date`, stale: true });
  } else parts.push({ text: 'about this project' });
  return parts;
}
