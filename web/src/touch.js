// Phones and other touch screens: when the page counts as a phone, two-finger zoom on the branch picture, and which
// top-bar buttons go into "More" on a phone. Pure, so it can be tested without a page (the hook that watches the
// screen width is usePhone in Window.jsx).

/** Page widths up to this count as a phone: windows become full-screen or bottom sheets (see styles.css). */
export const PHONE_WIDTH = 640;
export const PHONE_QUERY = `(max-width: ${PHONE_WIDTH}px)`;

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

/** The top-bar buttons that go into "More" on a phone, besides the ones folded to fit: Settings, too. */
export const PHONE_EXTRA_FOLD = ['settings'];

/**
 * On a phone the top bar keeps just the project, PRs & issues, the chat and "More": every button that may fold goes
 * into "More" (in `order`), whether or not it would fit. `foldable` says, per key, whether that button may fold
 * (buttons that need the person's attention, like a failed check, stay in sight).
 */
export function phoneFolded(foldable, order) {
  return [...order, ...PHONE_EXTRA_FOLD].filter((key, i, all) => all.indexOf(key) === i && foldable?.[key]);
}
