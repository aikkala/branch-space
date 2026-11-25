import { useEffect, useState } from 'react';
import { nearEdge } from './edgeSwitch.js';

// Things the pointer may be over near the side without the button popping up over them (panels, windows, menus,
// the top bar's buttons): the button only shows over the open background, or over itself.
const KEEP_CLEAR = '.panel, .win, .win-dock, .modal, .backdrop, .tasks, .tasks-dock, .chat, .toasts, .topbar > *, button, input, select, textarea, a, [role="dialog"]';

/**
 * A tall button along one side of the page (`side`: 'left' or 'right') that slides into view when the pointer comes
 * close to that side, like swiping to the next screen. `active`: whether its view is the one on screen (otherwise
 * it stays hidden). `label`: its words; `title`: the longer tooltip; `onGo()` is called when it's clicked.
 */
export function EdgeSwitch({ side, active = true, label, title, onGo }) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!active) { setShown(false); return undefined; }
    const onMove = (e) => {
      // Not while dragging (e.g. a branch onto another to merge it).
      if (e.buttons) { setShown(false); return; }
      const near = nearEdge(e.clientX, window.innerWidth, side);
      const over = e.target instanceof Element ? e.target : null;
      const onSelf = !!over?.closest('.edge-switch');
      setShown(onSelf || (near && !over?.closest(KEEP_CLEAR)));
    };
    const onLeave = () => setShown(false);
    window.addEventListener('pointermove', onMove);
    document.documentElement.addEventListener('pointerleave', onLeave);
    return () => {
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    };
  }, [active, side]);

  if (!active) return null;
  return (
    <button type="button" className={`edge-switch ${side}${shown ? ' shown' : ''}`} onClick={onGo} title={title}
            aria-label={title ?? label} onFocus={() => setShown(true)} onBlur={() => setShown(false)}>
      <span className="edge-switch-arrow" aria-hidden="true">{side === 'left' ? '‹' : '›'}</span>
      <span className="edge-switch-label">{label}</span>
    </button>
  );
}
