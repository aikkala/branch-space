import { blankSecrets } from './secrets.js';

// The project's queue: jobs (heavy or long runs) that run one at a time instead of side by side. There is one per
// project, shared by the chats and the Console. A job gets into it when the person approves a ```job block Claude wrote
// (it then waits in a Console job of its own), or picks "Add to queue" in the Console. (Commands queued on a chat's card
// before jobs and commands were told apart still wait and run as before.) A queued command is a
// job (see chatJobs.js) that waits with status 'queued' (and `queue: true`) until its turn; the queue is simply those
// jobs, in the order they were added (`queuedAt`). The first one starts once no other command from the queue is running;
// commands run straight away ("Run now") are not part of it and never hold it up. A queued command that fails or is
// stopped still lets the next one start. "Start now" takes one out of the line and runs it at once (it then no longer
// holds the queue up either); "Remove from queue" takes it out without running it.
//
// These are the pure parts: the order, whose turn it is, a command's place in the line, and what Claude is told.

/** Whether job `j` waits in the queue. */
export const isQueued = (j) => j?.status === 'queued';

/** Whether job `j` came through the queue and runs now (so the next one waits for it). */
export const queueRunning = (j) => !!j?.queue && j.status === 'running';

/** The jobs waiting in the queue, in the order they were added (the next one to start first). */
export function queueOrder(jobs = []) {
  return [...jobs].filter(isQueued).sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0) || String(a.id).localeCompare(String(b.id)));
}

/**
 * The queued job whose turn it is now, or null: none while a command from the queue still runs, or is being started
 * (`starting`: the ids of the queued jobs being started right now, a Set; one the person started with "Start now" no
 * longer counts as from the queue, so it holds nothing up).
 */
export function queueNext(jobs = [], starting = new Set()) {
  if (jobs.some((j) => queueRunning(j) || (j.queue && isQueued(j) && starting.has(j.id)))) return null;
  return queueOrder(jobs).find((j) => !starting.has(j.id)) ?? null;
}

/**
 * Where queued job `id` goes when moved: `to` is 'up' or 'down' (one place) or 'first'. Returns the new times to give
 * the waiting jobs, as [[id, queuedAt], …] (they keep the same set of times, so the order alone changes), or [] when it
 * can't move (not waiting, or already there).
 */
export function queueMove(jobs = [], id, to = 'up') {
  const order = queueOrder(jobs);
  const at = order.findIndex((j) => j.id === id);
  if (at < 0) return [];
  const target = to === 'first' ? 0 : to === 'down' ? at + 1 : at - 1;
  if (target < 0 || target >= order.length || target === at) return [];
  const times = order.map((j) => j.queuedAt ?? 0);
  const next = [...order];
  const [moved] = next.splice(at, 1);
  next.splice(target, 0, moved);
  let prev = -Infinity;
  return next.map((j, i) => [j.id, (prev = Math.max(times[i], prev + 1))]);
}

/** Job `id`'s place in the queue (1: next to start), or null when it doesn't wait there. */
export function queuePlace(jobs = [], id) {
  const at = queueOrder(jobs).findIndex((j) => j.id === id);
  return at < 0 ? null : at + 1;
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
 * What Claude is told with each message about the project's queue (`jobs`: every job of the project; `tabN(tabId)`: a
 * Console tab's number), so it can say how far it is: what from the queue runs now, and what waits, in order, each with
 * where it came from. '' when nothing is in the queue.
 */
export function queueNote(jobs = [], { now = Date.now(), tabN = () => null } = {}) {
  const running = jobs.filter(queueRunning);
  const waiting = queueOrder(jobs);
  if (!running.length && !waiting.length) return '';
  const cmd = (j) => `\`${blankSecrets(j.command)}\``;
  const lines = [
    '\n\nThe project\'s queue (jobs the person lined up to run one at a time, shared by every chat and the Console:',
    'each starts by itself when the one before it has ended, whether that went well or not; commands and jobs started',
    'straight away are not part of it):',
  ];
  if (running.length) {
    for (const j of running) lines.push(`\n- Running now: ${cmd(j)} (for ${took(now - (j.startedAt ?? now))}, from ${fromWhere(j, tabN(j.tab))})`);
  } else lines.push('\n- Nothing from it runs right now.');
  if (waiting.length) {
    lines.push(`\n- Waiting, ${waiting.length} in line:`);
    waiting.forEach((j, i) => lines.push(`\n  ${i + 1}. ${cmd(j)} (from ${fromWhere(j, tabN(j.tab))}, added at ${clock(j.queuedAt ?? now)})`));
  } else lines.push('\n- Nothing else waits in it.');
  lines.push('\nThe person can start a waiting one at once ("Start now") or take it out of the queue in the Console; when they ask you to, you can ask to take one off with a job block naming its place (queue 1 for the first).');
  return lines.join(' ').replace(/ \n/g, '\n');
}

/** A time of day for Claude ("14:05"). */
const clock = (t) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
