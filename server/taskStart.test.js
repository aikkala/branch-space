// Run with: npm test — which branch a new task starts from, and the New task form's note about it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskStartBranch, taskStartNote } from '../web/src/taskStart.js';

const branches = ['main', 'feature/a', 'feature/b'];

test('starts from the main line when no branch was picked (the task list button)', () => {
  assert.equal(taskStartBranch({ branches, defaultBranch: 'main' }), 'main');
  assert.equal(taskStartBranch({ picked: null, branches, defaultBranch: 'main' }), 'main');
});

test('keeps a branch the person picked', () => {
  assert.equal(taskStartBranch({ picked: 'feature/a', branches, defaultBranch: 'main' }), 'feature/a');
});

test('falls back to the main line when the picked branch is gone', () => {
  assert.equal(taskStartBranch({ picked: 'feature/gone', branches, defaultBranch: 'main' }), 'main');
});

test('no note when the task starts from the main line', () => {
  assert.equal(taskStartNote('main', 'main'), null);
  assert.equal(taskStartNote(null, 'main'), null);
});

test('a note naming the branch when the task builds on another one', () => {
  const note = taskStartNote('feature/a', 'main');
  assert.match(note, /builds on feature\/a/);
  assert.match(note, /isn't in the main line yet/);
});

test('"right on" a branch is greyed out for the main line, a merged branch and one Claude is working on', async () => {
  const { onBaseBlock, onBaseBlockIn, taskWhereWords, fellBackWords } = await import('../web/src/taskStart.js');
  assert.match(onBaseBlock({ branch: 'main', defaultBranch: 'main' }), /main line/);
  assert.match(onBaseBlock({ branch: 'feature/a', defaultBranch: 'main', merged: true }), /already merged into main/);
  assert.match(onBaseBlock({ branch: 'feature/a', defaultBranch: 'main', working: true }), /Claude is working on feature\/a now/);
  assert.equal(onBaseBlock({ branch: 'feature/a', defaultBranch: 'main' }), null);

  const state = {
    defaultBranch: 'main',
    vsDefault: { 'feature/a': { status: 'ahead' }, 'feature/old': { status: 'merged' } },
    mergedInto: { 'feature/gathered': ['autopilot/2026-12-20'] },
    jobs: { 'feature/busy': { status: 'running' }, 'feature/a': { status: 'done' } },
    tasks: { tasks: [{ id: '1', branch: 'feature/built', status: 'building' }] },
  };
  assert.equal(onBaseBlockIn(state, 'feature/a'), null, 'unmerged and idle: allowed');
  assert.ok(onBaseBlockIn(state, 'main'));
  assert.ok(onBaseBlockIn(state, 'feature/old'));
  assert.ok(onBaseBlockIn(state, 'feature/gathered'), 'its work went into another branch: counted as merged');
  assert.ok(onBaseBlockIn(state, 'feature/busy'));
  assert.ok(onBaseBlockIn(state, 'feature/built'), 'a task being built there');

  assert.equal(taskWhereWords({ base: 'feature/a', onBase: true }), 'continues feature/a');
  assert.equal(taskWhereWords({ base: 'main' }), 'new branch from main');
  assert.match(fellBackWords({ fellBack: { from: 'feature/old', to: 'main', why: 'merged' } }), /feature\/old was merged into main before this started/);
  assert.equal(fellBackWords({}), null);
  assert.match(taskStartNote('feature/a', 'main', true), /commits on feature\/a itself/);
});
