import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { FileGroup } from './RemoveTab.jsx';
import { commandWords, filesAndSize, leftOutWords, notRecorded, offered, othersAtWork, startTicked, ticked } from './jobFiles.js';
import { branchTabTitle, busyTabsWords, nextPicked, removeBranchLabel, tabsBoxLabel, undoWarning } from './removeBranch.js';

const w = commandWords;

/**
 * Ask before removing a branch; warns when it has work that isn't in the main line yet. The commands in its chats go
 * with those chats (undo brings them back). Everything else is kept unless the person ticks it (see
 * server/branchRemoval.js): "Also remove its N Console tabs" (those holding runs of it; a tab still running a command
 * stays), and "Also delete files", the same list as the Console's Remove window (RemoveTab.jsx): the files the branch's
 * commands made and, with the tabs ticked, those their runs made, moved to the computer's bin. Left out when there are no
 * such files. `onRemove({ tabs, files })` removes it; only the names the server gave the files are sent back.
 */
export function RemoveBranchDialog({ branch, defaultBranch, unmergedCount, onCancel, onRemove }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null); // { tabs: [{ id, n, name, command, busy }], commands }
  const [withTabs, setWithTabs] = useState(false);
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
  useEffect(() => {
    let live = true;
    setLooking(null);
    api(`/api/branches/remove-files?${q}&tabs=${withTabs ? 1 : 0}`).then((res) => {
      if (!live) return;
      setPicked((p) => (last.current ? nextPicked(last.current, p, res) : startTicked(res)));
      last.current = res;
      setOffer({ ...res, tabs: withTabs });
    }).catch((err) => live && setLooking(err.message));
    return () => { live = false; };
  }, [q, withTabs]);

  const tabs = info?.tabs ?? [];
  const free = tabs.filter((t) => !t.busy);
  const running = tabs.filter((t) => t.busy).map((t) => t.n);
  const tabsGoing = withTabs ? free.length : 0;
  const list = offered(offer);
  const hasFiles = list.length > 0;
  const on = also && hasFiles && !offer.bin ? ticked(list, picked) : { n: 0, bytes: 0 };
  // (While the list is looked up again for the tab box, the files ticked may not be the ones the server will go by.)
  const stale = on.n > 0 && offer.tabs !== withTabs;
  const warning = undoWarning({ tabs: tabsGoing, files: on.n });
  const close = () => !busy && onCancel();
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRemove({ tabs: tabsGoing > 0, files: on.n ? list.filter((f) => picked.has(f.key)).map((f) => f.key) : [] });
    } catch (err) {
      setError(w(err.message));
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={close} label="Remove this branch?" className="remove-branch">
      <h2>Remove this branch?</h2>
      <p>
        <b>{branch}</b> will disappear from the picture, along with Claude's notes and ideas for it
        {info?.commands ? `, and its chats with the ${info.commands === 1 ? 'command' : `${info.commands} commands`} run in them` : ''}.
      </p>
      {unmergedCount > 0 ? (
        <p className="warning">
          It has {unmergedCount === 1 ? '1 change' : `${unmergedCount} changes`} that {unmergedCount === 1 ? 'is' : 'are'} not
          in <b>{defaultBranch}</b> yet. {unmergedCount === 1 ? 'It' : 'They'} will be thrown away.
        </p>
      ) : (
        <p className="muted">Everything on it is already in <b>{defaultBranch}</b>, so nothing is lost.</p>
      )}
      {tabs.length > 0 && (
        <div className="remove-branch-more">
          <label className="check">
            <input type="checkbox" checked={withTabs} disabled={busy || !free.length} onChange={(e) => setWithTabs(e.target.checked)} />
            <span>{tabsBoxLabel(tabs.length)}</span>
          </label>
          <p className="muted small">
            {tabs.length === 1 ? 'It holds' : 'They hold'} runs of commands on this branch: {tabs.map(branchTabTitle).join(', ')}.
            {!withTabs && ` Unticked, ${tabs.length === 1 ? 'it stays' : 'they stay'} in the Console, with a note that the branch was removed.`}
          </p>
          {busyTabsWords(running) && <p className="warning small">{busyTabsWords(running)}</p>}
        </div>
      )}
      {hasFiles && (
        <div className="job-files remove-branch-files">
          <label className="check">
            <input type="checkbox" checked={also} disabled={busy} onChange={(e) => setAlso(e.target.checked)} />
            <span>Also delete files {withTabs ? 'its commands and the runs in those tabs' : 'its commands'} made</span>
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
        <button className="danger" onClick={remove} disabled={busy || stale}>{busy ? 'Removing…' : removeBranchLabel({ tabs: tabsGoing, files: on.n })}</button>
      </div>
    </Modal>
  );
}
