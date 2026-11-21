import { useEffect, useRef, useState } from 'react';

const EXAMPLES = [
  'Add a dark mode toggle to the settings page',
  'Fix: the signup form accepts an empty email address',
  'Write tests for the price calculation module',
];

export function slugify(text, existing) {
  const words = text
    .toLowerCase()
    .replace(/^fix:?\s*/, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !['a', 'an', 'the', 'to', 'of', 'for', 'and', 'in', 'on'].includes(w))
    .slice(0, 5);
  const prefix = /^\s*fix\b/i.test(text) ? 'fix' : 'feature';
  const base = `${prefix}/${words.join('-') || 'new-branch'}`;
  let name = base;
  for (let i = 2; existing.has(name); i++) name = `${base}-${i}`;
  return name;
}

function Modal({ children, onCancel }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div className="backdrop" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal" role="dialog">{children}</div>
    </div>
  );
}

export function NewBranchDialog({ from, label, existing, initialPrompt = '', initialName = '', fromChat = false, onCancel, onSubmit }) {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [name, setName] = useState(initialName);
  const [nameTouched, setNameTouched] = useState(!!initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const ref = useRef(null);

  useEffect(() => ref.current?.focus(), []);
  const effectiveName = nameTouched ? name : slugify(prompt, existing);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ from, name: effectiveName, prompt });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal onCancel={onCancel}>
      <form onSubmit={submit}>
        <h2>{initialPrompt ? 'Build this idea' : 'New branch'}</h2>
        <p className="muted">
          Starting from {label}
          {fromChat ? ' · Filled in from your chat; trim it down to what you want built' : initialPrompt && ' · Claude wrote this task; change anything you like'}
        </p>
        <label>
          What should this branch do?
          <textarea
            ref={ref}
            rows={7}
            value={prompt}
            placeholder={EXAMPLES.join('\n')}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && submit(e)}
          />
        </label>
        <label>
          Branch name
          <input
            value={effectiveName}
            onChange={(e) => {
              setNameTouched(true);
              setName(e.target.value);
            }}
          />
        </label>
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button type="button" onClick={onCancel}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !prompt.trim() || !effectiveName.trim()}>
            {busy ? 'Starting…' : 'Let Claude build it'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Ask before removing a branch; warns when it has work that isn't in the main line yet. */
export function RemoveBranchDialog({ branch, defaultBranch, unmergedCount, onCancel, onRemove }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRemove();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={onCancel}>
      <h2>Remove this branch?</h2>
      <p><b>{branch}</b> will disappear from the picture, along with Claude's notes and ideas for it.</p>
      {unmergedCount > 0 ? (
        <p className="warning">
          It has {unmergedCount === 1 ? '1 change' : `${unmergedCount} changes`} that {unmergedCount === 1 ? 'is' : 'are'} not
          in <b>{defaultBranch}</b> yet. {unmergedCount === 1 ? 'It' : 'They'} will be thrown away.
        </p>
      ) : (
        <p className="muted">Everything on it is already in <b>{defaultBranch}</b>, so nothing is lost.</p>
      )}
      <p className="muted small">You can undo this for a short while from the message that appears afterwards.</p>
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="danger" onClick={remove} disabled={busy}>{busy ? 'Removing…' : 'Remove branch'}</button>
      </div>
    </Modal>
  );
}

export function ConflictDialog({ source, target, files, onCancel, onResolve }) {
  return (
    <Modal onCancel={onCancel}>
      <h2>These branches conflict</h2>
      <p>
        <b>{source}</b> and <b>{target}</b> both changed the same parts of {files.length === 1 ? 'this file' : 'these files'}:
      </p>
      <ul className="files">
        {files.map((f) => <li key={f}>{f}</li>)}
      </ul>
      <p className="muted">
        Claude can do the merge on a new branch made from <b>{target}</b> and resolve the conflicts there.
        When it is done, drag that branch onto <b>{target}</b>.
      </p>
      <div className="actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={onResolve}>Resolve with Claude</button>
      </div>
    </Modal>
  );
}
