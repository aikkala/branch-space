// Run with: npm test
// Autopilot started for only some of the tasks: it builds those (and what they build on) and leaves the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tasks, startable, autopilotScope } from './tasks.js';
import { autopilotScope as pageScope } from '../web/src/autopilotScope.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-pick-'));
const quiet = { error() {}, log() {} };

function setup(dir) {
  const list = new Tasks(null, dir);
  const started = [];
  const opts = {
    startJob: async (job) => started.push(job),
    taken: async () => ['main', ...started.map((j) => j.branch)],
    log: quiet,
  };
  return { list, started, opts };
}

test('the picked tasks and everything they build on are in scope; no pick means all', () => {
  const tasks = [{ id: '1' }, { id: '2', dependsOn: '1' }, { id: '3', dependsOn: '2' }, { id: '4' }];
  assert.equal(autopilotScope(tasks, null), null);
  assert.deepEqual([...autopilotScope(tasks, ['3'])].sort(), ['1', '2', '3']);
  assert.deepEqual([...autopilotScope(tasks, ['4'])], ['4']);
  // The page's copy shows the same.
  assert.deepEqual([...pageScope(tasks, ['3'])].sort(), ['1', '2', '3']);
  assert.equal(pageScope(tasks, undefined), null);
});

test('startable leaves out tasks autopilot was not given', () => {
  const tasks = [
    { id: '1', status: 'waiting', touches: ['a.js'] },
    { id: '2', status: 'waiting', touches: ['b.js'] },
    { id: '3', status: 'waiting', touches: ['c.js'] },
  ];
  assert.deepEqual(startable(tasks, 3).map((t) => t.id), ['1', '2', '3']);
  assert.deepEqual(startable(tasks, 3, ['2']).map((t) => t.id), ['2']);
});

test('autopilot builds only the picked tasks, then stops and says so', async () => {
  const dir = tmp();
  try {
    const { list, started, opts } = setup(dir);
    list.add({ prompt: 'Add login', base: 'main' });
    const b = list.add({ prompt: 'Add search', base: 'main' });
    list.add({ prompt: 'Add export', base: 'main' });

    list.setAutopilot({ on: true, maxParallel: 3, only: [b.id] });
    assert.deepEqual(list.autopilot.only, [b.id]);
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.branch), ['feature/add-search'], 'only the picked task starts');

    list.jobEnded({ branch: 'feature/add-search', status: 'done' });
    await list.tick(opts);
    assert.equal(started.length, 1, 'the other tasks are left waiting');
    assert.equal(list.autopilot.on, false);
    assert.match(list.autopilot.note, /The tasks you picked for autopilot are done/);
    assert.equal(list.autopilot.only, null);
    assert.equal(list.tasks.filter((t) => t.status === 'waiting').length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a picked task that builds on another one brings that one along', async () => {
  const dir = tmp();
  try {
    const { list, started, opts } = setup(dir);
    const a = list.add({ prompt: 'Add login', base: 'main' });
    const b = list.add({ prompt: 'Add logout', base: 'main' });
    list.add({ prompt: 'Add export', base: 'main' });
    b.dependsOn = a.id;

    list.setAutopilot({ on: true, maxParallel: 3, only: [b.id] });
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.branch), ['feature/add-login']);
    list.jobEnded({ branch: 'feature/add-login', status: 'done' });
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.branch), ['feature/add-login', 'feature/add-logout']);
    list.jobEnded({ branch: 'feature/add-logout', status: 'done' });
    await list.tick(opts);
    assert.equal(started.length, 2, 'export was not picked');
    assert.equal(list.autopilot.on, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tasks added while autopilot builds picked tasks are left alone; with "all" they are built', async () => {
  const dir = tmp();
  try {
    const { list, started, opts } = setup(dir);
    const a = list.add({ prompt: 'Add login', base: 'main' });
    list.setAutopilot({ on: true, maxParallel: 3, only: [a.id] });
    // Each changes files of its own, so autopilot may run them side by side.
    a.touches = ['login.js'];
    list.add({ prompt: 'Add export', base: 'main' }).touches = ['export.js'];
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.branch), ['feature/add-login']);

    // Switched on for all tasks: picking is forgotten and new tasks are built too.
    list.setAutopilot({ on: false });
    list.setAutopilot({ on: true, maxParallel: 3 });
    assert.equal(list.autopilot.only, null);
    list.add({ prompt: 'Add import', base: 'main' }).touches = ['import.js'];
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.branch).sort(), ['feature/add-export', 'feature/add-import', 'feature/add-login']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('picking nothing (or only unknown tasks) is refused', () => {
  const dir = tmp();
  try {
    const { list } = setup(dir);
    list.add({ prompt: 'Add login', base: 'main' });
    assert.throws(() => list.setAutopilot({ on: true, only: [] }), /Pick at least one task/);
    assert.throws(() => list.setAutopilot({ on: true, only: ['99'] }), /Pick at least one task/);
    assert.equal(list.autopilot.on, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a removed picked task drops out of the pick, and combining keeps the pick', () => {
  const dir = tmp();
  try {
    const { list } = setup(dir);
    const a = list.add({ prompt: 'Add login', base: 'main' });
    const b = list.add({ prompt: 'Add logout', base: 'main' });
    const c = list.add({ prompt: 'Add export', base: 'main' });
    list.setAutopilot({ on: true, only: [b.id, c.id] });
    list.remove(c.id);
    assert.deepEqual(list.autopilot.only, [b.id]);

    // Claude suggests doing login and logout as one; the combined task takes login's place and stays picked.
    list.plan.merges = [{ key: 'm1', ids: [a.id, b.id], title: 'Login and logout', prompt: 'Add login and logout' }];
    for (const t of [a, b]) t.mergeProposal = 'm1';
    const keep = list.acceptMerge('m1');
    assert.equal(keep.id, a.id);
    assert.deepEqual(list.autopilot.only, [a.id]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
