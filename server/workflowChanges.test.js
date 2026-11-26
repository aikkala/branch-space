// Run with: npm test — checks how a change is shown in terms of workflows (server/workflowChanges.js), in the review
// view and in Code Space's workflow tour (web/src/workflowTour.js, web/src/reviewSteps.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { CodeSpace, parseSystem } from './codespace.js';
import { workflowChanges, workflowChangeWords } from './workflowChanges.js';
import { reviewView, reviewLayersText, designWorkflows } from './reviewView.js';
import { evidenceView, parseManifest } from './evidence.js';
import { markWorkflowChanges, reviewTourSteps, workflowSteps, stepTrouble, routeSegments } from '../web/src/workflowTour.js';
import { workflowGroups, stepTarget } from '../web/src/reviewSteps.js';

const node = (id, extra = {}) => {
  const hash = id.indexOf('#');
  const file = hash < 0 && !id.startsWith('subsystem:');
  return {
    id, kind: id.startsWith('subsystem:') ? 'subsystem' : file ? 'file' : 'function', name: hash >= 0 ? id.slice(hash + 1) : id.split('/').pop(),
    qualified: hash >= 0 ? id.slice(hash + 1) : undefined, path: id.startsWith('subsystem:') ? null : file ? id : id.slice(0, hash),
    parent: file ? 'subsystem:app' : null, change: null, ...extra,
  };
};
const sys = (workflows) => ({ workflows: workflows.map((w) => ({ description: null, ...w, steps: w.steps.map((s) => (typeof s === 'string' ? { id: s, text: null } : s)) })) });

test('each workflow says which of its steps point at new, changed or taken-out code', () => {
  const nodes = [
    node('subsystem:app', { name: 'App' }),
    node('a.js'), node('a.js#start'), node('b.js', { changedInside: true }), node('b.js#run', { change: 'changed' }),
    node('c.js', { change: 'new' }), node('c.js#fresh', { change: 'new' }), node('d.js#gone', { change: 'removed' }), node('d.js'),
  ];
  const flow = { id: 'flow', name: 'Doing it', steps: ['a.js#start', 'b.js#run', 'c.js#fresh', 'd.js#gone'] };
  const quiet = { id: 'quiet', name: 'Quiet', steps: ['a.js#start'] };
  const [w, q] = workflowChanges({ system: sys([flow, quiet]), baseSystem: sys([flow, quiet]), nodes });
  assert.equal(w.status, 'touched');
  assert.deepEqual(w.steps.map((s) => [s.number, s.code, s.state, s.list]), [
    [1, null, 'found', null], [2, 'changed', 'found', null], [3, 'new', 'found', null], [4, 'removed', 'removed', null],
  ]);
  assert.deepEqual(w.words, ['changes step 2', 'new code in step 3', 'takes out the code of step 4']);
  assert.equal(w.steps[1].part, 'App');
  assert.equal(q.status, 'same');
  assert.deepEqual(q.words, []);
  // A file step counts as changed when its classes and functions did; a part when any of its files did.
  const [f] = workflowChanges({ system: sys([{ id: 'f', name: 'F', steps: ['b.js', 'subsystem:app'] }]), baseSystem: sys([{ id: 'f', name: 'F', steps: ['b.js', 'subsystem:app'] }]), nodes });
  assert.deepEqual(f.steps.map((s) => s.code), ['changed', 'changed']);
});

test('steps added, taken out, moved and reworded in system.yaml, and new and taken-out workflows', () => {
  const nodes = ['a.js', 'a.js#one', 'a.js#two', 'a.js#three', 'a.js#four'].map((id) => node(id));
  const before = sys([
    { id: 'flow', name: 'Flow', steps: ['a.js#one', 'a.js#two', { id: 'a.js#three', text: 'Old words.' }, 'a.js#four'] },
    { id: 'old', name: 'Old way', steps: ['a.js#one'] },
  ]);
  const after = sys([
    { id: 'flow', name: 'Flow', steps: ['a.js#one', { id: 'a.js#three', text: 'New words.' }, 'a.js#two', 'a.js#five'] },
    { id: 'fresh', name: 'Fresh', steps: ['a.js#one', 'a.js#two'] },
  ]);
  const [flow, fresh, old] = workflowChanges({ system: after, baseSystem: before, nodes });
  assert.equal(flow.status, 'touched');
  assert.equal(flow.reordered, true);
  // Steps taken out of the workflow come back where they were, after the step they followed.
  assert.deepEqual(flow.steps.map((s) => [s.id, s.number, s.oldNumber, s.list]), [
    ['a.js#one', 1, 1, null], ['a.js#three', 2, 3, 'moved'], ['a.js#four', null, 4, 'removed'], ['a.js#two', 3, 2, null], ['a.js#five', 4, null, 'added'],
  ]);
  assert.equal(flow.steps[1].textChanged, true);
  assert.equal(flow.steps[1].previousText, 'Old words.');
  assert.equal(flow.steps[4].state, 'missing', 'a step pointing at code that is not there');
  assert.deepEqual(flow.words, ['adds step 4', 'drops what was step 4', 'puts steps in a new order', 'rewords step 2']);
  assert.equal(flow.counts.moved, 1, 'only the step that moved, not the ones it moved past');
  assert.equal(fresh.status, 'new');
  assert.deepEqual(fresh.words, ['new workflow, 2 steps']);
  assert.equal(old.status, 'removed');
  assert.deepEqual(old.steps.map((s) => s.oldNumber), [1]);
  // Ordered for the review: touched first, then new, then taken out.
  assert.deepEqual(designWorkflows([old, fresh, flow]).map((w) => w.id), ['flow', 'fresh', 'old']);
  // Renaming the workflow, or rewording what it is for, also touches it.
  const renamed = workflowChanges({ system: sys([{ id: 'x', name: 'New name', description: 'Now.', steps: [] }]), baseSystem: sys([{ id: 'x', name: 'Old name', description: 'Then.', steps: [] }]), nodes })[0];
  assert.equal(renamed.status, 'touched');
  assert.deepEqual(workflowChangeWords(renamed), ['renamed from “Old name”', 'rewords what the workflow is for']);
});

test('the review view and Code Space\'s comparison list the workflows a branch touches', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-workflows-'));
  const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
  const commit = async (files, msg) => {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
      await git(['add', file], { cwd: dir });
    }
    await git([...ID, 'commit', '-q', '-m', msg], { cwd: dir });
  };
  const system = (steps) => `summary: A shop.\nworkflows:\n  - id: buy\n    name: Buying\n    steps:\n${steps.map((s) => `      - ${s}`).join('\n')}\n  - id: browse\n    name: Browsing\n    steps:\n      - src/page.js#page\n`;
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit({
      '.branch-space/system.yaml': system(['src/cart.js#add', 'src/pay.js#pay']),
      'src/cart.js': 'export function add() {\n  return 1;\n}\n',
      'src/pay.js': 'export function pay() {\n  return 2;\n}\n',
      'src/page.js': 'export function page() {\n  return 3;\n}\n',
    }, 'start');
    await git(['checkout', '-q', '-b', 'feature'], { cwd: dir });
    await commit({
      '.branch-space/system.yaml': system(['src/cart.js#add', 'src/pay.js#pay', 'src/receipt.js#receipt']),
      'src/pay.js': 'export function pay() {\n  return 2 + 2;\n}\n',
      'src/receipt.js': 'export function receipt() {\n  return 4;\n}\n',
    }, 'receipts');
    const codeSpace = new CodeSpace(new Repo(dir));
    const model = await codeSpace.model('feature', { base: 'main' });
    const buy = model.compare.workflows.find((w) => w.id === 'buy');
    assert.equal(buy.status, 'touched');
    assert.deepEqual(buy.steps.map((s) => [s.number, s.code, s.list]), [[1, null, null], [2, 'changed', null], [3, 'new', 'added']]);
    assert.deepEqual(buy.words, ['changes step 2', 'adds step 3']);

    const view = await reviewView(codeSpace, { ref: 'feature', base: 'main' });
    assert.deepEqual(view.design.workflows.map((w) => [w.id, w.status]), [['buy', 'touched'], ['browse', 'same']]);
    const text = reviewLayersText(view);
    assert.match(text, /Buying: changes step 2; adds step 3/);
    assert.match(text, /step 2 pay\(\) \(code changed\)/);
    assert.doesNotMatch(text, /Browsing/);

    // Evidence names the workflow it supports, by id or name, and is grouped under it.
    const manifest = parseManifest('claims:\n  - claim: Receipts are made\n    workflow: Buying\n    files: [src/receipt.js]\n  - claim: Something else\n    workflow: nope\n');
    const ev = evidenceView({ manifests: [{ path: 'e.yaml', ...manifest }], design: view.design });
    assert.deepEqual(ev.claims.map((c) => c.workflows), [['buy'], []]);
    const groups = workflowGroups(ev.claims, view.design.workflows);
    assert.deepEqual(groups.map((g) => [g.id, g.claims.map((c) => c.id)]), [['buy', [1]], [null, [2]]]);
    assert.equal(workflowGroups([{ id: 1, workflows: [] }], view.design.workflows), null, 'nothing to group by');

    // The review's step-by-step view of it: steps marked, and clicking one opens its changes.
    const steps = reviewTourSteps(buy);
    assert.deepEqual(steps.map((s) => [s.number, s.change, s.list, s.state]), [[1, null, null, 'found'], [2, 'changed', null, 'found'], [3, 'new', 'added', 'found']]);
    assert.deepEqual(stepTarget(steps[1]), { id: 'src/pay.js#pay', kind: 'function', path: 'src/pay.js', oldPath: null, qualified: 'pay', name: 'pay', change: 'changed' });
    assert.equal(stepTarget({ kind: 'subsystem', id: 'subsystem:x' }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Code Space\'s tour puts the steps taken out of a workflow back, and marks the rest', () => {
  const nodes = ['a.js', 'a.js#one', 'a.js#two', 'a.js#three'].map((id) => node(id));
  const before = sys([{ id: 'w', name: 'W', steps: ['a.js#one', 'a.js#two', 'a.js#three'] }]);
  const after = sys([{ id: 'w', name: 'W', steps: ['a.js#three', 'a.js#one'] }]);
  const [change] = workflowChanges({ system: after, baseSystem: before, nodes });
  const index = { byId: new Map(nodes.map((n) => [n.id, n])), symbolsOf: new Map([['a.js', []]]) };
  const steps = markWorkflowChanges(workflowSteps(parseSystem(`workflows:\n  - id: w\n    steps: [a.js#three, a.js#one]\n`).workflows[0], index, { comparing: true }), change, index);
  assert.deepEqual(steps.map((s) => [s.id, s.number, s.state, s.list]), [
    ['a.js#three', 1, 'found', 'moved'], ['a.js#one', 2, 'found', null], ['a.js#two', null, 'dropped', 'removed'],
  ]);
  assert.equal(stepTrouble(steps[2]), 'No longer a step of this workflow (it was step 2).');
  assert.ok(steps[2].node, 'its code is still there to fly to');
  const at = { 'a.js#one': { x: 0, y: 0 }, 'a.js#two': { x: 5, y: 5 }, 'a.js#three': { x: 9, y: 9 } };
  assert.equal(routeSegments(steps, (id) => at[id]).length, 1, 'the route leaves out the dropped step');
  assert.equal(markWorkflowChanges(steps, null), steps, 'not comparing: nothing to mark');
});
