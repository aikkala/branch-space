import { useEffect, useState } from 'react';
import { api } from './api.js';

// "Which branch of <other project> should this task work against?", in the new-task and new-branch forms, for each
// project this one uses (see server/deps.js). Each task gets its own copy of it, so the choice never switches the
// other project's own folder.

const NEW = '\u0000new'; // the "a new branch…" option (can't clash with a branch name)

/**
 * `onChange(choices)`: [{ path, branch }] or [{ path, create: true, from }], one per project; called with the
 * defaults (each project's main line) once the branches are loaded. `branch`: the new branch's name here, if known,
 * to say what the other project's new branch will be called.
 */
export function DepPicker({ onChange, branch = null, disabled = false }) {
  const [projects, setProjects] = useState(null);
  const [choices, setChoices] = useState({}); // path -> { pick, from }
  const [error, setError] = useState(null);

  useEffect(() => {
    api('/api/links/branches')
      .then((res) => {
        setProjects(res.projects);
        const start = {};
        for (const p of res.projects) if (!p.missing) start[p.path] = { pick: p.defaultBranch, from: p.defaultBranch };
        setChoices(start);
      })
      .catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    if (!projects) return;
    onChange(
      projects
        .filter((p) => choices[p.path])
        .map((p) => {
          const c = choices[p.path];
          return c.pick === NEW ? { path: p.path, create: true, from: c.from } : { path: p.path, branch: c.pick };
        }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, choices]);

  if (error) return <p className="problem small">Couldn't look at the projects this one uses: {error}</p>;
  if (!projects) return <p className="muted small">Looking at the projects this one uses…</p>;
  if (!projects.length) return null;

  const set = (p, patch) => setChoices((all) => ({ ...all, [p]: { ...all[p], ...patch } }));
  return (
    <div className="dep-picker">
      {projects.map((p) => {
        const c = choices[p.path];
        if (p.missing || !c) {
          return <p key={p.path} className="muted small">{p.name} can't be found any more ({p.path}), so Claude won't use it.</p>;
        }
        return (
          <div key={p.path} className="dep-choice">
            <label>
              Which version of <b>{p.name}</b> should it work with?
              <select className="plain-select" value={c.pick} disabled={disabled} onChange={(e) => set(p.path, { pick: e.target.value })}>
                {p.branches.map((b) => <option key={b} value={b}>{b}{b === p.defaultBranch ? ' (main line)' : ''}</option>)}
                <option value={NEW}>A new branch, to change {p.name} too…</option>
              </select>
            </label>
            {c.pick === NEW && (
              <label className="dep-from">
                Start the new branch of {p.name} from
                <select className="plain-select" value={c.from} disabled={disabled} onChange={(e) => set(p.path, { from: e.target.value })}>
                  {p.branches.map((b) => <option key={b} value={b}>{b}{b === p.defaultBranch ? ' (main line)' : ''}</option>)}
                </select>
              </label>
            )}
            <p className="muted small">
              {c.pick === NEW
                ? `It gets the same name as this task's branch${branch ? ` (${branch})` : ''}, made when Claude starts. `
                : ''}
              Claude gets its own copy of {p.name} for this task, so your {p.name} folder stays as it is.
            </p>
          </div>
        );
      })}
    </div>
  );
}
