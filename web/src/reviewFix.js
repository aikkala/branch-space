/**
 * Having Claude fix the findings from its review of a PR: what the "Fix these with Claude" box in the review window
 * says. Pure, so it can be tested without a browser.
 */

/** The work on a branch is Claude fixing the findings from a review (see /prs/:number/fix-review). */
export const isReviewFix = (job) => job?.purpose === 'review-fix';

/**
 * What to show about fixing the findings of Claude's review, or null when there is nothing to fix (no finished
 * review, or the PR isn't open).
 * - `pr`: the PR as the review window has it ({ state, headSha, fromFork }).
 * - `entry`: Claude's review entry ({ status, review, headSha }).
 * - `here`: the branch here the PR is followed on, if any: { branch, record (its PR record), head (its newest
 *   commit), running, job (the latest job there) }.
 * Resolves to { kind, branch, fromFork, outdated, findings, activity, waiting, last }, where kind is
 * 'ready' (the button can be pressed), 'blocked' (other work, such as sorting out a clash, is running or waiting for an
 * answer on `branch`, so the button is off until it is done), 'working' (Claude is fixing them on `branch`), 'question' (Claude stopped to
 * ask something there) or 'fixed' (the fixes are on `branch` here but not sent to the PR yet). `last` says how
 * Claude's last fix ended when the box is ready again: 'unfinished', 'unchanged' (it changed nothing) or 'sent'.
 */
export function reviewFix({ pr, entry, here } = {}) {
  if (pr?.state && pr.state !== 'open') return null;
  const review = entry?.review;
  if (!review || entry.status === 'thinking') return null;
  const findings = review.concerns?.length ?? 0;
  const fromFork = !!(pr?.fromFork || here?.record?.fromFork);
  const branch = here?.branch ?? null;
  // The PR has newer work than the version Claude reviewed.
  const outdated = !!(entry.headSha && pr?.headSha && entry.headSha !== pr.headSha);
  const out = { kind: 'ready', branch, fromFork, outdated, findings, activity: null, last: null };
  const job = branch ? here.job : null;
  if (!isReviewFix(job)) {
    // Another job (say, sorting out a clash) is busy or waiting on the branch: the server would refuse a second one.
    if (job && (here.running || job.status === 'running' || job.status === 'question')) {
      return { ...out, kind: 'blocked', activity: job.status === 'question' ? null : job.activity ?? null, waiting: job.status === 'question' && !here.running };
    }
    return out;
  }
  if (here.running || job.status === 'running') return { ...out, kind: 'working', activity: job.activity ?? null };
  if (job.status === 'question') return { ...out, kind: 'question' };
  if (job.status !== 'done') return { ...out, last: 'unfinished' };
  const changed = !!(here.head && job.startSha && here.head !== job.startSha);
  if (!changed) return { ...out, last: 'unchanged' };
  const unsent = !!(here.head && here.record?.headSha && here.head !== here.record.headSha);
  return unsent ? { ...out, kind: 'fixed' } : { ...out, last: 'sent' };
}
