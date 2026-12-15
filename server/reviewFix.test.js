// What the review window's "Fix these with Claude" box says. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewFix, isReviewFix } from '../web/src/reviewFix.js';
import { reviewClash } from '../web/src/reviewClash.js';

const pr = { state: 'open', headSha: 'aaa' };
const review = { concerns: [{ level: 'high', title: 'A' }, { level: 'low', title: 'B' }] };
const entry = { status: 'done', headSha: 'aaa', review };
const record = { number: 13, state: 'open', headSha: 'aaa' };
const fixJob = (patch = {}) => ({ purpose: 'review-fix', status: 'done', startSha: 'aaa', activity: null, ...patch });

test('nothing to fix without a finished review, or once the PR is closed', () => {
  assert.equal(reviewFix({ pr, entry: null }), null);
  assert.equal(reviewFix({ pr, entry: { status: 'failed', review: null } }), null);
  assert.equal(reviewFix({ pr, entry: { ...entry, status: 'thinking' } }), null, 'not while Claude reviews again');
  assert.equal(reviewFix({ pr: { ...pr, state: 'merged' }, entry }), null);
});

test('a finished review can be fixed: on a new branch, or on the branch here', () => {
  assert.deepEqual(reviewFix({ pr, entry }), { kind: 'ready', branch: null, fromFork: false, outdated: false, findings: 2, activity: null, last: null });
  const here = { branch: 'greeting', record, head: 'aaa', running: false, job: null };
  assert.equal(reviewFix({ pr, entry, here }).branch, 'greeting');
  assert.equal(reviewFix({ pr, entry, here: { ...here, job: { status: 'done', purpose: undefined } } }).kind, 'ready', 'finished other work does not stop it');
});

test("while Claude sorts out a clash (or waits with a question about it), the fix can't be started", () => {
  const here = { branch: 'greeting', record, head: 'aaa', running: true, job: { status: 'running', purpose: undefined, activity: 'Merging' } };
  const busy = reviewFix({ pr, entry, here });
  assert.equal(busy.kind, 'blocked');
  assert.equal(busy.waiting, false);
  assert.equal(busy.branch, 'greeting');
  const asking = reviewFix({ pr, entry, here: { ...here, running: false, job: { status: 'question', purpose: undefined } } });
  assert.equal(asking.kind, 'blocked');
  assert.equal(asking.waiting, true);
  assert.equal(reviewFix({ pr, entry, here: { ...here, running: false, job: { status: 'failed' } } }).kind, 'ready');
});

test('warns when the PR has newer work than the version Claude reviewed', () => {
  assert.equal(reviewFix({ pr: { ...pr, headSha: 'bbb' }, entry }).outdated, true);
  assert.equal(reviewFix({ pr, entry }).outdated, false);
  assert.equal(reviewFix({ pr: { ...pr, headSha: 'bbb' }, entry: { ...entry, headSha: null } }).outdated, false, 'unknown is not outdated');
});

test("a PR from someone else's copy says so", () => {
  assert.equal(reviewFix({ pr: { ...pr, fromFork: true }, entry }).fromFork, true);
  assert.equal(reviewFix({ pr, entry, here: { branch: 'pr-13-main', record: { ...record, fromFork: true }, head: 'aaa', job: null } }).fromFork, true);
});

test('follows the fix: working, a question, waiting to be sent, then sent', () => {
  const here = { branch: 'greeting', record, head: 'aaa', running: true, job: fixJob({ status: 'running', activity: 'Running the tests' }) };
  const working = reviewFix({ pr, entry, here });
  assert.equal(working.kind, 'working');
  assert.equal(working.activity, 'Running the tests');
  assert.equal(reviewFix({ pr, entry, here: { ...here, running: false, job: fixJob({ status: 'question' }) } }).kind, 'question');

  const fixed = reviewFix({ pr, entry, here: { ...here, running: false, head: 'ccc', job: fixJob() } });
  assert.equal(fixed.kind, 'fixed', 'new commits that GitHub does not have yet');
  const sent = reviewFix({ pr: { ...pr, headSha: 'ccc' }, entry, here: { ...here, running: false, head: 'ccc', record: { ...record, headSha: 'ccc' }, job: fixJob() } });
  assert.equal(sent.kind, 'ready');
  assert.equal(sent.last, 'sent');
  assert.equal(sent.outdated, true, 'the review is now older than the PR');
});

test("says when Claude's last fix didn't finish or changed nothing", () => {
  const here = { branch: 'greeting', record, head: 'aaa', running: false };
  assert.equal(reviewFix({ pr, entry, here: { ...here, job: fixJob({ status: 'failed' }) } }).last, 'unfinished');
  assert.equal(reviewFix({ pr, entry, here: { ...here, job: fixJob({ status: 'stopped' }) } }).last, 'unfinished');
  const unchanged = reviewFix({ pr, entry, here: { ...here, job: fixJob() } });
  assert.equal(unchanged.kind, 'ready');
  assert.equal(unchanged.last, 'unchanged');
});

test("Claude fixing the review's findings isn't shown as sorting out a clash", () => {
  assert.equal(isReviewFix(fixJob()), true);
  assert.equal(isReviewFix({ purpose: 'pr' }), false);
  const here = { branch: 'greeting', record, head: 'aaa', running: true, vsBase: { status: 'clean' } };
  assert.equal(reviewClash({ pr: { ...pr, base: 'main' }, here: { ...here, job: fixJob({ status: 'running' }) } }), null);
  assert.equal(reviewClash({ pr: { ...pr, base: 'main' }, here: { ...here, job: { status: 'running', kind: 'catch-up' } } }).kind, 'working');
});
