// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewWalk, walkStops, walkCaption, attentionMarks, firstSentence } from '../web/src/guidedWalk.js';
import { reviewLayers } from './reviewView.js';
import { lookCloselyTop } from '../web/src/reviewSteps.js';

const counts = (o = {}) => ({ new: 0, changed: 0, removed: 0, ...o });

/** A small comparing model: two parts, a workflow touched, a stale description and an affected file. */
function model() {
  const nodes = [
    { id: 'subsystem:tasks', kind: 'subsystem', name: 'Task list' },
    { id: 'subsystem:ui', kind: 'subsystem', name: 'The page' },
    { id: 'server/tasks.js', kind: 'file', name: 'tasks.js', path: 'server/tasks.js', parent: 'subsystem:tasks', change: 'changed', added: 80, removed: 10,
      description: 'Keeps the task list. Also autopilot.', descriptionSource: 'claude', descriptionChanged: false, uses: [], usedBy: [] },
    { id: 'server/tasks.js#Tasks.add', kind: 'method', name: 'add', qualified: 'Tasks.add', path: 'server/tasks.js', parent: 'server/tasks.js',
      change: 'changed', linesChanged: 20, descriptionSource: 'claude', status: 'stale', uses: [], usedBy: [] },
    { id: 'server/tasks.js#askedBy', kind: 'function', name: 'askedBy', qualified: 'askedBy', path: 'server/tasks.js', parent: 'server/tasks.js',
      change: 'new', linesChanged: 12, description: 'Remembers who asked.', descriptionSource: 'claude', uses: [], usedBy: [] },
    { id: 'web/src/App.jsx', kind: 'file', name: 'App.jsx', path: 'web/src/App.jsx', parent: 'subsystem:ui', change: null,
      affected: true, affectedBy: ['server/tasks.js#Tasks.add'], uses: [], usedBy: [] },
    { id: 'web/src/new.js', kind: 'file', name: 'new.js', path: 'web/src/new.js', parent: 'subsystem:ui', change: 'new', added: 5, removed: 0,
      descriptionSource: 'claude', uses: [], usedBy: [] },
  ];
  return {
    sha: 'b', hasFolder: true, nodes,
    compare: {
      base: 'main', mergeBase: 'a', files: counts({ new: 1, changed: 1 }), symbols: counts({ new: 1, changed: 1 }), descriptions: 0,
      lines: { added: 85, removed: 10 }, affected: { files: 1, symbols: 0 }, others: [],
      workflows: [
        { id: 'same', name: 'Untouched', status: 'same', steps: [], counts: { code: 0, added: 0, removed: 0, moved: 0, reworded: 0 }, words: [] },
        { id: 'tasks', name: 'Starting a task', status: 'touched', words: ['changes step 2'], counts: { code: 1, added: 0, removed: 0, moved: 0, reworded: 0 },
          steps: [
            { id: 'web/src/App.jsx', path: 'web/src/App.jsx', state: 'found', number: 1, list: null, code: null, fileChanged: false },
            { id: 'server/tasks.js#Tasks.add', path: 'server/tasks.js', state: 'found', number: 2, list: null, code: 'changed', fileChanged: false },
          ] },
      ],
    },
  };
}

test('the walk goes from the workflows, through the parts of the project, to the spots worth a close look', () => {
  const m = model();
  const byId = new Map(m.nodes.map((n) => [n.id, n]));
  const { stops } = reviewWalk(m, byId);
  assert.deepEqual(stops.map((s) => s.kind), ['workflow', 'part', 'part', 'spot', 'spot', 'spot']);
  assert.equal(stops[0].workflow, 'tasks');
  assert.deepEqual(stops[0].ids, ['server/tasks.js#Tasks.add'], 'a workflow shows its changed steps');
  assert.equal(stops[1].id, 'subsystem:tasks', 'the biggest change first');
  // The spots are the review's own "Where to look closely" items, in its order.
  const top = lookCloselyTop(reviewLayers(m).closer, { byId }).items;
  assert.deepEqual(stops.filter((s) => s.kind === 'spot').map((s) => s.id), top.map((t) => t.id));
  assert.ok(stops.filter((s) => s.kind === 'spot').every((s) => s.attention));
});

test('each stop has one plain caption, numbered', () => {
  const m = model();
  const { stops } = reviewWalk(m, new Map(m.nodes.map((n) => [n.id, n])));
  assert.equal(walkCaption(stops[0], 0, stops.length), 'Step 1 of 6: The workflow “Starting a task”: changes step 2');
  assert.equal(stops[1].caption, 'In “Task list”, only tasks.js is changed (90 lines)');
  assert.ok(stops.some((s) => /^Look closely at Tasks\.add\(\): its code changed/.test(s.caption)));
  for (const s of stops) assert.ok(!s.caption.includes('\n'));
});

test('with few spots to look at closely, the biggest changed files fill the walk', () => {
  const m = model();
  for (const n of m.nodes) {
    n.affected = false;
    n.status = 'fresh';
    n.descriptionChanged = false;
  }
  const layers = reviewLayers(m);
  layers.closer.mismatches = [];
  const stops = walkStops(layers);
  const files = stops.filter((s) => s.kind === 'file');
  assert.deepEqual(files.map((s) => s.id), ['server/tasks.js', 'web/src/new.js']);
  assert.equal(files[0].caption, 'tasks.js is changed (1 new and 1 changed classes and functions) — Keeps the task list');
});

test('the "!" marks match the review\'s look-closely list, and each part counts the spots inside it', () => {
  const m = model();
  const byId = new Map(m.nodes.map((n) => [n.id, n]));
  const { marks, groups } = attentionMarks(reviewLayers(m).closer, byId);
  assert.deepEqual([...marks.keys()].sort(), ['server/tasks.js', 'server/tasks.js#Tasks.add', 'web/src/App.jsx']);
  assert.match(marks.get('web/src/App.jsx'), /may now behave differently/);
  assert.equal(groups.get('subsystem:tasks'), 1);
  assert.equal(groups.get('subsystem:ui'), 1);
});

test('nothing to walk through when not comparing', () => {
  assert.deepEqual(reviewWalk({ nodes: [] }).stops, []);
  assert.equal(firstSentence('Keeps the list. More.'), 'Keeps the list');
  assert.equal(firstSentence(null), '');
});
