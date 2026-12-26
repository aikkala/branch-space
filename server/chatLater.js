// A command the chat sets up to run by itself later, once some running work has finished ("when the render is done,
// turn the computer off", "when this branch's work is finished, push it", "when everything is done, send me an email").
// Claude writes a ```when-done block in its reply; the person approves it once, in the chat, and from then on Branch
// Space alone runs exactly that command when the time comes: no Claude, and nobody needs to be at the computer.

import { takeBlocks } from './chatBlocks.js';
import { changedNote } from './chatRuns.js';

const MAX_COMMAND = 2000;

/** How long nothing may run anywhere before "everything is done" counts (work often starts again right away). */
export const SETTLE_MS = 60_000;

/**
 * The words Claude may use for what to wait for, made into work (Claude's task on the branch), command (the latest
 * command of the chat), job (the latest job asked for in the chat) or everything (null when it can't be told).
 */
export function waitKind(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return null;
  if (/\b(everything|all|every)\b/.test(t)) return 'everything';
  if (/\bjobs?\b/.test(t)) return 'job';
  if (/\b(command|script|run|render)\b/.test(t)) return 'command';
  if (/\b(work|build|branch|claude|task)\b/.test(t)) return 'work';
  return null;
}

const yes = (text) => /^(yes|y|true|on|1)\b/i.test(String(text ?? '').trim());

/**
 * A ```when-done block Claude wrote, read into { command, wait, onlyIfOk }, or null when it has no usable command.
 * Each block has `wait: work | command | job | everything`, optionally `only if it worked: yes`, and `run: <the command>` (a
 * block without a `run:` line uses its other lines as the command); `wait` is null when the block didn't say what to
 * wait for in a way the app understands.
 */
export function laterBlock({ info, body }) {
  if (info.trim()) return null; // (only a bare ```when-done line opens one)
  let wait = null;
  let waitGiven = false;
  let onlyIfOk = false;
  let command = null;
  const rest = [];
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const kv = /^(wait(?: for)?|after|when|only if it worked|only if ok|if it worked|run|command)\s*:\s*(.*)$/i.exec(line);
    if (!kv) {
      rest.push(line);
      continue;
    }
    const key = kv[1].toLowerCase();
    if (key === 'run' || key === 'command') command = kv[2].trim();
    else if (key.startsWith('wait') || key === 'after' || key === 'when') {
      waitGiven = true;
      wait = waitKind(kv[2]);
    } else onlyIfOk = yes(kv[2]);
  }
  command = (command ?? rest.join(' ')).replace(/^\$\s+/, '').trim();
  if (!command || command.length > MAX_COMMAND) return null;
  return { command, wait: waitGiven ? wait : null, onlyIfOk };
}

/** The block names for a command to run later, and how each is read (see takeBlocks in chatBlocks.js). */
export const LATER_BLOCKS = { 'when-done': laterBlock, later: laterBlock, after: laterBlock };

/**
 * Take the commands Claude set up to run later (```when-done blocks, see laterBlock) out of its reply. Returns
 * { text: the reply without them, laters: [{ command, wait, onlyIfOk }] }.
 */
export function takeLaters(reply) {
  const { text, found } = takeBlocks(reply, LATER_BLOCKS);
  return { text, laters: found.map((f) => f.value) };
}

const PLATFORM = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' };

/**
 * How Claude sets up a command that Branch Space runs by itself once some work has finished (`working`: Claude is
 * working on this branch right now, so its end can be waited for; null when each message says so instead, which keeps
 * the chat's system prompt the same from turn to turn, see workingNote in chat.js; `building`: this is the side chat
 * while it builds).
 */
export function laterHowTo({ working = false, building = false, platform = process.platform } = {}) {
  return [
    'You can also set up a command that Branch Space runs by itself later, once some running work has finished, for',
    'example to turn the computer off when a long job is done, to push the branch when the work on it is finished,',
    'or to send an email when everything is done. Only do this when the person asks for it. Put it in this block in',
    'your reply, one command per block:',
    '\n```when-done\nwait: <work, command, job or everything>\nonly if it worked: <yes or no>\nrun: <the command, on one line>\n```\n',
    '`wait: work` waits until Claude\'s task on this branch has finished',
    working == null
      ? '(only possible while Claude is working on this branch; each message says whether it is).'
      : working ? '(Claude is working on it right now).' : '(only possible while Claude is working on this branch, which it is not right now).',
    '`wait: command` waits for the latest command run from this chat (put its run block before this one in the same',
    'reply if it hasn\'t been asked for yet).',
    '`wait: job` waits for the latest job asked for in this chat, however long it waits in the queue first (put its job',
    'block before this one in the same reply if it hasn\'t been asked for yet).',
    '`wait: everything` waits until nothing at all is running in Branch Space any more, in any open project (Claude\'s',
    'work, commands, jobs, reviews), for a minute.',
    'With `only if it worked: yes` it runs only if that work ended well (no effect for everything). If the work is',
    'stopped instead of finishing, the command is not run.',
    building ? 'You cannot run commands now, but you can set one up like this: it runs only after the work has finished.' : '',
    'The person approves it once, in the chat; after that the app runs exactly that command at the time, without you',
    'and with nobody needed at the computer, so it must work on its own without asking anything or waiting for input,',
    `in ${building ? 'a copy of the branch' : 'the folder where the chat\'s commands run'} on this computer`,
    `(${PLATFORM[platform] ?? platform}). Look for the project's own scripts first; say plainly what the command will`,
    'do, and mention anything that may stop it working unattended (for example turning the computer off may need a',
    'permission). You will not see its output.',
  ].filter(Boolean).join(' ');
}

/** Whether a queued command (a 'later' message) can still change: waiting for approval, waiting or running. */
export const laterLive = (m) => m?.role === 'later' && ['asking', 'waiting', 'running'].includes(m.status);

/**
 * Whether the work a waiting command `m` waits for has finished. Given what is going on now:
 * - `work`: the status of Claude's work on the branch (running, question, limit, done, failed, stopped, …) or null;
 * - `run`: the command message from the chat it waits for, or null when it isn't there any more;
 * - `busy`: how many things are running in Branch Space (for everything);
 * - `now`, `settle`: everything counts as done once nothing has run for `settle` ms.
 * Returns { go: true } (run it now), { cancel: why } (never run it), or { wait: true, idleSince }.
 */
export function laterCheck(m, { work = null, run = null, busy = 0, now = Date.now(), settle = SETTLE_MS } = {}) {
  const ended = (ok, failedWhy) => (ok || !m.onlyIfOk ? { go: true } : { cancel: failedWhy });
  if (m.wait === 'work') {
    // (Paused on a question, or stopped by Claude's usage limit or a sign-in that ended, the work carries on later: it isn't over.)
    if (work === 'running' || work === 'question' || work === 'limit' || work === 'signedout') return { wait: true, idleSince: null };
    if (work === 'done') return { go: true };
    if (work === 'failed') return ended(false, 'Claude\'s work ended without finishing everything');
    if (work === 'skipped') return { cancel: 'Claude skipped the task, so there was no work to finish' };
    if (work === 'stopped' || work === 'interrupted') return { cancel: 'Claude\'s work was stopped before it finished' };
    return { cancel: 'Claude\'s work on this branch isn\'t there any more' };
  }
  if (m.wait === 'command' || m.wait === 'job') {
    const what = m.wait === 'job' ? 'job' : 'command';
    if (!run) return { cancel: `the ${what} it waited for isn't in the chat any more` };
    if (['asking', 'approved', 'queued', 'running'].includes(run.status)) return { wait: true, idleSince: null };
    if (run.status === 'done') return { go: true };
    if (run.status === 'failed') return ended(false, `the ${what} it waited for ended with a problem`);
    if (run.status === 'skipped') return { cancel: `the ${what} it waited for was not run` };
    if (run.status === 'stopped' && run.startedAt == null && run.queuedAt != null) return { cancel: `the ${what} it waited for was taken out of the queue before it ran` };
    return { cancel: `the ${what} it waited for was stopped before it finished` };
  }
  if (m.wait === 'everything') {
    if (busy > 0) return { wait: true, idleSince: null };
    const since = m.idleSince ?? now;
    if (now - since >= settle) return { go: true };
    return { wait: true, idleSince: since };
  }
  return { cancel: 'it doesn\'t say what to wait for' };
}

/** What Claude is told, in the conversation so far, about a command it set up to run later. */
export function laterSaid(m) {
  const when = { work: "Claude's task on this branch finished", command: 'the command finished', job: 'the job finished', everything: 'everything was done' }[m.wait] ?? 'some work finished';
  const how = {
    asking: 'the person has not approved it yet',
    waiting: 'the person approved it and it is waiting',
    running: 'it is running now',
    done: `it ran and finished with exit code ${m.exitCode}`,
    failed: m.exitCode == null ? `it could not be set up or started (${m.error ?? 'unknown error'})` : `it ran and failed with exit code ${m.exitCode}`,
    stopped: 'it was stopped while it ran',
    cancelled: `it was not run${m.note ? ` (${m.note})` : ''}`,
  }[m.status] ?? m.status;
  return `(Set up \`${m.command}\`${changedNote(m)} to run by itself once ${when}: ${how})`;
}
