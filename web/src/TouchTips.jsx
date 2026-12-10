import { useEffect, useRef, useState } from 'react';

// On touch screens there is no mouse to point at things, so the explanations a mouse shows on pointing (an element's
// `title`, or an SVG <title>) would never be seen. Here they show in a small bubble instead: tapping something that
// does nothing else (a status word, a label) shows its explanation, and pressing and holding anything (a button, a
// branch's dot) does too, without doing what a tap would. Nothing changes for a mouse.

const HOLD_MS = 500;
const WOBBLE = 10; // px a finger may move and still count as holding still
const SHOW_MS = 6000;
const ACTIVE = 'button, a, input, select, textarea, summary, label, [role="button"]';

/** Sent to an element marked `data-hold-menu` when it is pressed and held, instead of showing its explanation: { x, y }. */
export const HOLD_EVENT = 'branch-space-hold';

/**
 * Ignore the click a browser sends just after a finger lifts (within `ms`). For taps handled on the pointer going up
 * (a branch's end-dot): what they open lands under the finger, and that click would otherwise press a button in it.
 */
export function swallowNextClick(ms = 600) {
  const stop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    done();
  };
  const done = () => {
    clearTimeout(timer);
    document.removeEventListener('click', stop, true);
  };
  const timer = setTimeout(done, ms);
  document.addEventListener('click', stop, true);
}

/** The nearest element from `el` up that carries an explanation, and the explanation. */
function explained(el) {
  for (let at = el; at && at !== document.body; at = at.parentNode) {
    if (at.nodeType !== 1) continue;
    const title = at.getAttribute('title');
    if (title?.trim()) return { el: at, text: title.trim() };
    if (at instanceof SVGElement) {
      const t = [...at.children].find((c) => c.tagName.toLowerCase() === 'title');
      if (t?.textContent?.trim()) return { el: at, text: t.textContent.trim() };
    }
  }
  return null;
}

/** The bubble showing what a mouse would show on pointing, for touch screens. Mounted once on the page. */
export function TouchTips() {
  const [tip, setTip] = useState(null); // { text, x, y }
  const hide = useRef(null);
  useEffect(() => {
    let hold = null; // { timer, x, y, target, held }
    let swallowClick = 0;
    const show = (found, x, y) => {
      clearTimeout(hide.current);
      setTip({ text: found.text, x, y });
      hide.current = setTimeout(() => setTip(null), SHOW_MS);
    };
    const down = (e) => {
      if (e.pointerType !== 'touch') return;
      setTip(null);
      const target = e.target;
      const x = e.clientX;
      const y = e.clientY;
      hold = { x, y, target, held: false };
      swallowClick = 0; // (a new touch: its own tap counts)
      hold.timer = setTimeout(() => {
        // Something with a menu of its own for this (a Console tab) shows that instead.
        const own = target.closest?.('[data-hold-menu]');
        if (own && hold) {
          hold.held = true;
          swallowClick = Date.now();
          own.dispatchEvent(new CustomEvent(HOLD_EVENT, { bubbles: true, detail: { x, y } }));
          return;
        }
        const found = explained(target);
        if (!found || !hold) return;
        hold.held = true;
        swallowClick = Date.now();
        show(found, x, y);
      }, HOLD_MS);
    };
    const move = (e) => {
      if (hold && e.pointerType === 'touch' && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > WOBBLE) {
        clearTimeout(hold.timer);
        hold = null;
      }
    };
    const up = (e) => {
      if (!hold || e.pointerType !== 'touch') return;
      clearTimeout(hold.timer);
      const { target, held, x, y } = hold;
      hold = null;
      if (held) swallowClick = Date.now(); // (however long it was held)
      if (held || e.type === 'pointercancel') return;
      // A tap on something that does nothing else, outside the branch picture (whose dots and names do something).
      if (target.closest?.(ACTIVE) || target.closest?.('svg')) return;
      const found = explained(target);
      if (found && !found.el.closest(ACTIVE)) show(found, x, y);
    };
    // After holding, the tap that the browser still sends is not a press of what was held.
    const click = (e) => {
      if (swallowClick && Date.now() - swallowClick < 1500) {
        e.preventDefault();
        e.stopPropagation();
      }
      swallowClick = 0;
    };
    // The phone's own menu for a long press (copy, open link…) would cover the bubble.
    const menu = (e) => {
      if (hold?.held || (swallowClick && Date.now() - swallowClick < 1500)) e.preventDefault();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    document.addEventListener('click', click, true);
    document.addEventListener('contextmenu', menu, true);
    return () => {
      clearTimeout(hide.current);
      if (hold) clearTimeout(hold.timer);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('contextmenu', menu, true);
    };
  }, []);
  if (!tip) return null;
  const below = tip.y < 140;
  const width = Math.min(320, window.innerWidth - 24);
  const left = Math.max(12, Math.min(window.innerWidth - width - 12, tip.x - width / 2));
  return (
    <div className={`touch-tip${below ? ' below' : ''}`} role="tooltip" onClick={() => setTip(null)}
         style={{ left, width, top: below ? tip.y + 28 : tip.y - 28 }}>
      {tip.text}
    </div>
  );
}
