// Run with: npm test
// The page's words for which branch of another project a command or task uses (web/src/runDeps.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IGNORE, depChosenWords, depEco, depHow, depOptions, depWhat, depsLead, ignoreWords, ignoringNote, taskDepWords, usedTags, otherBranchNow, withChoice, withoutChoice } from '../web/src/runDeps.js';

test('the card says which version of the other project is used, in plain words', () => {
  assert.equal(depWhat({ name: 'lib', use: 'feature/rescale', sha: 'abcdef1234' }), 'branch feature/rescale (abcdef1)');
  assert.equal(depWhat({ name: 'lib', use: null, on: 'main', sha: '1234567890', unsaved: 2 }), 'its own folder as it is (on main, 1234567, with uncommitted changes)');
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

test('each row names the ecosystem it was found through, and says how and why only its own folder can be used in hover text', () => {
  assert.equal(depEco({ eco: ['node'] }), 'Node');
  assert.equal(depEco({ eco: ['python', 'cargo'] }), 'Python, Cargo');
  assert.equal(depEco({ eco: [] }), '', 'only chosen, found no way: no name');
  const d = { name: 'lib', path: '/p/lib', how: 'Go: go.mod replaces example.com/lib with ../lib', fixed: 'This module keeps its dependencies in vendor/, so Go builds them from there.' };
  assert.equal(depHow(d), 'Go: go.mod replaces example.com/lib with ../lib. Its folder: /p/lib. Only its own folder can be used for commands here: This module keeps its dependencies in vendor/, so Go builds them from there.');
  assert.equal(depHow({ name: 'lib', path: '/p/lib' }), "lib is installed in this project's environment from its own folder. Its folder: /p/lib.");
  // Where no branch of it can be used for commands, the picker offers its own folder and ignoring only.
  const info = { name: 'lib', branches: ['main', 'feature/x'], checkout: { on: 'main' } };
  assert.deepEqual(depOptions(info, 'lib', { fixed: d.fixed }).map((o) => o.value), ['', IGNORE]);
  assert.deepEqual(depOptions(info, 'lib', { fixed: null }).map((o) => o.value), ['', IGNORE, 'main', 'feature/x']);
});

test('ignoring says what still loads the project from its own folder, for each ecosystem', () => {
  assert.equal(ignoreWords('lib'), ignoreWords('lib', ['python']), 'Python\'s words by default, as always');
  assert.match(ignoreWords('lib', ['node']), /Node still loads lib from its own folder through node_modules until you remove that link or the file: dependency/);
  assert.doesNotMatch(ignoreWords('lib', ['node']), /pip uninstall/);
  assert.match(ignoreWords('lib', ['go']), /replace in go\.mod or the use line in go\.work/);
  assert.match(ignoreWords('lib', ['cargo']), /path dependency in Cargo\.toml/);
  assert.equal(ignoringNote('lib'), 'For every branch: Python still imports lib as installed, from its own folder, until you uninstall it from the environment.');
  assert.match(ignoringNote('lib', ['cargo']), /^For every branch: Cargo still builds lib/);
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
  assert.equal(tags[1].title, 'This ran with lib: its own folder as it is (on main, 1234567, with uncommitted changes).');
  // The name comes from the folder when the record has none; nothing when it ran with no other project.
  assert.equal(usedTags([{ path: '/w/other/', use: 'b' }])[0].label, 'used other · b');
  assert.deepEqual(usedTags(null), []);
  assert.deepEqual(usedTags([]), []);
  assert.equal(tags[0].note, null, 'nothing known about it: no note');
});

test("a run's tag says when the branch it used is in the other project's main line now, or was removed", () => {
  const deps = [
    { path: '/w/bike-fit', name: 'bike-fit', use: 'feature/x', sha: 'abcdef1234' },
    { path: '/w/lib', name: 'lib', use: 'old', sha: '1234567890' },
    { path: '/w/maps', name: 'maps', use: 'feature/y', sha: '1234567890' },
  ];
  const depStatus = {
    'feature/a': [{ path: '/w/bike-fit', name: 'bike-fit', branch: 'feature/x', state: 'merged', defaultBranch: 'main' }],
    'feature/b': [{ path: '/w/lib', name: 'lib', branch: 'old', state: 'gone' }, { path: '/w/maps', name: 'maps', branch: 'feature/y', state: 'ok', unmerged: true }],
  };
  const tags = usedTags(deps, [], { depStatus });
  assert.deepEqual(tags.map((t) => t.note), ["in bike-fit's main now", 'branch removed', null]);
  assert.equal(tags[0].label, 'used bike-fit · feature/x', 'the note is apart from the label');
  assert.match(tags[0].title, /feature\/x has been put into bike-fit's main since\./);
  assert.match(tags[1].title, /lib has no branch called old any more\./);
  // Another project's branch of the same name doesn't count; nor does a run with no branch.
  assert.equal(otherBranchNow('/w/other', 'feature/x', 'other', depStatus), null);
  assert.equal(otherBranchNow('/w/bike-fit', null, 'bike-fit', depStatus), null);
  assert.equal(otherBranchNow('/w/bike-fit', 'feature/x', 'bike-fit', undefined), null);
});
