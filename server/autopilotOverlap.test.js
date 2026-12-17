// Run with: npm test
// Autopilot runs tasks side by side only when they change separate parts of the project (their `touches` lists,
// from Claude's plan), so their branches don't clash when they are gathered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tasks, startable, touchesOverlap, cleanTouches, overlapWait, parsePlan, planPrompt } from './tasks.js';
import { touchesOverlap as pageOverlap, overlapWaits, overlapWords } from '../web/src/autopilotScope.js';

const quiet = { error() {}, log() {} };
const ids = (list) => list.map((t) => t.id);

function withList(fn) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-overlap-'));
    try {
      const list = new Tasks(null, dir);
      const started = [];
      const opts = { startJob: async (job) => started.push(job), taken: async () => ['main', ...started.map((j) => j.branch)], log: quiet };
      await fn({ list, started, opts });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('overlap: the same file, or a file inside a listed folder; a missing list overlaps everything', () => {
  const cases = [
    [['web/src/styles.css'], ['web/src/styles.css', 'server/a.js'], true],
    [['web/src/App.jsx'], ['web/src/App.jsx'], true],
    [['web/src'], ['web/src/Tasks.jsx'], true],
    [['server/tasks.js'], ['server'], true],
    [['server/tasks.js'], ['server/jobs.js'], false],
    [['web/src2/a.js'], ['web/src'], false], // a name that only starts the same is not inside the folder
    [['README.md'], ['docs/README.md'], false],
    [null, ['a.js'], true],
    [['a.js'], undefined, true],
    [[], ['a.js'], true],
    [null, null, true],
  ];
  for (const [a, b, want] of cases) {
    assert.equal(touchesOverlap(a, b), want, `${JSON.stringify(a)} / ${JSON.stringify(b)}`);
    assert.equal(touchesOverlap(b, a), want, 'either way round');
    assert.equal(pageOverlap(a, b), want, 'the page agrees');
  }
});

test('the plan\'s file lists are cleaned: relative paths, folders without a slash, patterns cut to their folder', () => {
  assert.deepEqual(cleanTouches(['./web/src/', 'server/*.test.js', 'a\\b.js', 'web/src', '  ', 7]), ['web/src', 'server', 'a/b.js']);
  assert.equal(cleanTouches(['.']), null, 'the whole project: may change anything');
  assert.equal(cleanTouches(['src/a.js', '*']), null);
  assert.equal(cleanTouches([]), null);
  assert.equal(cleanTouches('src/a.js'), null);
  assert.equal(cleanTouches(undefined), null);
});

test('planning asks for each task\'s files and keeps them on the task; without a list the task has none', () => {
  const text = planPrompt({ tasks: [{ id: '1', title: 'A', base: 'main', prompt: 'Do A' }], defaultBranch: 'main', maxParallel: 2 });
  assert.match(text, /"touches"/);
  assert.match(text, /never runs two tasks side by side/);

  const plan = parsePlan(JSON.stringify({ summary: 's', order: [
    { id: '1', why: 'first', touches: ['server/tasks.js', './web/src/'] },
    { id: '2', why: 'then' },
  ] }), ['1', '2', '3']);
  assert.deepEqual(plan.order.map((s) => s.touches), [['server/tasks.js', 'web/src'], null, null]);

  return withList(async ({ list }) => {
    const a = list.add({ prompt: 'A', base: 'main' });
    const b = list.add({ prompt: 'B', base: 'main' });
    b.touches = ['old.js'];
    list.applyPlan({ summary: '', order: [{ id: a.id, touches: ['a.js'] }, { id: b.id, touches: null }] });
    assert.deepEqual(a.touches, ['a.js']);
    assert.equal(b.touches, undefined, 'a new plan without a list drops the old one');
    assert.deepEqual(new Tasks(null, list.dataDir).get(a.id).touches, ['a.js'], 'kept after a restart');

    // Changing what a task asks for makes its list stale: it runs alone until planned again.
    list.edit(a.id, { prompt: 'A, but bigger' });
    assert.equal(a.touches, undefined);
  })();
});

test('combining tasks combines their lists; if one has none, the combined task has none', withList(async ({ list }) => {
  const a = list.add({ prompt: 'Blue button', base: 'main' });
  const b = list.add({ prompt: 'Round button', base: 'main' });
  const c = list.add({ prompt: 'Help page', base: 'main' });
  const d = list.add({ prompt: 'Help link', base: 'main' });
  list.applyPlan({ summary: '', order: [
    { id: a.id, touches: ['web/src/Button.jsx'] }, { id: b.id, touches: ['web/src/Button.jsx', 'web/src/styles.css'] },
    { id: c.id, touches: ['web/src/Help.jsx'] }, { id: d.id },
  ], merges: [
    { ids: [a.id, b.id], title: 'Button', prompt: 'Blue and round' },
    { ids: [c.id, d.id], title: 'Help', prompt: 'Page and link' },
  ] });
  const [m1, m2] = list.plan.merges;
  assert.deepEqual(list.acceptMerge(m1.key).touches, ['web/src/Button.jsx', 'web/src/styles.css']);
  assert.equal(list.acceptMerge(m2.key).touches, undefined);
}));

test('startable: tasks changing the same files are not started together; separate ones are', () => {
  const tasks = [
    { id: '1', status: 'waiting', touches: ['web/src/styles.css', 'web/src/Tasks.jsx'] },
    { id: '2', status: 'waiting', touches: ['web/src/styles.css'] }, // shares styles.css with 1
    { id: '3', status: 'waiting', touches: ['server/jobs.js'] },
    { id: '4', status: 'waiting', touches: ['server'] }, // a folder holding 3's file
    { id: '5', status: 'waiting', touches: ['docs/guide.md'] },
  ];
  // Queue order is kept: a later task that overlaps nothing starts while an earlier overlapping one waits.
  assert.deepEqual(ids(startable(tasks, 5)), ['1', '3', '5']);
  assert.deepEqual(ids(startable(tasks, 2)), ['1', '3']);

  // While 1 and 3 are being built, 2 and 4 still wait for them; 5 may start.
  tasks[0].status = 'building';
  tasks[2].status = 'building';
  assert.deepEqual(ids(startable(tasks, 3)), ['5']);
  // Once 1 is done, 2 may go; 4 still waits for 3.
  tasks[0].status = 'done';
  assert.deepEqual(ids(startable(tasks, 3)), ['2', '5']);
  // A task whose work is being fitted in with the gathered work still counts as busy with those files.
  tasks[0].gathered = 'catching-up';
  assert.deepEqual(ids(startable(tasks, 3)), ['5']);
});

test('startable: a task without a list runs alone', () => {
  const tasks = [
    { id: '1', status: 'waiting', touches: ['a.js'] },
    { id: '2', status: 'waiting' }, // planned before lists, or Claude left it out
    { id: '3', status: 'waiting', touches: ['c.js'] },
  ];
  assert.deepEqual(ids(startable(tasks, 3)), ['1', '3'], 'it doesn\'t start next to others');
  tasks[0].status = 'done';
  tasks[2].status = 'done';
  assert.deepEqual(ids(startable(tasks, 3)), ['2']);
  tasks[1].status = 'building';
  tasks.push({ id: '4', status: 'waiting', touches: ['d.js'] });
  assert.deepEqual(ids(startable(tasks, 3)), [], 'nothing starts next to it either');
  tasks[1].status = 'done';
  assert.deepEqual(ids(startable(tasks, 3)), ['4']);
});

test('startable with room for one task picks the first waiting one, as before', () => {
  const tasks = [
    { id: '1', status: 'waiting' },
    { id: '2', status: 'waiting', touches: ['a.js'] },
    { id: '3', status: 'waiting', touches: ['a.js'] },
  ];
  assert.deepEqual(ids(startable(tasks, 1)), ['1']);
  tasks[0].status = 'done';
  assert.deepEqual(ids(startable(tasks, 1)), ['2']);
  tasks[1].status = 'done';
  assert.deepEqual(ids(startable(tasks, 1)), ['3']);
});

test('autopilot with maxParallel 1 builds one task at a time, in order, whatever the lists say', withList(async ({ list, started, opts }) => {
  const a = list.add({ prompt: 'One', base: 'main' });
  const b = list.add({ prompt: 'Two', base: 'main' });
  b.touches = ['two.js'];
  list.setAutopilot({ on: true, maxParallel: 1 });
  await list.tick(opts);
  assert.deepEqual(started.map((j) => j.prompt), ['One']);
  list.jobEnded({ branch: a.branch, status: 'done' });
  await list.tick(opts);
  assert.deepEqual(started.map((j) => j.prompt), ['One', 'Two']);
}));

test('autopilot holds an overlapping task back, starts it from its own branch afterwards, and the page says why', withList(async ({ list, started, opts }) => {
  const a = list.add({ prompt: 'Restyle buttons', base: 'main' });
  const b = list.add({ prompt: 'Dark theme', base: 'main' });
  const c = list.add({ prompt: 'Faster server', base: 'main' });
  a.touches = ['web/src/styles.css', 'web/src/Button.jsx'];
  b.touches = ['web/src/styles.css'];
  c.touches = ['server/index.js'];
  list.setAutopilot({ on: true, maxParallel: 3 });
  await list.tick(opts);
  assert.deepEqual(started.map((j) => j.prompt), ['Restyle buttons', 'Faster server'], 'B waits although there is room');
  assert.equal(b.status, 'waiting');
  assert.equal(list.autopilot.on, true, 'autopilot is not stuck: it waits for A');

  // Why B waits, on the server and on the page alike.
  assert.equal(overlapWait(list.tasks, list.autopilot, b.id)?.id, a.id);
  assert.equal(overlapWait(list.tasks, list.autopilot, c.id), null);
  const waits = overlapWaits(list.tasks, list.autopilot);
  assert.deepEqual([...waits], [[b.id, a.id]]);
  assert.equal(overlapWords(waits.get(b.id)), `Waits for task #${a.id}: they change the same parts of the app`);
  // With room for one task at a time, waiting is the usual thing and needs no reason.
  assert.equal(overlapWaits(list.tasks, { ...list.autopilot, maxParallel: 1 }).size, 0);
  assert.equal(overlapWait(list.tasks, { ...list.autopilot, maxParallel: 1 }, b.id), null);
  // Switched off for autopilot: it isn't waiting for A, so nothing is said.
  assert.equal(overlapWaits(list.tasks, { ...list.autopilot, only: [a.id, c.id] }).size, 0);

  // Once A is done, B starts from its own branch (main), not A's: it doesn't build on A.
  list.jobEnded({ branch: a.branch, status: 'done' });
  await list.tick(opts);
  assert.deepEqual(started.map((j) => j.prompt), ['Restyle buttons', 'Faster server', 'Dark theme']);
  assert.equal(started[2].base, 'main');
  assert.equal(b.dependsOn, null);
  assert.equal(overlapWaits(list.tasks, list.autopilot).size, 0);
}));
