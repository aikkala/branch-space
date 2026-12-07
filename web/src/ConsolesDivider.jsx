import { useEffect, useRef } from 'react';
import { clampConsolesWidth } from './chatPlacement.js';

const KEY_STEP = 20;

/**
 * The line between the chat and its consoles, to drag (or move with the arrow keys) to give either side more room;
 * double-clicking it goes back to the usual widths. It sits in the console panel, whose width it changes:
 * `onWidth(w)` as it moves, `onDone(w)` once let go (null: the usual width), `onDragging(on)` while held.
 */
export function ConsolesDivider({ onWidth, onDone, onDragging }) {
  const stop = useRef(null); // ends the drag under way
  // (The panel can be folded away, or another chat picked, while the line is held.)
  useEffect(() => () => stop.current?.(), []);

  // The width now, and the width the chat and the consoles have between them.
  const measure = (el) => {
    const panel = el.parentElement;
    return { w: panel.getBoundingClientRect().width, bodyW: panel.parentElement.getBoundingClientRect().width };
  };

  const startDrag = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const { w, bodyW } = measure(e.currentTarget);
    const sx = e.clientX;
    let last = null;
    const move = (ev) => {
      const dx = ev.clientX - sx;
      if (last === null && Math.abs(dx) < 3) return; // a click on the line isn't a drag
      last = clampConsolesWidth(w - dx, bodyW);
      onWidth(last);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      stop.current = null;
      onDragging(false);
      if (last !== null) onDone(last);
    };
    stop.current = up;
    onDragging(true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const set = (w) => {
    onWidth(w);
    onDone(w);
  };
  const onKeyDown = (e) => {
    const step = e.key === 'ArrowLeft' ? KEY_STEP : e.key === 'ArrowRight' ? -KEY_STEP : 0;
    if (!step) return;
    e.preventDefault();
    const { w, bodyW } = measure(e.currentTarget);
    set(clampConsolesWidth(w + step, bodyW));
  };

  return (
    <div className="chat-split" role="separator" aria-orientation="vertical" aria-label="Width of the chat and the consoles"
         tabIndex={0} title="Drag to give the chat or the consoles more room; double-click for the usual widths"
         onPointerDown={startDrag} onKeyDown={onKeyDown} onDoubleClick={() => set(null)} />
  );
}
