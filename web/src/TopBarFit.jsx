import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { planTopBar, modesFor, MORE, FOLD_ORDER } from './topbarFit.js';
import { phoneFolded } from './touch.js';

// Keeps the branch picture's top bar on one line: every button that may fold is drawn in a `.tb-item` marked with
// its key (`data-tb`), either in the bar or in the "More ▾" menu at its right end. After each render, and whenever
// the bar or a button changes size, the buttons are measured where they are (the menu is laid out even while it is
// closed, so folded buttons can be measured too) and topbarFit.js works out which ones fold, and whether the middle
// pair has to give up its place in the middle (only when the buttons that never fold need the room).

/** Where each button sits in the bar: the side it is on and its group there, from left to right. */
const LAYOUT = [
  { cell: '.topbar-start', groups: [['title'], ['clear', 'trying', 'testcopies']], separator: false },
  { cell: '.topbar-actions', groups: [['github', 'latest', 'send'], ['myversion', 'suggest', 'update'], ['usage', 'settings', MORE]], separator: true },
];

/** The thin line between two groups on the right: its 1px border and 10px padding (see .tb-group in styles.css). */
const SEPARATOR = 11;

const px = (v) => parseFloat(v) || 0;

/**
 * The bar's layout ('wide', 'two' or 'stacked', see topbarFit.js) and the keys folded into "More" right now, and
 * `barRef` for the bar. `foldable` is read after every render: an object saying, for each key, whether that button
 * may fold (buttons that need the person's attention may not). On a `phone` the layout is 'phone' (the project and
 * "More" on one line, PRs & issues and the chat under it) and every button that may fold is in "More".
 */
export function useTopBarFit(foldable, { phone = false } = {}) {
  const barRef = useRef(null);
  const foldableRef = useRef(foldable);
  foldableRef.current = foldable;
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  const [plan, setPlan] = useState({ mode: 'wide', folded: [] });

  const refit = useCallback(() => {
    if (phoneRef.current) {
      const next = { mode: 'phone', folded: phoneFolded(foldableRef.current, FOLD_ORDER) };
      setPlan((prev) => (prev.mode === next.mode && prev.folded.join() === next.folded.join() ? prev : next));
      return;
    }
    const bar = barRef.current;
    const middle = bar?.querySelector('.topbar-middle');
    if (!bar || !middle) return;
    const width = (key) => {
      const el = key === MORE ? bar.querySelector('.tb-more-button') : bar.querySelector(`[data-tb="${key}"]`);
      return el ? el.getBoundingClientRect().width : 0;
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
        groups: side.groups.map((keys) => keys.map((key) => ({ key, width: width(key), foldable: !!foldableRef.current?.[key] }))),
      });
    }
    const outer = bar.getBoundingClientRect().width;
    const next = planTopBar({
      modes: modesFor(outer),
      inner: outer - px(barStyle.paddingLeft) - px(barStyle.paddingRight),
      middle: middle.getBoundingClientRect().width,
      gap: px(barStyle.columnGap),
      sides,
    });
    setPlan((prev) => (prev.mode === next.mode && prev.folded.join() === next.folded.join() ? prev : next));
  }, []);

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

  return { mode: plan.mode, folded: plan.folded, barRef };
}

/**
 * The "More ▾" button at the right end of the top bar and its menu, holding the buttons that don't fit (`children`).
 * Shown only when something is folded (`count`). The menu stays drawn while closed, only hidden, so the folded
 * buttons can be measured and the windows they open stay open after the menu closes.
 */
export function MoreMenu({ count, children }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!count) setOpen(false);
  }, [count]);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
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
        title="More buttons that don't fit in the bar right now"
      >
        More <span className="caret" aria-hidden="true">▾</span>
      </button>
      <div className={`tb-more-menu${open ? ' open' : ''}`} onClick={picked}>
        {children}
      </div>
    </span>
  );
}
