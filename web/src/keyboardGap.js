// The on-screen keyboard of a phone, for windows whose buttons must stay above it. Android (with the page's
// `interactive-widget=resizes-content`, see index.html) makes the page itself shorter, so nothing more is needed there.
// An iPhone leaves the page as tall as it was and only covers its bottom with the keyboard (and may slide the page up
// to show the text box): there the part of the page the keyboard hides is measured here and set as two CSS variables,
// --keyboard-top and --keyboard-bottom, which the phone layout in styles.css keeps the dialogs and the Console out of.

/** Less than this much of the page hidden at the bottom is the browser's own bar coming and going, not a keyboard. */
export const KEYBOARD_MIN = 80;

/**
 * How much of the page the keyboard hides: { top, bottom } in CSS pixels, from the page's own height (`layoutHeight`,
 * window.innerHeight) and the part of it in sight (window.visualViewport: `height`, `offsetTop`, `scale`). `bottom`:
 * how much of the page's bottom is under the keyboard; `top`: how far the page has been slid up to show the text box.
 * Both 0 when no keyboard is open, and while the page is zoomed in with two fingers (that shows less of it too).
 */
export function keyboardGap({ layoutHeight, height, offsetTop = 0, scale = 1 }) {
  const none = { top: 0, bottom: 0 };
  if (!(layoutHeight > 0) || !(height > 0) || scale > 1.05) return none;
  const top = Math.max(0, Math.round(offsetTop));
  const bottom = Math.round(layoutHeight - height - top);
  return bottom < KEYBOARD_MIN ? none : { top, bottom };
}

/**
 * Keeps --keyboard-top and --keyboard-bottom on the page up to date while the keyboard opens and closes (from the
 * browser's visual viewport; nothing where there is none). Returns a function that stops it.
 */
export function watchKeyboard(win = window) {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  const style = win.document.documentElement.style;
  let last = '';
  const update = () => {
    const { top, bottom } = keyboardGap({ layoutHeight: win.innerHeight, height: vv.height, offsetTop: vv.offsetTop, scale: vv.scale });
    const now = `${top}/${bottom}`;
    if (now === last) return;
    last = now;
    style.setProperty('--keyboard-top', `${top}px`);
    style.setProperty('--keyboard-bottom', `${bottom}px`);
  };
  update();
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  return () => {
    vv.removeEventListener('resize', update);
    vv.removeEventListener('scroll', update);
  };
}
