import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clampShare, DIVIDER, keyShare, LAYOUTS, MIN_HALF } from './consoleSplit.js';

// The controls of the Console's split view (see Console.jsx, and consoleSplit.js for which tab shows in which half):
// the "Split" button with its small menu, and the divider between the two halves.

const ICONS = { side: 'M2 3h12v10H2zM8 3v10', stack: 'M2 3h12v10H2zM2 8h12' };
const SplitIcon = ({ layout }) => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
    <path d={ICONS[layout]} />
  </svg>
);

/**
 * "Split": a menu with "Side by side" and "Top and bottom", and "Unsplit" while the Console is split. `layout`: the
 * one picked (null while not split); `squeezed`: side by side is picked but shown top and bottom for lack of room.
 */
export function SplitButton({ layout, squeezed, disabled, onSplit, onUnsplit }) {
  const button = useRef(null);
  const menu = useRef(null);
  const [at, setAt] = useState(null); // where the menu is, while it is open
  const close = (focus = true) => {
    setAt(null);
    if (focus) button.current?.focus();
  };
  const open = !!at;
  useEffect(() => {
    if (!open) return undefined;
    menu.current?.querySelector('button')?.focus();
    const away = (e) => !menu.current?.contains(e.target) && !button.current?.contains(e.target) && setAt(null);
    const shut = () => setAt(null);
    window.addEventListener('pointerdown', away);
    window.addEventListener('resize', shut);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('resize', shut);
    };
  }, [open]);
  const toggle = () => {
    if (open) return close();
    const r = button.current.getBoundingClientRect();
    return setAt({ left: Math.max(4, Math.min(r.left, window.innerWidth - 270)), top: r.bottom + 4 });
  };
  const pick = (act) => {
    close();
    act();
  };
  const onKeyDown = (e) => {
    const items = [...menu.current.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') items[(i + 1) % items.length].focus();
    else if (e.key === 'ArrowUp') items[(i + items.length - 1) % items.length].focus();
    else if (e.key === 'Escape') close();
    else if (e.key === 'Tab') setAt(null);
    else return;
    if (e.key === 'Tab') return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <>
      <button ref={button} type="button" className={`term-add term-split${layout ? ' active' : ''}`} disabled={disabled} onClick={toggle}
              aria-haspopup="menu" aria-expanded={open}
              title={layout ? 'Change how the two halves sit, or go back to one view' : 'See two tabs at the same time'}>
        <SplitIcon layout={layout ?? 'side'} /> Split
      </button>
      {open && createPortal(
        <div ref={menu} className="dep-menu console-split-menu" role="menu" aria-label="Split the Console" style={at} onKeyDown={onKeyDown}>
          {LAYOUTS.map((l) => (
            <button key={l.id} type="button" className="menu-action" role="menuitemradio" aria-checked={layout === l.id} onClick={() => pick(() => onSplit(l.id))}>
              <SplitIcon layout={l.id} /> {l.label}{layout === l.id && <span className="console-split-on" aria-hidden="true"> ✓</span>}
              {l.id === 'side' && squeezed && <span className="menu-hint">Shown top and bottom until the Console is wide enough</span>}
            </button>
          ))}
          {layout && <button type="button" className="menu-action console-unsplit" role="menuitem" onClick={() => pick(onUnsplit)}>Unsplit</button>}
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * The divider between the halves, in `layout` ('side' or 'stack'): dragged with the mouse or a finger, or moved with the
 * arrow keys (Home and End: as far as it goes; a double-click: back to the middle). `share`: the first half's share now;
 * `onLive(share)` while it is dragged (null when that stops), `onShare(share)` where it ends up.
 */
export function SplitDivider({ layout, share, onLive, onShare }) {
  const el = useRef(null);
  const stop = useRef(null);
  const live = useRef(onLive);
  live.current = onLive;
  // (The halves can go, or change sides, in the middle of a drag.)
  useLayoutEffect(() => () => stop.current?.(), [layout]);
  const side = layout === 'side';
  const size = () => {
    const r = el.current.parentElement.getBoundingClientRect();
    return side ? { from: r.left, total: r.width } : { from: r.top, total: r.height };
  };
  const startDrag = (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    stop.current?.();
    const pointer = e.pointerId;
    const own = el.current.getBoundingClientRect();
    const grabbed = side ? e.clientX - own.left : e.clientY - own.top;
    el.current.focus({ preventScroll: true });
    el.current.setPointerCapture?.(pointer); // (also over a picture or a web page, or outside the browser)
    let now = null;
    const move = (ev) => {
      if (ev.pointerId !== pointer) return;
      const { from, total } = size();
      now = clampShare(((side ? ev.clientX : ev.clientY) - grabbed - from) / Math.max(1, total - DIVIDER), total, MIN_HALF[layout]);
      live.current(now);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      stop.current = null;
      live.current(null);
    };
    const up = (ev) => {
      if (ev.pointerId !== pointer) return;
      end();
      if (now != null) onShare(now);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    stop.current = end;
  };
  const onKeyDown = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const next = keyShare(share, e.key, layout, size().total);
    if (next == null) return;
    e.preventDefault();
    onShare(next);
  };
  return (
    <div ref={el} className={`console-divider ${layout}`} role="separator" tabIndex={0} aria-orientation={side ? 'vertical' : 'horizontal'}
         aria-label="Size of the two halves" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}
         title={`Drag to resize the two halves, or use the ${side ? 'left and right' : 'up and down'} arrow keys (double-click: make them the same size)`}
         onPointerDown={startDrag} onKeyDown={onKeyDown} onDoubleClick={() => onShare(0.5)} />
  );
}
