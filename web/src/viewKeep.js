// Keeping the branch picture in sight when it changes under the person's view (see App.jsx): after branches were
// removed the picture is fitted again, and whenever the picture shrinks or moves away from where the person is
// looking, the view slides back so they are never left staring at empty space.

/** How a line of the picture is told apart from the others: its name, and whether it is GitHub's copy. */
const lineKey = (l) => `${l.remote ? 'remote:' : ''}${l.name}`;

/** The lines drawn in `graph`, as a set of keys (see `lostLines`). */
export const pictureKeys = (graph) => new Set((graph?.lines ?? []).map(lineKey));

/** Whether some of the lines that were drawn (`before`: a set from `pictureKeys`) are gone from `graph`. */
export function lostLines(before, graph) {
  if (!before?.size || !graph) return false;
  const now = pictureKeys(graph);
  for (const key of before) if (!now.has(key)) return true;
  return false;
}

/**
 * Where the view should go so the picture is not out of sight, or the same `view` object when a fair part of it is
 * still in sight (then the person's panning and zoom are left exactly as they are).
 *
 * `view`: { x, y, k }; `graph`: { minX, width, minY, maxY } in the picture's own units; `screen`: { width, height }.
 * The picture counts as out of sight when less than `share` of its width or height (or of the screen's, for a
 * picture bigger than the screen) is on the screen: nothing at all, or just a sliver. It then slides to its nearest
 * edge: that edge comes back to `back` of the way in from the screen's side, so a good part is in sight
 * again. `reach`: room after the end of the lines for the branch names (picture units); `top`/`bottom`: what the top
 * bar and the bottom of the page cover (screen pixels).
 */
export function keepInSight(view, graph, screen, { share = 0.3, back = 0.5, reach = 200, top = 60, bottom = 0 } = {}) {
  if (!view || !graph || !screen) return view;
  const { x, y, k } = view;
  const W = screen.width;
  const H = screen.height - bottom;
  if (![x, y, k, W, H, graph.width, graph.minY, graph.maxY].every(Number.isFinite) || !(k > 0) || W <= 0 || H <= top) return view;
  const slide = (start, end, lo, hi) => {
    // The picture spans [start, end] on screen, the screen shows [lo, hi]: how far to move the picture, or 0.
    const len = end - start;
    const room = hi - lo;
    const seen = Math.min(end, hi) - Math.max(start, lo);
    const needed = Math.min(len, room) * share;
    if (seen >= needed) return 0;
    // Bring the nearest edge in until `back` of the picture is in sight.
    const wanted = Math.min(len, room) * back;
    return end <= lo + needed ? lo + wanted - end : hi - wanted - start;
  };
  const dx = slide(x + (graph.minX ?? 0) * k, x + (graph.width + reach) * k, 0, W);
  const dy = slide(y + graph.minY * k, y + graph.maxY * k, top, H);
  return dx || dy ? { ...view, x: x + dx, y: y + dy } : view;
}
