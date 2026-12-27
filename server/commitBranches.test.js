import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commitBranchList, notOnBranchText } from '../web/src/commitBranches.js';

const b = (name, newer, merged = false) => ({ name, newer, merged });

test('the main line comes first; merged branches and unmerged ones past 5 fold away', () => {
  const branches = [
    b('a', 0), b('m1', 1, true), b('b', 2), b('c', 3), b('main', 4), b('d', 5), b('e', 6), b('f', 7), b('m2', 8, true),
  ];
  const list = commitBranchList(branches, 'main');
  assert.equal(list.mainRow.name, 'main');
  assert.deepEqual(list.shown.map((x) => x.name), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(list.hidden.map((x) => x.name), ['m1', 'm2', 'f']);
  assert.equal(list.total, 9);
  assert.equal(list.title, '2 branches already merged into main, 1 more unmerged');
});

test('without the main line, the first 5 show and the rest fold', () => {
  const list = commitBranchList([b('a', 0), b('b', 1), b('c', 1), b('d', 2), b('e', 3), b('f', 4), b('g', 5)], 'main');
  assert.equal(list.mainRow, null);
  assert.equal(list.shown.length, 5);
  assert.deepEqual(list.hidden.map((x) => x.name), ['f', 'g']);
  assert.equal(list.title, '2 more branches');
});

test('a short list folds nothing', () => {
  const list = commitBranchList([b('main', 3), b('x', 0)], 'main');
  assert.deepEqual(list.hidden, []);
  assert.equal(list.title, '');
});

test('the empty message names the remote and only says GitHub when told to', () => {
  assert.equal(notOnBranchText(['origin/x'], 'origin'), 'Not on any branch here, only on origin:');
  assert.match(notOnBranchText([], 'GitHub'), /^Not on any branch\. No branch here or on GitHub has it/);
  assert.doesNotMatch(notOnBranchText([], 'origin'), /GitHub/);
});
