// Run with: npm test — the answers "Stop both" (asked in web/src/StopAsk.jsx) of the branch panel and the task list
// switch autopilot off first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

/** A stand-in for the claude CLI: leaves a file, then keeps working until stopped. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
echo work > "work.txt"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Half way"}]}}'
sleep 30
`,
    { mode: 0o755 },
  );
  return fake;
}

/** A project with two waiting tasks and autopilot on (one at a time); the first is building. */
async function setup(dir, run) {
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(dir);
  const { openProject } = await import('./project.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    fs.mkdirSync(app);
    await git(['init', '-q', '-b', 'main'], { cwd: app });
    fs.writeFileSync(path.join(app, 'a.txt'), 'a');
    await git(['add', '.'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: app });
    project = await openProject(app, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0 });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    const until = async (check) => {
      for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
      assert.ok(check());
    };
    const tasks = () => project.tasks.tasks;
    const model = { model: 'sonnet' };
    for (const prompt of ['First task', 'Second task']) {
      const r = await call('/tasks', { base: 'main', prompt, ...model });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
    // Already planned (autopilot would otherwise first ask Claude to plan, which the stand-in never answers).
    project.tasks.plan.plannedIds = tasks().map((t) => t.id);
    for (const [i, t] of tasks().entries()) t.touches = [`f${i}.txt`];
    let r = await call('/tasks/autopilot', { on: true, gather: false, maxParallel: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => tasks()[0].status === 'building' && project.jobs.list()[tasks()[0].branch]?.activity === 'Half way');
    await run({ call, until, tasks, jobs: project.jobs, tasksList: project.tasks });
  } finally {
    server?.close();
    project?.stopWork?.();
    project?.close();
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-stop-autopilot-'));

test('"Stop Claude and autopilot" leaves autopilot off, starts no new task, and puts the task back to carry on', async () => {
  await setup(tmp(), async ({ call, until, tasks, jobs, tasksList }) => {
    const branch = tasks()[0].branch;
    let r = await call('/branches/stop', { branch, andAutopilot: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(tasksList.autopilot.on, false);
    await until(() => jobs.list()[branch].status === 'stopped');
    // As the task list's "Stop both": not failed, but back on the list to carry on from its branch.
    await until(() => tasks()[0].status === 'waiting');
    assert.equal(tasks()[0].resumeFrom, branch);
    assert.match(tasks()[0].note, /^Stopped with autopilot/);
    assert.equal(tasks()[0].stopWithAutopilot, undefined, 'the mark is used up');
    await new Promise((r2) => setTimeout(r2, 300));
    assert.equal(tasks()[1].status, 'waiting', 'the next task did not start');
    // Starting autopilot again carries it on there first.
    r = await call('/tasks/autopilot', { on: true, gather: false, maxParallel: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => tasks()[0].status === 'building' && jobs.list()[branch]?.status === 'running');
    assert.equal(tasks()[0].branch, branch, 'on the same branch, not a new one');
    assert.equal(tasks()[1].status, 'waiting', 'the stopped task went first');
    // (Let the work end before the project goes, so nothing is saved into its removed folder.)
    await call('/tasks/autopilot', { on: false });
    await call('/branches/stop', { branch });
    await until(() => tasks()[0].status !== 'building');
  });
});

test('"Stop Claude and autopilot" where no job runs leaves no mark on the task', async () => {
  await setup(tmp(), async ({ call, until, tasks, tasksList }) => {
    // A task shown as building on a branch whose job already ended (it ends meanwhile): nothing is stopped there.
    Object.assign(tasks()[1], { status: 'building', branch: 'feature/ended' });
    const r = await call('/branches/stop', { branch: 'feature/ended', andAutopilot: true });
    assert.notEqual(r.status, 200);
    assert.equal(tasks()[1].stopWithAutopilot, undefined, 'the mark is taken back, so a later ending is not caught by it');
    assert.equal(tasksList.autopilot.on, false, 'autopilot still goes off, as asked');
    Object.assign(tasks()[1], { status: 'waiting', branch: null });
    await call('/branches/stop', { branch: tasks()[0].branch });
    await until(() => tasks()[0].status !== 'building');
  });
});

test('plain "Stop Claude" lets autopilot move on to the next task', async () => {
  await setup(tmp(), async ({ call, until, tasks, tasksList }) => {
    const r = await call('/branches/stop', { branch: tasks()[0].branch });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => tasks()[1].status === 'building');
    assert.equal(tasksList.autopilot.on, true);
    assert.equal(tasks()[0].status, 'failed');
  });
});

test('"Stop autopilot and the task" stops the task (back on the list to carry on) and leaves autopilot off; plain stop lets it finish', async () => {
  await setup(tmp(), async ({ call, until, tasks, jobs, tasksList }) => {
    const first = tasks()[0].branch;
    let r = await call('/tasks/autopilot', { on: false });
    assert.equal(r.status, 200);
    await new Promise((r2) => setTimeout(r2, 200));
    assert.equal(jobs.list()[first].status, 'running', 'plain stop autopilot keeps the job going');
    r = await call('/tasks/autopilot', { on: true, gather: false });
    r = await call('/tasks/autopilot', { on: false, stopRunning: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(tasksList.autopilot.on, false);
    await until(() => jobs.list()[first].status === 'stopped');
    await until(() => tasks()[0].status === 'waiting');
    assert.equal(tasks()[0].resumeFrom, first, 'it carries on from its branch when autopilot starts again');
    assert.match(tasks()[0].note, /^Stopped with autopilot/);
    assert.equal(tasks()[1].status, 'waiting');
  });
});

test('starting autopilot again carries the stopped task on from its branch, before the others', async () => {
  await setup(tmp(), async ({ call, until, tasks, jobs, tasksList }) => {
    const first = tasks()[0].branch;
    let r = await call('/tasks/autopilot', { on: false, stopRunning: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => tasks()[0].status === 'waiting' && tasks()[0].resumeFrom === first);
    r = await call('/tasks/autopilot', { on: true, gather: false, maxParallel: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => tasks()[0].status === 'building' && jobs.list()[first]?.status === 'running');
    assert.equal(tasks()[0].branch, first, 'on the same branch, not a new one');
    assert.equal(tasks()[0].resumeFrom, null);
    assert.equal(jobs.list()[first].attempts?.length, 1, 'the stopped attempt is kept in its history');
    assert.match(jobs.list()[first].resumeText ?? jobs.list()[first].prompt, /stopped part-way by the person/);
    assert.equal(tasks()[1].status, 'waiting', 'the stopped task went first');
    assert.equal(tasksList.autopilot.on, true);
    // (Let the work end before the project goes, so nothing is saved into its removed folder.)
    await call('/tasks/autopilot', { on: false });
    await call('/branches/stop', { branch: first });
    await until(() => tasks()[0].status !== 'building');
  });
});

test('"Put back to continue" after a single Stop carries the task on from its branch', async () => {
  await setup(tmp(), async ({ call, until, tasks, jobs }) => {
    const first = tasks()[0].branch;
    let r = await call('/tasks/autopilot', { on: false });
    r = await call('/branches/stop', { branch: first });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => tasks()[0].status === 'failed');
    assert.equal(tasks()[0].note, 'You stopped this task');
    r = await call('/tasks/retry', { id: tasks()[0].id, carryOn: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(tasks()[0].status, 'waiting');
    assert.equal(tasks()[0].resumeFrom, first);
    r = await call('/tasks/start', { id: tasks()[0].id });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => tasks()[0].status === 'building' && jobs.list()[first]?.status === 'running');
    assert.equal(tasks()[0].branch, first);
    // (Let the work end before the project goes, so nothing is saved into its removed folder.)
    await call('/tasks/autopilot', { on: false });
    await call('/branches/stop', { branch: first });
    await until(() => tasks()[0].status !== 'building');
  });
});
