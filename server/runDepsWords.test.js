// Run with: npm test
// The page's words for which branch of another project a command or task uses (web/src/runDeps.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depChosenWords, depOptions, depWhat, depsLead, taskDepWords, withChoice, withoutChoice } from '../web/src/runDeps.js';

test('the card says which version of the other project is used, in plain words', () => {
  assert.equal(depWhat({ name: 'lib', use: 'feature/rescale', sha: 'abcdef1234' }), 'branch feature/rescale (abcdef1)');
  assert.equal(depWhat({ name: 'lib', use: null, on: 'main', sha: '1234567890', unsaved: 2 }), 'its own folder as it is (on main, 1234567, with unsaved changes)');
  assert.equal(depWhat({ name: 'lib', use: null }), 'its own folder as it is');
  assert.equal(depsLead(), 'Runs with');
  assert.equal(depsLead({ ran: true }), 'Ran with');
  assert.equal(depsLead({ what: 'task' }), 'Claude\'s commands use');
  assert.equal(depChosenWords({ chosen: 'command' }), 'for this command only');
  assert.equal(depChosenWords({ chosen: 'command' }, { what: 'task' }), 'for this task only');
  assert.equal(depChosenWords({ chosen: 'branch' }, { branch: 'feature/a' }), 'chosen for feature/a');
  assert.equal(depChosenWords({ chosen: null }), '');
});

test('the picker offers the folder as it is first, then each branch, marking the one open there', () => {
  const opts = depOptions({ branches: ['main', 'feature/rescale'], checkout: { on: 'main' } });
  assert.deepEqual(opts.map((o) => o.value), ['', 'main', 'feature/rescale']);
  assert.match(opts[0].label, /Its own folder as it is \(now on main\)/);
  assert.match(opts[1].label, /open in its folder/);
  assert.deepEqual(depOptions(null).map((o) => o.value), ['']);
});

test('a choice for one command or task is kept per project, and a task row names it', () => {
  const c = withChoice(null, '/p/lib', 'feature/x');
  assert.deepEqual(c, { '/p/lib': 'feature/x' });
  assert.deepEqual(withChoice(c, '/p/lib', ''), { '/p/lib': null });
  assert.equal(withoutChoice(c, '/p/lib'), null);
  assert.equal(taskDepWords(c), 'uses lib: feature/x');
  assert.equal(taskDepWords({ '/p/lib': null }), 'uses lib: its own folder');
  assert.equal(taskDepWords(null), '');
});
