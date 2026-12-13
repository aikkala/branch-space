// Moving between the projects open in Branch Space by pushing past the top or bottom of the branch picture: the
// decisions behind the peek strip (see ProjectPeek.jsx and the pan and wheel handling in App.jsx).

/**
 * How the edge behaves. `free`: how far down the screen the picture's top may come before pushing starts (and how far
 * up its bottom may go, from the other end), as a share of the picture's height. `slack`: a few pixels more that are
 * always free, so a small wobble never starts a push. `push`: how far past that point the person has to push before
 * the other project opens (a finger has to go further than a mouse; the wheel counts its own scrolled distance).
 * `give`: how much of the push the picture still follows (the edge resists). `band`: how close to the top or bottom
 * of the picture the pointer has to be for the strip to show by itself (and for the wheel to push it). `linger`: how
 * long (ms) the strip stays after a push that eased off, so it can still be tapped. `wheelRest`: how long (ms) after
 * the last wheel turn a wheel push springs back.
 */
export const PEEK = {
  free: 0.4,
  slack: 32,
  push: { mouse: 200, touch: 300, wheel: 700 },
  give: 0.35,
  band: 64,
  linger: 2200,
  wheelRest: 260,
};

/**
 * The projects next to `currentId` in the list of open projects (the start screen's order): `above` is the one before
 * it, `below` the one after. No wrapping round: the first has nothing above it, the last nothing below.
 */
export function projectNeighbours(projects, currentId) {
  const list = Array.isArray(projects) ? projects : [];
  const at = list.findIndex((p) => p?.id === currentId);
  if (at < 0) return { above: null, below: null };
  return { above: at > 0 ? list[at - 1] : null, below: at < list.length - 1 ? list[at + 1] : null };
}

/** How far a push has gone towards opening the other project: 0 (not at all) to 1 (far enough). */
export const peekProgress = (over, threshold) => (threshold > 0 ? Math.max(0, Math.min(1, over / threshold)) : 0);

/**
 * Where a pan would leave the picture when it pushes past an edge that has a project behind it.
 *
 * `y`: where plain panning would put the picture now (screen pixels); `k`: its zoom; `minY`/`maxY`: its top and
 * bottom in its own units; `height`: the picture's height on screen; `start`: { top, bottom } of the picture on screen
 * when the pan began; `neighbours`: { above, below } (see projectNeighbours); `threshold`: how far to push.
 *
 * Returns { y, side, over, progress, rest }: `y` where to draw it (it only follows part of the push), `side` 'above'
 * or 'below' while pushing (else null), `over` how far past the free point the pointer has gone, `progress` 0–1, and
 * `rest` where it springs back to when let go early. Without a project on that side the pan is left exactly as it is.
 */
export function pushPastEdge({ y, k, minY, maxY, height, start, neighbours, threshold }) {
  const none = { y, side: null, over: 0, progress: 0, rest: y };
  if (![y, k, minY, maxY, height].every(Number.isFinite)) return none;
  const top = y + minY * k;
  const bottom = y + maxY * k;
  // The lowest the top may come freely, and the highest the bottom may go: a share of the screen, or where it was at
  // the start when it already was further (a small picture in the middle), plus a little slack either way.
  const freeTop = Math.max(height * PEEK.free, (start?.top ?? -Infinity) + PEEK.slack);
  const freeBottom = Math.min(height * (1 - PEEK.free), (start?.bottom ?? Infinity) - PEEK.slack);
  if (neighbours?.above && top > freeTop) {
    const over = top - freeTop;
    const rest = y - over;
    return { y: rest + over * PEEK.give, side: 'above', over, progress: peekProgress(over, threshold), rest };
  }
  if (neighbours?.below && bottom < freeBottom) {
    const over = freeBottom - bottom;
    const rest = y + over;
    return { y: rest - over * PEEK.give, side: 'below', over, progress: peekProgress(over, threshold), rest };
  }
  return none;
}

/** What the strip says, in plain words (`mode`: 'rest', 'push' or 'go'; `touch`: on a touch screen). */
export function peekWords({ name, mode, progress, touch }) {
  if (mode === 'go') return `Opening ${name}…`;
  if (progress > 0) return `Keep going to open ${name}`;
  return touch ? `Tap or keep pulling to open ${name}` : `Click or keep going to open ${name}`;
}

/** A wheel turn's distance in pixels, whatever unit the browser reports it in (pixels, lines or pages). */
export function wheelPixels(e, pageHeight = 800) {
  const d = Number(e?.deltaY) || 0;
  if (e?.deltaMode === 1) return d * 16;
  if (e?.deltaMode === 2) return d * pageHeight;
  return d;
}

/**
 * Which edge of the picture, if any, the pointer at `py` (from the picture's top) is close to, with a project behind
 * it and the picture's own edge in sight there (so there is open space to push into). `top`/`bottom`: where the
 * picture's content starts and ends on screen; `height`: the picture's height; `topInset`: what the top bar covers.
 */
export function edgeUnderPointer({ py, top, bottom, height, topInset = 0, neighbours }) {
  if (![py, top, bottom, height].every(Number.isFinite)) return null;
  const upper = topInset + PEEK.band;
  if (neighbours?.above && py >= topInset && py <= upper && top >= upper) return 'above';
  const lower = height - PEEK.band;
  if (neighbours?.below && py >= lower && py <= height && bottom <= lower) return 'below';
  return null;
}

/**
 * Where a project's picture opens after arriving from a neighbour, so going back feels continuous: arriving `from`
 * 'above' (the project left was above this one) shows the top of the picture, from 'below' its bottom. `view`: the
 * fitted { x, y, k }; `graph`: { minY, maxY }; `height`: the picture's height on screen; `top`/`bottom`: room kept
 * free at either end (the top bar, the hint). A picture that fits already is left as it is.
 */
export function arrivalView(view, graph, height, from, { top = 96, bottom = 72 } = {}) {
  if (!view || !graph || !Number.isFinite(height)) return view;
  const shownTop = view.y + graph.minY * view.k;
  const shownBottom = view.y + graph.maxY * view.k;
  if (from === 'above' && shownTop < top) return { ...view, y: view.y + (top - shownTop) };
  if (from === 'below' && shownBottom > height - bottom) return { ...view, y: view.y - (shownBottom - (height - bottom)) };
  return view;
}

const ARRIVAL_KEY = 'branch-space:peek-arrival';
const ARRIVAL_FRESH = 30_000;

/** Note that the page is about to open project `id`, arriving `from` 'above' or 'below' (see takeArrival). */
export function rememberArrival(storage, id, from, now = Date.now()) {
  try {
    storage?.setItem(ARRIVAL_KEY, JSON.stringify({ id, from, at: now }));
  } catch {
    /* private mode, full storage: it just opens at its usual place */
  }
}

/**
 * Where this page's project `id` was arrived at from ('above' or 'below'), when the person just came over from a
 * neighbour (within the last half minute); null otherwise. The note is used up either way.
 */
export function takeArrival(storage, id, now = Date.now()) {
  let note = null;
  try {
    note = JSON.parse(storage?.getItem(ARRIVAL_KEY) ?? 'null');
    storage?.removeItem(ARRIVAL_KEY);
  } catch {
    return null;
  }
  if (!note || note.id !== id || !(now - note.at < ARRIVAL_FRESH) || note.at > now + 1000) return null;
  return note.from === 'above' || note.from === 'below' ? note.from : null;
}

/** Arriving at the project on `side` of this one means arriving from the other side of it. */
export const arrivingFrom = (side) => (side === 'above' ? 'below' : 'above');

/**
 * A simple sketch of a project's main line for the strip, `width` × `height` pixels: its newest steps as dots along a
 * line, with a few short branches leaving it. `summary`: { steps, branches } from the server's peek (null while it
 * loads: a plain line). Returns { line, dots: [{ x, y }], stubs: [path] }.
 */
export function peekSketch(summary, width = 240, height = 36) {
  const y = Math.round(height * 0.7);
  const steps = Math.max(0, Math.min(12, Math.round(Number(summary?.steps) || 0)));
  const pad = 10;
  const dots = [];
  for (let i = 0; i < steps; i++) {
    const x = steps === 1 ? width / 2 : pad + ((width - 2 * pad) * i) / (steps - 1);
    dots.push({ x: Math.round(x), y });
  }
  const branchCount = Math.max(0, Math.min(4, Math.round(Number(summary?.branches) || 0)));
  const stubs = [];
  for (let i = 0; i < branchCount && dots.length > 1; i++) {
    // Leave from the newer half of the line, spread out, rising towards the top.
    const from = dots[Math.max(0, dots.length - 2 - i * 2)] ?? dots[0];
    const up = Math.round(height * (0.15 + 0.12 * (i % 2)));
    const to = Math.min(width - 2, from.x + 40 + i * 6);
    stubs.push(`M${from.x},${y} C${from.x + 16},${y} ${from.x + 16},${up} ${to},${up}`);
  }
  return { line: `M0,${y} L${width},${y}`, dots, stubs };
}
