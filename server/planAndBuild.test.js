// Run with: npm test
// "Plan and build" on one task, for building it by hand without ✦ Plan tasks or autopilot: Claude first picks the
// model and reasoning level the task needs (a quick run on a small model), then the task starts on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tasks } from './tasks.js';
import { taskModelTag } from '../web/src/taskModel.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-planbuild-'));
const OPTIONS = { choices: { build: { model: 'opus', effort: 'high' } } };

/** startJob stand-in that records what Claude was started with. */
const recorder = () => {
  const started = [];
  return { started, startJob: async (opts) => { started.push(opts); } };
};

test('Claude picks the model first, then the task is built with it', async () => {
  let answer;
  const asked = [];
  const list = new Tasks(null, tmp(), { askModel: (prompt) => { asked.push(prompt); return new Promise((r) => { answer = r; }); } });
  const task = list.add({ prompt: 'Fix a typo on the start page', base: 'main' });
  const { started, startJob } = recorder();
  let takenAsked = 0;
  const done = list.planAndStart(task.id, { buildDefault: { model: 'opus', effort: 'high' }, startJob, taken: async () => { takenAsked += 1; return []; } });
  await new Promise((r) => setImmediate(r));
  // While Claude picks, the task waits and the list says it is picking a model, then building.
  assert.equal(list.get(task.id).status, 'waiting');
  assert.equal(list.get(task.id).modelAsk.thenBuild, true);
  assert.equal(taskModelTag(list.get(task.id), OPTIONS).text, 'Picking a model…');
  assert.equal(started.length, 0, 'not started before Claude answered');
  assert.equal(takenAsked, 0, 'branch names are read only when it starts');
  assert.match(asked[0], /Fix a typo on the start page/);
  answer('{"model":"haiku","effort":"low","modelWhy":"small text fix: a faster model is enough"}');
  const after = await done;
  assert.equal(after.status, 'building');
  assert.ok(after.branch.startsWith('feature/'));
  assert.equal(started.length, 1);
  assert.deepEqual(started[0].model, { model: 'haiku', effort: 'low', by: 'plan', why: 'small text fix: a faster model is enough', asked: true });
  assert.equal(after.modelAsk, undefined);
});

for (const [who, model] of [
  ['the person', { model: 'fable', effort: 'max' }],
  ['planning', { model: 'fable', effort: 'max', by: 'plan', why: 'a big change' }],
  ['the chat', { model: 'fable', effort: 'max', by: 'chat', why: 'a big change' }],
]) {
  test(`a task that already has a model (from ${who}) is built with it straight away, without asking Claude`, async () => {
    let asked = 0;
    const list = new Tasks(null, tmp(), { askModel: async () => { asked += 1; return '{"model":"sonnet","effort":"medium","modelWhy":"a normal change"}'; } });
    const task = list.add({ prompt: 'Add a button', base: 'main' });
    list.get(task.id).model = model;
    const { started, startJob } = recorder();
    const after = await list.planAndStart(task.id, { startJob, taken: [] });
    assert.equal(asked, 0);
    assert.equal(after.status, 'building');
    assert.equal(started[0].model.model, 'fable');
    assert.equal(started[0].model.effort, 'max');
  });
}

test('the person picking "as in Settings" counts as a model of its own too', async () => {
  let asked = 0;
  const list = new Tasks(null, tmp(), { askModel: async () => { asked += 1; return '{}'; } });
  const task = list.add({ prompt: 'Add a button', base: 'main' });
  list.setModel(task.id, { model: '', effort: '' });
  const { startJob } = recorder();
  await list.planAndStart(task.id, { startJob, taken: [] });
  assert.equal(asked, 0);
});

test('when Claude says the Settings model is right, it is built with that', async () => {
  const list = new Tasks(null, tmp(), { askModel: async () => '{"model":"","effort":"","modelWhy":"a normal change"}' });
  const task = list.add({ prompt: 'Add a button', base: 'main' });
  const { started, startJob } = recorder();
  const after = await list.planAndStart(task.id, { startJob, taken: [] });
  assert.equal(after.status, 'building');
  assert.equal(started[0].model, undefined, 'Settings model');
});

test('when Claude can\'t pick a model, it is still built, with Settings, and the task says why', async () => {
  const list = new Tasks(null, tmp(), { askModel: async () => { throw new Error('Claude stopped unexpectedly (exit code 1)'); } });
  const task = list.add({ prompt: 'Add a button', base: 'main' });
  const { started, startJob } = recorder();
  const after = await list.planAndStart(task.id, { startJob, taken: [] });
  assert.equal(after.status, 'building');
  assert.equal(started[0].model, undefined);
  assert.equal(after.modelAsk.status, 'failed');
});

test('with Claude choosing models off in Settings, it builds straight away, keeping the person\'s choice', async () => {
  let asked = 0;
  const list = new Tasks(null, tmp(), { planModels: () => ({ suggest: false }), askModel: async () => { asked += 1; return '{}'; } });
  const task = list.add({ prompt: 'Add a button', base: 'main', model: { model: 'opus', effort: 'high' } });
  const { started, startJob } = recorder();
  await list.planAndStart(task.id, { startJob, taken: [] });
  assert.equal(asked, 0);
  assert.deepEqual(started[0].model, { model: 'opus', effort: 'high', by: 'person' });
});

test('a task started or removed while Claude picks is not started twice', async () => {
  let answer;
  const list = new Tasks(null, tmp(), { askModel: () => new Promise((r) => { answer = r; }) });
  const task = list.add({ prompt: 'Add a button', base: 'main' });
  const { started, startJob } = recorder();
  const done = list.planAndStart(task.id, { startJob, taken: [] });
  // "Build it now" (or autopilot) starts it meanwhile.
  await list.start(task.id, { startJob, taken: [] });
  answer('{"model":"haiku","effort":"low","modelWhy":"small"}');
  const after = await done;
  assert.equal(started.length, 1);
  assert.equal(after.status, 'building');

  const other = list.add({ prompt: 'Something else', base: 'main' });
  const done2 = list.planAndStart(other.id, { startJob, taken: [] });
  list.remove(other.id);
  answer('{"model":"haiku","effort":"low","modelWhy":"small"}');
  await assert.rejects(done2, /not on the list any more/);
  assert.equal(started.length, 1);
});

test('"Plan and build" while Claude is already being asked for the model waits for that answer', async () => {
  let answer;
  let asked = 0;
  const list = new Tasks(null, tmp(), { askModel: () => { asked += 1; return new Promise((r) => { answer = r; }); } });
  const task = list.add({ prompt: 'Add a button', base: 'main' });
  list.suggestModel(task.id);
  const { started, startJob } = recorder();
  const done = list.planAndStart(task.id, { startJob, taken: [] });
  await new Promise((r) => setImmediate(r));
  assert.equal(started.length, 0);
  assert.equal(list.get(task.id).modelAsk.thenBuild, true);
  answer('{"model":"haiku","effort":"low","modelWhy":"small"}');
  await done;
  assert.equal(asked, 1);
  assert.equal(started[0].model.model, 'haiku');
});

test('only a waiting task that Claude hasn\'t started on yet', async () => {
  const list = new Tasks(null, tmp(), { askModel: async () => '{}' });
  const task = list.add({ prompt: 'Add a button', base: 'main' });
  list.get(task.id).resumeFrom = 'feature/add-a-button';
  await assert.rejects(list.planAndStart(task.id, { startJob: async () => {}, taken: [] }), /Continue it instead/);
  list.get(task.id).status = 'failed';
  await assert.rejects(list.planAndStart(task.id, { startJob: async () => {}, taken: [] }), /already been started/);
});

// ✦ Plan tasks with exactly one waiting task: only the quick model pick, no full plan, no building.
test('plan with one task only picks its model and does not build', async () => {
  const asked = [];
  let answer;
  const list = new Tasks(null, tmp(), { askModel: (prompt) => { asked.push(prompt); return new Promise((r) => { answer = r; }); } });
  const task = list.add({ prompt: 'Fix a typo', base: 'main' });
  const plan = await list.startPlan({ defaultBranch: 'main', buildDefault: { model: 'opus', effort: 'high' } });
  assert.notEqual(plan.status, 'thinking', 'the full plan was not started');
  assert.equal(list.get(task.id).modelAsk.status, 'thinking');
  assert.equal(list.get(task.id).modelAsk.thenBuild, undefined, 'not built afterwards');
  answer('{"model":"haiku","effort":"low","modelWhy":"tiny change"}');
  await list.asks.get(task.id);
  assert.equal(asked.length, 1);
  assert.equal(list.get(task.id).status, 'waiting');
  assert.equal(list.get(task.id).model.model, 'haiku');
});

test('plan with one task never replaces a model the person picked, and needs the setting on', async () => {
  const list = new Tasks(null, tmp(), { askModel: async () => { throw new Error('should not ask'); } });
  const task = list.add({ prompt: 'Fix a typo', base: 'main', model: { model: 'fable', effort: 'max', by: 'person' } });
  await assert.rejects(list.startPlan({ defaultBranch: 'main' }), /already has a model/);
  assert.equal(list.get(task.id).model.model, 'fable');
  const off = new Tasks(null, tmp(), { planModels: () => ({ suggest: false, allowed: [] }), askModel: async () => { throw new Error('no'); } });
  off.add({ prompt: 'Fix a typo', base: 'main' });
  await assert.rejects(off.startPlan({ defaultBranch: 'main' }), /Let Claude choose a model/);
});
