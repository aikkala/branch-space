// Run with: npm test
// The page's words for which branch of another project a command or task uses (web/src/runDeps.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IGNORE, depChosenWords, depOptions, depWhat, depsLead, ignoreWords, taskDepWords, usedTags, withChoice, withoutChoice } from '../web/src/runDeps.js';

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

test('the picker offers its own folder as installed (no switch) first, then ignoring it, then each branch, marking the one open there', () => {
  const opts = depOptions({ name: 'mujoco-cyclist', branches: ['main', 'feature/rescale'], checkout: { on: 'main' } });
  assert.deepEqual(opts.map((o) => o.value), ['', IGNORE, 'main', 'feature/rescale']);
  assert.equal(opts[0].label, "mujoco-cyclist's own folder, as installed (no switch, now on main)");
  assert.equal(opts[1].label, 'Ignore mujoco-cyclist');
  assert.match(opts[2].label, /open in its folder/);
  assert.deepEqual(depOptions(null).map((o) => o.value), ['', IGNORE]);
  assert.equal(depOptions(null, 'lib')[0].label, "lib's own folder, as installed (no switch)");
  assert.match(IGNORE, /:/, 'a value no git branch can have (git refuses a colon in a branch name)');
});

test('ignoring says honestly that Python still imports the project as installed until it is uninstalled', () => {
  const words = ignoreWords('mujoco-cyclist');
  assert.match(words, /stops tracking and switching mujoco-cyclist/);
  assert.match(words, /stays importable from the environment as installed \(from its own folder\) until you uninstall it there/);
  assert.match(words, /pip uninstall/);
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

test('a run that used another project gets a tag naming it and its branch, in that project\'s colour', () => {
  const links = [{ path: '/w/sam-video' }, { path: '/w/bike-fit' }];
  const tags = usedTags([
    { path: '/w/bike-fit', name: 'bike-fit', use: 'feature/x', sha: 'abcdef1234', copy: '/data/dep-copies/x' },
    { path: '/w/lib', name: 'lib', use: null, on: 'main', sha: '1234567890', unsaved: 1 },
    { path: '/w/tool', name: 'tool', use: null, on: null, sha: 'feedbeef99' },
  ], links);
  assert.deepEqual(tags.map((t) => t.label), ['used bike-fit · feature/x', 'used lib · main', 'used tool · feedbee']);
  assert.deepEqual(tags.map((t) => t.branch), ['feature/x', 'main', null]);
  // Linked projects keep their place in the list (the same colour as their lines in the picture); others come after.
  assert.deepEqual(tags.map((t) => t.colour), [2, 3, 4]);
  assert.equal(tags[0].title, 'This ran with bike-fit: branch feature/x (abcdef1).');
  assert.equal(tags[1].title, 'This ran with lib: its own folder as it is (on main, 1234567, with unsaved changes).');
  // The name comes from the folder when the record has none; nothing when it ran with no other project.
  assert.equal(usedTags([{ path: '/w/other/', use: 'b' }])[0].label, 'used other · b');
  assert.deepEqual(usedTags(null), []);
  assert.deepEqual(usedTags([]), []);
});
