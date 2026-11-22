import { useEffect, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';

// "Projects this one uses": pick other projects (from the start screen's list) that this project depends on, e.g. a
// library in a sibling folder. Each one gets a faint line in the graph showing where its folder is (see linked.js).

export function LinkedProjectsDialog({ project, onClose, onSaved }) {
  const [options, setOptions] = useState(null);
  const [chosen, setChosen] = useState(new Set());
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/api/links')
      .then((res) => {
        setOptions(res.options);
        setChosen(new Set(res.links));
      })
      .catch((err) => setError(err.message));
  }, []);

  const toggle = (p) =>
    setChosen((c) => {
      const next = new Set(c);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/links', { paths: [...chosen] });
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal onCancel={busy ? () => {} : onClose}>
      <h2>Projects {project} uses</h2>
      <p className="muted">
        Tick the projects that {project} depends on, for example one in a folder next to it. The picture then shows a
        faint line for each, saying which branch its folder is on, and warns you when Claude is changing it somewhere
        {' '}{project} doesn't see.
      </p>
      {!options && !error && <p className="muted">Loading…</p>}
      {options && options.length === 0 && (
        <p className="muted">There are no other projects yet. Open them once from the start screen, and they'll show up here.</p>
      )}
      {options && options.length > 0 && (
        <div className="link-list">
          {options.map((o) => (
            <label key={o.path} className="check">
              <input type="checkbox" checked={chosen.has(o.path)} onChange={() => toggle(o.path)} disabled={busy} />
              <span>
                <strong>{o.name}</strong>
                <span className="link-path">{o.path}{!o.exists && ' · this folder can no longer be found'}</span>
              </span>
            </label>
          ))}
        </div>
      )}
      {error && <p className="problem">{error}</p>}
      <div className="actions">
        <button onClick={onClose} disabled={busy}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || !options}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </Modal>
  );
}
