// What a command Claude asked to run in the chat looks like there: where it is, in short clear words.

import { queueWords, startNowWords } from './runQueue.js';

/**
 * Where a command in the chat runs, in plain words, for its card. `m.where` is what the server found ('project': the
 * person's own project folder, 'copy': the branch's own copy, see Chats.runWhereOf); before it knows, the main line's
 * chat runs in the project folder and any other branch's in its own copy.
 */
export function runWhere(m, branch, defaultBranch) {
  const on = m?.runOn || branch;
  const where = m?.where ?? (on && on === defaultBranch ? 'project' : 'copy');
  if (where === 'project') return 'Runs in your project folder.';
  return m?.runOn ? `Runs in ${m.runOn}'s own copy.` : "Runs in this branch's own copy.";
}

/**
 * What the project folder has open when it isn't the branch the command is meant for (`m.mismatch`, see folderMismatch
 * in server/chatRuns.js; for a job, the folder as it was when the job started): { name: its branch, or the short sha of
 * a commit that is on no branch, detached: whether that is such a commit }, or null when there is no mismatch (or the
 * command runs in a branch's own copy, which never has one).
 */
export function folderOpen(m) {
  const mm = m?.mismatch;
  if (!mm) return null;
  return mm.folderBranch ? { name: mm.folderBranch, detached: false } : { name: String(mm.sha ?? '').slice(0, 7) || 'an older commit', detached: true };
}

/** A card's run that was never started (skipped, couldn't be started, or taken out of the queue before its turn). */
const neverRan = (m) => m?.status === 'skipped' || (m?.status === 'failed' && m.exitCode == null) || (m?.status === 'stopped' && m.startedAt == null);

/**
 * The reason, in one statement, why a command runs on the project folder's code rather than the branch it is meant
 * for: "the branch your project folder has open (this chat is about main)"; for a commit on no branch, "the commit
 * your project folder has open, which isn't on any branch (…)". `past`: it ran, so "had open". `chat`: the chat's
 * branch, `on`: the branch the command is meant for (differs when Claude named another one).
 */
function folderWhy(open, on, chat, past) {
  const has = past ? 'had' : 'has';
  const meant = on === chat ? `this chat is about ${on}` : `meant for ${on}`;
  return `${open.detached ? `the commit your project folder ${has} open, which isn't on any branch` : `the branch your project folder ${has} open`} (${meant})`;
}

/**
 * The one line on a command card saying which branch's code it runs on (`m.runOn`, which Claude named on its run block,
 * else the chat's `branch`), or null when there is nothing to say. While it waits for the person it always shows, as
 * "Runs on [branch]" (the card puts the branch picker there), adding that the output comes back to this chat only when
 * that branch isn't the chat's. Afterwards it shows only for another branch than the chat's: "Runs on", "Running on",
 * "Ran on" or, for one that never ran, "Meant to run on".
 *
 * When the project folder has something else open than the branch the command is meant for (`m.mismatch`), the line names
 * the code that really runs, the folder's branch (or the short sha of a commit on no branch), with the reason in one
 * statement, and says so afterwards too ("Ran on x, the branch your project folder had open (this chat is about main)"):
 * the card never names one branch and warns about another. For a job, `m.mismatch` is what the folder had when the job
 * started; before that (waiting in the queue) it is what it had at the last look, checked again at the start.
 * Returns { lead, on, back (`''` or the words about the output), why ('' unless the folder differs), folder: bool }.
 */
export function runOnLine(m, branch) {
  const on = m?.runOn || branch || '';
  const other = !!m?.runOn && m.runOn !== branch;
  const status = m?.status;
  const open = folderOpen(m);
  const lead = status === 'approved' || status === 'queued' ? 'Runs on' : status === 'running' ? 'Running on' : neverRan(m) ? 'Meant to run on' : 'Ran on';
  const comes = other ? 'output comes back to this chat' : '';
  if (status === 'asking') return open ? { lead: 'Runs on', on: open.name, back: comes, why: folderWhy(open, on, branch, false), folder: true } : { lead: 'Runs on', on, back: comes, why: '', folder: false };
  if (open && !neverRan(m)) {
    const past = lead === 'Ran on';
    return { lead, on: open.name, back: past ? '' : comes, why: folderWhy(open, on, branch, past), folder: true };
  }
  if (!other) return null;
  return { lead, on, back: lead === 'Meant to run on' || lead === 'Ran on' ? '' : comes, why: '', folder: false };
}

/**
 * The hover text of the "Runs on" line: where it runs (see runWhere) and, when the project folder has something else
 * open than the branch the command is meant for, what that means: the code that runs is the folder's, and how to run the
 * branch's own instead (the card's "Switch the folder" choice).
 */
export function runOnTitle(m, branch, defaultBranch) {
  const on = m?.runOn || branch;
  const base = `${runWhere(m, branch, defaultBranch)}${m?.runOn && m.runOn !== branch ? ` Claude asked to run this on ${m.runOn}, not on this chat's branch.` : ''}`;
  const open = folderOpen(m);
  if (!open) return base;
  const what = open.detached ? `a commit (${open.name}) that isn't on any branch` : `the branch ${open.name}`;
  if (m.status === 'done' || m.status === 'failed' || m.status === 'stopped') return `${base} It ran on what the folder had open then, ${what}, not on ${on}.`;
  const later = m.status === 'approved' || m.status === 'queued' ? ' The folder is looked at again when it starts, and that is what runs.' : '';
  const fix = switchChoice(m, on) ? ` “Switch the folder to ${on} and run” runs ${on}'s code instead.` : '';
  return `${base} Your project folder has ${what} open, so that is the code it uses, not ${on}'s.${later}${fix}`;
}

/**
 * The words of the button that starts a waiting command or job now, "Start now", or when the project folder has
 * something else open than its branch, what starting it does: "Run on old-branch anyway" (a command), "Start on
 * old-branch anyway" (a job, `asJob`).
 */
export function startWords(m, asJob = false) {
  const open = folderOpen(m);
  if (!open) return 'Start now';
  return `${asJob ? 'Start' : 'Run'} on ${open.name} anyway`;
}

/**
 * The sentence the buttons that start or queue a waiting card anyway start their hover text with, saying which code
 * runs (the folder's, not the branch the command is meant for), or ''. `queued`: it waits for its turn, so the folder
 * is looked at again then.
 */
export function anywayNote(m, queued = false) {
  const open = folderOpen(m);
  if (!open) return '';
  return queued
    ? `It runs on whatever your project folder has open when its turn comes (now ${open.name}). `
    : `It runs on ${open.name}, what your project folder has open. `;
}

/**
 * What pointing at the main button of a waiting command card adds: why it is asked about every time (`m.why`, when it
 * can't be always allowed), or ''.
 */
export function askedWhy(m) {
  return !m?.canAlways && m?.why ? `\n\nAsked about every time: ${m.why}` : '';
}

/** What writing to Claude instead of approving a waiting command does (see Chats.dropPendingRuns), said under its buttons. */
export const WROTE_INSTEAD = 'Writing a new message instead also leaves it unrun, but you can still run it after all.';

/**
 * Whether command card `m` was left unrun because the person wrote a new message instead of approving it (marked
 * `dropped` by the server, see Chats.dropPendingRuns), so it offers "Run it after all". One the person skipped, or that
 * was skipped for another reason (it left the queue, the app stopped), doesn't.
 */
export const droppedCard = (m) => m?.status === 'skipped' && !!m.dropped && !m.movedTo;

/** The hover text of "Run it after all" (and of "Do it after all", on a request about a job). */
export const AFTER_ALL_TITLE = 'Put it back as it was, waiting for you: nothing runs until you approve it again.';
export const AFTER_ALL_ACTION_TITLE = 'Put it back as it was, waiting for you: nothing is done until you say yes again.';

/**
 * The hover text of Skip (Cancel, with `mismatched`: the project folder is on another branch) on a waiting card: it doesn't
 * run it, and what writing a new message instead does (see WROTE_INSTEAD).
 */
export function skipTitle(mismatched = false) {
  return `${mismatched ? "Don't run it." : "Don't run it. Claude hears that you skipped it with your next message."} ${WROTE_INSTEAD}`;
}

/**
 * The lines about the current state shown under the buttons of a waiting command's or job's card (the general
 * explanations of the buttons are their hover texts: see skipTitle, alwaysWords, startNowTitle and the slot words in
 * runQueue.js): for a job with several slots, what happens in the picked slot (`slotLine`); with one slot and nothing
 * running or waiting (`emptyQueue`), that it starts right away. Empty when there is nothing to say, then the card shows
 * no paragraph. While the queue is `paused`, when the job would run is said once, in the paused notice above the buttons
 * (see pausedJobWords), so not here.
 */
export function choiceWords({ asJob = false, several = false, paused = false, emptyQueue = false, slotLine = '' } = {}) {
  const out = [];
  if (asJob && several) {
    if (slotLine && !paused) out.push(slotLine);
  } else if (asJob && emptyQueue) {
    out.push('Nothing runs or waits in the queue, so it starts right away.');
  }
  return out;
}

/**
 * The words of the "Always allow" button of a waiting card, and exactly what it allows from now on: { label, title (its hover text, with the limits) }. It allows exactly this command (as written,
 * extra spaces aside) in any chat of this project, nothing else: for a job (`asJob`) it is added to the queue without
 * asking (into slot `alwaysSlot` now, or a new slot `next`; later into the slot Claude suggests, else the least busy
 * one), for a command it runs without asking. It still asks when it runs on another branch than its chat's, sets
 * variables of its own, or is no longer a plain run of a script the project has (see mayRunUnasked in
 * server/chatRuns.js); "Ask me next time" on a card that ran so takes it back.
 */
export function alwaysWords({ asJob = false, alwaysSlot = null, next = null } = {}) {
  const label = asJob ? 'Always allow this job' : 'Always allow this command';
  const where = alwaysSlot === 'new' ? `a new slot ${next}` : alwaysSlot ? `slot ${alwaysSlot}` : 'the queue';
  const now = asJob ? `adds it to ${where} now` : 'runs it now';
  const then = asJob ? 'is added to the queue without asking you' : 'runs without asking you';
  const cap = now[0].toUpperCase() + now.slice(1);
  const title = `${cap}. From then on, exactly this command (as written above) ${then} whenever Claude asks for it again, in any chat of this project; other commands and jobs still ask.${asJob ? ' Later runs go into the slot Claude suggests, else the least busy one.' : ''} It still asks when it would run on another branch than the chat's, with variables of its own, or once it is no longer a plain run of a script the project has. “Ask me next time” on a card that ran without asking takes it back.`;
  return { label, title };
}

/** The small note on a card still waiting from before its chat was closed and reopened (`m.earlier`), or ''. */
export function earlierNote(m) {
  return m?.earlier && m.status === 'asking' ? 'Asked in an earlier session' : '';
}

/**
 * The line under a branch chat's heading saying where its commands run, or '' for the main line's chat (its commands
 * always run in the project folder, so there is nothing to explain). `checkout`: what the project folder has open
 * (`{ branch }`, null for a remote project). A branch's commands run in its own copy, unless the project folder has
 * that branch open (see Chats.runFolder in server/chat.js), whichever branch the folder is on otherwise.
 */
export function chatRunsWhere(branch, defaultBranch, checkout) {
  if (!branch || branch === defaultBranch) return '';
  return checkout?.branch === branch ? 'Commands run in your project folder' : "Commands run in this branch's own copy";
}

/**
 * The numbers the chat's commands go by ("Command 2", as Claude is told them), from its messages in order: each command
 * that ran (or waits to) on its card, and each command set up to run later once it has a job, counts in turn; jobs sent to
 * the Console go by their Console number instead. A command kept as a job keeps its number. Returns a Map from message
 * id to number. (The same as commandNumbers in server/chatRuns.js.)
 */
export function commandNumbers(messages = []) {
  const numbers = new Map();
  for (const m of messages ?? []) {
    if ((m?.role !== 'run' && m?.role !== 'later') || !m.jobId || m.toConsole) continue;
    numbers.set(m.id, numbers.size + 1);
  }
  return numbers;
}

/** A card's heading with its number in front, once it has one: "Command 2 · Ran:". */
export const numbered = (label, n = null) => (n ? `Command ${n} · ${label}` : label);

/** How long something took, e.g. "8 s", "2 min 5 s". */
export function duration(ms) {
  const s = Math.max(0, Math.round((ms ?? 0) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/**
 * The card's heading and what happened, for a command message `m` (`now`: the time, for how long it has run; `jobs`:
 * every job the page has, for a queued command's place in the line; `paused`: the person paused the queue). Returns
 * { label, state, tone } where tone is one of asking, queued, running, ok, failed, off.
 */
export function runCard(m, now = Date.now(), jobs = [], paused = false) {
  const took = m.startedAt != null ? duration((m.endedAt ?? now) - m.startedAt) : '';
  switch (m.status) {
    case 'asking':
      if (m.job) return { label: 'Claude wants to run this as a job:', state: m.checking ? 'Getting ready…' : '', tone: 'asking' };
      return { label: 'Claude wants to run:', state: m.checking ? 'Getting ready…' : '', tone: 'asking' };
    case 'approved':
      return { label: 'Will run:', state: 'Waits for the command before it to finish.', tone: 'asking' };
    case 'queued':
      return { label: 'Approved, in the queue:', state: queueWords(jobs, m.jobId ?? m.id, null, paused) || (paused ? 'Waiting (queue paused) until you resume the queue.' : 'Waiting for its turn in the queue.'), tone: 'queued' };
    case 'running':
      if (m.stopping) return { label: 'Stopping:', state: `Asked to stop; the command is finishing up (${took}).`, tone: 'running' };
      return { label: 'Running:', state: `Still running… ${took}`, tone: 'running' };
    case 'done':
      return { label: 'Ran:', state: `Finished${took ? ` in ${took}` : ''}.`, tone: 'ok' };
    case 'failed':
      if (m.exitCode == null) return { label: 'Could not run:', state: m.error || 'It could not be started.', tone: 'failed' };
      return { label: 'Ran:', state: `Ended with a problem (error code ${m.exitCode})${took ? ` after ${took}` : ''}.`, tone: 'failed' };
    case 'stopped':
      return { label: 'Ran:', state: `Stopped${m.note ? `: ${m.note}` : ''}${took ? ` after ${took}` : ''}.`, tone: 'off' };
    case 'skipped':
      // (Left when the person wrote a new message instead: said apart from a skip, as it can still be run after all.)
      if (m.dropped) return { label: 'Not run:', state: 'The chat went on without it.', tone: 'off' };
      return { label: 'Not run:', state: m.note ? `Skipped (${m.note}).` : 'You chose to skip it.', tone: 'off' };
    default:
      return { label: 'Command:', state: '', tone: 'off' };
  }
}

/**
 * The card's heading and how it stands, for a command that runs as a job (`m`, a 'run' message with a jobId; `job`: the
 * job as the page has it, for what only it knows: stopping, asking for a password, waiting for an answer; `now`: the
 * time; `jobs`: every job the page has, for a queued one's place in the line; `paused`: the person paused the queue;
 * `terminal`: it shows its Terminal view, typed to directly, where no answer box comes up for a mere wait).
 * Returns { label, state, tone } like
 * runCard: waiting in the queue, running, finished OK, failed with its exit code, or stopped (or taken out of the queue
 * before it ran).
 */
export function jobCard(m, job = null, now = Date.now(), jobs = [], paused = false, terminal = false) {
  const took = m.startedAt != null ? duration((m.endedAt ?? now) - m.startedAt) : '';
  // (Taken out of the queue before its turn came: it never ran.)
  if (m.status === 'stopped' && m.startedAt == null && (m.queuedAt != null || job?.queuedAt != null)) {
    return { label: 'Not run:', state: `Taken out of the queue before its turn${m.note && m.note !== 'taken out of the queue' ? ` (${m.note})` : ''}.`, tone: 'off' };
  }
  // (One that came through the queue says so while it runs: the next one waits for it.)
  const running = job?.queue ? 'Running, from the queue:' : 'Running:';
  switch (m.status) {
    case 'running':
      if (job?.stopping || m.stopping) return { label: 'Stopping:', state: `Asked to stop; it is finishing up (${took}).`, tone: 'running' };
      if (job?.password) return { label: running, state: `Waiting for you to type a password below (${took}).`, tone: 'running' };
      if (job?.waiting) return { label: running, state: terminal ? `Waiting for you to type in its terminal (${took}).` : `Waiting for your answer below (${took}).`, tone: 'running' };
      return { label: running, state: `Running… ${took}`, tone: 'running' };
    case 'done':
      return { label: 'Ran:', state: `Finished OK${took ? ` in ${took}` : ''}.`, tone: 'ok' };
    case 'failed':
      if (m.exitCode == null) return { label: 'Could not run:', state: m.error || 'It could not be started.', tone: 'failed' };
      return { label: 'Ran:', state: `Failed (exit code ${m.exitCode})${took ? ` after ${took}` : ''}.`, tone: 'failed' };
    case 'stopped':
      return { label: 'Ran:', state: `Stopped${m.note ? `: ${m.note}` : ''}${took ? ` after ${took}` : ''}.`, tone: 'off' };
    default:
      return runCard(m, now, jobs, paused);
  }
}

/** How many lines of output there are, in words. */
export function outputLines(text) {
  const t = String(text ?? '').replace(/\n$/, '');
  if (!t) return 'no output';
  const n = t.split('\n').length;
  return `${n} line${n === 1 ? '' : 's'}`;
}

/**
 * The small note above a reply Claude gave by itself after commands the person let run, or files they had it make, finished,
 * or after they answered the cards where Claude asked for access (`auto`: the message's autoReply, { commands: how many,
 * files: how many, unfinished: how many of those files didn't get finished, access: how many cards were answered,
 * declined: how many of those didn't give it }), or '' when it wasn't one.
 */
export function autoReplyWords(auto) {
  if (!auto) return '';
  if (auto.access) {
    if (auto.commands || auto.files) return 'After you answered and the work you started ended';
    if (!auto.declined) return 'After you allowed access';
    return auto.declined === auto.access ? 'After you declined access' : 'After you answered the access requests';
  }
  if (auto.files) {
    if (!auto.commands && !auto.unfinished) return 'When the files were ready';
    if (!auto.commands && auto.unfinished === auto.files) return "When the files couldn't be finished";
    return 'After the work you started ended';
  }
  return auto.commands > 1 ? `After the ${auto.commands} commands finished` : 'After the command finished';
}

/** Why Claude wrote by itself, in a sentence, for when the person points at that note. */
export function autoReplyWhy(auto) {
  const why = [
    auto?.commands ? 'a command you let run in this chat finished within a minute' : '',
    auto?.files ? 'work on the files you had Claude make has ended' : '',
    auto?.access ? 'you answered what Claude asked for access to' : '',
  ].filter(Boolean);
  return `Claude wrote this by itself, without a message from you, because ${why.join(' and ')}`;
}

/** What a command set up to run later waits for, in plain words (`afterCommand`: the command it waits for). */
export function laterWaitWords(m) {
  if (m.wait === 'work') return "Claude's work on this branch has finished";
  if (m.wait === 'command') return m.afterCommand ? `the command ${m.afterCommand} has finished` : 'the command above has finished';
  if (m.wait === 'job') return m.afterCommand ? `the job ${m.afterCommand} has finished` : 'the job above has finished';
  if (m.wait === 'everything') return 'nothing is running in Branch Space any more, in any open project';
  return 'some work has finished';
}

/**
 * The card's heading and what happened, for a command Claude set up to run by itself later (`m`, a 'later' message;
 * `now`: the time). Returns { label, state, tone } like runCard.
 */
export function laterCard(m, now = Date.now()) {
  const took = m.startedAt != null ? duration((m.endedAt ?? now) - m.startedAt) : '';
  const when = laterWaitWords(m);
  const onlyIfOk = m.onlyIfOk ? ' Only if that work went well.' : '';
  switch (m.status) {
    case 'asking':
      return {
        label: 'Claude suggests running this by itself later:',
        state: `It would run once ${when}.${onlyIfOk} If you say yes, Branch Space runs exactly this command at that time, without Claude and without asking again, even if nobody is at the computer.`,
        tone: 'asking',
      };
    case 'waiting': {
      const settling = m.wait === 'everything' && m.idleSince != null ? ' Nothing is running now: it starts after a minute of quiet.' : '';
      return { label: 'Will run by itself:', state: `Waiting until ${when}.${onlyIfOk}${settling}`, tone: 'asking' };
    }
    case 'running':
      if (m.stopping) return { label: 'Stopping:', state: `Asked to stop; the command is finishing up (${took}).`, tone: 'running' };
      return { label: 'Running by itself:', state: `Started once ${when}. Still running… ${took}`, tone: 'running' };
    case 'done':
      return { label: 'Ran by itself:', state: `Finished${took ? ` in ${took}` : ''}.`, tone: 'ok' };
    case 'failed':
      if (m.exitCode == null) return { label: 'Could not run:', state: m.error || 'It could not be started.', tone: 'failed' };
      return { label: 'Ran by itself:', state: `Ended with a problem (error code ${m.exitCode})${took ? ` after ${took}` : ''}.`, tone: 'failed' };
    case 'stopped':
      return { label: 'Ran by itself:', state: `Stopped${m.note ? `: ${m.note}` : ''}${took ? ` after ${took}` : ''}.`, tone: 'off' };
    case 'cancelled':
      return { label: 'Not run:', state: m.note ? `${m.note[0].toUpperCase()}${m.note.slice(1)}.` : '', tone: 'off' };
    default:
      return { label: 'Command for later:', state: '', tone: 'off' };
  }
}

/**
 * The warning on a command card (or a Console run): when it runs in a branch's copy but Python may still load the
 * project's package from the person's own project folder, and Branch Space couldn't point it at the copy (see
 * server/ownImports.js): `m.codeWarning` (or its job's); and when it is meant to open a window but Branch Space
 * couldn't find the person's screen (see server/desktopEnv.js): its job's `screenWarning`. Already in plain words, or ''.
 */
export function codeWarning(m, job = null) {
  const pick = (w) => (typeof w === 'string' ? w : '');
  return [pick(m?.codeWarning ?? job?.codeWarning), pick(m?.screenWarning ?? job?.screenWarning)].filter(Boolean).join(' ');
}

/**
 * The "Switch the folder to <branch> and run" choice on a command card whose project folder has another branch open
 * (see Chats.switchFolderAndRun): `label` for the button, `hint` saying the folder stays switched, `title` for pointing
 * at it. Null when there is no such choice: the card isn't asking, there's no mismatch, or the command runs in a
 * branch's own copy rather than the project folder (only that folder is switched).
 */
export function switchChoice(m, branch) {
  if (!m?.mismatch || m.status !== 'asking' || m.checking || m.role === 'later' || m.where !== 'project' || !branch) return null;
  return {
    label: `Switch the folder to ${branch} and run`,
    hint: `“Switch the folder” leaves your project folder on ${branch} afterwards, until you move it again.`,
    title: `Open ${branch} in your project folder, then run the command there. The folder stays on ${branch} afterwards.`,
  };
}

/**
 * The note on a command card after its project folder was switched to the chat's branch for it (and, when its uncommitted
 * changes were committed on a new branch first, which one), or ''.
 */
export function switchedNote(m, branch) {
  const sw = m?.switched;
  if (!sw) return '';
  const from = sw.folderBranch ? `from ${sw.folderBranch} ` : '';
  const kept = sw.saved ? ` Its uncommitted changes were committed on the new branch ${sw.saved}.` : '';
  return `Your project folder was switched ${from}to ${branch} for this command, and stays on ${branch}.${kept}`;
}

/**
 * The warning on a command set up to run later (a card without the "Runs on" line) when the folder it runs in is on
 * another branch than the chat (`m.mismatch`, see folderMismatch in server/chatRuns.js), in plain words, or '' when there
 * is none. Waiting, it says what the folder has open; once it ran, where it ran. A command card in the chat says the
 * same in its "Runs on" line instead (see runOnLine).
 */
export function folderWarning(m, branch) {
  const mm = m?.mismatch;
  if (!mm) return '';
  const on = mm.folderBranch ? `the branch ${mm.folderBranch}` : `an older point (${String(mm.sha ?? '').slice(0, 7)}) that isn't on any branch`;
  const before = m.status === 'asking' || m.status === 'approved' || m.status === 'waiting' || m.status === 'queued';
  if (before) {
    const has = mm.folderBranch
      ? `Your project folder currently has branch ${mm.folderBranch} open, not ${branch}.`
      : `Your project folder currently has an older point (${String(mm.sha ?? '').slice(0, 7)}) open that isn't on any branch, not ${branch}.`;
    return `${has} The command runs on what the folder has, so it may not match what Claude looked at.`;
  }
  return `This ran in your project folder while it was on ${on}, not on ${branch}.`;
}
