// Run with: npm test — checks when the web UI suggests a PR instead of merging into the main line here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeAdvice, offersPr } from '../web/src/mergeAdvice.js';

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

test('never suggests creating a PR in the customised copy of Branch Space', () => {
  const custom = { ...base, customisation: { isCustomisation: true } };
  assert.equal(offersPr(custom), false);
  assert.equal(ask('feature', 'main', custom), null);
  const closed = { number: 3, state: 'closed' };
  assert.equal(ask('feature', 'main', { ...custom, prs: { feature: closed } }), null);
});

test('still points at a PR made earlier in the customised copy', () => {
  const custom = { ...base, customisation: { isCustomisation: true } };
  const open = { number: 3, state: 'open' };
  assert.deepEqual(ask('feature', 'main', { ...custom, prs: { feature: open } }), { kind: 'open', pr: open });
  const merged = { number: 3, state: 'merged' };
  assert.deepEqual(ask('feature', 'main', { ...custom, prs: { feature: merged } }), { kind: 'accepted', pr: merged });
});

test('other projects keep offering PRs, also while a suggestion is being followed', () => {
  const other = { ...base, customisation: { isCustomisation: false, suggestions: [] } };
  assert.equal(offersPr(other), true);
  assert.equal(offersPr(base), true);
  assert.deepEqual(ask('feature', 'main', other), { kind: 'create', pr: null });
});
