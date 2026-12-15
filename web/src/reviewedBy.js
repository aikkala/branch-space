/**
 * Who has reviewed a PR, at a glance: each person's latest word on GitHub, and Claude's own review (how many findings,
 * whether it is still about the PR as it is now, and whether the findings were fixed since). The PR window's
 * "Reviewed by" line and the small Claude mark on the PR's line and in the open-PRs list are made from this. Pure, so
 * it can be tested without a browser.
 */

import { reviewFix, isReviewFix } from './reviewFix.js';
import { prBranchHere } from './reviewClash.js';

/** A person's latest verdict in plain words. */
export const PERSON_VERDICT = { approved: 'approved', changes: 'asked for changes', commented: 'commented' };

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Each person who reviewed the PR on GitHub with their latest verdict, from the window's "What people said" items
 * (see prConversation in server/github.js). As on GitHub, an approval or a request for changes stands until the same
 * person gives the other one: a comment made later doesn't take it back, and a review that was dismissed counts as a
 * comment only. Line comments count as commenting. The PR's own author is left out (GitHub doesn't let them review
 * their own PR; what they write there are replies). Resolves to [{ who, verdict, at }], in the order people first
 * reviewed, where verdict is 'approved', 'changes' or 'commented' and `at` is the time of their latest review.
 */
export function peopleReviews(conversation = [], { author = null } = {}) {
  const people = new Map();
  for (const item of conversation ?? []) {
    if (item?.kind !== 'review' && item?.kind !== 'line') continue;
    const who = item.author;
    if (!who || who === author) continue;
    const person = people.get(who) ?? { who, verdict: 'commented', at: null };
    const state = item.kind === 'review' ? String(item.state ?? '').toUpperCase() : 'COMMENTED';
    if (state === 'APPROVED') person.verdict = 'approved';
    else if (state === 'CHANGES_REQUESTED') person.verdict = 'changes';
    if (item.at && (!person.at || String(item.at) > String(person.at))) person.at = item.at;
    people.set(who, person);
  }
  return [...people.values()];
}

/**
 * The PR's newest version as far as the page knows: GitHub's list of open PRs first, else the PR record here (what
 * was last sent). `githubPrs` is that list ([{ number, headSha }]); `record` the PR record here, if any.
 */
export function prHeadFor(number, { githubPrs = [], record = null } = {}) {
  const gh = (githubPrs ?? []).find((p) => p?.number === number);
  return gh?.headSha ?? (record?.number === number ? record.headSha ?? null : null);
}

/**
 * The branch here PR `number` is followed on, as the review window's clash and fix boxes want it ({ branch, record,
 * vsBase, head, running, job }), or null when it isn't followed on a branch here. `state` is the project's live state.
 */
export function prHere(state, number) {
  const branch = state ? prBranchHere(state.prs, state.branches, number) : null;
  if (!branch) return null;
  return {
    branch,
    record: state.prs[branch],
    vsBase: state.prVsBase?.[branch] ?? null,
    head: state.branches.find((b) => b.name === branch)?.sha ?? null,
    running: state.jobs?.[branch]?.status === 'running',
    job: state.jobs?.[branch] ?? null,
  };
}

/**
 * What to say about Claude's review of a PR, or null when Claude hasn't reviewed it and isn't reviewing it now.
 * - `entry`: Claude's review entry ({ status, review, headSha, startedAt, endedAt }).
 * - `prHead`: the PR's newest version (its last commit), when known.
 * - `here`: the branch here the PR is followed on (see prHere), for Claude's fixes of the findings.
 * - `pr`: what else is known of the PR ({ state, fromFork }).
 * Resolves to { busy, reviewed, findings, outdated, fixed, failed, words, short, tooltip }:
 * - `busy`: 'reviewing' or 'fixing' while Claude does so (the pulsing dot), else null.
 * - `reviewed`: a finished review is there; `findings` how many things it found.
 * - `outdated`: the PR has newer work than the version Claude reviewed (other than Claude's own fixes).
 * - `fixed`: 'sent' when Claude fixed the findings after this review and the fixes went to the PR, 'here' when they
 *   wait on the branch here, else null.
 * - `failed`: the latest try at reviewing didn't finish.
 * - `words` for the PR window ("3 findings, fixed since"), `short` for the mark ("Claude: 3"), `tooltip` in full.
 */
export function claudeReviewSummary({ entry, prHead = null, here = null, pr = {} } = {}) {
  if (!entry) return null;
  const review = entry.review ?? null;
  const thinking = entry.status === 'thinking';
  if (!review && !thinking) return null;
  const job = here?.job ?? null;
  const fixing = isReviewFix(job) && (here.running || job.status === 'running');
  const busy = thinking ? 'reviewing' : fixing ? 'fixing' : null;
  const findings = review?.concerns?.length ?? 0;
  const failed = entry.status === 'failed';

  // Fixed since: Claude's fix of this review's findings, started after the review ended, changed the branch.
  let fixed = null;
  let onlyFixSince = false;
  if (review && !thinking && findings > 0 && isReviewFix(job) && job.startedAt && entry.endedAt && job.startedAt >= entry.endedAt) {
    const fix = reviewFix({ pr: { state: pr?.state ?? 'open', headSha: prHead, fromFork: pr?.fromFork }, entry, here });
    if (fix?.kind === 'fixed') fixed = 'here';
    else if (fix?.last === 'sent') fixed = 'sent';
    // Nothing but Claude's fixes came in since the review: the review is still about the rest of the PR.
    onlyFixSince = !!fixed && job.startSha === entry.headSha && (!prHead || prHead === here.head || prHead === entry.headSha);
  }
  const outdated = !!(review && !thinking && entry.headSha && prHead && entry.headSha !== prHead && !onlyFixSince);

  const result = !review ? null : findings ? plural(findings, 'finding', 'findings') : 'nothing found';
  const parts = [];
  if (result) parts.push(result);
  if (fixed === 'sent') parts.push('fixed since');
  if (fixed === 'here') parts.push('fixed since, not sent yet');
  if (outdated) parts.push('on an older version');
  if (failed) parts.push("the newer review didn't finish");
  let words = parts.join(', ');
  if (busy === 'reviewing') words = review ? `reviewing again… (last time: ${words})` : 'reviewing now…';
  else if (busy === 'fixing') words = `${words}, fixing them now…`;

  const short = !review ? 'Claude…' : fixed ? 'Claude: fixed' : `Claude: ${findings || 'none'}`;
  let tooltip;
  if (busy === 'reviewing' && !review) tooltip = 'Claude is reviewing this PR now';
  else {
    tooltip = `Claude reviewed this: ${result}`;
    if (fixed === 'sent') tooltip += ', and fixed them since';
    if (fixed === 'here') tooltip += ', and fixed them since (not sent to the PR yet)';
    if (outdated) tooltip += '. The PR has changed since, so this was on an older version';
    if (busy === 'reviewing') tooltip += '. Claude is reviewing it again now';
    if (busy === 'fixing') tooltip += '. Claude is fixing them now';
    tooltip += '. Only you see this unless you post it.';
  }
  return { busy, reviewed: !!review, findings, outdated, fixed, failed, words, short, tooltip };
}
