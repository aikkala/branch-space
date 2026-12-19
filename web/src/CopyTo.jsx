import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './Dialogs.jsx';
import { api } from './api.js';
import { copiedWords, copyLabel, copyToPath, foldersPath, isFullPath, pickFolder, resultPath, showToast, splitTyped, suggestFolders, tildePath } from './copyTo.js';

/**
 * "Copy to…" for one of the files or folders job `jobId` made (`item`: { path (as listed), name, folder }), on the
 * computer Branch Space runs on: a small window with the folder to copy it to (starting with the last one used in this
 * project, suggesting the subfolders of what is typed), the full path it gets, and Copy and Cancel. When something is
 * there already it says so and offers "Replace" instead; nothing is ever merged into it. Copied, it closes and a toast
 * says where it went; a problem shows in the window.
 */
export function CopyToWindow({ jobId, item, onClose }) {
  const [to, setTo] = useState(null); // null until the last folder used is known
  const [home, setHome] = useState(null);
  const [listing, setListing] = useState(null); // { dir, folders } for the folder typed so far
  const [plan, setPlan] = useState(null); // { to, target, exists, newFolder } or { to, error }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const field = useRef(null);
  const what = item.folder ? { folder: item.path } : { file: item.path };

  // The last folder copied to in this project, and the home folder (paths in it are shown with ~).
  useEffect(() => {
    let gone = false;
    api(foldersPath())
      .then((r) => {
        if (gone) return;
        setHome(r.home ?? null);
        setTo((t) => t ?? (r.last || '~/'));
      })
      .catch(() => !gone && setTo((t) => t ?? '~/'));
    return () => {
      gone = true;
    };
  }, []);
  // Once it is filled in: the cursor at its end, to type on from there.
  const loaded = to != null;
  useEffect(() => {
    const el = field.current;
    if (!loaded || !el) return;
    el.focus();
    el.setSelectionRange?.(el.value.length, el.value.length);
  }, [loaded]);

  // The subfolders of the folder typed so far, for the suggestions (read again only when that folder changes).
  const { dir, prefix } = splitTyped(to ?? '');
  useEffect(() => {
    if (!dir) return undefined;
    let gone = false;
    const t = setTimeout(() => {
      api(foldersPath(dir)).then((r) => !gone && setListing({ dir, folders: r.folders ?? [] })).catch(() => !gone && setListing({ dir, folders: [] }));
    }, 120);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [dir]);

  // Where it would go, and whether something is there already (the server checks; nothing is copied).
  useEffect(() => {
    if (to == null || !isFullPath(to)) return undefined;
    let gone = false;
    const t = setTimeout(() => {
      api(copyToPath(jobId), { ...what, to, check: true })
        .then((r) => !gone && setPlan({ to, ...r }))
        .catch((err) => !gone && setPlan({ to, error: err.data?.error ?? err.message }));
    }, 200);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [to, jobId, item.path]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = plan?.to === to ? plan : null;
  const exists = !!current?.exists;
  const suggestions = listing?.dir === dir ? suggestFolders(listing.folders, prefix) : [];
  const shown = to == null ? '' : resultPath(to, item.name, item.folder);
  const problem = error ?? (to != null && to.trim() && !isFullPath(to) ? 'Give the folder as a full path, starting with / or ~.' : current?.error ?? null);
  const ready = !!current && !current.error && !busy;

  const copy = async (e) => {
    e?.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api(copyToPath(jobId), { ...what, to, replace: exists });
      showToast(copiedWords({ name: item.name, folder: item.folder, path: r.path, replaced: r.replaced, home }), 'ok');
      onClose();
    } catch (err) {
      // Something got there meanwhile: say so, and offer Replace.
      if (err.data?.exists) setPlan({ ...current, to, exists: true });
      else setError(err.data?.error ?? err.message);
      setBusy(false);
    }
  };

  return createPortal(
    <Modal onCancel={busy ? () => {} : onClose} name="copy-to" label={`Copy ${item.name}`} className="copy-to" escapeFirst>
      <h2>Copy <code>{item.name}{item.folder ? '/' : ''}</code></h2>
      <form className="copy-to-card" onSubmit={copy}>
        <label htmlFor="copy-to-folder" className="copy-to-head">To the folder</label>
        <input id="copy-to-folder" ref={field} type="text" className="copy-to-field" value={to ?? ''} disabled={to == null || busy}
               placeholder="~/results" spellCheck={false} autoCapitalize="off" autoComplete="off"
               onChange={(e) => { setTo(e.target.value); setError(null); }}
               title="A full path on the computer Branch Space runs on; ~ is your home folder. A folder that isn't there yet is made." />
        {suggestions.length > 0 && (
          <div className="copy-to-suggest" role="listbox" aria-label="Folders in it">
            {suggestions.map((name) => (
              <button key={name} type="button" role="option" aria-selected="false" className="copy-to-option"
                      onClick={() => { setTo(pickFolder(dir, name)); field.current?.focus(); }} title={`${dir}${name}/`}>
                {name}/
              </button>
            ))}
          </div>
        )}
        {shown && (
          <p className="copy-to-result">
            <span className="muted">It will be copied to </span><code>{shown}</code>
            {current?.newFolder && !exists && <span className="muted"> (the folder is made)</span>}
          </p>
        )}
        {exists && (
          <p className="copy-to-exists warning">
            {tildePath(current.target, home)}{item.folder ? '/' : ''} is there already. Replace throws it away and puts this copy in its place.
          </p>
        )}
        {problem && <p className="error copy-to-problem">{problem}</p>}
      </form>
      <div className="actions">
        <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className={exists ? 'danger' : 'primary'} onClick={copy} disabled={!ready}
                title={exists ? `Throw away what is at ${shown} and copy ${item.name} there instead` : `Copy ${item.name} to ${shown || 'the folder'}`}>
          {busy && <span className="spinner" />}{copyLabel({ exists, busy })}
        </button>
      </div>
    </Modal>,
    document.body,
  );
}
