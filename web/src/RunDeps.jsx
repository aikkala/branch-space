import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import { IGNORE, depChosenWords, depEco, depHow, depOptions, depWhat, depsLead, ignoreWords, ignoringNote, usedTags, withChoice, withoutChoice } from './runDeps.js';

/** Sent on the window when a project is ignored or not any more, so every list of them on the page asks again. */
const IGNORED_EVENT = 'branch-space-run-deps-ignored';

/** Ignore the project in `path` for this project's commands (`ignore` false: stop ignoring it). */
async function setIgnored(path, ignore) {
  const res = await api('/api/run-deps/ignore', { path, ignore });
  window.dispatchEvent(new Event(IGNORED_EVENT));
  return res;
}

/** This project's linked projects ([{ path }], the state's `links`), so a run's tags get each project's own colour. */
export const LinkedProjects = createContext([]);

/**
 * The state's `depStatus` (the other projects' branches the branches here used, and how each is doing), so a run's
 * tags can say when a branch it used is in that project's main line now or was removed (see otherBranchNow).
 */
export const OtherBranches = createContext({});

/**
 * The small coloured tags naming each other project a run used and which branch: "used bike-fit · feature/x", in that
 * project's colour (the same as its chips in the picture), with "· in bike-fit's main now" or "· branch removed" when
 * the page knows that branch has moved on so. `deps`: what the run recorded; `dots`: only a coloured dot for each, with
 * the words on hover (for a Console tab's narrow button); `bare`: without "used" (under a "Ran with" heading); `will`:
 * the run hasn't started yet. Nothing when it ran with none.
 */
export function UsedTags({ deps, dots = false, bare = false, will = false }) {
  const links = useContext(LinkedProjects);
  const depStatus = useContext(OtherBranches);
  const tags = usedTags(deps, links, { depStatus, bare, will });
  if (!tags.length) return null;
  return (
    <span className={dots ? 'used-dots' : 'used-tags'}>
      {tags.map((t) => (
        <span key={t.path} className={dots ? 'used-dot' : 'used-tag'} title={t.title} role={dots ? 'img' : undefined} aria-label={dots ? [t.label, t.note].filter(Boolean).join(' · ') : undefined}
              style={{ '--dep': `var(--c-dep-${t.colour})`, '--dep-text': `var(--c-dep-${t.colour}-text)` }}>
          {dots ? null : t.label}
          {!dots && t.note && <span className="used-note"> · {t.note}</span>}
        </span>
      ))}
    </span>
  );
}

/**
 * The other projects a command (or a task's work) runs with: one line for each project it uses straight from its own
 * folder (see server/runDeps.js), naming the ecosystem it was found through (Python, Node, Go, Cargo; how, in hover
 * text), saying which branch of it is used ("branch feature/x") or "its own folder as it is", with any warning (its
 * folder is on another branch than when the last command here ran; a chosen branch is gone or can't be used here; a
 * bundler or a build step may keep it from the chosen branch). Before it runs (`onChoose` given), "Change" on each opens a picker:
 * which branch of it, "For this command only" or "For every command on <branch>" (remembered for that branch).
 * `deps`: the server's list; `ran`: it ran already (what it ran with, with the commits); `what`: 'command' or 'task';
 * `branch`: the branch it runs on; `onChoose(path, use, remember)`: returns a promise, errors are shown. The picker can
 * also ignore the project for every branch (`onIgnored(path)` after). `ignored`: the projects ignored here
 * ([{ path, name }]), each shown as "Ignored: name" with "Stop ignoring" (`onIgnored(path, false)` after).
 */
export function RunDepsLine({ deps, ran = false, what = 'command', branch = null, onChoose = null, disabled = false, ignored = [], onIgnored = null }) {
  if (!deps?.length && !ignored?.length) return null;
  return (
    <div className={`run-deps small${ran ? ' after' : ''}`}>
      {(deps ?? []).map((d) => <RunDepItem key={d.path} d={d} ran={ran} what={what} branch={branch} onChoose={onChoose} disabled={disabled} onIgnored={onIgnored} />)}
      {(ignored ?? []).map((d) => <IgnoredDep key={d.path} d={d} disabled={disabled} onIgnored={onIgnored} />)}
    </div>
  );
}

/** "Ignored: mujoco-cyclist" with "Stop ignoring", so ignoring a project can be undone. */
function IgnoredDep({ d, disabled, onIgnored }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await setIgnored(d.path, false);
      onIgnored?.(d.path, false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="run-dep run-dep-ignored">
      <span className="run-dep-what muted" title={ignoreWords(d.name, d.eco)}>Ignored: <b>{d.name}</b></span>
      <button type="button" className="link small run-dep-change" disabled={disabled || busy} onClick={stop}
              title={`Track ${d.name} again: commands here show and record which commit of it they use. This doesn't add it to the projects this one uses.`}>
        {busy ? 'Saving…' : 'Stop ignoring'}
      </button>
      {error && <span className="error small">{error}</span>}
    </div>
  );
}

function RunDepItem({ d, ran, what, branch, onChoose, disabled, onIgnored }) {
  const [open, setOpen] = useState(false);
  const chosen = ran ? '' : depChosenWords(d, { what, branch });
  const eco = depEco(d);
  return (
    <div className="run-dep">
      <span className="run-dep-what" title={depHow(d)}>
        {depsLead({ ran, what })} <b>{d.name}</b>{eco && <span className="muted"> ({eco})</span>}: {depWhat(d)}
        {chosen && <span className="muted"> · {chosen}</span>}
      </span>
      {onChoose && !open && (
        <button type="button" className="link small run-dep-change" disabled={disabled} onClick={() => setOpen(true)}
                title={d.fixed ? `Only ${d.name}'s own folder can be used for commands here: ${d.fixed} You can still ignore it.` : `Pick which commit of ${d.name} this uses`}>Change</button>
      )}
      {d.warning && <span className="msg-run-warning small" role={ran ? undefined : 'alert'}>{d.warning}</span>}
      {open && <DepChooser d={d} what={what} branch={branch} onChoose={onChoose} onIgnored={onIgnored} onClose={() => setOpen(false)} />}
    </div>
  );
}

/**
 * The picker for one project: which commit of it, for this command (or task) only or for every command on the branch,
 * or ignoring it for every branch.
 */
function DepChooser({ d, what, branch, onChoose, onIgnored, onClose }) {
  const [info, setInfo] = useState(null);
  // (Where no branch of it can be used for commands here, only its own folder is offered: see depOptions.)
  const [pick, setPick] = useState(d.fixed ? '' : d.use ?? '');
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
  const ignoring = pick === IGNORE;
  const ignore = async () => {
    setBusy('ignore');
    setError(null);
    try {
      await setIgnored(d.path, true);
      onIgnored?.(d.path, true);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(null);
    }
  };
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
        <span>Which commit of <b>{d.name}</b>?</span>
        <select className="plain-select" value={pick} disabled={!info || !!busy} onChange={(e) => setPick(e.target.value)}>
          {depOptions(info, d.name, { fixed: d.fixed }).map((o) => <option key={o.value || '-own'} value={o.value}>{o.label}</option>)}
        </select>
      </label>
      <span className="muted small">
        {ignoring
          ? ignoringNote(d.name, d.eco)
          : d.fixed
            ? `Only its own folder here: ${d.fixed}`
            : `A branch is used from a copy Branch Space keeps for running, so ${d.name}'s own folder stays as it is.`}
      </span>
      <span className="run-dep-buttons">
        {ignoring && (
          <button type="button" className="small" disabled={!info || !!busy} onClick={ignore} title={ignoreWords(d.name, d.eco)}>
            {busy === 'ignore' ? 'Saving…' : `Ignore ${d.name}`}
          </button>
        )}
        {!ignoring && what !== 'branch' && (
          <button type="button" className="small" disabled={!info || !!busy} onClick={() => go(false)}
                  title={`Only this ${what} uses it`}>{busy === 'once' ? 'Saving…' : `For this ${what} only`}</button>
        )}
        {!ignoring && branch && (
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

/** A quiet line on a card before it runs: the relative paths in the branch's copy that are pointed where they lead from the project folder. */
export function RedirectedPaths({ paths, what = 'command' }) {
  if (!paths?.length || what === 'branch') return null;
  return (
    <div className="run-deps small muted redirected-paths" title="This branch's copy isn't next to the project folder, so these relative paths are pointed where they lead from the project folder for this command. Nothing in the copy's files changes.">
      Paths redirected: {paths.map((p) => `${p.text} → ${p.to}`).join('; ')}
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
  const [ignored, setIgnoredList] = useState([]);
  const [paths, setPaths] = useState([]);
  const [n, setN] = useState(0);
  const key = JSON.stringify(choice ?? null);
  // (A project ignored, or not any more, anywhere on the page: asked for again.)
  useEffect(() => {
    const again = () => setN((x) => x + 1);
    window.addEventListener(IGNORED_EVENT, again);
    return () => window.removeEventListener(IGNORED_EVENT, again);
  }, []);
  useEffect(() => {
    if (!branch) {
      setDeps([]);
      setIgnoredList([]);
      setPaths([]);
      return undefined;
    }
    let live = true;
    api('/api/run-deps/view', { branch, deps: choice ?? null })
      .then((res) => {
        if (!live) return;
        setDeps(res.deps ?? []);
        setIgnoredList(res.ignored ?? []);
        setPaths(res.paths ?? []);
      })
      .catch(() => {
        if (!live) return;
        setDeps([]);
        setIgnoredList([]);
        setPaths([]);
      });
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
  // (An ignored project's choice for this one only goes: ignoring wins.)
  const ignoredNow = (path, ignore) => {
    if (ignore && choice && Object.prototype.hasOwnProperty.call(choice, path)) onChoice?.(withoutChoice(choice, path));
  };
  if (!deps.length && !ignored.length && !paths.length) return null;
  return (
    <div className={`choose-run-deps${className ? ` ${className}` : ''}`}>
      {heading}
      <RunDepsLine deps={deps} what={what} branch={branch} onChoose={choose} disabled={disabled} ignored={ignored} onIgnored={ignoredNow} />
      <RedirectedPaths paths={paths} what={what} />
    </div>
  );
}

/**
 * In the branch panel: what every command on `branch` runs with from the other projects it uses from their own folders,
 * changed for the whole branch from here (and for one command on its card, or in the Console). Nothing when none.
 */
export function BranchRunDeps({ branch }) {
  return <ChooseRunDeps branch={branch} what="branch" className="side-run-deps" heading={<h3>Other projects its commands use</h3>} />;
}
