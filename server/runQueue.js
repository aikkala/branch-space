import fs from 'node:fs';
import path from 'node:path';
import { blankSecrets } from './secrets.js';

// The project's queue: jobs (heavy or long runs) lined up instead of run side by side. There is one per project, shared
// by the chats and the Console. It is made of slots: lines that run side by side (a project setting, 1 by default, kept in
// job-slots.json). Within a slot, jobs run one at a time in the order they were added, so a job put in the same slot as
// another waits for its results; a job never starts before the earlier ones in its slot have ended, however they ended.
// A job gets into it when the person approves a ```job block Claude wrote (it then waits in a Console job of its own),
// or picks "Add to queue" in the Console, each time into the slot they pick (by default the first empty one, else the
// one with the fewest waiting; Claude may suggest one with slot="2"). (Commands queued on a chat's card before jobs and
// commands were told apart still wait and run as before, in slot 1.) A queued command is a job (see chatJobs.js) that
// waits with status 'queued' (and `queue: true`, `slot`) until its turn; the queue is simply those jobs, in the order
// they were added (`queuedAt`). The first one of a slot starts once nothing from that slot runs; commands run straight
// away ("Run now") are not part of it and never hold it up. "Start now" takes one out of the line and runs it at once
// (it then no longer holds its slot up either); "Remove from queue" takes it out without running it; a waiting one can
// be moved to another slot (to the end of that slot's line), and when a slot is free while jobs wait in another, the
// person is offered to move the next one over (never done by itself).
//
// The person can also pause the whole queue ("Pause the queue", kept in queue-paused.json): then nothing new starts from
// it in any slot until they resume it, while what runs goes on to the end and "Start now" still lets a single job through.
//
// Temporary slots: when approving a job the person can also add it to a new slot ("+ New slot"), numbered after the last
// one (with 3 slots, slot 4), which starts it right away. Such a slot works as any other while it exists (jobs can be
// added behind it or moved into it, pausing the queue holds it too), but it isn't kept anywhere of its own: a slot above
// the setting exists only while a job runs or waits in it or in a temporary slot above it. So the rule is: a temporary
// slot goes away once it and every temporary slot above it are empty; slots are never renumbered, and a waiting job never
// changes slot by itself. It survives a restart while jobs wait in it, as the queue does. Only the person adds one:
// Claude may only name slots that exist. (Slots left above a lowered setting are temporary slots in the same way.)
//
// These are the pure parts (and the setting's file): the order, whose turn it is, a job's place in its slot, the
// default slot, what to offer, and what Claude is told.

/** Whether job `j` waits in the queue. */
export const isQueued = (j) => j?.status === 'queued';

/** Whether job `j` came through the queue and runs now (so the next one in its slot waits for it). */
export const queueRunning = (j) => !!j?.queue && j.status === 'running';

/** The most slots a project's setting can have. */
export const MAX_SLOTS = 8;

/** The most slots there can be at once, temporary ones included (a limit for the computer's sake). */
export const MAX_ALL_SLOTS = 16;

/** A slot number a job can be in (1 to MAX_ALL_SLOTS, temporary slots included), else null. */
export function cleanSlot(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isInteger(n) && n >= 1 && n <= MAX_ALL_SLOTS ? n : null;
}

/** The slot job `j` is in (1 for those from before there were slots). */
export const slotOf = (j) => {
  const n = Math.trunc(Number(j?.slot));
  return Number.isFinite(n) && n >= 1 ? n : 1;
};

/** A number of slots as the setting keeps it: a whole number from 1 to MAX_SLOTS, else null. */
export function cleanSlotCount(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isInteger(n) && n >= 1 && n <= MAX_SLOTS ? n : null;
}

/** The project's number of slots, kept in job-slots.json in its data folder (1 when never chosen). */
export function readSlotCount(dataDir) {
  try {
    return cleanSlotCount(JSON.parse(fs.readFileSync(path.join(dataDir, SLOTS_FILE), 'utf8'))?.slots) ?? 1;
  } catch {
    return 1;
  }
}

/** Keep the project's number of slots (refused, in plain words, when it isn't one); returns it. */
export function saveSlotCount(dataDir, value) {
  const n = cleanSlotCount(value);
  if (n == null) throw new Error(`The number of slots must be a whole number from 1 to ${MAX_SLOTS}`);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, SLOTS_FILE), JSON.stringify({ slots: n }, null, 2));
  return n;
}

const SLOTS_FILE = 'job-slots.json';

/**
 * Whether the person paused the project's queue ("Pause the queue"): nothing new starts from it, in any slot, until
 * they resume it; jobs already running go on to the end. Kept in queue-paused.json in the project's data folder, next to
 * the queue's own jobs, so it survives a restart (false when never paused).
 */
export function readQueuePaused(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, PAUSED_FILE), 'utf8'))?.paused === true;
  } catch {
    return false;
  }
}

/** Keep whether the project's queue is paused; returns it. */
export function saveQueuePaused(dataDir, paused) {
  const on = paused === true;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, PAUSED_FILE), JSON.stringify({ paused: on }, null, 2));
  return on;
}

const PAUSED_FILE = 'queue-paused.json';

/**
 * The jobs waiting in the queue, in the order they start: by slot, and within a slot in the order they were added (the
 * next to start first). With `slot`, only that slot's.
 */
export function queueOrder(jobs = [], slot = null) {
  return [...jobs].filter((j) => isQueued(j) && (slot == null || slotOf(j) === slot))
    .sort((a, b) => slotOf(a) - slotOf(b) || (a.queuedAt ?? 0) - (b.queuedAt ?? 0) || String(a.id).localeCompare(String(b.id)));
}

/**
 * Whether slot `slot` is busy: a job from it runs, or one of its waiting jobs is being started (`starting`: the ids of
 * the queued jobs being started right now; one the person started with "Start now" left its slot and holds nothing up).
 */
export function slotBusy(jobs = [], slot, starting = new Set()) {
  return jobs.some((j) => slotOf(j) === slot && (queueRunning(j) || (j.queue && isQueued(j) && starting.has(j.id))));
}

/**
 * The queued jobs whose turn it is now: in each slot where nothing from the queue runs or is being started, the first
 * one waiting there. So within a slot jobs run one at a time, in order, and the slots run side by side.
 */
export function queueStarts(jobs = [], starting = new Set()) {
  const out = [];
  const seen = new Set();
  for (const j of queueOrder(jobs)) {
    const slot = slotOf(j);
    if (seen.has(slot) || starting.has(j.id)) continue;
    seen.add(slot);
    if (!slotBusy(jobs, slot, starting)) out.push(j);
  }
  return out;
}

/** The first queued job whose turn it is now (see queueStarts), or null. */
export function queueNext(jobs = [], starting = new Set()) {
  return queueStarts(jobs, starting)[0] ?? null;
}

/**
 * Where queued job `id` goes when moved within its slot: `to` is 'up' or 'down' (one place) or 'first'. Returns the new
 * times to give that slot's waiting jobs, as [[id, queuedAt], …] (they keep the same set of times, so the order alone
 * changes), or [] when it can't move (not waiting, or already there).
 */
export function queueMove(jobs = [], id, to = 'up') {
  const me = jobs.find((j) => j.id === id);
  if (!isQueued(me)) return [];
  const order = queueOrder(jobs, slotOf(me));
  const at = order.findIndex((j) => j.id === id);
  const target = to === 'first' ? 0 : to === 'down' ? at + 1 : at - 1;
  if (target < 0 || target >= order.length || target === at) return [];
  const times = order.map((j) => j.queuedAt ?? 0);
  const next = [...order];
  const [moved] = next.splice(at, 1);
  next.splice(target, 0, moved);
  let prev = -Infinity;
  return next.map((j, i) => [j.id, (prev = Math.max(times[i], prev + 1))]);
}

/** Job `id`'s place in its slot's line (1: next to start there), or null when it doesn't wait in the queue. */
export function queuePlace(jobs = [], id) {
  return queueSpot(jobs, id)?.place ?? null;
}

/** Where job `id` waits: { slot, place } (place 1: next to start in that slot), or null when it doesn't wait. */
export function queueSpot(jobs = [], id) {
  const me = jobs.find((j) => j.id === id);
  if (!isQueued(me)) return null;
  const slot = slotOf(me);
  return { slot, place: queueOrder(jobs, slot).findIndex((j) => j.id === id) + 1 };
}

/**
 * The slots there are now: those the setting has (`count`), and the temporary ones above it (see the top of this file):
 * every slot up to the highest one a job runs or waits in. Each is { slot, running: [jobs], waiting: [jobs in order],
 * temporary: above the setting }.
 */
export function slotLines(jobs = [], count = 1) {
  const n = cleanSlotCount(count) ?? 1;
  const top = Math.max(n, ...jobs.filter((j) => isQueued(j) || queueRunning(j)).map(slotOf));
  return Array.from({ length: top }, (_, i) => {
    const slot = i + 1;
    return { slot, running: jobs.filter((j) => queueRunning(j) && slotOf(j) === slot), waiting: queueOrder(jobs, slot), temporary: slot > n };
  });
}

/** How many slots there are now, temporary ones included (see slotLines). */
export const slotTotal = (jobs = [], count = 1) => slotLines(jobs, count).length;

/**
 * The number a new temporary slot gets ("+ New slot"): the one after the last slot there is now, or null when there
 * are MAX_ALL_SLOTS already.
 */
export function newSlotNumber(jobs = [], count = 1) {
  const next = slotTotal(jobs, count) + 1;
  return next <= MAX_ALL_SLOTS ? next : null;
}

/**
 * Slots `lines` (see slotLines) ordered from the least busy: fewest waiting, then fewest running, then the lowest number.
 */
const leastBusy = (lines) => [...lines].sort((a, b) => a.waiting.length - b.waiting.length || a.running.length - b.running.length || a.slot - b.slot);

/**
 * The slot a new job goes to unless the person (or Claude) picks one: the first empty slot (nothing runs or waits
 * there); when all are busy, the one with the fewest waiting, of those the one with the fewest running (nothing runs in
 * a slot whose jobs wait only for a paused queue), and of those the lowest. Only the setting's slots: a temporary one
 * gets jobs only when someone picks it. (The same as defaultSlot in web/src/runQueue.js.)
 */
export function defaultSlot(jobs = [], count = 1) {
  const lines = slotLines(jobs, count).filter((l) => !l.temporary);
  const empty = lines.find((l) => !l.running.length && !l.waiting.length);
  if (empty) return empty.slot;
  return leastBusy(lines)[0].slot;
}

/**
 * The slot job `asked` goes to: `asked` when it is a slot there is now (temporary ones too), else the default (see
 * defaultSlot). Never a new slot: that only the person adds (see newSlotNumber).
 */
export function pickSlot(jobs = [], count = 1, asked = null) {
  const n = cleanSlot(asked);
  return n != null && n <= slotTotal(jobs, count) ? n : defaultSlot(jobs, count);
}

/**
 * What to offer the person when a slot is free while jobs wait in another slot behind a job running there: for each free
 * slot, the job that has waited longest at the front of another slot's line, to move over ({ slot: the free one, job,
 * from: its slot now, behind: the job running in its slot }). Never done by itself: the person decides, as moving it
 * means it no longer waits for what runs in its slot now. Each waiting job is offered for one free slot at most. Only
 * the setting's slots are offered (a free temporary slot is about to go away).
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
 * Where a waiting job stands, in words for Claude and the person: "slot 2, 1st waiting" when the project has several
 * slots (`slots`), else "1st in line" as before there were slots.
 */
export function spotWords({ slot = 1, place = 1 } = {}, slots = 1) {
  return slots > 1 || slot > 1 ? `slot ${slot}, ${ordinal(place)} waiting` : `${ordinal(place)} in line`;
}

/** A place in a line in words: "1st", "2nd", "3rd", "11th", "22nd". */
export function ordinal(n) {
  const k = Math.abs(Math.trunc(Number(n) || 0));
  const tens = k % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[k % 10] ?? 'th';
  return `${k}${suffix}`;
}

/** Where a queued job came from, for Claude: its Console tab, or the chat it was approved in. */
function fromWhere(j, tabN = null) {
  if (j.tab) return tabN ? `Job ${tabN} in the Console` : 'the Console';
  const branch = j.chat?.branch ?? j.branch;
  return branch ? `the chat about \`${branch}\`` : 'a chat';
}

/** How long something took, in words for Claude ("3 min"). */
const took = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};

/**
 * What Claude is told when the person paused the queue (see readQueuePaused): nothing new starts, so a job it suggests
 * waits until they resume it, and only the person can do that.
 */
const PAUSED_NOTE = '\nThe person has PAUSED the queue: nothing new starts from it, in any slot, until they press "Resume the queue" in the Console (jobs already running go on to the end, and "Start now" still starts a single waiting job at once). So a job you suggest now, once approved, waits in its slot and does not start until they resume the queue: tell them so when you suggest one. Only the person can pause or resume the queue; you cannot.';

/**
 * What Claude is told when there are temporary slots (see slotLines): what they are, that it may name them while they
 * exist, and that it can't add one.
 */
const TEMPORARY_NOTE = 'A slot marked (temporary) is one the person added for now, above the project\'s usual number of slots: it works like the others while it is there (you may suggest it for a job or move a waiting job to it), and goes away by itself once it and the temporary slots above it are empty. Only the person can add a slot, when approving a job: you cannot, so only ever name a slot listed here.';

/**
 * What Claude is told with each message about the project's queue (`jobs`: every job of the project; `tabN(tabId)`: a
 * Console tab's number; `slots`: the project's number of slots; `paused`: the person paused it), so it can say how far it
 * is and suggest a slot: with one slot, what from the queue runs now and what waits, in order (as before there were
 * slots; '' when nothing is in it and it isn't paused); with several, each slot with what runs and what waits there, in
 * order, also the free ones, temporary ones marked so (with what they are, and that only the person adds one). Each job
 * says where it came from. When paused, it says so (also when the queue is empty).
 */
export function queueNote(jobs = [], { now = Date.now(), tabN = () => null, slots = 1, paused = false } = {}) {
  const lines = slotLines(jobs, slots);
  const pausedNote = paused ? PAUSED_NOTE : '';
  const cmd = (j) => `\`${blankSecrets(j.command)}\``;
  const runningWords = (j) => `${cmd(j)} (for ${took(now - (j.startedAt ?? now))}, from ${fromWhere(j, tabN(j.tab))})`;
  const waitingWords = (j) => `${cmd(j)} (from ${fromWhere(j, tabN(j.tab))}, added at ${clock(j.queuedAt ?? now)})`;
  if (lines.length === 1) {
    const [{ running, waiting }] = lines;
    if (!running.length && !waiting.length) return paused ? `\n\nThe project's queue (jobs the person lines up to run one at a time, shared by every chat and the Console) is empty.${pausedNote}` : '';
    const out = [
      '\n\nThe project\'s queue (jobs the person lined up to run one at a time, shared by every chat and the Console:',
      'each starts by itself when the one before it has ended, whether that went well or not; commands and jobs started',
      'straight away are not part of it):',
    ];
    if (running.length) for (const j of running) out.push(`\n- Running now: ${runningWords(j)}`);
    else out.push('\n- Nothing from it runs right now.');
    if (waiting.length) {
      out.push(`\n- Waiting, ${waiting.length} in line:`);
      waiting.forEach((j, i) => out.push(`\n  ${i + 1}. ${waitingWords(j)}`));
    } else out.push('\n- Nothing else waits in it.');
    out.push('\nThe person can start a waiting one at once ("Start now") or take it out of the queue in the Console; when they ask you to, you can ask to take one off with a job block naming its place (queue 1 for the first).');
    return out.join(' ').replace(/ \n/g, '\n') + pausedNote;
  }
  const out = [
    `\n\nThe project's job slots (${lines.length} lines that run side by side, shared by every chat and the Console: within a`,
    'slot, jobs run one at a time in order, each starting by itself when the one before it in that slot has ended, whether',
    'that went well or not, so a job put in the same slot as another waits for its results; commands and jobs started',
    'straight away are not part of them):',
  ];
  for (const l of lines) {
    const head = `\n- Slot ${l.slot}${l.temporary ? ' (temporary)' : ''}:`;
    if (!l.running.length && !l.waiting.length) {
      out.push(`${head} free.`);
      continue;
    }
    out.push(head);
    if (l.running.length) for (const j of l.running) out.push(`\n  Running now: ${runningWords(j)}`);
    else out.push('\n  Nothing runs in it right now.');
    l.waiting.forEach((j, i) => out.push(`\n  ${ordinal(i + 1)} waiting: ${waitingWords(j)}`));
  }
  out.push('\nThe person can start a waiting one at once ("Start now"), move it to another slot or up, down or to the front of its line, or take it out in the Console; when they ask you to, you can ask to take one off, to move it to another slot, or to move it up, down or to the front, with a job block naming it by its slot and place (slot 2, 1st waiting).');
  if (lines.some((l) => l.temporary)) out.push(`\n${TEMPORARY_NOTE}`);
  return out.join(' ').replace(/ \n/g, '\n') + pausedNote;
}

/** A time of day for Claude ("14:05"). */
const clock = (t) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
