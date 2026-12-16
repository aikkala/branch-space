import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';
import { HOLD_EVENT } from './TouchTips.jsx';
import { UsedTags } from './RunDeps.jsx';
import { useQueuePaused } from './Slots.jsx';
import { TAB_NAME_MAX, dropBefore, edgeSpeed, movedOrder, newTabName, openTabs, steppedOrder, tabBusy, tabRuns, tabTitle } from './consoleTabs.js';

// The row of the Console's open tabs (see Console.jsx). A click shows a tab. The person can put the tabs in another
// order: by dragging one with the mouse (a bar shows where it will land, and the row slides when the mouse is at its
// end), with Ctrl+Shift+Left/Right on the focused tab, or on a touch screen, where a finger slides the row, by pressing
// and holding a tab, which offers "Move left" and "Move right". The server keeps the order with the project and tells
// every open page; it is only how the row looks (the queue, the jobs and the tab on show stay as they are).
// A tab can also be named: a double-click on it, F2 on the focused tab, or "Rename" in its menu (a right-click, or a
// press and hold on a touch screen) turns its name into a text field; Enter keeps the name, Escape leaves it, and an
// empty name goes back to showing the command.

const DRAG_START = 5; // px the mouse moves before a press becomes a drag, so a plain click still just shows the tab
const SETTLE_MS = 500; // how long the order chosen here stays after the server has it, until its news is in

/** Slide `row` so that its tab `el` is in sight. */
function reveal(row, el) {
  if (!row || !el) return;
  const r = row.getBoundingClientRect();
  const e = el.getBoundingClientRect();
  if (e.left < r.left) row.scrollLeft -= r.left - e.left + 8;
  else if (e.right > r.right) row.scrollLeft += e.right - r.right + 8;
}

/** The order chosen here, shown at once while the server saves it: [tabs in that order, move(next ids, id, before)]. */
function useOwnOrder(tabs, toast) {
  const [own, setOwn] = useState(null);
  const sending = useRef(0);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const shown = own ? openTabs(tabs, own) : tabs;
  const move = async (next, id) => {
    clearTimeout(timer.current);
    setOwn(next);
    sending.current += 1;
    let wait = SETTLE_MS;
    try {
      await api(`/api/console/tabs/${encodeURIComponent(id)}/move`, { before: next[next.indexOf(id) + 1] ?? null });
    } catch (err) {
      wait = 0;
      toast?.(err.message, 'error');
    }
    sending.current -= 1;
    if (sending.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOwn(null), wait);
  };
  return [shown, move];
}

/**
 * The row: `tabs` (the open ones, in order), `jobs`, the id of the one on show (`active`, if any; while the Console is
 * split, the active half's, and `other` the other half's) and `onPick(id)`.
 */
export function ConsoleTabRow({ tabs: saved, jobs, active, other = null, onPick, toast }) {
  const [tabs, send] = useOwnOrder(saved, toast);
  // (While the queue is paused, a waiting tab says so.)
  const paused = useQueuePaused();
  const ids = tabs.map((t) => t.id);
  const row = useRef(null);
  const [drag, setDrag] = useState(null); // { id, before }: the tab being dragged and the one it would land before (null: the end)
  const [menu, setMenu] = useState(null); // { id, x, y }: the tab pressed and held (or right-clicked), and where
  const [renaming, setRenaming] = useState(null); // the id of the tab whose name is being typed
  const stopDrag = useRef(null);
  const dragged = useRef(false);
  const follow = useRef(null); // the tab just moved, to keep in sight (and focused, when moved with the keyboard)
  const movable = tabs.length > 1;

  const tabEl = (id) => [...(row.current?.children ?? [])].find((el) => el.dataset.tab === id);
  const move = (id, next, focus = false) => {
    if (next === ids) return;
    follow.current = { id, focus };
    send(next, id);
  };
  // What the drag's own listeners, set when it began, call when it ends: with the tabs as they are by then.
  const drop = useRef(null);
  drop.current = (id, before) => move(id, movedOrder(ids, id, before));

  // The tab on show comes in sight when it changes; a moved one stays in sight (moving it took the focus off it).
  useLayoutEffect(() => {
    if (active) reveal(row.current, tabEl(active));
  }, [active]);
  const orderKey = ids.join(' ');
  useLayoutEffect(() => {
    const f = follow.current;
    follow.current = null;
    const el = f && tabEl(f.id);
    if (!el) return;
    if (f.focus) el.focus({ preventScroll: true });
    reveal(row.current, el);
  }, [orderKey]);
  useEffect(() => () => stopDrag.current?.(), []);

  // A finger's press and hold (TouchTips.jsx notices it, and that the finger didn't slide the row instead).
  useEffect(() => {
    const el = row.current;
    const held = (e) => setMenu({ id: e.target.closest('[data-tab]')?.dataset.tab, ...e.detail });
    el.addEventListener(HOLD_EVENT, held);
    return () => el.removeEventListener(HOLD_EVENT, held);
  }, []);

  const startDrag = (e, id) => {
    dragged.current = false;
    if (e.button !== 0 || e.pointerType === 'touch' || !movable) return;
    stopDrag.current?.();
    const pressed = e.currentTarget;
    const pointer = e.pointerId;
    const from = e.clientX;
    let x = from;
    let frame = 0;
    let last = 0;
    let before = null;
    const aim = () => {
      before = dropBefore([...row.current.children].map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.dataset.tab, left: r.left, right: r.right };
      }), x);
      setDrag((d) => (d?.id === id && d.before === before ? d : { id, before }));
    };
    // While the mouse is at the end of the row, the row keeps sliding, also when the mouse holds still.
    const slide = (now) => {
      const r = row.current.getBoundingClientRect();
      const was = row.current.scrollLeft;
      row.current.scrollLeft = was + (edgeSpeed(x, r.left, r.right) * Math.min(50, now - last)) / 1000;
      last = now;
      if (row.current.scrollLeft !== was) aim();
      frame = requestAnimationFrame(slide);
    };
    const onMove = (ev) => {
      if (ev.pointerId !== pointer) return;
      x = ev.clientX;
      if (!dragged.current) {
        if (Math.abs(x - from) < DRAG_START) return;
        dragged.current = true;
        // (Also while the mouse is over a web page shown in the Console, or outside the browser.)
        if (pressed.isConnected) pressed.setPointerCapture?.(pointer);
        last = performance.now();
        frame = requestAnimationFrame(slide);
      }
      aim();
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      stopDrag.current = null;
      setDrag(null);
    };
    const onUp = (ev) => {
      if (ev.pointerId !== pointer) return;
      const moved = dragged.current;
      stop();
      if (moved) drop.current(id, before);
    };
    const onCancel = (ev) => ev.pointerId === pointer && stop();
    const onKey = (ev) => {
      if (ev.key !== 'Escape' || !dragged.current) return;
      ev.preventDefault();
      ev.stopPropagation();
      stop();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    stopDrag.current = stop;
  };

  // Save the name typed for tab `id` (nothing is sent when it didn't change), then put the row as it was.
  const rename = async (id, typed) => {
    setRenaming(null);
    const t = tabs.find((x) => x.id === id);
    const name = t && typed != null ? newTabName(t, typed) : null;
    if (name == null) return;
    try {
      await api(`/api/console/tabs/${encodeURIComponent(id)}/rename`, { name });
    } catch (err) {
      toast?.(err.message, 'error');
    }
  };

  const onKeyDown = (e, id) => {
    if (e.key === 'F2' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      setRenaming(id);
      return;
    }
    if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    move(id, steppedOrder(ids, id, e.key === 'ArrowLeft' ? -1 : 1), true);
  };

  // The mark: nothing while the tab would land where it already is.
  const lands = !!drag && movedOrder(ids, drag.id, drag.before) !== ids;
  const held = menu && tabs.find((t) => t.id === menu.id);
  return (
    <>
      <div ref={row} className={`term-tabs${drag ? ' dragging' : ''}`} role="tablist" aria-label="The Console's jobs" aria-multiselectable={!!other || undefined}>
        {tabs.map((t, i) => {
          const busy = tabBusy(t, jobs);
          const command = tabRuns(t, jobs).at(-1)?.command ?? '';
          const latest = tabRuns(t, jobs).at(-1);
          const queued = latest?.status === 'queued';
          // (A terminal, the person's own shell: marked as one, with no spinner however long it stays open.)
          const shell = latest?.terminal ?? null;
          const on = t.id === active;
          const also = t.id === other;
          const mark = !lands ? '' : drag.before === t.id ? ' drop-before' : drag.before == null && i === tabs.length - 1 ? ' drop-after' : '';
          if (renaming === t.id) {
            return <TabNameField key={t.id} tab={t} prefix={shell ? 'Terminal · ' : `Job ${t.n} · `} placeholder={shell ? latest.branch || 'project' : command}
                                 onDone={(typed) => rename(t.id, typed)} />;
          }
          return (
            <button key={t.id} type="button" role="tab" aria-selected={on || also} data-tab={t.id} data-hold-menu
                    className={`term-tab${shell ? ' shell' : ''}${on ? ' active' : ''}${also ? ' also' : ''}${busy ? ' busy' : ''}${queued ? ' queued' : ''}${drag?.id === t.id ? ' dragged' : ''}${mark}`}
                    onPointerDown={(e) => startDrag(e, t.id)} onDoubleClick={() => setRenaming(t.id)}
                    onContextMenu={(e) => { e.preventDefault(); setMenu({ id: t.id, x: e.clientX, y: e.clientY }); }}
                    onKeyDown={(e) => onKeyDown(e, t.id)}
                    aria-keyshortcuts={movable ? 'Control+Shift+ArrowLeft Control+Shift+ArrowRight' : undefined}
                    // (The click the browser sends after a drag isn't one; one from the keyboard, with no `detail`, always is.)
                    onClick={(e) => !(dragged.current && e.detail) && onPick(t.id)}
                    title={`${shell ? `Your own shell (${shell}) in the folder of ${latest.branch}${latest.status === 'running' ? '' : ' (ended)'}` : command}${queued ? (paused ? '\n(waiting in the queue, which is paused)' : '\n(waiting in the queue)') : ''}${also ? '\n(on show in the other half)' : ''}${movable ? '\nDrag to move this tab, or press Ctrl+Shift+Left or Right' : ''}\nDouble-click to rename it`}>
              {shell && <span className="term-tab-shell" aria-hidden="true">&gt;_</span>}
              <span className="term-tab-name">{tabTitle(t, jobs)}</span>
              {/* A coloured dot for each other project its latest run used ("used bike-fit · feature/x" on hover). */}
              {!queued && <UsedTags deps={latest?.deps} dots />}
              {busy && !queued && !shell && <span className="spinner" aria-label="running" />}
              {queued && <span className={`term-tab-queued${paused ? ' paused' : ''}`}>{paused ? 'waiting (queue paused)' : 'waiting'}</span>}
            </button>
          );
        })}
      </div>
      {held && (
        <TabMenu title={tabTitle(held, jobs)} command={tabRuns(held, jobs).at(-1)?.command} at={menu}
                 first={!movable || ids[0] === held.id} last={!movable || ids.at(-1) === held.id}
                 onRename={() => { setMenu(null); setRenaming(held.id); }}
                 onStep={(step) => move(held.id, steppedOrder(ids, held.id, step))} onClose={() => setMenu(null)} />
      )}
    </>
  );
}

/** What pressing and holding a tab (or right-clicking it) offers: renaming it, and moving it left or right, as many times as wanted. */
function TabMenu({ title, command, at, first, last, onRename, onStep, onClose }) {
  const ref = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const away = (e) => !ref.current?.contains(e.target) && close.current();
    const key = (e) => e.key === 'Escape' && close.current();
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key);
    };
  }, []);
  return createPortal(
    <div ref={ref} className="dep-menu console-tab-menu" role="menu" aria-label={`Tab ${title}`}
         style={{ left: Math.max(4, Math.min(at.x, window.innerWidth - 270)), top: at.y + 16 }}>
      <p className="menu-heading"><b>{title}</b>{command && <code>{command}</code>}</p>
      <button type="button" className="menu-action" role="menuitem" onClick={onRename}>Rename…</button>
      <button type="button" className="menu-action" role="menuitem" disabled={first} onClick={() => onStep(-1)}>← Move left</button>
      <button type="button" className="menu-action" role="menuitem" disabled={last} onClick={() => onStep(1)}>Move right →</button>
      <button type="button" className="menu-action cancel" onClick={onClose}>Done</button>
    </div>,
    document.body,
  );
}

/** A tab's name as a text field, in place of the tab: Enter or leaving it keeps the name, Escape leaves it as it was. */
function TabNameField({ tab, prefix, placeholder, onDone }) {
  const input = useRef(null);
  const done = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const finish = (save) => {
    if (done.current) return;
    done.current = true;
    onDone(save ? input.current.value : null);
  };
  return (
    <span className="term-tab renaming" data-tab={tab.id} role="tab" aria-selected="false">
      <span className="term-tab-prefix">{prefix}</span>
      <input ref={input} className="term-tab-input" defaultValue={tab.name ?? ''} maxLength={TAB_NAME_MAX}
             placeholder={placeholder} aria-label="Name of this tab (empty: show its command)" size={Math.max(12, Math.min(TAB_NAME_MAX, (tab.name ?? '').length + 2))}
             onKeyDown={(e) => {
               e.stopPropagation();
               if (e.key === 'Enter') { e.preventDefault(); finish(true); }
               else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
             }}
             onBlur={() => finish(true)} />
    </span>
  );
}
