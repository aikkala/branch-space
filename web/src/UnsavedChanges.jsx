import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './Dialogs.jsx';
import { DiffDialog } from './DiffDialog.jsx';
import { filesWord, kindWords, unsavedWords, untrackedWords } from './unsavedChanges.js';

/**
 * "Your project folder has unsaved changes": opened instead of an error when the project folder can't be moved (the
 * "Your project folder" pin, see moveHere in App.jsx) or switched for a chat command (its card, see ChatRun.jsx)
 * because tracked files there have edits nobody has saved as a commit yet. Lists the files (clicking one shows its
 * changes in the changes window, compared with the last saved version) and offers to keep the edits on a new branch
 * and move, to throw them away and move (after asking "gone for good?"), or to cancel.
 *
 * With `purpose` 'view' (clicking the pin's "unsaved changes" note) nothing moves: it only shows the edits (and the new
 * files never committed, which nothing here touches) and offers to keep them on a new branch or throw them away.
 *
 * `info`: the server's `unsaved` ({ sha, branch, files: [{ path, oldPath, kind }], total, stamp }, in view mode also
 * `untracked` and `untrackedTotal`); `where`: plain words for where the folder goes ("to main"), or null; `purpose`:
 * 'move', 'switch' (a chat command, which runs afterwards) or 'view'. `onResolve(how, stamp)` ('keep' or 'discard')
 * does it and resolves once done; when it throws, the window stays open and says why (a newer list of files may come
 * in as `info` meanwhile).
 */
export function UnsavedChanges({ info, where = null, purpose = 'move', onCancel, onResolve }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [diff, setDiff] = useState(null);
  const words = unsavedWords(info, { where, purpose });
  const files = info?.files ?? [];
  const more = Math.max(0, (info?.total ?? files.length) - files.length);
  const untracked = purpose === 'view' ? (info?.untracked ?? []) : [];
  const untrackedMore = Math.max(0, (info?.untrackedTotal ?? untracked.length) - untracked.length);
  // In view mode the folder may have only new files: then there is nothing to keep or throw away.
  const canResolve = (info?.total ?? files.length) > 0;

  const resolve = async (how) => {
    setBusy(how);
    setError(null);
    try {
      await onResolve(how, info.stamp);
    } catch (err) {
      setError(err.message);
      setConfirming(false);
      setBusy(null);
    }
  };

  return createPortal(
    <Modal onCancel={() => !busy && onCancel()} className="unsaved-panel" label={words.title} name="unsaved-changes">
      <h2>{words.title}</h2>
      <p>{words.intro}</p>
      {canResolve && <ul className="unsaved-files">
        {files.map((f) => (
          <li key={`${f.oldPath ?? ''}>${f.path}`}>
            <button className="unsaved-file" title="See the changes to this file"
                    onClick={() => setDiff({ from: info.sha, folder: true, path: f.path, oldPath: f.oldPath ?? null, status: f.kind, symbol: null })}>
              <code className="unsaved-path">{f.path}</code>
              <span className={`unsaved-kind ${f.kind}`}>{kindWords(f)}</span>
            </button>
          </li>
        ))}
        {more > 0 && <li className="muted small">…and {filesWord(more)} more</li>}
      </ul>}
      {canResolve && purpose !== 'view' && <p className="muted small">Click a file to see what was changed in it.</p>}
      {untracked.length > 0 && (
        <>
          <h3 className="unsaved-subhead">{untrackedWords(untracked.length + untrackedMore)}</h3>
          <ul className="unsaved-files unsaved-untracked" title="New files git doesn't track: keeping or throwing away the edits leaves them as they are">
            {untracked.map((p) => <li key={p}><code className="unsaved-path">{p}</code></li>)}
            {untrackedMore > 0 && <li className="muted small">…and {filesWord(untrackedMore)} more</li>}
          </ul>
        </>
      )}
      {error && <div className="error" role="alert">{error}</div>}
      {!canResolve ? (
        <div className="actions unsaved-actions">
          <button onClick={onCancel}>{words.cancel}</button>
        </div>
      ) : confirming ? (
        <>
          <p className="warning unsaved-confirm" role="alert">{words.confirm}</p>
          <div className="actions">
            <button onClick={() => setConfirming(false)} disabled={!!busy}>Back</button>
            <button className="danger" onClick={() => resolve('discard')} disabled={!!busy}>
              {busy === 'discard' ? words.discarding : words.confirmButton}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small">{words.keepHint}</p>
          <div className="actions unsaved-actions">
            <button onClick={onCancel} disabled={!!busy}>{words.cancel}</button>
            <button className="danger" onClick={() => setConfirming(true)} disabled={!!busy}>{words.discard}</button>
            <button className="primary" onClick={() => resolve('keep')} disabled={!!busy}>
              {busy === 'keep' ? 'Keeping them…' : words.keep}
            </button>
          </div>
        </>
      )}
      {diff && <DiffDialog target={diff} onClose={() => setDiff(null)} />}
    </Modal>,
    document.body,
  );
}
