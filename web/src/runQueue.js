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
 * Slots `lines` (see slotLines) ordered from the least busy: fewest waiting, then fewest running, then the lowest number.
 */
const leastBusy = (lines) => [...lines].sort((a, b) => a.waiting.length - b.waiting.length || a.running.length - b.running.length || a.slot - b.slot);

/**
 * The slot a new job goes to by default: the first empty one, else the one with the fewest waiting, of those the one
 * with the fewest running, and of those the lowest (see defaultSlotWhy for the words). Only the setting's slots: a
 * temporary one gets jobs only when someone picks it. (The same as defaultSlot in server/runQueue.js.)
 */
export function defaultSlot(jobs = [], count = 1) {
  const lines = slotLines(jobs, count).filter((l) => !l.temporary);
  const empty = lines.find((l) => !l.running.length && !l.waiting.length);
  if (empty) return empty.slot;
  return leastBusy(lines)[0].slot;
}

/**
 * Why defaultSlot picks the slot it does, in words that hold whatever the other slots look like: "it is free", "it has
 * the fewest jobs waiting", "it has as few jobs waiting as any, and nothing running" (a tie broken by what runs there),
 * or, when the least busy slots are alike, "it is the first of the least busy slots".
 */
export function defaultSlotWhy(jobs = [], count = 1) {
  const lines = leastBusy(slotLines(jobs, count).filter((l) => !l.temporary));
  const [best, second] = lines;
  if (!best) return '';
  if (!best.running.length && !best.waiting.length) return 'it is free';
  if (!second || best.waiting.length < second.waiting.length) return 'it has the fewest jobs waiting';
  if (best.running.length < second.running.length) {
    return `it has as few jobs waiting as any, and ${best.running.length ? 'the fewest running' : 'nothing running'}`;
  }
  return 'it is the first of the least busy slots';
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

/** The setting's slots that are free (nothing runs or waits there) while jobs wait in other slots, unless `paused`. */
const freeWhileWaiting = (lines, paused) => (paused || !lines.some((l) => l.waiting.length) ? []
  : lines.filter((l) => !l.temporary && !l.running.length && !l.waiting.length).map((l) => l.slot));

/**
 * A slot's state while the queue is paused, for its heading (see SlotHeading): "1 running, 2 waiting (queue paused)",
 * "2 waiting (queue paused)", or '' when nothing waits there (a job running there goes on, so pausing changes nothing).
 */
export function pausedSlotWords(line) {
  const waiting = line?.waiting?.length ?? 0;
  if (!waiting) return '';
  const running = line?.running?.length ?? 0;
  return `${running ? `${running} running, ` : ''}${waiting} waiting (queue paused)`;
}

/**
 * The whole queue in a few words, for the folded "Queue and settings" section of the Console on a phone: "1 running,
 * 2 waiting", "empty", with "(paused)" while the person paused it ("paused" alone when nothing waits or runs). When a
 * slot is free while jobs wait, they wait for the job before them in their own slot, so that is said: "3 running, 1
 * waiting for its slot" (see queueSummaryWhy for the whole reason).
 */
export function queueSummary(jobs = [], count = 1, paused = false) {
  const lines = slotLines(jobs, count);
  const running = lines.reduce((n, l) => n + l.running.length, 0);
  const waiting = lines.reduce((n, l) => n + l.waiting.length, 0);
  const own = freeWhileWaiting(lines, paused).length ? ` for ${waiting === 1 ? 'its' : 'their'} slot` : '';
  const words = [running ? `${running} running` : '', waiting ? `${waiting} waiting${own}` : ''].filter(Boolean).join(', ');
  if (paused) return words ? `${words} (paused)` : 'paused';
  return words || 'empty';
}

/**
 * Why jobs wait while the queue sums up as it does (queueSummary), for its hover text: paused, or, when a slot is free
 * while jobs wait, that they wait for the job before them in their own slot and never move by themselves, and which
 * free slot one could be moved to. '' when there is nothing to explain.
 */
export function queueSummaryWhy(jobs = [], count = 1, paused = false) {
  const lines = slotLines(jobs, count);
  if (!lines.some((l) => l.waiting.length)) return '';
  if (paused) return 'The queue is paused: nothing waiting starts until you resume it.';
  const free = freeWhileWaiting(lines, paused);
  if (!free.length) return 'Every slot is busy: each waiting job starts when the jobs before it in its slot have ended.';
  const from = lines.filter((l) => l.waiting.length).map((l) => l.slot);
  const named = (list) => (list.length === 1 ? `slot ${list[0]}` : `slots ${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);
  return `A job waiting in ${named(from)} waits for the job before it in its own slot to end, so it can use its results: it never moves to a free slot by itself. ${named(free).replace(/^s/, 'S')} ${free.length === 1 ? 'is' : 'are'} free: press ${free.length === 1 ? 'its chip' : 'one'} to move a waiting job there.`;
}

/**
 * What the marks on slot `line`'s chip or row mean, for its hover text: its dots (a filled one for each job running, a
 * ring for each waiting, brown while the queue is `paused`, a dashed ring when free), and, on a Console chip, the name
 * in colour while something runs, the outline and "free" when a waiting job could move there (`offer`), and the dashed
 * outline of a temporary slot.
 */
export function slotLegend(line, { paused = false, offer = false, chip = false } = {}) {
  const out = [];
  if (!line.running.length && !line.waiting.length) out.push('Dashed ring: free, nothing runs or waits here.');
  if (line.running.length) out.push(`Filled dot: a job running here${chip ? ' (the slot\'s name is in colour while one runs)' : ''}.`);
  if (line.waiting.length) out.push(`Ring: a job waiting here${paused ? ', brown while the queue is paused' : ''}.`);
  if (offer) out.push('Outlined and marked “free”: a job waiting in another slot could move here.');
  if (line.temporary) out.push(`“temporary”${chip ? ' and a dashed outline' : ''}: a slot added just for now, which goes away by itself once it is empty.`);
  return out.join(' ');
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

/**
 * What a project with a single slot has in it, for a waiting job's card, so "Add to queue" against "Start now" can be
 * chosen: "Slot busy: running “train”, 2 waiting" (`tabs`: the Console's tabs, for names). '' with several slots (the
 * card lists them) or when nothing runs or waits in the queue.
 */
export function busySlotLine(jobs = [], count = 1, tabs = [], paused = false) {
  const lines = slotLines(jobs, count);
  if (lines.length !== 1 || queueEmpty(jobs)) return '';
  return `Slot busy: ${slotState(lines[0], tabs, paused)}`;
}

/** A slot's name: "Slot 2",or "Slot 4 (temporary)" for a temporary one. */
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
 * { missing, why }. `missing`: when there is no such slot, that it doesn't exist (never renumbered to one that does),
 * which slot is picked instead and why ("Claude suggested slot 5, which doesn't exist (the project has 2 slots, and a
 * new one would be slot 3). Slot 2 is picked instead: it is free.", see defaultSlotWhy). `why`: under Claude's pick, its reason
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
    const next = newSlotNumber(jobs, count);
    const have = `the project has ${lines.length} ${lines.length === 1 ? 'slot' : 'slots'}${next ? `, and a new one would be slot ${next}` : ''}`;
    return { missing: `Claude suggested slot ${wish}, which doesn't exist (${have}). Slot ${instead} is picked instead: ${defaultSlotWhy(jobs, count)}.`, why: '' };
  }
  const reason = String(why ?? '').trim();
  if (reason) return { missing: '', why: `Claude's reason: ${reason}` };
  const free = !isFree(line) && lines.find((l) => !l.temporary && isFree(l));
  if (!free) return { missing: '', why: '' };
  return { missing: '', why: `Claude didn't say why. Slot ${free.slot} is free and would start it ${paused ? 'as soon as you resume the queue' : 'right away'}.` };
}

/**
 * What the Console's form for a job (New job, Edit and run again) says about its queue button, named as the button
 * reads (`label`: "Add to queue", "Add to slot 3", "Add to new slot 4"); with `rows` (the slots themselves are the
 * buttons) it names those instead. '' without a queue button.
 */
export function queueHint(label, { rows = false } = {}) {
  if (rows) return '“Run here” on a slot lets it wait until the jobs before it in that slot have ended, so heavy runs go one at a time.';
  if (!label) return '';
  const where = /^Add to queue/.test(label) ? 'the queued jobs before it' : 'the jobs before it in that slot';
  return `“${label}” lets it wait until ${where} have ended, so heavy runs go one at a time.`;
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

/**
 * The hover text of a "Start now" button on a job in the queue or on a job's card (the same everywhere): it runs it at once,
 * outside the queue and its slots, beside whatever a slot is running now; it takes no slot, and the queue goes on
 * (stays paused, with `paused`) without it.
 */
export function startNowTitle(paused = false) {
  return `Start it right now, outside the queue: it runs beside whatever the slots are running, takes no slot, and nothing can be lined up behind it. ${paused ? 'The queue stays paused.' : 'The queue goes on without it.'}`;
}

/**
 * When a job on a card would run while the person paused the queue, said once, for the slot picked on the card (`pick`:
 * a slot number, 'new' for a new temporary slot `next`, or 'queue' with a single slot): where it waits, behind how many
 * jobs, and that it starts only once they resume the queue (and those have ended); then what "Start now" does instead.
 */
export function pausedJobWords(jobs = [], count = 1, pick = 'queue', next = null) {
  const slot = pick === 'queue' ? 1 : pick === 'new' ? null : Math.trunc(Number(pick));
  const line = slot ? slotLines(jobs, count).find((l) => l.slot === slot) : null;
  const before = line ? line.running.length + line.waiting.length : 0;
  const where = pick === 'new' ? `a new slot ${next}` : pick === 'queue' ? 'the queue' : `slot ${slot}`;
  const after = before ? ` and the ${before === 1 ? 'job' : `${before} jobs`} before it there ${before === 1 ? 'has' : 'have'} ended` : '';
  return `Queue paused: added to ${where}, this job starts only once you resume the queue${after}. “Start now” runs it right away instead, outside the slots; the jobs waiting in the slots keep waiting.`;
}

/** What picking "+ New slot" (number `slot`) on a job's card means, in one sentence under its buttons. */
export function newSlotShort(slot, paused = false) {
  return `A new slot ${slot}, just for now: it starts ${paused ? 'once you resume the queue' : 'right away'}, jobs added later can wait behind it, and the slot goes away once it is empty.`;
}
