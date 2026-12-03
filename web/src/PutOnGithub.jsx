import { useEffect, useId, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';

// Putting a project on GitHub: who may see it there (shared with the start screen's "Also put it on GitHub"), and
// the project menu's "Put it on GitHub…" for a project kept on this computer only (made without GitHub, or whose
// GitHub step didn't work). The server does the same step as the start screen (see putOnGithub in newProject.js).

/** Private or public on GitHub, with a warning for public. */
export function GithubVisibility({ visibility, onChange, disabled }) {
  const group = useId(); // the start screen can show two of these at once
  return (
    <div className="github-visibility" role="radiogroup" aria-label="Who can see it on GitHub">
      <label className="tick">
        <input type="radio" name={group} checked={visibility === 'private'} disabled={disabled} onChange={() => onChange('private')} />
        Private <span className="muted">· only you (and people you invite) can see it</span>
      </label>
      <label className="tick">
        <input type="radio" name={group} checked={visibility === 'public'} disabled={disabled} onChange={() => onChange('public')} />
        Public <span className="muted">· anyone on the internet can see it</span>
      </label>
      {visibility === 'public' && (
        <p className="check-note small">Everything in the project will be visible to anyone. Leave out passwords and private files.</p>
      )}
    </div>
  );
}

/** The project menu's "Put it on GitHub…" window. `onDone()` after it worked (the page then shows GitHub's buttons). */
export function PutOnGithubDialog({ project, mainLine, onClose, onDone }) {
  const [check, setCheck] = useState(null); // { ready, help, name } from the server
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState('private');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null); // { url, visibility, note }

  const ask = () => {
    setError(null);
    api('/api/github/put-on')
      .then((res) => {
        setCheck(res);
        setName((n) => n || res.name);
      })
      .catch((err) => setError(err.message));
  };
  useEffect(ask, []);

  const go = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api('/api/github/put-on', { name: name.trim(), visibility });
      setDone(res);
      onDone?.();
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };

  if (done) {
    return (
      <Modal onCancel={onClose} className="put-on-github">
        <h2>{project} is on GitHub</h2>
        <p>
          It is {done.visibility === 'public' ? 'public' : 'private'} there
          {done.url ? <> at <a href={done.url} target="_blank" rel="noreferrer">{done.url}</a></> : null}.
          {!done.note && ` ${done.branch} was sent there, and from now on Claude's work can go in as PRs.`}
        </p>
        {done.note && <p className="check-note">{done.note}</p>}
        <div className="actions">
          <button className="primary" onClick={onClose}>Done</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal onCancel={busy ? () => {} : onClose} className="put-on-github">
      <h2>Put {project} on GitHub</h2>
      <p className="muted">
        {project} is only on this computer now. This makes a copy of it on your GitHub account and sends {mainLine} there,
        so it is backed up, others can see it if you like, and Claude's work can go in as PRs.
      </p>
      {!check && !error && <p className="muted">Checking GitHub…</p>}
      {check && !check.ready && (
        <>
          <p className="check-note">{check.help}</p>
          <div className="actions">
            <button onClick={onClose}>Close</button>
            <button className="primary" onClick={ask}>Check again</button>
          </div>
        </>
      )}
      {check?.ready && (
        <div className="new-project">
          <label>
            Name on GitHub
            <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()}
                   spellCheck={false} disabled={busy} />
          </label>
          <GithubVisibility visibility={visibility} onChange={setVisibility} disabled={busy} />
          {busy && <p className="activity"><span className="spinner" />Putting it on GitHub…</p>}
        </div>
      )}
      {error && <p className="problem">{error}</p>}
      {check?.ready && (
        <div className="actions">
          <button onClick={onClose} disabled={busy}>Cancel</button>
          <button className="primary" onClick={go} disabled={busy || !name.trim()}>{busy ? 'Putting it there…' : 'Put it on GitHub'}</button>
        </div>
      )}
      {!check && error && (
        <div className="actions">
          <button onClick={onClose}>Close</button>
        </div>
      )}
    </Modal>
  );
}
