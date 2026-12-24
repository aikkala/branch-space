import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clearUsual, loadUsual, saveUsual, usualBox } from './chatPlacement.js';

// The put-back button in the bar of every movable window (the chat, and each Window: the Console, the task list, the
// branch panel, Code Space's panel). A click puts the window in its usual place: the one the person set, if any (fitted
// into the page), else its built-in one. A right-click, or a long press on a touch screen, opens a small menu to make
// where the window is now its usual place, or to go back to the built-in one. The places are kept in chatPlacement.js.

const LONG_PRESS_MS = 500;

/**
 * The put-back button. `id` names the window's usual place ('chat', 'console', …); `what` is how its hover text names
 * the window ("the chat", "this window"); `current()` gives the window's box now (where it is drawn) and `area()` the
 * size of the area it is placed in (`{ W, H }`); `min` its smallest size. `onPlace(box)` moves the window: a box, or
 * null for its built-in place. `className`, `icon`, `label`: the button's look and its aria-label.
 */
export function UsualPlaceButton({ id, what = 'this window', current, area, min, onPlace, className, icon, label }) {
  const button = useRef(null);
  const menu = useRef(null);
  const [at, setAt] = useState(null); // where the menu is, while it is open
  const [hasUsual, setHasUsual] = useState(false);
  const press = useRef(null); // the long press's timer, and whether it opened the menu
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
  useEffect(() => () => clearTimeout(press.current?.timer), []);

  const showMenu = () => {
    const r = button.current?.getBoundingClientRect();
    if (!r) return;
    setHasUsual(!!loadUsual(id));
    setAt({ left: Math.max(4, Math.min(r.left, window.innerWidth - 284)), top: Math.min(r.bottom + 4, window.innerHeight - 120) });
  };
  const close = () => {
    setAt(null);
    button.current?.focus();
  };
  const putBack = () => {
    const a = area();
    onPlace(a ? usualBox(id, a.W, a.H, min) : null);
  };
  const makeUsual = () => {
    const box = current();
    if (box) saveUsual(id, box);
    setAt(null);
  };
  const builtIn = () => {
    clearUsual(id);
    setAt(null);
    onPlace(null);
  };

  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse') return;
    clearTimeout(press.current?.timer);
    press.current = { opened: false, timer: setTimeout(() => { press.current.opened = true; showMenu(); }, LONG_PRESS_MS) };
  };
  const endPress = () => clearTimeout(press.current?.timer);
  const onClick = (e) => {
    if (press.current?.opened) { // the long press opened the menu: the click that ends it doesn't also put the window back
      press.current = null;
      e.preventDefault();
      return;
    }
    putBack();
  };
  const onKeyDown = (e) => {
    const items = [...menu.current.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus();
    else if (e.key === 'ArrowUp') items[(i + items.length - 1) % items.length]?.focus();
    else if (e.key === 'Escape') close();
    else if (e.key === 'Tab') return setAt(null);
    else return undefined;
    e.preventDefault();
    e.stopPropagation();
    return undefined;
  };

  return (
    <>
      <button ref={button} type="button" className={`${className} usual-place-button`} aria-label={label} aria-haspopup="menu" aria-expanded={open}
              title={`Put ${what} back in its usual place (right-click or long-press to change where that is)`}
              onClick={onClick} onContextMenu={(e) => { e.preventDefault(); showMenu(); }}
              onPointerDown={onPointerDown} onPointerUp={endPress} onPointerCancel={endPress} onPointerLeave={endPress}>
        {icon}
      </button>
      {open && createPortal(
        <div ref={menu} className="dep-menu usual-place-menu" role="menu" aria-label="Its usual place" style={at} onKeyDown={onKeyDown}>
          <button type="button" className="menu-action" role="menuitem" onClick={makeUsual}
                  title={`From now on, put back sends ${what} here, at this size (in this browser, for every project)`}>
            Make this its usual place
          </button>
          {hasUsual && (
            <button type="button" className="menu-action" role="menuitem" onClick={builtIn}
                    title={`Forget the usual place you set and move ${what} to its built-in place`}>
              Back to the built-in place
            </button>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
