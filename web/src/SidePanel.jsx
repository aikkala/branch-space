import { useEffect, useState } from 'react';
import { api } from './api.js';

const STATUS_TEXT = {
  default: 'Main line',
  clean: 'Merges cleanly',
  conflict: 'Has conflicts',
  merged: 'Already merged',
  running: 'Claude is working',
};

function duration(job) {
  const ms = (job.endedAt ?? Date.now()) - job.startedAt;
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return m ? `${m} min ${s} s` : `${s} s`;
}

export function SidePanel({ open, branch, state, status, onClose, onNewBranch, onResolve }) {
  const [details, setDetails] = useState(null);
  const head = state.branches.find((b) => b.name === branch)?.sha;
  const job = branch ? state.jobs[branch] : null;

  useEffect(() => {
    if (!branch) return;
    let stale = false;
    api(`/api/details?branch=${encodeURIComponent(branch)}`)
      .then((d) => !stale && setDetails(d))
      .catch(() => !stale && setDetails(null));
    return () => {
      stale = true;
    };
  }, [branch, head, job?.status]);

  if (!open || !branch) return <aside className="panel closed" />;
  const vs = state.vsDefault[branch];
  const isDefault = branch === state.defaultBranch;

  return (
    <aside className="panel">
      <button className="close" onClick={onClose} aria-label="Close">×</button>
      <h2 className="branch-name">{branch}</h2>
      <div className={`chip ${status}`}>{STATUS_TEXT[status] ?? status}</div>

      <button className="primary wide" onClick={() => onNewBranch(branch)}>＋ New branch from here</button>

      {!isDefault && vs && job?.status !== 'running' && (
        <section>
          <h3>Into {state.defaultBranch}</h3>
          {vs.status === 'clean' && <p>Can be merged cleanly. Drag this branch's end-dot onto <b>{state.defaultBranch}</b>.</p>}
          {vs.status === 'merged' && <p>Everything here is already in <b>{state.defaultBranch}</b>.</p>}
          {vs.status === 'conflict' && (
            <>
              <p>Conflicts with <b>{state.defaultBranch}</b> in:</p>
              <ul className="files">{vs.files.map((f) => <li key={f}>{f}</li>)}</ul>
              <button className="wide" onClick={() => onResolve(branch, state.defaultBranch)}>Resolve with Claude</button>
            </>
          )}
        </section>
      )}

      {job && (
        <section>
          <h3>Claude's task <span className={`job-status ${job.status}`}>{job.status}</span></h3>
          <blockquote>{job.prompt}</blockquote>
          {job.status === 'running' && <p className="activity"><span className="spinner" />{job.activity}</p>}
          {job.summary && <div className="summary">{job.summary}</div>}
          <p className="muted small">
            from {job.base} · {duration(job)}
            {job.costUsd != null && ` · ≈$${job.costUsd.toFixed(2)} at API prices`}
            {job.authSource && job.authSource !== 'none' && ` · billed via ${job.authSource}`}
          </p>
        </section>
      )}

      {details && (
        <section>
          <h3>{details.comparedTo ? `Changes since ${details.comparedTo}` : 'Recent commits'}</h3>
          {details.commits.length === 0 && <p className="muted">No commits yet.</p>}
          <ul className="commits">
            {details.commits.map((c) => (
              <li key={c.sha}><code>{c.sha}</code> {c.subject} <span className="muted">· {c.when}</span></li>
            ))}
          </ul>
          {details.diffstat && <pre className="diffstat">{details.diffstat}</pre>}
        </section>
      )}
    </aside>
  );
}
