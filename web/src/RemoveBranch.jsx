import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { FileGroup } from './RemoveTab.jsx';
import { commandWords, filesAndSize, leftOutWords, notRecorded, offered, othersAtWork, startTicked, ticked } from './jobFiles.js';
import { branchTabTitle, busyTabsWords, jobLineNote, jobsHeading, nextPicked, removeBranchLabel, undoWarning } from './removeBranch.js';

const w = commandWords;

/**
 * Ask before removing a branch; warns when it has work that isn't in the main line yet. The commands in its chats go
 * with those chats, without asking (undo brings them back). Everything else is kept unless the person ticks it (see
 * server/branchRemoval.js): each of its jobs in the Console, listed with a tick box of its own, none ticked to start with
 * (one still running can't be ticked; one waiting in the queue is taken off it), and "Also delete files", the same list as
 * the Console's Remove window (RemoveTab.jsx): the files the branch's commands made and those the ticked jobs' runs made,
 * moved to the computer's bin. Left out when there are no such files. `onRemove({ tabs, files })` removes it (`tabs`: the
 * ids of the ticked jobs); only the names the server gave the files are sent back.
 * `claudeWorking`: Claude is still building the branch. Said first, plainly: removing it stops Claude, and the work it
 * has in progress is lost (the server stops Claude before removing it, see POST /branches/remove's `stopClaude`).
 */
export function RemoveBranchDialog({ branch, defaultBranch, unmergedCount, claudeWorking = false, onCancel, onRemove }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null); // { tabs: [{ id, n, name, command, busy, queued }], commands }
  const [chosen, setChosen] = useState(() => new Set()); // the ids of the jobs ticked to go too
  const [also, setAlso] = useState(false);
  const [offer, setOffer] = useState(null);
  const [looking, setLooking] = useState(null); // (why the files couldn't be looked up)
  const [picked, setPicked] = useState(() => new Set());
  const last = useRef(null); // (the list before, so what was ticked stays ticked when it is looked up again)
  const q = `branch=${encodeURIComponent(branch)}`;
  useEffect(() => {
    let live = true;
    api(`/api/branches/remove-info?${q}`).then((d) => live && setInfo(d)).catch(() => live && setInfo({ tabs: [], commands: 0 }));
    return () => { live = false; };
  }, [q]);
  const tabs = info?.tabs ?? [];
  // (The ticked ones that may go: a job still running stays whatever its box said.)
  const going = tabs.filter((t) => !t.busy && chosen.has(t.id)).map((t) => t.id);
  const goingKey = going.join(',');
  useEffect(() => {
    let live = true;
    setLooking(null);
    api(`/api/branches/remove-files?${q}&tabs=${encodeURIComponent(goingKey)}`).then((res) => {
      if (!live) return;
      setPicked((p) => (last.current ? nextPicked(last.current, p, res) : startTicked(res)));
      last.current = res;
      setOffer({ ...res, tabs: goingKey });
    }).catch((err) => live && setLooking(err.message));
    return () => { live = false; };
  }, [q, goingKey]);

  const running = tabs.filter((t) => t.busy).map((t) => t.n);
  const tabsGoing = going.length;
  const list = offered(offer);
  const hasFiles = list.length > 0;
  const on = also && hasFiles && !offer.bin ? ticked(list, picked) : { n: 0, bytes: 0 };
  // (While the list is looked up again for the jobs ticked, the files ticked may not be the ones the server will go by.)
  const stale = on.n > 0 && offer.tabs !== goingKey;
  const warning = undoWarning({ tabs: tabsGoing, files: on.n });
  const choose = (id, yes) => setChosen((c) => {
    const next = new Set(c);
    if (yes) next.add(id);
    else next.delete(id);
    return next;
  });
  const close = () => !busy && onCancel();
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRemove({ tabs: going, files: on.n ? list.filter((f) => picked.has(f.key)).map((f) => f.key) : [] });
    } catch (err) {
      setError(w(err.message));
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={close} label="Remove this branch?" className="remove-branch">
      <h2>Remove this branch?</h2>
      {claudeWorking && (
        <p className="warning remove-branch-working" role="alert">
          <b>Claude is still building {branch}.</b> Removing it stops Claude now, and the work it has in progress is lost.
          Undo brings the branch back for a short while, but Claude won't carry on by itself.
        </p>
      )}
      <p>
        <b>{branch}</b> will disappear from the picture, along with Claude's notes and ideas for it
        {info?.commands ? `, and its chats with the ${info.commands === 1 ? 'command' : `${info.commands} commands`} run in them and their output` : ''}.
      </p>
      {unmergedCount > 0 ? (
        <p className="warning">
          It has {unmergedCount === 1 ? '1 commit' : `${unmergedCount} commits`} that {unmergedCount === 1 ? 'is' : 'are'} not
          in <b>{defaultBranch}</b> yet. {unmergedCount === 1 ? 'It' : 'They'} will be thrown away.
        </p>
      ) : !claudeWorking && (
        <p className="muted">Everything on it is already in <b>{defaultBranch}</b>, so nothing is lost.</p>
      )}
      {tabs.length > 0 && (
        <div className="remove-branch-more">
          <p className="remove-branch-jobs-heading"><b>{jobsHeading(tabs.length)}</b></p>
          <p className="muted small">
            Tick the ones to remove too. The others stay in the Console, with a note that the branch was removed.
          </p>
          <ul className="remove-branch-jobs">
            {tabs.map((t) => (
              <li key={t.id}>
                <label className="check" title={t.command ?? undefined}>
                  <input type="checkbox" checked={!t.busy && chosen.has(t.id)} disabled={busy || t.busy} onChange={(e) => choose(t.id, e.target.checked)} />
                  <span>{branchTabTitle(t)}{jobLineNote(t) && <span className="muted small"> ({jobLineNote(t)})</span>}</span>
                </label>
              </li>
            ))}
          </ul>
          {busyTabsWords(running) && <p className="warning small">{busyTabsWords(running)}</p>}
        </div>
      )}
      {hasFiles && (
        <div className="job-files remove-branch-files">
          <label className="check">
            <input type="checkbox" checked={also} disabled={busy} onChange={(e) => setAlso(e.target.checked)} />
            <span>Also delete files {tabsGoing ? `its commands and the ticked ${tabsGoing === 1 ? 'job' : 'jobs'}` : 'its commands'} made</span>
          </label>
          {also && offer.bin && <p className="warning">{offer.bin} So no files can be deleted here; you can still remove the branch.</p>}
          {also && !offer.bin && (
            <>
              <p className="muted small">The ticked files go to your computer&apos;s bin, so you can still take them back. Disk space is freed only when you empty the bin. Folders stay.</p>
              {offer.folders.length === 1 && <p className="muted small job-files-folder">In {offer.folders[0]}</p>}
              {othersAtWork(offer).map((text) => <p key={text} className="warning small">{w(text)}</p>)}
              <FileGroup title="Made by these commands" list={offer.made} picked={picked} onPicked={setPicked} folders={offer.folders} manyRuns={false} disabled={busy}
                         about="Branch Space saw the commands themselves write these new files." />
              <FileGroup title="Appeared while they ran" list={offer.appeared} picked={picked} onPicked={setPicked} folders={offer.folders} manyRuns={false} disabled={busy}
                         about={w(offer.runs.some((r) => !r.why && !r.unwatched)
                           ? 'These are new too, but Branch Space didn\'t see the job write them. They may be the job\'s (quick writes and programs in containers are missed), or come from another job, Claude or you. Tick only the ones you know.'
                           : 'These are new, but on this computer Branch Space can\'t see which program writes a file. They may be the job\'s, or come from another job, Claude or you. Tick only the ones you know.')} />
              {[...notRecorded(offer), leftOutWords(offer)].filter(Boolean).map((text) => <p key={text} className="muted small">{w(text)}</p>)}
              <p className="job-files-total" aria-live="polite">{on.n ? <>To delete: <b>{filesAndSize(on.n, on.bytes)}</b></> : 'No files ticked: none are deleted.'}</p>
            </>
          )}
        </div>
      )}
      {looking && <p className="muted small">The files its commands made couldn&apos;t be looked up ({looking}), so none can be deleted here.</p>}
      {warning
        ? <p className="warning small">{warning}</p>
        : <p className="muted small">You can undo this for a short while from the message that appears afterwards.</p>}
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={close} disabled={busy}>Cancel</button>
        <button className="danger" onClick={remove} disabled={busy || stale}>
          {busy ? (claudeWorking ? 'Stopping Claude…' : 'Removing…') : removeBranchLabel({ tabs: tabsGoing, files: on.n, stopClaude: claudeWorking })}
        </button>
      </div>
    </Modal>
  );
}
