// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Tasks, parsePlan, parseMerges, planPrompt, startable, titleFor, looksRateLimited, limitResetsAt, LIMIT_FALLBACK_MS, removesBranchOnSkip, keepsEarlier } from './tasks.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-tasks-'));
const quiet = { error() {}, log() {} };

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  return repoDir;
}

test('a task gets a title from the first line of its description', () => {
  assert.equal(titleFor('\n  Add a dark mode toggle\nwith details'), 'Add a dark mode toggle');
  assert.ok(titleFor('x'.repeat(200)).length <= 80);
});

test('spots usage-limit failures', () => {
  assert.ok(looksRateLimited('Claude AI usage limit reached|1700000000'));
  assert.ok(looksRateLimited('API Error: 429 rate_limit_error'));
  assert.ok(!looksRateLimited('Tests failed in foo.test.js'));
  assert.ok(looksRateLimited("You've hit your 5-hour limit · resets 3pm"));
  assert.ok(looksRateLimited("You've hit your limit · resets 4pm (Europe/Helsinki)"));
});

test('reads when the usage limit resets', () => {
  const now = new Date(2026, 10, 22, 13, 20).getTime(); // 22 Nov, 13:20 on this computer's clock
  assert.equal(limitResetsAt("You've hit your 5-hour limit · resets 3pm", now), new Date(2026, 10, 22, 15, 0).getTime());
  assert.equal(limitResetsAt('5-hour limit reached ∙ resets 3:30pm', now), new Date(2026, 10, 22, 15, 30).getTime());
  assert.equal(limitResetsAt('limit reached, resets 9am', now), new Date(2026, 10, 23, 9, 0).getTime(), 'already past today: tomorrow');
  assert.equal(limitResetsAt('weekly limit reached · resets Nov 25, 9am', now), new Date(2026, 10, 25, 9, 0).getTime());
  const epoch = Math.floor(now / 1000) + 3600;
  assert.equal(limitResetsAt(`Claude AI usage limit reached|${epoch}`, now), epoch * 1000);
  // A named time zone: 3pm in Helsinki (UTC+2 in November) is 13:00 UTC.
  const utcNow = Date.UTC(2026, 10, 22, 10, 0);
  assert.equal(limitResetsAt("You've hit your 5-hour limit · resets 3pm (Europe/Helsinki)", utcNow), Date.UTC(2026, 10, 22, 13, 0));
  assert.equal(limitResetsAt('usage limit reached', now), null, 'no time given');
  assert.equal(limitResetsAt('resets 3', now), null, 'not clearly a time');
});

test('reads a plan and repairs unknown, missing and backwards ids', () => {
  const reply = 'Here:\n```json\n' + JSON.stringify({
    summary: 'Small things first.',
    order: [
      { id: '3', why: 'Quick win', after: null },
      { id: '99', why: 'not a task' },
      { id: '1', why: 'Needs 3', after: '3' },
      { id: '1', why: 'duplicate' },
      { id: '4', why: 'points forward', after: '2' },
    ],
  }) + '\n```';
  const plan = parsePlan(reply, ['1', '2', '3', '4']);
  assert.equal(plan.summary, 'Small things first.');
  assert.deepEqual(plan.order.map((s) => s.id), ['3', '1', '4', '2']);
  assert.equal(plan.order[1].after, '3');
  assert.equal(plan.order[2].after, null, 'can only wait for a task that comes earlier');
  assert.throws(() => parsePlan('no idea', ['1']), /did not reply/);
  assert.throws(() => parsePlan('{"order":[{"id":"7"}]}', ['1']), /did not mention/);
});

test('the planning request lists every task and the usage-limit advice', () => {
  const text = planPrompt({ defaultBranch: 'main', tasks: [{ id: '1', title: 'A', base: 'main', prompt: 'Do A' }, { id: '2', title: 'B', base: 'dev', prompt: 'Do B' }], branches: ['main', 'dev'], maxParallel: 2 });
  assert.match(text, /\[1\] A\nstarts from: main\nDo A/);
  assert.match(text, /\[2\] B/);
  assert.match(text, /usage limits/);
  assert.match(text, /Up to 2 tasks/);
});

test('autopilot only starts tasks whose earlier task is done', () => {
  const tasks = [
    { id: '1', status: 'building', touches: ['a.js'] },
    { id: '2', status: 'waiting', dependsOn: '1', touches: ['b.js'] },
    { id: '3', status: 'waiting', touches: ['c.js'] },
    { id: '4', status: 'waiting', touches: ['d.js'] },
  ];
  assert.deepEqual(startable(tasks, 1).map((t) => t.id), ['3']);
  assert.deepEqual(startable(tasks, 5).map((t) => t.id), ['3', '4']);
  assert.deepEqual(startable(tasks, 0), []);
  tasks[0].status = 'done';
  assert.deepEqual(startable(tasks, 1).map((t) => t.id), ['2']);
});

test('adds, orders, removes and remembers tasks', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Do A', base: 'main' });
    const b = list.add({ prompt: 'Do B', base: 'main' });
    const c = list.add({ prompt: 'Do C\nmore', base: 'dev', title: 'C' });
    assert.throws(() => list.add({ prompt: '  ', base: 'main' }), /Describe/);
    list.move(c.id, -1);
    assert.deepEqual(list.tasks.map((t) => t.id), [a.id, c.id, b.id]);
    list.applyPlan({ summary: 'B, then C on top of B', order: [{ id: b.id, why: 'first' }, { id: c.id, why: 'uses B', after: b.id }, { id: a.id }] });
    assert.deepEqual(list.tasks.map((t) => t.title), ['Do B', 'C', 'Do A']);
    assert.equal(c.dependsOn, b.id);
    assert.equal(list.plan.summary, 'B, then C on top of B');

    // Moving C before B breaks "C builds on B", so that link is dropped.
    list.move(c.id, -1);
    assert.equal(c.dependsOn, null);

    list.remove(a.id);
    const again = new Tasks(null, dir);
    assert.deepEqual(again.tasks.map((t) => t.title), ['C', 'Do B']);
    assert.equal(again.add({ prompt: 'Do D', base: 'main' }).id, '4', 'ids are never reused');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replanning keeps a planned "after" on a task that has started or finished, and drops one on a waiting task', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Do A', base: 'main' });
    const b = list.add({ prompt: 'Do B', base: 'main' });
    const c = list.add({ prompt: 'Do C', base: 'main' });
    list.applyPlan({ summary: 'A, then B on A', order: [{ id: a.id }, { id: b.id, after: a.id }, { id: c.id }] });
    assert.equal(b.dependsOn, a.id);

    // A starts; the next plan can only name B and C, and says nothing about A.
    Object.assign(a, { status: 'building', branch: 'feature/a' });
    list.applyPlan({ summary: 'C, then B', order: [{ id: c.id }, { id: b.id, after: null }] });
    assert.equal(b.dependsOn, a.id, 'B still builds on A, which has started');
    list.applyPlan({ summary: 'C, then B on C', order: [{ id: c.id }, { id: b.id, after: c.id }] });
    assert.equal(b.dependsOn, a.id, 'and is never moved onto another task');
    assert.equal(keepsEarlier(b, list.tasks), true);

    // Finished, too.
    a.status = 'done';
    list.applyPlan({ summary: 'B, C', order: [{ id: b.id }, { id: c.id }] });
    assert.equal(b.dependsOn, a.id, 'B still builds on A, which is done');

    // A dependency on a task still waiting is the plan's to change.
    c.dependsOn = b.id;
    assert.equal(keepsEarlier(c, list.tasks), false);
    list.applyPlan({ summary: 'C, B', order: [{ id: c.id }, { id: b.id }] });
    assert.equal(c.dependsOn, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('autopilot switching off clears the plan note and keeps the order; a plain plan keeps its note', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Do A', base: 'main' });
    const b = list.add({ prompt: 'Do B', base: 'main' });
    list.applyPlan({ summary: 'B, then A', order: [{ id: b.id }, { id: a.id }] });
    list.plan.status = 'done';
    list.changed();
    const order = list.tasks.map((t) => t.id);

    // A plan without autopilot keeps its note.
    assert.equal(list.plan.summary, 'B, then A');

    list.setAutopilot({ on: true });
    assert.equal(list.plan.summary, 'B, then A', 'kept while autopilot runs');
    list.setAutopilot({ on: false });
    assert.equal(list.plan.summary, null, 'stopped by the person');
    assert.deepEqual(list.tasks.map((t) => t.id), order, 'the order stays');
    assert.equal(a.status, 'waiting');
    assert.equal(new Tasks(null, dir).plan.summary, null, 'remembered after a reload');

    // Stopping by itself (usage limit).
    Object.assign(list.plan, { status: 'done', summary: 'again' });
    list.setAutopilot({ on: true });
    list.stopForLimit(null);
    assert.equal(list.plan.summary, null);
    assert.deepEqual(list.tasks.map((t) => t.id), order);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the plan summary goes away once every task is done, or when dismissed', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Do A', base: 'main' });
    const b = list.add({ prompt: 'Do B', base: 'main' });
    list.applyPlan({ summary: 'A, then B', order: [{ id: a.id }, { id: b.id }] });
    list.plan.status = 'done';
    list.changed();
    assert.equal(list.plan.summary, 'A, then B', 'kept while tasks are waiting');

    a.status = 'done';
    b.status = 'building';
    list.changed();
    assert.equal(list.plan.summary, 'A, then B', 'kept while the last task is being built');

    b.status = 'done';
    list.changed();
    assert.equal(list.plan.summary, null);
    assert.equal(list.plan.status, 'idle');
    assert.deepEqual(list.tasks.map((t) => t.id), [a.id, b.id], 'the tasks stay');

    // The "×": hide it while tasks are still waiting.
    const c = list.add({ prompt: 'Do C', base: 'main' });
    Object.assign(list.plan, { status: 'done', summary: 'Just C' });
    list.dismissPlan();
    assert.equal(list.plan.summary, null);
    assert.equal(c.status, 'waiting');
    assert.equal(new Tasks(null, dir).plan.summary, null, 'remembered');

    // A summary saved before this change, with nothing left to do, is dropped when the app starts.
    c.status = 'done';
    fs.writeFileSync(path.join(dir, 'tasks.json'), JSON.stringify({ tasks: list.tasks, plan: { status: 'done', summary: 'old' } }));
    assert.equal(new Tasks(null, dir).plan.summary, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('remembers which GitHub issue a task was made from', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const t = list.add({ prompt: 'Fix it', base: 'main', title: 'Issue #12: Broken', issue: { number: '12', url: 'https://github.com/o/p/issues/12' } });
    assert.deepEqual(t.issue, { number: 12, url: 'https://github.com/o/p/issues/12', title: null });
    // The issue's own title is kept too, when it is known (shown on the task in the list).
    const titled = list.add({ prompt: 'Fix', base: 'main', issue: { number: 3, url: 'https://github.com/o/p/issues/3', title: 'Crash' } });
    assert.deepEqual(titled.issue, { number: 3, url: 'https://github.com/o/p/issues/3', title: 'Crash' });
    assert.equal(list.add({ prompt: 'Plain', base: 'main' }).issue, null);
    assert.equal(list.add({ prompt: 'Odd', base: 'main', issue: { number: 'x' } }).issue, null);
    assert.equal(new Tasks(null, dir).tasks[0].issue.number, 12);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task whose branch name was just taken by another task is started again on the next free name', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const t = list.add({ prompt: 'Add dark mode', base: 'main', title: 'Add dark mode' });
    const tried = [];
    const startJob = async ({ branch }) => {
      tried.push(branch);
      if (tried.length <= 2) throw Object.assign(new Error(`Branch '${branch}' already exists`), { branchTaken: true });
    };
    await list.start(t.id, { startJob, taken: [] });
    assert.deepEqual(tried, ['feature/add-dark-mode', 'feature/add-dark-mode-2', 'feature/add-dark-mode-3']);
    assert.equal(t.branch, 'feature/add-dark-mode-3');
    assert.equal(t.status, 'building');

    // Other failures are not retried.
    const u = list.add({ prompt: 'Other', base: 'main', title: 'Other thing' });
    let calls = 0;
    await assert.rejects(list.start(u.id, { startJob: async () => { calls++; throw new Error('boom'); }, taken: [] }), /boom/);
    assert.equal(calls, 1);
    assert.equal(u.status, 'waiting');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('knows which GitHub issues the work on a branch resolves, including the tasks it builds on', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Fix A', base: 'main', title: 'Issue #4: A', issue: { number: 4 } });
    const b = list.add({ prompt: 'Plain B', base: 'main' });
    const c = list.add({ prompt: 'Fix C', base: 'main', title: 'Issue #2: C', issue: { number: 2 } });
    const startJob = async () => {};
    await list.start(a.id, { startJob, taken: [] });
    list.jobEnded({ branch: a.branch, status: 'done' });
    b.dependsOn = a.id;
    await list.start(b.id, { startJob, taken: [a.branch] });
    list.jobEnded({ branch: b.branch, status: 'done' });
    c.dependsOn = b.id;
    await list.start(c.id, { startJob, taken: [a.branch, b.branch] });

    assert.deepEqual(list.issuesFor(a.branch), [4]);
    assert.deepEqual(list.issuesFor(b.branch), [4], 'built on top of the issue #4 work');
    assert.deepEqual(list.issuesFor(c.branch), [2, 4]);
    assert.deepEqual(list.issuesFor('main'), []);
    assert.deepEqual(list.issuesFor('nobody-made-this'), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('autopilot works through the list, builds on earlier branches and stops when done', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Add login', base: 'main' });
    const b = list.add({ prompt: 'Add logout', base: 'main' });
    b.dependsOn = a.id;
    const started = [];
    const opts = {
      startJob: async (job) => started.push(job),
      taken: async () => ['main', ...started.map((j) => j.branch)],
      log: quiet,
    };

    await list.tick(opts);
    assert.equal(started.length, 0, 'nothing happens while autopilot is off');

    list.setAutopilot({ on: true, maxParallel: 2 });
    await list.tick(opts);
    assert.deepEqual(started.map((j) => [j.branch, j.base]), [['feature/add-login', 'main']], 'logout waits for login');

    list.jobEnded({ branch: 'feature/add-login', status: 'done' });
    await list.tick(opts);
    assert.deepEqual(started[1], { branch: 'feature/add-logout', base: 'feature/add-login', prompt: 'Add logout' });

    list.jobEnded({ branch: 'feature/add-logout', status: 'done' });
    await list.tick(opts);
    assert.equal(list.autopilot.on, false);
    assert.match(list.autopilot.note, /All tasks are done/);
    list.add({ prompt: 'More', base: 'main' });
    assert.equal(list.autopilot.note, null, 'a new task means the list isn\'t done any more');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('autopilot pauses when Claude hits its usage limit, and holds off while the app waits to restart', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    list.add({ prompt: 'One', base: 'main' }).touches = ['one.js'];
    list.add({ prompt: 'Two', base: 'main' }).touches = ['two.js'];
    const started = [];
    const opts = { startJob: async (job) => started.push(job), taken: async () => started.map((j) => j.branch), log: quiet };
    list.setAutopilot({ on: true, maxParallel: 2 });

    await list.tick({ ...opts, canStart: () => { throw new Error('updating'); } });
    assert.equal(started.length, 0);

    await list.tick(opts);
    assert.equal(started.length, 2);
    const [one, two] = list.tasks;
    const before = Date.now();
    list.jobEnded({ branch: one.branch, status: 'failed', summary: "You've hit your 5-hour limit · resets 3pm" });
    assert.equal(one.status, 'waiting', 'not failed: it waits for the limit to reset');
    assert.equal(one.resumeFrom, started[0].branch, 'and remembers the work done so far');
    assert.match(one.note, /usage limit/);
    assert.equal(list.autopilot.on, true, 'autopilot stays on, paused');
    assert.ok(list.autopilot.pausedUntil > before);
    assert.match(list.autopilot.note, /Paused/);

    // The other task running at the same time hits the limit too: it also waits, and nothing new starts.
    list.jobEnded({ branch: two.branch, status: 'failed', summary: 'Claude AI usage limit reached' });
    assert.equal(two.status, 'waiting');
    assert.ok(list.autopilot.pausedUntil - Date.now() > LIMIT_FALLBACK_MS - 60000, 'no time given: waits about an hour (or longer)');
    await list.tick(opts);
    assert.equal(started.length, 2, 'nothing starts while paused');
    assert.ok(list.tasks.every((t) => t.status === 'waiting'));

    // Once the reset time has passed, autopilot carries on by itself, from where the work stopped.
    list.autopilot.pausedUntil = Date.now() - 1;
    await list.tick(opts);
    assert.equal(list.autopilot.pausedUntil, null);
    assert.equal(list.autopilot.note, null);
    assert.equal(started.length, 4);
    assert.equal(started[2].base, started[0].branch, 'carries on from the earlier attempt');
    assert.match(started[2].prompt, /^One\n[\s\S]*Pick up where the last attempt stopped[\s\S]*usage limit/);
    assert.equal(one.resumeFrom, null);

    // Pressing "Carry on now" ends the pause early.
    list.jobEnded({ branch: one.branch, status: 'failed', summary: 'limit reached' });
    assert.ok(list.autopilot.pausedUntil);
    assert.equal(list.resume(), true);
    assert.equal(list.autopilot.pausedUntil, null);

    // Without autopilot, a task stopped by the limit is simply marked as not finished.
    list.setAutopilot({ on: false });
    const task = list.jobEnded({ branch: two.branch, status: 'failed', summary: 'Claude AI usage limit reached' });
    assert.equal(task.status, 'failed');
    assert.match(task.note, /usage limit/);
    list.retry(task.id);
    assert.equal(task.status, 'waiting');
    assert.equal(task.branch, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with "carry on after the limit resets" off, autopilot stops at the usage limit and resumes the task when switched on', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    assert.equal(list.autopilot.resumeAfterLimit, true, 'on by default');
    list.add({ prompt: 'One', base: 'main' });
    const started = [];
    const opts = { startJob: async (job) => started.push(job), taken: async () => started.map((j) => j.branch), log: quiet };
    list.setAutopilot({ on: true, resumeAfterLimit: false });
    await list.tick(opts);
    const [one] = list.tasks;
    list.jobEnded({ branch: one.branch, status: 'failed', summary: "You've hit your 5-hour limit · resets 3pm" });
    assert.equal(one.status, 'waiting');
    assert.equal(one.resumeFrom, started[0].branch);
    assert.match(one.note, /autopilot is started again/);
    assert.equal(list.autopilot.on, false, 'stopped instead of waiting');
    assert.equal(list.autopilot.pausedUntil, null);
    assert.match(list.autopilot.note, /^Stopped: .*usage limit/);

    // Switched on again by hand: it carries on from the work done so far.
    list.setAutopilot({ on: true });
    assert.equal(list.autopilot.note, null);
    await list.tick(opts);
    assert.equal(started.length, 2);
    assert.equal(started[1].base, started[0].branch);

    // Turning the setting off while already paused stops autopilot right away.
    list.setAutopilot({ resumeAfterLimit: true });
    list.jobEnded({ branch: one.branch, status: 'failed', summary: 'Claude AI usage limit reached' });
    assert.ok(list.autopilot.pausedUntil);
    list.setAutopilot({ resumeAfterLimit: false });
    assert.equal(list.autopilot.on, false);
    assert.equal(list.autopilot.pausedUntil, null);
    assert.match(list.autopilot.note, /resets at/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task that can\'t be started is marked failed and autopilot moves on', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    list.add({ prompt: 'Broken', base: 'gone' });
    list.add({ prompt: 'Fine', base: 'main' });
    const started = [];
    list.setAutopilot({ on: true });
    await list.tick({
      startJob: async (job) => {
        if (job.base === 'gone') throw new Error('no such branch');
        started.push(job);
      },
      taken: async () => [],
      log: quiet,
    });
    assert.equal(list.tasks[0].status, 'failed');
    assert.match(list.tasks[0].note, /no such branch/);
    assert.deepEqual(started.map((j) => j.prompt), ['Fine']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('continuing an unfinished task shows it as building (continued), then marks it done on the new branch', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Add dark mode', base: 'main' });
    Object.assign(a, { status: 'building', branch: 'feature/dark', gatherInto: 'autopilot/x' });
    list.jobEnded({ branch: 'feature/dark', status: 'failed', summary: 'tests broke' });
    assert.equal(a.status, 'failed');

    const same = list.continued({ from: 'feature/dark', branch: 'feature/dark-continued', prompt: 'Add dark mode', base: 'main' });
    assert.equal(same, a, 'the same task follows the work, no new one');
    assert.equal(list.tasks.length, 1);
    assert.deepEqual([a.status, a.continuing, a.branch, a.continuedFrom, a.note], ['building', true, 'feature/dark-continued', 'feature/dark', null]);

    // Fails again: back to "didn't finish", now on the newer branch, so it can be continued from there.
    list.jobEnded({ branch: 'feature/dark-continued', status: 'failed' });
    assert.deepEqual([a.status, a.continuing], ['failed', false]);
    list.continued({ from: 'feature/dark-continued', branch: 'feature/dark-continued-2' });
    list.jobEnded({ branch: 'feature/dark-continued-2', status: 'done' });
    assert.deepEqual([a.status, a.continuing, a.branch, a.note], ['done', false, 'feature/dark-continued-2', null]);
    assert.deepEqual(list.toGather().map((t) => t.id), [a.id], 'its work still goes to the gathering branch');
    assert.equal(new Tasks(null, dir).tasks[0].status, 'done', 'remembered');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('after a usage limit, autopilot carries on with the task on the same branch', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const one = list.add({ prompt: 'One', base: 'main' });
    const started = [];
    const continued = [];
    let canGoOn = true;
    const opts = {
      startJob: async (job) => started.push(job),
      continueJob: async (job) => (canGoOn ? (continued.push(job), { branch: job.branch, attempt: continued.length + 1 }) : null),
      taken: async () => started.map((j) => j.branch),
      log: quiet,
    };
    list.setAutopilot({ on: true });
    await list.tick(opts);
    const branch = one.branch;
    one.gatherInto = 'autopilot/x';
    list.jobEnded({ branch, status: 'failed', summary: 'Claude AI usage limit reached' });
    assert.equal(one.status, 'waiting');

    list.autopilot.pausedUntil = Date.now() - 1;
    await list.tick(opts);
    assert.equal(started.length, 1, 'no new branch');
    assert.deepEqual(continued, [{ branch, reason: 'limit', model: null }]);
    assert.deepEqual([one.status, one.branch, one.resumeFrom, one.attempt, one.gatherInto], ['building', branch, null, 2, 'autopilot/x']);

    // Its record of Claude's work is gone: a new branch carries on from the work instead.
    list.jobEnded({ branch, status: 'failed', summary: 'limit reached' });
    canGoOn = false;
    list.autopilot.pausedUntil = Date.now() - 1;
    await list.tick(opts);
    assert.equal(started.length, 2);
    assert.equal(started[1].base, branch);
    assert.notEqual(one.branch, branch);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Continue this task" on the same branch keeps the task where it started', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Add dark mode', base: 'main' });
    Object.assign(a, { status: 'building', branch: 'feature/dark', startedFrom: 'main' });
    list.jobEnded({ branch: 'feature/dark', status: 'failed' });
    list.continued({ from: 'feature/dark', branch: 'feature/dark', attempt: 2 });
    assert.deepEqual([a.status, a.continuing, a.branch, a.continuedFrom, a.startedFrom, a.attempt], ['building', true, 'feature/dark', null, 'main', 2]);
    list.jobEnded({ branch: 'feature/dark', status: 'failed' });
    assert.deepEqual([a.status, a.continuing, a.attempt], ['failed', false, 2]);
    list.retry(a.id);
    assert.equal(a.attempt, null, 'trying again starts over');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('continuing work that was not started from the task list puts it on the list', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const t = list.continued({ from: 'feature/x', branch: 'feature/x-continued', prompt: 'Make the logo bigger\nand blue', base: 'main' });
    assert.deepEqual([t.title, t.base, t.status, t.continuing, t.branch], ['Make the logo bigger', 'main', 'building', true, 'feature/x-continued']);
    list.jobEnded({ branch: 'feature/x-continued', status: 'done' });
    assert.equal(t.status, 'done');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('after a restart, tasks whose Claude session stopped are marked', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'A', base: 'main' });
    const b = list.add({ prompt: 'B', base: 'main' });
    Object.assign(a, { status: 'building', branch: 'feature/a' });
    Object.assign(b, { status: 'building', branch: 'feature/b' });
    list.reconcile({ 'feature/a': { branch: 'feature/a', status: 'done' }, 'feature/b': { branch: 'feature/b', status: 'interrupted' } });
    assert.equal(a.status, 'done');
    assert.equal(b.status, 'failed');
    assert.match(b.note, /Interrupted/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('plans in a separate read-only checkout and re-arranges the queue', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const reply = JSON.stringify({ summary: 'Tests first.', order: [{ id: '2', why: 'Safety net' }, { id: '1', why: 'Then the feature', after: '2' }] });
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(
      fake,
      `#!/bin/sh
cat > "${dir}/stdin.txt"
pwd > "${dir}/cwd.txt"
echo "$@" > "${dir}/args.txt"
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"README.md"}}]}}'
printf '%s\\n' '${JSON.stringify({ type: 'result', result: reply })}'
`,
      { mode: 0o755 },
    );
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    await assert.rejects(list.startPlan({ defaultBranch: 'main' }), /Add a waiting task/);
    list.add({ prompt: 'Add a feature', base: 'main' });
    list.add({ prompt: 'Write tests', base: 'main' });

    await list.startPlan({ defaultBranch: 'main', branches: ['main'] });
    assert.equal(list.plan.status, 'thinking');
    while (list.plan.status === 'thinking') await once(list, 'tasks');

    assert.equal(list.plan.status, 'done', list.plan.error);
    assert.equal(list.plan.summary, 'Tests first.');
    assert.deepEqual(list.tasks.map((t) => t.title), ['Write tests', 'Add a feature']);
    assert.equal(list.tasks[1].dependsOn, '2');
    assert.equal(list.tasks[1].why, 'Then the feature');
    assert.match(fs.readFileSync(path.join(dir, 'stdin.txt'), 'utf8'), /\[1\] Add a feature/);
    assert.match(fs.readFileSync(path.join(dir, 'args.txt'), 'utf8'), /--disallowedTools \S*Edit/);
    assert.match(fs.readFileSync(path.join(dir, 'args.txt'), 'utf8'), /--disallowedTools \S*ScheduleWakeup,CronCreate,CronDelete/);
    const cwd = fs.readFileSync(path.join(dir, 'cwd.txt'), 'utf8').trim();
    assert.notEqual(cwd, repoDir);
    assert.equal(fs.existsSync(cwd), false, 'the temporary checkout is removed afterwards');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('autopilot plans the order before building, and plans again when tasks are added', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    // A fake Claude that puts the tasks in reverse id order and counts how often it was asked.
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(
      fake,
      `#!/usr/bin/env node
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls.txt'))}, 'x\\n');
const ids = [...fs.readFileSync(0, 'utf8').matchAll(/^\\[(\\d+)\\]/gm)].map((m) => m[1]).sort((a, b) => b - a);
const reply = JSON.stringify({ summary: 'Planned.', order: ids.map((id) => ({ id })) });
console.log(JSON.stringify({ type: 'result', result: reply }));
`,
      { mode: 0o755 },
    );
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    const calls = () => (fs.existsSync(path.join(dir, 'calls.txt')) ? fs.readFileSync(path.join(dir, 'calls.txt'), 'utf8').trim().split('\n').length : 0);
    const planned = () => new Promise((resolve) => list.once('planned', resolve));
    list.add({ prompt: 'One', base: 'main' });
    list.add({ prompt: 'Two', base: 'main' });
    const started = [];
    const opts = {
      startJob: async (job) => started.push(job),
      taken: async () => started.map((j) => j.branch),
      planContext: async () => ({ defaultBranch: 'main', branches: ['main'] }),
      log: quiet,
    };
    list.setAutopilot({ on: true, gather: false });

    let done = planned();
    await list.tick(opts);
    assert.equal(list.plan.status, 'thinking', 'plans first');
    assert.equal(started.length, 0, 'nothing is built while Claude plans');
    await list.tick(opts);
    assert.equal(started.length, 0, 'still waiting for the plan');
    await done;
    assert.equal(list.plan.status, 'done', list.plan.error);
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.prompt), ['Two'], 'built in the planned order');
    assert.equal(calls(), 1);

    // Nothing new: no new plan. A new task: planned again before the next one starts.
    list.jobEnded({ branch: started[0].branch, status: 'done' });
    list.add({ prompt: 'Three', base: 'main' });
    done = planned();
    await list.tick(opts);
    assert.equal(list.plan.status, 'thinking');
    await done;
    await list.tick(opts);
    assert.equal(calls(), 2);
    assert.deepEqual(started.map((j) => j.prompt), ['Two', 'Three']);

    // Planning that fails doesn't stop autopilot: it carries on in the list's order, without asking again.
    fs.writeFileSync(fake, '#!/bin/sh\necho x >> "' + dir + '/calls.txt"\nexit 1\n', { mode: 0o755 });
    list.jobEnded({ branch: started[1].branch, status: 'done' });
    list.add({ prompt: 'Four', base: 'main' });
    done = planned();
    await list.tick(opts);
    await done;
    assert.equal(list.plan.status, 'failed');
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.prompt), ['Two', 'Three', 'One']);
    assert.equal(calls(), 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('autopilot gathers on one new branch made from main: tasks start there and remember where their work goes', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    // dev has work of its own; 'merged' is a branch whose work is in main already (merged since).
    await git(['branch', 'merged'], { cwd: repoDir });
    await git(['checkout', '-q', '-b', 'dev'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'dev work'], { cwd: repoDir });
    await git(['checkout', '-q', 'main'], { cwd: repoDir });
    const repo = new Repo(repoDir);
    const list = new Tasks(repo, path.join(dir, 'data'));
    assert.equal(list.autopilot.gather, true, 'gathering is on unless switched off');
    const a = list.add({ prompt: 'Add login', base: 'main' });
    const b = list.add({ prompt: 'Add logout', base: 'main' });
    b.dependsOn = a.id;
    const c = list.add({ prompt: 'Polish dev', base: 'dev' });
    const d = list.add({ prompt: 'Tidy merged', base: 'merged' });
    for (const t of [a, b, c, d]) t.touches = [`${t.id}.js`]; // separate files: they may run side by side
    const started = [];
    const opts = {
      startJob: async (job) => started.push(job),
      taken: async () => ['main', 'dev', 'merged', ...started.map((j) => j.branch)],
      defaultBranch: async () => 'main',
      log: quiet,
    };
    list.setAutopilot({ on: true, maxParallel: 3 });
    await list.tick(opts);
    const g = list.autopilot.gatherBranch;
    assert.match(g, /^autopilot\/\d{4}-\d{2}-\d{2}$/);
    assert.equal(list.autopilot.gatherBase, 'main');
    assert.equal(await repo.resolve(g), await repo.resolve('main'), 'made from main');
    assert.deepEqual(started.map((j) => [j.prompt, j.base]), [['Add login', g], ['Polish dev', 'dev'], ['Tidy merged', g]]);
    assert.equal(a.gatherInto, g);
    assert.equal(c.gatherInto, null, 'a task from a branch with work of its own stays on its own');
    assert.equal(d.gatherInto, g, 'a task from a branch that is in main already goes into the gathering branch');

    // B builds on A: it waits while A's work is being fitted in, then starts from the gathering branch.
    list.jobEnded({ branch: a.branch, status: 'done' });
    list.setGathered(a.id, 'catching-up', { tried: true });
    await list.tick(opts);
    assert.equal(started.length, 3);
    list.setGathered(a.id, 'merged');
    await list.tick(opts);
    assert.deepEqual([started[3].prompt, started[3].base], ['Add logout', g]);
    assert.equal(b.gatherInto, g);

    list.jobEnded({ branch: b.branch, status: 'done' });
    list.setGathered(b.id, 'merged');
    list.jobEnded({ branch: c.branch, status: 'done' });
    list.jobEnded({ branch: d.branch, status: 'done' });
    list.setGathered(d.id, 'merged');
    await list.tick(opts);
    assert.equal(list.autopilot.on, false);
    assert.match(list.autopilot.note, new RegExp(`All tasks are done. The finished work is together on ${g}`));

    // Switched on again while the gathering branch still has work that isn't in main: it carries on with it.
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'gathered'], { cwd: repoDir });
    await git(['branch', '-f', g, 'HEAD'], { cwd: repoDir });
    await git(['reset', '-q', '--hard', 'HEAD~1'], { cwd: repoDir });
    list.setAutopilot({ on: true });
    assert.equal(await list.ensureGatherBranch({ defaultBranch: 'main', fresh: true }), g);
    // Once its work is in main (e.g. its PR was accepted), switching on starts a new one.
    await git(['merge', '-q', '--ff-only', g], { cwd: repoDir });
    const next = await list.ensureGatherBranch({ defaultBranch: 'main', fresh: true });
    assert.notEqual(next, g);
    assert.match(next, /^autopilot\/.*-2$/);

    // Another starting branch, or gathering switched off.
    list.setAutopilot({ gatherFrom: 'dev' });
    const onDev = await list.ensureGatherBranch({ defaultBranch: 'main' });
    assert.equal(list.autopilot.gatherBase, 'dev');
    assert.equal(await repo.resolve(onDev), await repo.resolve('dev'));
    list.setAutopilot({ gather: false });
    assert.equal(await list.ensureGatherBranch({ defaultBranch: 'main' }), null);
    assert.equal(list.gathering(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task whose starting branch is already in main starts from main instead', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const commit = (msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', msg], { cwd: repoDir });
    // 'feature/a' has work of its own; 'feature/old' was merged into main, and main has moved on since.
    await git(['checkout', '-q', '-b', 'feature/old'], { cwd: repoDir });
    await commit('old work');
    await git(['checkout', '-q', 'main'], { cwd: repoDir });
    await git(['merge', '-q', '--no-ff', '-m', 'merge old', 'feature/old'], { cwd: repoDir });
    await commit('newer main work');
    await git(['checkout', '-q', '-b', 'feature/a'], { cwd: repoDir });
    await commit('a work');
    await git(['checkout', '-q', 'main'], { cwd: repoDir });

    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'));
    list.setAutopilot({ gather: false });
    const started = [];
    const startJob = async (job) => started.push(job);
    const taken = ['main', 'feature/old', 'feature/a'];

    const fromOld = list.add({ prompt: 'Build on old', base: 'feature/old' });
    await list.start(fromOld.id, { startJob, taken, defaultBranch: async () => 'main' });
    assert.equal(started[0].base, 'main', 'feature/old is all in main, which is newer');
    assert.equal(fromOld.startedFrom, 'main');
    assert.equal(fromOld.movedFrom, 'feature/old');

    const fromA = list.add({ prompt: 'Build on a', base: 'feature/a' });
    await list.start(fromA.id, { startJob, taken, defaultBranch: 'main' });
    assert.equal(started[1].base, 'feature/a', 'a branch with work of its own stays');
    assert.equal(fromA.movedFrom, null);

    const fromMain = list.add({ prompt: 'Plain', base: 'main' });
    await list.start(fromMain.id, { startJob, taken, defaultBranch: 'main' });
    assert.equal(started[2].base, 'main');
    assert.equal(fromMain.movedFrom, null);

    // Builds on an earlier task whose branch has since been accepted into main: starts from main.
    const first = list.add({ prompt: 'First', base: 'main' });
    first.status = 'done';
    first.branch = 'feature/old';
    const second = list.add({ prompt: 'Second', base: 'main' });
    second.dependsOn = first.id;
    await list.start(second.id, { startJob, taken, defaultBranch: 'main' });
    assert.equal(started[3].base, 'main');
    assert.equal(second.movedFrom, 'feature/old');

    // Without knowing the main line, it keeps the old behaviour.
    const third = list.add({ prompt: 'Third', base: 'feature/old' });
    await list.start(third.id, { startJob, taken });
    assert.equal(started[4].base, 'feature/old');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a PR from the gathering branch closes the issues of every task added to it', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Fix A', base: 'main', issue: { number: 7 } });
    const b = list.add({ prompt: 'Fix B', base: 'main', issue: { number: 3 } });
    const c = list.add({ prompt: 'Fix C', base: 'main', issue: { number: 9 } });
    Object.assign(a, { status: 'done', branch: 'feature/a', startedFrom: 'autopilot/x', gatherInto: 'autopilot/x', gathered: 'merged' });
    Object.assign(b, { status: 'done', branch: 'feature/b', startedFrom: 'autopilot/x', gatherInto: 'autopilot/x', gathered: 'merged' });
    Object.assign(c, { status: 'done', branch: 'feature/c', startedFrom: 'autopilot/x', gatherInto: 'autopilot/x', gathered: 'clash' });
    assert.deepEqual(list.issuesFor('autopilot/x'), [3, 7], 'not the one that could not be added');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude can skip a task: it is marked skipped with the reason, and later tasks go on without it', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Make it nicer', base: 'main' });
    const b = list.add({ prompt: 'Add logout', base: 'dev' });
    b.dependsOn = a.id;
    const started = [];
    const opts = {
      startJob: async (job) => started.push(job),
      taken: async () => ['main', ...started.map((j) => j.branch)],
      log: quiet,
    };
    list.setAutopilot({ on: true, gather: false });
    await list.tick(opts);
    assert.equal(started.length, 1);

    list.jobEnded({ branch: a.branch, status: 'skipped', skipReason: 'Too vague: nicer in what way?' });
    assert.equal(a.status, 'skipped');
    assert.equal(a.note, 'Too vague: nicer in what way?');
    assert.equal(a.skipReason, 'Too vague: nicer in what way?');

    // The task that was to build on it starts from its own branch instead of waiting for ever.
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.base), ['main', 'dev']);
    list.jobEnded({ branch: b.branch, status: 'done' });
    await list.tick(opts);
    assert.equal(list.autopilot.on, false);
    assert.match(list.autopilot.note, /All tasks are done\. Claude skipped one task/);

    // Put back with a clearer description.
    assert.throws(() => list.retry(b.id), /didn't finish or was skipped/);
    list.retry(a.id, { prompt: 'Use larger buttons on the start screen' });
    assert.equal(a.status, 'waiting');
    assert.equal(a.prompt, 'Use larger buttons on the start screen');
    assert.equal(a.title, 'Use larger buttons on the start screen');
    assert.equal(a.note, null);
    assert.equal(a.skipReason, null);
    assert.equal(a.branch, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a waiting task can be edited, and is planned in again', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Add a dark mode', base: 'main' });
    const b = list.add({ prompt: 'Add a help page', base: 'main' });
    list.plan.plannedIds = [a.id, b.id];
    a.why = 'Small, so first';
    assert.equal(list.needsPlan(), false);

    list.edit(a.id, { prompt: '  Add a dark mode toggle in Settings\nwith a moon icon ' });
    assert.equal(a.prompt, 'Add a dark mode toggle in Settings\nwith a moon icon');
    assert.equal(a.title, 'Add a dark mode toggle in Settings');
    assert.equal(a.why, null);
    assert.equal(list.needsPlan(), true);

    list.edit(b.id, { base: 'dev' });
    assert.equal(b.base, 'dev');
    assert.equal(b.prompt, 'Add a help page');

    assert.throws(() => list.edit(a.id, { prompt: '   ' }), /Describe what the task should do/);
    b.status = 'building';
    assert.throws(() => list.edit(b.id, { prompt: 'Something else' }), /still waiting/);
    // Waiting again after the usage limit stopped it: already started, so it can't be changed either.
    Object.assign(b, { status: 'waiting', resumeFrom: 'feature/add-a-help-page' });
    assert.throws(() => list.edit(b.id, { prompt: 'Something else' }), /already started/);
    Object.assign(b, { resumeFrom: null });

    // Saved, so it survives a restart.
    const again = new Tasks(null, dir);
    assert.equal(again.get(a.id).prompt, 'Add a dark mode toggle in Settings\nwith a moon icon');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task Claude asks about waits for the answer while autopilot goes on with the others', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Add a button', base: 'main' });
    const b = list.add({ prompt: 'Add a footer', base: 'main' });
    const c = list.add({ prompt: 'Style the button', base: 'main' });
    c.dependsOn = a.id;
    const started = [];
    const opts = {
      startJob: async (job) => started.push(job),
      taken: async () => ['main', ...started.map((j) => j.branch)],
      log: quiet,
    };
    list.setAutopilot({ on: true, gather: false, maxParallel: 1 });
    await list.tick(opts);
    assert.equal(started.length, 1);

    list.jobEnded({ branch: a.branch, status: 'question', question: 'Blue or green?' });
    assert.equal(a.status, 'question');
    assert.equal(a.question, 'Blue or green?');
    assert.ok(a.branch, 'it keeps its branch');

    // Its place is free: the next independent task starts, the one building on it waits.
    await list.tick(opts);
    assert.equal(started.length, 2);
    assert.equal(b.status, 'building');
    assert.equal(c.status, 'waiting');
    list.jobEnded({ branch: b.branch, status: 'done' });
    await list.tick(opts);
    assert.equal(started.length, 2);
    assert.equal(list.autopilot.on, true, 'autopilot stays on while the question waits');
    assert.match(list.autopilot.note, /Waiting for you: Claude has a question about a task/);

    // Answered: Claude carries on with it, and afterwards with the task that builds on it.
    assert.equal(list.answered(a.branch), a);
    assert.equal(a.status, 'building');
    assert.equal(a.question, null);
    await list.tick(opts);
    assert.equal(list.autopilot.note, null);
    list.jobEnded({ branch: a.branch, status: 'done' });
    await list.tick(opts);
    assert.equal(started.length, 3);
    assert.equal(started[2].base, a.branch);
    list.jobEnded({ branch: c.branch, status: 'done' });
    await list.tick(opts);
    assert.equal(list.autopilot.on, false);
    assert.match(list.autopilot.note, /All tasks are done/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a task remembers which branch of each project it uses works against, and starts Claude with it", async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const deps = [{ path: '/work/bike-fit', create: true, from: 'fix-saddle' }];
    const t = list.add({ prompt: 'Pedal faster', base: 'main', deps });
    list.add({ prompt: 'Plain', base: 'main', deps: [] });
    assert.deepEqual(new Tasks(null, dir).get(t.id).deps, deps, 'kept after a restart');
    assert.equal(list.tasks[1].deps, null);
    const started = [];
    await list.start(t.id, { startJob: async (job) => started.push(job), taken: ['main'] });
    assert.deepEqual(started[0].deps, deps);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task started from Code Space passes on what it is about, and whether to leave out the map', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const focus = { id: 'a.js#f', kind: 'function', name: 'f', path: 'a.js' };
    const a = list.add({ prompt: 'Change f', base: 'main', focus, useMap: false });
    const b = list.add({ prompt: 'Plain', base: 'main' });
    const started = [];
    const startJob = async (job) => started.push(job);
    await list.start(a.id, { startJob, taken: [] });
    await list.start(b.id, { startJob, taken: [a.branch] });
    assert.deepEqual(started[0].focus, focus);
    assert.equal(started[0].useMap, false);
    assert.equal('focus' in started[1], false);
    assert.equal('useMap' in started[1], false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task the person stopped didn\'t finish, and starting it over from another branch builds it again from there', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const t = list.add({ prompt: 'Do A', base: 'feature/wrong' });
    Object.assign(t, { status: 'building', branch: 'feature/do-a', startedFrom: 'feature/wrong', startedAt: 1 });
    list.jobEnded({ branch: 'feature/do-a', status: 'stopped', summary: 'Claude AI usage limit reached' });
    assert.equal(t.status, 'failed', 'stopping is never mistaken for a usage limit');
    assert.equal(t.note, 'You stopped this task');

    assert.equal(list.restarted({ branch: 'feature/do-a', base: 'main' }), t);
    assert.equal(t.status, 'building');
    assert.equal(t.base, 'main');
    assert.equal(t.startedFrom, 'main');
    assert.equal(t.note, null);
    assert.equal(list.restarted({ branch: 'feature/other', base: 'main' }), null, 'work not on the list has no task');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reads Claude\'s suggestions to combine tasks, dropping ones that make no sense', () => {
  const reply = JSON.stringify({
    summary: 'Do the colours together.',
    order: [{ id: '1' }, { id: '2' }, { id: '3' }],
    merge: [
      { ids: ['1', '2', '99'], title: 'Colours', prompt: 'Do A and B', why: 'Same screen' },
      { ids: ['2', '3'], title: 'Again', prompt: 'B is used already' },
      { ids: ['3'], title: 'Alone', prompt: 'Only one task' },
      { ids: ['1', '3'], title: 'No description' },
    ],
  });
  const plan = parsePlan(reply, ['1', '2', '3']);
  assert.deepEqual(plan.merges, [{ ids: ['1', '2'], title: 'Colours', prompt: 'Do A and B', why: 'Same screen' }]);
  assert.deepEqual(parsePlan('{"order":[{"id":"1"}]}', ['1']).merges, []);
  assert.deepEqual(parseMerges('nonsense', new Set(['1'])), []);
  assert.match(planPrompt({ defaultBranch: 'main', tasks: [] }), /"merge"/);
});

test('combining tasks waits for the person: yes makes one task, no keeps them apart', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, path.join(dir, 'data'));
    const a = list.add({ prompt: 'Make the button blue', base: 'main', issue: { number: 4 } });
    const b = list.add({ prompt: 'Make the button round', base: 'main', issue: { number: 7 } });
    const c = list.add({ prompt: 'Add a help page', base: 'main' });
    const d = list.add({ prompt: 'Link the help page', base: 'main' });
    const e = list.add({ prompt: 'Something on dev', base: 'dev' });
    list.plan.plannedIds = [a.id, b.id, c.id, d.id, e.id]; // as startPlan does
    list.applyPlan({
      summary: 'Buttons first.',
      order: [{ id: a.id }, { id: c.id, touches: ['help.js'] }, { id: b.id }, { id: d.id, after: b.id }, { id: e.id, touches: ['dev.js'] }],
      merges: [
        { ids: [a.id, b.id], title: 'Restyle the button', prompt: 'Make the button blue and round', why: 'Same button' },
        { ids: [c.id, e.id], title: 'Different starts', prompt: 'x' }, // not from the same branch: not suggested
      ],
    });
    assert.equal(list.plan.merges.length, 1);
    const key = list.plan.merges[0].key;
    assert.equal(a.mergeProposal, key);
    assert.equal(c.mergeProposal, undefined);
    // Until the person answers, autopilot leaves the suggested tasks alone.
    assert.deepEqual(startable(list.tasks, 5).map((t) => t.id), [c.id, e.id]);

    const combined = list.acceptMerge(key);
    assert.equal(combined.id, a.id);
    assert.equal(combined.title, 'Restyle the button');
    assert.equal(combined.prompt, 'Make the button blue and round');
    assert.deepEqual(combined.mergedFrom, ['Make the button blue', 'Make the button round']);
    assert.deepEqual(list.tasks.map((t) => t.id), [a.id, c.id, d.id, e.id]);
    assert.equal(d.dependsOn, a.id, 'what built on a combined task builds on the combined one');
    assert.deepEqual(list.plan.merges, []);
    assert.equal(list.needsPlan(), false, 'combining doesn\'t ask for a new plan');
    Object.assign(combined, { status: 'done', branch: 'restyle' });
    assert.deepEqual(list.issuesFor('restyle'), [4, 7], 'the combined work closes both issues');
    assert.throws(() => list.acceptMerge(key), /not there any more/);

    // Saying no: the tasks stay as they were and can be built.
    list.applyPlan({ summary: '', order: [{ id: c.id }, { id: d.id }], merges: [{ ids: [c.id, d.id], title: 'Help', prompt: 'Help page with link' }] });
    assert.equal(list.plan.merges.length, 1);
    list.declineMerge(list.plan.merges[0].key);
    assert.deepEqual(list.plan.merges, []);
    assert.equal(c.mergeProposal, undefined);
    assert.equal(list.tasks.length, 4);

    // Changing or removing a suggested task withdraws the suggestion.
    list.applyPlan({ summary: '', order: [{ id: c.id }, { id: d.id }], merges: [{ ids: [c.id, d.id], title: 'Help', prompt: 'Help page with link' }] });
    list.edit(c.id, { prompt: 'Add a bigger help page' });
    assert.deepEqual(list.plan.merges, []);
    assert.equal(d.mergeProposal, undefined);

    // Remembered across a restart.
    list.applyPlan({ summary: '', order: [{ id: c.id }, { id: d.id }], merges: [{ ids: [c.id, d.id], title: 'Help', prompt: 'Help page with link' }] });
    const again = new Tasks(null, path.join(dir, 'data'));
    assert.equal(again.plan.merges.length, 1);
    assert.equal(again.get(c.id).mergeProposal, again.plan.merges[0].key);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('autopilot stays on while Claude\'s suggestion to combine tasks waits for an answer', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, path.join(dir, 'data'));
    const a = list.add({ prompt: 'One', base: 'main' });
    const b = list.add({ prompt: 'Two', base: 'main' });
    list.applyPlan({ summary: '', order: [{ id: a.id }, { id: b.id }], merges: [{ ids: [a.id, b.id], title: 'Both', prompt: 'One and two' }] });
    const started = [];
    const opts = { startJob: async (job) => started.push(job), taken: async () => [], log: quiet };
    list.setAutopilot({ on: true, gather: false });
    await list.tick(opts);
    assert.equal(started.length, 0);
    assert.equal(list.autopilot.on, true);
    assert.match(list.autopilot.note, /combining/);
    list.acceptMerge(list.plan.merges[0].key);
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.prompt), ['One and two']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tasks saved by the removed cloud trial load as ordinary tasks', () => {
  const dir = tmp();
  const t = (id, status, extra = {}) => ({ id, title: `t${id}`, prompt: `t${id}`, base: 'main', status, branch: null, cloud: { url: 'x', branch: 'task/x' }, ...extra });
  fs.writeFileSync(path.join(dir, 'tasks.json'), JSON.stringify({ tasks: [
    t('1', 'cloud', { branch: 'task/x', startedAt: 5 }),
    t('2', 'failed', { note: "Claude's cloud didn't finish this task." }),
    t('3', 'done', { branch: 'task/done' }),
  ], nextId: 4 }));
  const list = new Tasks(null, dir);
  const [a, b, c] = list.tasks;
  assert.equal(a.status, 'waiting');
  assert.equal(a.branch, null);
  assert.equal(b.status, 'failed');
  assert.equal(c.status, 'done');
  assert.equal(c.branch, 'task/done');
  for (const x of list.tasks) assert.equal('cloud' in x, false);
  assert.doesNotThrow(() => list.remove('1'));
});

// Accepting a suggestion while autopilot runs keeps it out of that run (a draft keeps the run's default).
function listWithSuggestion(dir) {
  const list = new Tasks(null, dir);
  list.add({ prompt: 'One', base: 'main' }).touches = ['one.js'];
  list.add({ prompt: 'Two', base: 'main' }).touches = ['two.js'];
  const [s] = list.addSuggestions({ key: 'k', from: 'feature/x', base: 'main', suggestions: [{ title: 'Idea', prompt: 'Idea' }] });
  s.touches = ['idea.js']; // each changes files of its own, so they may run side by side
  return { list, s };
}

test('accepting a suggestion during an "every task" run leaves it out and keeps the others in', () => {
  const dir = tmp();
  try {
    const { list, s } = listWithSuggestion(dir);
    list.setAutopilot({ on: true });
    list.acceptSuggestion(s.id);
    assert.deepEqual(list.autopilot.only, ['1', '2']);
    assert.deepEqual(startable(list.tasks, 5, list.autopilot.only).map((t) => t.id), ['1', '2']);
    list.setAutopilotTask(s.id, true);
    assert.deepEqual(list.autopilot.only, ['1', '2', s.id]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('accepting a suggestion during a picked run keeps it out', () => {
  const dir = tmp();
  try {
    const { list, s } = listWithSuggestion(dir);
    list.setAutopilot({ on: true, only: ['2'] });
    list.acceptSuggestion(s.id);
    assert.deepEqual(list.autopilot.only, ['2']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('accepting a suggestion with autopilot off makes it a normal waiting task', () => {
  const dir = tmp();
  try {
    const { list, s } = listWithSuggestion(dir);
    list.acceptSuggestion(s.id);
    assert.equal(list.autopilot.only ?? null, null);
    list.setAutopilot({ on: true });
    assert.equal(list.autopilot.only ?? null, null);
    assert.deepEqual(startable(list.tasks, 5, null).map((t) => t.id), ['1', '2', s.id]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('accepting a draft during an "every task" run behaves as before', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    list.add({ prompt: 'One', base: 'main' });
    const d = list.add({ prompt: 'Draft', base: 'main', draft: true });
    list.setAutopilot({ on: true });
    list.acceptSuggestion(d.id);
    assert.equal(list.autopilot.only ?? null, null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a task added from the chat during an "every task" run stays out of it until switched on', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    list.add({ prompt: 'One', base: 'main' }).touches = ['one.js'];
    list.add({ prompt: 'Two', base: 'main' }).touches = ['two.js'];
    list.setAutopilot({ on: true });
    const c = list.add({ prompt: 'From chat', base: 'main', fromChat: true });
    c.touches = ['chat.js'];
    assert.deepEqual(list.autopilot.only, ['1', '2']);
    assert.deepEqual(startable(list.tasks, 5, list.autopilot.only).map((t) => t.id), ['1', '2']);
    list.setAutopilotTask(c.id, true);
    assert.deepEqual(list.autopilot.only, ['1', '2', c.id]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a task added from the chat during a picked run, or with autopilot off, is added as before', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    list.add({ prompt: 'One', base: 'main' });
    list.add({ prompt: 'Two', base: 'main' });
    list.add({ prompt: 'Off', base: 'main', fromChat: true });
    assert.equal(list.autopilot.only ?? null, null);
    list.setAutopilot({ on: true, only: ['2'] });
    list.add({ prompt: 'Picked run', base: 'main', fromChat: true });
    assert.deepEqual(list.autopilot.only, ['2']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a task the person adds during an "every task" run still joins it', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    list.add({ prompt: 'One', base: 'main' });
    list.setAutopilot({ on: true });
    list.add({ prompt: 'Mine', base: 'main' });
    assert.equal(list.autopilot.only ?? null, null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- one way to carry on after the usage limit ----------------------------------------------------------------

// A task autopilot was building on `branch` when Claude hit its usage limit: waiting again, resumeFrom = branch.
async function stoppedByLimit(list, { resumeAfterLimit = true } = {}) {
  const task = list.add({ prompt: 'Add a dark mode toggle\nwith details', base: 'main', model: { model: 'opus', effort: 'high' } });
  const started = [];
  list.setAutopilot({ on: true, resumeAfterLimit });
  await list.tick({ startJob: async (job) => started.push(job), taken: async () => [], log: quiet });
  const branch = task.branch;
  task.gatherInto = 'autopilot/x';
  list.jobEnded({ branch, status: 'failed', summary: "You've hit your 5-hour limit · resets 3pm" });
  assert.deepEqual([task.status, task.resumeFrom, task.branch], ['waiting', branch, null]);
  return { task, branch };
}

test('continuing a branch takes over the task waiting there after the usage limit: no second task', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    // "Carry on after the limit resets" off: autopilot stopped, the task waits to carry on.
    const { task, branch } = await stoppedByLimit(list, { resumeAfterLimit: false });
    assert.equal(list.autopilot.on, false);
    assert.equal(list.heldByAutopilot(branch), null, 'autopilot is off, so it holds nothing');
    const count = list.tasks.length;
    const after = list.continued({ from: branch, branch, prompt: 'Add a dark mode toggle', base: 'main', attempt: 2 });
    assert.equal(after, task, 'the same task');
    assert.equal(list.tasks.length, count, 'no new task');
    assert.deepEqual(
      [task.status, task.branch, task.resumeFrom, task.title, task.gatherInto, task.attempt, task.model.model],
      ['building', branch, null, 'Add a dark mode toggle', 'autopilot/x', 2, 'opus'],
    );
    // Autopilot switched on again doesn't start it a second time.
    const started = [];
    const continued = [];
    list.setAutopilot({ on: true });
    await list.tick({ startJob: async (j) => started.push(j), continueJob: async (j) => (continued.push(j), { attempt: 3 }), taken: async () => [], log: quiet });
    assert.deepEqual([started.length, continued.length], [0, 0]);
    // When Claude finishes there, it is that task that is done (and its work is still gathered).
    assert.equal(list.jobEnded({ branch, status: 'done' }), task);
    assert.equal(task.status, 'done');
    assert.deepEqual(list.toGather(), [task]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('while autopilot holds a task after the usage limit, continuing its branch carries on autopilot instead', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const { task, branch } = await stoppedByLimit(list);
    assert.ok(list.autopilot.pausedUntil > Date.now(), 'paused until the limit resets');
    list.autopilot.pausedUntil = Date.now() + 60 * 60 * 1000;
    assert.equal(list.heldByAutopilot(branch), task);
    assert.equal(list.heldByAutopilot('feature/other'), null);

    // "Continue this task" on the branch (see /branches/continue): what "Carry on now" does.
    const count = list.tasks.length;
    assert.equal(list.carryOnHeld(branch), task);
    assert.equal(list.autopilot.pausedUntil, null, 'no longer paused');
    assert.equal(list.autopilot.note, null);
    assert.equal(task.status, 'waiting', 'nothing started separately: autopilot carries it on');

    const started = [];
    const continued = [];
    await list.tick({
      startJob: async (j) => started.push(j),
      continueJob: async (j) => (continued.push(j), { branch: j.branch, attempt: 2 }),
      isRunning: () => false,
      taken: async () => [],
      log: quiet,
    });
    assert.equal(started.length, 0, 'no new branch');
    assert.deepEqual(continued, [{ branch, reason: 'limit', model: { model: 'opus', effort: 'high', by: 'person' } }]);
    assert.deepEqual([task.status, task.branch, task.resumeFrom, task.gatherInto], ['building', branch, null, 'autopilot/x']);
    assert.equal(list.tasks.length, count, 'no new task');
    assert.equal(list.carryOnHeld(branch), null, 'carried on: nothing held there any more');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task left out of autopilot is not held by it; carrying on by hand takes it over', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const { task, branch } = await stoppedByLimit(list);
    list.add({ prompt: 'Other', base: 'main' });
    list.setAutopilotTask(task.id, false);
    assert.equal(list.heldByAutopilot(branch), null);
    assert.equal(list.carryOnHeld(branch), null);
    assert.ok(list.autopilot.pausedUntil, 'still paused');
    const count = list.tasks.length;
    list.continued({ from: branch, branch, attempt: 2 });
    assert.equal(list.tasks.length, count);
    assert.deepEqual([task.status, task.branch, task.resumeFrom], ['building', branch, null]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('autopilot doesn\'t start a second copy when Claude is already working on the branch', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const { task, branch } = await stoppedByLimit(list);
    list.autopilot.pausedUntil = Date.now() - 1;
    const started = [];
    const count = list.tasks.length;
    // The job there runs already (it can't be continued, so continueJob would give null).
    await list.tick({
      startJob: async (j) => started.push(j),
      continueJob: async () => null,
      isRunning: (b) => b === branch,
      taken: async () => [],
      log: quiet,
    });
    assert.equal(started.length, 0, 'no copy on a new branch');
    assert.deepEqual([task.status, task.branch, task.resumeFrom, task.gatherInto], ['building', branch, null, 'autopilot/x']);
    assert.equal(list.tasks.length, count);
    // When that job ends, it is this task's.
    assert.equal(list.jobEnded({ branch, status: 'done' }), task);

    // Its work can't be continued for another reason (its job is gone) and nothing runs there: start from that work.
    const again = await stoppedByLimit(list);
    list.autopilot.pausedUntil = Date.now() - 1;
    await list.tick({ startJob: async (j) => started.push(j), continueJob: async () => null, isRunning: () => false, taken: async () => [], log: quiet });
    assert.equal(started.length, 1);
    assert.equal(started[0].base, again.branch);
    assert.match(started[0].prompt, /Pick up where the last attempt stopped/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('autopilot starts no more tasks once it pauses part-way through starting them', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const one = list.add({ prompt: 'One', base: 'main' });
    const two = list.add({ prompt: 'Two', base: 'main' });
    list.setAutopilot({ on: true, maxParallel: 2 });
    const started = [];
    const later = Date.now() + 60 * 60 * 1000;
    await list.tick({
      // While the first task starts, another job reports the usage limit: autopilot pauses.
      startJob: async (j) => {
        started.push(j);
        list.pause(later);
      },
      taken: async () => started.map((j) => j.branch),
      log: quiet,
    });
    assert.equal(started.length, 1, 'the second task waits for the pause to end');
    assert.deepEqual([one.status, two.status], ['building', 'waiting']);
    assert.equal(list.autopilot.pausedUntil, later);
    assert.equal(list.autopilot.on, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- tasks stopped by the usage limit go first -----------------------------------------------------------------

test('a task stopped by the usage limit carries on before newer tasks, whatever the plan says', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'A', base: 'main' });
    const started = [];
    const continued = [];
    const opts = {
      startJob: async (job) => started.push(job),
      continueJob: async (job) => (continued.push(job), { branch: job.branch, attempt: 2 }),
      taken: async () => started.map((j) => j.branch),
      log: quiet,
    };
    list.setAutopilot({ on: true, gather: false, maxParallel: 1 });
    await list.tick(opts);
    const branch = a.branch;
    assert.equal(a.status, 'building');

    // 1. A hits the usage limit: it waits to carry on from its branch, and autopilot pauses.
    list.jobEnded({ branch, status: 'limit', summary: 'limit' });
    assert.deepEqual([a.status, a.resumeFrom], ['waiting', branch]);
    assert.ok(list.autopilot.pausedUntil > Date.now());
    // 2. Newer tasks arrive meanwhile.
    const b = list.add({ prompt: 'B', base: 'main' });
    const c = list.add({ prompt: 'C', base: 'main' });
    // 3. The project switches Claude account: the pause no longer holds.
    assert.equal(list.accountChanged(), true);
    assert.equal(list.autopilot.pausedUntil, null);
    // 4. A plan puts A last: it stays first all the same.
    list.applyPlan({ summary: 'B, C, A', order: [{ id: b.id }, { id: c.id }, { id: a.id }] });
    assert.deepEqual(list.tasks.filter((t) => t.status === 'waiting').map((t) => t.id), [a.id, b.id, c.id]);
    assert.deepEqual(startable(list.tasks, 1).map((t) => t.id), [a.id]);
    // 5. The next tick carries A on, on its own branch, before B or C start.
    await list.tick(opts);
    assert.deepEqual(continued, [{ branch, reason: 'limit', model: null }]);
    assert.equal(started.length, 1, 'only A\'s first start: B and C wait');
    assert.deepEqual([a.status, a.branch, b.status, c.status], ['building', branch, 'waiting', 'waiting']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('after the limit, autopilot carries the stopped task on before it plans the newer ones, and leaves it out of the plan', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    // A fake Claude that keeps what it was asked and puts the tasks in reverse id order.
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(
      fake,
      `#!/usr/bin/env node
const fs = require('fs');
const input = fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(path.join(dir, 'stdin.txt'))}, input);
const ids = [...input.matchAll(/^\\[(\\d+)\\]/gm)].map((m) => m[1]).sort((a, b) => b - a);
console.log(JSON.stringify({ type: 'result', result: JSON.stringify({ summary: 'Planned.', order: ids.map((id) => ({ id })) }) }));
`,
      { mode: 0o755 },
    );
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    const a = list.add({ prompt: 'A', base: 'main' });
    const started = [];
    const continued = [];
    const opts = {
      startJob: async (job) => started.push(job),
      continueJob: async (job) => (continued.push(job), { branch: job.branch, attempt: 2 }),
      taken: async () => started.map((j) => j.branch),
      planContext: async () => ({ defaultBranch: 'main', branches: ['main'] }),
      log: quiet,
    };
    list.setAutopilot({ on: true, gather: false, maxParallel: 2 });
    await list.tick(opts); // one task: nothing to plan
    const branch = a.branch;
    list.jobEnded({ branch, status: 'limit', summary: 'limit' });
    const b = list.add({ prompt: 'B', base: 'main' });
    const c = list.add({ prompt: 'C', base: 'main' });
    assert.equal(list.needsPlan(), true, 'B and C are new');
    list.accountChanged();

    const planned = new Promise((resolve) => list.once('planned', resolve));
    await list.tick(opts);
    assert.deepEqual(continued.map((j) => j.branch), [branch], 'A carries on at once, before the plan');
    assert.equal(a.status, 'building');
    assert.equal(started.length, 1, 'B and C wait for the plan');
    await planned;
    assert.equal(list.plan.status, 'done', list.plan.error);
    const asked = fs.readFileSync(path.join(dir, 'stdin.txt'), 'utf8');
    assert.doesNotMatch(asked, new RegExp(`^\\[${a.id}\\]`, 'm'), 'A is not planned again');
    assert.match(asked, new RegExp(`^\\[${b.id}\\] B`, 'm'));
    assert.deepEqual(list.plan.plannedIds, [b.id, c.id]);
    list.jobEnded({ branch, status: 'done' }); // without "touches", nothing runs next to A
    await list.tick(opts);
    assert.deepEqual(started.slice(1).map((j) => j.prompt), ['C'], 'the rest in the planned order');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('moving tasks by hand never puts a task stopped by the usage limit behind a normal one', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'A', base: 'main' });
    const b = list.add({ prompt: 'B', base: 'main' });
    const c = list.add({ prompt: 'C', base: 'main' });
    Object.assign(c, { resumeFrom: 'feature/c' });
    list.reorder([]);
    const order = () => list.tasks.filter((t) => t.status === 'waiting').map((t) => t.id);
    assert.deepEqual(order(), [c.id, a.id, b.id], 'pinned to the front');
    list.move(c.id, 1);
    assert.deepEqual(order(), [c.id, a.id, b.id], 'can\'t be moved down past A');
    list.move(a.id, -1);
    assert.deepEqual(order(), [c.id, a.id, b.id], 'A can\'t be moved up past it');
    list.move(b.id, -1);
    assert.deepEqual(order(), [c.id, b.id, a.id], 'normal tasks still move among themselves');
    // A plan that names only normal tasks, or puts it last, leaves it first; dependsOn clean-up still works.
    b.dependsOn = a.id;
    list.applyPlan({ summary: '', order: [{ id: b.id, after: a.id }, { id: a.id }, { id: c.id }] });
    assert.deepEqual(order(), [c.id, b.id, a.id]);
    assert.equal(b.dependsOn, null, 'B can\'t wait for A, which comes after it');
    // startable picks it first even when the list holds it later (e.g. records from before this fix).
    list.tasks = [a, b, c];
    assert.deepEqual(startable(list.tasks, 1).map((t) => t.id), [c.id]);
    assert.deepEqual(startable(list.tasks, 3).map((t) => t.id), [c.id], 'none side by side without touches');
    a.touches = ['x.js'];
    c.touches = ['y.js'];
    assert.deepEqual(startable(list.tasks, 2).map((t) => t.id), [c.id, a.id]);
    // Left out of planning: a held task with one new one is nothing to plan.
    list.reorder([]);
    list.tasks = list.tasks.filter((t) => t.id !== b.id);
    assert.equal(list.needsPlan(), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the planning request mentions limit-stopped tasks only as already in progress', () => {
  const text = planPrompt({ tasks: [{ id: '2', title: 'B', base: 'main', prompt: 'B' }], held: [{ id: '1', title: 'A', resumeFrom: 'feature/a' }], defaultBranch: 'main' });
  assert.match(text, /usage limit interrupted; they carry on first/);
  assert.match(text, /- A \(on branch feature\/a\)/);
  assert.doesNotMatch(text, /^\[1\]/m);
  assert.doesNotMatch(planPrompt({ tasks: [], defaultBranch: 'main' }), /usage limit interrupted/);
});

// ---- tasks built right on an existing branch ("continues X", onBase) ------------------------------------------------

/** A repo with an unmerged branch (feature/x, with work of its own) and one merged into main since (feature/old). */
async function makeBranchesRepo(dir) {
  const repoDir = await makeRepo(dir);
  const commit = (msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', msg], { cwd: repoDir });
  await git(['checkout', '-q', '-b', 'feature/old'], { cwd: repoDir });
  await commit('old work');
  await git(['checkout', '-q', 'main'], { cwd: repoDir });
  await git(['merge', '-q', '--no-ff', '-m', 'merge old', 'feature/old'], { cwd: repoDir });
  await git(['checkout', '-q', '-b', 'feature/x'], { cwd: repoDir });
  await commit('x work');
  await git(['checkout', '-q', 'main'], { cwd: repoDir });
  return repoDir;
}

test('a task built right on its branch keeps that mode through edit, removal and undo, retry and a restart, but not when sent elsewhere', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const t = list.add({ prompt: 'Fix the button from earlier', base: 'feature/x', onBase: true });
    assert.equal(t.onBase, true);
    assert.equal(list.add({ prompt: 'Plain', base: 'main' }).onBase, undefined, 'the default stays "new branch from"');

    list.edit(t.id, { prompt: 'Fix the button from earlier, and its label' });
    assert.equal(t.onBase, true, 'editing the description keeps the mode');
    list.edit(t.id, { onBase: false });
    assert.equal(t.onBase, undefined, 'switched to a new branch from it');
    assert.equal(list.plan.plannedIds.includes(t.id), false, 'a changed mode is planned in again');
    list.edit(t.id, { onBase: true });
    assert.equal(t.onBase, true);

    const { undo } = list.removeKeeping(t.id);
    const back = list.putBack(JSON.parse(JSON.stringify(undo)));
    assert.equal(back.onBase, true, 'put back as it was');

    back.status = 'failed';
    list.retry(back.id);
    assert.equal(back.onBase, true, 'tried again on the same branch');

    const again = new Tasks(null, dir);
    assert.equal(again.get(back.id).onBase, true, 'kept across a restart');
    assert.deepEqual(Object.keys(again.parcel(back.id)).sort(), ['attachments', 'prompt', 'title'], 'sending it to another project drops the mode');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task continuing a branch is built right on it, told so, and is not gathered on autopilot\'s branch', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeBranchesRepo(dir);
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'));
    const worked = [];
    const started = [];
    const opts = {
      startJob: async (job) => started.push(job),
      workOnJob: async (job) => worked.push(job),
      taken: async () => ['main', 'feature/old', 'feature/x', ...started.map((j) => j.branch)],
      defaultBranch: async () => 'main',
      log: quiet,
    };
    const t = list.add({ prompt: 'Finish the x work', base: 'feature/x', onBase: true, issue: 38 });
    list.setAutopilot({ on: true, gather: true });
    await list.tick(opts);

    assert.equal(started.length, 0, 'no new branch is made');
    assert.equal(worked.length, 1);
    assert.equal(worked[0].branch, 'feature/x');
    assert.equal(worked[0].mainBranch, 'main');
    assert.match(worked[0].prompt, /^Finish the x work/);
    assert.match(worked[0].prompt, /continues the existing, unmerged work on branch `feature\/x`/);
    assert.deepEqual(worked[0].issues.map((i) => i.number), [38]);
    assert.equal(t.status, 'building');
    assert.equal(t.branch, 'feature/x');
    assert.equal(t.startedFrom, 'feature/x');
    assert.equal(t.gatherInto, null, 'its work stays on its branch: not gathered, not moved to start from the gathering branch');
    assert.ok(list.autopilot.gatherBranch, 'autopilot still has its gathering branch for the other tasks');

    list.jobEnded({ branch: 'feature/x', status: 'done' });
    assert.equal(t.status, 'done');
    assert.deepEqual(list.toGather(), [], 'nothing to gather');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when it starts, a task continuing a busy branch waits its turn, and starts once the branch is free', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeBranchesRepo(dir);
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'));
    const worked = [];
    let busy = 'Claude is replying in the chat about feature/x';
    const opts = {
      startJob: async () => assert.fail('no new branch'),
      workOnJob: async (job) => worked.push(job),
      taken: ['main', 'feature/x'],
      defaultBranch: 'main',
      busyBranch: (b) => (b === 'feature/x' ? busy : null),
    };
    const t = list.add({ prompt: 'More x', base: 'feature/x', onBase: true });
    const back = await list.start(t.id, opts);
    assert.equal(back.status, 'waiting', 'not stacked on the busy branch');
    assert.equal(t.waitsTurn, true);
    assert.match(t.note, /Waits for feature\/x: Claude is replying in the chat about feature\/x/);
    assert.equal(worked.length, 0);
    assert.deepEqual(list.turnsDue(opts.busyBranch), [], 'still busy');

    busy = null;
    assert.deepEqual(list.turnsDue(opts.busyBranch).map((x) => x.id), [t.id], 'free now: due to start');
    await list.start(t.id, opts);
    assert.equal(t.status, 'building');
    assert.equal(t.waitsTurn, undefined);
    assert.equal(t.note, null);

    // A second task on the same branch waits for the first one (a task the list knows is building there).
    const u = list.add({ prompt: 'Even more x', base: 'feature/x', onBase: true });
    await list.start(u.id, opts);
    assert.equal(u.status, 'waiting');
    assert.match(u.note, new RegExp(`task #${t.id} is being built there`));
    assert.equal(worked.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task continuing a branch merged meanwhile is built on a new branch from main, with a note', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeBranchesRepo(dir);
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'));
    list.setAutopilot({ gather: false });
    const started = [];
    const t = list.add({ prompt: 'Continue old', base: 'feature/old', onBase: true });
    await list.start(t.id, { startJob: async (job) => started.push(job), workOnJob: async () => assert.fail('not on the merged branch'), taken: ['main', 'feature/old', 'feature/x'], defaultBranch: 'main' });
    assert.equal(started.length, 1);
    assert.equal(started[0].base, 'main');
    assert.notEqual(started[0].branch, 'feature/old');
    assert.deepEqual(t.fellBack, { from: 'feature/old', to: 'main', why: 'merged' });
    assert.equal(t.onBase, undefined);
    assert.equal(t.base, 'main');
    list.jobEnded({ branch: started[0].branch, status: 'done' });
    assert.deepEqual(t.fellBack, { from: 'feature/old', to: 'main', why: 'merged' }, 'the note stays once it is done');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task continuing a branch with uncommitted changes in its folder is refused with a note, and autopilot marks it', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeBranchesRepo(dir);
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'));
    const dirty = async (b) => (b === 'feature/x' ? 'feature/x has uncommitted changes in /work/x. Commit or discard them first, then build this task again.' : null);
    const opts = { startJob: async () => assert.fail('no new branch'), workOnJob: async () => assert.fail('not started'), taken: ['main', 'feature/x'], defaultBranch: 'main', branchDirty: dirty };
    const t = list.add({ prompt: 'More x', base: 'feature/x', onBase: true });
    await assert.rejects(list.start(t.id, opts), /uncommitted changes in \/work\/x/);
    assert.equal(t.status, 'waiting', 'it didn\'t start');
    assert.match(t.note, /Commit or discard them first/);
    assert.equal(t.branch, null);

    list.setAutopilot({ on: true, gather: false });
    await list.tick({ ...opts, taken: async () => ['main', 'feature/x'], log: quiet });
    assert.equal(t.status, 'failed');
    assert.match(t.note, /Couldn't start: feature\/x has uncommitted changes/);
    assert.equal(t.branch, null, 'no branch of its own, so nothing to remove');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task continuing a branch never removes it: skipping or failing leaves the branch and its commits', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const t = list.add({ prompt: 'More x', base: 'feature/x', onBase: true });
    Object.assign(t, { status: 'building', branch: 'feature/x' });
    const skipped = list.jobEnded({ branch: 'feature/x', status: 'skipped', skipReason: 'Already there', followUp: true });
    assert.equal(skipped.status, 'skipped');
    assert.equal(removesBranchOnSkip(skipped, { followUp: true }), false);
    assert.equal(removesBranchOnSkip(skipped, {}), false, 'continued a branch: never removed');
    const plain = list.add({ prompt: 'Plain', base: 'main' });
    assert.equal(removesBranchOnSkip(plain, { branch: 'feature/plain' }), true, 'a branch the task made itself still goes');
    assert.equal(removesBranchOnSkip(plain, { followUp: true }), false, 'work added on an existing branch never removes it');

    list.retry(t.id);
    Object.assign(t, { status: 'building', branch: 'feature/x' });
    list.jobEnded({ branch: 'feature/x', status: 'failed', unfinishedReason: 'Tests fail.' });
    assert.equal(t.status, 'failed');
    assert.equal(t.branch, 'feature/x');
    assert.equal(t.note, 'Claude says this isn\'t finished: Tests fail. The commits made so far stay on feature/x.');
    list.remove(t.id);
    assert.ok(!list.tasks.includes(t), 'removing the task only takes it off the list');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('autopilot never runs two tasks on one branch, and waits while the branch is busy elsewhere', async () => {
  const a = { id: '1', status: 'waiting', base: 'feature/x', onBase: true, touches: ['a.js'] };
  const b = { id: '2', status: 'waiting', base: 'feature/x', onBase: true, touches: ['b.js'] };
  const c = { id: '3', status: 'waiting', base: 'main', touches: ['c.js'] };
  assert.deepEqual(startable([a, b, c], 3).map((t) => t.id), ['1', '3'], 'the second one on feature/x waits');
  assert.deepEqual(startable([{ ...a, status: 'building', branch: 'feature/x' }, b, c], 3).map((t) => t.id), ['3']);
  assert.deepEqual(startable([{ ...a, status: 'question', branch: 'feature/x' }, b], 3).map((t) => t.id), [], 'a question there keeps it busy too');
  assert.deepEqual(startable([a, c], 3, null, { busyBranch: (br) => (br === 'feature/x' ? 'Claude is working on feature/x' : null) }).map((t) => t.id), ['3']);

  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const t = list.add({ prompt: 'More x', base: 'feature/x', onBase: true });
    let busy = 'Claude is working on feature/x';
    const worked = [];
    const opts = { startJob: async () => assert.fail('no new branch'), workOnJob: async (job) => worked.push(job), taken: async () => [], busyBranch: () => busy, log: quiet };
    list.setAutopilot({ on: true, gather: false });
    await list.tick(opts);
    assert.equal(list.autopilot.on, true, 'stays on, waiting for the branch');
    assert.match(list.autopilot.note, new RegExp(`Waiting: task #${t.id} continues feature/x, which is busy \\(Claude is working on feature/x\\)`));
    busy = null;
    await list.tick(opts);
    assert.equal(worked.length, 1);
    assert.equal(list.autopilot.note, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('planning is told which tasks continue which branch, and to run two on one branch one after the other', () => {
  const text = planPrompt({ defaultBranch: 'main', tasks: [{ id: '1', title: 'A', base: 'feature/x', onBase: true, prompt: 'Do A' }, { id: '2', title: 'B', base: 'feature/x', onBase: true, prompt: 'Do B' }, { id: '3', title: 'C', base: 'main', prompt: 'Do C' }], branches: ['main', 'feature/x'] });
  assert.match(text, /\[1\] A\ncontinues branch: feature\/x \(built right on it, no new branch\)\nDo A/);
  assert.match(text, /\[3\] C\nstarts from: main\nDo C/);
  assert.match(text, /Two tasks that continue the same\s+branch must run one after the other: set the later one's "after" to the earlier one/);
  assert.doesNotMatch(planPrompt({ defaultBranch: 'main', tasks: [{ id: '3', title: 'C', base: 'main', prompt: 'Do C' }] }), /continues branch/);
});

test('the task last built on a branch is the one that continued it', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const first = list.add({ prompt: 'Make x', base: 'main', issue: 1 });
    Object.assign(first, { status: 'done', branch: 'feature/x', startedFrom: 'main' });
    const more = list.add({ prompt: 'More x', base: 'feature/x', onBase: true, issue: 2 });
    Object.assign(more, { status: 'failed', branch: 'feature/x', startedFrom: 'feature/x' });
    assert.equal(list.taskOn('feature/x'), more);
    assert.deepEqual(list.issuesFor('feature/x'), [1, 2], 'both tasks\' issues are resolved by the branch');
    assert.equal(list.continued({ from: 'feature/x' }), more, '"Continue this task" follows the newest one');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
