// Run with: npm test
// "Stop autopilot and its tasks" puts the tasks it stops back on the list to carry on from their branches (as after
// Claude's usage limit), and "Put back to continue" does the same for a task that didn't finish. The task list's own
// logic, without Claude; server/stop-autopilot.test.js runs it end to end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tasks, resumePrompt, removeRefusal } from './tasks.js';
import { canPutBackToContinue } from '../web/src/taskActions.js';

const quiet = { error() {}, log() {} };

/** A task list with autopilot building `n` tasks (with a stand-in for starting jobs). */
async function building(dir, n = 2) {
  const list = new Tasks(null, dir);
  for (let i = 0; i < n; i++) list.add({ prompt: `Task ${i}`, base: 'main' }).touches = [`f${i}.js`];
  list.plan.plannedIds = list.tasks.map((t) => t.id);
  const started = [];
  const continued = [];
  const opts = {
    startJob: async (job) => started.push(job),
    continueJob: async (job) => { continued.push(job); return { branch: job.branch, attempt: 2 }; },
    taken: async () => started.map((j) => j.branch),
    log: quiet,
  };
  list.setAutopilot({ on: true, maxParallel: n });
  await list.tick(opts);
  assert.equal(started.length, n);
  return { list, started, continued, opts };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-stop-carry-'));

test('tasks stopped with autopilot wait to carry on from their branch instead of failing', async () => {
  const dir = tmp();
  try {
    const { list, started } = await building(dir);
    const branches = list.stopAutopilotWithTasks({});
    assert.deepEqual(branches, started.map((j) => j.branch));
    assert.equal(list.autopilot.on, false);
    for (const [i, t] of list.tasks.entries()) {
      list.jobEnded({ branch: started[i].branch, status: 'stopped' });
      assert.equal(t.status, 'waiting', 'not failed');
      assert.equal(t.resumeFrom, started[i].branch);
      assert.equal(t.resumeWhy, 'stopped');
      assert.equal(t.branch, null);
      assert.equal(t.stopWithAutopilot, undefined, 'the mark is used up');
      assert.match(t.note, /^Stopped with autopilot\. It carries on from where it stopped when autopilot is started again/);
    }
    assert.ok(list.hasWorkForAutopilot(), '"Start autopilot" has something to build');
    assert.match(removeRefusal(list.tasks[0]), /carries on from its branch/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the app restarting while they stop counts the same; work that ended by itself meanwhile keeps its outcome', async () => {
  const dir = tmp();
  try {
    const { list, started } = await building(dir);
    list.stopAutopilotWithTasks({});
    list.reconcile({ [started[0].branch]: { branch: started[0].branch, status: 'interrupted' }, [started[1].branch]: { branch: started[1].branch, status: 'done' } });
    assert.equal(list.tasks[0].status, 'waiting');
    assert.equal(list.tasks[0].resumeFrom, started[0].branch);
    assert.equal(list.tasks[1].status, 'done');
    assert.equal(list.tasks[1].stopWithAutopilot, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('starting autopilot again carries them on from their branches, in "all" or "pick" mode', async () => {
  for (const pick of [false, true]) {
    const dir = tmp();
    try {
      const { list, started, continued, opts } = await building(dir, 1);
      const [branch] = list.stopAutopilotWithTasks({});
      list.jobEnded({ branch, status: 'stopped' });
      const [task] = list.tasks;
      list.setAutopilot(pick ? { on: true, only: [task.id] } : { on: true });
      await list.tick(opts);
      assert.equal(started.length, 1, 'no new branch');
      assert.equal(continued.length, 1);
      assert.equal(continued[0].branch, branch);
      assert.equal(continued[0].reason, undefined, 'Claude is told it was stopped, not that it hit the usage limit');
      assert.equal(task.status, 'building');
      assert.equal(task.branch, branch);
      assert.equal(task.resumeFrom, null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('a single branch\'s Stop still marks its task failed', async () => {
  const dir = tmp();
  try {
    const { list, started } = await building(dir);
    list.jobEnded({ branch: started[0].branch, status: 'stopped' });
    assert.equal(list.tasks[0].status, 'failed');
    assert.equal(list.tasks[0].note, 'You stopped this task');
    assert.ok(!list.tasks[0].resumeFrom);
    assert.equal(list.autopilot.on, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Put back to continue" waits to carry on from the task\'s branch; "Put back in the list" starts over', async () => {
  const dir = tmp();
  try {
    const { list, started, continued, opts } = await building(dir);
    const [a, b] = list.tasks;
    list.jobEnded({ branch: started[0].branch, status: 'stopped' });
    list.jobEnded({ branch: started[1].branch, status: 'failed' });
    assert.ok(canPutBackToContinue(a));
    list.retry(a.id, { carryOn: true });
    assert.equal(a.status, 'waiting');
    assert.equal(a.resumeFrom, started[0].branch);
    assert.equal(a.resumeWhy, 'unfinished');
    assert.equal(a.branch, null);
    assert.match(a.note, /^Put back to continue/);
    assert.ok(!canPutBackToContinue(a));
    list.retry(b.id);
    assert.equal(b.resumeFrom, null);
    assert.equal(b.resumeWhy, null);

    // Autopilot, still on, carries the first on from its branch and starts the second fresh.
    await list.tick(opts);
    assert.equal(continued.length, 1);
    assert.equal(continued[0].branch, started[0].branch);
    assert.equal(a.branch, started[0].branch);
    assert.equal(started.length, 3, 'only the one put back to start over gets a new branch');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Put back to continue" needs a failed task with a branch of its own', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const waiting = list.add({ prompt: 'Waiting', base: 'main' });
    assert.throws(() => list.retry(waiting.id, { carryOn: true }), /Only a task that didn't finish/);
    const onBase = list.add({ prompt: 'On base', base: 'feature/x' });
    Object.assign(onBase, { status: 'failed', onBase: true, branch: 'feature/x' });
    assert.ok(!canPutBackToContinue(onBase));
    assert.throws(() => list.retry(onBase.id, { carryOn: true }), /continues feature\/x/);
    assert.ok(!canPutBackToContinue({ status: 'failed', branch: null }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the prompt for carrying on on a new branch says how the last attempt ended', () => {
  assert.match(resumePrompt('Do it', 'feature/a'), /usage limit/);
  assert.match(resumePrompt('Do it', 'feature/a', 'stopped'), /stopped part-way by the person/);
  assert.match(resumePrompt('Do it', 'feature/a', 'unfinished'), /didn't finish/);
  assert.doesNotMatch(resumePrompt('Do it', 'feature/a', 'stopped'), /usage limit/);
});
