// Run with: npm test — when "Continue work on this branch" is offered in a branch's panel (next to "New branch from here").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canKeepWorking } from '../web/src/keepWorking.js';

const state = (extra = {}) => ({
  defaultBranch: 'main',
  branches: [{ name: 'main' }, { name: 'feature/a' }],
  jobs: {},
  prs: {},
  ...extra,
});

test('offered for a branch of this project that Claude is not busy with', () => {
  assert.equal(canKeepWorking('feature/a', state()), true);
  for (const status of ['done', 'failed', 'interrupted', 'skipped']) {
    assert.equal(canKeepWorking('feature/a', state({ jobs: { 'feature/a': { status } } })), true, status);
  }
  assert.equal(canKeepWorking('feature/a', state({ prs: { 'feature/a': { state: 'open' } } })), true);
});

test('not offered for the main line, other places, or a branch Claude is busy with', () => {
  assert.equal(canKeepWorking('main', state()), false, 'the main line');
  assert.equal(canKeepWorking('origin/feature/b', state()), false, 'a branch on GitHub');
  assert.equal(canKeepWorking('0123abcd', state()), false, 'a commit');
  assert.equal(canKeepWorking(null, state()), false);
  assert.equal(canKeepWorking('feature/a', state({ jobs: { 'feature/a': { status: 'running' } } })), false, 'Claude works on it');
  assert.equal(canKeepWorking('feature/a', state({ jobs: { 'feature/a': { status: 'question' } } })), false, 'waits for an answer');
  assert.equal(canKeepWorking('feature/a', state({ prs: { 'feature/a': { state: 'merged' } } })), false, 'its PR was accepted');
});
