// The project's queue on the page (see server/runQueue.js): jobs (heavy or long runs) lined up in slots, lines that run
// side by side (a project setting, 1 by default). Within a slot jobs run one at a time, in order, each starting by itself
// when the one before it there has ended. A queued job has status 'queued' and a `slot`; the page works out its place
// in its slot's line from every job it has, and says it in plain words in the Console (or on an older command card
// queued there). These are the same rules as the server's (the tests check both agree). The person can pause the whole
// queue ("Pause the queue"): then nothing new starts from it until they resume it, and the words here say so (`paused`).
// Temporary slots: the person can add a job to a new slot when approving it ("+ New slot"), numbered after the last one;
// a slot above the setting exists only while a job runs or waits in it or in a temporary slot above it (see slotLines).

/** The slot job `j` is in (1 for those from before there were slots). */
export const slotOf = (j) => {
  const n = Math.trunc(Number(j?.slot));
  return Number.isFinite(n) && n >= 1 ? n : 1;
};

/** Whether job `j` came through the queue and runs now. */
const queueRunning = (j) => !!j?.queue && j?.status === 'running';

/** The most slots there can be at once, temporary ones included (as the server has it). */
export const MAX_ALL_SLOTS = 16;

/** A number of slots, as the project's setting has it (1 when unknown). */
const countOf = (n) => (Number.isInteger(n) && n >= 1 ? n : 1);

/** The jobs waiting in the queue, by slot and in the order they start there (with `slot`, only that slot's). */
export function queueOrder(jobs = [], slot = null) {
  return jobs.filter((j) => j?.status === 'queued' && (slot == null || slotOf(j) === slot))
    .sort((a, b) => slotOf(a) - slotOf(b) || (a.queuedAt ?? 0) - (b.queuedAt ?? 0) || String(a.id).localeCompare(String(b.id)));
}

/** Job `id`'s place in its slot's line (1: next to start there), or null when it doesn't wait in the queue. */
export function queuePlace(jobs = [], id) {
  const me = jobs.find((j) => j?.id === id);
  if (me?.status !== 'queued') return null;
  return queueOrder(jobs, slotOf(me)).findIndex((j) => j.id === id) + 1;
}

/** A place in a line in words: "1st", "2nd", "3rd", "11th". */
export function ordinal(n) {
  const k = Math.abs(Math.trunc(Number(n) || 0));
  const tens = k % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[k % 10] ?? 'th';
  return `${k}${suffix}`;
}

/**
 * The slots there are now (`count`: the project's setting): the setting's, and the temporary ones above it, up to the
 * highest one a job runs or waits in (a temporary slot goes away once it and every one above it are empty). Each is
 * { slot, running: [jobs], waiting: [jobs in order], temporary: above the setting }.
 */
export function slotLines(jobs = [], count = 1) {
  const n = countOf(count);
  const used = jobs.filter((j) => j?.status === 'queued' || queueRunning(j)).map(slotOf);
  const top = Math.max(n, ...used);
  return Array.from({ length: top }, (_, i) => {
    const slot = i + 1;
    return { slot, running: jobs.filter((j) => queueRunning(j) && slotOf(j) === slot), waiting: queueOrder(jobs, slot), temporary: slot > n };
  });
}

/** The number a new temporary slot gets: the one after the last slot there is now, or null when there can't be more. */
export function newSlotNumber(jobs = [], count = 1) {
  const next = slotLines(jobs, count).length + 1;
  return next <= MAX_ALL_SLOTS ? next : null;
}

/**
 * The slot a new job goes to by default: the first empty one, else the one with the fewest waiting (the lowest of ties).
 * Only the setting's slots: a temporary one gets jobs only when someone picks it.
 */
export function defaultSlot(jobs = [], count = 1) {
  const lines = slotLines(jobs, count).filter((l) => !l.temporary);
  const empty = lines.find((l) => !l.running.length && !l.waiting.length);
  if (empty) return empty.slot;
  return lines.reduce((best, l) => (l.waiting.length < best.waiting.length ? l : best), lines[0]).slot;
}

/** The slot the picker starts on: `suggested` (Claude's) when it is a slot there is now (temporary too), else the default. */
export function startSlot(jobs = [], count = 1, suggested = null) {
  const n = Math.trunc(Number(suggested));
  return n >= 1 && n <= slotLines(jobs, count).length ? n : defaultSlot(jobs, count);
}

/**
 * What to offer when a slot is free while jobs wait in another slot behind a job running there: for each free slot,
 * the job that has waited longest at the front of another slot's line ({ slot, job, from, behind }). Never done by
 * itself: moved, the job no longer waits for what runs in its slot now.
 */
export function slotOffers(jobs = [], count = 1) {
  const lines = slotLines(jobs, count);
  const free = lines.filter((l) => !l.temporary && !l.running.length && !l.waiting.length).map((l) => l.slot);
  const next = lines.filter((l) => l.running.length && l.waiting.length)
    .map((l) => ({ job: l.waiting[0], from: l.slot, behind: l.running[0] }))
    .sort((a, b) => (a.job.queuedAt ?? 0) - (b.job.queuedAt ?? 0) || a.from - b.from);
  return free.slice(0, next.length).map((slot, i) => ({ slot, ...next[i] }));
}

/**
 * The whole queue in a few words, for the folded "Queue and settings" section of the Console on a phone: "1 running,
 * 2 waiting", "empty", with "(paused)" while the person paused it ("paused" alone when nothing waits or runs).
 */
export function queueSummary(jobs = [], count = 1, paused = false) {
  const lines = slotLines(jobs, count);
  const running = lines.reduce((n, l) => n + l.running.length, 0);
  const waiting = lines.reduce((n, l) => n + l.waiting.length, 0);
  const words = [running ? `${running} running` : '', waiting ? `${waiting} waiting` : ''].filter(Boolean).join(', ');
  if (paused) return words ? `${words} (paused)` : 'paused';
  return words || 'empty';
}

/** A job's name for the slot lists: its name, else its Console tab's (`tabs`: the Console's tabs), else its command. */
export const jobName = (j, tabs = []) => j?.name || (j?.tab ? tabs.find((t) => t.id === j.tab)?.name : null) || j?.command || 'a job';

/**
 * How a slot stands, in a few words for a picker or the Console's strip: "free", "running “train”, 2 waiting" (`tabs`:
 * the Console's tabs, for the names given there), or "2 waiting (queue paused)" while the person paused the queue.
 */
export function slotState(line, tabs = [], paused = false) {
  if (!line.running.length && !line.waiting.length) return 'free';
  const parts = [];
  if (line.running.length) parts.push(`running “${jobName(line.running[0], tabs)}”`);
  if (line.waiting.length) parts.push(`${line.waiting.length} waiting${paused ? ' (queue paused)' : ''}`);
  return parts.join(', ');
}

/** A slot's name: "Slot 2", or "Slot 4 (temporary)" for a temporary one. */
export const slotName = (line) => `Slot ${line.slot}${line.temporary ? ' (temporary)' : ''}`;

/**
 * The choices of a slot picker (`count`: the project's setting): [{ slot, label, temporary }], every slot there is now,
 * such as "Slot 1: running “train”, 1 waiting", "Slot 2: free" and "Slot 3 (temporary): 1 waiting".
 */
export function slotChoices(jobs = [], count = 1, tabs = [], paused = false) {
  return slotLines(jobs, count).map((l) => ({ slot: l.slot, label: `${slotName(l)}: ${slotState(l, tabs, paused)}`, temporary: l.temporary }));
}

/**
 * The number of the new temporary slot the Console's picker offers as "+ New slot", or null when it isn't offered: when
 * there can be no more, or when the project has a single slot and nothing runs or waits in the queue (a new slot would
 * then do the same as the first, as on a job's card in the chat).
 */
export function newSlotOffer(jobs = [], count = 1) {
  if (slotLines(jobs, count).length <= 1 && queueEmpty(jobs)) return null;
  return newSlotNumber(jobs, count);
}

/**
 * What adding a job to a new temporary slot (number `slot`) means, in a sentence: it starts right away (or, while the
 * queue is paused, once it is resumed), and the slot goes away once it is empty.
 */
export function newSlotWords(slot, paused = false) {
  const start = paused ? 'The queue is paused, so it starts only once you resume the queue.' : 'It starts right away, beside what runs in the other slots.';
  return `Add it to a new slot ${slot}, just for now. ${start} Other jobs can be added behind it; the slot goes away by itself once nothing runs or waits in it (or in a temporary slot after it).`;
}

/**
 * What picking slot `slot` for a new job means, in a sentence: it starts at once (free) or waits for what runs and waits
 * there; while the queue is paused (`paused`), that it waits until the person resumes it.
 */
export function slotPickWords(jobs = [], slot, paused = false) {
  if (paused) return `The queue is paused, so it waits in slot ${slot} and starts only once you resume the queue.`;
  const line = slotLines(jobs, slot).find((l) => l.slot === slot);
  if (!line || (!line.running.length && !line.waiting.length)) return `Slot ${slot} is free, so it starts right away.`;
  const before = line.running.length + line.waiting.length;
  return `It waits in slot ${slot} until the ${before === 1 ? 'job' : `${before} jobs`} before it there ${before === 1 ? 'has' : 'have'} ended, so it can use ${before === 1 ? 'its' : 'their'} results.`;
}

/** How many slots the jobs use or the setting has, whichever is more (`count`: the setting, when known). */
const slotsIn = (jobs, count) => (count ? slotLines(jobs, count).length : Math.max(1, ...jobs.filter((j) => j?.status === 'queued' || queueRunning(j)).map(slotOf)));

/**
 * How a queued job `id` stands, for its card or tab: "Waiting: 2nd in line. …" (with several slots, "Waiting in slot 2:
 * …"), or '' when it doesn't wait in the queue (`jobs`: every job the page has; `count`: the project's slots, when known).
 * While the person paused the queue (`paused`): "Waiting (queue paused): …", starting only once they resume it.
 */
export function queueWords(jobs = [], id, count = null, paused = false) {
  const place = queuePlace(jobs, id);
  if (!place) return '';
  const slot = slotOf(jobs.find((j) => j?.id === id));
  const several = slotsIn(jobs, count) > 1;
  const busy = jobs.some((j) => queueRunning(j) && slotOf(j) === slot);
  const head = several ? `Waiting in slot ${slot}` : 'Waiting';
  const where = several ? ` in slot ${slot}` : '';
  if (paused) return `${head} (queue paused): ${place === 1 ? 'next' : ordinal(place)} in line. Nothing new starts from the queue until you resume it.`;
  if (place === 1) return `${head}: next in line. ${busy ? `It starts by itself when the queued job running now${where} ends.` : 'It is about to start.'}`;
  return `${head}: ${ordinal(place)} in line. It starts by itself when the queued jobs before it${where} have ended.`;
}

/** How many commands wait in the queue, and whether one from it runs: { waiting, running }. */
export function queueCount(jobs = []) {
  return { waiting: queueOrder(jobs).length, running: jobs.some(queueRunning) };
}

/** Whether queued job `id` can move `to` ('up', 'down' or 'first') in its slot's line. */
export function canMove(jobs = [], id, to) {
  const me = jobs.find((j) => j?.id === id);
  if (me?.status !== 'queued') return false;
  const line = queueOrder(jobs, slotOf(me));
  const at = line.findIndex((j) => j.id === id);
  return to === 'down' ? at < line.length - 1 : at > 0;
}

/** Whether the queue is empty: no queued command runs or waits in it (`jobs`: every job the page has). */
export function queueEmpty(jobs = []) {
  return !jobs.some(queueRunning) && queueOrder(jobs).length === 0;
}

/**
 * The job queue's count for the top bar: "Job queue: 3 queued", or '' when nothing waits (a running one shows in the
 * Console). It says "queued", as the phone's Console button does ("1 queued": the same jobs), and "Job" so it isn't
 * taken for the task list's count of tasks still to build. While the person paused the queue (`paused`) it shows even
 * when empty, so they can see it and resume it: "Job queue paused: 3 queued", or "Job queue paused".
 */
export function queueLabel(jobs = [], paused = false) {
  const { waiting } = queueCount(jobs);
  if (paused) return waiting ? `Job queue paused: ${waiting} queued` : 'Job queue paused';
  return waiting ? `Job queue: ${waiting} queued` : '';
}

/** The one plain line under the slots' heading: what a slot is. */
export const SLOTS_LINE = 'Jobs in the same slot run one after another; different slots run side by side.';

/**
 * The slot a job's card has picked (see SlotChoice): the person's pick (`picked`: a slot there is now, or 'new' for "+
 * New slot" while one can be added), else Claude's suggestion when there is that slot, else the default (see startSlot).
 */
export function pickedSlot(jobs = [], count = 1, suggested = null, picked = null) {
  if (picked === 'new' && newSlotNumber(jobs, count)) return 'new';
  const n = Math.trunc(Number(picked));
  if (picked != null && picked !== 'new' && n >= 1 && n <= slotLines(jobs, count).length) return n;
  return startSlot(jobs, count, suggested);
}

/**
 * What a job's card says about the slot Claude suggested (`suggested`, with its reason `why`, from ```job because="…"```):
 * { missing, why }. `missing`: when there is no such slot, which slot is picked instead and why ("Claude suggested slot
 * 5, but the project has only 2 slots, so slot 2 is picked instead: it is free."). `why`: under Claude's pick, its reason
 * ("Claude's reason: it needs Job 3's results"), or, when its pick is busy while another slot is free and it gave none,
 * that it didn't say why and which slot is free. Each '' when there is nothing to say.
 */
export function suggestionWords(jobs = [], count = 1, suggested = null, why = null, paused = false) {
  const wish = Math.trunc(Number(suggested)) || null;
  if (!wish) return { missing: '', why: '' };
  const lines = slotLines(jobs, count);
  const line = lines.find((l) => l.slot === wish);
  const isFree = (l) => !l.running.length && !l.waiting.length;
  if (!line) {
    const instead = defaultSlot(jobs, count);
    const reason = isFree(lines.find((l) => l.slot === instead)) ? 'it is free' : 'it has the fewest jobs waiting';
    return { missing: `Claude suggested slot ${wish}, but the project has only ${lines.length} ${lines.length === 1 ? 'slot' : 'slots'}, so slot ${instead} is picked instead: ${reason}.`, why: '' };
  }
  const reason = String(why ?? '').trim();
  if (reason) return { missing: '', why: `Claude's reason: ${reason}` };
  const free = !isFree(line) && lines.find((l) => !l.temporary && isFree(l));
  if (!free) return { missing: '', why: '' };
  return { missing: '', why: `Claude didn't say why. Slot ${free.slot} is free and would start it ${paused ? 'as soon as you resume the queue' : 'right away'}.` };
}

/** The words of a job card's main button for slot `pick` (a number, or 'new' for a new temporary slot `next`). */
export function addWords(pick, next = null, anyway = false) {
  return `${pick === 'new' ? `Add to new slot ${next}` : `Add to slot ${pick}`}${anyway ? ' anyway' : ''}`;
}

/**
 * What "Start now" does on a job's card, in a sentence, beside adding it to a slot: it takes no slot and runs at once
 * beside everything else, so nothing waits behind it (unlike "+ New slot"); while the queue is paused (`paused`), it
 * still starts, and the jobs waiting in the slots go on waiting.
 */
export function startNowWords(paused = false) {
  if (paused) return '“Start now” runs it right away, outside the slots, while the queue stays paused: it jumps ahead, and the jobs waiting in the slots keep waiting.';
  return '“Start now” runs it right away, outside the slots: nothing can be lined up behind it, as it would in a slot.';
}

/** What picking "+ New slot" (number `slot`) on a job's card means, in one sentence under its buttons. */
export function newSlotShort(slot, paused = false) {
  return `A new slot ${slot}, just for now: it starts ${paused ? 'once you resume the queue' : 'right away'}, jobs added later can wait behind it, and the slot goes away once it is empty.`;
}
