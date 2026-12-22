// Claude in the chat can ask to stop a command or job, close or remove a finished job in the Console, take a job off the
// project's queue, move a waiting one to another slot or up, down or to the front of its own slot's line, but never does any of it itself: it writes a ```job block in its reply (one per block), the app finds the
// job it names, shows the person a card saying exactly which job that is (its name, command, branch, where it belongs
// and whether it runs), and acts only once the person approves it (see Chats.approveJobAction in chat.js). Claude hears
// how it went with the person's next message.
//
//   ```job stop            (as the Stop button: Ctrl+C, letting it finish up)
//   Job 3
//   ```
//
//   ```job move to slot 2  (as "Move to another slot": to the end of slot 2's line)
//   slot 1, 2nd waiting
//   ```
//
//   ```job move up         (as the Console's buttons: one place up in its own slot's line; also `move down` and
//   slot 1, 3rd waiting     `move to front`, which puts it first in line there)
//   ```
//
// (A ```job block without one of these words on its first line is a command to run as a job instead, see anyJobBlock in
// chatRuns.js.) The target is named the way Claude is told about it (see jobsNote in chatJobs.js, consoleNote in
// consoleTabs.js and queueNote in runQueue.js): "Command 2" (a command on its card in this chat), "Job 3" (a job in the
// Console; "Tab 3" still means the same, as it once was called), "slot 2, 1st waiting" (the first one waiting in slot 2
// of the queue; "queue 1" is the first one waiting in slot 1, as before there were slots), or its name. A name that matches nothing, or more than one job, is never guessed: the card says
// so and Claude is told, so it can ask the person.
//
// These are the pure parts: reading the block, finding its job, what stands in the way, and what Claude is told.

import { slotOf, spotWords } from './runQueue.js';

/** What a ```job block can ask for. */
export const ACTIONS = ['stop', 'close', 'remove', 'unqueue', 'move', 'reorder'];

/** The ways a waiting job can move within its slot's line, as the Console's buttons do. */
export const DIRECTIONS = ['up', 'down', 'first'];

// Other words Claude may use for them.
const ALIASES = { stop: 'stop', interrupt: 'stop', close: 'close', remove: 'remove', delete: 'remove', unqueue: 'unqueue', dequeue: 'unqueue', move: 'move', reorder: 'reorder' };

// The words Claude may use for where in its slot's line a job goes.
const DIRECTION_WORDS = { up: 'up', earlier: 'up', down: 'down', later: 'down', first: 'first', front: 'first', top: 'first' };
const DIRECTION_ALT = 'up|down|earlier|later|first|front|top';

// A slot number as Claude writes it: "2", "#2", "slot 2", "\"2\"".
const SLOT_N = String.raw`["']?\s*(?:slot\s*)?#?\s*(\d{1,3})\b`;

/**
 * The slot a move block asks for (`info`: its first line; `lines`: its body's lines, the first naming the job), as
 * { to, want }: from "to slot 2" (or to=2, slot=2) on the first line, a later line "to slot 2", or the end of the
 * target's own line ("slot 1, 2nd waiting to slot 2", "… -> slot 2"), which `want` is then without. `to` is null when it
 * says none.
 */
function moveTo(info, lines) {
  const plain = String(info ?? '').replace(/\b(?:name|target|job|tab)\s*=\s*(?:"[^"]*"|'[^']*'|\S+)/gi, ' ');
  const head = new RegExp(String.raw`\b(?:to(?:[-_]?slot)?|slot)\s*[=:]?\s*${SLOT_N}`, 'i').exec(plain);
  const first = lines[0] ?? '';
  const tail = new RegExp(String.raw`^(.*?\S)\s*(?:->|→|=>|\bto\b|\binto\b)\s*${SLOT_N}\s*\.?\s*$`, 'i').exec(first);
  const later = lines.slice(1).map((l) => new RegExp(String.raw`^(?:to|into)\s*[=:]?\s*${SLOT_N}\s*\.?\s*$`, 'i').exec(l)).find(Boolean);
  const n = Number(tail?.[2] ?? later?.[1] ?? head?.[1]);
  return { to: Number.isInteger(n) && n >= 1 ? n : null, want: tail ? tail[1] : first };
}

/**
 * Where in its own slot's line a reorder block moves the job (see DIRECTIONS), as { dir, want }: from "up", "down", "to
 * front" and so on on the first line ("move up", "move-to-front"), a later line saying only that ("up", "to the front"),
 * or the end of the line naming the job ("slot 1, 3rd waiting to the front", "… -> up"), which `want` is then without.
 * `dir` is null when it says none.
 */
function reorderTo(info, lines) {
  const plain = String(info ?? '').replace(/\b(?:name|target|job|tab)\s*=\s*(?:"[^"]*"|'[^']*'|\S+)/gi, ' ').toLowerCase();
  const head = plain.split(/[\s,_-]+/).map((w) => DIRECTION_WORDS[w]).find(Boolean);
  const first = lines[0] ?? '';
  const phrase = String.raw`(?:(?:to|go|move)\s+)?(?:the\s+)?(${DIRECTION_ALT})(?:\s+(?:of|in)\s+(?:its|the)\s+(?:slot|line)(?:'s\s+line)?)?`;
  const tail = new RegExp(String.raw`^(.*?\S)\s*(?:->|→|=>|,|\bto\b)\s*(?:the\s+)?(${DIRECTION_ALT})(?:\s+(?:of|in)\s+(?:its|the)\s+(?:slot|line)(?:'s\s+line)?)?\s*\.?\s*$`, 'i').exec(first);
  const later = lines.slice(1).map((l) => new RegExp(String.raw`^${phrase}\s*\.?\s*$`, 'i').exec(l)).find(Boolean);
  const word = (tail?.[2] ?? later?.[1] ?? '').toLowerCase();
  return { dir: DIRECTION_WORDS[word] ?? head ?? null, want: tail ? tail[1] : first };
}

/** The longest target a block may name. */
const MAX_TARGET = 200;

/**
 * A ```job block Claude wrote, read into { action, force, want }: what to do (see ACTIONS, from the block's first
 * line), whether a stop is a force stop (```job stop force```; only for stop), and the job it names (`want`, its body's
 * first line, or name="…" on the first line). A move also has `to`: the slot to move it to (see moveTo; null when the
 * block says none, so the card can say so); a reorder has `dir` instead: up, down or first in its own slot's line (see
 * reorderTo; null when the block says none). Null when it says no action or names nothing (it then stays in the reply).
 */
export function jobActionBlock({ info, body }) {
  const words = String(info ?? '').replace(/"[^"]*"|'[^']*'/g, ' ').toLowerCase().split(/[\s,]+/).filter(Boolean);
  let action = null;
  for (const w of words) {
    if (w === 'force-stop' || w === 'force_stop') action ??= 'stop';
    else if (/^(off-queue|take-off-queue)$/.test(w)) action ??= 'unqueue';
    else if (/^(move-to-slot|move_to_slot|move-slot|move_slot|move-to)$/.test(w)) action ??= 'move';
    else if (Object.hasOwn(ALIASES, w)) action ??= ALIASES[w];
  }
  // "move-up", "move-to-front": one word with the direction in it.
  if (!action) {
    const parts = words.flatMap((w) => w.split(/[-_]+/));
    if (parts.some((w) => w === 'move' || w === 'reorder') && parts.some((w) => Object.hasOwn(DIRECTION_WORDS, w))) action = 'reorder';
  }
  if (!action) return null;
  const force = action === 'stop' && words.some((w) => w === 'force' || w === 'force-stop' || w === 'force_stop' || w === '--force');
  const named = /\b(?:name|target|job|tab)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(String(info ?? ''));
  const lines = String(body ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  let move = action === 'move' ? moveTo(info, lines) : null;
  // A move that names no slot but says up, down or to the front is a move within its own slot's line.
  let order = action === 'reorder' || (move && !move.to) ? reorderTo(info, lines) : null;
  if (move && !move.to && order?.dir) {
    action = 'reorder';
    move = null;
  } else order = action === 'reorder' ? order : null;
  const line = move ? move.want : order ? order.want : lines[0] ?? '';
  const want = (line || (named?.[1] ?? named?.[2] ?? named?.[3] ?? '')).replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  if (!want || want.length > MAX_TARGET) return null;
  if (order) return { action, force, want, dir: order.dir };
  return move ? { action, force, want, to: move.to } : { action, force, want };
}

/** The block names Claude asks with, and how each is read (see takeBlocks in chatBlocks.js). */
export const JOB_ACTION_BLOCKS = { job: jobActionBlock };

/** Text compared the same way each time: spaces tidied, case ignored, quotes and a leading "$ " left out. */
const norm = (s) => String(s ?? '').replace(/^\s*\$\s+/, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Quotes or backticks around the whole of `s`, taken off. */
const unquote = (s) => {
  const t = String(s ?? '').trim();
  const m = /^(["'`“”‘’])(.*)(["'`“”‘’])$/.exec(t);
  return m ? m[2].trim() : t;
};

/**
 * What a block's target says (`want`): a number Claude was told ({ kind: 'command' | 'tab', n }), as in "Command 2" (a
 * command in the chat) or "Job 3 \"server\"" (a job in the Console, also "Tab 3"); a place in the queue ({ kind:
 * 'queue', slot, n }), as in "slot 2, 1st waiting" (or "queue 1": slot 1, as before there were slots); or else a name
 * ({ name }), which may also be the command itself.
 */
export function targetWords(want) {
  const text = unquote(want);
  // "slot 2, 1st waiting", "slot 2 waiting 1", "slot 2 #1", "slot 2: 1" (the place in that slot's line).
  const s = /^slot\s*#?\s*(\d+)\s*[,:;-]?\s*(?:(?:place|number|no\.?)\s*)?(?:#?\s*(\d+)(?:st|nd|rd|th)?(?:\s+(?:waiting|in\s+line|place))?|(?:waiting|in\s+line|place)\s*#?\s*(\d+))\b/i.exec(text);
  if (s) return { kind: 'queue', slot: Number(s[1]), n: Number(s[2] ?? s[3]) };
  // "slot 2, next" or "slot 2, next waiting": its first waiting one.
  const next = /^slot\s*#?\s*(\d+)\s*[,:;-]?\s*(?:the\s+)?next(?:\s+(?:waiting|in\s+line))?\s*$/i.exec(text);
  if (next) return { kind: 'queue', slot: Number(next[1]), n: 1 };
  const m = /^(command|cmd|job|console\s+job|tab|console\s+tab|queue)\s*#?\s*(\d+)\b/i.exec(text);
  if (m) {
    const word = m[1].toLowerCase();
    if (word === 'queue') return { kind: 'queue', slot: 1, n: Number(m[2]) };
    return { kind: /^(command|cmd)$/.test(word) ? 'command' : 'tab', n: Number(m[2]) };
  }
  const named = /^name\s*=\s*(.*)$/i.exec(text);
  return { name: unquote(named ? named[1] : text) };
}

/**
 * The job a block's target means, described for its card and for Claude: { kind ('command': one on its card in this
 * chat, 'tab': a job in the Console, 'queue': one waiting in the queue), n (its number as Claude was told it), jobId, tabId, tabN, name,
 * command, branch (the branch it runs on), chatBranch (the chat it came from, if any), status (of the job, or of the
 * tab's newest run), stopping, closed (a closed tab), kept (a Console tab the person chose to keep: not one Claude
 * started there), made (a tab of files Claude made, not a command), busy (a tab with a run going or waiting), place
 * and slot (where it waits in the queue: its place in that slot's line), line (how many wait in that slot's line), slots
 * (how many slots the project has) }.
 */
export function describeTarget({ kind, n, job = null, tab = null, place = null, slot = null, line = null, slots = 1 }) {
  const j = job ?? null;
  const status = j?.status ?? (tab?.made ? (tab.busy ? 'running' : 'done') : null);
  return {
    kind,
    n,
    jobId: j?.id ?? null,
    tabId: tab?.id ?? j?.tab ?? null,
    tabN: tab?.n ?? null,
    name: tab?.name ?? j?.name ?? null,
    command: j?.command ?? null,
    branch: j?.branch ?? null,
    chatBranch: j?.chat?.branch ?? tab?.from?.branch ?? null,
    status,
    stopping: !!j?.stopping,
    closed: !!tab?.closed,
    kept: !!tab && !tab.byClaude && !tab.made,
    made: !!tab?.made,
    busy: tab ? !!tab.busy || ['running', 'queued'].includes(status) : ['running', 'queued'].includes(status),
    place: place ?? null,
    slot: place ? slot ?? j?.slot ?? 1 : null,
    line: place ? line ?? null : null,
    slots,
  };
}

/** A place in the queue as Claude is told it: "queue 2" with one slot, "slot 2, 1st waiting" with several. */
const queueLabel = (t) => ((t.slots ?? 1) > 1 || (t.slot ?? 1) > 1 ? spotWords({ slot: t.slot ?? 1, place: t.n }, t.slots ?? 1) : `queue ${t.n}`);

/** How Claude is told a target: "Job 3 (named \"server\") `npm run dev`" (a Console job), "Command 2 `npm test`". */
export function targetLabel(t) {
  const what = t.kind === 'command' ? `Command ${t.n}` : t.kind === 'tab' ? `Job ${t.n}` : queueLabel(t);
  return `${what}${t.name ? ` (named "${t.name}")` : ''}${t.command ? ` \`${t.command}\`` : ''}`;
}

/**
 * Find the job `want` (a block's target, see targetWords) means for `action`, among `jobs` (this chat's commands, oldest
 * first: the views jobsNote was given, each with its number `n`, else counted from 1 in order, so "Command 2" is the
 * second), `tabs` (the Console's tabs, each { id, n, name, closed,
 * made, byClaude, busy, from, latest: its newest run's job view }) and `queue` (the jobs waiting in the queue, in order,
 * each with its slot; `slots`: how many slots the project has).
 * Never guesses: returns { target } (see describeTarget) for exactly one, else { why } in plain words, with the
 * candidates (`matches`, as Claude is told them) when there were several.
 */
export function findTarget(want, { action = 'stop', jobs = [], tabs = [], queue = [], slots = 1 } = {}) {
  const asked = targetWords(want);
  const tabOf = (j) => (j?.tab ? tabs.find((t) => t.id === j.tab) ?? null : null);
  const inSlot = (s) => queue.filter((q) => slotOf(q) === s);
  const queued = (j) => {
    const q = queue.find((x) => x.id === j?.id);
    if (!q) return null;
    return inSlot(slotOf(q)).indexOf(q) + 1;
  };
  const describe = (o) => {
    const slot = o.place ? slotOf(queue.find((q) => q.id === o.job?.id) ?? o.job) : null;
    return describeTarget({ ...o, slots, slot, line: slot ? inSlot(slot).length : null });
  };
  const numberOf = (j, i) => j.n ?? i + 1;
  if (asked.kind === 'command') {
    const j = jobs.find((x, i) => numberOf(x, i) === asked.n);
    const have = jobs.map(numberOf);
    if (!j) return { why: `There is no Command ${asked.n} in this chat (${have.length ? `it has ${have.length === 1 ? `Command ${have[0]}` : `Commands ${have.slice(0, -1).join(', ')} and ${have.at(-1)}`}` : 'it has no commands'}).` };
    return { target: describe({ kind: 'command', n: asked.n, job: j, place: queued(j) }) };
  }
  if (asked.kind === 'tab') {
    const t = tabs.find((x) => x.n === asked.n);
    if (!t) return { why: `There is no Job ${asked.n} in the Console.` };
    return { target: describe({ kind: 'tab', n: t.n, job: t.latest, tab: t, place: queued(t.latest) }) };
  }
  if (asked.kind === 'queue') {
    const line = inSlot(asked.slot);
    const j = line[asked.n - 1];
    const where = slots > 1 || asked.slot > 1 ? `in slot ${asked.slot}` : 'in the queue';
    if (!j) return { why: `Nothing is waiting at place ${asked.n} ${where} (${line.length ? `${line.length} ${line.length === 1 ? 'job waits' : 'jobs wait'} there` : asked.slot > slots ? `the project has ${slots === 1 ? '1 slot' : `${slots} slots`}` : 'nothing waits there'}).` };
    return { target: describe({ kind: 'queue', n: asked.n, job: j, tab: tabOf(j), place: asked.n }) };
  }
  // By name: this chat's jobs, the Console's tabs (closed ones only to remove them) and what waits in the queue.
  const pool = [];
  jobs.forEach((j, i) => pool.push({ name: j.name, command: j.command, target: () => describe({ kind: 'command', n: numberOf(j, i), job: j, place: queued(j) }), jobId: j.id }));
  for (const t of tabs) {
    if (t.closed && action !== 'remove') continue;
    pool.push({ name: t.name ?? t.latest?.name, command: t.latest?.command, target: () => describe({ kind: 'tab', n: t.n, job: t.latest, tab: t, place: queued(t.latest) }), jobId: t.latest?.id ?? null, tabId: t.id });
  }
  queue.forEach((j) => {
    if (pool.some((p) => p.jobId && p.jobId === j.id) || (j.tab && pool.some((p) => p.tabId === j.tab))) return;
    pool.push({ name: j.name, command: j.command, target: () => describe({ kind: 'queue', n: queued(j), job: j, tab: tabOf(j), place: queued(j) }), jobId: j.id });
  });
  const want1 = norm(asked.name);
  if (!want1) return { why: 'It doesn\'t say which job.' };
  let found = pool.filter((p) => p.name && norm(p.name) === want1);
  if (!found.length) found = pool.filter((p) => p.command && norm(p.command) === want1);
  if (found.length === 1) return { target: found[0].target() };
  if (!found.length) return { why: `No command or job is called "${asked.name}".` };
  const matches = found.map((p) => targetLabel(p.target()));
  return { why: `"${asked.name}" could be any of ${found.length}: ${matches.join(', ')}.`, matches };
}

/**
 * What stands in the way of doing `action` (with `force`; for a move, `to`: the slot to move it to, and `slots`: how
 * many the project has now, else as the target was told; for a reorder, `dir`: up, down or first) to target `t` right now, in plain words for the person (and
 * Claude), or null when nothing does. Checked when the card is shown and again when the person approves it.
 */
export function actionProblem(action, t, { force = false, to = null, dir = null, slots = null } = {}) {
  if (!t) return 'That job isn\'t there any more.';
  const queuedNow = t.status === 'queued';
  if (action === 'stop') {
    if (t.made) return 'This is files Claude is making, not a command. Stop it from the Console instead.';
    if (queuedNow) return 'It hasn\'t started yet: it is waiting in the queue. Take it off the queue instead.';
    if (t.status !== 'running') return 'It isn\'t running: it has already ended.';
    if (t.stopping && !force) return 'It has already been asked to stop and is finishing up.';
    return null;
  }
  if (action === 'close' || action === 'remove') {
    if (!t.tabId) return 'It is a command: its card stays in the chat. Only jobs in the Console can be closed or removed.';
    if (action === 'close' && t.closed) return 'This job is closed already.';
    if (action === 'remove' && t.made) return 'This holds files Claude made. Remove it yourself in the Console, so you are asked what to do with the files.';
    if (queuedNow) return 'It is waiting in the queue. It must be taken off the queue first.';
    if (t.busy || t.status === 'running') return 'It is still running. It must be stopped first.';
    return null;
  }
  if (action === 'unqueue') {
    if (queuedNow) return null;
    if (t.status === 'running') return 'It has already started, so it is no longer waiting in the queue. Stop it instead.';
    return 'It isn\'t waiting in the queue.';
  }
  if (action === 'move') {
    if (!queuedNow) return t.status === 'running' ? 'It has already started, so it can\'t be moved to another slot any more.' : 'It isn\'t waiting in the queue, so there is nothing to move.';
    const count = slots ?? t.slots ?? 1;
    if (!to) return 'It doesn\'t say which slot to move it to.';
    if (to > count) return `There is no slot ${to}: the project has ${count === 1 ? '1 slot' : `${count} slots`}. More can be added in Settings → Project → Job slots.`;
    if (to === (t.slot ?? 1)) return `It is in slot ${to} already.`;
    return null;
  }
  if (action === 'reorder') {
    if (!queuedNow) return t.status === 'running' ? 'It has already started, so it can\'t be moved in the line any more.' : 'It isn\'t waiting in the queue, so there is nothing to move.';
    if (!DIRECTIONS.includes(dir)) return 'It doesn\'t say where to move it: up, down or to the front of its line.';
    if (dir !== 'down' && t.place === 1) return 'It is first in line already.';
    if (dir === 'down' && t.line && t.place >= t.line) return 'It is last in line already.';
    return null;
  }
  return 'Branch Space doesn\'t know how to do that.';
}

/**
 * Request `m` ({ action, force, to }) done to `what`, in words for Claude: "stop Job 3", "force stop Job 3", "take queue 1
 * off the queue", "move slot 1, 2nd waiting to slot 2", …
 */
const asked = ({ action, force = false, to = null, dir = null }, what) => {
  if (action === 'stop') return `${force ? 'force stop' : 'stop'} ${what}`;
  if (action === 'unqueue') return `take ${what} off the queue`;
  if (action === 'move') return `move ${what} to ${to ? `slot ${to}` : 'another slot'}`;
  if (action === 'reorder') return `move ${what} ${dirWords(dir)}`;
  return `${action} ${what}`;
};

/** Where in its line a reorder puts a job, in words: "up one place", "down one place", "to the front of its line". */
const dirWords = (dir) => ({ up: 'up one place', down: 'down one place', first: 'to the front of its line' }[dir] ?? 'in its line');

/**
 * What Claude is told, with the person's next message, about the ```job blocks it wrote that it hasn't heard about
 * (`messages`: their chat messages): done, declined, not possible, or not shown at all because the name matched
 * nothing or several jobs, so it can ask the person which one. '' for none.
 */
export function jobActionReport(messages = []) {
  return messages
    .map((m) => {
      const what = m.target ? targetLabel(m.target) : `"${unquote(m.want)}"`;
      if (m.status === 'unclear') {
        return `Your request to ${asked(m, `"${unquote(m.want)}"`)} was not shown to the person to approve: ${m.why} Ask the person which one they mean, then name it by its number (Command N, Job N, or its place in the queue as you are told it).`;
      }
      if (m.status === 'skipped') return `The person chose not to ${asked(m, what)}${m.note ? ` (${m.note})` : ''}.`;
      if (m.status === 'failed') return `You asked to ${asked(m, what)}, but it couldn't be done: ${m.error ?? 'unknown error'}`;
      if (m.status === 'done') return `The person approved it${m.restored ? ' after all (it was left when they wrote a new message, so you may have been told they chose not to)' : ''}: ${m.result ?? asked(m, what)}.`;
      return '';
    })
    .filter(Boolean)
    .join(' ');
}

/** What was done, in words for Claude, once the person approved `action` on target `t` (a move: to slot `to`). */
export function doneWords(action, t, { force = false, to = null, dir = null } = {}) {
  const what = targetLabel(t);
  if (action === 'reorder') {
    const line = (t.slots ?? 1) > 1 || (t.slot ?? 1) > 1 ? `slot ${t.slot ?? 1}'s line` : 'the line';
    if (dir === 'first') return `${what} was moved to the front of ${line} (it starts next there, once what runs there ends)`;
    return `${what} was moved ${dir === 'down' ? 'down' : 'up'} one place in ${line} (${dir === 'down' ? 'the job it passed now starts before it' : 'it now waits for one job less there'})`;
  }
  if (action === 'move') return `${what} was moved from slot ${t.slot ?? 1} to slot ${to}, at the end of that slot's line (it no longer waits for what runs in slot ${t.slot ?? 1})`;
  if (action === 'stop') return force ? `${what} was ended at once (force stop)` : `${what} was asked to stop, as Ctrl+C would (it may take a moment to finish up; how it ended shows with the jobs)`;
  if (action === 'close') return `${what} was closed (the person can open it again from the Console's closed jobs)`;
  if (action === 'remove') return `${what} was removed for good, with its saved output (the files it made stay)`;
  return `${what} was taken off the queue and won't run`;
}

/** A ```job block message in the conversation as told to Claude afresh (see turnPrompt in chat.js). */
export function jobActionSaid(m) {
  const what = m.target ? targetLabel(m.target) : `"${unquote(m.want)}"`;
  if (m.status === 'unclear') return `(Asked to ${asked(m, `"${unquote(m.want)}"`)}, but ${m.why})`;
  if (m.status === 'skipped') return `(Asked to ${asked(m, what)}; the person chose not to)`;
  if (m.status === 'done') return `(Asked to ${asked(m, what)}: ${m.result ?? 'done'})`;
  if (m.status === 'failed') return `(Asked to ${asked(m, what)}: it couldn't be done)`;
  return `(Asked to ${asked(m, what)}; waiting for the person)`;
}

/**
 * How Claude asks to stop a command or job, close or remove a finished job in the Console, take one off the queue, or
 * move a waiting one to another slot or up, down or to the front of its own slot's line.
 */
export function jobActionHowTo() {
  return [
    'You can also ask to stop a command or job, to close or remove a finished job in the Console, to take a job that',
    'hasn\'t started yet off the project\'s queue, or to move such a waiting job to another slot or up, down or to the front',
    'of its own slot\'s line, but only when the person',
    'asks for that; you cannot do any of it yourself.',
    'Use a job block whose first line says what to do, one per block, naming it exactly as you are told about it:',
    'Command 2 (a command on its card in this chat), Job 3 (a job in the Console), a place in the queue as you are told it',
    '(slot 2, 1st waiting: the first one waiting in slot 2; with one slot, queue 1 is the first one waiting), or its name:',
    '\n```job stop\nJob 3\n```\n',
    'The first line says what to do: `stop` asks it to stop as the Stop button does (Ctrl+C, letting it finish up);',
    '`stop force` ends it at once, without letting it finish up: use it only when the person explicitly asks for a force',
    'stop, never on your own; `close` closes a finished job in the Console (the person can open it again); `remove`',
    'removes a finished job from the Console for good, with its saved output (the files it made stay); `unqueue` takes a',
    'waiting job off the queue, so it won\'t run; `move to slot 2` moves a waiting job to slot 2, to the end of that',
    'slot\'s line (only to a slot you are told about, temporary ones included, never a new one; it then no longer waits',
    'for what runs in its old slot, so do not move',
    'one that needs the results of a job before it there):',
    '\n```job move to slot 2\nslot 1, 2nd waiting\n```\n',
    'To change the order within a slot\'s line instead, `move up` or `move down` moves a waiting job one place, and `move to',
    'front` puts it first in line there (as the Console\'s buttons do); it then waits for fewer jobs, or, moved down, for one',
    'more, in the same slot:',
    '\n```job move up\nslot 1, 3rd waiting\n```\n',
    '(A job block without one of these words is a new job to run, as above.)',
    'The app shows the person exactly which one you mean (its name, command, branch and whether it runs) and does it only',
    'if they approve; you hear how it went with their next message, so do not say it is done before then. Only jobs in',
    'the Console can be closed or removed (a command\'s card stays in the chat), and only once they have ended: for one',
    'still running, ask to stop it first and then to close it, in two blocks. Jobs in the Console you did not start there',
    'yourself are ones the person chose to keep: close or remove one only when the person named that job, never as part',
    'of a general clean-up. One on another branch may be stopped too; say which branch it is on.',
    'If you are not sure which one the person means, or several have the same name, ask them instead of guessing; when',
    'your block names nothing or several, the app tells you so, and you should ask the person.',
  ].join(' ');
}
