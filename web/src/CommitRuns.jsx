import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { badgeAt, runActions, runRow, runsBadge, runsHeading, runsTitle } from './commitRuns.js';

// The jobs that ran on a version of the code (the runs in the Console's tabs): a small badge on its dot in the
// picture ("▶ 3"), and the menu that opens when it is clicked (see commitRuns.js for the words and lists).

/**
 * The badge on a version's dot: how many jobs ran on it, solid, or hollow when one of them had changes not saved
 * yet. Pointing at it (`onHover(true/false)`) shows the lines from the other projects those runs used; clicking or
 * tapping it calls `onOpen({ x, y })` with where, in page coordinates. Drawn inside the picture's moving layer.
 */
export function RunsBadge({ node, runs, open = false, onOpen, onHover }) {
  const b = runsBadge(runs);
  const at = badgeAt(node);
  const w = 12 + 7 * String(b.count).length + 9;
  return (
    <g className={`runs-badge ${b.dirty ? 'dirty' : ''} ${b.running ? 'running' : ''} ${open ? 'open' : ''}`}
       transform={`translate(${at.x},${at.y})`} role="button" aria-label={b.title} data-sha={node.commit.sha}
       onPointerDown={(e) => e.stopPropagation()}
       onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)}
       onClick={(e) => {
         e.stopPropagation();
         const r = e.currentTarget.getBoundingClientRect();
         onOpen?.({ x: r.right, y: r.bottom });
       }}>
      {/* A bigger, unseen spot to tap (touch screens only, see styles.css). */}
      <rect className="runs-hit" x={-10} y={-12} width={w + 20} height={36} rx={10} />
      <rect className="pill" x={0} y={0} width={w} height={13} rx={6.5} />
      <text className="count" x={w / 2} y={9.6} textAnchor="middle">{b.label}</text>
      <title>{b.title}</title>
    </g>
  );
}

/**
 * The menu of the jobs that ran on version `sha` (`runs`, see runsByCommit), at `at` (page coordinates): each with
 * its name, command, when it ran and how it ended (or that it still runs), "plus changes not saved yet" when its folder
 * had some, and what can be done with it (see runActions): "Open in Console" (`onShowTab(id)` shows its tab), "Close
 * tab", and "Remove…", which hands the run to `onRemove(run)` (the app's own "Remove this job?" window, see
 * RemoveTab.jsx). Looks like the menus of the lines in the picture (see DepLineMenu).
 */
export function RunsMenu({ sha, commit, runs, at, jobs = [], onShowTab, onRemove, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const ref = useRef(null);
  // (Moved up or left as far as needed to stay inside the window: the list can be long. On a phone it is a sheet along
  // the bottom instead, see styles.css.)
  const [place, setPlace] = useState({ left: at.x, top: at.y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // (From its size alone, so where it is now doesn't matter; the 8px it is drawn away from the click count too.)
    const r = el.getBoundingClientRect();
    const top = Math.max(8, Math.min(at.y, window.innerHeight - 16 - r.height));
    const left = Math.max(8, Math.min(at.x, window.innerWidth - 16 - r.width));
    if (top !== place.top || left !== place.left) setPlace({ left, top });
  }, [at.x, at.y, runs.length]);

  useEffect(() => {
    const away = (e) => !ref.current?.contains(e.target) && !e.target.closest?.('.runs-badge') && onClose();
    const key = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);

  const act = async (run, a) => {
    setError(null);
    if (a.id === 'remove') {
      onClose();
      onRemove?.(run);
      return;
    }
    setBusy(true);
    try {
      const tab = encodeURIComponent(run.tab.id);
      if (a.id === 'open') {
        if (run.tab.closed) await api(`/api/console/tabs/${tab}/reopen`, {});
        onShowTab?.(run.tab.id);
      } else if (a.id === 'close') {
        await api(`/api/console/tabs/${tab}/close`, {});
      }
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const now = Date.now();
  const title = runsTitle(commit, sha);
  return (
    <div ref={ref} className="dep-menu runs-menu" role="menu" style={place}>
      <div className="runs-head">
        <div>
          <h3 className="runs-title">{title.title}</h3>
          <p className="menu-heading runs-version" title={runsHeading(runs, sha)}>{title.version}</p>
        </div>
        <button type="button" className="close runs-close" onClick={onClose} aria-label="Close this list" title="Close this list">×</button>
      </div>
      <ul className="runs-list">
        {runs.map((run) => {
          const row = runRow(run, now);
          const acts = runActions(run, { jobs });
          return (
            <li key={row.key} className={`runs-item tone-${row.tone}`}>
              <div className="runs-name">{row.name}</div>
              {row.described && <code className="runs-command" title={run.job.command}>{row.command}</code>}
              <div className="runs-meta">
                <span className="runs-state">{row.state}</span>
                {row.when && <span> · {row.when}</span>}
                {row.place && <span> · {row.place}</span>}
              </div>
              {row.dirty && (
                <div className="runs-dirty" title="Its folder had changes that weren't saved as a version yet, so it didn't run exactly this version.">
                  plus changes not saved yet
                </div>
              )}
              {acts.length > 0 && (
                <div className="runs-actions">
                  {acts.map((a) => (
                    <button key={a.id} type="button" role="menuitem" className={`runs-action${a.danger ? ' danger' : ''}`} disabled={busy} title={a.hint}
                            onClick={() => act(run, a)}>
                      {a.label}
                    </button>
                  ))}
                  {acts.filter((a) => a.id === 'close' || a.id === 'remove').map((a) => (
                    <p key={a.id} className="runs-hint"><b>{a.label.replace('…', '')}:</b> {a.hint}</p>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p className="problem small">{error}</p>}
    </div>
  );
}
