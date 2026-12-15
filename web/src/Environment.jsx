import { useEffect, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { ENV_CHOICES, envBody, envFormFrom, envNote, envSummary, linkedEnvWords } from './environment.js';

// "How the code runs…", opened from Settings (and the Console's "Runs in" line): which Python environment tool or environment this project uses, so
// Claude's tasks run things that way and never change your own environments (see server/projectEnv.js).

/** What the project's code runs in now, as { text, warn } (null while loading); asked again when `again` changes. */
export function useEnvSummary(again = 0) {
  const [summary, setSummary] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/environment').then((res) => live && setSummary(envSummary(res))).catch(() => live && setSummary(null));
    return () => {
      live = false;
    };
  }, [again]);
  return summary;
}

export function EnvironmentDialog({ project, onClose }) {
  const [state, setState] = useState(null); // { saved, guess, effective, linked } from the server
  const [form, setForm] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/api/environment')
      .then((res) => {
        setState(res);
        setForm(envFormFrom(res));
      })
      .catch((err) => setError(err.message));
  }, []);

  const save = async () => {
    const { body, error: missing } = envBody(form);
    if (missing) return setError(missing);
    setBusy(true);
    setError(null);
    try {
      await api('/api/environment', body);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const note = envNote(state);
  const others = linkedEnvWords(state?.linked);
  const guess = state?.guess?.kind && state.guess.kind !== 'none' ? state.guess : null;

  return (
    <Modal onCancel={busy ? () => {} : onClose} name="environment">
      <h2>How {project}’s code runs</h2>
      <p className="muted">
        Say which Python environment {project} uses, and Claude runs its code that way in every task. Claude never
        installs anything into your own environments: when a task needs a new package, it adds it to the project’s
        list of packages on the branch, and its summary tells you which ones to add to your own environment after
        merging.
      </p>
      {!form && !error && <p className="muted">Loading…</p>}
      {form && (
        <div className="env-choices" role="radiogroup" aria-label="How the code runs">
          {ENV_CHOICES.map((c) => (
            <div key={c.kind} className="env-choice">
              <label className="check">
                <input type="radio" name="env-kind" checked={form.kind === c.kind} disabled={busy} onChange={() => set({ kind: c.kind })} />
                <span>
                  <strong>{c.label}</strong>
                  {guess?.kind === c.kind && <span className="env-guess"> · guessed from {guess.why}</span>}
                  <span className="env-hint">{c.hint}</span>
                </span>
              </label>
              {form.kind === c.kind && c.field === 'name' && (
                <input
                  className="env-field"
                  value={form.name}
                  disabled={busy}
                  placeholder="Its name, as in “conda activate <name>”"
                  aria-label="Name of the conda environment"
                  onChange={(e) => set({ name: e.target.value })}
                />
              )}
              {form.kind === c.kind && c.field === 'folder' && (
                <input
                  className="env-field"
                  value={form.folder}
                  disabled={busy}
                  placeholder="Its folder, for example .venv (inside the project) or a full path"
                  aria-label="Folder of the virtual environment"
                  onChange={(e) => set({ folder: e.target.value })}
                />
              )}
            </div>
          ))}
        </div>
      )}
      {note && <p className="check-note">{note}</p>}
      {others.length > 0 && (
        <div className="check-note">
          Projects {project} uses (when a task uses one, Claude is told how to run its tests too; change it in that
          project’s own menu):
          <ul className="env-linked">
            {others.map((w) => <li key={w}>{w}</li>)}
          </ul>
        </div>
      )}
      {error && <p className="problem">{error}</p>}
      <div className="actions">
        <button onClick={onClose} disabled={busy}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || !form}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </Modal>
  );
}
