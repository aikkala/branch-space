// Which row of the picture each line had last time, kept per project in the browser so lines stay where they were
// from one redraw to the next and after the page is opened again (see `lanes` in layout.js).

const KEY = 'branch-space:lanes:';
/** Rows are only worth keeping for this many lines; past that the memory is thrown away rather than grown. */
const MAX_LINES = 2000;

const storage = () => (typeof localStorage === 'undefined' ? null : localStorage);

/** The rows remembered for a project (`{ [line]: row }`, see layout's `lanes`), or null when none are (or they are unreadable). */
export function loadLanes(project, store = storage()) {
  try {
    const saved = JSON.parse(store?.getItem(KEY + (project ?? '')) ?? 'null');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null;
    const out = {};
    for (const [k, v] of Object.entries(saved)) if (Number.isInteger(v) && v >= 1) out[k] = v;
    return out;
  } catch {
    return null;
  }
}

/**
 * Keeps the rows of a project's lines as the picture now has them (layout's `lanes`, which holds only the lines drawn
 * now, so removed branches are forgotten). Writes nothing when they are the same as `last` (the text saved before);
 * resolves to the text now saved, to pass as `last` next time.
 */
export function saveLanes(project, lanes, last = null, store = storage()) {
  if (!lanes || Object.keys(lanes).length > MAX_LINES) return last;
  const text = JSON.stringify(lanes);
  if (text === last) return last;
  try {
    store?.setItem(KEY + (project ?? ''), text);
  } catch {
    // (storage full or turned off: the rows are still remembered while the page is open)
  }
  return text;
}
