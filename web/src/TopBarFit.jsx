import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { planTopBar, sideRooms, modesFor, arrangement, logoOnly, samePlan, MORE, FOLD_ORDER, ALWAYS_FOLDED } from './topbarFit.js';
import { phoneFolded } from './touch.js';

// Keeps the branch picture's top bar on one line whenever it fits: every button that may fold is drawn in a `.tb-item`
// marked with its key (`data-tb`), either in the bar or in the "More ▾" menu at its right end. After each render, and
// whenever the bar or a button changes size, the buttons are measured (the ones in the bar where they are, the folded
// ones as described below) and topbarFit.js works out which ones fold, whether the title
// shows only the logo, and whether the middle pair has to give up its place in the middle: first it moves off-centre
// a little to give a crowded side room, and only when that is not enough does it drop to a row of its own.
// The buttons in ALWAYS_FOLDED ("Go to…" and Settings) are always in the menu and never in the bar, so "More" always shows.
// In the menu, the buttons are drawn as plain menu rows, as wide as the menu (see .tb-more-menu in styles.css), so a
// folded button's width there says nothing about the room it would take in the bar: it is measured from a copy put
// for a moment in a hidden spot of the bar (.tb-measure, drawn by MoreMenu), where it has its bar look.

/** Where each button sits in the bar: the side it is on and its group there, from left to right. */
const LAYOUT = [
  { cell: '.topbar-start', groups: [['title'], ['clear']], separator: false },
  { cell: '.topbar-actions', groups: [['github', 'latest', 'send'], ['myversion', 'suggest', 'discard', 'update'], ['usage', MORE]], separator: true },
];

/** The thin line between two groups on the right: its 1px border and 10px padding (see .tb-group in styles.css). */
const SEPARATOR = 11;

const px = (v) => parseFloat(v) || 0;

/**
 * The bar's layout ('wide', 'two' or 'stacked', each maybe with '-logo', see topbarFit.js), the classes that draw it
 * (`className`, plus a `style` while the middle pair is off-centre), the keys folded into "More" right now, and `barRef` for the bar. `foldable` is read after every render: an object saying, for each key, whether that button
 * may fold (buttons that need the person's attention may not). On a `phone` the layout is 'phone' (the project and
 * "More" on one line, the chat and the Console under it) and every button that may fold is in "More".
 */
export function useTopBarFit(foldable, { phone = false } = {}) {
  const barRef = useRef(null);
  const foldableRef = useRef(foldable);
  foldableRef.current = foldable;
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  const [plan, setPlan] = useState({ mode: 'wide', folded: ALWAYS_FOLDED });
  // A new plan is set only when it differs from the one on show (`shown`), never "the same again" after each render: while
  // another update of the page waits (the windows' order raised twice at once, as "Ask Claude" does), React draws the
  // whole page once more for every setState, even one that keeps the state, and measuring after each of those drawings
  // never let the waiting update through ("Maximum update depth exceeded", a blank page).
  const shown = useRef(plan);
  shown.current = plan;
  const keep = useCallback((next) => {
    if (samePlan(shown.current, next)) return;
    shown.current = next;
    setPlan(next);
  }, []);

  const refit = useCallback(() => {
    if (phoneRef.current) {
      const folded = phoneFolded(foldableRef.current, FOLD_ORDER);
      keep({ mode: 'phone', folded: [...ALWAYS_FOLDED, ...folded.filter((key) => !ALWAYS_FOLDED.includes(key))] });
      return;
    }
    const bar = barRef.current;
    const middle = bar?.querySelector('.topbar-middle');
    if (!bar || !middle) return;
    const measure = bar.querySelector('.tb-measure');
    const width = (key) => {
      const el = key === MORE ? bar.querySelector('.tb-more-button') : bar.querySelector(`[data-tb="${key}"]`);
      if (!el) return 0;
      return measure && el.closest('.tb-more-menu') ? barWidth(el, measure) : el.getBoundingClientRect().width;
    };
    // The title's "Branch Space" wording hides in the "-logo" layouts, where it is still laid out, unseen, so it can be
    // measured (see .branch-topbar.logo-only in styles.css): the title is measured with and without it.
    const name = bar.querySelector('.title-name');
    const nameWidth = name ? name.getBoundingClientRect().width : 0;
    const nameShown = !!name && getComputedStyle(name).position !== 'absolute';
    const titleWidths = () => {
      const shown = width('title');
      return nameShown ? { width: shown, bare: Math.max(0, shown - nameWidth) } : { width: shown + nameWidth, bare: shown };
    };
    const barStyle = getComputedStyle(bar);
    const sides = [];
    for (const side of LAYOUT) {
      const cell = bar.querySelector(side.cell);
      if (!cell) return;
      const group = cell.querySelector('.tb-group');
      sides.push({
        itemGap: group ? px(getComputedStyle(group).columnGap) : 0,
        groupGap: px(getComputedStyle(cell).columnGap) + (side.separator ? SEPARATOR : 0),
        groups: side.groups.map((keys) => keys.map((key) => ({
          key, foldable: !!foldableRef.current?.[key], ...(key === 'title' ? titleWidths() : { width: width(key) }),
        }))),
      });
    }
    const outer = bar.getBoundingClientRect().width;
    const inner = outer - px(barStyle.paddingLeft) - px(barStyle.paddingRight);
    const gap = px(barStyle.columnGap);
    const middleWidth = middle.getBoundingClientRect().width;
    const next = planTopBar({ modes: modesFor(outer), inner, middle: middleWidth, gap, sides, always: ALWAYS_FOLDED });
    // Off-centre, the columns get explicit widths: the two sides share what the middle pair and the gaps leave.
    if (next.shift) {
      const [leftRoom, rightRoom] = sideRooms(next.mode, { inner, middle: middleWidth, gap }, next.shift);
      next.columns = `minmax(0, ${leftRoom}px) auto minmax(0, ${rightRoom}px)`;
    }
    keep(next);
  }, [keep]);

  // Measure after every render: buttons come and go with the project's state.
  useLayoutEffect(() => { refit(); });

  // …and when the window, or a button on its own (a label that counts time, say), changes size.
  const observer = useRef(null);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    observer.current = new ResizeObserver(() => refit());
    return () => observer.current?.disconnect();
  }, [refit]);
  useLayoutEffect(() => {
    const ro = observer.current;
    const bar = barRef.current;
    if (!ro || !bar) return;
    ro.observe(bar);
    bar.querySelectorAll('[data-tb]').forEach((el) => ro.observe(el));
  });

  // The bar's classes: how its parts are arranged, and `logo-only` when the title's wording is hidden.
  const className = `${arrangement(plan.mode)}${logoOnly(plan.mode) ? ' logo-only' : ''}`;
  // `style` is set only while the middle pair is off-centre (see planTopBar).
  const style = plan.columns ? { gridTemplateColumns: plan.columns } : undefined;
  return { mode: plan.mode, className, style, folded: plan.folded, barRef };
}

/**
 * How wide a button folded into "More" (`el`, its `.tb-item`) would be in the bar: a copy of it is put in the bar's
 * hidden measuring spot (`measure`, where the bar's button styles apply and the menu's don't), measured and taken out
 * again before anything is drawn. (Windows a button opened, drawn inside it, are left out of the copy.)
 */
function barWidth(el, measure) {
  const copy = el.cloneNode(true);
  copy.removeAttribute('data-tb');
  copy.querySelectorAll('.backdrop').forEach((b) => b.remove());
  measure.appendChild(copy);
  const width = copy.getBoundingClientRect().width;
  copy.remove();
  return width;
}

/** Closes a small menu (`close`) on a press outside `ref` or on Escape, while it is `open`. */
export function useMenuDismiss(open, close, ref) {
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => !ref.current?.contains(e.target) && close();
    const esc = (e) => e.key === 'Escape' && close();
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open, close, ref]);
}

/**
 * The "More ▾" button at the right end of the top bar and its menu, holding "Go to…", Settings and the buttons that
 * don't fit (`children`, in the branch picture's bar in groups, see TOPBAR_MENU_ORDER in App.jsx). Shown only when something
 * is folded (`count`), which with ALWAYS_FOLDED is always. The menu stays drawn while closed, only hidden, so the
 * windows its buttons open stay open after the menu closes. Next to it, the hidden spot where useTopBarFit measures
 * the folded buttons at their bar width (`.tb-measure`).
 */
export function MoreMenu({ count, children }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!count) setOpen(false);
  }, [count]);
  useMenuDismiss(open, close, ref);
  // Picking a button in the menu closes it, except the usage button, which opens its own small menu here, and
  // anything in a window one of the buttons opened.
  const picked = (e) => {
    if (e.target.closest('button') && !e.target.closest('.backdrop, .usage-limits')) setOpen(false);
  };
  return (
    <span className={`tb-more${count ? '' : ' idle'}`} ref={ref}>
      <button
        className={`fit tb-more-button${open ? ' active' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="true"
        aria-expanded={open}
        tabIndex={count ? undefined : -1}
        title={'"Go to…", Settings and the buttons that don\'t fit in the bar right now'}
      >
        More <span className="caret" aria-hidden="true">▾</span>
      </button>
      <div className={`tb-more-menu tb-menu${open ? ' open' : ''}`} onClick={picked}>
        {children}
      </div>
      <span className="tb-measure" aria-hidden="true" />
    </span>
  );
}
