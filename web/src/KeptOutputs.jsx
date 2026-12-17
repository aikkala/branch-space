import { useEffect, useState } from 'react';
import { api } from './api.js';
import { formatSize } from './attachments.js';
import { keptLine, movedLine } from './keptOutputs.js';

/**
 * The branch panel's "Results kept from its folder": files Claude's work or the chat's commands wrote in the branch's
 * temporary folder that git doesn't keep (results of a run, say), saved by Branch Space before that folder was removed
 * (see server/outputs.js). Lists them and where they are, and can move them into the project's own folder or delete
 * them. `marker`: changes when the kept results may have changed (the page's state). `running`: Claude works on the
 * branch, so moving and deleting wait (new results are saved here when its run ends).
 */
export function KeptOutputs({ branch, marker, remote, running = false }) {
  const [outputs, setOutputs] = useState(null);
  const [note, setNote] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);

  useEffect(() => {
    let live = true;
    api(`/api/outputs?branch=${encodeURIComponent(branch)}`)
      .then((r) => live && setOutputs(r.outputs ?? null))
      .catch(() => live && setOutputs(null));
    return () => {
      live = false;
    };
  }, [branch, marker]);
  useEffect(() => {
    setNote(null);
    setError(null);
    setSure(false);
  }, [branch]);

  if (!outputs && !note) return null;
  const act = async (url) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api(url, { branch });
      setOutputs(r.outputs ?? null);
      return r;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy(false);
      setSure(false);
    }
  };
  const move = async () => {
    const r = await act('/api/outputs/move');
    if (r) setNote(movedLine(r));
  };
  const waitTitle = 'You can move or delete these once Claude finishes: new results are saved here when its run ends.';
  const drop = async () => {
    if (await act('/api/outputs/delete')) setNote('The kept results were deleted.');
  };

  return (
    <section className="kept-outputs">
      <h3>Results kept from its folder</h3>
      {outputs && (
        <>
          <p className="muted small">
            Files the work wrote that aren't saved on the branch (for example a run's results in a folder the project
            ignores). Claude's folder for this branch is temporary, so Branch Space kept them here before removing it:
            {' '}{keptLine(outputs)}.
          </p>
          <details className="kept-files">
            <summary>Show the files</summary>
            <ul className="files neutral">
              {outputs.files.map((f) => (
                <li key={f.path}>{f.path} <span className="muted small">· {formatSize(f.size)}</span></li>
              ))}
              {outputs.count > outputs.files.length && <li className="muted">…and {outputs.count - outputs.files.length} more</li>}
            </ul>
          </details>
          <p className="muted small">They are in this folder on your computer: <code className="kept-folder">{outputs.folder}</code></p>
          {!remote && (
            <button className="wide" disabled={busy || running} onClick={move}
                    title={running ? waitTitle : "Put each file at the same place in the project's own folder. Files already there are not replaced."}>
              Move them into the project's folder
            </button>
          )}
          {sure ? (
            <div className="kept-sure">
              <span className="small">Delete these files for good?</span>
              <button className="danger" disabled={busy || running} onClick={drop} title={running ? waitTitle : undefined}>Delete</button>
              <button disabled={busy} onClick={() => setSure(false)}>Keep them</button>
            </div>
          ) : (
            <button className="wide" disabled={busy || running} onClick={() => setSure(true)} title={running ? waitTitle : 'Delete the kept results for good'}>
              Delete them…
            </button>
          )}
          {running && <p className="muted small kept-wait">You can move or delete these once Claude finishes.</p>}
        </>
      )}
      {note && <p className="small">{note}</p>}
      {error && <p className="error small">{error}</p>}
    </section>
  );
}
