import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './Dialogs.jsx';
import { TypeNote } from './ConsoleType.jsx';
import { api, apiUrl } from './api.js';
import { AFTER_ALL_TITLE, alwaysWords, anywayNote, askedWhy, choiceWords, codeWarning, droppedCard, earlierNote, folderWarning, jobCard, laterCard, numbered, outputLines, runCard, runOnLine, runOnTitle, runWhere, skipTitle, startWords, switchChoice, switchedNote } from './chatRun.js';
import { movedWords, rerunChoices } from './consoleTabs.js';
import { addWords, busySlotLine, newSlotNumber, newSlotShort, newSlotWords, pausedJobWords, pickedSlot, queueEmpty, slotLines, slotPickWords, startNowTitle } from './runQueue.js';
import { MoveSlot, QueuePausedNotice, SlotChoice, useQueuePaused } from './Slots.jsx';
import { UnsavedChanges } from './UnsavedChanges.jsx';
import { RepairedNote } from './RepairedNote.jsx';
import { RunDepsLine, UsedTags } from './RunDeps.jsx';
import { CardVars, EnvLine, RanWithLine, WillEnvLine, WillRunWith } from './RunVars.jsx';
import { namedRows, rowsBody, rowsFrom } from './runVars.js';
import { unsavedOf } from './unsavedChanges.js';
import { JobInput, JobOutput } from './JobCard.jsx';
import { JobView, useJobView, ViewSwitch } from './JobTerminal.jsx';
import { canTerminal } from './jobView.js';
import { fileAction, filesWord, folderGone, folderTree, FILE_REMOVED, FILE_REMOVED_TITLE, hasMadeFiles, fileHint, fileName, formatSize, listRows, moreText, openAtFirst, openFilePath, openFolderPath, openSmall, otherFilePath, madeLabels, madeWhere, stoppedNote, MADE_HEADING, outsideHeading, outsidePicturePath, previewPath, previewProblem } from './otherFiles.js';
import { onThisComputer } from './made.js';
import { CopyToWindow } from './CopyTo.jsx';
import { Icon } from './Icons.jsx';

/**
 * A command Claude asked to run, as a card in the chat. There are two kinds (see server/chatRuns.js):
 * - a command (a ```run block), for quick things: nothing runs until the person presses "Run now" or "Always allow this
 *   command" (that exact command then runs without asking next time, in any chat of the project, see alwaysWords); "Skip" doesn't run it. Once approved it runs straight
 *   away as a job of its own behind the scenes (see server/chatJobs.js), and stays on this card: its live output right
 *   here, not folded, with how it stands (running, finished OK, failed with its exit code), an answer box when it seems
 *   to wait for one (a password too, never shown; see JobInput) and a Stop button above the output. The card is called
 *   "Command 2" (`n`, as Claude is told it). Once it has finished, "Keep as a job" (`onKeep(id)`) makes it a job in the
 *   Console, where it is kept and can be run again: the card then becomes one line naming that job, which opens it
 *   (`onShowTab(tabId)`), or says it was closed or removed since (`tabState`, see tabState in consoleTabs.js);
 * - a job (a ```job block, `m.job`), for heavy or long runs: once approved it goes to the Console as a job of its own
 *   and into the project's queue ("Add to queue", see server/runQueue.js), where it waits until the queued jobs before
 *   it have ended, or starts at once ("Start now"); the card is then that same one line.
 * Stop works like Ctrl+C in a terminal: the command may take its time to finish up, and a Force stop button then ends
 * it at once. The output can also be opened in a bigger window. (A command from before jobs shows the output it kept; one
 * queued on its card before commands and jobs were told apart says its place in the line, with "Start now" and "Remove
 * from queue".) When the project folder is on another branch than the chat, the card warns about it and offers "Run
 * anyway" or "Cancel" instead (an always allowed command then asks too), and, when it runs in the project folder,
 * "Switch the folder to <branch> and run" (the folder stays switched; when that isn't safe the card says why and the
 * other choices stay). Before it runs, "Edit" lets the person change the command (see CommandText); it then still waits
 * for them. One line says the branch whose code it runs on, "Runs on [branch]" with a branch picker (`branches`) while
 * it waits, adding that the output comes back to this chat when Claude named another branch than the chat's (`m.runOn`;
 * afterwards "Ran on …" for such a one; see runOnLine); its warnings and choices about the project folder are then about
 * that branch. The buttons come in groups that wrap as wholes: the main choice, then Edit and "Always allow this command" (or "this job"),
 * then a quieter Skip at the end of the row. One still waiting from before its chat was closed and reopened says so.
 * One left unrun because the person wrote a new message instead says "The chat went on without it" and offers "Run it
 * after all", which puts it back waiting for their approval (see droppedCard); one they skipped doesn't.
 * `job`: the job as the page has it; `jobs`: every job the page has (for the place in the line). `onRun(action, body)`
 * talks to the server ('approve', 'edit', 'skip', 'restore', 'stop', 'force', 'forget', 'start-now', 'unqueue').
 * `slots`: how many slots the project's queue has (its setting): with several (temporary ones counted too), a job's
 * card shows them, a row each saying what runs and waits there, and a click on one adds the job to that slot, or to a
 * new temporary one with "+ New slot" (see SlotChoice), with the computer's free memory, CPU and graphics card
 * (`resources`) under them. With a single slot that is busy, "+ New slot" is a button beside "Add to queue". `tabs`: the
 * Console's tabs, for the names given there. While a job's card offers its slots, the command and Claude's line about it
 * stay pinned at the top of the chat as the person scrolls down to the slots, so what will run stays in view; while the
 * queue is paused, the card says once, in the paused notice, when the job would run.
 */
export function RunMessage({ m, n = null, job = null, jobs = [], branch, defaultBranch, branches = [], onRun, onKeep, tabState = 'open', onShowTab, onPage, slots = 1, resources = null, tabs = [] }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  // "Switch the folder" was refused for the project folder's unsaved edits: their details (see UnsavedChanges.jsx),
  // and whether the window resolving them is open.
  const [unsaved, setUnsaved] = useState(null);
  const [unsavedOpen, setUnsavedOpen] = useState(false);
  const [folded, setFolded] = useState(true);
  const [big, setBig] = useState(false);
  const [editing, setEditing] = useState(false);
  const [now, setNow] = useState(Date.now());
  // Environment variables for this command only (see RunVars.jsx), sent when it is approved.
  const [ownVars, setOwnVars] = useState(() => rowsFrom(m.jobVars));
  // The slot the person picked on a job's card (with several slots), else null for Claude's pick or the default.
  const [pick, setPick] = useState(null);
  const running = m.status === 'running';
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  // (Whether the person paused the queue: a job added to it then waits until they resume it.)
  const paused = useQueuePaused();
  // (Its job's plain log or live screen, see ViewSwitch.)
  const [view] = useJobView(m.jobId);
  const isJob = !!m.jobId;
  // (Claude asked for it as a job: it goes to the Console and the queue once approved.)
  const asJob = !!m.job;
  const queued = m.status === 'queued';
  // With several slots (temporary ones too) the card shows them as a choice, Claude's pick (else the first free one, see
  // pickedSlot) picked to start with; "Add to slot 3" adds the job to the picked one, as "Always allow" does.
  const several = slotLines(jobs, slots).length > 1;
  const chosen = pickedSlot(jobs, slots, m.slotAsked, pick);
  const next = newSlotNumber(jobs, slots);
  // (With a single slot and something running or waiting in it, "+ New slot" is a button of its own: a temporary slot 2.)
  const newSlot = !several && asJob && !queueEmpty(jobs) ? next : null;
  const busyLine = busySlotLine(jobs, slots, tabs, paused);
  const alwaysSlot = chosen;
  // ("Always allow this job/command": its label, and exactly what it allows from now on, see alwaysWords.)
  const always = alwaysWords({ asJob, alwaysSlot: asJob && several ? alwaysSlot : null, next });
  // (With one slot and nothing running or waiting in the queue, "Start now" and "Add to queue" do the same: then "Start
  // now" comes first. Not while the queue is paused: then "Add to queue" waits until it is resumed.)
  const emptyQueue = !paused && !several && queueEmpty(jobs);
  const card = isJob ? jobCard(m, job, now, jobs, paused, view === 'terminal' && canTerminal(job)) : runCard(m, now, jobs, paused);
  // (Its job is in the Console now: one line here, which opens its tab.)
  if (m.movedTo) return <MovedLine m={m} state={tabState} onShowTab={onShowTab} />;
  const act = async (action, body = {}) => {
    // (Approving sends the variables set on the card for this command only, if any were.)
    let vars = null;
    if ((action === 'approve' || action === 'switch') && (namedRows(ownVars) || m.jobVars?.length)) {
      const own = rowsBody(ownVars);
      if (own.error) return setError(own.error);
      vars = own.vars;
    }
    setBusy(action + (body.always ? '-always' : '') + (body.queue ? '-queue' : '') + (body.queue && body.slot && !body.always ? `-${body.slot}` : ''));
    setError(null);
    setUnsaved(null);
    try {
      await onRun?.(action, { id: m.id, ...body, ...(vars ? { vars } : {}) });
    } catch (err) {
      setError(err.message);
      setUnsaved(unsavedOf(err));
    } finally {
      setBusy(null);
    }
  };
  // From the "unsaved changes" window: keep or throw away the edits, then switch the folder and run (errors stay in it).
  const switchResolving = async (how, stamp) => {
    try {
      await onRun?.('switch', { id: m.id, unsaved: { how, stamp } });
    } catch (err) {
      const info = unsavedOf(err);
      if (info) setUnsaved(info);
      throw err;
    }
    setUnsavedOpen(false);
    setUnsaved(null);
    setError(null);
  };
  const asking = m.status === 'asking' && !m.checking;
  // (The branch it runs on: this chat's, or the other one Claude named for it.)
  const on = m.runOn || branch;
  // "Runs on [branch]": the one line saying which branch's code it runs on (a picker while it waits, see runOnLine).
  const runOn = m.checking ? null : runOnLine(m, branch);
  const earlier = earlierNote(m);
  // The project folder is on another branch than this chat: the "Runs on" line says which code really runs (the
  // folder's), and the card asks to run it anyway or cancel.
  const mismatched = asking && !!m.mismatch;
  const startLabel = startWords(m, asJob);
  // …or to move the project folder to this chat's branch first, where it then stays (see switchChoice).
  const switching = asking ? switchChoice(m, on) : null;
  const switched = switchedNote(m, on);
  // Python may load the project folder's code instead of this branch's (see server/ownImports.js): the card says so.
  const codeNote = m.checking ? '' : codeWarning(m, job);
  const stopping = running && (!!m.stopping || !!job?.stopping);
  // Stop, then (once pressed) Force stop: the same in the chat and in the bigger window.
  const stopButtons = (className) => running && (
    <>
      {!stopping && (
        <button className={`${className} stop-btn`} onClick={() => act('stop')} disabled={busy === 'stop'}
                title="Ask the command to stop, as Ctrl+C would. It may take a while to finish up.">
          {busy === 'stop' ? 'Stopping…' : 'Stop'}
        </button>
      )}
      {stopping && (
        <button className={`${className} force-stop-btn`} onClick={() => act('force')} disabled={busy === 'force'}
                title="End the process at once, without letting it finish up (like kill -9). What it printed so far is kept in its log.">
          {busy === 'force' ? 'Ending…' : 'Force stop'}
        </button>
      )}
    </>
  );
  // (A command from before jobs: while it runs, its output is in its console; once it ended, the card has it too.)
  const hasOutput = !isJob && (m.status === 'done' || m.status === 'failed' || m.status === 'stopped');

  return (
    <div className={`msg run ${card.tone}`} data-msg={m.id}>
      <span className="msg-run-label">{numbered(card.label, n)}</span>
      <RepairedNote m={m} />
      {/* "used bike-fit · feature/x": the other projects it ran with, once it started. */}
      {!!m.jobId && !['asking', 'approved', 'queued'].includes(m.status) && <UsedTags deps={job?.deps ?? m.deps} />}
      {/* What will run (Claude's line about it and the command): pinned to the top of the chat while the person scrolls
          down the card's slots to pick one, so it stays in view (see .msg-run-what.pinned). */}
      <div className={`msg-run-what${asking && !editing && asJob && several ? ' pinned' : ''}`}>
        <CommandText m={m} editable={asking} editing={editing} setEditing={setEditing} onSave={(command) => onRun?.('edit', { id: m.id, command })} />
      </div>
      {/* "Variables: CUDA_VISIBLE_DEVICES= …": its own variables (Claude's, or the person's), apart from the command, said
          once (while it waits, with "Change", and the project's own only counted under it). */}
      {asking ? <CardVars rows={ownVars} onChange={setOwnVars} disabled={!!busy} what={asJob ? 'job' : 'command'} />
        : ['asking', 'approved', 'queued'].includes(m.status) ? <WillEnvLine own={rowsFrom(m.jobVars ?? job?.jobVars)} />
        : m.jobId ? <EnvLine ran={job?.ranWith ?? m.ranWith} /> : null}
      <TypeNote type={m.consoleType} when={typeWhen(m)} />
      {m.jobName && <span className="msg-run-where small">Named <em>{m.jobName}</em></span>}
      {runOn && (
        <span className={`msg-run-on small${runOn.folder ? ` folder${asking ? '' : ' after'}` : ''}`} role={mismatched ? 'alert' : undefined} title={runOnTitle(m, branch, defaultBranch)}>
          {runOn.lead}{' '}
          {asking && !editing && branches.length > 1 && !runOn.folder ? (
            <select className="run-on-picker" value={on} disabled={!!busy} aria-label="Branch to run it on"
                    title="Pick the branch whose code this runs on (for example when Claude picked the wrong one)"
                    onChange={(e) => e.target.value !== on && act('edit', { command: m.command, on: e.target.value })}>
              {rerunChoices(branch, branches, defaultBranch, { ownWord: 'this chat' }).map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}
            </select>
          ) : <strong className="msg-run-on-name">{runOn.on}</strong>}
          {runOn.why && <span>, {runOn.why}</span>}
          {runOn.back && <span className="muted"> ({runOn.back})</span>}
          {/* (The folder has another branch open: the line names that code; another branch than it can still be picked.) */}
          {asking && !editing && runOn.folder && branches.some((b) => b.name !== on) && (
            <select className="run-on-picker" value="" disabled={!!busy} aria-label="Run on another branch instead"
                    title={`Run it on another branch instead, in that branch's own copy, not on what your project folder has open`}
                    onChange={(e) => e.target.value && act('edit', { command: m.command, on: e.target.value })}>
              <option value="">Another branch…</option>
              {rerunChoices(branch, branches, defaultBranch, { ownWord: 'this chat' }).filter((c) => c.name !== on).map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}
            </select>
          )}
        </span>
      )}
      {switched && <span className="muted small">{switched}</span>}
      {codeNote && <span className={`msg-run-warning small${m.status === 'asking' || m.status === 'approved' ? '' : ' after'}`}>{codeNote}</span>}
      {/* Which branch of each other project installed in the environment it runs against: changeable before it runs. */}
      {/* (Only while it waits to run, or once it ran: one skipped or that failed to start ran with nothing.) */}
      {!m.checking && (['asking', 'approved', 'queued'].includes(m.status) || !!m.jobId) && (
        <RunDepsLine deps={m.deps ?? job?.deps} ran={!['asking', 'approved', 'queued'].includes(m.status)} branch={on} disabled={!!busy}
                     onChoose={asking ? (path, use, remember) => onRun?.('deps', { id: m.id, path, use, remember }) : null} />
      )}
      {(m.depWarning ?? job?.depWarning) && <span className="msg-run-warning small after">{m.depWarning ?? job?.depWarning}</span>}
      {/* What it runs in and with: before it runs, with variables for this command only; once it ran, what it ran with. */}
      {(m.status === 'approved' || queued) && <WillRunWith own={rowsFrom(m.jobVars ?? job?.jobVars)} apart />}
      {!!m.jobId && !['asking', 'approved', 'queued'].includes(m.status) && <RanWithLine ran={job?.ranWith ?? m.ranWith} apart />}
      {m.auto && (
        <span className="muted small">
          Ran without asking, because you chose “Always allow this command” for it.{' '}
          {m.allowed && (
            <button className="link small" onClick={() => act('forget', { command: m.command })} disabled={!!busy}>Ask me next time</button>
          )}
        </span>
      )}
      {card.state && (
        <span className={`msg-run-state small${running ? ' live' : ''}`}>
          {(running || m.checking) && <span className="spinner" />}
          {card.state}
        </span>
      )}
      {earlier && <span className="muted small msg-run-earlier" title="This was waiting for you when the chat was closed. Nothing has run yet: you can still run it, change it or skip it.">{earlier}</span>}
      {/* With several slots: the slots themselves, a row each to pick; "Add to slot N" below adds the job there. */}
      {asking && !editing && asJob && several && (
        <SlotChoice jobs={jobs} slots={slots} tabs={tabs} suggested={m.slotAsked ?? null} why={m.slotWhy ?? null} resources={resources} disabled={!!busy} anyway={mismatched}
                    picked={chosen} onSelect={setPick}
                    busySlot={busy?.startsWith('approve-queue-') ? (busy === 'approve-queue-new' ? 'new' : Number(busy.slice('approve-queue-'.length))) : null} />
      )}
      {/* Paused: the one place the card says when this job would run (in the slot picked, once the queue is resumed),
          what "Start now" does instead, and "Resume the queue" right here. */}
      {asking && !editing && asJob && <QueuePausedNotice card={several ? true : 'queue'} words={pausedJobWords(jobs, slots, several ? chosen : 'queue', next)} />}
      {queued && <QueuePausedNotice />}
      {/* With one slot that is busy: what runs there and how many wait, to choose "Add to queue" or "Start now". */}
      {asking && !editing && asJob && !several && busyLine && <span className="msg-run-slot muted small">{busyLine}</span>}
      {asking && !editing && (
        // The buttons in groups: the main choice, then what adjusts it, then Skip, quieter, at the end of the row (it
        // wraps along with the adjusting buttons, never on a row of its own).
        <div className="run-choices" data-tour-stack>
          <span className="run-choice-group main">
            {asJob && several ? (
              // (With several slots: "Add to slot 3", the slot picked above, then "Start now", outside the slots.)
              <>
                <button className={`msg-build${switching ? '' : ' primary'}`} onClick={() => act('approve', { queue: true, slot: chosen })} disabled={!!busy}
                        title={`${anywayNote(m, true)}${chosen === 'new' ? newSlotWords(next, paused) : slotPickWords(jobs, chosen, paused)} It goes to the Console as a job, where it is kept and can be run again later.${askedWhy(m)}`}>
                  {busy === `approve-queue-${chosen}` ? 'Adding…' : addWords(chosen, next, mismatched)}
                </button>
                <button className="msg-build" onClick={() => act('approve')} disabled={!!busy}
                        title={`${anywayNote(m)}Send it to the Console as a job, where it is kept and can be run again later. ${startNowTitle(paused)}`}>
                  {busy === 'approve' ? 'Starting…' : startLabel}
                </button>
              </>
            ) : asJob ? (
              // (With one slot the queue comes first and stands out, unless nothing waits or runs in it: then both start
              // it at once.)
              [
                (
                  <button key="queue" className={`msg-build${!emptyQueue && !switching ? ' primary' : ''}`} onClick={() => act('approve', { queue: true })} disabled={!!busy}
                          title={`${anywayNote(m, true)}${paused
                            ? "Send it to the Console as a job, where it is kept and can be run again later, and put it in the project's queue. The queue is paused, so it waits until you resume it."
                            : "Send it to the Console as a job, where it is kept and can be run again later, and put it in the project's queue: it waits its turn and starts by itself once the queued jobs before it have ended, so heavy runs go one at a time."}${askedWhy(m)}`}>
                    {busy === 'approve-queue' ? 'Adding…' : `Add to queue${mismatched ? ' anyway' : ''}`}
                  </button>
                ),
                <button key="now" className={`msg-build${emptyQueue && !switching ? ' primary' : ''}`} onClick={() => act('approve')} disabled={!!busy}
                        title={`${anywayNote(m)}Send it to the Console as a job, where it is kept and can be run again later. ${startNowTitle(paused)}`}>
                  {busy === 'approve' ? 'Starting…' : startLabel}
                </button>,
                newSlot && (
                  <button key="new" className="msg-build new-slot" onClick={() => act('approve', { queue: true, slot: 'new' })} disabled={!!busy}
                          title={`${newSlotWords(newSlot, paused)} If you often need more slots, you can raise the usual number in Settings → Project → Job slots.`}>
                    {busy === 'approve-queue-new' ? 'Adding…' : '+ New slot'}
                  </button>
                ),
              ].filter(Boolean)[emptyQueue ? 'reverse' : 'slice']()
            ) : (
              <button className={`msg-build${switching ? '' : ' primary'}`} onClick={() => act('approve')} disabled={!!busy}
                      title={`${mismatched ? `${anywayNote(m)}Run it now in your project folder as it is, this one time.` : 'Run this command now, this one time, beside anything else running'}${askedWhy(m)}`}>
                {busy === 'approve' ? 'Starting…' : startLabel}
              </button>
            )}
            {switching && (
              <button className="msg-build primary" onClick={() => act('switch')} disabled={!!busy} title={switching.title}>
                {busy === 'switch' ? 'Switching…' : switching.label}
              </button>
            )}
          </span>
          <span className="run-choice-group rest">
            <button className="msg-build" onClick={() => setEditing(true)} disabled={!!busy} title="Change the command before running it (nothing runs until you choose to)">Edit command</button>
            {m.canAlways && !mismatched && (
              <button className="msg-build run-always" onClick={() => act('approve', { always: true, ...(asJob ? { queue: true, ...(several ? { slot: alwaysSlot } : {}) } : {}) })} disabled={!!busy}
                      title={always.title}>
                {busy === 'approve-always-queue' ? 'Adding…' : always.label}
              </button>
            )}
            <button className="msg-build run-skip" onClick={() => act('skip')} disabled={!!busy} title={skipTitle(mismatched)}>
              {mismatched ? 'Cancel' : 'Skip'}
            </button>
          </span>
        </div>
      )}
      {/* Only what is true now (the slot picked, an empty queue); what each button does is in its hover text. */}
      {asking && !editing && (() => {
        const words = choiceWords({ asJob, several, paused, emptyQueue,
                                    slotLine: asJob && several ? (chosen === 'new' ? newSlotShort(next, paused) : slotPickWords(jobs, chosen, paused)) : '' });
        return words.length > 0 && <p className="run-choice-hint small">{words.join(' ')}</p>;
      })()}
      {asking && !editing && switching && <span className="muted small">{switching.hint}</span>}
      {m.status === 'approved' && (
        <div className="msg-task-buttons">
          <button className="msg-build" onClick={() => act('skip')} disabled={!!busy}>Skip</button>
        </div>
      )}
      {/* Left when the person wrote a new message instead: it can wait for their approval again. */}
      {droppedCard(m) && (
        <div className="msg-task-buttons">
          <button className="msg-build" onClick={() => act('restore')} disabled={!!busy} title={AFTER_ALL_TITLE}>
            {busy === 'restore' ? 'Bringing it back…' : 'Run it after all'}
          </button>
        </div>
      )}
      {queued && (
        <div className="msg-task-buttons">
          <QueueButtons inline busy={busy} onStart={() => act('start-now')} onRemove={() => act('unqueue')} />
          {job && <MoveSlot job={job} jobs={jobs} slots={slots} tabs={tabs} disabled={!!busy} onError={setError} />}
        </div>
      )}
      {isJob && !queued && (
        <div className="job-card">
          {/* (The buttons sit above the output, so they stay in one place however much it prints.) */}
          <div className="msg-run-output-head">
            <span className="msg-run-output-buttons">
              {stopButtons('msg-build')}
              {/* (Once it has finished: it becomes a job in the Console, kept and run again from there.) */}
              {onKeep && ['done', 'failed', 'stopped'].includes(m.status) && <KeepButton onKeep={() => onKeep(m.id)} />}
            </span>
            <span className="job-view-tools">
              {running && <ViewSwitch job={job} />}
              <button className="link small" onClick={() => setBig(true)} title="Open this command's output in a bigger window. The card stays as it is.">Bigger output</button>
            </span>
          </div>
          <JobView job={job} jobId={m.jobId} running={running} logOnly={!running}>
            <JobOutput jobId={m.jobId} running={running} fallback={m.output} />
          </JobView>
          {running && <JobInput job={job} quiet={view === 'terminal'} />}
          {!running && hasMadeFiles(m) && <MadeFiles jobId={m.jobId} pictures={m.pictures} others={m.otherFiles} more={m.otherFilesMore} stopped={m.madeFilesStopped} outside={m.outsidePictures} outsideMore={m.outsideMore} madeIn={m.madeIn} onPage={onPage} />}
        </div>
      )}
      {hasOutput && (
        <div className="msg-run-output">
          <div className="msg-run-output-head">
            <button className="link small" onClick={() => setFolded((f) => !f)} aria-expanded={!folded}>
              {folded ? '▸' : '▾'} Output ({outputLines(m.output)}{m.truncated ? ', only the end is kept' : ''})
            </button>
            <span className="msg-run-output-buttons">
              <button className="link small" onClick={() => setBig(true)} title="Open this command's output in a bigger window. The card stays as it is.">Bigger output</button>
            </span>
          </div>
          {!folded && <OutputBox text={m.output} live={running} />}
        </div>
      )}
      {error && <span className="error small">{error}</span>}
      {unsaved && asking && (
        <div className="msg-task-buttons">
          <button className="msg-build primary" onClick={() => setUnsavedOpen(true)}
                  title="See the changed files, and keep the edits on a new branch or throw them away, then switch the folder and run">
            Sort out the unsaved changes…
          </button>
        </div>
      )}
      {unsaved && unsavedOpen && (
        <UnsavedChanges info={unsaved} where={`to ${on}`} purpose="switch" onCancel={() => setUnsavedOpen(false)} onResolve={switchResolving} />
      )}
      {big && createPortal(
        <Modal onCancel={() => setBig(false)} name="chat-run-output" label="Command output" className="run-output-window" flexBody>
          <h2>{stopping ? 'Stopping' : running ? 'Running' : 'Output of'} <code>{m.command}</code></h2>
          {(card.state || (isJob && running)) && (
            <p className="muted small run-output-window-state">
              {card.state}
              {isJob && running && <ViewSwitch job={job} />}
            </p>
          )}
          {isJob ? (
            <JobView job={job} jobId={m.jobId} running={running} logOnly={!running} big>
              <JobOutput jobId={m.jobId} running={running} big fallback={m.output} />
            </JobView>
          ) : <OutputBox text={m.output} live={running} big />}
          {isJob && running && <JobInput job={job} quiet={view === 'terminal'} />}
          <div className="actions">
            <button className="primary" onClick={() => setBig(false)}>Close</button>
          </div>
        </Modal>,
        document.body,
      )}
    </div>
  );
}

/**
 * A command Claude set up to run by itself once some work has finished, as a card in the chat. The person approves it
 * once ("Yes, run it then"); Branch Space then waits and runs exactly that command at the time, with no Claude and
 * nobody needed at the computer. Until then it can be cancelled; once it runs its output shows in the card, with
 * Stop (and then Force stop). It runs as a job (see server/chatJobs.js): its card shows the live output and takes typed
 * answers as a command's card does, and once finished it can be kept as a job (`onKeep`, `onShowTab` as for RunMessage).
 * Before it is approved, "Edit" lets the person change the command (see CommandText). `job`: its job as the page has
 * it. `onRun(action, body)` talks to the server ('later-approve', 'later-edit', 'later-cancel', 'later-stop',
 * 'later-force').
 */
export function LaterMessage({ m, job = null, branch, defaultBranch, onRun, onKeep, tabState = 'open', onShowTab, onPage }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [folded, setFolded] = useState(true);
  const [editing, setEditing] = useState(false);
  const [now, setNow] = useState(Date.now());
  const running = m.status === 'running';
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  const card = laterCard(m, now);
  const [view] = useJobView(m.jobId);
  if (m.movedTo) return <MovedLine m={m} state={tabState} onShowTab={onShowTab} />;
  const act = async (action) => {
    setBusy(action);
    setError(null);
    try {
      await onRun?.(action, { id: m.id });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  // (One from before jobs kept only the end of its output; a job's card shows all of it, live.)
  const hasOutput = !m.jobId && m.startedAt != null && (m.status === 'done' || m.status === 'failed' || m.status === 'stopped');
  const laterStop = running && (!m.stopping ? (
    <button className="msg-build stop-btn" onClick={() => act('later-stop')} disabled={!!busy}
            title="Ask the command to stop, as Ctrl+C would. It may take a while to finish up.">Stop</button>
  ) : (
    <button className="msg-build force-stop-btn" onClick={() => act('later-force')} disabled={!!busy}
            title="End the process at once, without letting it finish up (like kill -9). What it printed so far is kept in its log.">Force stop</button>
  ));
  const keepable = !!onKeep && ['done', 'failed', 'stopped'].includes(m.status);
  return (
    <div className={`msg run later ${card.tone}`} data-msg={m.id}>
      <span className="msg-run-label">{card.label}</span>
      <RepairedNote m={m} />
      {!!m.jobId && <UsedTags deps={job?.deps ?? m.deps} />}
      <CommandText m={m} editable={m.status === 'asking'} editing={editing} setEditing={setEditing} onSave={(command) => onRun?.('later-edit', { id: m.id, command })} />
      {!!m.jobId && <EnvLine ran={job?.ranWith ?? m.ranWith} />}
      <TypeNote type={m.consoleType} when={typeWhen(m)} />
      {(m.status === 'asking' || m.status === 'waiting') && <span className="msg-run-where small">{runWhere(m, branch, defaultBranch)}</span>}
      {folderWarning(m, branch) && (
        <span className={`msg-run-warning small${m.status === 'asking' || m.status === 'waiting' ? '' : ' after'}`}>{folderWarning(m, branch)}</span>
      )}
      {codeWarning(m) && (
        <span className={`msg-run-warning small${m.status === 'asking' || m.status === 'waiting' ? '' : ' after'}`}>{codeWarning(m)}</span>
      )}
      {!!m.jobId && <RunDepsLine deps={m.deps ?? job?.deps} ran />}
      {(m.depWarning ?? job?.depWarning) && <span className="msg-run-warning small after">{m.depWarning ?? job?.depWarning}</span>}
      {(m.status === 'asking' || m.status === 'waiting') && <WillRunWith />}
      {!!m.jobId && <RanWithLine ran={job?.ranWith ?? m.ranWith} apart />}
      {card.state && (
        <span className={`msg-run-state small${running ? ' live' : ''}`}>
          {running && <span className="spinner" />}
          {card.state}
        </span>
      )}
      {m.status === 'asking' && !editing && (
        <div className="msg-task-buttons">
          <button className="msg-build primary" onClick={() => act('later-approve')} disabled={!!busy}
                  title="Branch Space runs this exact command by itself when the time comes">
            {busy === 'later-approve' ? 'Setting it up…' : 'Yes, run it then'}
          </button>
          <button className="msg-build" onClick={() => setEditing(true)} disabled={!!busy} title="Change the command before setting it up">Edit</button>
          <button className="msg-build" onClick={() => act('later-cancel')} disabled={!!busy} title="Don't set it up">No</button>
        </div>
      )}
      {m.status === 'waiting' && (
        <div className="msg-task-buttons">
          <button className="msg-build" onClick={() => act('later-cancel')} disabled={!!busy} title="Don't run it after all">
            {busy === 'later-cancel' ? 'Cancelling…' : 'Cancel'}
          </button>
        </div>
      )}
      {m.jobId && (
        <div className="job-card">
          {(laterStop || keepable || (running && canTerminal(job))) && (
            <div className="msg-run-output-head">
              <span className="msg-run-output-buttons">
                {laterStop}
                {keepable && <KeepButton onKeep={() => onKeep(m.id)} />}
              </span>
              {running && <ViewSwitch job={job} />}
            </div>
          )}
          <JobView job={job} jobId={m.jobId} running={running} logOnly={!running}>
            <JobOutput jobId={m.jobId} running={running} fallback={m.output} />
          </JobView>
          {running && <JobInput job={job} quiet={view === 'terminal'} />}
          {!running && hasMadeFiles(m) && <MadeFiles jobId={m.jobId} pictures={m.pictures} others={m.otherFiles} more={m.otherFilesMore} stopped={m.madeFilesStopped} outside={m.outsidePictures} outsideMore={m.outsideMore} madeIn={m.madeIn} onPage={onPage} />}
        </div>
      )}
      {running && !m.jobId && <span className="muted small"><span className="spinner" />Getting its folder ready…</span>}
      {hasOutput && (
        <div className="msg-run-output">
          <div className="msg-run-output-head">
            <button className="link small" onClick={() => setFolded((f) => !f)} aria-expanded={!folded}>
              {folded ? '▸' : '▾'} Output ({outputLines(m.output)}{m.truncated ? ', only the end is kept' : ''})
            </button>
          </div>
          {!folded && <OutputBox text={m.output} live={running} />}
        </div>
      )}
      {error && <span className="error small">{error}</span>}
    </div>
  );
}

/**
 * The command on a card. While `editing` (and `editable`: it hasn't run or been approved yet), a box to change it,
 * saved with Enter or the Save button (`onSave(command)`, which may fail with a message to show) and left as it was
 * with Escape or Cancel; Shift+Enter starts a new line. A command the person changed says what Claude suggested.
 */
export function CommandText({ m, editable, editing, setEditing, onSave }) {
  const [text, setText] = useState(m.command);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const box = useRef(null);
  const open = editing && editable;
  useEffect(() => {
    if (!open) return;
    setText(m.command);
    setError(null);
    const el = box.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // (Approved or skipped elsewhere meanwhile: nothing to change any more.)
  useEffect(() => {
    if (editing && !editable) setEditing(false);
  }, [editing, editable, setEditing]);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave?.(text);
      setEditing(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  // (Claude's one plain line on what the command does, from its block, above it.)
  const about = m.about ? (
    <span className="msg-run-about" title="What the command does, in Claude's words">
      {m.about}
      {m.suggested && m.suggested !== m.command && <span className="muted"> (said of the command Claude suggested)</span>}
    </span>
  ) : null;
  if (!open) {
    return (
      <>
        {about}
        <code className="msg-run-command">{m.command}</code>
        {m.suggested && m.suggested !== m.command && (
          <span className="muted small msg-run-changed">
            You changed this command. Claude suggested: <code>{m.suggested}</code>
          </span>
        )}
      </>
    );
  }
  return (
    <div className="msg-run-edit">
      {about}
      <textarea
        ref={box}
        className="msg-run-command-edit"
        value={text}
        rows={Math.min(6, Math.max(1, text.split('\n').length))}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label="The command to run"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!saving) save();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setEditing(false);
          }
        }}
        disabled={saving}
      />
      <div className="msg-task-buttons">
        <button className="msg-build primary" onClick={save} disabled={saving || !text.trim()} title="Use this command instead (it isn't run yet)">
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button className="msg-build" onClick={() => setEditing(false)} disabled={saving} title="Keep the command as it was">Cancel</button>
      </div>
      <span className="muted small">Nothing runs yet: you still choose to run it after saving.</span>
      {error && <span className="error small">{error}</span>}
    </div>
  );
}

/**
 * The buttons of a command waiting in the project's queue (on its card in the chat or its Console tab): "Start now"
 * (`onStart`: it runs at once, outside the queue) and "Remove from queue" (`onRemove`: it won't run). `busy`: which is
 * on its way ('start-now' or 'unqueue'), if any; `inline`: without a row of their own (in a row of other buttons).
 */
export function QueueButtons({ busy, onStart, onRemove, inline = false }) {
  const paused = useQueuePaused();
  const Wrap = inline ? Fragment : 'div';
  return (
    <Wrap {...(inline ? {} : { className: 'msg-task-buttons' })}>
      <button className="msg-build" onClick={onStart} disabled={!!busy}
              title={startNowTitle(paused)}>
        {busy === 'start-now' ? 'Starting…' : 'Start now'}
      </button>
      <button className="msg-build" onClick={onRemove} disabled={!!busy} title="Take it out of the queue. It won't run.">
        {busy === 'unqueue' ? 'Removing…' : 'Remove from queue'}
      </button>
    </Wrap>
  );
}

/** Whether a command's card talks about where it runs before it runs ('will'), while it does ('now') or after ('was'); '' for none. */
function typeWhen(m) {
  if (['asking', 'approved', 'waiting', 'queued'].includes(m.status)) return 'will';
  if (m.status === 'running') return 'now';
  return ['done', 'failed', 'stopped'].includes(m.status) ? 'was' : '';
}

/**
 * "Keep as a job" on a finished command's card: it becomes a job in the Console (a tab of its own, holding this run),
 * where it is kept and can be run again, also on another branch; the card becomes one line naming that job.
 */
function KeepButton({ onKeep }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  return (
    <>
      <button className="msg-build" disabled={busy}
              title="Moves this command into the Console as a job, where it is kept and you can run it again (also on another branch). Nothing runs now, and its card here shrinks to one line."
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await onKeep();
                } catch (err) {
                  setError(err.message);
                  setBusy(false);
                }
              }}>
        {busy ? 'Keeping…' : 'Keep as a job'}
      </button>
      {error && <span className="error small">{error}</span>}
    </>
  );
}

/**
 * What a command's card becomes once its job is in the Console: one line ("Moved to the Console, tab 3") that opens that
 * tab, says when it was closed (with "Open again") or removed (`state`), and has the command as it was run from the chat.
 */
function MovedLine({ m, state, onShowTab }) {
  return (
    <div className="msg run moved" data-msg={m.id}>
      <TabLink words={movedWords(m, state)} state={state} tabId={m.movedTo} onShowTab={onShowTab} title="Show this job in the Console" />
      <FoldedCommand command={m.command} />
    </div>
  );
}

/**
 * The `words` of a line in the chat about Console tab `tabId`: a link to it while it is open, with "Open again" beside
 * them once it is closed (it then shows in the Console), and only words when it was removed. `state`: see tabState.
 */
export function TabLink({ words, state, tabId, onShowTab, title }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const reopen = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api(`/api/console/tabs/${encodeURIComponent(tabId)}/reopen`, {});
      onShowTab?.(res.tab?.id ?? tabId);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  if (state === 'open') return <button type="button" className="link small" onClick={() => onShowTab?.(tabId)} title={title}>{words}</button>;
  return (
    <span className="msg-moved-tab">
      <span className="small muted">{words}</span>
      {state === 'closed' && (
        <button type="button" className="link small" onClick={reopen} disabled={busy} title="Open this tab again and show it in the Console">
          {busy ? 'Opening…' : 'Open again'}
        </button>
      )}
      {state === 'closed' && error && <span className="error small msg-moved-error" role="alert">{error}</span>}
    </span>
  );
}

/**
 * A command on one line, cut off with "…" when it is too long: the whole of it shows on pointing at it, and a click (or
 * Enter or Space) unfolds and folds it. Not a real button, so the unfolded text can be selected to copy it.
 */
function FoldedCommand({ command }) {
  const [open, setOpen] = useState(false);
  const toggle = (e) => {
    const picked = window.getSelection?.();
    if (picked && !picked.isCollapsed && picked.containsNode(e.currentTarget, true)) return; // (the end of selecting some of it)
    setOpen((o) => !o);
  };
  return (
    <code className={`msg-run-command-inline${open ? ' open' : ''}`} role="button" tabIndex={0} aria-expanded={open} title={command}
          onClick={toggle}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            setOpen((o) => !o);
          }}>
      {command}
    </code>
  );
}

/**
 * The pictures and web pages job `jobId` made (`pictures`): pictures (plots, say) shown in the chat or the Console,
 * each opening on its own when clicked; pages as buttons that open them beside the Console (`onPage`). Then the other
 * files it made (`others`, with `more` left off the list) as "Other files", and the pictures it saved outside the branch's
 * copy (`outside`, with `outsideMore` left off). `stopped`: the server stopped looking through the folder early (see
 * stoppedNote), said in a muted note at the end. It is a section of its own under the log, on the page's own background
 * under the heading "Files made or changed by this run" (with where they were looked for, `madeIn`), with a label for each kind when there is more than one, so the log's dark box clearly ends above it.
 */
export function MadeFiles({ jobId, pictures = [], others = [], more = 0, stopped = null, outside = [], outsideMore = 0, madeIn = null, onPage }) {
  const images = (pictures ?? []).filter((p) => p.kind === 'image');
  const pages = (pictures ?? []).filter((p) => p.kind === 'page');
  const url = (p) => apiUrl(jobFilePath(jobId, p));
  const here = onThisComputer();
  const where = madeWhere(madeIn, here);
  // (With pictures saved elsewhere too, "in the copy of …" is no longer about everything under the heading: it moves to the labels of the files in the copy.)
  const elsewhere = outside?.length > 0;
  const labels = madeLabels({ pictures: images, pages, others, outside, where: where?.text ?? null });
  const [problem, setProblem] = useState(null);
  const [copying, setCopying] = useState(null); // "Copy to…" on a picture: { path, name, folder: false }
  const reveal = (file) => {
    setProblem(null);
    api(openFolderPath(jobId), { file }).catch((err) => setProblem(err.message));
  };
  const found = images.length > 0 || pages.length > 0 || others?.length > 0 || outside?.length > 0;
  const early = stoppedNote(stopped, found);
  if (!jobId || (!found && !early)) return null;
  return (
    <section className="msg-made" aria-label={MADE_HEADING}>
      <h4 className="msg-made-head">
        {MADE_HEADING}
        {where && !elsewhere && <span className="msg-made-where" title={where.title}>{where.text}</span>}
      </h4>
      {labels.pictures && <span className="small msg-made-label">{labels.pictures}</span>}
      {images.length > 0 && (
        <div className={`msg-made-images${images.length === 1 ? ' single' : ''}`}>
          {images.map((p) => (
            <PictureTile key={p.path} src={url(p)} path={p.path} removed={!!p.removed}
                         onShow={here ? () => reveal(p.path) : null}
                         onCopy={here ? () => setCopying({ path: p.path, name: fileName(p.path), folder: false }) : null} />
          ))}
        </div>
      )}
      {labels.pages && <span className="small msg-made-label">{labels.pages}</span>}
      {pages.length > 0 && (
        <span className="small msg-made-pages">
          {pages.map((p) => (
            p.removed
              ? <span key={p.path} className="msg-made-gone-page" title={FILE_REMOVED_TITLE}>
                  <button type="button" className="link small" disabled>Open {p.path}</button> <RemovedTag />
                </span>
              : onPage
              ? <button key={p.path} type="button" className="link small" onClick={() => onPage({ url: url(p), title: p.path })} title="Open this page beside the Console">Open {p.path}</button>
              : <a key={p.path} href={url(p)} target="_blank" rel="noreferrer">Open {p.path}</a>
          ))}
        </span>
      )}
      {others?.length > 0 && <OtherFiles jobId={jobId} files={others} more={more} label={labels.others} />}
      {outside?.length > 0 && <OutsidePictures jobId={jobId} pictures={outside} more={outsideMore} />}
      {problem && <span className="small muted">{problem}</span>}
      {early && <span className="small muted msg-made-stopped" title={early.title}>{early.text}</span>}
      {copying && <CopyToWindow jobId={jobId} item={copying} onClose={() => setCopying(null)} />}
    </section>
  );
}

/**
 * One picture of a run as a tile: the picture inside a fixed-height area (opening on its own in a new tab when clicked)
 * and under it a caption that never makes the tile wider: the file's name, cut with "…" when too long (the full path in
 * its hover text), and small icon buttons at the right: "Show in its folder" (`onShow`) and "Copy to…" (`onCopy`), each
 * only when given (the computer Branch Space runs on), and Download always. `src`: the picture's address.
 * A picture that is gone (`removed`, as the server found, or one that fails to load since) is a muted tile of the same
 * size with its name and the "removed" tag instead, and no buttons.
 */
function PictureTile({ src, path, onShow, onCopy, showTitle, removed = false }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]); // (made again since: its address has a new version)
  const name = fileName(path);
  const show = `Show ${name} in its folder`;
  if (removed || broken) {
    return (
      <figure className="msg-made-tile gone" title={`${path}: ${FILE_REMOVED_TITLE}`}>
        <div className="msg-made-pic msg-made-pic-gone">
          <span className="msg-made-gone-name">{name}</span>
          <RemovedTag />
        </div>
        <figcaption className="small muted">
          <span className="msg-made-name">{name}</span>
        </figcaption>
      </figure>
    );
  }
  return (
    <figure className="msg-made-tile">
      <a className="msg-made-pic" href={src} target="_blank" rel="noreferrer" title="Open it on its own">
        <img src={src} alt={path} loading="lazy" onError={() => setBroken(true)} />
      </a>
      <figcaption className="small muted">
        <span className="msg-made-name" title={path}>{name}</span>
        <span className="msg-made-icons">
          {onShow && <button type="button" className="icon-btn" onClick={onShow} aria-label={show} title={showTitle ?? `Open the folder ${path} is in, in the file manager on this computer, with the file picked out`}><Icon name="folder" /></button>}
          {onCopy && <button type="button" className="icon-btn" onClick={onCopy} aria-label={`Copy ${name} to another folder`} title={`Copy ${path} to another folder on this computer`}><Icon name="copy" /></button>}
          <a className="icon-btn" href={src} download={name} aria-label={`Download ${name}`} title={`Download ${path} to this device`}><Icon name="download" /></a>
        </span>
      </figcaption>
    </figure>
  );
}

/** The "removed" tag on a file a run made that is gone (see FILE_REMOVED), styled like "its branch was removed". */
function RemovedTag() {
  return <span className="msg-made-removed" title={FILE_REMOVED_TITLE}>({FILE_REMOVED})</span>;
}

/**
 * The pictures job `jobId` saved outside the branch's copy (`pictures`, newest first; `more` left off the list), such as
 * figures an analysis saved next to its data in the project's main folder: said apart from its own files, each shown,
 * opening on its own when clicked, with "Show in folder" to see it on the computer.
 */
export function OutsidePictures({ jobId, pictures, more = 0 }) {
  const here = onThisComputer();
  const [problem, setProblem] = useState(null);
  const show = (n) => {
    setProblem(null);
    api(`/api/chat-jobs/${encodeURIComponent(jobId)}/outside/${n}/show`, {}).catch((err) => setProblem(err.message));
  };
  return (
    <div className="msg-made-outside">
      <span className="small msg-made-label">{outsideHeading(pictures, more)}</span>
      <div className={`msg-made-images${pictures.length === 1 ? ' single' : ''}`}>
        {pictures.map((p, n) => (
          <PictureTile key={p.path} src={apiUrl(outsidePicturePath(jobId, n, p))} path={p.path} removed={!!p.removed}
                       onShow={here ? () => show(n) : null} showTitle={`Show ${p.path} in its folder on the computer Branch Space runs on`} />
        ))}
      </div>
      {moreText(more) && <span className="small muted">{moreText(more)}</span>}
      {problem && <span className="small muted">{problem}</span>}
    </div>
  );
}

/**
 * "Other files": the other files job `jobId` made (`files`, newest first; `more`: how many more there were), grouped by
 * folder (see folderTree): a row for each folder with how many files and their size, opening with a click to show its
 * files and folders; a long list shows its first few, then "Show all N". Each file is a row with its name, size and
 * actions: a PDF's name opens it in the browser and a table's or text file's shows the start of it under the list; any
 * other file's opens with the computer's own program (a program is shown in its folder instead), or, on another device,
 * in a new browser tab when a browser can show it (else the name is only text). Every file also has a Download link at the right. On the computer Branch Space runs on (`here`), folders get "Open this folder" and files
 * "Show in its folder" (the server opens them in its file manager: the folder itself, or the folder the file is in, with
 * the file picked out), and "Copy to…" (a window to copy the file, or the folder with everything in it, to another folder
 * there, see CopyTo.jsx), beside "Download"; on another device, each file a Download. On a phone a row's size goes on its
 * name's line and its buttons right under it, so they read as that file's, not the next one's.
 * Without a job (`jobId` null, as for the branch panel's untracked files from Claude's copy, see KeptOutputs.jsx) it is
 * the same tree of folders, with each file's name and size only. `label`: the words above it (none when null).
 * `folders`: files only counted by their folder ([{ path, count, size }], see folderTree) and `startSmall`: open every
 * folder at first when the list is short (and collapse it when it is long), both for the "unsaved changes" window.
 */
export function OtherFiles({ jobId, files, more = 0, folders = [], startSmall = false, here: onComputer = onThisComputer(), label = 'Other files' }) {
  // Opening, downloading and showing in a folder go through the job's own routes: only for a job's files.
  const here = !!jobId && onComputer;
  const tree = useMemo(() => folderTree(files, folders), [files, folders]);
  const [open, setOpen] = useState(() => (startSmall ? openSmall(tree) : openAtFirst(tree)));
  const [all, setAll] = useState(() => new Set());
  const [previewing, setPreviewing] = useState(null); // the path of the file being previewed
  const [problem, setProblem] = useState(null);
  const [copying, setCopying] = useState(null); // "Copy to…": { path, name, folder } of what is being copied
  const shown = files.find((f) => f.path === previewing) ?? null;
  const flip = (setter, key) => setter((s) => {
    const next = new Set(s);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const reveal = (body) => {
    setProblem(null);
    api(openFolderPath(jobId), body).catch((err) => setProblem(err.message));
  };
  const openWithApp = (file) => {
    setProblem(null);
    api(openFilePath(jobId), { file }).catch((err) => setProblem(err.message));
  };
  const rows = listRows(tree, { open, all });
  return (
    <div className="msg-made-others small">
      {label && <span className="msg-made-others-label">{label}</span>}
      <table className={`also-made${here ? ' here' : ''}`}>
        <tbody>
          {rows.map((r) => {
            if (r.kind === 'folder') {
              const f = r.folder;
              const gone = !!jobId && folderGone(f);
              return (
                <tr key={`d:${f.path}`} className={`also-made-folder${gone ? ' gone' : ''}`} style={{ '--depth': r.depth }}>
                  <td className="also-made-name">
                    <button type="button" className="also-made-toggle" aria-expanded={r.open} onClick={() => flip(setOpen, f.path)}
                            title={`${f.path}: ${r.open ? 'hide' : 'show'} what is in it`}>
                      <span className="also-made-caret" aria-hidden="true">{r.open ? '▾' : '▸'}</span>
                      <span className="also-made-text">{f.name}/</span>
                      <span className="also-made-count">{filesWord(f.count)}</span>
                    </button>
                  </td>
                  <td className="also-made-size">{formatSize(f.size)}</td>
                  <td className="also-made-actions">
                    {gone && <RemovedTag />}
                    {here && !gone && (
                      <>
                        <button type="button" className="link small" onClick={() => reveal({ folder: f.path })} title={`Open the folder ${f.path} itself in the file manager on this computer`}>Open this folder</button>
                        <button type="button" className="link small also-made-copy" onClick={() => setCopying({ path: f.path, name: fileName(f.path), folder: true })}
                                title={`Copy the folder ${f.path}, with everything in it, to another folder on this computer`}>Copy to…</button>
                      </>
                    )}
                  </td>
                </tr>
              );
            }
            if (r.kind === 'all') {
              return (
                <tr key={`a:${r.folder}`} className="also-made-all" style={{ '--depth': r.depth }}>
                  <td className="also-made-name" colSpan={3}>
                    <span><button type="button" className="link small" onClick={() => flip(setAll, r.folder)}>Show all {r.count}</button></span>
                  </td>
                </tr>
              );
            }
            if (r.kind === 'rest') {
              return (
                <tr key={`r:${r.depth}:${r.count}`} className="also-made-all also-made-rest" style={{ '--depth': r.depth }}>
                  <td className="also-made-name" colSpan={3}>
                    <span className="muted">…{filesWord(r.count)} not listed one by one</span>
                  </td>
                </tr>
              );
            }
            const f = r.file;
            if (jobId && f.removed) {
              return (
                <tr key={`f:${f.path}`} className="also-made-file gone" style={{ '--depth': r.depth }}>
                  <td className="also-made-name">
                    <span><span className="also-made-text" title={`${f.path}: ${FILE_REMOVED_TITLE}`}>{fileName(f.path)}</span></span>
                  </td>
                  <td className="also-made-size">{formatSize(f.size)}</td>
                  <td className="also-made-actions"><RemovedTag /></td>
                </tr>
              );
            }
            const action = fileAction(f, here);
            const hint = fileHint(f, here);
            const name = fileName(f.path);
            const download = apiUrl(otherFilePath(jobId, f, 'download'));
            return (
              <tr key={`f:${f.path}`} className={`also-made-file${previewing === f.path ? ' open' : ''}`} style={{ '--depth': r.depth }}>
                <td className="also-made-name">
                  <span>
                    {!jobId || action === 'none' ? (
                      <span className="also-made-text" title={jobId ? `${f.path}: ${hint}` : f.path}>{name}</span>
                    ) : action === 'preview' ? (
                      <button type="button" className="link small also-made-text" title={`${f.path}: ${hint}`} aria-expanded={previewing === f.path}
                              onClick={() => setPreviewing((o) => (o === f.path ? null : f.path))}>{name}</button>
                    ) : action === 'app' || action === 'reveal' ? (
                      <button type="button" className="link small also-made-text" title={`${f.path}: ${hint}`}
                              onClick={() => (action === 'app' ? openWithApp(f.path) : reveal({ file: f.path }))}>{name}</button>
                    ) : (
                      <a className="also-made-text" href={apiUrl(otherFilePath(jobId, f, action === 'open' ? 'open' : 'view'))} title={`${f.path}: ${hint}`}
                         target="_blank" rel="noreferrer">{name}</a>
                    )}
                  </span>
                </td>
                <td className="also-made-size">{formatSize(f.size)}</td>
                <td className="also-made-actions">
                  {!jobId ? null : here ? (
                    <>
                      <button type="button" className="link small" onClick={() => reveal({ file: f.path })} title={`Open the folder ${f.path} is in, in the file manager on this computer, with the file picked out`}>Show in its folder</button>
                      <button type="button" className="link small also-made-copy" onClick={() => setCopying({ path: f.path, name, folder: false })}
                              title={`Copy ${f.path} to another folder on this computer`}>Copy to…</button>
                      <a className="also-made-download" href={download} download={name} title={`Download ${f.path} to this device`} aria-label={`Download ${name}`}>Download</a>
                    </>
                  ) : (
                    <a href={download} download={name} title={`Download ${f.path}`}>Download</a>
                  )}
                </td>
              </tr>
            );
          })}
          {moreText(more) && (
            <tr className="also-made-more"><td colSpan={3}>{moreText(more)}</td></tr>
          )}
        </tbody>
      </table>
      {problem && <p className="also-made-problem">{problem}</p>}
      {shown && <FilePreview key={shown.path} jobId={jobId} file={shown} onClose={() => setPreviewing(null)} />}
      {copying && <CopyToWindow jobId={jobId} item={copying} onClose={() => setCopying(null)} />}
    </div>
  );
}

/** The start of table or text file `file` of job `jobId`, as the server's preview gives it. */
function FilePreview({ jobId, file, onClose }) {
  const [p, setP] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let gone = false;
    api(previewPath(jobId, file))
      .then((r) => !gone && setP(r))
      .catch((err) => !gone && setError(err.message || 'The preview couldn\'t be loaded.'));
    return () => {
      gone = true;
    };
  }, [jobId, file]);
  const problem = previewProblem(p);
  return (
    <div className="msg-made-preview">
      <div className="msg-made-preview-head">
        <span className="msg-made-preview-name">{file.path}</span>
        <button type="button" className="link small" onClick={onClose}>Close</button>
      </div>
      {error ? <p className="muted">{error}</p>
        : !p ? <p className="muted"><span className="spinner" />Loading…</p>
        : problem ? <p className="muted">{problem}</p>
        : p.kind === 'table' ? (
          <div className="msg-made-preview-table">
            <table>
              <tbody>
                {p.rows.map((row, i) => (
                  <tr key={i}>{row.map((cell, k) => (i === 0 ? <th key={k}>{cell}</th> : <td key={k}>{cell}</td>))}</tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <pre className="msg-made-preview-text">{p.text}</pre>}
      {p?.cut && !problem && <p className="muted">Only the start of the file is shown. Download it to see all of it.</p>}
    </div>
  );
}

/** The output, scrollable; it follows new lines as they come unless the person scrolled up to read. */
export function OutputBox({ text, live, big = false, className = '' }) {
  const ref = useRef(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={ref}
      className={`run-output${big ? ' big' : ''}${className ? ` ${className}` : ''}`}
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {text || (live ? 'Nothing yet…' : 'It printed nothing.')}
    </pre>
  );
}

/** The address of a picture or page job `id` made (see the /chat-jobs/:id/files route in server/project.js). */
export function jobFilePath(id, file) {
  const enc = String(file.path).split('/').map(encodeURIComponent).join('/');
  return `/api/chat-jobs/${encodeURIComponent(id)}/files/${enc}?v=${file.mtime ?? 0}`;
}
