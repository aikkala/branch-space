import { usageStopLabel, usageStopText } from './usageStop.js';

/**
 * Is the work on a branch unfinished because Claude's job on it failed or was interrupted (e.g. the app was
 * closed while Claude was working)? Such branches are marked in the graph and need a confirmation before merging.
 *
 * Claude stopping part-way to ask a question counts too: its work isn't finished until it has the answer.
 *
 * Claude's usage limit stopping it is its own reason ('limit'), not a failure: it says on which account and when the
 * limit resets, and is drawn in its own colour.
 *
 * Returns null (finished, still running, or no job), or { reason: 'failed' | 'flagged' | 'interrupted' | 'stopped' | 'question' | 'limit', text, long }.
 */
export function unfinishedWork(job) {
  if (job?.status === 'limit') {
    return {
      reason: 'limit',
      text: usageStopLabel(job),
      long: `${usageStopText(job)}. The work so far is kept on this branch, and Claude can carry on from where it stopped.`,
    };
  }
  if (job?.status === 'question') {
    return {
      reason: 'question',
      text: 'Unfinished · Claude has a question',
      long: 'Claude stopped part-way to ask you something, so the work here isn\'t finished yet. Answer it in the branch\'s chat and Claude carries on.',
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
