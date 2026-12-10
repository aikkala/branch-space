// Run with: npm test
// One way to carry on after Claude's usage limit: while autopilot holds the task it was building on a branch,
// "Continue this task" on that branch carries autopilot on (as "Carry on now" does) instead of starting Claude there
// separately; with autopilot off, continuing the branch takes the waiting task over. Never two tasks, never two jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';

/** A stand-in for Claude: logs each run; while the file `limit` exists it stops at the usage limit, else finishes. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(fake, `#!/bin/sh
cat >/dev/null
{ echo "=== run"; echo "args: $*"; } >> "${dir}/runs.log"
echo work-$(date +%s%N) > "work-$(date +%s%N).txt"
echo '{"type":"system","subtype":"init","session_id":"s1","model":"claude-test-model"}'
if [ -e "${dir}/limit" ]; then
  echo '{"type":"result","is_error":true,"result":"You'"'"'ve hit your 5-hour limit · resets 3pm"}'
  exit 1
fi
echo '{"type":"result","result":"All done"}'
`, { mode: 0o755 });
  return fake;
}

// How many times Claude's stopped conversation was picked up again. (Each carry-on resumes it first; the stand-in
// never shows any work, so the same job then also tries once in a fresh conversation, see Jobs.spawnClaude.)
const carryOns = (runs) => runs.filter((r) => r.includes('--resume s1')).length;

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
}

async function withProject(fn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-held-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    Object.assign(process.env, {
      CLAUDE_BIN: fakeClaude(dir),
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
    });
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    const runs = () => (fs.existsSync(path.join(dir, 'runs.log')) ? fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run').filter(Boolean) : []);
    await fn({ dir, project, call, runs });
  } finally {
    server?.close();
    project?.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Autopilot builds one task until Claude's usage limit stops it; returns the task's id and branch.
async function buildUntilLimit({ dir, project, call }, { resumeAfterLimit = true } = {}) {
  fs.writeFileSync(path.join(dir, 'limit'), '');
  const added = await call('/tasks', { prompt: 'Add a greeting', base: 'main' });
  assert.equal(added.status, 200, added.data.error);
  const on = await call('/tasks/autopilot', { on: true, resumeAfterLimit });
  assert.equal(on.status, 200, on.data.error);
  const task = () => project.tasks.view().tasks.find((t) => t.id === added.data.task.id);
  await until(() => task().status === 'waiting' && task().resumeFrom);
  return { id: added.data.task.id, branch: task().resumeFrom, task };
}

test('"Continue this task" on a branch autopilot holds carries autopilot on there: one task, one job', async () => {
  await withProject(async (ctx) => {
    const { dir, project, call, runs } = ctx;
    const { branch, task } = await buildUntilLimit(ctx);
    assert.ok(project.tasks.view().autopilot.pausedUntil > Date.now(), 'paused until the limit resets');
    assert.equal(runs().length, 1);

    // Another Claude account now: the person clicks "Continue this task" on the branch.
    fs.rmSync(path.join(dir, 'limit'));
    const cont = await call('/branches/continue', { branch });
    assert.equal(cont.status, 200, cont.data.error);
    assert.equal(cont.data.autopilot, true, 'autopilot carries it on');
    assert.equal(cont.data.job, undefined, 'no separate job');
    assert.equal(project.tasks.view().autopilot.pausedUntil, null, 'no longer paused');
    // A second click (or "Carry on now" in the task list) starts nothing more.
    const again = await call('/branches/continue', { branch });
    assert.notEqual(again.status, 200, 'Claude is working there already');
    await call('/tasks/autopilot/resume', {});

    await until(() => task().status === 'done');
    assert.equal(project.tasks.view().tasks.length, 1, 'no second task');
    assert.equal(task().branch, branch, 'carried on on the same branch');
    assert.equal(carryOns(runs()), 1, 'Claude was carried on there once, not twice');
    assert.deepEqual((await project.repo.branches()).map((b) => b.name).filter((n) => n.startsWith('feature/')), [branch], 'no copy on a new branch');
  });
});

test('with autopilot off, continuing the branch takes the waiting task over instead of making a new one', async () => {
  await withProject(async (ctx) => {
    const { dir, project, call, runs } = ctx;
    const { branch, task } = await buildUntilLimit(ctx, { resumeAfterLimit: false });
    assert.equal(project.tasks.view().autopilot.on, false, 'stopped at the limit');
    const gatherInto = task().gatherInto;

    fs.rmSync(path.join(dir, 'limit'));
    const cont = await call('/branches/continue', { branch });
    assert.equal(cont.status, 200, cont.data.error);
    assert.equal(cont.data.job.branch, branch);
    assert.deepEqual([task().status, task().branch, task().resumeFrom, task().gatherInto], ['building', branch, null, gatherInto]);
    await until(() => task().status === 'done');
    assert.equal(project.tasks.view().tasks.length, 1, 'no second task');
    assert.equal(carryOns(runs()), 1);
  });
});
