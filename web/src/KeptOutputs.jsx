import { useEffect, useState } from 'react';
import { api } from './api.js';
import { OtherFiles } from './ChatRun.jsx';
import { keptLine, movedLine } from './keptOutputs.js';
import { WaitGroup } from './WaitGroup.jsx';

/**
 * The branch panel's "Untracked files from Claude's copy": files Claude's work or the chat's commands wrote in the
 * branch's temporary copy that git doesn't track (results of a run, say), saved by Branch Space before that copy was
 * removed (see server/outputs.js). A card with one short line (how many, how big), the folder they are in and a tree of
 * them by folder (the one chat runs use, see OtherFiles in ChatRun.jsx), then "Move into project folder" and "Delete…"
 * in one row; deleting asks first. `marker`: changes when the kept files may have changed (the page's state).
 * `running`: Claude works on the branch, so moving and deleting wait (new files are saved here when its run ends).
 */
const WAIT_REASON = 'Moving and deleting open up once Claude finishes: new files are saved here when its run ends.';
// What these files are, on hover over the card's line.
const ABOUT = "Files this work made that git doesn't track, so they aren't part of the branch (for example the results of a run). "
  + "Claude's copy of the branch was only temporary, so Branch Space saved them before clearing it away.";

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
  const waitTitle = WAIT_REASON;
  const drop = async () => {
    if (await act('/api/outputs/delete')) setNote('The untracked files were deleted.');
  };

  return (
    <section className="side-card kept-outputs">
      <h3>Untracked files from Claude's copy</h3>
      {outputs && (
        <>
          <p className="muted small" title={ABOUT}>
            {keptLine(outputs)}, saved before Claude's copy was cleared away, in <code className="kept-folder">{outputs.folder}</code>
          </p>
          <OtherFiles jobId={null} files={outputs.files} more={outputs.count - outputs.files.length} label={null} />
          {/* While Claude works the buttons are greyed out, with the reason in the same box (see WaitGroup.jsx). */}
          <WaitGroup reason={running ? WAIT_REASON : null} className="kept-wait">
            {sure ? (
              <div className="kept-sure">
                <span className="small">Delete these files for good?</span>
                <button className="danger" disabled={busy || running} onClick={drop} title={running ? waitTitle : undefined}>Delete</button>
                <button disabled={busy} onClick={() => setSure(false)}>Keep them</button>
              </div>
            ) : (
              <div className="card-row">
                {!remote && (
                  <button disabled={busy || running} onClick={move}
                          title={running ? waitTitle : "Moves all of these files into the project's own folder, each at the same place as in Claude's copy. Files already there are not replaced. Nothing is committed: they stay untracked there."}>
                    Move all to project folder
                  </button>
                )}
                <button disabled={busy || running} onClick={() => setSure(true)} title={running ? waitTitle : 'Delete these files for good (asks first)'}>
                  Delete…
                </button>
              </div>
            )}
          </WaitGroup>
        </>
      )}
      {note && <p className="small">{note}</p>}
      {error && <p className="error small">{error}</p>}
    </section>
  );
}
