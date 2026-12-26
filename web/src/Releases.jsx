import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { ErrorOrSignIn } from './GithubSignIn.jsx';
import { MarkdownField } from './MarkdownField.jsx';
import { commitName } from './commitName.js';

// Releases: a named point in the history ("v1.4") with release notes, shown as a flag on the picture. Marking one
// happens from a commit's side panel (ReleaseSection); the server keeps them as git tags (server/releases.js).

/** Where marks can be sent besides here: the shared copy's name ("GitHub"), or null when there is none. */
const sharedLabel = (state) => state.defaultVsShared?.label ?? (state.repo?.github ? 'GitHub' : null);

/**
 * A commit's side panel: its releases with their notes, or a button to mark it as one. `onMainLine`: whether the
 * commit is on the main line (marking another point is allowed but unusual, so the panel says so). `onFix({ name,
 * sha })`: start a branch from the release to fix it.
 */
export function ReleaseSection({ sha, subject, state, onMainLine, onFix }) {
  const [marking, setMarking] = useState(false);
  const [removing, setRemoving] = useState(null);
  const here = (state.releases ?? []).filter((r) => r.sha === sha);
  return (
    <section className="side-card release-section">
      <h3>{here.length ? (here.length === 1 ? `Release ${here[0].name}` : 'Releases') : 'Release'}</h3>
      {here.map((r) => (
        <div key={r.name} className="release-entry">
          {here.length > 1 && <b>{r.name}</b>}
          <p className="muted small">Marked {new Date(r.time * 1000).toLocaleDateString()}</p>
          {r.notes ? <pre className="commit-body">{r.notes}</pre> : <p className="muted small">No release notes.</p>}
          {onFix && (
            <div className="card-row" data-tour-stack>
              <button onClick={() => onFix({ name: r.name, sha })}
                      title={`Start a branch from ${r.name} as it was released, to fix it without the work that came after it`}>
                🔧 Fix {r.name}…
              </button>
            </div>
          )}
          <button className="link small" onClick={() => setRemoving(r.name)}>Remove the {r.name} mark…</button>
        </div>
      ))}
      {!here.length && (
        <>
          {!onMainLine && (
            <p className="muted small">It isn't on the main line ({state.defaultBranch}), which is where releases usually go.</p>
          )}
          <div className="card-row" data-tour-stack>
            <button onClick={() => setMarking(true)} title="Mark this point as a version people can use, like v1.4, with notes on what is new in it">
              ⚑ Mark as release…
            </button>
          </div>
        </>
      )}
      {/* The windows go on the page itself, not inside the side panel (which would restyle and clip them). */}
      {marking && createPortal(<MarkReleaseDialog sha={sha} subject={subject} state={state} onClose={() => setMarking(false)} />, document.body)}
      {removing && createPortal(<RemoveReleaseDialog name={removing} state={state} onClose={() => setRemoving(null)} />, document.body)}
    </section>
  );
}

/** "Mark as release": a name and release notes (both suggested), and whether to send the mark to GitHub too. */
export function MarkReleaseDialog({ sha, subject, state, onClose }) {
  const label = sharedLabel(state);
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [share, setShare] = useState(!!label);
  const [previous, setPrevious] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null); // { name, shareError } once marked, when there is something to say
  useEffect(() => {
    let stale = false;
    api(`/api/releases/draft?sha=${encodeURIComponent(sha)}`)
      .then((d) => {
        if (stale) return;
        setName((n) => n || d.name);
        setNotes((t) => t || d.notes);
        setPrevious(d.previous);
      })
      .catch(() => !stale && setPrevious(null));
    return () => {
      stale = true;
    };
  }, [sha]);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const made = await api('/api/releases', { sha, name: name.trim(), notes, share });
      if (made.shareError) setDone({ name: made.release.name, shareError: made.shareError });
      else onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  if (done) {
    return (
      <Modal onCancel={onClose} name="mark-release">
        <h2>{done.name} is marked</h2>
        <p className="warning">{done.shareError}</p>
        <div className="actions">
          <button className="primary" onClick={onClose}>OK</button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal onCancel={onClose} name="mark-release">
      <form onSubmit={submit}>
        <h2>Mark as release</h2>
        <p className="muted">
          At {commitName(sha, subject, state)}
          {previous && <> · the release before it is <b>{previous}</b></>}
        </p>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="v1.0" autoFocus />
        </label>
        <MarkdownField label="Release notes" rows={9} value={notes} onChange={(e) => setNotes(e.target.value)}
                       placeholder={previous === undefined ? 'Gathering what changed…' : 'What is new in this version?'} />
        <p className="muted small">The notes start as a list of the work that went in since the last release. Change anything you like.</p>
        {label && (
          <label className="check">
            <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} disabled={busy} />
            {label === 'GitHub' ? 'Also put the release on GitHub, with its notes on the project’s Releases page' : `Also put the release on ${label}`}
          </label>
        )}
        <ErrorOrSignIn error={error} onCheck={() => setError(null)} />
        <div className="actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !name.trim()}>
            {busy ? 'Marking…' : `Mark as ${name.trim() || 'release'}`}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Take a release mark away (the work itself stays). Offers to take it off GitHub too when it is there. */
export function RemoveReleaseDialog({ name, state, onClose }) {
  const label = sharedLabel(state);
  const [shared, setShared] = useState(label ? undefined : false); // undefined: still asking GitHub
  const [fromShared, setFromShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!label) return undefined;
    let stale = false;
    api(`/api/releases/shared?name=${encodeURIComponent(name)}`)
      .then((d) => !stale && setShared(d.shared))
      .catch(() => !stale && setShared(null));
    return () => {
      stale = true;
    };
  }, [name, label]);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const done = await api('/api/releases/remove', { name, fromShared: !!(shared && fromShared) });
      if (done.sharedError) throw new Error(done.sharedError);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={onClose} name="remove-release">
      <h2>Remove the {name} mark?</h2>
      <p>The flag and its release notes go away. The work itself stays exactly as it is.</p>
      {shared === undefined && <p className="muted small">Checking whether {label} has it…</p>}
      {shared && (
        <>
          <label className="check">
            <input type="checkbox" checked={fromShared} onChange={(e) => setFromShared(e.target.checked)} disabled={busy} />
            Also take it off {label}
          </label>
          <p className="muted small">
            {fromShared
              ? `Anyone who uses ${name} from ${label} won't find it there any more${label === 'GitHub' ? ', and its page on GitHub’s Releases goes too' : ''}.`
              : `${label} keeps it, so it may come back here the next time changes are downloaded from ${label}.`}
          </p>
        </>
      )}
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onClose}>Cancel</button>
        <button className="primary danger" onClick={remove} disabled={busy || shared === undefined}>
          {busy ? 'Removing…' : 'Remove mark'}
        </button>
      </div>
    </Modal>
  );
}

/** The main line's side panel: its latest release, how much went in since, and marking its newest point. */
export function MainLineReleases({ branch, state }) {
  const [since, setSince] = useState(null); // { previous, count } for the newest point
  const [marking, setMarking] = useState(false);
  const sha = state.branches.find((b) => b.name === branch)?.sha;
  const at = (state.releases ?? []).filter((r) => r.sha === sha).map((r) => r.name);
  useEffect(() => {
    if (!sha) return undefined;
    let stale = false;
    api(`/api/releases/draft?sha=${encodeURIComponent(sha)}`)
      .then((d) => !stale && setSince(d))
      .catch(() => !stale && setSince(null));
    return () => {
      stale = true;
    };
  }, [sha, state.releases?.length]);
  if (!sha) return null;
  const subject = state.commits?.find((c) => c.sha === sha)?.subject ?? '';
  return (
    <section className="side-card release-section">
      <h3>Releases</h3>
      {at.length > 0 ? (
        <p>The newest commit on {branch} is release <b>{at.join(', ')}</b>.</p>
      ) : (
        <>
          <p>
            {since?.previous
              ? <>Latest release: <b>{since.previous}</b>{since.count > 0 && <>, with {since.count === 1 ? '1 piece of work' : `${since.count} pieces of work`} added since</>}.</>
              : <>No releases yet.</>}
          </p>
          <div className="card-row" data-tour-stack>
            <button onClick={() => setMarking(true)}
                    title="Mark a point as a version people can use, like v1.0, with notes on what is new in it">
              ⚑ Mark the newest {branch} as release…
            </button>
          </div>
        </>
      )}
      {marking && createPortal(<MarkReleaseDialog sha={sha} subject={subject} state={state} onClose={() => setMarking(false)} />, document.body)}
    </section>
  );
}

/**
 * The side panel of a branch started with "Fix this release": what to do once Claude has fixed it. Mark the fixed
 * version (v1.4 → v1.4.1) and bring the fix into the main line too, so the next release has it.
 * `busy`: Claude is still working on the branch.
 */
export function FixBranchSection({ branch, release, state, busy }) {
  const [marking, setMarking] = useState(false);
  const sha = state.branches.find((b) => b.name === branch)?.sha;
  const start = (state.releases ?? []).find((r) => r.name === release)?.sha;
  if (!sha) return null;
  const changed = sha !== start;
  const at = (state.releases ?? []).filter((r) => r.sha === sha).map((r) => r.name);
  const fixedName = at[0];
  const inMain = state.vsDefault?.[branch]?.status === 'merged';
  const subject = state.commits?.find((c) => c.sha === sha)?.subject ?? '';
  return (
    <section className="side-card release-section fix-section">
      <h3>Fixes release {release}</h3>
      <ol className="fix-steps">
        <li className={changed ? 'done' : ''}>
          {changed ? 'The fix is on this branch.' : busy ? 'Claude is working on the fix.' : `Nothing is changed yet: this is still ${release} as it was released.`}
        </li>
        <li className={fixedName ? 'done' : ''}>
          {fixedName ? (
            <>Marked as release <b>{fixedName}</b>.</>
          ) : (
            <>
              Mark the fixed version as a release.
              <div className="card-row" data-tour-stack>
                <button disabled={!changed || busy} onClick={() => setMarking(true)}
                        title={`Mark the fixed version as a release, like ${release}.1`}>
                  ⚑ Mark as release…
                </button>
              </div>
            </>
          )}
        </li>
        <li className={inMain ? 'done' : ''}>
          {inMain
            ? <>The fix is in {state.defaultBranch} too, so the next release has it.</>
            : <>Bring the fix into {state.defaultBranch} too, or the next release won't have it: drag this branch's end-dot onto {state.defaultBranch}.</>}
        </li>
      </ol>
      {marking && createPortal(<MarkReleaseDialog sha={sha} subject={subject} state={state} onClose={() => setMarking(false)} />, document.body)}
    </section>
  );
}
