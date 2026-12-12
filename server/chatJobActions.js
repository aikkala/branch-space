// Claude in the chat can ask to stop a job, close or remove a finished Console tab, or take a command off the project's
// queue, but never does any of it itself: it writes a ```job block in its reply (one job per block), the app finds the
// job it names, shows the person a card saying exactly which job that is (its name, command, branch, where it belongs
// and whether it runs), and acts only once the person approves it (see Chats.approveJobAction in chat.js). Claude hears
// how it went with the person's next message.
//
//   ```job stop            (as the Stop button: Ctrl+C, letting it finish up)
//   Tab 3
//   ```
//
// The job is named the way Claude is told about it (see jobsNote in chatJobs.js, consoleNote in consoleTabs.js and
// queueNote in runQueue.js): "Job 2" (a job of this chat), "Tab 3" (a Console tab), "queue 1" (the first command
// waiting in the queue), or its name. A name that matches nothing, or more than one job, is never guessed: the card says
// so and Claude is told, so it can ask the person.
//
// These are the pure parts: reading the block, finding its job, what stands in the way, and what Claude is told.

/** What a ```job block can ask for. */
export const ACTIONS = ['stop', 'close', 'remove', 'unqueue'];

// Other words Claude may use for them.
const ALIASES = { stop: 'stop', interrupt: 'stop', close: 'close', remove: 'remove', delete: 'remove', unqueue: 'unqueue', dequeue: 'unqueue' };

/** The longest target a block may name. */
const MAX_TARGET = 200;

/**
 * A ```job block Claude wrote, read into { action, force, want }: what to do (see ACTIONS, from the block's first
 * line), whether a stop is a force stop (```job stop force```; only for stop), and the job it names (`want`, its body's
 * first line, or name="…" on the first line). Null when it says no action or names nothing (it then stays in the reply).
 */
export function jobActionBlock({ info, body }) {
  const words = String(info ?? '').replace(/"[^"]*"|'[^']*'/g, ' ').toLowerCase().split(/[\s,]+/).filter(Boolean);
  let action = null;
  for (const w of words) {
    if (w === 'force-stop' || w === 'force_stop') action ??= 'stop';
    else if (/^(off-queue|take-off-queue)$/.test(w)) action ??= 'unqueue';
    else if (Object.hasOwn(ALIASES, w)) action ??= ALIASES[w];
  }
  if (!action) return null;
  const force = action === 'stop' && words.some((w) => w === 'force' || w === 'force-stop' || w === 'force_stop' || w === '--force');
  const named = /\b(?:name|target|job|tab)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(String(info ?? ''));
  const line = String(body ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const want = (line || (named?.[1] ?? named?.[2] ?? named?.[3] ?? '')).replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  if (!want || want.length > MAX_TARGET) return null;
  return { action, force, want };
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
 * What a block's target says (`want`): a number Claude was told ({ kind: 'job' | 'tab' | 'queue', n }), as in "Job 2",
 * "Tab 3 \"server\"" or "queue 1", or else a name ({ name }), which may also be a command.
 */
export function targetWords(want) {
  const text = unquote(want);
  const m = /^(job|tab|console\s+tab|queue)\s*#?\s*(\d+)\b/i.exec(text);
  if (m) return { kind: /tab/i.test(m[1]) ? 'tab' : m[1].toLowerCase(), n: Number(m[2]) };
  const named = /^name\s*=\s*(.*)$/i.exec(text);
  return { name: unquote(named ? named[1] : text) };
}

/**
 * The job a block's target means, described for its card and for Claude: { kind ('job': one of this chat's, 'tab': a
 * Console tab, 'queue': a command waiting in the queue), n (its number as Claude was told it), jobId, tabId, tabN, name,
 * command, branch (the branch it runs on), chatBranch (the chat it came from, if any), status (of the job, or of the
 * tab's newest run), stopping, closed (a closed tab), kept (a Console tab the person chose to keep: not one Claude
 * started there), made (a tab of files Claude made, not a command), busy (a tab with a run going or waiting), place
 * (in the queue) }.
 */
export function describeTarget({ kind, n, job = null, tab = null, place = null }) {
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
  };
}

/** How Claude is told a target: "Job 2 (named \"server\") `npm run dev`". */
export function targetLabel(t) {
  const what = t.kind === 'job' ? `Job ${t.n}` : t.kind === 'tab' ? `Tab ${t.n}` : `queue ${t.n}`;
  return `${what}${t.name ? ` (named "${t.name}")` : ''}${t.command ? ` \`${t.command}\`` : ''}`;
}

/**
 * Find the job `want` (a block's target, see targetWords) means for `action`, among `jobs` (this chat's jobs, oldest
 * first, so "Job 2" is the second: the views jobsNote was given), `tabs` (the Console's tabs, each { id, n, name, closed,
 * made, byClaude, busy, from, latest: its newest run's job view }) and `queue` (the jobs waiting in the queue, in order).
 * Never guesses: returns { target } (see describeTarget) for exactly one, else { why } in plain words, with the
 * candidates (`matches`, as Claude is told them) when there were several.
 */
export function findTarget(want, { action = 'stop', jobs = [], tabs = [], queue = [] } = {}) {
  const asked = targetWords(want);
  const tabOf = (j) => (j?.tab ? tabs.find((t) => t.id === j.tab) ?? null : null);
  const queued = (j) => {
    const i = queue.findIndex((q) => q.id === j?.id);
    return i >= 0 ? i + 1 : null;
  };
  if (asked.kind === 'job') {
    const j = jobs[asked.n - 1];
    if (!j) return { why: `There is no Job ${asked.n} in this chat (${jobs.length ? `it has ${jobs.length === 1 ? 'one job' : `Jobs 1 to ${jobs.length}`}` : 'it has no jobs'}).` };
    return { target: describeTarget({ kind: 'job', n: asked.n, job: j, place: queued(j) }) };
  }
  if (asked.kind === 'tab') {
    const t = tabs.find((x) => x.n === asked.n);
    if (!t) return { why: `There is no Tab ${asked.n} in the Console.` };
    return { target: describeTarget({ kind: 'tab', n: t.n, job: t.latest, tab: t, place: queued(t.latest) }) };
  }
  if (asked.kind === 'queue') {
    const j = queue[asked.n - 1];
    if (!j) return { why: `Nothing is waiting at place ${asked.n} in the queue (${queue.length ? `${queue.length} ${queue.length === 1 ? 'command waits' : 'commands wait'}` : 'it is empty'}).` };
    return { target: describeTarget({ kind: 'queue', n: asked.n, job: j, tab: tabOf(j), place: asked.n }) };
  }
  // By name: this chat's jobs, the Console's tabs (closed ones only to remove them) and what waits in the queue.
  const pool = [];
  jobs.forEach((j, i) => pool.push({ name: j.name, command: j.command, target: () => describeTarget({ kind: 'job', n: i + 1, job: j, place: queued(j) }), jobId: j.id }));
  for (const t of tabs) {
    if (t.closed && action !== 'remove') continue;
    pool.push({ name: t.name ?? t.latest?.name, command: t.latest?.command, target: () => describeTarget({ kind: 'tab', n: t.n, job: t.latest, tab: t, place: queued(t.latest) }), jobId: t.latest?.id ?? null, tabId: t.id });
  }
  queue.forEach((j, i) => {
    if (pool.some((p) => p.jobId && p.jobId === j.id) || (j.tab && pool.some((p) => p.tabId === j.tab))) return;
    pool.push({ name: j.name, command: j.command, target: () => describeTarget({ kind: 'queue', n: i + 1, job: j, tab: tabOf(j), place: i + 1 }), jobId: j.id });
  });
  const want1 = norm(asked.name);
  if (!want1) return { why: 'It doesn\'t say which job.' };
  let found = pool.filter((p) => p.name && norm(p.name) === want1);
  if (!found.length) found = pool.filter((p) => p.command && norm(p.command) === want1);
  if (found.length === 1) return { target: found[0].target() };
  if (!found.length) return { why: `No job is called "${asked.name}".` };
  const matches = found.map((p) => targetLabel(p.target()));
  return { why: `"${asked.name}" could be any of ${found.length} jobs: ${matches.join(', ')}.`, matches };
}

/**
 * What stands in the way of doing `action` (with `force`) to target `t` right now, in plain words for the person (and
 * Claude), or null when nothing does. Checked when the card is shown and again when the person approves it.
 */
export function actionProblem(action, t, { force = false } = {}) {
  if (!t) return 'That job isn\'t there any more.';
  const queuedNow = t.status === 'queued';
  if (action === 'stop') {
    if (t.made) return 'This tab is files Claude is making, not a command. Stop it from the Console instead.';
    if (queuedNow) return 'It hasn\'t started yet: it is waiting in the queue. Take it off the queue instead.';
    if (t.status !== 'running') return 'It isn\'t running: it has already ended.';
    if (t.stopping && !force) return 'It has already been asked to stop and is finishing up.';
    return null;
  }
  if (action === 'close' || action === 'remove') {
    if (!t.tabId) return 'Its card stays in the chat: only tabs in the Console can be closed or removed.';
    if (action === 'close' && t.closed) return 'This tab is closed already.';
    if (action === 'remove' && t.made) return 'This tab holds files Claude made. Remove it yourself in the Console, so you are asked what to do with the files.';
    if (queuedNow) return 'It is waiting in the queue. It must be taken off the queue first.';
    if (t.busy || t.status === 'running') return 'It is still running. It must be stopped first.';
    return null;
  }
  if (action === 'unqueue') {
    if (queuedNow) return null;
    if (t.status === 'running') return 'It has already started, so it is no longer waiting in the queue. Stop it instead.';
    return 'It isn\'t waiting in the queue.';
  }
  return 'Branch Space doesn\'t know how to do that.';
}

/** What `action` is, in words for Claude ("stop", "force stop", …). */
const verbFor = (action, force = false) => (action === 'stop' ? (force ? 'force stop' : 'stop') : action === 'unqueue' ? 'take off the queue' : action);

/**
 * What Claude is told, with the person's next message, about the ```job blocks it wrote that it hasn't heard about
 * (`messages`: their chat messages): done, declined, not possible, or not shown at all because the name matched
 * nothing or several jobs, so it can ask the person which one. '' for none.
 */
export function jobActionReport(messages = []) {
  return messages
    .map((m) => {
      const verb = verbFor(m.action, m.force);
      const what = m.target ? targetLabel(m.target) : `"${unquote(m.want)}"`;
      if (m.status === 'unclear') {
        return `Your request to ${verb} "${unquote(m.want)}" was not shown to the person to approve: ${m.why} Ask the person which one they mean, then name it by its number (Job N, Tab N or queue N).`;
      }
      if (m.status === 'skipped') return `The person chose not to ${verb} ${what}${m.note ? ` (${m.note})` : ''}.`;
      if (m.status === 'failed') return `You asked to ${verb} ${what}, but it couldn't be done: ${m.error ?? 'unknown error'}`;
      if (m.status === 'done') return `The person approved it: ${m.result ?? `${verb} ${what}`}.`;
      return '';
    })
    .filter(Boolean)
    .join(' ');
}

/** What was done, in words for Claude, once the person approved `action` on target `t`. */
export function doneWords(action, t, { force = false } = {}) {
  const what = targetLabel(t);
  if (action === 'stop') return force ? `${what} was ended at once (force stop)` : `${what} was asked to stop, as Ctrl+C would (it may take a moment to finish up; how it ended shows with the jobs)`;
  if (action === 'close') return `${what} was closed (the person can open it again from the Console's closed tabs)`;
  if (action === 'remove') return `${what} was removed for good, with its saved output (the files it made stay)`;
  return `${what} was taken off the queue and won't run`;
}

/** A ```job block message in the conversation as told to Claude afresh (see turnPrompt in chat.js). */
export function jobActionSaid(m) {
  const verb = verbFor(m.action, m.force);
  const what = m.target ? targetLabel(m.target) : `"${unquote(m.want)}"`;
  if (m.status === 'unclear') return `(Asked to ${verb} "${unquote(m.want)}", but ${m.why})`;
  if (m.status === 'skipped') return `(Asked to ${verb} ${what}; the person chose not to)`;
  if (m.status === 'done') return `(Asked to ${verb} ${what}: ${m.result ?? 'done'})`;
  if (m.status === 'failed') return `(Asked to ${verb} ${what}: it couldn't be done)`;
  return `(Asked to ${verb} ${what}; waiting for the person)`;
}

/** How Claude asks to stop a job, close or remove a Console tab, or take a command off the queue. */
export function jobActionHowTo() {
  return [
    'You can also ask to stop a job, to close or remove a finished Console tab, or to take a command that hasn\'t started',
    'yet off the project\'s queue, but only when the person asks for that; you cannot do any of it yourself. Put one job',
    'per block in your reply, named exactly as you are told about it: Job 2 (a job of this chat), Tab 3 (a Console tab),',
    'queue 1 (the first command waiting in the queue), or its name:',
    '\n```job stop\nTab 3\n```\n',
    'The first line says what to do: `stop` asks it to stop as the Stop button does (Ctrl+C, letting it finish up);',
    '`stop force` ends it at once, without letting it finish up: use it only when the person explicitly asks for a force',
    'stop, never on your own; `close` closes a finished Console tab (the person can open it again); `remove` removes a',
    'finished Console tab for good, with its saved output (the files it made stay); `unqueue` takes a waiting command off',
    'the queue, so it won\'t run. The app shows the person exactly which job you mean (its name, command, branch and',
    'whether it runs) and does it only if they approve; you hear how it went with their next message, so do not say it',
    'is done before then. Only Console tabs can be closed or removed (a job\'s card stays in the chat), and only once',
    'they have ended: for one still running, ask to stop it first and then to close it, in two blocks. Console tabs you',
    'did not start there yourself are ones the person chose to keep: close or remove one only when the person named that',
    'tab, never as part of a general clean-up. A job of another branch may be stopped too; say which branch it is on.',
    'If you are not sure which job the person means, or several have the same name, ask them instead of guessing; when',
    'your block names nothing or several jobs, the app tells you so, and you should ask the person.',
  ].join(' ');
}
