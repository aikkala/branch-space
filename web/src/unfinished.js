import { signedOutText } from './signInNotice.js';
import { usageStopLabel, usageStopText } from './usageStop.js';
import { planProgress } from './planProgress.js';
import { firstLinePlain } from './markdown.js';

/**
 * Is the work on a branch unfinished because Claude's job on it failed or was interrupted (e.g. the app was
 * closed while Claude was working)? Such branches are marked in the graph and need a confirmation before merging.
 *
 * Claude stopping part-way to ask a question counts too: its work isn't finished until it has the answer.
 *
 * Claude's usage limit stopping it is its own reason ('limit'), not a failure: it says on which account and when the
 * limit resets, and is drawn in its own colour. So is its account being signed out ('signedout'). `waits` marks both:
 * nothing went wrong with the work, it waits for Claude.
 *
 * Returns null (finished, still running, or no job), or { reason: 'failed' | 'flagged' | 'notstarted' | 'interrupted' | 'stopped' | 'question' | 'limit' | 'signedout', text, long, waits? }.
 */
export function unfinishedWork(job) {
  if (job?.status === 'limit') {
    return {
      reason: 'limit',
      waits: true,
      text: usageStopLabel(job),
      long: `${usageStopText(job)}. The work so far is kept on this branch, and Claude can carry on from where it stopped.`,
    };
  }
  if (job?.status === 'signedout') {
    return {
      reason: 'signedout',
      waits: true,
      text: 'Claude was signed out',
      long: `${signedOutText(job)}. The work so far is kept on this branch, and Claude can carry on from where it stopped once you sign in again.`,
    };
  }
  if (job?.status === 'question') {
    return {
      reason: 'question',
      text: 'Unfinished · Claude has a question',
      long: 'Claude stopped part-way to ask you something, so the work here isn\'t finished yet. Answer it in the branch\'s chat and Claude carries on.',
    };
  }
  if (job?.status === 'failed' && job.notStarted && !job.unfinishedReason) {
    // Failed before Claude did anything: nothing on the branch changed. The summary says what went wrong.
    const why = firstLinePlain(job.summary ?? '').trim();
    return {
      reason: 'notstarted',
      text: "Claude didn't start",
      long: `Claude didn't start on this task, so nothing was changed.${why ? ` ${why}` : ''} Fix that, then use Continue or start the task again.`,
    };
  }
  if (job?.status === 'failed' && job.unfinishedReason) {
    return {
      reason: 'flagged',
      text: 'Unfinished · Claude says it isn\'t done',
      long: `Claude says its work on this branch isn't finished: ${job.unfinishedReason}`,
    };
  }
  if (job?.status === 'failed') {
    return {
      reason: 'failed',
      text: 'Unfinished · Claude failed',
      long: "Claude's work on this branch failed part-way, so it may be unfinished or broken.",
    };
  }
  if (job?.status === 'stopped') {
    return {
      reason: 'stopped',
      text: 'Unfinished · You stopped Claude',
      long: 'You stopped Claude before it finished, so the work may be unfinished.',
    };
  }
  if (job?.status === 'interrupted') {
    return {
      reason: 'interrupted',
      text: 'Unfinished · Claude was interrupted',
      long: 'Claude was stopped before it finished (for example, the app was closed), so the work may be unfinished.',
    };
  }
  return null;
}

/** Why Claude stopped, in a few words, for unfinishedLine: "ran out of usage", "was stopped by you". */
const STOP_WORDS = {
  limit: 'ran out of usage',
  signedout: 'was signed out',
  question: 'stopped to ask you something',
  flagged: 'says it isn\'t done',
  notstarted: "didn't start",
  failed: 'failed part-way',
  stopped: 'was stopped by you',
  interrupted: 'was interrupted',
};

/**
 * The chip beside an unfinished branch's name at the top of its panel, in place of "Merges cleanly into main", which
 * made unfinished work look finished: { text, className, title }, or null when the work isn't unfinished (or is in
 * the main line already, or Claude works on it). `status`: the branch's status against the main line ('clean',
 * 'conflict', …); clashes are still said, a clean merge only in the hover text.
 */
export function unfinishedChip(job, status, defaultBranch = 'main') {
  const why = unfinishedWork(job);
  // (A task that never started has nothing on its branch, which reads as "merged": it says it didn't start instead.)
  if (!why || (status === 'merged' && why.reason !== 'notstarted') || status === 'running') return null;
  const into = defaultBranch ?? 'main';
  const merge = why.reason === 'notstarted' ? '' : status === 'conflict'
    ? ` Its changes so far clash with ${into}.`
    : status === 'clean' ? ` Its changes so far would merge into ${into} without clashes, but the work isn't done.` : '';
  return {
    text: `${why.reason === 'limit' ? 'Out of usage' : why.reason === 'signedout' ? 'Signed out' : why.reason === 'notstarted' ? "Claude didn't start" : 'Unfinished'}${status === 'conflict' ? ' · has clashes' : ''}`,
    className: why.waits ? 'unfinished out-of-usage' : 'unfinished',
    title: `${why.long}${merge}`,
  };
}

/**
 * One line saying what is unfinished, for the branch panel's "Into main" card, where a PR or a merge would take the
 * work in as it is: "Claude ran out of usage on “Make the greeting excited…”, with 1 of 3 planned steps done." Null
 * when the work isn't unfinished.
 */
export function unfinishedLine(job, max = 60) {
  const why = unfinishedWork(job);
  if (!why) return null;
  // (Without its closing full stop: the sentence has its own.)
  const asked = firstLinePlain(job.originalPrompt ?? job.prompt ?? '').trim().replace(/[.\s]+$/, '');
  const task = asked ? ` on “${asked.length > max ? `${asked.slice(0, max - 1).trimEnd()}…` : asked}”` : '';
  const p = planProgress(job);
  const progress = p ? `, with ${p.done} of ${p.total} planned ${p.total === 1 ? 'step' : 'steps'} done` : '';
  return `Claude ${STOP_WORDS[why.reason] ?? 'stopped'}${task}${progress}.`;
}

/**
 * Can this unfinished job be continued ("Continue this task", on the same branch)? Not for PR catch-ups, which work on
 * the existing branch. Keep in step with canContinue in server/continue.js, which checks it again.
 */
export function canContinue(job) {
  const why = unfinishedWork(job);
  return !!why && why.reason !== 'question' && job.kind !== 'catch-up'; // a question is answered instead
}

/** Can this unfinished task be started over from another branch? Keep in step with canRestart in server/continue.js. */
export function canRestart(job) {
  return canContinue(job) && (job.kind ?? 'task') === 'task';
}

/**
 * After "Continue this task" started Claude on `newBranch`, should we ask whether to remove the old attempt on
 * `oldBranch`? Only when the work went on elsewhere (the new branch has everything the old one had, so removing the
 * old one loses nothing) and never for the main line.
 */
export function offerRemoveOld(oldBranch, newBranch, defaultBranch) {
  return !!oldBranch && !!newBranch && newBranch !== oldBranch && oldBranch !== defaultBranch;
}
