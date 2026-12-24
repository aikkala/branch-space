// Run with: npm test — how a branch's open PR stands on GitHub, in its panel (web/src/prStatus.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubPrFor, prStatus } from '../web/src/prStatus.js';

test("the PR's status reads like GitHub's list: what it waits for, its checks, whether it clashes", () => {
  assert.deepEqual(prStatus({ stage: 'review', checks: 'passing', mergeable: 'MERGEABLE' }, 'main'), {
    stage: 'review',
    label: 'Waiting for review',
    parts: [{ key: 'checks', text: 'checks passed', tone: 'good' }, { key: 'clash', text: 'no clashes with main', tone: 'good' }],
  });
  // Said once: a clash that is the stage itself isn't repeated, nor failing checks.
  assert.deepEqual(prStatus({ stage: 'conflict', checks: 'passing', mergeable: 'CONFLICTING' }, 'main'),
    { stage: 'conflict', label: 'Clashes with main', parts: [{ key: 'checks', text: 'checks passed', tone: 'good' }] });
  assert.deepEqual(prStatus({ stage: 'failing', checks: 'failing', mergeable: 'UNKNOWN' }, 'dev').parts,
    [{ key: 'clash', text: 'clashes not checked yet', tone: 'wait' }]);
  assert.equal(prStatus({ stage: 'ready', checks: null, mergeable: null }).label, 'Approved, ready to accept');
  assert.deepEqual(prStatus({ stage: 'ready', checks: 'pending' }).parts, [{ key: 'checks', text: 'checks running', tone: 'wait' }]);
  // Nothing known from GitHub's list: nothing said.
  assert.equal(prStatus(null), null);
  assert.equal(prStatus({}), null);
});

test('"no clashes" is left out when the panel\'s header already says the branch merges cleanly; a clash is still said', () => {
  assert.deepEqual(prStatus({ stage: 'review', checks: 'passing', mergeable: 'MERGEABLE' }, 'main', { cleanHere: true }).parts,
    [{ key: 'checks', text: 'checks passed', tone: 'good' }]);
  assert.deepEqual(prStatus({ stage: 'review', checks: 'passing', mergeable: 'CONFLICTING' }, 'main', { cleanHere: true }).parts,
    [{ key: 'checks', text: 'checks passed', tone: 'good' }, { key: 'clash', text: 'clashes with main', tone: 'bad' }]);
  assert.deepEqual(prStatus({ stage: 'review', mergeable: 'UNKNOWN' }, 'main', { cleanHere: true }).parts,
    [{ key: 'clash', text: 'clashes not checked yet', tone: 'wait' }]);
});

test("the branch's open PR is found in GitHub's list by its number", () => {
  const list = [{ number: 7, branch: 'feature/farewell', fromFork: true }, { number: 6, branch: 'feature/farewell' }];
  assert.equal(githubPrFor({ number: 6, state: 'open' }, list), list[1]);
  assert.equal(githubPrFor({ number: 6, state: 'merged' }, list), null);
  assert.equal(githubPrFor({ number: 8, state: 'open' }, list), null);
  assert.equal(githubPrFor(null, list), null);
  assert.equal(githubPrFor({ number: 6, state: 'open' }, null), null);
});
