import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { formatBytes } from './diskUse.js';
import { removeJobWords, removeRunWords, runRow } from './commitRuns.js';
import {
  jobWords, filesAndSize, keptWords, madeRemovedWords, madeRemoveLabel, madeStayWords, leftOutWords, notRecorded, nothingToDelete, offered, othersAtWork, removedWords, removeLabel, startTicked, tickAll, ticked,
} from './jobFiles.js';

/** How many files of a group are drawn before "Show all". */
const FIRST_SHOWN = 200;

/**
 * One group of files ("Made by this job", "Appeared while it ran"): what it means, a tick for each file with its path and
 * size (and its run, when the tab has several), and the group's total. `folders`: shown above their files when there are
 * several (runs on other branches have folders of their own).
 */
export function FileGroup({ title, about, list, picked, onPicked, folders, manyRuns, disabled }) {
  const [all, setAll] = useState(false);
  if (!list.length) return null;
  const on = ticked(list, picked);
  const every = on.n === list.length;
  const shown = all ? list : list.slice(0, FIRST_SHOWN);
  return (
    <section className="job-files-group" aria-label={title}>
      <div className="job-files-head">
        <h3>{title}</h3>
        <span className="muted small">{filesAndSize(list.length, list.reduce((sum, f) => sum + f.size, 0))}</span>
        <button type="button" className="link small" disabled={disabled} onClick={() => onPicked(tickAll(picked, list, !every))}>{every ? 'Untick all' : 'Tick all'}</button>
      </div>
      <p className="muted small">{about}</p>
      <ul className="job-files-list">
        {shown.map((f, i) => (
          <li key={f.key}>
            {folders.length > 1 && f.folder !== shown[i - 1]?.folder && <div className="job-files-folder muted small">In {folders[f.folder]}</div>}
            <label className="check">
              <input type="checkbox" checked={picked.has(f.key)} disabled={disabled} onChange={(e) => onPicked(tickAll(picked, [f], e.target.checked))} />
              <span className="job-files-path" title={`${folders[f.folder]}/${f.path}`}>{f.path}</span>
              {manyRuns && <span className="muted small job-files-run">run {f.run}</span>}
              <span className="muted small job-files-size">{formatBytes(f.size)}</span>
            </label>
          </li>
        ))}
      </ul>
      {shown.length < list.length && <button type="button" className="link small" onClick={() => setAll(true)}>Show all {list.length} files</button>}
    </section>
  );
}

/** How it went: what went to the bin, what stayed and why, and what became of the tab. */
function Outcome({ res, files, command, onAgain, onClose }) {
  const w = command ? jobWords : (text) => text;
  const words = files ? madeRemovedWords(res) : removedWords(res);
  for (const key of ['title', 'moved', 'gone', 'kept', 'tab']) words[key] = words[key] && w(words[key]);
  return (
    <div className="job-files">
      <h2>{words.title}</h2>
      {words.moved && <p>{words.moved}</p>}
      {words.moved && (
        <ul className="job-files-list done" aria-label="Moved to the bin">
          {res.moved.map((f, i) => (
            <li key={i}><span className="job-files-path">{f.path}</span><span className="muted small job-files-size">{formatBytes(f.size)}</span></li>
          ))}
        </ul>
      )}
      {words.gone && <p className="muted small">{words.gone}</p>}
      {words.kept && <p className="warning">{words.kept}</p>}
      {words.kept && (
        <ul className="job-files-list done" aria-label="Not deleted">
          {res.kept.map((f, i) => <li key={i}><span className="job-files-path">{f.path}</span><span className="muted small job-files-why">{w(keptWords(f.why))}</span></li>)}
        </ul>
      )}
      {words.tab && <p>{words.tab}</p>}
      <div className="actions">
        {words.tab && <button type="button" onClick={onAgain}>Try again</button>}
        <button type="button" className="primary" onClick={onClose}>{words.tab ? 'Close' : 'Done'}</button>
      </div>
    </div>
  );
}

/**
 * "Remove" on a closed Console tab (`tab`: { id }, `title` as the list shows it, `runs`: how many): removes the job, with
 * its saved output, for good. "Also delete files", not ticked to start with, shows the files its runs left in the
 * project (see server/jobFiles.js) and moves the ticked ones to the computer's bin; what was moved and what wasn't shows
 * afterwards. `files`: it is about files Claude made for the person (see MadeCard.jsx; `url`: where they are asked about,
 * when not through their tab): then those are what may go to the bin, and what isn't ticked stays in its folder.
 * Only the names the server gave the files are sent back: it checks each again itself.
 * `closeFirst`: the tab is still open (its runs have finished; asked from the picture, see CommitRuns.jsx): it is
 * closed only once the removal is confirmed, so Cancel leaves it as it was.
 * `command`: asked from the picture too, from a version's list of runs: the window then talks about the job ("Remove
 * this job?", `title` is its name) and says how many runs go in all, on every version, and how many of them ran on this
 * one (`here`), see removeJobWords; with the Console as the place it is opened from, it says "tab" as before.
 */
export function RemoveTabDialog({ tab, title, runs, here = runs, files = false, url = `/api/console/tabs/${encodeURIComponent(tab.id)}`, closeFirst = false, command = false, onClose }) {
  const w = command ? jobWords : (text) => text;
  const [offer, setOffer] = useState(null);
  const [also, setAlso] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [looking, setLooking] = useState(null); // (why the files couldn't be looked up)
  const [outcome, setOutcome] = useState(null);
  const look = useCallback(async (keep = null) => {
    setOffer(null);
    setLooking(null);
    try {
      const res = await api(`${url}/files`);
      // (Trying again: what was ticked before stays ticked, as far as it is still there.)
      setPicked(keep ? new Set(offered(res).filter((f) => keep.has(f.key)).map((f) => f.key)) : startTicked(res));
      setOffer(res);
    } catch (err) {
      setLooking(err.message);
    }
  }, [url]);
  useEffect(() => { look(); }, [look]);

  const list = offered(offer);
  const none = files ? (offer && !list.length ? 'It has no finished files.' : null) : w(nothingToDelete(offer));
  const on = also && offer && !offer.bin ? ticked(list, picked) : { n: 0, bytes: 0 };
  const close = () => !busy && onClose();
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      if (closeFirst) await api(`${url}/close`, {});
      const res = await api(`${url}/remove`, on.n ? { files: list.filter((f) => picked.has(f.key)).map((f) => f.key) } : {});
      if (on.n) setOutcome(res);
      else onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  if (outcome) {
    const again = () => {
      setOutcome(null);
      look(picked);
    };
    return <Modal onCancel={onClose} label={files ? 'Removed' : command ? 'Job removed' : 'Tab removed'} className="remove-tab"><Outcome res={outcome} files={files} command={command} onAgain={again} onClose={onClose} /></Modal>;
  }
  return (
    <Modal onCancel={close} label={files ? 'Remove this for good?' : command ? 'Remove this job?' : 'Remove this tab?'} className="remove-tab">
      <div className="job-files">
        <h2>{files ? 'Remove this for good?' : command ? 'Remove this job?' : 'Remove this tab?'}</h2>
        {files ? (
          <p><b>{title}</b> goes from Branch Space for good, with the history of its {runs === 1 ? 'run' : `${runs} runs`}: you can&apos;t ask for changes to it any more. This can&apos;t be undone.</p>
        ) : command ? (
          <p><b>{title}</b>: {removeJobWords({ n: tab.n, total: runs, here })} This can&apos;t be undone.</p>
        ) : (
          <p><b>{title}</b> and the saved output of its {runs === 1 ? 'run' : `${runs} runs`} go for good. This can&apos;t be undone.</p>
        )}
        {none && <p className="muted small">{none}</p>}
        {looking && <p className="muted small">The files it made couldn&apos;t be looked up ({looking}), so only {files ? 'its history' : command ? 'the job' : 'the tab'} can be removed.</p>}
        {!none && !looking && (
          <label className="check">
            <input type="checkbox" checked={also} disabled={busy} onChange={(e) => setAlso(e.target.checked)} />
            <span>{files ? 'Also move its finished files to the computer\'s bin' : <>Also delete files {runs === 1 ? 'it' : 'its runs'} made in the project</>}</span>
          </label>
        )}
        {files && !also && offer && list.length > 0 && <p className="muted small">{madeStayWords(offer)}</p>}
        {also && !none && !looking && !offer && <p className="muted small"><span className="spinner" /> Looking for the files…</p>}
        {also && !none && offer?.bin && <p className="warning">{offer.bin} So no files can be deleted here; you can still remove {files ? 'this, and the files stay where they are' : command ? 'the job' : 'the tab'}.</p>}
        {also && !none && offer && !offer.bin && (
          <>
            <p className="muted small">
              The ticked files go to your computer&apos;s bin, so you can still take them back. Disk space is freed only when you empty the bin.{files ? '' : ' Folders stay.'}
            </p>
            {offer.folders.length === 1 && <p className="muted small job-files-folder">In {offer.folders[0]}</p>}
            {othersAtWork(offer).map((text) => <p key={text} className="warning small">{w(text)}</p>)}
            <FileGroup title={files ? 'Finished files' : w('Made by this job')} list={offer.made} picked={picked} onPicked={setPicked} folders={offer.folders} manyRuns={runs > 1} disabled={busy}
                       about={files ? 'As Claude handed them over.' : w('Branch Space saw the job itself write these new files.')} />
            <FileGroup title={files ? 'Changed or added since' : 'Appeared while it ran'} list={offer.appeared} picked={picked} onPicked={setPicked} folders={offer.folders} manyRuns={runs > 1} disabled={busy}
                       about={files ? 'These were changed after Claude made them, or put in the same folder by you or another program. Tick only the ones you don\'t need.' : w(offer.runs.some((r) => !r.why && !r.unwatched)
                         ? 'These are new too, but Branch Space didn\'t see the job write them. They may be the job\'s (quick writes and programs in containers are missed), or come from another job, Claude or you. Tick only the ones you know.'
                         : 'These are new, but on this computer Branch Space can\'t see which program writes a file. They may be the job\'s, or come from another job, Claude or you. Tick only the ones you know.')} />
            {[...notRecorded(offer), leftOutWords(offer)].filter(Boolean).map((text) => <p key={text} className="muted small">{w(text)}</p>)}
            <p className="job-files-total" aria-live="polite">{on.n ? <>To delete: <b>{filesAndSize(on.n, on.bytes)}</b></> : files ? `No files ticked: ${madeStayWords(offer)}` : w('No files ticked: only the tab is removed.')}</p>
          </>
        )}
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button type="button" onClick={close} disabled={busy}>Cancel</button>
          <button type="button" className="danger" onClick={remove} disabled={busy || (also && !none && !looking && !offer)}>{busy ? 'Removing…' : files ? madeRemoveLabel(on.n) : w(removeLabel(on.n))}</button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * "Remove all" on the closed Console tabs (`items`: { id, title, runs } for each tab about to go): lists them, and removes
 * them all with their saved output for good once confirmed. Never any files the jobs made, nor tabs with files Claude made
 * for the person (`left`: how many those are): each of those is removed on its own, asking about its files.
 */
export function RemoveAllTabsDialog({ items, left = 0, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const n = items.length;
  const close = () => !busy && onClose();
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/console/closed/remove', {});
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={close} label="Remove all closed tabs?" className="remove-tab">
      <div className="job-files">
        <h2>{n === 1 ? 'Remove the closed tab?' : `Remove all ${n} closed tabs?`}</h2>
        <p>{n === 1 ? 'This tab and its saved output go' : 'These tabs and their saved output go'} for good. This can&apos;t be undone. Files the jobs made in the project stay.</p>
        {left > 0 && <p className="muted small">{left === 1 ? 'One closed tab holds' : `${left} closed tabs hold`} files Claude made for you. {left === 1 ? 'It stays' : 'They stay'} here: remove {left === 1 ? 'it' : 'each one'} on its own to choose what happens to its files.</p>}
        <ul className="job-files-list" aria-label="Tabs to remove">
          {items.map((t) => (
            <li key={t.id}>
              <span className="job-files-path" title={t.title}>{t.title}</span>
              <span className="muted small job-files-size">{t.runs} {t.runs === 1 ? 'run' : 'runs'}</span>
            </li>
          ))}
        </ul>
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button type="button" onClick={close} disabled={busy}>Cancel</button>
          <button type="button" className="danger" onClick={remove} disabled={busy}>{busy ? 'Removing…' : n === 1 ? 'Remove tab' : `Remove all ${n} tabs`}</button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * "Remove run…" on one run in a version's list in the picture (`run`: { job, tab, n }, see runsByJob; `total`: how many
 * runs its job has): asks first, then removes that run with its saved output for good, leaving the job's other runs. Its
 * job's only run takes the job (its Console tab) along, which the window says first. The files it made stay.
 */
export function RemoveRunDialog({ run, total, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const row = runRow(run);
  const words = removeRunWords({ number: row.number, name: run.tab?.name || row.name, when: row.when, total, n: run.tab.n });
  const close = () => !busy && onClose();
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/console/tabs/${encodeURIComponent(run.tab.id)}/runs/${encodeURIComponent(run.job.id)}/remove`, {});
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={close} label={words.title} className="remove-tab">
      <div className="job-files">
        <h2>{words.title}</h2>
        <p>{words.text}</p>
        <p className={total <= 1 ? 'warning' : 'muted small'}>{words.last}</p>
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button type="button" onClick={close} disabled={busy}>Cancel</button>
          <button type="button" className="danger" onClick={remove} disabled={busy}>{busy ? 'Removing…' : words.button}</button>
        </div>
      </div>
    </Modal>
  );
}
