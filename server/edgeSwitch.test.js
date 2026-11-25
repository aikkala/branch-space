// Run with: npm test — the side buttons for going between the branches and Code Space.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearEdge, codeSpaceBranch, EDGE_REACH } from '../web/src/edgeSwitch.js';

test('the side button shows only when the pointer is close to its side', () => {
  assert.equal(nearEdge(1000 - 10, 1000, 'right'), true);
  assert.equal(nearEdge(1000 - EDGE_REACH, 1000, 'right'), true);
  assert.equal(nearEdge(1000 - EDGE_REACH - 1, 1000, 'right'), false);
  assert.equal(nearEdge(5, 1000, 'right'), false);
  assert.equal(nearEdge(5, 1000, 'left'), true);
  assert.equal(nearEdge(EDGE_REACH + 1, 1000, 'left'), false);
  assert.equal(nearEdge(990, 1000, 'left'), false);
  assert.equal(nearEdge(undefined, 1000, 'right'), false);
});

test('Code Space opens on the picked branch, else the folder\'s branch, else the last one shown, else the main line', () => {
  const branches = ['main', 'feature/a', 'feature/b', 'origin/x'];
  const base = { branches, defaultBranch: 'main' };
  assert.equal(codeSpaceBranch({ ...base, selected: 'feature/a', checkout: { branch: 'feature/b' }, last: 'origin/x' }), 'feature/a');
  assert.equal(codeSpaceBranch({ ...base, selected: null, checkout: { branch: 'feature/b' }, last: 'origin/x' }), 'feature/b');
  assert.equal(codeSpaceBranch({ ...base, selected: null, checkout: { branch: null }, last: 'origin/x' }), 'origin/x');
  assert.equal(codeSpaceBranch({ ...base, selected: null, checkout: null, last: null }), 'main');
  // A name that is no longer there is skipped.
  assert.equal(codeSpaceBranch({ ...base, selected: 'gone', checkout: { branch: 'also-gone' }, last: null }), 'main');
});
