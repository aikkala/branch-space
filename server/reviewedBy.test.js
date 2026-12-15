// Who has reviewed a PR: the PR window's "Reviewed by" line and the small Claude mark. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { peopleReviews, claudeReviewSummary, prHeadFor, prHere, PERSON_VERDICT } from '../web/src/reviewedBy.js';

const review = { concerns: [{ level: 'high', title: 'A' }, { level: 'low', title: 'B' }, { level: 'low', title: 'C' }] };
const entry = { status: 'done', headSha: 'aaa', review, startedAt: 100, endedAt: 200 };
const fixJob = (patch = {}) => ({ purpose: 'review-fix', status: 'done', startSha: 'aaa', startedAt: 300, ...patch });
const here = (patch = {}) => ({ branch: 'feature/x', record: { number: 7, state: 'open', headSha: 'aaa' }, head: 'aaa', running: false, job: null, ...patch });

test("people's latest verdicts, in plain words, without the PR's author", () => {
  const conversation = [
    { kind: 'comment', author: 'carol', at: '2026-12-01T09:00:00Z' },
    { kind: 'review', author: 'bob', state: 'CHANGES_REQUESTED', at: '2026-12-01T10:00:00Z' },
    { kind: 'review', author: 'dana', state: 'COMMENTED', at: '2026-12-01T11:00:00Z' },
    { kind: 'line', author: 'erin', at: '2026-12-01T11:30:00Z' },
    { kind: 'line', author: 'alice', at: '2026-12-01T11:45:00Z' },
    { kind: 'review', author: 'bob', state: 'APPROVED', at: '2026-12-02T10:00:00Z' },
    { kind: 'review', author: 'bob', state: 'COMMENTED', at: '2026-12-03T10:00:00Z' },
  ];
  const people = peopleReviews(conversation, { author: 'alice' });
  assert.deepEqual(people.map((p) => [p.who, p.verdict]), [['bob', 'approved'], ['dana', 'commented'], ['erin', 'commented']],
    'a later comment keeps the approval; plain comments are not reviews; the author is left out');
  assert.equal(people[0].at, '2026-12-03T10:00:00Z', 'the time of their latest review');
  assert.equal(PERSON_VERDICT.changes, 'asked for changes');
});

test('a dismissed review counts as a comment, and asking for changes after approving wins', () => {
  assert.deepEqual(peopleReviews([{ kind: 'review', author: 'bob', state: 'DISMISSED', at: '1' }]).map((p) => p.verdict), ['commented']);
  const later = [
    { kind: 'review', author: 'bob', state: 'APPROVED', at: '1' },
    { kind: 'review', author: 'bob', state: 'CHANGES_REQUESTED', at: '2' },
  ];
  assert.deepEqual(peopleReviews(later).map((p) => p.verdict), ['changes']);
  assert.deepEqual(peopleReviews([]), []);
  assert.deepEqual(peopleReviews(undefined), []);
});

test('nothing to say about Claude before it has reviewed', () => {
  assert.equal(claudeReviewSummary({ entry: null }), null);
  assert.equal(claudeReviewSummary({ entry: { status: 'failed', review: null } }), null);
});

test('a finished, current review: the number of findings, or nothing found', () => {
  const s = claudeReviewSummary({ entry, prHead: 'aaa' });
  assert.equal(s.findings, 3);
  assert.equal(s.outdated, false);
  assert.equal(s.fixed, null);
  assert.equal(s.busy, null);
  assert.equal(s.words, '3 findings');
  assert.equal(s.short, 'Claude: 3');
  assert.match(s.tooltip, /^Claude reviewed this: 3 findings\. Only you see this/);
  const none = claudeReviewSummary({ entry: { ...entry, review: { concerns: [] } }, prHead: 'aaa' });
  assert.equal(none.words, 'nothing found');
  assert.equal(none.short, 'Claude: none');
  assert.equal(claudeReviewSummary({ entry: { ...entry, review: { concerns: [{}] } } }).words, '1 finding');
});

test('a review of an older version says so', () => {
  const s = claudeReviewSummary({ entry, prHead: 'bbb' });
  assert.equal(s.outdated, true);
  assert.equal(s.words, '3 findings, on an older version');
  assert.match(s.tooltip, /older version/);
  assert.equal(claudeReviewSummary({ entry, prHead: null }).outdated, false, 'not when the newest version is unknown');
});

test('findings fixed with Claude after the review: sent to the PR, or still waiting here', () => {
  // Sent: the PR now ends at the fixed version, which is all that changed since the review.
  const sent = claudeReviewSummary({ entry, prHead: 'fff', here: here({ head: 'fff', record: { number: 7, state: 'open', headSha: 'fff' }, job: fixJob() }) });
  assert.equal(sent.fixed, 'sent');
  assert.equal(sent.outdated, false, "Claude's own fixes don't make the review out of date");
  assert.equal(sent.words, '3 findings, fixed since');
  assert.equal(sent.short, 'Claude: fixed');
  // Waiting here: the branch here has the fixes, the PR doesn't yet.
  const waiting = claudeReviewSummary({ entry, prHead: 'aaa', here: here({ head: 'fff', job: fixJob() }) });
  assert.equal(waiting.fixed, 'here');
  assert.equal(waiting.words, '3 findings, fixed since, not sent yet');
  // Someone else added work after the fixes were sent: still fixed, but on an older version too.
  const more = claudeReviewSummary({ entry, prHead: 'ggg', here: here({ head: 'fff', record: { number: 7, state: 'open', headSha: 'fff' }, job: fixJob() }) });
  assert.equal(more.fixed, 'sent');
  assert.equal(more.words, '3 findings, fixed since, on an older version');
});

test('a fix from before this review, or one that changed nothing, is not "fixed since"', () => {
  const before = claudeReviewSummary({ entry, prHead: 'aaa', here: here({ head: 'fff', job: fixJob({ startedAt: 50 }) }) });
  assert.equal(before.fixed, null);
  const unchanged = claudeReviewSummary({ entry, prHead: 'aaa', here: here({ head: 'aaa', job: fixJob() }) });
  assert.equal(unchanged.fixed, null);
  const unfinished = claudeReviewSummary({ entry, prHead: 'aaa', here: here({ head: 'fff', job: fixJob({ status: 'failed' }) }) });
  assert.equal(unfinished.fixed, null);
});

test('while Claude reviews or fixes, it is busy (the pulsing dot)', () => {
  const first = claudeReviewSummary({ entry: { status: 'thinking', review: null, headSha: null } });
  assert.equal(first.busy, 'reviewing');
  assert.equal(first.reviewed, false);
  assert.equal(first.words, 'reviewing now…');
  assert.equal(first.short, 'Claude…');
  const again = claudeReviewSummary({ entry: { ...entry, status: 'thinking', headSha: null }, prHead: 'bbb' });
  assert.equal(again.busy, 'reviewing');
  assert.equal(again.outdated, false);
  assert.equal(again.words, 'reviewing again… (last time: 3 findings)');
  const fixing = claudeReviewSummary({ entry, prHead: 'aaa', here: here({ running: true, job: fixJob({ status: 'running' }) }) });
  assert.equal(fixing.busy, 'fixing');
  assert.equal(fixing.words, '3 findings, fixing them now…');
  // Another kind of work on the branch (sorting out a clash) is not Claude fixing the findings.
  const clash = claudeReviewSummary({ entry, prHead: 'aaa', here: here({ running: true, job: { purpose: 'pr-clash', status: 'running' } }) });
  assert.equal(clash.busy, null);
});

test("a newer review that didn't finish keeps the earlier result and says so", () => {
  const s = claudeReviewSummary({ entry: { ...entry, status: 'failed' }, prHead: 'aaa' });
  assert.equal(s.failed, true);
  assert.equal(s.words, "3 findings, the newer review didn't finish");
});

test("the PR's newest version: GitHub's list first, else what was last sent from here", () => {
  assert.equal(prHeadFor(7, { githubPrs: [{ number: 7, headSha: 'gh' }], record: { number: 7, headSha: 'rec' } }), 'gh');
  assert.equal(prHeadFor(7, { githubPrs: [], record: { number: 7, headSha: 'rec' } }), 'rec');
  assert.equal(prHeadFor(7, { githubPrs: [{ number: 8, headSha: 'x' }], record: { number: 8, headSha: 'y' } }), null);
  assert.equal(prHeadFor(7), null);
});

test('the branch here a PR is followed on, with its latest job', () => {
  const state = {
    prs: { 'feature/x': { number: 7, state: 'open', headSha: 'aaa' }, gone: { number: 9, state: 'open' } },
    branches: [{ name: 'feature/x', sha: 'bbb' }],
    jobs: { 'feature/x': { status: 'running', purpose: 'review-fix' } },
    prVsBase: {},
  };
  assert.deepEqual(prHere(state, 7), {
    branch: 'feature/x', record: state.prs['feature/x'], vsBase: null, head: 'bbb', running: true, job: state.jobs['feature/x'],
  });
  assert.equal(prHere(state, 9), null, 'a PR record whose branch is gone');
  assert.equal(prHere(null, 7), null);
});
