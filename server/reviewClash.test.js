// What the review view says about a PR that clashes. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewClash, acceptHold, prBranchHere, cantSendTo } from '../web/src/reviewClash.js';

const pr = { state: 'open', base: 'main', mergeable: 'MERGEABLE', headSha: 'aaa' };

test('a PR that fits says nothing; one that clashes says so, from any source', () => {
  assert.equal(reviewClash({ pr, check: { status: 'clean', files: [] } }), null);
  assert.equal(reviewClash({ pr: { ...pr, state: 'merged', mergeable: 'CONFLICTING' } }), null, 'only open PRs');

  const fromCheck = reviewClash({ pr, check: { status: 'conflict', files: ['a.txt'], against: 'origin/main' } });
  assert.deepEqual([fromCheck.kind, fromCheck.files, fromCheck.against, fromCheck.branch], ['clash', ['a.txt'], 'origin/main', null]);

  const fromGithub = reviewClash({ pr: { ...pr, mergeable: 'CONFLICTING' } });
  assert.deepEqual([fromGithub.kind, fromGithub.files, fromGithub.against], ['clash', [], 'main']);
  assert.equal(reviewClash({ pr, lineClash: true }).kind, 'clash', 'the dashed line drawn as clashing');
  assert.equal(reviewClash({ pr: { ...pr, mergeable: 'CONFLICTING', fromFork: true } }).fromFork, true);
});

test("with the PR's branch here, the app's own check of it is the newest word", () => {
  const record = { number: 4, state: 'open', base: 'main', headSha: 'aaa', remote: 'origin' };
  const clash = { status: 'conflict', files: ['b.txt'], against: 'origin/main' };
  const here = { branch: 'feature', record, vsBase: clash, head: 'aaa' };
  assert.deepEqual(
    (({ kind, files, branch }) => ({ kind, files, branch }))(reviewClash({ pr, here })),
    { kind: 'clash', files: ['b.txt'], branch: 'feature' },
  );
  assert.equal(reviewClash({ pr, here: { ...here, running: true } }).kind, 'working');

  // Claude sorted it out here; GitHub still has the old version.
  const fixed = { ...here, vsBase: { status: 'clean', files: [] }, head: 'bbb' };
  const r = reviewClash({ pr: { ...pr, mergeable: 'CONFLICTING' }, check: { status: 'conflict', files: ['b.txt'] }, here: fixed });
  assert.deepEqual([r.kind, r.files], ['fixed', ['b.txt']]);
  // ... and once it was sent (or never clashed), nothing to say.
  assert.equal(reviewClash({ pr, check: { status: 'clean' }, here: { ...fixed, head: 'aaa' } }), null);
  assert.equal(reviewClash({ pr: { ...pr, mergeable: 'CONFLICTING' }, here: { ...fixed, record: { ...record, headSha: 'bbb' } } }), null);
});

test('finds the branch here a PR is followed on, and whether changes can be sent to it', () => {
  const prs = { a: { number: 3, state: 'merged' }, b: { number: 3, state: 'open' }, gone: { number: 5, state: 'open' } };
  const branches = [{ name: 'a' }, { name: 'b' }];
  assert.equal(prBranchHere(prs, branches, 3), 'b');
  assert.equal(prBranchHere(prs, branches, 5), null, 'its branch was removed here');
  assert.equal(prBranchHere(undefined, undefined, 3), null);

  assert.equal(cantSendTo({ remote: 'origin' }), false);
  assert.equal(cantSendTo({ remote: null, fromFork: true }), true);
  assert.equal(cantSendTo({ remote: 'origin', sendError: 'protected branch' }), true);
  assert.equal(cantSendTo(null), false);
});

test('Accept is held while the clash box says the PR cannot go in, each way with its own reason', () => {
  assert.equal(acceptHold(null), null);
  assert.match(acceptHold({ kind: 'clash' }), /clashes/);
  assert.match(acceptHold({ kind: 'clash', unrelated: true }), /no history/);
  assert.match(acceptHold({ kind: 'working' }), /sorting out/);
  assert.match(acceptHold({ kind: 'fixed' }), /Send the newest changes/);
});
