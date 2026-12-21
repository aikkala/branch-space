import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, projectPage, projectIdFromPath } from './api.js';
import { Modal } from './Dialogs.jsx';
import { depChoices, branchPage, loadShowDepChips, saveShowDepChips, SHOW_DEP_CHIPS_EVENT, CHIP_PAD, CHIP_GAP } from './linked.js';
import { CHIPS_GAP } from './branchLabel.js';

/** Whether the chips for other projects' branches are shown in this project, following changes made in Settings or a chip's menu. */
export function useShowDepChips() {
  const id = projectIdFromPath();
  const [on, setOn] = useState(() => loadShowDepChips(id));
  useEffect(() => {
    const changed = (e) => e.detail.projectId === id && setOn(e.detail.on);
    window.addEventListener(SHOW_DEP_CHIPS_EVENT, changed);
    return () => window.removeEventListener(SHOW_DEP_CHIPS_EVENT, changed);
  }, [id]);
  return [on, (v) => saveShowDepChips(id, v)];
}

/**
 * The chips beside a branch's name in the picture for the other projects' branches it goes together with (`row`, see
 * chipRow() in linked.js), each in that project's colour, amber when it warns. Drawn inside the branch's label, right
 * after its name row: at `x`, and as wide as chipRow estimated (the layout keeps that much room), until the drawn
 * words are measured; then snug. Clicking or tapping one
 * calls `onOpen(chip, { x, y })` with where, in page coordinates. `selected`: the key of the chip whose menu is open.
 */
export function BranchChips({ row, x, selected = null, onOpen }) {
  const ref = useRef(null);
  // What the drawing measured: where the name row ends and each chip's words' width (null until drawn).
  const [measured, setMeasured] = useState(null);
  // (Measured after each drawing: the name row's words change as commits come and go.)
  useLayoutEffect(() => {
    const g = ref.current;
    if (!g) return;
    let next = null;
    try {
      const name = g.parentNode?.querySelector(':scope > text.name')?.getBBox?.().width;
      const words = [...g.querySelectorAll('.dep-chip > text')].map((t) => t.getComputedTextLength?.() ?? 0);
      if (name && words.every((w) => w > 0)) next = { at: Math.round(name + CHIPS_GAP), widths: words.map((w) => Math.ceil(w + CHIP_PAD)) };
    } catch {
      /* not drawn yet */
    }
    if (JSON.stringify(next) !== JSON.stringify(measured)) setMeasured(next);
  });
  if (!row?.chips?.length) return null;
  const sized = measured?.widths?.length === row.chips.length;
  let left = 0;
  const chips = row.chips.map((c, i) => {
    const width = sized ? measured.widths[i] : c.width;
    const out = { ...c, x: sized ? left : c.x, width };
    left += width + CHIP_GAP;
    return out;
  });
  const open = (e, c) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    onOpen?.(c, e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left, y: r.bottom });
  };
  return (
    <g ref={ref} className="dep-chips" transform={`translate(${measured?.at ?? x},0)`}>
      {chips.map((c) => (
        <g key={c.key} className={`dep-chip${c.warn ? ' warn' : ''}${c.done ? ' done' : ''}${c.collapsed ? ' collapsed' : ''}${selected === c.key ? ' selected' : ''}`}
           transform={`translate(${c.x},0)`} role="button" tabIndex={0} aria-label={c.label}
           style={c.colour ? { '--dep': `var(--c-dep-${c.colour})`, '--dep-text': `var(--c-dep-${c.colour}-text)` } : undefined}
           onPointerDown={(e) => e.stopPropagation()}
           onClick={(e) => open(e, c)}
           onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e, c); } }}>
          <rect x={0} y={-11.5} width={c.width} height={15} rx={7.5} />
          <text x={c.width / 2} y={0} textAnchor="middle">{c.label}</text>
          <title>{c.title}</title>
        </g>
      ))}
    </g>
  );
}

/** Closes a menu on a click outside it (`ref`) or Escape. */
function useCloseAway(ref, onClose) {
  useEffect(() => {
    const away = (e) => !ref.current?.contains(e.target) && !e.target.closest?.('.dep-chip') && onClose();
    const key = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key);
    };
  }, [ref, onClose]);
}

/**
 * The little menu shown when a folded chip ("⇄ 3 linked branches", see chipRow()) is clicked: one row for each of its
 * chips, in its project's colour; picking one calls `onPick(chip)` (which opens that chip's own menu).
 */
export function DepChipsMenu({ chip, at, onPick, onClose }) {
  const ref = useRef(null);
  useCloseAway(ref, onClose);
  return (
    <div ref={ref} className="dep-menu" role="menu" style={{ left: at.x, top: at.y }}>
      <p className="menu-heading">{`Other projects' branches ${chip.branch} goes together with`}</p>
      {chip.chips.map((c) => (
        <button key={c.key} className={`menu-action dep-chip-choice${c.warn ? ' warn' : ''}`} role="menuitem" title={c.title} onClick={() => onPick(c)}
                style={{ '--dep': `var(--c-dep-${c.colour})`, '--dep-text': `var(--c-dep-${c.colour}-text)` }}>
          {c.label}
        </button>
      ))}
      <button className="menu-action cancel" onClick={onClose}>Cancel</button>
    </div>
  );
}

// "Projects this one uses": pick other projects (from the start screen's list) that this project depends on, e.g. a
// library in a sibling folder. Tasks then pick a branch of each to work with (see DepPicker.jsx and linked.js).

export function LinkedProjectsDialog({ project, onClose, onSaved }) {
  const [options, setOptions] = useState(null);
  const [chosen, setChosen] = useState(new Set());
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/api/links')
      .then((res) => {
        setOptions(res.options);
        setChosen(new Set(res.links));
      })
      .catch((err) => setError(err.message));
  }, []);

  const toggle = (p) =>
    setChosen((c) => {
      const next = new Set(c);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/links', { paths: [...chosen] });
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal onCancel={busy ? () => {} : onClose}>
      <h2>Projects {project} uses</h2>
      <p className="muted">
        Tick the projects that {project} uses, for example one in a folder next to it. New tasks then use the main
        line of each, unless you pick another branch or say a task doesn't use it, and Claude gets its own copy of it
        for every task, so your own folder of it stays as it is. Each branch says which one it used.
      </p>
      {!options && !error && <p className="muted">Loading…</p>}
      {options && options.length === 0 && (
        <p className="muted">There are no other projects yet. Open them once from the start screen, and they'll show up here.</p>
      )}
      {options && options.length > 0 && (
        <div className="link-list">
          {options.map((o) => (
            <label key={o.path} className="check">
              <input type="checkbox" checked={chosen.has(o.path)} onChange={() => toggle(o.path)} disabled={busy} />
              <span>
                <strong>{o.name}</strong>
                <span className="link-path">{o.path}{!o.exists && ' · this folder can no longer be found'}</span>
              </span>
            </label>
          ))}
        </div>
      )}
      {error && <p className="problem">{error}</p>}
      <div className="actions">
        <button onClick={onClose} disabled={busy}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || !options}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </Modal>
  );
}

/**
 * "This project seems to use bike-fit (it's installed here from its folder). Add it to the projects it uses?": a quiet card at the top of
 * the picture, for another project on the start screen's list that is installed here straight from its folder but
 * isn't one of "Projects this one uses" yet (see server/linkSuggest.js). "Add it" adds it; "Not now" means it isn't
 * suggested here again. One at a time; nothing is linked without the button. `linkedKey`: changes when the linked
 * projects change (the list is asked for again then); `onLinked()`: after one was added.
 */
export function LinkSuggestion({ project, linkedKey, onLinked }) {
  const [list, setList] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    api('/api/links/suggestions')
      .then((res) => live && setList(res.suggestions ?? []))
      .catch(() => {}); // only a suggestion: nothing to show when it can't be worked out
    return () => { live = false; };
  }, [linkedKey]);

  const s = list[0];
  // Just under the top bar, however many rows it takes at this width.
  const ref = useRef(null);
  const [top, setTop] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const bar = el?.closest('.app')?.querySelector('.topbar');
    if (!el || !bar) return undefined;
    const place = () => {
      const stage = el.offsetParent?.getBoundingClientRect().top ?? 0;
      setTop(Math.max(8, Math.round(bar.getBoundingClientRect().bottom - stage + 8)));
    };
    place();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    ro?.observe(bar);
    window.addEventListener('resize', place);
    return () => { ro?.disconnect(); window.removeEventListener('resize', place); };
  }, [s?.path]);
  if (!s) return null;
  const answer = async (how) => {
    setBusy(how);
    setError(null);
    try {
      const res = await api(`/api/links/suggestions/${how}`, { path: s.path });
      setList(res.suggestions ?? []);
      if (how === 'accept') onLinked?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div ref={ref} className="link-suggest" role="status" style={top != null ? { '--suggest-top': `${top}px` } : undefined}>
      <span className="link-suggest-text" title={s.where ? `Found in ${s.where}` : undefined}>{s.text}</span>
      <span className="link-suggest-actions">
        <button type="button" className="primary small" disabled={!!busy} onClick={() => answer('accept')}
                title={`Add ${s.name} to the projects ${project} uses. Tasks then use its main line, unless you pick another branch.`}>
          {busy === 'accept' ? 'Adding…' : 'Add it'}
        </button>
        <button type="button" className="small" disabled={!!busy} onClick={() => answer('dismiss')}
                title={`Don't suggest ${s.name} for ${project} again, and ignore it for ${project}'s commands (undo with "Stop ignoring" in a branch's panel). You can still add it under "Projects this one uses" in the project menu.`}>
          Not now
        </button>
      </span>
      {error && <span className="problem small">{error}</span>}
    </div>
  );
}

/**
 * Open another project's page in a new tab (with `branch` picked, if given), opening the project in Branch Space
 * first if it isn't open (`openId`: its id when it is). Throws when it can't be opened.
 */
export async function openOtherProject({ path, openId = null, branch = null }) {
  // The new tab is opened right away (browsers block tabs opened later), then sent to the project's page.
  const tab = window.open('', '_blank');
  if (tab) tab.opener = null;
  try {
    const id = openId ?? (await api('/api/projects/open', { target: path })).opened.id;
    const page = branch ? branchPage(projectPage(id), branch) : projectPage(id);
    if (tab) tab.location.href = page;
    else window.open(page, '_blank', 'noopener');
  } catch (err) {
    tab?.close();
    throw err;
  }
}

/**
 * The little menu shown when a chip for another project's branch is clicked (see BranchChips): look at that project
 * (on the branch the work here used) in a new tab, say this branch doesn't use it after all (the chip goes), or hide
 * the chips. `note`: the chip's short state ("3 new commits since"), shown under the heading, as a phone has no hover
 * text. `at`: where it was clicked, in page coordinates. Projects that aren't open in Branch Space yet are opened first.
 */
export function DepLineMenu({ dep, branch, openId, note = null, warn = false, at, onClose, onChanged }) {
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  const { heading, choices } = depChoices(dep, { branch, openId });
  useCloseAway(ref, onClose);

  const pick = async (id) => {
    setError(null);
    if (id === 'hide') {
      saveShowDepChips(projectIdFromPath(), false);
      onClose();
      return;
    }
    if (id === 'unuse') {
      setBusy(true);
      try {
        await api('/api/links/unuse', { branch, path: dep.path });
        onChanged?.();
        onClose();
      } catch (err) {
        setError(err.message);
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    try {
      await openOtherProject({ path: dep.path, openId, branch: id === 'branch' ? dep.branch : null });
      onClose();
    } catch (err) {
      setError(`Couldn't open ${dep.name}: ${err.message}`);
      setBusy(false);
    }
  };

  return (
    <div ref={ref} className="dep-menu" role="menu" style={{ left: at.x, top: at.y }}>
      <p className="menu-heading">{heading}</p>
      {note && <p className={`menu-note small${warn ? ' warn' : ''}`}>{note}</p>}
      {choices.map((c) => (
        <button key={c.id} className="menu-action" role="menuitem" disabled={busy} title={c.hint} onClick={() => pick(c.id)}>
          {c.label}
          <span className="menu-hint">{c.hint}</span>
        </button>
      ))}
      {error && <p className="problem small">{error}</p>}
      <button className="menu-action cancel" disabled={busy} onClick={onClose}>Cancel</button>
    </div>
  );
}
