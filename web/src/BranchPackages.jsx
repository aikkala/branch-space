import { useEffect, useState } from 'react';
import { api } from './api.js';

/**
 * The branch panel's "Own packages": a branch whose dependency list adds packages, in a project that runs in the
 * person's own conda environment or venv, has them in an overlay environment of its own on top of that one (see
 * server/branchEnvs.js), which everything that runs the branch uses. Lists them (and any that couldn't be installed
 * with pip), says when it is being built or why that failed, and offers "Rebuild". `info`: the page state's
 * `branchEnvs[branch]` ({ packages, untried, ready, building, error }); `running`: something runs on the branch now,
 * so rebuilding waits.
 */
export function BranchPackages({ branch, info, running = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => setError(null), [branch]);
  if (!info) return null;
  const rebuild = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/branch-env/rebuild', { branch });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const building = info.building || busy;
  return (
    <section className="branch-env">
      <p className="branch-env-line">
        <b>Own packages:</b>{' '}
        {info.packages.length ? info.packages.map((p, i) => <Listed key={p} first={i === 0}><code>{p}</code></Listed>) : <span className="muted">none yet</span>}
      </p>
      <p className="muted small">
        Installed for this branch only, in an environment on top of yours, used by everything that runs this branch's
        code. Your own environment stays as it is; this one goes once the branch is merged or removed.
      </p>
      {info.untried?.length > 0 && (
        <p className="small branch-env-untried">Not installed (pip couldn't, perhaps conda only): {info.untried.join(', ')}</p>
      )}
      {building && <p className="small"><span className="spinner" /> Building it…</p>}
      {(error || (!building && info.error)) && <p className="error small">{error ?? info.error}</p>}
      <button disabled={building || running} onClick={rebuild}
              title={running ? 'Something runs on this branch now: rebuild once it has finished.' : "Rebuilds this branch's package environment only: it is made afresh from the dependency list and the packages are installed again. Claude's work on the branch and your own environment are not touched."}>
        Rebuild environment
      </button>
    </section>
  );
}

/** One package in the list, with a comma before all but the first. */
function Listed({ first, children }) {
  return <>{first ? '' : ', '}{children}</>;
}
