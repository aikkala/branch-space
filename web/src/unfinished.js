/**
 * Is the work on a branch unfinished because Claude's job on it failed or was interrupted (e.g. the app was
 * closed while Claude was working)? Such branches are marked in the graph and need a confirmation before merging.
 *
 * Returns null (finished, still running, or no job), or { reason: 'failed' | 'interrupted', text, long }.
 */
export function unfinishedWork(job) {
  if (job?.status === 'failed') {
    return {
      reason: 'failed',
      text: 'Unfinished · Claude failed',
      long: "Claude's work on this branch failed part-way, so it may be unfinished or broken.",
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
  return !!unfinishedWork(job) && job.kind !== 'catch-up';
}

/**
 * After "Continue this task" started Claude on `newBranch`, should we ask whether to remove the old attempt on
 * `oldBranch`? Only when the work went on elsewhere (the new branch has everything the old one had, so removing the
 * old one loses nothing) and never for the main line.
 */
export function offerRemoveOld(oldBranch, newBranch, defaultBranch) {
  return !!oldBranch && !!newBranch && newBranch !== oldBranch && oldBranch !== defaultBranch;
}
