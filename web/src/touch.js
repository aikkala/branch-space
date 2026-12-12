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
 * right edge, which a finger never finds) and Settings.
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
