import { useEffect, useState } from 'react';
import { api } from './api.js';
import { addItem, itemNote, linkedSource, removeItem, setMode, typedPath, unpicked } from './bringAlong.js';
import { SettingsSection, SettingRow } from './SettingsLayout.jsx';

// Settings → "Bring along into branch copies": the files and folders kept out of the project's saved history on
// purpose (.env, data/, …) that are brought into the copies where Claude works on a branch and where a branch chat's
// commands run. Each is copied or shared (linked to the real one). Saved for the project (see server/bringAlong.js);
// every change is saved at once.
export function BringAlongSection() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/bring-along').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  const save = async (items) => setData(await api('/api/bring-along', { items: items.map(({ path, mode }) => ({ path, mode })) }));
  return (
    <SettingsSection title="Bring along into branch copies" scope="Saved for this project"
                     note={<>
                       <p>
                         Claude works on each branch in a copy of the project, and a branch chat’s commands run in one too. A copy only
                         has what is saved with the project, so files kept out on purpose, such as secrets and settings (.env) or big
                         data and model folders, are missing there. Pick the ones to bring along into every new copy. Something already
                         there is never replaced.
                       </p>
                       <p>
                         <strong>Copy</strong> gives each copy its own (usual for single files). <strong>Share</strong> links to the
                         real one in your project folder, so big data takes no extra space (usual for folders), but <strong>anything
                         written into a shared item changes the real one in your project folder</strong>. When a copy is cleared away,
                         a shared item only loses its link: your own files are never deleted.
                       </p>
                     </>}>
      {!data && !error && <p className="muted">Loading…</p>}
      {data && <BringAlongEditor items={data.items} options={data.options} save={save} />}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}

// Settings → "Bring along into copies of the projects this one uses": the same, for the copy of each linked project a
// task works with (see server/deps.js). A project's own list, set in its own Settings, is shown (and used) when it has
// one; otherwise the list is picked here. Shown only when this project uses other projects.
export function LinkedBringAlongSection() {
  const [projects, setProjects] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/links/bring-along').then((d) => live && setProjects(d.projects)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  if (!error && !projects?.length) return null;
  const save = (p) => async (items) => {
    const next = await api('/api/links/bring-along', { path: p.path, items: items.map(({ path, mode }) => ({ path, mode })) });
    setProjects((all) => all.map((q) => (q.path === p.path ? next : q)));
  };
  return (
    <SettingsSection title="Bring along into copies of the projects this one uses" scope="Saved for this project"
                     note={'When a task works with another project, Claude gets its own copy of that project too, and it has the same gap: '
                       + 'files kept out on purpose (.env, data folders, installed packages) are missing. Pick what to bring into those '
                       + 'copies. Something already there is never replaced, and a shared item only loses its link when the copy is '
                       + 'cleared away.'}>
      {error && <p className="error">{error}</p>}
      {projects?.map((p) => (
        <div key={p.path} className="bring-along-linked">
          <h4 className="setting-subhead">{p.name}</h4>
          <p className="muted setting-note">{linkedSource(p)}</p>
          {!p.missing && (
            <BringAlongEditor items={p.items} options={p.options} save={save(p)} where={`the ${p.name} folder`}
                              readOnly={p.from === 'own'} />
          )}
        </div>
      ))}
    </SettingsSection>
  );
}

/**
 * The chosen items, each with how it is brought along, and a way to add more. `save(items)` saves the new list
 * (throwing on failure); `where`: the folder they come from, for the notes; `readOnly`: only shown.
 */
function BringAlongEditor({ items, options, save: send, where = 'your project folder', readOnly = false }) {
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const save = async (next) => {
    setSaving(true);
    setError(null);
    try {
      await send(next);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const choices = unpicked(options ?? [], items);
  const addTyped = async () => {
    const p = typedPath(typed);
    if (!p) {
      setError(`Write the place of a file or folder inside ${where}, such as .env or data/models.`);
      return;
    }
    if (await save(addItem(items, p, typed.trim().endsWith('/') ? 'folder' : null))) setTyped('');
  };
  return (
    <>
      <ul className="bring-along-list">
        {items.length === 0 && <li className="muted">Nothing is brought along yet.</li>}
        {items.map((item) => {
          const note = itemNote(item, where);
          return (
            <li key={item.path} className="bring-along-item">
              <SettingRow name={<span className="bring-along-path">{item.path}{item.kind === 'folder' ? '/' : ''}</span>}
                          hint={note.text} hintClass={note.warn ? 'bring-along-warn' : 'muted'}>
                {readOnly ? (
                  <span className="muted">{item.mode === 'share' ? 'Shared' : 'Copied'}</span>
                ) : (<>
                  <select className="plain-select" value={item.mode} disabled={saving} aria-label={`How to bring ${item.path} along`}
                          onChange={(e) => save(setMode(items, item.path, e.target.value))}>
                    <option value="copy">Copy</option>
                    <option value="share">Share the real one</option>
                  </select>
                  <button className="link" disabled={saving} onClick={() => save(removeItem(items, item.path))} aria-label={`Stop bringing ${item.path} along`}>
                    Remove
                  </button>
                </>)}
              </SettingRow>
            </li>
          );
        })}
      </ul>
      {!readOnly && (
        <SettingRow className="bring-along-add" name="Add a file or folder"
                    hint={choices.length ? 'Pick one of the ignored files and folders found, or type its place.' : 'Type its place: no other ignored files or folders were found.'}>
          <select className="plain-select" value="" disabled={saving || !choices.length} aria-label="Add a file or folder"
                  onChange={(e) => {
                    const o = choices.find((c) => c.path === e.target.value);
                    if (o) save(addItem(items, o.path, o.kind));
                  }}>
            <option value="">{choices.length ? 'Add a file or folder…' : 'No other ignored files or folders found'}</option>
            {choices.map((o) => <option key={o.path} value={o.path}>{o.path}{o.kind === 'folder' ? '/' : ''}</option>)}
          </select>
          <input className="plain" placeholder="e.g. config/dev.yaml" value={typed} disabled={saving}
                 aria-label={`Place of a file or folder in ${where}`}
                 onChange={(e) => setTyped(e.target.value)}
                 onKeyDown={(e) => { if (e.key === 'Enter') addTyped(); }} />
          <button disabled={saving || !typed.trim()} onClick={addTyped}>Add</button>
        </SettingRow>
      )}
      {error && <p className="error">{error}</p>}
    </>
  );
}
