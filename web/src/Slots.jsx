import { useEffect, useState } from 'react';
import { api } from './api.js';
import { Resources } from './Resources.jsx';
import { canMove, jobName, slotChoices, slotLines, slotOf, slotOffers, slotPickWords, slotState } from './runQueue.js';

// The slots of the project's queue on the page (see server/runQueue.js): lines of jobs that run side by side, a project
// setting (1 by default). Within a slot jobs run one at a time, in order, so a job put in the same slot as another waits
// for its results. Here: the picker used when approving a job or adding one in the Console (with the computer's free
// memory, CPU and graphics card beside it, as slots limit how many jobs run, not how much they use), the list of every
// slot with what runs and waits there (to reorder, move to another slot, start now or remove), the Console's strip saying
// how each slot stands, the offer to move a waiting job over when a slot is free (never done by itself), and the
// setting itself.

/** Do `what` with waiting job `id` on the server (`url`: 'move', 'slot', 'start-now' or 'unqueue'). */
const jobAct = (id, url, body = {}) => api(`/api/chat-jobs/${encodeURIComponent(id)}/${url}`, body);

/** "Job 3" for a job in the Console (`tabs`: the Console's tabs), else ''. */
const tabWords = (j, tabs = []) => {
  const t = j?.tab ? tabs.find((x) => x.id === j.tab) : null;
  return t ? `Job ${t.n}` : '';
};

/**
 * The slot picker: which slot a job goes into (`value`, `onChange(slot)`), its choices saying how each slot stands, what
 * picking it means, Claude's suggestion (`suggested`, when it made one) and the computer's free memory, CPU and graphics
 * card (`resources`). Nothing is shown with one slot (`slots`). `tabs`: the Console's tabs, for the names given there.
 */
export function SlotPicker({ jobs = [], slots = 1, tabs = [], value, onChange, suggested = null, resources = null, disabled = false }) {
  if (!(slots > 1)) return null;
  const choices = slotChoices(jobs, slots, tabs);
  return (
    <div className="slot-picker">
      <label className="small">
        Slot{' '}
        <select value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} aria-label="Slot to put it in"
                title="Jobs in the same slot run one after another, so a job waits for the results of the ones before it there. Different slots run side by side.">
          {choices.map((c) => <option key={c.slot} value={c.slot}>{c.label}</option>)}
        </select>
      </label>
      <span className="muted small">
        {slotPickWords(jobs, value)}
        {suggested && suggested <= slots && <> Claude suggested slot {suggested}{suggested === value ? '.' : '; you picked another.'}</>}
        {suggested && suggested > slots && <> Claude suggested slot {suggested}, but there are only {slots}.</>}
      </span>
      <Resources resources={resources} />
    </div>
  );
}

/**
 * "Move to slot…" for waiting job `job`: picks another of the project's slots (`slots`) and moves it to the end of that
 * slot's line. `onError(message)`.
 */
export function MoveSlot({ job, jobs = [], slots = 1, tabs = [], onError, disabled = false }) {
  const [busy, setBusy] = useState(false);
  if (!(slots > 1) || job?.status !== 'queued') return null;
  const here = slotOf(job);
  const others = slotChoices(jobs, slots, tabs).filter((c) => c.slot !== here);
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
 * and "Not now" (remembered on this page until the job or slot changes). Nothing moves until the person says so.
 */
export function SlotOffers({ jobs = [], slots = 1, tabs = [], toast }) {
  const [dismissed, setDismissed] = useState(() => new Set());
  const [busy, setBusy] = useState(null);
  const offers = slotOffers(jobs, slots).filter((o) => !dismissed.has(`${o.job.id}:${o.slot}`));
  if (!offers.length) return null;
  const move = async (o) => {
    setBusy(o.job.id);
    try {
      await jobAct(o.job.id, 'slot', { slot: o.slot });
    } catch (err) {
      toast?.(err.message, 'error');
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
 * moved to another slot, started now or taken out. With one slot it reads as the queue always did.
 */
export function SlotList({ jobs = [], slots = 1, tabs = [], toast, onShowTab = null }) {
  const [busy, setBusy] = useState(null);
  const lines = slotLines(jobs, slots);
  const several = lines.length > 1;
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
    ? <button type="button" className="link queue-cmd" title={`${words(j)}\nShow it in the Console`} onClick={() => onShowTab(j.tab)}>{words(j)}<span className="menu-hint">{where(j)}</span></button>
    : <span className="queue-cmd" title={words(j)}>{words(j)}<span className="menu-hint">{where(j)}</span></span>);
  const empty = lines.every((l) => !l.running.length && !l.waiting.length);
  return (
    <div className="slot-list">
      {!several && empty && <p className="menu-hint">Nothing runs or waits in the queue.</p>}
      <SlotOffers jobs={jobs} slots={slots} tabs={tabs} toast={toast} />
      {lines.map((l) => (
        <section key={l.slot} className={`slot-line${l.closing ? ' closing' : ''}`} aria-label={several ? `Slot ${l.slot}` : 'The queue'}>
          {several && (
            <h4 className="slot-head small">
              Slot {l.slot}{l.closing && <span className="muted"> · being closed: it runs what it has, but takes no new jobs</span>}
              {!l.running.length && !l.waiting.length && <span className="muted"> · free</span>}
            </h4>
          )}
          {l.running.map((j) => (
            <div key={j.id} className="queue-row running">
              <span className="queue-place">Running</span>
              {nameOf(j)}
            </div>
          ))}
          {l.waiting.map((j, i) => (
            <div key={j.id} className="queue-row">
              <span className="queue-place">{i + 1}.</span>
              {nameOf(j)}
              <span className="queue-buttons">
                <button disabled={!!busy || !canMove(jobs, j.id, 'up')} onClick={() => act(j.id, 'first', 'move', { to: 'first' })}
                        title={several ? `Put it first in slot ${l.slot}` : 'Put it first in line'} aria-label="Put first">⤒</button>
                <button disabled={!!busy || !canMove(jobs, j.id, 'up')} onClick={() => act(j.id, 'up', 'move', { to: 'up' })}
                        title="Move it one place up" aria-label="Move up">↑</button>
                <button disabled={!!busy || !canMove(jobs, j.id, 'down')} onClick={() => act(j.id, 'down', 'move', { to: 'down' })}
                        title="Move it one place down" aria-label="Move down">↓</button>
                <MoveSlot job={j} jobs={jobs} slots={slots} tabs={tabs} disabled={!!busy} onError={(m) => toast?.(m, 'error')} />
                <button disabled={!!busy} onClick={() => act(j.id, 'start', 'start-now')}
                        title="Skip the queue: start it right away, beside whatever runs now.">Start now</button>
                <button disabled={!!busy} onClick={() => act(j.id, 'remove', 'unqueue')} title="Take it out of the queue. It won't run.">Remove</button>
              </span>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/**
 * The Console's strip about the slots, under the computer's memory and CPU: how each slot stands ("Slot 1: running
 * “train”, 1 waiting · Slot 2: free"), any offer to move a waiting job to a free slot, and "Show the slots" (`open`,
 * `onToggle()`), with which the Console shows the full list (see SlotList) in place of its jobs. Shown when the project
 * has several slots, or something runs or waits in the queue.
 */
export function SlotStrip({ jobs = [], slots = 1, tabs = [], toast, open = false, onToggle }) {
  const lines = slotLines(jobs, slots);
  const used = lines.some((l) => l.running.length || l.waiting.length);
  if (lines.length < 2 && !used) return null;
  return (
    <div className="slot-strip">
      <div className="slot-strip-line small">
        {lines.length > 1
          ? lines.map((l, i) => <span key={l.slot} className={`slot-chip${l.running.length ? ' busy' : ''}`}>{i > 0 ? ' · ' : ''}Slot {l.slot}: {slotState(l, tabs)}</span>)
          : <span className="slot-chip busy">Queue: {slotState(lines[0], tabs)}</span>}
        <button type="button" className="link small" onClick={onToggle} aria-expanded={open}>
          {open ? 'Back to the jobs' : lines.length > 1 ? 'Show the slots' : 'Show the queue'}
        </button>
      </div>
      {!open && <SlotOffers jobs={jobs} slots={slots} tabs={tabs} toast={toast} />}
    </div>
  );
}

/**
 * Settings → Project → "Job slots": how many lines of the queue run side by side (1 to 8), saved for the project at once.
 */
export function SlotsSection({ Section }) {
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
    <Section title="Job slots" scope="Saved for this project">
      <p className="muted setting-note">
        Jobs (heavy or long runs) wait in the project's queue. With more than one slot, that many run side by side; within
        a slot they still run one at a time, in order, so a job you put in the same slot as another waits for its
        results. When you approve a job you pick its slot (a free one is picked for you). Slots limit how many jobs run
        at once, not how much memory they use, so look at the computer's free memory before running heavy jobs together.
      </p>
      {slots != null && (
        <label className="setting-row">
          <span>Slots</span>
          <select value={slots} disabled={saving} onChange={(e) => save(Number(e.target.value))} aria-label="Number of slots">
            {Array.from({ length: 8 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>{n === 1 ? '1 (one job at a time)' : `${n} (up to ${n} jobs at once)`}</option>
            ))}
          </select>
        </label>
      )}
      {!slots && !error && <p className="muted">Loading…</p>}
      {error && <p className="error">{error}</p>}
    </Section>
  );
}
