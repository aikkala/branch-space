import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { UsedTags } from './RunDeps.jsx';
import { badgeAt, jobActions, jobRow, runActions, runRow, runsBadge, runsByJob, runsHeading, runsTitle } from './commitRuns.js';

// The jobs that ran on a version of the code (the runs in the Console's tabs): a small badge on its dot in the
// picture ("▶ 3"), and the menu that opens when it is clicked (see commitRuns.js for the words and lists).

/**
 * The badge on a version's dot: how many jobs ran on it, solid, or hollow when one of them had changes not saved
 * yet. Clicking or tapping it calls `onOpen({ x, y })` with where, in page coordinates. Drawn inside the picture's
 * moving layer.
 */
export function RunsBadge({ node, runs, open = false, onOpen }) {
  const b = runsBadge(runs);
  const at = badgeAt(node);
  const w = 12 + 7 * String(b.count).length + 9;
  return (
    <g className={`runs-badge ${b.dirty ? 'dirty' : ''} ${b.running ? 'running' : ''} ${open ? 'open' : ''}`}
       transform={`translate(${at.x},${at.y})`} role="button" aria-label={b.title} data-sha={node.commit.sha}
       onPointerDown={(e) => e.stopPropagation()}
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
 * The menu of the jobs that ran on version `sha` (`runs`, see runsByCommit), at `at` (page coordinates), grouped by job
 * (see runsByJob): each job (a Console tab) is a header with its name, where it is in the Console, how many runs it has
 * on other versions, and the buttons for the whole job (see jobActions): "Open in Console" (`onShowTab(id)` shows its
 * tab), "Close job", and "Remove job…", which hands the job to `onRemove({ tab, here, total })` (the app's own "Remove
 * this job?" window, see RemoveTab.jsx). Under it, indented, its runs on this version, newest first: when, how it ended
 * (or that it still runs), and "plus changes not saved yet" when its folder had some; clicking one shows that run in its
 * tab (`onShowTab(id, runId)`), and a finished one has "Remove run…" (`onRemoveRun({ run, total })`, which asks first).
 * Under a run, the other projects it used ("used bike-fit · feature/x", see UsedTags), noting when that branch is in
 * the other project's main line now or was removed.
 * What each button does is in its tooltip, not repeated under every row. Looks like the menus of the lines in the picture
 * (see DepLineMenu).
 */
export function RunsMenu({ sha, commit, runs, at, jobs = [], onShowTab, onRemove, onRemoveRun, onClose }) {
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

  // Show the job's tab in the Console (opening a closed one again first), at run `runId` when given, else its latest.
  const show = async (tab, runId = null) => {
    setError(null);
    setBusy(true);
    try {
      if (tab.closed) await api(`/api/console/tabs/${encodeURIComponent(tab.id)}/reopen`, {});
      onShowTab?.(tab.id, runId);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  const act = async (group, a) => {
    setError(null);
    if (a.id === 'remove') {
      onClose();
      onRemove?.({ tab: group.tab, here: group.runs.length, total: group.total, name: jobRow(group).name });
      return;
    }
    if (a.id === 'open') return show(group.tab);
    setBusy(true);
    try {
      if (a.id === 'close') await api(`/api/console/tabs/${encodeURIComponent(group.tab.id)}/close`, {});
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const now = Date.now();
  const title = runsTitle(commit, sha);
  const groups = runsByJob(runs, jobs, sha);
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
        {groups.map((g) => {
          const head = jobRow(g);
          const acts = jobActions(g.tab, { jobs });
          return (
            <li key={g.key} className="runs-item runs-job">
              <div className="runs-name">{head.name}</div>
              {head.described && <code className="runs-command" title={g.runs[0].job.command}>{head.command}</code>}
              <div className="runs-meta">
                <span>{head.place}</span>
                {head.others && <span className="runs-others" title="This list shows only the runs on this version; the job's other runs are in its Console tab."> · {head.others}</span>}
              </div>
              {acts.length > 0 && (
                <div className="runs-actions">
                  {acts.map((a) => (
                    <button key={a.id} type="button" role="menuitem" className={`runs-action${a.danger ? ' danger' : ''}`} disabled={busy} title={a.hint}
                            onClick={() => act(g, a)}>
                      {a.label}
                    </button>
                  ))}
                </div>
              )}
              <ul className="runs-runs" aria-label={`Runs of ${head.name} on this version`}>
                {g.runs.map((run) => {
                  const row = runRow(run, now);
                  const ra = runActions(run, { total: g.total });
                  return (
                    <li key={row.key} className={`runs-run tone-${row.tone}`}>
                      <button type="button" role="menuitem" className="runs-run-open" disabled={busy}
                              title={`Shows this run in its tab in the Console.\n${run.job.command}`} onClick={() => show(run.tab, run.job.id)}>
                        <span className="runs-run-n">{row.number}</span>
                        <span className="runs-state">{row.state}</span>
                        {row.when && <span className="runs-when"> · {row.when}</span>}
                        {row.dirty && (
                          <span className="runs-dirty" title="Its folder had changes that weren't saved as a version yet, so it didn't run exactly this version.">
                            · plus changes not saved yet
                          </span>
                        )}
                      </button>
                      {ra.map((a) => (
                        <button key={a.id} type="button" role="menuitem" className={`runs-action runs-run-action${a.danger ? ' danger' : ''}`} disabled={busy} title={a.hint}
                                onClick={() => {
                                  onClose();
                                  onRemoveRun?.({ run, total: g.total });
                                }}>
                          {a.label}
                        </button>
                      ))}
                      <UsedTags deps={run.job.deps} />
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
      {error && <p className="problem small">{error}</p>}
    </div>
  );
}
