import { useEffect, useState } from 'react';
import { api } from './api.js';
import { unsavedForChoice, unsavedNotice } from './linked.js';

// "Does this task use <other project>, and which branch of it?", in the new-task and new-branch forms, for each
// project this one uses (see server/deps.js). "Doesn't use it" is one of two plain buttons, so leaving out projects a
// task doesn't need is easy. Each task gets its own copy of the projects it uses, so the choice never switches the
// other project's own folder.

const NEW = '\u0000new'; // the "a new branch…" option (can't clash with a branch name)

// Whether the last task made here used each project (ticked or not), so the next form starts the same way.
const USED_KEY = 'branch-space:dep-used';
function lastUsed() {
  try {
    return JSON.parse(localStorage.getItem(USED_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}
function rememberUsed(path, used) {
  try {
    localStorage.setItem(USED_KEY, JSON.stringify({ ...lastUsed(), [path]: used }));
  } catch {
    // (no storage: it just starts ticked next time)
  }
}

/**
 * `onChange(choices)`: [{ path, branch }], [{ path, create: true, from }] or, for a project the task doesn't use
 * (its box unticked), [{ path, skip: true }], one per project; called with the defaults (each project's main line,
 * ticked as it was for the last task) once the branches are loaded. `branch`: the new branch's name here, if known,
 * to say what the other project's new branch will be called.
 */
export function DepPicker({ onChange, branch = null, disabled = false }) {
  const [projects, setProjects] = useState(null);
  const [choices, setChoices] = useState({}); // path -> { pick, from, used }
  const [error, setError] = useState(null);

  useEffect(() => {
    api('/api/links/branches')
      .then((res) => {
        setProjects(res.projects);
        const start = {};
        const used = lastUsed();
        for (const p of res.projects) if (!p.missing) start[p.path] = { pick: p.defaultBranch, from: p.defaultBranch, used: used[p.path] !== false };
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
          if (!c.used) return { path: p.path, skip: true };
          return c.pick === NEW ? { path: p.path, create: true, from: c.from } : { path: p.path, branch: c.pick };
        }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, choices]);

  if (error) return <p className="problem small">Couldn't look at the projects this one uses: {error}</p>;
  if (!projects) return <p className="muted small">Looking at the projects this one uses…</p>;
  if (!projects.length) return null;

  const set = (p, patch) => setChoices((all) => ({ ...all, [p]: { ...all[p], ...patch } }));
  const usable = projects.filter((p) => !p.missing && choices[p.path]);
  const leaveAllOut = () => {
    for (const p of usable) rememberUsed(p.path, false);
    setChoices((all) => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, { ...v, used: false }])));
  };
  return (
    <div className="dep-picker">
      <div className="dep-picker-head">
        <span>Other projects this task may work with</span>
        {usable.length > 1 && usable.some((p) => choices[p.path].used) && (
          <button type="button" className="small" disabled={disabled} onClick={leaveAllOut}>It uses none of them</button>
        )}
      </div>
      <p className="muted small">Leave out any project this task doesn’t need: Claude then gets no copy of it, so it starts sooner.</p>
      {projects.map((p) => {
        const c = choices[p.path];
        if (p.missing || !c) {
          return <p key={p.path} className="muted small">{p.name} can't be found any more ({p.path}), so Claude won't use it.</p>;
        }
        const unsaved = c.used ? unsavedForChoice(p, c.pick === NEW ? { create: true, from: c.from } : { branch: c.pick }) : 0;
        const setUsed = (used) => {
          rememberUsed(p.path, used);
          set(p.path, { used });
        };
        return (
          <div key={p.path} className={`dep-choice ${c.used ? '' : 'unused'}`}>
            <div className="dep-use" role="radiogroup" aria-label={`Does this task use ${p.name}?`}>
              <button type="button" role="radio" aria-checked={c.used} className={c.used ? 'on' : ''} disabled={disabled}
                      onClick={() => setUsed(true)}>
                Uses <b>{p.name}</b>
              </button>
              <button type="button" role="radio" aria-checked={!c.used} className={c.used ? '' : 'on'} disabled={disabled}
                      onClick={() => setUsed(false)}>
                Doesn't use {p.name}
              </button>
            </div>
            {!c.used && (
              <p className="muted small">Claude won't get a copy of {p.name}, and the branch won't be shown as working with it.</p>
            )}
            {c.used && (<>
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
            {unsaved > 0 && <p className="dep-unsaved small">{unsavedNotice(p.name, unsaved)}</p>}
            </>)}
          </div>
        );
      })}
    </div>
  );
}
