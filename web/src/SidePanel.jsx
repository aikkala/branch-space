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

export function SidePanel({ open, branch, state, status, onClose, onNewBranch, onResolve, onAskIdeas, onBuildIdea, onDismissIdea, onRunFrom }) {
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

      <RunFrom branch={branch} update={state.update} running={job?.status === 'running'} onRunFrom={onRunFrom} />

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

      <Ideas
        entry={state.suggestions?.[branch]}
        head={head}
        busy={job?.status === 'running'}
        onAsk={() => onAskIdeas(branch)}
        onBuild={(idea) => onBuildIdea(branch, idea)}
        onDismiss={(idea) => onDismissIdea(branch, idea.id)}
      />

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

const KIND_TEXT = { feature: 'New feature', fix: 'Fix', test: 'Tests', cleanup: 'Clean-up', docs: 'Docs' };

/** Claude's ideas for what to build next from this branch. */
function Ideas({ entry, head, busy, onAsk, onBuild, onDismiss }) {
  const thinking = entry?.status === 'thinking';
  const ideas = entry?.ideas ?? [];
  const outdated = entry && head && entry.sha !== head && !thinking;
  return (
    <section className="ideas">
      <h3>Ideas for next branches</h3>
      {!entry && <p className="muted">Claude can look through the project and suggest features, fixes or tests to build next.</p>}
      {thinking && <p className="activity"><span className="spinner" />{entry.activity || 'Claude is looking through the project…'}</p>}
      {entry?.status === 'failed' && <p className="error small">Claude couldn't come up with ideas: {entry.error}</p>}
      {entry?.status === 'done' && !ideas.length && <p className="muted">No ideas left. Ask again for more.</p>}
      {ideas.length > 0 && outdated && <p className="muted small">These ideas are from before the latest changes on this branch.</p>}
      {ideas.map((idea) => (
        <div key={idea.id} className={`idea ${idea.kind}`}>
          <div className="idea-top">
            <span className="kind">{KIND_TEXT[idea.kind] ?? idea.kind}</span>
            <button className="dismiss" onClick={() => onDismiss(idea)} title="Not interested: remove this idea" aria-label="Remove idea">×</button>
          </div>
          <div className="idea-title">{idea.title}</div>
          {idea.why && <p className="idea-why">{idea.why}</p>}
          <button className="build" onClick={() => onBuild(idea)} disabled={busy} title={busy ? 'Wait for Claude to finish this branch first' : undefined}>
            Build this…
          </button>
        </div>
      ))}
      <button className="wide" onClick={onAsk} disabled={thinking}>
        {thinking ? 'Thinking…' : entry ? '✦ Ask Claude for new ideas' : '✦ Suggest next branches'}
      </button>
    </section>
  );
}

// Run the app itself from this branch, to try out what was built here.
function RunFrom({ branch, update, running, onRunFrom }) {
  if (!update?.canSwitch) return null;
  if (update.branch === branch) {
    return <p className="run-from-here">The app is running from this branch.</p>;
  }
  if (update.pending && update.target === branch) {
    return <p className="run-from-here">The app will switch to this branch when Claude has finished.</p>;
  }
  return (
    <button
      className="wide"
      onClick={() => onRunFrom(branch)}
      disabled={update.pending || running}
      title={
        running
          ? 'Wait for Claude to finish this branch first'
          : 'Restart this app using the code on this branch, so you can try it out. If Claude is working, it waits until Claude has finished.'
      }
    >
      Run the app from this branch
    </button>
  );
}
