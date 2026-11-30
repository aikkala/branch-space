import { useEffect, useState } from 'react';
import { api } from './api.js';
import { addItem, itemNote, removeItem, setMode, typedPath, unpicked } from './bringAlong.js';

// Settings → "Bring along into branch copies": the files and folders kept out of the project's saved history on
// purpose (.env, data/, …) that are brought into the copies where Claude works on a branch and where a branch chat's
// commands run. Each is copied or shared (linked to the real one). Saved for the project (see server/bringAlong.js);
// every change is saved at once.
export function BringAlongSection({ Section }) {
  const [data, setData] = useState(null);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/bring-along').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  const save = async (items) => {
    setSaving(true);
    setError(null);
    try {
      setData(await api('/api/bring-along', { items: items.map(({ path, mode }) => ({ path, mode })) }));
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const items = data?.items ?? [];
  const choices = data ? unpicked(data.options, items) : [];
  const addTyped = async () => {
    const p = typedPath(typed);
    if (!p) {
      setError('Write the place of a file or folder inside your project folder, such as .env or data/models.');
      return;
    }
    if (await save(addItem(items, p, typed.trim().endsWith('/') ? 'folder' : null))) setTyped('');
  };
  return (
    <Section title="Bring along into branch copies" scope="Saved for this project">
      <p className="muted setting-note">
        Claude works on each branch in a copy of the project, and a branch chat’s commands run in one too. A copy only
        has what is saved with the project, so files kept out on purpose, such as secrets and settings (.env) or big
        data and model folders, are missing there. Pick the ones to bring along into every new copy. Something already
        there is never replaced.
      </p>
      <p className="muted setting-note">
        <strong>Copy</strong> gives each copy its own (usual for single files). <strong>Share</strong> links to the
        real one in your project folder, so big data takes no extra space (usual for folders), but <strong>anything
        written into a shared item changes the real one in your project folder</strong>. When a copy is cleared away,
        a shared item only loses its link: your own files are never deleted.
      </p>
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <ul className="bring-along-list">
          {items.length === 0 && <li className="muted">Nothing is brought along yet.</li>}
          {items.map((item) => {
            const note = itemNote(item);
            return (
              <li key={item.path} className="bring-along-item">
                <div className="setting-row">
                  <span className="setting-text">
                    <strong className="bring-along-path">{item.path}{item.kind === 'folder' ? '/' : ''}</strong>
                    <span className={note.warn ? 'bring-along-warn' : 'muted'}>{note.text}</span>
                  </span>
                  <select className="plain-select" value={item.mode} disabled={saving} aria-label={`How to bring ${item.path} along`}
                          onChange={(e) => save(setMode(items, item.path, e.target.value))}>
                    <option value="copy">Copy</option>
                    <option value="share">Share the real one</option>
                  </select>
                  <button disabled={saving} onClick={() => save(removeItem(items, item.path))} aria-label={`Stop bringing ${item.path} along`}>
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {data && (
        <div className="setting-row bring-along-add">
          <select className="plain-select" value="" disabled={saving || !choices.length} aria-label="Add a file or folder"
                  onChange={(e) => {
                    const o = choices.find((c) => c.path === e.target.value);
                    if (o) save(addItem(items, o.path, o.kind));
                  }}>
            <option value="">{choices.length ? 'Add a file or folder…' : 'No other unsaved files or folders found'}</option>
            {choices.map((o) => <option key={o.path} value={o.path}>{o.path}{o.kind === 'folder' ? '/' : ''}</option>)}
          </select>
          <input className="plain" placeholder="or type its place, e.g. config/dev.yaml" value={typed} disabled={saving}
                 aria-label="Place of a file or folder in the project folder"
                 onChange={(e) => setTyped(e.target.value)}
                 onKeyDown={(e) => { if (e.key === 'Enter') addTyped(); }} />
          <button disabled={saving || !typed.trim()} onClick={addTyped}>Add</button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </Section>
  );
}
