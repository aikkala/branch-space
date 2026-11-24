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
