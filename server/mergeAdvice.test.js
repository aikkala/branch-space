// Run with: npm test — checks when the web UI suggests a PR instead of merging into the main line here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeAdvice } from '../web/src/mergeAdvice.js';

const base = {
  repo: { id: 'p', github: 'owner/project' },
  defaultBranch: 'main',
  vsDefault: { feature: { status: 'clean' }, other: { status: 'clean' }, done: { status: 'merged' } },
  prs: {},
};
const ask = (source, target, state = base, extra = {}) => mergeAdvice({ source, target, state, ...extra });

test('suggests a PR when merging a branch into the main line of a GitHub project', () => {
  assert.deepEqual(ask('feature', 'main'), { kind: 'create', pr: null });
});

test('points at the waiting PR, or says it was accepted already', () => {
  const open = { url: 'https://github.com/owner/project/pull/3', number: 3, state: 'open' };
  assert.deepEqual(ask('feature', 'main', { ...base, prs: { feature: open } }), { kind: 'open', pr: open });
  const merged = { ...open, state: 'merged' };
  assert.deepEqual(ask('feature', 'main', { ...base, prs: { feature: merged } }), { kind: 'accepted', pr: merged });
  const closed = { ...open, state: 'closed' };
  assert.deepEqual(ask('feature', 'main', { ...base, prs: { feature: closed } }), { kind: 'create', pr: null });
});

test('stays quiet when merging here is the right thing', () => {
  assert.equal(ask('feature', 'main', { ...base, repo: { id: 'p', github: null } }), null, 'not on GitHub');
  assert.equal(ask('feature', 'other'), null, 'trying two branches together');
  assert.equal(ask('main', 'feature'), null, 'bringing the main line into a branch');
  assert.equal(ask('origin/main', 'main', base, { remoteSource: true }), null, "bringing in GitHub's own changes");
  assert.equal(ask('done', 'main'), null, 'nothing would change');
  assert.equal(ask('feature', 'main', base, { mergeHereOk: true }), null, 'asked not to be asked');
});
