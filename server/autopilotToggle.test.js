// Run with: npm test
// "Autopilot: on / off" on a waiting task while autopilot runs: changes which tasks it builds without stopping it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tasks, neededBy, switchedOnly, autopilotScope } from './tasks.js';
import { autopilotSwitches, pickedLine, autopilotScope as pageScope } from '../web/src/autopilotScope.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-toggle-'));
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

function withList(fn) {
  return async () => {
    const dir = tmp();
    try {
      await fn(setup(dir), dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('switching a task off in an "every task" run makes it a picked run of the others', withList(async ({ list, started, opts }) => {
  const a = list.add({ prompt: 'Add login', base: 'main' });
  const b = list.add({ prompt: 'Add search', base: 'main' });
  const c = list.add({ prompt: 'Add export', base: 'main' });
  for (const t of [a, b, c]) t.touches = [`${t.id}.js`]; // separate files: they may run side by side
  list.setAutopilot({ on: true, maxParallel: 3 });
  assert.equal(list.autopilot.only, null);
  let pushed = 0;
  list.on('tasks', () => pushed++);

  assert.equal(list.setAutopilotTask(b.id, false), true);
  assert.deepEqual(list.autopilot.only, [a.id, c.id]);
  assert.equal(list.autopilot.on, true, 'autopilot keeps going');
  assert.ok(pushed > 0, 'open pages hear of it');
  // Saved: a reload sees the same.
  assert.deepEqual(new Tasks(null, list.dataDir).autopilot.only, [a.id, c.id]);

  // Tasks added after that are not included by themselves; the switch shows them off.
  const d = list.add({ prompt: 'Add help page', base: 'main' });
  const looks = autopilotSwitches(list.tasks, list.autopilot.only);
  assert.deepEqual(looks.get(b.id), { on: false, neededBy: null });
  assert.deepEqual(looks.get(d.id), { on: false, neededBy: null });
  assert.deepEqual(looks.get(a.id), { on: true, neededBy: null });

  await list.tick(opts);
  assert.deepEqual(started.map((j) => j.branch).sort(), ['feature/add-export', 'feature/add-login']);
}));

test('switching a task on in an "every task" run changes nothing; off for one not picked is a no-op too', () => {
  const tasks = [{ id: '1', status: 'waiting' }, { id: '2', status: 'waiting' }];
  assert.equal(switchedOnly(tasks, null, '1', true), null);
  assert.deepEqual(switchedOnly(tasks, ['1'], '2', false), ['1']);
});

test('switching a task on in a picked run adds it, and autopilot builds it', withList(async ({ list, started, opts }) => {
  list.add({ prompt: 'Add login', base: 'main' });
  const b = list.add({ prompt: 'Add search', base: 'main' });
  const c = list.add({ prompt: 'Add export', base: 'main' });
  for (const t of [b, c]) t.touches = [`${t.id}.js`]; // separate files: they may run side by side
  list.setAutopilot({ on: true, maxParallel: 3, only: [b.id] });
  assert.equal(autopilotSwitches(list.tasks, list.autopilot.only).get(c.id).on, false);

  list.setAutopilotTask(c.id, true);
  assert.deepEqual(list.autopilot.only, [b.id, c.id]);
  assert.equal(list.setAutopilotTask(c.id, true), false, 'switching it on again changes nothing');
  assert.equal(autopilotSwitches(list.tasks, list.autopilot.only).get(c.id).on, true);

  await list.tick(opts);
  assert.deepEqual(started.map((j) => j.branch).sort(), ['feature/add-export', 'feature/add-search']);
}));

test('a task a picked task builds on stays in and can\'t be switched off', withList(async ({ list }) => {
  const a = list.add({ prompt: 'Add login', base: 'main' });
  const b = list.add({ prompt: 'Add search', base: 'main' });
  b.dependsOn = a.id;
  const c = list.add({ prompt: 'Add export', base: 'main' });
  list.setAutopilot({ on: true, only: [b.id] });

  const looks = autopilotSwitches(list.tasks, list.autopilot.only);
  assert.deepEqual(looks.get(a.id), { on: true, neededBy: b.id }, 'shown on, with "needed by task N"');
  assert.deepEqual(looks.get(b.id), { on: true, neededBy: null });
  assert.deepEqual(looks.get(c.id), { on: false, neededBy: null });
  assert.equal(neededBy(list.tasks, list.autopilot.only, a.id).id, b.id, 'the server agrees');
  assert.throws(() => list.setAutopilotTask(a.id, false), new RegExp(`Task #${b.id} builds on this one`));
  assert.deepEqual(list.autopilot.only, [b.id], 'nothing changed');

  // Also in an "every task" run.
  list.setAutopilot({ on: true });
  assert.equal(autopilotSwitches(list.tasks, null).get(a.id).neededBy, b.id);
  assert.throws(() => list.setAutopilotTask(a.id, false), /builds on this one/);
  assert.equal(list.autopilot.only, null);

  // Once the task that needs it is switched off, it can go too.
  list.setAutopilotTask(b.id, false);
  assert.equal(autopilotSwitches(list.tasks, list.autopilot.only).get(a.id).neededBy, null);
  list.setAutopilotTask(a.id, false);
  assert.deepEqual(list.autopilot.only, [c.id]);
}));

test('a task further back in a chain is needed too, and page and server agree on the scope', () => {
  const tasks = [
    { id: '1', status: 'waiting' },
    { id: '2', status: 'waiting', dependsOn: '1' },
    { id: '3', status: 'waiting', dependsOn: '2' },
    { id: '4', status: 'waiting' },
  ];
  const looks = autopilotSwitches(tasks, ['3']);
  assert.equal(looks.get('1').neededBy, '2');
  assert.equal(looks.get('2').neededBy, '3');
  for (const id of ['1', '2', '3', '4']) {
    assert.equal(looks.get(id).on, autopilotScope(tasks, ['3']).has(id), id);
    assert.equal(looks.get(id).neededBy, neededBy(tasks, ['3'], id)?.id ?? null, id);
  }
  assert.deepEqual([...pageScope(tasks, ['3'])].sort(), [...autopilotScope(tasks, ['3'])].sort());
});

test('only waiting tasks can be switched, and only while autopilot is on', withList(async ({ list }) => {
  const a = list.add({ prompt: 'Add login', base: 'main' });
  assert.throws(() => list.setAutopilotTask(a.id, false), /not on/);
  list.add({ prompt: 'Add search', base: 'main' });
  list.setAutopilot({ on: true });
  a.status = 'done';
  assert.throws(() => list.setAutopilotTask(a.id, false), /Only a waiting task/);
}));

test('switching off the last task left stops autopilot as when its picked tasks are done', withList(async ({ list, started, opts }) => {
  const a = list.add({ prompt: 'Add login', base: 'main' });
  const b = list.add({ prompt: 'Add search', base: 'main' });
  list.setAutopilot({ on: true, maxParallel: 1, only: [a.id, b.id] });
  await list.tick(opts);
  assert.deepEqual(started.map((j) => j.branch), ['feature/add-login']);

  // One building, the other switched off: autopilot finishes the one it is on, then stops.
  list.setAutopilotTask(b.id, false);
  assert.match(pickedLine(list.tasks, list.scope()), /Nothing waiting is switched on/);
  await list.tick(opts);
  assert.equal(list.autopilot.on, true, 'still on while a task is being built');
  let stopped = null;
  list.on('autopilotStopped', (e) => { stopped = e.reason; });
  list.jobEnded({ branch: 'feature/add-login', status: 'done' });
  await list.tick(opts);
  assert.equal(started.length, 1, 'the switched-off task is not started');
  assert.equal(list.autopilot.on, false);
  assert.equal(stopped, 'chosen-done');
  assert.match(list.autopilot.note, /^The tasks you picked for autopilot are done\./);
  assert.equal(list.get(b.id).status, 'waiting');
}));

test('switching off the only task in an "every task" run stops autopilot with the same note', withList(async ({ list, started, opts }) => {
  const a = list.add({ prompt: 'Add login', base: 'main' });
  list.setAutopilot({ on: true });
  list.setAutopilotTask(a.id, false);
  assert.deepEqual(list.autopilot.only, []);
  await list.tick(opts);
  assert.equal(started.length, 0);
  assert.equal(list.autopilot.on, false);
  assert.match(list.autopilot.note, /^The tasks you picked for autopilot are done\./);
}));

test('a task switched on that was not planned yet has autopilot plan again', withList(async ({ list }) => {
  const a = list.add({ prompt: 'Add login', base: 'main' });
  const b = list.add({ prompt: 'Add search', base: 'main' });
  const c = list.add({ prompt: 'Add export', base: 'main' });
  list.plan.plannedIds = [a.id, b.id];
  list.setAutopilot({ on: true, only: [a.id, b.id] });
  assert.equal(list.needsPlan(), false);
  list.setAutopilotTask(c.id, true);
  assert.equal(list.needsPlan(), true);
}));

test('the line under the controls counts the waiting tasks still switched on', () => {
  const tasks = [
    { id: '1', status: 'done' },
    { id: '2', status: 'waiting' },
    { id: '3', status: 'waiting' },
    { id: '4', status: 'waiting' },
  ];
  assert.match(pickedLine(tasks, autopilotScope(tasks, ['1', '2', '3'])), /^Building only the 2 waiting tasks switched on/);
  assert.match(pickedLine(tasks, autopilotScope(tasks, ['1', '2'])), /^Building only the waiting task switched on/);
});
