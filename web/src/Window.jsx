import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clampBox, loadBox, moveBox, resizeBox, saveBox } from './chatPlacement.js';
import { PHONE_QUERY, SIDEWAYS_QUERY } from './touch.js';
import { windowZ } from './windowOrder.js';
import { UsualPlaceButton } from './UsualPlace.jsx';

// Movable, resizable windows that can be made small. Every window (the dialogs, the side panel, the task list, the
// panel in Code Space) is drawn in a `Window`: a thin bar along its top (and its title) moves it, its edges and
// corners resize it. The bar holds the same buttons as the chat: "–" folds it into a tab at the bottom of the screen,
// "put back" returns a moved window to its usual place (the one the person set, see UsualPlace.jsx, or its built-in one), "full screen" makes it fill the page, and "×" closes it.
// A folded window stays open (nothing typed in it is lost) while the rest of the page can be used; clicking its tab
// brings it back.
// On a phone (see usePhone) windows are not moved or resized: styles.css shows them as full-screen or bottom sheets,
// with only "–" and a large "×" in their bar.

const RESIZE_EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const MIN = { w: 260, h: 140 };
const SHOW_EVENT = 'branch-space-show-window';

/**
 * Which of the page's windows is in front (see windowOrder.js): `{ order, raise(name) }`, kept by App. Without it
 * (Code Space's panel, the dialogs) a window keeps the z-index styles.css gives it.
 */
export const WindowOrder = createContext(null);

/**
 * A window's place among the page's windows, like on a desktop. `layer` is its name in windowOrder.js (null: it
 * takes no part), `ref` its element. Gives `style` (its z-index, as `--win-z`, which styles.css uses within the
 * windows' band; a full-screen window and the phone layouts keep their own), `raise()` to bring it forward, and
 * `handlers` for its element: pressing anywhere in it (its bar, a resize grip, a button) or focusing something in it
 * (typing) brings it forward. So does clicking into a web page shown inside it, whose clicks the page doesn't hear.
 */
export function useWindowLayer(layer, ref) {
  const ctx = useContext(WindowOrder);
  const order = ctx?.order;
  const raiseIn = ctx?.raise;
  const z = layer && order ? windowZ(order, layer) : null;
  const raise = useCallback(() => {
    if (layer) raiseIn?.(layer);
  }, [layer, raiseIn]);
  useEffect(() => {
    if (!layer || !raiseIn) return undefined;
    // (The page loses focus to the web page's frame: see, once focus has moved, whether that frame is in this window.)
    let t = null;
    const onBlur = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const a = document.activeElement;
        if (a?.tagName === 'IFRAME' && ref?.current?.contains(a)) raiseIn(layer);
      }, 0);
    };
    window.addEventListener('blur', onBlur);
    return () => {
      clearTimeout(t);
      window.removeEventListener('blur', onBlur);
    };
  }, [layer, raiseIn, ref]);
  return {
    z,
    raise,
    style: z == null ? null : { '--win-z': z },
    handlers: layer && raiseIn ? { onPointerDownCapture: raise, onFocusCapture: raise } : {},
  };
}

/** Bring back a folded window with this `name` (for buttons that open a window that may be folded away). */
export function showWindow(name) {
  window.dispatchEvent(new CustomEvent(SHOW_EVENT, { detail: name }));
}

const phoneNow = () => typeof window !== 'undefined' && !!window.matchMedia?.(PHONE_QUERY).matches;

/** Whether a phone is turned sideways right now (see SIDEWAYS_QUERY in touch.js). */
export function useSidewaysPhone() {
  const [on, setOn] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(SIDEWAYS_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(SIDEWAYS_QUERY);
    if (!mq) return undefined;
    const update = () => setOn(mq.matches);
    update();
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, []);
  return on;
}

/** Whether the page is phone-sized right now (see PHONE_WIDTH in touch.js), kept up to date as it turns or resizes. */
export function usePhone() {
  const [phone, setPhone] = useState(phoneNow);
  useEffect(() => {
    const mq = window.matchMedia?.(PHONE_QUERY);
    if (!mq) return undefined;
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return phone;
}

/** The row at the bottom of the screen holding the tabs of folded windows. */
function dock() {
  let el = document.querySelector('.win-dock');
  if (!el) {
    el = document.createElement('div');
    el.className = 'win-dock';
    document.body.appendChild(el);
  }
  return el;
}

/**
 * A folded window's tab. `onShow` brings the window back; `onClose` (optional) closes it from the tab.
 * Used by Window, and by the chat panel, which places itself.
 */
export function WindowTab({ title, onShow, onClose }) {
  return createPortal(
    <span className="win-tab">
      <button className="win-tab-show" onClick={onShow} title="Show this window again">
        <span aria-hidden="true">▴</span> <span className="win-tab-text">{title || 'Window'}</span>
      </button>
      {onClose && <button className="win-tab-close" onClick={onClose} aria-label="Close" title="Close">×</button>}
    </span>,
    dock(),
  );
}

/**
 * Where a window is, whether it is folded away and whether it fills the page. `id` (optional) remembers where it was moved in this browser;
 * `name` lets `showWindow(name)` bring it back; a change of `restoreKey` (for example another branch picked) brings
 * it back too. Modal holds one of these so that its dimmed background folds away with it.
 */
export function useWindow({ id, name, restoreKey } = {}) {
  const [minimised, setMinimised] = useState(false);
  const [full, setFull] = useState(false);
  const [box, setBoxState] = useState(() => (id ? loadBox(id) : null));
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else setMinimised(false);
  }, [restoreKey]);
  useEffect(() => {
    if (!name) return undefined;
    const on = (e) => e.detail === name && setMinimised(false);
    window.addEventListener(SHOW_EVENT, on);
    return () => window.removeEventListener(SHOW_EVENT, on);
  }, [name]);
  const setBox = (b) => {
    setBoxState(b);
    if (id) saveBox(id, b);
  };
  return { minimised, setMinimised, full, setFull, box, setBox };
}

/** The size of the area a window is placed in (its positioned parent), kept up to date. */
function useArea(ref, active) {
  const [area, setArea] = useState(null);
  useEffect(() => {
    if (!active) return undefined;
    const measure = () => {
      const parent = ref.current?.offsetParent;
      setArea(parent ? { W: parent.clientWidth, H: parent.clientHeight } : { W: window.innerWidth, H: window.innerHeight });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [ref, active]);
  return area;
}

/** One of the window buttons' pictures (shared with the chat panel, so every window's buttons look the same). */
export const WinIcon = ({ d }) => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
export const ICON_MIN = 'M3 12h10';
export const ICON_DOCK = 'M2.5 2.5h11v11h-11zM6.5 2.5v11';
export const ICON_FULL = 'M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4';
export const ICON_SMALL = 'M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4';

/**
 * A window. `as` is the element to draw ('div' or 'aside'); `className` its usual classes ('modal', 'panel', …),
 * which decide where it sits until it is moved. `title` names its tab when folded (by default its first heading).
 * `onClose` (optional) adds the "×" button; `onMinimise` (optional) replaces folding into a tab, for windows that
 * have their own smaller form (the task list); `minimise={false}` leaves the button out. `flexBody` lays the contents out as a column, for windows whose
 * own scrolling part should fill the rest of the height. `follow` (a box) is where a window with a place of its own is drawn instead, while its owner moves it along with something else. `win` (from useWindow) when the owner needs the state.
 * `layer` (optional): its name among the page's windows (windowOrder.js); it then comes to the top of the others when
 * it is pressed, typed in, moved, resized, opened, unfolded or given something new to show (`restoreKey`).
 */
export function Window({ as: Tag = 'div', className = '', id, name, restoreKey, title, win: given, onClose, onMinimise, minimise = true, flexBody = false, follow = null, layer = null, style: baseStyle, children, ...rest }) {
  const own = useWindow({ id, name, restoreKey });
  const win = given ?? own;
  const { minimised, setMinimised, full, setFull, box, setBox } = win;
  const ref = useRef(null);
  const [dragging, setDragging] = useState(null);
  const [liveBox, setLiveBox] = useState(null);
  const [tabTitle, setTabTitle] = useState('');
  const area = useArea(ref, !!box);
  const phone = usePhone();
  const stack = useWindowLayer(layer, ref);
  const raise = stack.raise;
  // Opened, unfolded or showing something new (another branch picked): to the top.
  useEffect(() => {
    if (!minimised) raise();
  }, [restoreKey, minimised, raise]);

  // Drag the bar or the title to move the window, or an edge/corner (`edge`) to resize it. From its usual place,
  // the window starts from where it is drawn now.
  const startDrag = (e, edge) => {
    if (e.button !== 0 || full || phone) return;
    const el = ref.current;
    if (!edge) {
      if (e.target.closest('button, select, input, textarea, a, label')) return;
      const handle = e.target.closest('.win-bar, h2');
      if (!handle || handle.closest('.win') !== el) return;
    }
    const parent = el?.offsetParent;
    if (!parent) return;
    e.preventDefault();
    const pr = parent.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const W = parent.clientWidth;
    const H = parent.clientHeight;
    const start = { x: r.left - pr.left - parent.clientLeft, y: r.top - pr.top - parent.clientTop, w: r.width, h: r.height };
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = !!edge;
    let last = null;
    setDragging(edge || 'move');
    const move = (ev) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return; // a click on the title isn't a move
      moved = true;
      last = edge ? resizeBox(start, edge, dx, dy, W, H, MIN) : moveBox(start, dx, dy, W, H, MIN);
      setLiveBox(last);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDragging(null);
      setLiveBox(null);
      if (last) setBox(last);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const fold = () => {
    if (onMinimise) return onMinimise();
    setTabTitle(title || ref.current?.querySelector('h2')?.textContent?.trim() || '');
    setMinimised(true);
  };

  // Escape leaves full screen (unless a dialog is open on top; a dialog's own Escape is handled by Modal).
  useEffect(() => {
    if (!full || minimised || given) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.querySelector('.backdrop:not(.minimised)')) setFull(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full, minimised, given, setFull]);

  const toggleFull = () => setFull(!full);
  const shown = full || phone ? null : liveBox ?? (box && follow ? follow : box && area ? clampBox(box, area.W, area.H, MIN) : box);
  const placed = shown
    ? { ...baseStyle, left: shown.x, top: shown.y, width: shown.w, height: shown.h, right: 'auto', bottom: 'auto', maxHeight: 'none' }
    : baseStyle;
  const style = stack.style ? { ...placed, ...stack.style } : placed;
  const classes = `win ${className}${shown ? ' floating' : ''}${full ? ' full' : ''}${minimised ? ' minimised' : ''}${dragging ? ' dragging' : ''}${phone ? ' phone' : ''}`;

  return (
    <>
      <Tag {...rest} {...stack.handlers} ref={ref} className={classes} style={style} onPointerDown={(e) => startDrag(e)}>
        <div className="win-bar" onDoubleClick={(e) => { if (!phone && !e.target.closest('button')) toggleFull(); }}
             title={full ? 'Double-click to make this window smaller again' : 'Drag to move this window, or double-click to fill the page; drag its edges to change its size'}>
          <span className="win-grip" aria-hidden="true" />
          <span className="win-buttons">
            {minimise && (
              <button type="button" className="win-icon" onClick={fold} aria-label="Make smaller"
                      title={onMinimise ? 'Make smaller' : 'Fold this window away for now; it stays open as a tab at the bottom of the screen'}>
                <WinIcon d={ICON_MIN} />
              </button>
            )}
            {box && !full && !phone && (id ? (
              <UsualPlaceButton id={id} className="win-icon" icon={<WinIcon d={ICON_DOCK} />} label="Put the window back in its usual place"
                                what="this window" min={MIN} onPlace={setBox} current={() => shown} area={() => area} />
            ) : (
              <button type="button" className="win-icon" onClick={() => setBox(null)} aria-label="Put the window back in its usual place"
                      title="Put this window back in its usual place and size">
                <WinIcon d={ICON_DOCK} />
              </button>
            ))}
            {!phone && (
              <button type="button" className="win-icon" onClick={toggleFull} aria-label={full ? 'Leave full screen' : 'Full screen'}
                      title={full ? 'Make this window smaller again (Esc)' : 'Fill the page with this window'}>
                <WinIcon d={full ? ICON_SMALL : ICON_FULL} />
              </button>
            )}
            {onClose && (
              <button type="button" className="win-icon win-close" onClick={onClose} aria-label="Close" title="Close">×</button>
            )}
          </span>
        </div>
        <div className={`win-body${flexBody ? ' flex' : ''}`}>{children}</div>
        {!full && !phone && RESIZE_EDGES.map((edge) => (
          <div key={edge} className={`win-resize ${edge}`} onPointerDown={(e) => { e.stopPropagation(); startDrag(e, edge); }} aria-hidden="true" />
        ))}
      </Tag>
      {minimised && <WindowTab title={tabTitle} onShow={() => setMinimised(false)} onClose={onClose} />}
    </>
  );
}
