// Phones and other touch screens: when the page counts as a phone, two-finger zoom on the branch picture, and which
// top-bar buttons go into "More" on a phone. Pure, so it can be tested without a page (the hook that watches the
// screen width is usePhone in Window.jsx).

/** Page widths up to this count as a phone: windows become full-screen or bottom sheets (see styles.css). */
export const PHONE_WIDTH = 640;
/** A touch screen at most this tall counts as a phone too: a phone turned sideways (wider than PHONE_WIDTH). */
export const PHONE_LANDSCAPE_HEIGHT = 500;
/** A touch screen with no hover (no mouse) up to this wide counts as a phone: big phones and "desktop site" widths. */
export const PHONE_TOUCH_WIDTH = 900;
/** When the page counts as a phone; the same as the phone @media rule in styles.css. */
export const PHONE_QUERY = `(max-width: ${PHONE_WIDTH}px), (pointer: coarse) and (max-height: ${PHONE_LANDSCAPE_HEIGHT}px), (pointer: coarse) and (hover: none) and (max-width: ${PHONE_TOUCH_WIDTH}px)`;

/** A phone turned sideways: a touch screen wider than PHONE_WIDTH but at most PHONE_LANDSCAPE_HEIGHT tall. */
export const SIDEWAYS_QUERY = `(pointer: coarse) and (max-height: ${PHONE_LANDSCAPE_HEIGHT}px) and (min-width: ${PHONE_WIDTH + 1}px)`;

/**
 * A screen used by touch rather than a mouse: a finger as the main pointer (as the touch-only rules in styles.css). Not
 * "no hovering" alone, which a browser with no pointer at all (such as a headless one) says too.
 */
export const TOUCH_QUERY = '(pointer: coarse)';

/**
 * What a note in the picture says to get more details: "tap for details" on a touch screen (see TOUCH_QUERY), else
 * "click for details". `touch` (optional) says which, for tests; otherwise the page is asked.
 */
export function detailsHint(touch = null) {
  return isTouch(touch) ? 'tap for details' : 'click for details';
}

/** Whether the page is on a touch screen (see TOUCH_QUERY); `touch` (optional) says it outright, for tests. */
export function isTouch(touch = null) {
  if (touch != null) return !!touch;
  try {
    return !!globalThis.matchMedia?.(TOUCH_QUERY)?.matches;
  } catch {
    return false;
  }
}

/**
 * A hint written for a mouse, said for a touch screen when the page is on one: "click" becomes "tap", "double-click"
 * "double-tap", "scroll to zoom" "pinch to zoom" and "point at" "press and hold". Unchanged with a mouse.
 */
export function tapWords(text, touch = null) {
  if (!isTouch(touch)) return text;
  const keep = (word, by) => (word[0] === word[0].toUpperCase() ? by[0].toUpperCase() + by.slice(1) : by);
  return String(text)
    .replace(/\b(double-click)/gi, (w) => keep(w, 'double-tap'))
    .replace(/\b(click)/gi, (w) => keep(w, 'tap'))
    .replace(/\b(scroll) to zoom/gi, (w, s) => `${keep(s, 'pinch')} to zoom`)
    .replace(/\b(point at)/gi, (w) => keep(w, 'press and hold'));
}

/** How far the branch picture can be zoomed out and in (the same limits as the mouse wheel). */
export const ZOOM = { min: 0.15, max: 3 };

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * The picture's pan/zoom ({ x, y, k }) while two fingers pinch. `start` is the view when the second finger touched,
 * `a0`/`b0` where the two fingers were then and `a1`/`b1` where they are now (in the picture's own pixels). The point
 * of the picture under the fingers' middle stays under it, so the picture both zooms and follows the fingers.
 */
export function pinchView(start, a0, b0, a1, b1, limits = ZOOM) {
  const d0 = dist(a0, b0);
  const d1 = dist(a1, b1);
  const ratio = d0 > 0 && d1 > 0 ? d1 / d0 : 1;
  const k = Math.min(limits.max, Math.max(limits.min, start.k * ratio));
  const m0 = mid(a0, b0);
  const m1 = mid(a1, b1);
  // The picture's point under the fingers' middle at the start…
  const gx = (m0.x - start.x) / start.k;
  const gy = (m0.y - start.y) / start.k;
  // …is under their middle now.
  return { k, x: m1.x - gx * k, y: m1.y - gy * k };
}

/**
 * The top-bar buttons that go into "More" on a phone, besides the ones folded to fit: PRs & issues and the queue
 * (which never fold on a wider screen), Code Space (on a wider screen it is the tall button that slides in at the
 * right edge, which a finger never finds) and Settings. ("Go to…" is in "More" at every width, see ALWAYS_FOLDED in
 * topbarFit.js.)
 */
export const PHONE_EXTRA_FOLD = ['prs', 'queue', 'codespace', 'settings'];

/**
 * On a phone the top bar keeps just the project, the chat, the Console, sending the main line (when there is something to send) and "More": every button that may fold goes
 * into "More" (in `order`), whether or not it would fit (the chat and the Console never fold). `foldable` says, per key, whether that button may fold
 * (buttons that need the person's attention, like a failed check, stay in sight).
 */
export function phoneFolded(foldable, order) {
  return [...order, ...PHONE_EXTRA_FOLD].filter((key, i, all) => all.indexOf(key) === i && foldable?.[key]);
}

/** How much of the screen's height Code Space's panel takes on a phone, as a sheet (.cs-panel.win in styles.css). */
export const PHONE_CODE_SHEET = 0.6;

/**
 * The part of Code Space's picture in sight on a phone, where the picture flies to and fits into: under its bar (two
 * rows upright, one sideways; `top` is where it ends, measured from the page) and, while its panel is open
 * (`withPanel`), above that sheet.
 */
export function phoneCodeArea({ width, height }, top, withPanel) {
  const bottom = withPanel ? height * (1 - PHONE_CODE_SHEET) : height;
  return { left: 0, top, width: Math.max(width, 100), height: Math.max(bottom - top, 100) };
}

/** The zoom from which the whole branch picture is shown on a phone: branch names (13.5px) are about 11px then. */
export const PHONE_MIN_FIT = 0.8;
/** The smallest zoom the picture opens at on a phone, when even its newest part is wide: names about 8px. */
export const PHONE_SMALLEST_FIT = 0.6;
/** The least zoom the fit goes down to, and only when that is what keeps main's own name in view (names about 6px). */
export const PHONE_MAIN_FIT = 0.45;
/**
 * Room kept right of the branch tips for their names and the line under them ("Unfinished · Claude failed — click
 * for details"), in the picture's own units (it scales with the zoom); used when the names weren't measured.
 */
export const PHONE_LABEL_ROOM = 280;

/**
 * Where the branch picture opens on a phone ({ x, y, k }, as App.jsx's view). On a computer the picture fits the
 * whole history with room for names kept in screen pixels, which on a phone leaves almost no width and shrinks the
 * names to a few pixels. Here the whole picture is shown when that keeps the names readable (zoom PHONE_MIN_FIT or
 * more); otherwise its newest part, from the branch end furthest left to the end of the longest name, at a zoom
 * between PHONE_SMALLEST_FIT and PHONE_MIN_FIT, and older history goes off the left edge, to be panned to.
 * `screen`: the picture's size in pixels; `graph`: layout.js's { width, minX, minY, maxY }; `heads`: where the branch
 * ends and their names are drawn, in the picture's units ({ left, right }: the leftmost branch end and the right end of
 * the longest name), or null to assume PHONE_LABEL_ROOM after the tips; `top`/`bottom`: the part of the screen the top
 * bar and the task buttons cover. `main` (same shape as `heads`, for the main line's own end and name): when the
 * picture is wider than the screen even at PHONE_SMALLEST_FIT, main's name is kept in view: by zooming out further
 * (down to PHONE_MAIN_FIT), and if that is not enough, by moving the picture so main's name starts at the left edge.
 */
export function phoneFitView(screen, graph, { heads = null, main = null, top = 130, bottom = 70, margin = 12 } = {}) {
  const W = Math.max(screen.width, 1);
  const H = Math.max(screen.height, 1);
  const room = Math.max(W - 2 * margin, 1);
  const minX = graph.minX ?? 0;
  const to = Math.max(graph.width + (heads ? 0 : PHONE_LABEL_ROOM), heads?.right ?? -Infinity);
  const tall = Math.max((graph.maxY ?? 0) - (graph.minY ?? 0), 1);
  const byHeight = (H - top - bottom) / tall;
  let from = minX;
  let k = Math.min(ZOOM.max, 1.3, room / Math.max(to - from, 1), byHeight);
  if (k < PHONE_MIN_FIT) {
    from = Math.max(minX, heads ? heads.left - 24 : to - room / PHONE_MIN_FIT);
    k = Math.max(PHONE_SMALLEST_FIT, Math.min(PHONE_MIN_FIT, room / Math.max(to - from, 1), byHeight));
  }
  const shown = (to - from) * k;
  let x = shown <= room ? (W - shown) / 2 - from * k : W - margin - to * k;
  if (shown > room && main && main.left * k + x < margin) {
    // Right-aligned, main's name would be cut off on the left: zoom out a little more, or at least bring it into view.
    k = Math.max(PHONE_MAIN_FIT, Math.min(k, room / Math.max(to - main.left, 1)));
    x = W - margin - to * k;
    if (main.left * k + x < margin) x = margin - main.left * k;
  }
  const middle = top + (H - top - bottom) / 2;
  return { k, x, y: middle - (((graph.minY ?? 0) + (graph.maxY ?? 0)) / 2) * k };
}

/**
 * Where the branch ends and their names are drawn in the picture `svg` (each `g.head` of App.jsx, placed at its
 * line's tip), in the picture's own units: { left, right }, or null when there are none. `only`: the name of the one
 * local branch to measure (the main line), instead of all of them.
 */
export function measureHeads(svg, lines = [], only = null) {
  let left = Infinity;
  let right = -Infinity;
  for (const g of svg?.querySelectorAll?.('g.head') ?? []) {
    const line = lines.find((l) => l.name === g.dataset.branch && !!l.remote === (g.dataset.remote !== undefined));
    if (!line?.tip || (only != null && (line.remote || line.name !== only))) continue;
    let box;
    try {
      box = g.getBBox();
    } catch {
      continue;
    }
    left = Math.min(left, line.tip.x + Math.min(box.x, 0));
    right = Math.max(right, line.tip.x + box.x + box.width);
  }
  return Number.isFinite(left) && Number.isFinite(right) ? { left, right } : null;
}

/**
 * A phone top-bar button's words in two lines: what it is, and how it stands ("Console · 1 running · 1 queued" →
 * ["Console", "1 running · 1 queued"]), so the second line can be small instead of the whole label being cut off.
 */
export function phoneButtonLines(text) {
  const s = String(text ?? '');
  const at = s.indexOf(' · ');
  return at < 0 ? [s, null] : [s.slice(0, at), s.slice(at + 3)];
}
