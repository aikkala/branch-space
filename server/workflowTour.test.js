// Run with: npm test — checks the steps of Code Space's workflow tour and the route it draws (web/src/workflowTour.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflowSteps, filesToLoad, stepAfter, routeSegments, stepName, stepPath, stepTrouble } from '../web/src/workflowTour.js';
import { workflowSteps as parseSteps, parseSystem } from './codespace.js';

function index(nodes, loaded = ['src/cli.py', 'src/sim/manager.py']) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const symbolsOf = new Map(loaded.map((p) => [p, []]));
  return { byId, symbolsOf };
}
const nodes = [
  { id: 'subsystem:sim', kind: 'subsystem', name: 'Simulation', path: null, parent: null },
  { id: 'folder:src', kind: 'subsystem', name: 'src/', path: 'src', parent: null },
  { id: 'src/cli.py', kind: 'file', name: 'cli.py', path: 'src/cli.py', parent: 'folder:src', symbolCount: 1 },
  { id: 'src/cli.py#main', kind: 'function', name: 'main', qualified: 'main', path: 'src/cli.py', parent: 'src/cli.py', description: 'Starts it.' },
  { id: 'src/sim/manager.py', kind: 'file', name: 'manager.py', path: 'src/sim/manager.py', parent: 'subsystem:sim', symbolCount: 2 },
  { id: 'src/sim/manager.py#Manager', kind: 'class', name: 'Manager', qualified: 'Manager', path: 'src/sim/manager.py', parent: 'src/sim/manager.py' },
  { id: 'src/sim/manager.py#Manager.step', kind: 'method', name: 'step', qualified: 'Manager.step', path: 'src/sim/manager.py', parent: 'src/sim/manager.py#Manager', change: 'changed' },
  { id: 'src/opt/search.py', kind: 'file', name: 'search.py', path: 'src/opt/search.py', parent: 'folder:src', symbolCount: 3 },
];

test('steps written plainly, with text, or as "id: text" all read the same way', () => {
  assert.deepEqual(parseSteps(['a.py#f', { step: 'b.py#g', text: 'Then g.' }, { 'c.py#h': 'And h.' }, { id: 'd.py' }, null, '']), [
    { id: 'a.py#f', text: null },
    { id: 'b.py#g', text: 'Then g.' },
    { id: 'c.py#h', text: 'And h.' },
    { id: 'd.py', text: null },
  ]);
  assert.deepEqual(parseSteps('a.py'), [{ id: 'a.py', text: null }]);
  const sys = parseSystem('workflows:\n  - id: fit\n    name: Fit\n    steps:\n      - src/cli.py#main\n      - step: src/opt/search.py#run\n        text: Tries heights.\n');
  assert.deepEqual(sys.workflows[0].steps, [{ id: 'src/cli.py#main', text: null }, { id: 'src/opt/search.py#run', text: 'Tries heights.' }]);
});

test('each step knows its node, file, part and whether its code is there', () => {
  const wf = { steps: [{ id: 'src/cli.py#main', text: 'Begins here.' }, 'src/sim/manager.py#Manager.step', 'src/cli.py#gone', 'src/opt/search.py#run', 'subsystem:sim', 'nowhere.py#x'] };
  const steps = workflowSteps(wf, index(nodes));
  assert.deepEqual(steps.map((s) => s.number), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(steps.map((s) => s.state), ['found', 'found', 'missing', 'loading', 'found', 'missing']);
  assert.deepEqual(steps.map((s) => s.name), ['main()', 'Manager.step()', 'gone', 'run', 'Simulation', 'x']);
  assert.equal(steps[0].text, 'Begins here.');
  assert.equal(steps[0].file.id, 'src/cli.py');
  assert.equal(steps[0].part.name, 'src/');
  assert.equal(steps[1].part.name, 'Simulation');
  assert.equal(steps[2].file.id, 'src/cli.py', 'a missing class or function still says which file it was in');
  assert.equal(steps[4].file, null);
  assert.equal(steps[1].change, null, 'not comparing: no change marks');
  assert.deepEqual(filesToLoad(steps), ['src/opt/search.py']);
  assert.match(stepTrouble(steps[2]), /wasn’t found/);
  assert.equal(stepTrouble(steps[0]), null);
});

test('comparing marks new and changed steps, and code taken out', () => {
  const more = [...nodes,
    { id: 'src/new.py', kind: 'file', name: 'new.py', path: 'src/new.py', parent: 'folder:src', change: 'new' },
    { id: 'src/old.py', kind: 'file', name: 'old.py', path: 'src/old.py', parent: 'folder:src', change: 'removed' },
  ];
  more[2] = { ...more[2], changedInside: true };
  const steps = workflowSteps({ steps: ['src/new.py', 'src/sim/manager.py#Manager.step', 'src/old.py', 'src/cli.py', 'src/sim/manager.py#Manager'] }, index(more), { comparing: true });
  assert.deepEqual(steps.map((s) => s.change), ['new', 'changed', null, 'changed', null]);
  assert.equal(steps[2].state, 'removed');
});

test('next and previous stay within the steps', () => {
  const steps = [{}, {}, {}];
  assert.equal(stepAfter(steps, null, 1), 0);
  assert.equal(stepAfter(steps, null, -1), 2);
  assert.equal(stepAfter(steps, 0, -1), 0);
  assert.equal(stepAfter(steps, 1, 1), 2);
  assert.equal(stepAfter(steps, 2, 1), 2);
  assert.equal(stepAfter([], 0, 1), null);
});

test('the route joins the steps that can be drawn, jumping over the rest', () => {
  const at = { a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, d: { x: 20, y: 0 } };
  const steps = ['a', 'b', 'c', 'd', 'd'].map((id, i) => ({ id, number: i + 1, state: id === 'c' ? 'missing' : 'found' }));
  const segs = routeSegments(steps, (id) => at[id] ?? null);
  assert.deepEqual(segs.map((s) => [s.from.id, s.to.id, s.gap]), [['a', 'b', false], ['b', 'd', true]]);
});

test('names and paths for steps whose code is not loaded', () => {
  assert.equal(stepPath('src/a.py#A.run'), 'src/a.py');
  assert.equal(stepPath('src/a.py'), 'src/a.py');
  assert.equal(stepPath('subsystem:x'), null);
  assert.equal(stepName('src/a.py#A.run'), 'A.run');
  assert.equal(stepName('src/a.py'), 'a.py');
  assert.equal(stepName('subsystem:sim'), 'sim');
});
