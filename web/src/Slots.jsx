import { createContext, useContext, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';
import { Resources } from './Resources.jsx';
import { popoverPlace, samePlace } from './slotPopover.js';
import { SLOTS_LINE, canMove, jobName, newSlotNumber, newSlotOffer, newSlotWords, pausedSlotWords, slotChoices, slotLines, slotName, slotOf, slotOffers, slotLegend, slotPickWords, slotState, startNowTitle, startNowWords, suggestionWords } from './runQueue.js';
import { SettingsSection, SettingRow } from './SettingsLayout.jsx';

// The slots of the project's queue on the page (see server/runQueue.js): lines of jobs that run side by side, a project
// setting (1 by default). Within a slot jobs run one at a time, in order, so a job put in the same slot as another waits
// for its results. Here: the slots shown right on a job's card in the chat, a row each to click (SlotChoice), and the
// picker used when adding a job in the Console (each with the computer's free memory, CPU and graphics card beside it,
// as slots limit how many jobs run, not how much they use), the list of every
// slot with what runs and waits there (to reorder, move to another slot, start now or remove), the Console's strip saying
// how each slot stands (each chip opening a small popover with just that slot, SlotPopover), the offer to move a waiting
// job over when a slot is free (never done by itself; in the slots' list, that slot's popover and the waiting job's own
// tab, with the free slot's chip marked), the setting
// itself, and "Pause the queue" / "Resume the queue" for the whole queue (all slots together). Temporary slots (added by
// the person with "+ New slot" on a job's card, after the usual ones, gone once empty) show everywhere as the others do,
// with a small "temporary" mark.

/** The small "temporary" mark of a temporary slot, its hover text saying it goes away once it is empty. */
export const TEMP_TITLE = 'Temporary: a slot added just for now, after the usual ones. It goes away by itself once it is empty (nothing runs or waits in it, or in a temporary slot after it).';
const TempMark = () => <span className="slot-temp" title={TEMP_TITLE}>temporary</span>;

/**
 * Whether the person paused the project's queue (nothing new starts from it until they resume it), given by the page
 * (App) to everything that shows the queue, so each says so without passing it down through every window.
 */
export const QueuePaused = createContext(false);

/** Whether the project's queue is paused (see QueuePaused). */
export const useQueuePaused = () => useContext(QueuePaused);

/**
 * "Pause the queue" / "Resume the queue": the whole queue, every slot together. While paused nothing new starts from it;
 * what runs goes on to the end, new jobs still join their slot's line and wait, and "Start now" still starts a single
 * one. Resuming starts the first waiting job in each free slot. Kept for the project, also across a restart.
 */
export function QueuePause({ toast, small = false, all = false }) {
  const paused = useQueuePaused();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const flip = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/queue-paused', { paused: !paused });
    } catch (err) {
      if (toast) toast(err.message, 'error');
      else setProblem(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
    <button type="button" className={`queue-pause${paused ? ' paused primary' : ''}${small ? ' small' : ''}`} disabled={busy} onClick={flip} aria-pressed={paused}
            title={paused
              ? `${all ? 'Resumes every slot, not just this one: ' : ''}Let the queue carry on: each slot starts its first waiting job if nothing runs there, then goes on in order`
              : `${all ? 'Pauses every slot, not just this one: ' : ''}Hold the queue: nothing new starts from it until you resume it. Jobs running now go on to the end; new ones wait in their slot.`}>
      {busy ? (paused ? 'Resuming…' : 'Pausing…') : paused ? `▶ Resume ${all ? 'all slots' : 'the queue'}` : `❚❚ Pause ${all ? 'all slots' : 'the queue'}`}
    </button>
    {problem && <span className="error small">{problem}</span>}
    </>
  );
}

/**
 * While the queue is paused, a plain notice saying so (nothing when it isn't). `short`: one line for the Console's slot
 * rows. `card`: for a job's card in the chat before it is added ('queue' with a single slot): the one place the card says
 * when this job would run (`words`, see pausedJobWords: the slot picked, behind how many jobs, once the queue is
 * resumed, and what "Start now" does instead), with "Resume the queue" right there.
 */
export function QueuePausedNotice({ className = '', short = false, card = false, words = '' }) {
  if (!useQueuePaused()) return null;
  if (card) {
    // (On a job's card in the chat: when the job would run, what "Start now" does then, and the way out right here.)
    return (
      <div className={`queue-paused-note card small${className ? ` ${className}` : ''}`} role="status">
        <span>
          {words || `Queue paused: a job added to ${card === 'queue' ? 'the queue' : 'a slot'} waits until you resume it. ${startNowWords(true)}`}
        </span>
        <QueuePause small />
      </div>
    );
  }
  if (short) {
    return (
      <p className={`queue-paused-note small${className ? ` ${className}` : ''}`} role="status">
        Queue paused: a job added now waits until you resume it. “Start now” still starts it right away.
      </p>
    );
  }
  return (
    <p className={`queue-paused-note small${className ? ` ${className}` : ''}`} role="status">
      Queue paused: nothing new starts until you resume it. Jobs already running go on to the end, and “Start now” still
      starts a single waiting job.
    </p>
  );
}

/** Do `what` with waiting job `id` on the server (`url`: 'move', 'slot', 'start-now' or 'unqueue'). */
const jobAct = (id, url, body = {}) => api(`/api/chat-jobs/${encodeURIComponent(id)}/${url}`, body);

/** "Job 3" for a job in the Console (`tabs`: the Console's tabs), else ''. */
const tabWords = (j, tabs = []) => {
  const t = j?.tab ? tabs.find((x) => x.id === j.tab) : null;
  return t ? `Job ${t.n}` : '';
};

/**
 * The slot picker of the Console's forms (a job's card in the chat shows the slots instead, see SlotChoice): which slot
 * a job goes into (`value`, `onChange(slot)`), its choices saying how each slot stands, what picking it means, Claude's suggestion (`suggested`, when it made one) and the computer's free memory, CPU and graphics
 * card (`resources`). After the slots, "+ New slot" (the value 'new') adds the job to a new temporary slot, as on a job's card
 * in the chat (see newSlotOffer). Nothing is shown with one slot that is idle (`slots`: the setting; temporary slots are choices too). `tabs`: the
 * Console's tabs, for the names given there.
 */
export function SlotPicker({ jobs = [], slots = 1, tabs = [], value, onChange, suggested = null, resources = null, disabled = false }) {
  const paused = useQueuePaused();
  const choices = slotChoices(jobs, slots, tabs, paused);
  const next = newSlotOffer(jobs, slots);
  if (!(choices.length > 1 || next)) return null;
  // ("New slot" picked, but it can no longer be offered: the queue emptied, or there are the most slots there can be.)
  const isNew = value === 'new' && !!next;
  return (
    <div className="slot-picker">
      <label className="small">
        Slot{' '}
        <select value={isNew ? 'new' : value} disabled={disabled} onChange={(e) => onChange(e.target.value === 'new' ? 'new' : Number(e.target.value))} aria-label="Slot to put it in"
                title="Jobs in the same slot run one after another, so a job waits for the results of the ones before it there. Different slots run side by side.">
          {choices.map((c) => <option key={c.slot} value={c.slot}>{c.label}</option>)}
          {next && <option value="new">+ New slot: slot {next}, just for now ({paused ? 'waits until you resume the queue' : 'starts right away'})</option>}
        </select>
      </label>
      <span className="muted small">
        {isNew
          ? <>{newSlotWords(next, paused)} If you often need more slots, you can raise the usual number in Settings → Project → Job slots.</>
          : slotPickWords(jobs, value, paused)}
        {suggested && suggested <= choices.length && <> Claude suggested slot {suggested}{suggested === value ? '.' : '; you picked another.'}</>}
        {suggested && suggested > choices.length && <> Claude suggested slot {suggested}, but there are only {choices.length}.</>}
      </span>
      <Resources resources={resources} />
    </div>
  );
}

/** How many waiting jobs a slot's row shows as dots before "+N". */
const DOTS = 5;

/**
 * The dots of slot `line` (see slotLines): one for each job running there, one for each waiting (hollow; in the warning
 * colour while the queue is `paused`) with "+N" past the first few, and an empty dot for a free slot. Drawn the same on
 * a job's card (SlotChoice) and in the Console's strip (SlotStrip); hidden from screen readers, which get the words.
 * Their hover text says what each kind of dot means (see slotLegend).
 */
export function SlotDots({ line, paused = false }) {
  const free = !line.running.length && !line.waiting.length;
  const extra = line.waiting.length > DOTS ? line.waiting.length - DOTS : 0;
  return (
    <span className="slot-row-dots" aria-hidden="true" title={slotLegend(line, { paused })}>
      {free && <span className="slot-dot empty" />}
      {line.running.map((j) => <span key={j.id} className="slot-dot running" />)}
      {line.waiting.slice(0, DOTS).map((j) => <span key={j.id} className={`slot-dot waiting${paused ? ' paused' : ''}`} />)}
      {extra > 0 && <span className="slot-dot-more">+{extra}</span>}
    </span>
  );
}

/**
 * The slots of the project's queue, right on a job's card in the chat before it is approved (with more than one slot):
 * under one plain line saying what a slot is (SLOTS_LINE), one row per slot saying what is in it ("Slot 1 — running
 * “train-1”, 2 waiting", "Slot 3 — free"), with a dot for the job running there and one for each waiting, so busy and
 * free slots are told apart at a glance. On a job's card the rows are a choice (`picked`, `onSelect(slot)`): the picked
 * one is marked, and the card's own button ("Add to slot 3") adds the job there. In the Console (`onPick(slot)`, without
 * `onSelect`), a click on a row acts at once. `anyway`: the project folder is on another branch, so the words say
 * "anyway"; `busySlot`: the slot it is being added to. The slot Claude suggested (`suggested`) is marked, with its
 * reason (`why`), or, when it is busy while another is free and Claude gave none, which one is free; when there is no
 * such slot, the card says which slot is picked instead (see suggestionWords). Temporary slots are rows too, marked
 * "temporary". After the slots, "+ New slot": a new temporary slot after the last one ('new'), which starts it right
 * away; it goes away once it is empty (see server/runQueue.js). Under them the computer's free memory, CPU and graphics
 * card (`resources`; one short line on a job's card), so a new slot is added with those in view. `tabs`: the Console's
 * tabs, for the names given there. `again`: the rows pick where a finished job runs again (Console: "Run again"): "Run
 * here" on each row, and the slot it ran in (`suggested`) marked "Where it ran" (the usual choice) instead of "Claude's pick".
 */
export function SlotChoice({ jobs = [], slots = 1, tabs = [], suggested = null, why = null, picked = null, onSelect = null, onPick, anyway = false, busySlot = null, disabled = false, resources = null, again = false }) {
  const paused = useQueuePaused();
  const lines = slotLines(jobs, slots);
  const next = newSlotNumber(jobs, slots);
  const wish = Math.trunc(Number(suggested)) || null;
  const choosing = !!onSelect;
  const said = again ? { missing: '', why: '' } : suggestionWords(jobs, slots, suggested, why, paused);
  const verb = again ? 'Run it again in' : 'Add it to';
  const go = again ? 'Run here' : 'Add here';
  const busyWord = again ? 'Starting…' : 'Adding…';
  const mark = again ? 'Where it ran' : "Claude's pick";
  const markSaid = again ? '(the slot it ran in last)' : '(Claude suggested this slot)';
  // (On a job's card: a choice, the picked row marked; in the Console: each row acts at once.)
  const rowProps = (slot) => (choosing
    ? { role: 'radio', 'aria-checked': picked === slot, onClick: () => onSelect(slot) }
    : { onClick: () => onPick?.(slot) });
  const end = (slot) => (choosing
    ? <span className="slot-row-add">{busySlot === slot ? busyWord : ''}</span>
    : <span className="slot-row-add">{busySlot === slot ? busyWord : `${go}${anyway ? ' anyway' : ''}`}</span>);
  const check = (slot) => choosing && <span className={`slot-row-check${picked === slot ? ' on' : ''}`} aria-hidden="true" />;
  return (
    <div className="slot-choice" role={choosing ? 'radiogroup' : 'group'} aria-label={again ? 'Pick the slot to run it again in' : 'Pick the slot to add it to'}>
      <span className="slot-choice-head small">
        {again ? 'Run it again in a slot' : choosing ? `Pick a slot${anyway ? ' (it runs anyway)' : ''}` : `Add it to a slot${anyway ? ' anyway' : ''}`}:{' '}
        <span className="muted">{SLOTS_LINE}</span>
      </span>
      {lines.map((l) => {
        const free = !l.running.length && !l.waiting.length;
        const isWish = wish === l.slot;
        // (Not "(queue paused)" on each row: the notice under them says it once.)
        const state = slotState(l, tabs);
        return (
          <button key={l.slot} type="button" data-tour-wrap-ok className={`slot-row${free ? ' free' : ''}${isWish ? ' suggested' : ''}${l.temporary ? ' temporary' : ''}${choosing && picked === l.slot ? ' picked' : ''}`} disabled={disabled}
                  {...rowProps(l.slot)} aria-label={`${choosing ? '' : `${verb} `}${slotName(l).toLowerCase()}: ${state}${isWish ? ` ${markSaid}` : ''}`}
                  title={`${choosing ? 'Pick' : verb} slot ${l.slot}. ${slotPickWords(jobs, l.slot, paused)} ${again ? 'It runs on the latest commit of its branch.' : 'It goes to the Console as a job, where it is kept and can be run again later.'} ${SLOTS_LINE} ${slotLegend(l, { paused })}`}>
            {check(l.slot)}
            <span className="slot-row-name">Slot {l.slot}</span>
            {l.temporary && <TempMark />}
            <SlotDots line={l} paused={paused} />
            <span className="slot-row-state">{state}</span>
            {isWish && <span className="slot-row-tag">{mark}</span>}
            {end(l.slot)}
            {isWish && said.why && <span className="slot-row-why">{said.why}</span>}
          </button>
        );
      })}
      {next && (
        <button type="button" data-tour-wrap-ok className={`slot-row new-slot${choosing && picked === 'new' ? ' picked' : ''}`} disabled={disabled} {...rowProps('new')}
                aria-label={`${choosing ? '' : `${verb} `}a new slot ${next}, just for now: ${paused ? 'it waits until you resume the queue' : 'it starts right away'}`}
                title={`${newSlotWords(next, paused)} If you often need more slots, you can raise the usual number in Settings → Project → Job slots.`}>
          {check('new')}
          <span className="slot-row-name">+ New slot</span>
          <span className="slot-row-state">slot {next}, just for now{choosing && paused ? '' : `: ${paused ? 'waits until you resume the queue' : 'starts right away'}`}{choosing ? '; gone once empty' : ''}</span>
          {end('new')}
        </button>
      )}
      {said.missing && <span className="slot-choice-missing small">{said.missing}</span>}
      {!choosing && <QueuePausedNotice short />}
      <Resources resources={resources} short={choosing} />
    </div>
  );
}

/**
 * "Move to slot…" for waiting job `job`: picks another of the slots there are now (`slots`: the setting; temporary slots
 * too, never a new one) and moves it to the end of that slot's line. Nothing with a single slot. `onError(message)`.
 */
export function MoveSlot({ job, jobs = [], slots = 1, tabs = [], onError, disabled = false }) {
  const [busy, setBusy] = useState(false);
  const paused = useQueuePaused();
  if (job?.status !== 'queued') return null;
  const here = slotOf(job);
  const others = slotChoices(jobs, slots, tabs, paused).filter((c) => c.slot !== here);
  if (!others.length) return null;
  const move = async (slot) => {
    setBusy(true);
    try {
      await jobAct(job.id, 'slot', { slot });
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <select className="slot-move" value="" disabled={disabled || busy} aria-label="Move to another slot"
            title={`Move it to the end of another slot's line. It then no longer waits for what is before it in slot ${here}.`}
            onChange={(e) => e.target.value && move(Number(e.target.value))}>
      <option value="">{busy ? 'Moving…' : 'Move to slot…'}</option>
      {others.map((c) => <option key={c.slot} value={c.slot}>{c.label}</option>)}
    </select>
  );
}

/**
 * The offers to move a waiting job to a free slot (see slotOffers): "Slot 2 is free. Move “eval” there?" with "Move it"
 * and "Not now" (remembered on this page until the job or slot changes). Nothing moves until the person says so. None
 * while the queue is paused: moved, it wouldn't start either. Shown only where the queue is: the list of the slots, and
 * the waiting job's own tab (`only`: that job's id), never above another job's output. `slot`: only the offers to move a
 * job to that free slot (in its popover). `onError(message)`: where a failed move is told (else `toast`).
 */
export function SlotOffers({ jobs = [], slots = 1, tabs = [], toast, only = null, slot = null, onError = null }) {
  const [dismissed, setDismissed] = useState(() => new Set());
  const [busy, setBusy] = useState(null);
  const paused = useQueuePaused();
  const offers = paused ? [] : slotOffers(jobs, slots).filter((o) => !dismissed.has(`${o.job.id}:${o.slot}`) && (only == null || o.job.id === only) && (slot == null || o.slot === slot));
  if (!offers.length) return null;
  const move = async (o) => {
    setBusy(o.job.id);
    try {
      await jobAct(o.job.id, 'slot', { slot: o.slot });
    } catch (err) {
      if (onError) onError(err.message);
      else toast?.(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="slot-offers">
      {offers.map((o) => {
        const name = tabWords(o.job, tabs) ? `${tabWords(o.job, tabs)} (“${jobName(o.job, tabs)}”)` : `“${jobName(o.job, tabs)}”`;
        return (
          <div key={`${o.job.id}:${o.slot}`} className="slot-offer" role="status">
            <span className="small">
              Slot {o.slot} is free. Move {name}, next in slot {o.from}, there? It would start right away, without waiting
              for “{jobName(o.behind, tabs)}” to end, so only do it if it doesn't need that job's results.
            </span>
            <span className="queue-buttons">
              <button className="primary" disabled={busy === o.job.id} onClick={() => move(o)}>{busy === o.job.id ? 'Moving…' : `Move it to slot ${o.slot}`}</button>
              <button disabled={busy === o.job.id} onClick={() => setDismissed((d) => new Set(d).add(`${o.job.id}:${o.slot}`))}
                      title="Leave it where it is, waiting its turn">Not now</button>
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Every slot with what runs and what waits there, in order (`slots`: the project's setting; `tabs`: the Console's tabs,
 * to say "Job 3"; `onShowTab(id)`: opens a job's tab). Each waiting job can be moved up or down in its slot, put first,
 * moved to another slot, started now or taken out. With one slot it reads as the queue always did. On top, "Pause the
 * queue" / "Resume the queue", and while paused a notice saying so; waiting jobs then read "waiting (queue paused)".
 * `only`: just that slot, with only the offers to move a job to it, and `bare`: without the pause button, the notice
 * and the slot's heading (a slot's popover in the Console has those in its own header, see SlotPopover).
 */
export function SlotList({ jobs = [], slots = 1, tabs = [], toast, onShowTab = null, only = null, bare = false }) {
  const [busy, setBusy] = useState(null);
  const paused = useQueuePaused();
  const all = slotLines(jobs, slots);
  const several = all.length > 1;
  const lines = only == null ? all : all.filter((l) => l.slot === only);
  const act = async (id, what, url, body) => {
    setBusy(`${id}:${what}`);
    try {
      await jobAct(id, url, body);
    } catch (err) {
      toast?.(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const words = (j) => {
    const name = jobName(j, tabs);
    return name !== j.command ? `${name}: ${j.command}` : j.command;
  };
  const where = (j) => [tabWords(j, tabs), j.branch ? `on ${j.branch}` : ''].filter(Boolean).join(' · ');
  const nameOf = (j) => (onShowTab && j.tab
    ? <button type="button" className="link queue-cmd" title={`${words(j)}\nShow it in the Console`} onClick={() => onShowTab(j.tab)}><span className="queue-name">{words(j)}</span><span className="menu-hint">{where(j)}</span></button>
    : <span className="queue-cmd" title={words(j)}><span className="queue-name">{words(j)}</span><span className="menu-hint">{where(j)}</span></span>);
  const empty = lines.every((l) => !l.running.length && !l.waiting.length);
  return (
    <div className={`slot-list${paused ? ' paused' : ''}`}>
      {!bare && (
        <>
          <div className="queue-pause-row">
            <QueuePause toast={toast} all={several} />
          </div>
          <QueuePausedNotice />
        </>
      )}
      {(!several || only != null) && empty && <p className="menu-hint">{several ? 'Nothing runs or waits in this slot.' : 'Nothing runs or waits in the queue.'}</p>}
      <SlotOffers jobs={jobs} slots={slots} tabs={tabs} toast={toast} slot={only} />
      {lines.map((l) => (
        <section key={l.slot} data-slot={l.slot} className={`slot-line${l.temporary ? ' temporary' : ''}`} aria-label={several ? slotName(l) : 'The queue'}>
          {several && !bare && (
            <h4 className="slot-head small"><SlotHeading line={l} several paused={paused} /></h4>
          )}
          {l.running.map((j) => (
            <div key={j.id} className="queue-row running">
              <span className="queue-place">Running</span>
              {nameOf(j)}
            </div>
          ))}
          {l.waiting.map((j, i) => (
            <div key={j.id} className={`queue-row${paused ? ' paused' : ''}`}>
              <span className="queue-place" title={paused ? 'Waiting (queue paused): it starts only once you resume the queue' : undefined}>{i + 1}.</span>
              {nameOf(j)}
              <span className="queue-buttons">
                <button disabled={!!busy || !canMove(jobs, j.id, 'up')} onClick={() => act(j.id, 'first', 'move', { to: 'first' })}
                        title={several ? `Move it to the front of slot ${l.slot}` : 'Move it to the front of the queue'} aria-label={several ? `Move it to the front of slot ${l.slot}` : 'Move it to the front of the queue'}>⤒</button>
                <button disabled={!!busy || !canMove(jobs, j.id, 'up')} onClick={() => act(j.id, 'up', 'move', { to: 'up' })}
                        title="Move it one place up in line" aria-label="Move it one place up in line">↑</button>
                <button disabled={!!busy || !canMove(jobs, j.id, 'down')} onClick={() => act(j.id, 'down', 'move', { to: 'down' })}
                        title="Move it one place down in line" aria-label="Move it one place down in line">↓</button>
                <MoveSlot job={j} jobs={jobs} slots={slots} tabs={tabs} disabled={!!busy} onError={(m) => toast?.(m, 'error')} />
                <button disabled={!!busy} onClick={() => act(j.id, 'start', 'start-now')}
                        title={startNowTitle(paused)}>Start now</button>
                <button disabled={!!busy} onClick={() => act(j.id, 'remove', 'unqueue')} title="Take it out of the queue. It won't run.">Remove from queue</button>
              </span>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/**
 * A slot's heading: "Slot 2", its "temporary" mark, "· free" when nothing runs or waits there and, while the queue is
 * paused with jobs waiting in it, how many wait (and run) there, "· 1 running, 2 waiting (queue paused)" (see
 * pausedSlotWords), so a job running under it doesn't read as waiting. With a single slot (`several` false): "The queue".
 */
export function SlotHeading({ line, several = true, paused = false }) {
  const free = !line.running.length && !line.waiting.length;
  const pausedWords = paused ? pausedSlotWords(line) : '';
  return (
    <>
      {several ? `Slot ${line.slot}` : 'The queue'}{line.temporary && <> <TempMark /></>}
      {pausedWords && <span className="queue-paused-word"> · {pausedWords}</span>}
      {free && <span className="muted"> · {several ? 'free' : 'empty'}</span>}
    </>
  );
}

/**
 * The small popover a slot's chip in the Console's strip opens (see SlotStrip), floating over the jobs, which stay in
 * sight and live under it: only that slot (`line`, see slotLines; with a single slot, the whole queue), its heading,
 * what runs there and what waits, in order, with the list's usual buttons, and the offer to move a waiting job here
 * when this slot is free. In its header "Pause the queue" / "Resume the queue" and ×. `anchor()`: the chip, which it
 * sits under (drawn at the page's level, so the Console window's edges never cut it off, and kept on the page, see
 * popoverPlace); `sheet`: on a phone or narrow Console, a sheet along the bottom of the screen instead. It closes with
 * ×, Esc, a click outside it (`onClose`) or on its chip again (SlotStrip); a job's name opens it in the Console
 * (`onShowTab(id)`) and closes it. "All slots…" (`onAllSlots`, with more than one slot) opens the list of every slot
 * from the top bar's queue count.
 */
export function SlotPopover({ line, jobs = [], slots = 1, tabs = [], toast, anchor, sheet = false, onShowTab, onAllSlots = null, onClose }) {
  const paused = useQueuePaused();
  const box = useRef(null);
  const [place, setPlace] = useState(null);
  const placed = useRef(null); // the place last given to setPlace
  const [tick, remeasure] = useReducer((n) => n + 1, 0);
  const several = slotLines(jobs, slots).length > 1;
  // Under its chip, measured again whenever it is drawn (what the slots show changes as jobs run) or the page resizes.
  useLayoutEffect(() => {
    if (sheet) return;
    const chip = anchor?.();
    if (!chip) return;
    const next = popoverPlace(chip.getBoundingClientRect(), { w: window.innerWidth, h: window.innerHeight });
    // Compared here, not inside setPlace, so an unchanged place queues no update at all.
    if (samePlace(placed.current, next)) return;
    placed.current = next;
    setPlace(next);
  });
  useEffect(() => {
    window.addEventListener('resize', remeasure);
    return () => window.removeEventListener('resize', remeasure);
  }, []);
  // Esc closes it (before anything else hears it, so the Console doesn't also leave full screen), and so does a press
  // anywhere outside it but on the strip's chips, whose own clicks switch it to another slot or close it.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const key = (e) => {
      if (e.key !== 'Escape' || document.querySelector('.backdrop:not(.minimised)')) return;
      e.stopPropagation();
      close.current({ focusChip: true });
    };
    const away = (e) => {
      if (box.current?.contains(e.target) || e.target.closest?.('.slot-chips')) return;
      close.current();
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', away);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', away);
    };
  }, []);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
  }, [line.slot]);
  void tick;
  const name = several ? slotName(line) : 'The queue';
  return createPortal(
    <>
      {sheet && <div className="slot-pop-scrim" aria-hidden="true" />}
      <div ref={box} className={`slot-pop${sheet ? ' sheet' : ''}${paused ? ' paused' : ''}`} role="dialog" aria-label={name} tabIndex={-1}
           style={sheet ? undefined : place ?? { visibility: 'hidden' }}>
        <div className="slot-pop-head">
          <h3 className="slot-pop-title small"><SlotHeading line={line} several={several} paused={paused} /></h3>
          <QueuePause toast={toast} small all={several} />
          <button type="button" className="slot-pop-close" onClick={() => onClose({ focusChip: true })} aria-label={`Close ${name.toLowerCase()}`} title="Close (Esc)">×</button>
        </div>
        <div className="slot-pop-body">
          <SlotList jobs={jobs} slots={slots} tabs={tabs} toast={toast} only={line.slot} bare onShowTab={(id) => {
            onClose();
            onShowTab?.(id);
          }} />
        </div>
        {several && onAllSlots && (
          <div className="slot-pop-foot">
            <button type="button" className="link small" onClick={() => {
              onClose();
              onAllSlots();
            }} title="Open the list of every slot, from the top bar's queue count">All slots…</button>
          </div>
        )}
      </div>
    </>,
    document.body,
  );
}

/**
 * The Console's strip about the slots: a small chip for each slot (or one for "Queue" with a single slot) with its name
 * and the same dots a job's card shows (SlotDots: a dot for each job running, each waiting, an empty one when free,
 * "temporary" marked), "Pause the queue" / "Resume the queue" (so the queue can be paused before jobs are lined up) and
 * a notice while paused. When a slot is free while a job waits in another, that slot's chip is marked (and says so in
 * words): the offer to move the job is in the popover it opens, never on a line above whatever job is on show.
 * Pressing a chip opens a small popover with just that slot (SlotPopover) under it, over the jobs; pressing it again
 * closes it, and pressing another chip switches it to that slot. `sheet`: on a phone or narrow Console the popover is
 * a sheet along the bottom instead. `onShowTab(id)`: a job's name there opens its tab; `onAllSlots`: "All slots…" opens
 * the list of every slot. The chips sit on one line and wrap into a grid on a phone; each says in words how its slot
 * stands, for screen readers.
 */
export function SlotStrip({ jobs = [], slots = 1, tabs = [], toast, sheet = false, onShowTab = null, onAllSlots = null }) {
  const paused = useQueuePaused();
  const [at, setAt] = useState(null); // the slot whose popover is open
  const chips = useRef(null);
  const lines = slotLines(jobs, slots);
  const several = lines.length > 1;
  const used = lines.some((l) => l.running.length || l.waiting.length);
  // (The free slots a waiting job could move to, see slotOffers: their chips are marked.)
  const offered = new Set(paused ? [] : slotOffers(jobs, slots).map((o) => o.slot));
  // (A temporary slot that went away while its popover was open closes it.)
  const open = lines.find((l) => l.slot === at) ?? null;
  const chipOf = (slot) => chips.current?.querySelector(`[data-chip="${slot}"]`) ?? null;
  const shut = (how) => {
    const slot = at;
    setAt(null);
    if (how?.focusChip) chipOf(slot)?.focus();
  };
  return (
    <div className={`slot-strip${paused ? ' paused' : ''}`}>
      <div className="slot-strip-line small">
        <span ref={chips} className="slot-chips" role="group" aria-label={several ? 'How each slot stands' : 'How the queue stands'}>
          {lines.map((l) => {
            const state = slotState(l, tabs, paused);
            const name = several ? slotName(l) : 'The queue';
            const offer = offered.has(l.slot);
            const words = `${name}: ${state === 'free' && !several ? 'empty' : state}${offer ? ', a waiting job could move here' : ''}`;
            const here = open?.slot === l.slot;
            const body = (
              <>
                <span className="slot-chip-name">{several ? `Slot ${l.slot}` : 'Queue'}</span>
                {l.temporary && <TempMark />}
                <SlotDots line={l} paused={paused} />
              </>
            );
            const cls = `slot-chip${l.running.length ? ' busy' : ''}${l.temporary ? ' temporary' : ''}${here ? ' current' : ''}${offer ? ' offer' : ''}`;
            return used || several ? (
              <button key={l.slot} type="button" className={cls} data-chip={l.slot} data-tour-wrap-ok aria-haspopup="dialog" aria-expanded={here}
                      aria-label={`${words}. ${here ? 'Close' : 'Show'} what runs and waits ${several ? 'there' : 'in it'}`}
                      title={`${words}. ${here ? 'Press again to close it' : `Press to see what runs and waits ${several ? 'in this slot' : 'in the queue'}`}.\n${slotLegend(l, { paused, offer, chip: true })}`}
                      onClick={() => setAt(here ? null : l.slot)}>{body}</button>
            ) : (
              <span key={l.slot} className={cls} role="img" aria-label={words} title={`${words}.\n${slotLegend(l, { paused, offer, chip: true })}`}>{body}</span>
            );
          })}
        </span>
        <span className="slot-strip-actions">
          <QueuePause toast={toast} small all={several} />
        </span>
      </div>
      <QueuePausedNotice />
      {open && (
        <SlotPopover key={sheet ? 'sheet' : 'pop'} line={open} jobs={jobs} slots={slots} tabs={tabs} toast={toast} sheet={sheet}
                     anchor={() => chipOf(open.slot)} onShowTab={onShowTab} onAllSlots={onAllSlots} onClose={shut} />
      )}
    </div>
  );
}

/**
 * Settings → Project → "Job slots": how many lines of the queue run side by side (1 to 8), saved for the project at once.
 */
export function SlotsSection() {
  const [slots, setSlots] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    api('/api/job-slots').then((d) => live && setSlots(d.slots)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  const save = async (n) => {
    setSaving(true);
    setError(null);
    try {
      setSlots((await api('/api/job-slots', { slots: n })).slots);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsSection title="Job slots" scope="Saved for this project"
                     note="Jobs (heavy or long runs) wait in the project's queue; each slot runs its jobs one at a time, and slots run side by side."
                     noteTitle={'Within a slot, jobs run one at a time, in order, so a job you put in the same slot as another waits for its '
                       + 'results. When Claude asks to run a job, its card shows the slots: click one to add the job there. Slots limit how many jobs run '
                       + "at once, not how much memory they use, so look at the computer's free memory before running heavy jobs together. "
                       + 'The card also offers “+ New slot”: a slot just for that job (and any you add behind it), which goes away once it is '
                       + 'empty. If you find yourself adding one often, raise the number here.'}>
      {slots != null && (
        <SettingRow label name="Slots" hint="How many jobs may run at once in this project.">
          <select className="plain-select" value={slots} disabled={saving} onChange={(e) => save(Number(e.target.value))} aria-label="Number of slots">
            {Array.from({ length: 8 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>{n === 1 ? '1 (one at a time)' : `${n} at once`}</option>
            ))}
          </select>
        </SettingRow>
      )}
      {!slots && !error && <p className="muted">Loading…</p>}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}
