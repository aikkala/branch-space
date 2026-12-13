import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import { depChosenWords, depOptions, depWhat, depsLead, usedTags, withChoice, withoutChoice } from './runDeps.js';

/** This project's linked projects ([{ path }], the state's `links`), so a run's tags get each project's own colour. */
export const LinkedProjects = createContext([]);

/**
 * The small coloured tags naming each other project a run used and which branch: "used bike-fit · feature/x", in that
 * project's colour (the same as its lines in the picture). `deps`: what the run recorded; `dots`: only a coloured dot
 * for each, with the words on hover (for a Console tab's narrow button). Nothing when it ran with none.
 */
export function UsedTags({ deps, dots = false }) {
  const links = useContext(LinkedProjects);
  const tags = usedTags(deps, links);
  if (!tags.length) return null;
  return (
    <span className={dots ? 'used-dots' : 'used-tags'}>
      {tags.map((t) => (
        <span key={t.path} className={dots ? 'used-dot' : 'used-tag'} title={t.title} role={dots ? 'img' : undefined} aria-label={dots ? t.label : undefined}
              style={{ '--dep': `var(--c-dep-${t.colour})`, '--dep-text': `var(--c-dep-${t.colour}-text)` }}>
          {dots ? null : t.label}
        </span>
      ))}
    </span>
  );
}

/**
 * The other projects a command (or a task's work) runs with: one line for each project installed in this project's
 * environment straight from its own folder (see server/runDeps.js), saying which branch of it is used ("branch
 * feature/x") or "its own folder as it is", with any warning (its folder is on another branch than when the last
 * command here ran; a chosen branch is gone). Before it runs (`onChoose` given), "Change" on each opens a picker:
 * which branch of it, "For this command only" or "For every command on <branch>" (remembered for that branch).
 * `deps`: the server's list; `ran`: it ran already (what it ran with, with the commits); `what`: 'command' or 'task';
 * `branch`: the branch it runs on; `onChoose(path, use, remember)`: returns a promise, errors are shown.
 */
export function RunDepsLine({ deps, ran = false, what = 'command', branch = null, onChoose = null, disabled = false }) {
  if (!deps?.length) return null;
  return (
    <div className={`run-deps small${ran ? ' after' : ''}`}>
      {deps.map((d) => <RunDepItem key={d.path} d={d} ran={ran} what={what} branch={branch} onChoose={onChoose} disabled={disabled} />)}
    </div>
  );
}

function RunDepItem({ d, ran, what, branch, onChoose, disabled }) {
  const [open, setOpen] = useState(false);
  const chosen = ran ? '' : depChosenWords(d, { what, branch });
  return (
    <div className="run-dep">
      <span className="run-dep-what" title={`${d.name} is installed in this project's environment from its own folder (${d.path}).`}>
        {depsLead({ ran, what })} <b>{d.name}</b>: {depWhat(d)}
        {chosen && <span className="muted"> · {chosen}</span>}
      </span>
      {onChoose && !open && (
        <button type="button" className="link small run-dep-change" disabled={disabled} onClick={() => setOpen(true)}
                title={`Pick which version of ${d.name} this uses`}>Change</button>
      )}
      {d.warning && <span className="msg-run-warning small" role={ran ? undefined : 'alert'}>{d.warning}</span>}
      {open && <DepChooser d={d} what={what} branch={branch} onChoose={onChoose} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** The picker for one project: which version of it, for this command (or task) only or for every command on the branch. */
function DepChooser({ d, what, branch, onChoose, onClose }) {
  const [info, setInfo] = useState(null);
  const [pick, setPick] = useState(d.use ?? '');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api(`/api/run-deps/branches?path=${encodeURIComponent(d.path)}`)
      .then((res) => live && setInfo(res))
      .catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [d.path]);
  const go = async (remember) => {
    setBusy(remember ? 'remember' : 'once');
    setError(null);
    try {
      await onChoose(d.path, pick || null, remember);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(null);
    }
  };
  return (
    <div className="run-dep-choose">
      <label>
        Which version of <b>{d.name}</b>?{' '}
        <select className="plain-select" value={pick} disabled={!info || !!busy} onChange={(e) => setPick(e.target.value)}>
          {depOptions(info).map((o) => <option key={o.value || '-own'} value={o.value}>{o.label}</option>)}
        </select>
      </label>
      <span className="muted small">
        A branch is used from a copy Branch Space keeps for running, so {d.name}'s own folder stays as it is.
      </span>
      <span className="run-dep-buttons">
        {what !== 'branch' && (
          <button type="button" className="small" disabled={!info || !!busy} onClick={() => go(false)}
                  title={`Only this ${what} uses it`}>{busy === 'once' ? 'Saving…' : `For this ${what} only`}</button>
        )}
        {branch && (
          <button type="button" className="small" disabled={!info || !!busy} onClick={() => go(true)}
                  title={`Remember it for ${branch}: every command run on it from now on uses it, and so do new branches made from it`}>
            {busy === 'remember' ? 'Saving…' : what === 'branch' ? 'Use it' : `For every command on ${branch}`}
          </button>
        )}
        <button type="button" className="small" disabled={!!busy} onClick={onClose}>Cancel</button>
      </span>
      {error && <span className="error small">{error}</span>}
    </div>
  );
}

/**
 * For forms (the Console's "New job" and "Re-run", the new-task and new-branch windows): what a command on `branch`
 * would run with, with `choice` ({ [path]: branch | null }) for it only, kept by the form (`onChoice`). "For every
 * command on <branch>" saves the choice for the branch at once. Shows nothing when the project has no such projects.
 */
export function ChooseRunDeps({ branch, what = 'command', choice = null, onChoice, disabled = false, heading = null, className = '' }) {
  const [deps, setDeps] = useState([]);
  const [n, setN] = useState(0);
  const key = JSON.stringify(choice ?? null);
  useEffect(() => {
    if (!branch) {
      setDeps([]);
      return undefined;
    }
    let live = true;
    api('/api/run-deps/view', { branch, deps: choice ?? null })
      .then((res) => live && setDeps(res.deps ?? []))
      .catch(() => live && setDeps([]));
    return () => {
      live = false;
    };
    // (`key` stands for `choice`.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branch, key, n]);
  const choose = async (path, use, remember) => {
    if (remember) {
      await api('/api/run-deps/set', { branch, path, use });
      onChoice?.(withoutChoice(choice, path));
      setN((x) => x + 1);
    } else {
      onChoice?.(withChoice(choice, path, use));
    }
  };
  if (!deps.length) return null;
  return (
    <div className={`choose-run-deps${className ? ` ${className}` : ''}`}>
      {heading}
      <RunDepsLine deps={deps} what={what} branch={branch} onChoose={choose} disabled={disabled} />
    </div>
  );
}

/**
 * In the branch panel: what every command on `branch` runs with from the other projects installed in the environment,
 * changed for the whole branch from here (and for one command on its card, or in the Console). Nothing when none.
 */
export function BranchRunDeps({ branch }) {
  return <ChooseRunDeps branch={branch} what="branch" className="side-run-deps" heading={<h3>Other projects its commands use</h3>} />;
}
