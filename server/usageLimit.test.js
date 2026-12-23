// Run with: npm test — Claude running out of usage: noticed at once, a run that stays open after it is ended (with
// what it left running in the background) and its work saved, the branch gets its own "out of usage" state with the
// account and reset time, "Continue" picks the same conversation up (now, or by itself at the reset time), the task
// list waits instead of failing, and an ordinary error still fails as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';
import { Tasks } from './tasks.js';
import { openProject } from './project.js';
import { accountsRouter, projectAccount } from './accounts.js';
import { runReadOnlyClaude, setAccountLookup, setLimitGrace, setLimitsStore } from './claude.js';
import { rateLimits } from './limits.js';
import { usageLimitOf, isUsageLimitText } from './usageLimit.js';
import { descendantsIn } from './processTree.js';
import { PICK_UP } from './continue.js';
import { outcomeOf } from './notify.js';
import { unfinishedWork, canContinue } from '../web/src/unfinished.js';
import { continueChoice, switchNote, usageStopText } from '../web/src/usageStop.js';

const HOUR = 3600 * 1000;

// ---- telling the usage limit from what Claude says ------------------------------------------------------------

test('the result Claude gives when the usage limit turns its turn away counts as the limit, with when it resets', () => {
  const now = Date.UTC(2026, 11, 17, 9, 0);
  // The real case: is_error with subtype "success", api_error usage_limit_reached, status 429.
  const hit = usageLimitOf({
    type: 'result', subtype: 'success', is_error: true, api_error: 'usage_limit_reached', status: 429,
    result: "You've hit your 5-hour limit · resets 1:10pm (Europe/Helsinki)",
  }, now);
  assert.equal(hit.final, true);
  assert.equal(new Date(hit.resetsAt).toISOString(), '2026-12-17T11:10:00.000Z', '13:10 in Helsinki');
  // Older wording, no api_error.
  assert.ok(usageLimitOf({ type: 'result', is_error: true, result: 'Claude AI usage limit reached|1900000000' }, now)?.final);
  // The rejected limit report that comes just before it.
  const rejected = usageLimitOf({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: now / 1000 + 3600, rateLimitType: 'five_hour' } }, now);
  assert.deepEqual(rejected, { final: false, resetsAt: now + HOUR, text: null });
});

test('an ordinary error, a busy moment or an allowed limit report is not the usage limit', () => {
  assert.equal(usageLimitOf({ type: 'result', is_error: true, result: 'API Error: 500 Internal server error' }), null);
  assert.equal(usageLimitOf({ type: 'result', is_error: true, result: 'API Error: 529 Overloaded' }), null);
  assert.equal(usageLimitOf({ type: 'result', result: 'I added a usage limit setting to the app.' }), null, 'a finished run that talks about limits');
  assert.equal(usageLimitOf({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', utilization: 0.9 } }), null);
  assert.equal(usageLimitOf({ type: 'assistant', message: { content: [] } }), null);
  assert.equal(isUsageLimitText('Too many requests'), false);
  assert.equal(isUsageLimitText("You've reached your Fable limit"), true);
});

test('what a process started, also further down, is found from the list of processes', () => {
  const table = [{ pid: 10, ppid: 1 }, { pid: 11, ppid: 10 }, { pid: 12, ppid: 11 }, { pid: 13, ppid: 1 }, { pid: 14, ppid: 10 }];
  assert.deepEqual(descendantsIn(table, 10).sort(), [11, 12, 14]);
  assert.deepEqual(descendantsIn(table, 13), []);
});

// ---- a branch's work stopped by the limit ---------------------------------------------------------------------

/**
 * A stand-in for Claude. Logs each run (args and stdin) to runs.log; reports session s1. With the file `hang`: leaves a
 * file uncommitted, starts a command in the background that holds its output open (its pid in bg.pid), reports the
 * limit rejected and its turn turned away by the usage limit, and then doesn't end (as in the real case). With
 * `error`: fails with an ordinary error. Otherwise it does a little work and finishes.
 */
function fakeClaude(dir, resetsAt) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(fake, `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Working"}]}}'
if [ -e "${dir}/hang" ]; then
  echo half > unsaved.txt
  sleep 300 &
  echo $! > "${dir}/bg.pid"
  echo '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":${Math.floor(resetsAt / 1000)},"rateLimitType":"five_hour"}}'
  printf '%s\\n' '{"type":"result","subtype":"success","is_error":true,"api_error":"usage_limit_reached","result":"You have hit your 5-hour limit"}'
  sleep 300
  exit 0
fi
if [ -e "${dir}/error" ]; then
  echo '{"type":"result","is_error":true,"result":"API Error: 500 Internal server error"}'
  exit 1
fi
echo done > "done-$(date +%s%N).txt"
echo '{"type":"result","result":"All done"}'
`, { mode: 0o755 });
  return fake;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  return repoDir;
}

/** A project folder with a stand-in Claude on the account "Work", and the waits after the limit made short. */
async function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-usage-')));
  const saved = { ...process.env };
  const resetsAt = Date.now() + 2 * HOUR;
  Object.assign(process.env, {
    CLAUDE_BIN: fakeClaude(dir, resetsAt),
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
  });
  let account = { id: 'work', name: 'Work', dir: null };
  setAccountLookup(() => account);
  setLimitsStore({ record() {} }); // never the person's own saved limits
  setLimitGrace({ final: 300, rejected: 5000 });
  const repoDir = await makeRepo(dir);
  const cleanup = () => {
    setAccountLookup((project) => projectAccount(project));
    setLimitsStore(rateLimits);
    setLimitGrace({});
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    try {
      const bg = Number(fs.readFileSync(path.join(dir, 'bg.pid'), 'utf8'));
      if (alive(bg)) process.kill(bg, 'SIGKILL');
    } catch {
      /* none */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, repoDir, resetsAt, cleanup, useAccount: (a) => { account = a; } };
}

const runs = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run').filter(Boolean);
const filesOn = async (repoDir, branch) => (await git(['ls-tree', '--name-only', branch], { cwd: repoDir })).stdout.split('\n').filter(Boolean);

test('a run turned away by the usage limit that stays open is ended with what it left running, its work saved, and the branch is out of usage', async () => {
  const { dir, repoDir, resetsAt, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'hang'), '');
    const jobs = new Jobs(new Repo(repoDir), path.join(dir, 'data'));
    const noticed = new Promise((resolve) => jobs.once('usage-limit', (job) => resolve({ status: job.status, limit: { ...job.usageLimit } })));
    const started = Date.now();
    await jobs.start({ branch: 'feature/pages', base: 'main', prompt: 'Add pages' });

    // Noticed straight away, while Claude's process is still open.
    const early = await noticed;
    assert.equal(early.status, 'running');
    assert.equal(early.limit.resetsAt, Math.floor(resetsAt / 1000) * 1000, 'the reset time from the rejected limit report');
    assert.deepEqual(early.limit.account, { id: 'work', name: 'Work' });

    // The process doesn't end by itself: it is ended a little later, and the job wraps up as usual.
    await until(() => jobs.list()['feature/pages'].status !== 'running');
    assert.ok(Date.now() - started < 15000, 'not left hanging');
    const job = jobs.list()['feature/pages'];
    assert.equal(job.status, 'limit', 'its own state, not failed');
    assert.equal(job.usageLimit.resetsAt, Math.floor(resetsAt / 1000) * 1000);
    assert.deepEqual(job.usageLimit.account, { id: 'work', name: 'Work' });
    assert.deepEqual(job.account, { id: 'work', name: 'Work' }, 'the account the run used is kept with the job');
    assert.ok((await filesOn(repoDir, 'feature/pages')).includes('unsaved.txt'), 'the uncommitted work was saved on the branch');
    const bg = Number(fs.readFileSync(path.join(dir, 'bg.pid'), 'utf8'));
    await until(() => !alive(bg), 5000);
    assert.equal(fs.existsSync(jobs.worktreeFor('feature/pages')), false, 'the job\'s folder was cleared away as usual');
    assert.equal(jobs.isUnfinished('feature/pages'), true);

    // What the page says about it.
    assert.equal(unfinishedWork(job).reason, 'limit');
    assert.match(usageStopText(job), /^Claude ran out of usage on the account Work · resets at \S/);
    assert.equal(canContinue(job), true);
    assert.equal(outcomeOf(job).kind, 'unfinished');
    assert.match(outcomeOf(job).what, /ran out of usage/);

    // After a restart it is still out of usage (not "interrupted").
    const reloaded = new Jobs(new Repo(repoDir), path.join(dir, 'data'));
    assert.equal(reloaded.list()['feature/pages'].status, 'limit');
  } finally {
    cleanup();
  }
});

test('"Continue" picks the same conversation up, told it stopped at the usage limit, on the account chosen now', async () => {
  const { dir, repoDir, cleanup, useAccount } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'hang'), '');
    const jobs = new Jobs(new Repo(repoDir), path.join(dir, 'data'));
    await jobs.start({ branch: 'feature/pages', base: 'main', prompt: 'Add pages' });
    await until(() => jobs.list()['feature/pages'].status === 'limit');

    fs.rmSync(path.join(dir, 'hang'));
    useAccount({ id: 'personal', name: 'Personal', dir: null }); // the person switched accounts meanwhile
    const job = await jobs.continueOn({ branch: 'feature/pages' });
    assert.equal(job.branch, 'feature/pages', 'on the same branch');
    await until(() => jobs.list()['feature/pages'].status !== 'running');
    const after = jobs.list()['feature/pages'];
    assert.equal(after.status, 'done');
    assert.deepEqual(after.account, { id: 'personal', name: 'Personal' }, 'the account chosen now');
    assert.equal(after.attempts[0].status, 'limit');
    const second = runs(dir)[1];
    assert.match(second, /--resume s1/, 'the same conversation');
    assert.match(second, new RegExp(PICK_UP.replace('.', '\\.')));
    assert.match(second, /usage limit/);
  } finally {
    cleanup();
  }
});

test('every kind of Claude run (here a read-only one, as for reviews) is ended when it stays open after the usage limit', async () => {
  const { dir, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'hang'), '');
    const started = Date.now();
    const run = runReadOnlyClaude({ cwd: dir, prompt: 'Look at this' });
    await assert.rejects(run.done, /5-hour limit/, 'it ends with the limit message instead of hanging');
    assert.ok(Date.now() - started < 15000);
    const bg = Number(fs.readFileSync(path.join(dir, 'bg.pid'), 'utf8'));
    await until(() => !alive(bg), 5000);
  } finally {
    cleanup();
  }
});

test('an ordinary error from Claude still ends the work as failed, not out of usage', async () => {
  const { dir, repoDir, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'error'), '');
    const jobs = new Jobs(new Repo(repoDir), path.join(dir, 'data'));
    let heard = false;
    jobs.on('usage-limit', () => {
      heard = true;
    });
    await jobs.start({ branch: 'feature/broken', base: 'main', prompt: 'Break' });
    await until(() => jobs.list()['feature/broken'].status !== 'running');
    const job = jobs.list()['feature/broken'];
    assert.equal(job.status, 'failed');
    assert.equal(job.usageLimit, undefined);
    assert.equal(job.summary, 'API Error: 500 Internal server error');
    assert.equal(heard, false);
    assert.equal(unfinishedWork(job).reason, 'failed');
  } finally {
    cleanup();
  }
});

// ---- the task list and autopilot ------------------------------------------------------------------------------

test('a task stopped by the usage limit waits instead of failing; autopilot pauses and carries on at once after an account switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-usage-tasks-'));
  try {
    const list = new Tasks(null, dir);
    const one = list.add({ prompt: 'One', base: 'main' });
    Object.assign(one, { status: 'building', branch: 'feature/one' });
    const resetsAt = Date.now() + HOUR;

    // Autopilot off: back in the queue, to carry on from its branch.
    let task = list.jobEnded({ branch: 'feature/one', status: 'limit', summary: 'You have hit your 5-hour limit', usageLimit: { resetsAt } });
    assert.equal(task.status, 'waiting', 'not failed');
    assert.equal(task.resumeFrom, 'feature/one');
    assert.match(task.note, /ran out of usage/);
    assert.equal(list.autopilot.pausedUntil, null);

    // Autopilot on: paused until the reset (said as soon as Claude reports it), starting nothing meanwhile.
    list.setAutopilot({ on: true });
    Object.assign(one, { status: 'building', branch: 'feature/one', resumeFrom: null });
    assert.equal(list.limitReached(resetsAt), true);
    assert.equal(list.autopilot.pausedUntil, resetsAt);
    task = list.jobEnded({ branch: 'feature/one', status: 'limit', summary: 'You have hit your 5-hour limit', usageLimit: { resetsAt } });
    assert.equal(task.status, 'waiting');
    assert.equal(list.autopilot.pausedUntil, resetsAt);
    assert.equal(list.autopilot.on, true);

    // Another account chosen: the pause for the old one's limit ends at once.
    assert.equal(list.accountChanged(), true);
    assert.equal(list.autopilot.pausedUntil, null);
    assert.equal(list.accountChanged(), false, 'nothing to do when not paused');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the project's routes: continue later, continue after switching accounts -----------------------------------

test('routes: "Continue at the reset time" carries the work on by itself then; switching accounts offers the stopped work', async () => {
  const { dir, repoDir, cleanup, useAccount } = await setup();
  let project;
  let server;
  const stateDir = path.join(dir, 'state');
  try {
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, checkEvidenceAfterJobs: false });
    const app = express();
    app.use(express.json());
    app.use('/api/p', project.router);
    app.use('/api/accounts', accountsRouter({ stateDir, status: async () => ({ signedIn: true }), onProjectChange: () => project.accountChanged() }));
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };

    // A task from the list runs out of usage.
    fs.writeFileSync(path.join(dir, 'hang'), '');
    const added = await call('/p/tasks', { prompt: 'Add pages', base: 'main' });
    const started = await call('/p/tasks/start', { id: added.data.task.id });
    assert.equal(started.status, 200, started.data.error);
    const branch = started.data.task.branch;
    await until(() => project.jobs.list()[branch]?.status === 'limit');
    const task = () => project.tasks.view().tasks.find((t) => t.id === added.data.task.id);
    assert.equal(task().status, 'waiting', 'the task waits to carry on instead of failing');

    // Switching to another account: the reply says what is still stopped, to continue on the new account.
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'accounts.json'), JSON.stringify({ accounts: [{ id: 'personal', name: 'Personal', dir: path.join(dir, 'acc') }], projects: {} }));
    const switched = await call('/accounts/project', { path: repoDir, account: 'personal' });
    assert.equal(switched.status, 200, switched.data.error);
    assert.equal(switched.data.switched.running, 0);
    assert.deepEqual(switched.data.switched.stopped.map((s) => s.branch), [branch]);
    assert.equal(switched.data.switched.from.id, 'default');
    const note = switchNote(switched.data.switched, 'Personal');
    assert.deepEqual(note.stopped, [branch]);
    assert.equal(note.intro, 'Stopped by the usage limit:');
    assert.equal(note.label, 'Continue on Personal');
    assert.equal(note.text, '', 'nothing running: no sentence about it');
    assert.match(note.notNow, /stays stopped/);
    assert.match(note.carry, /earlier conversation on Personal/);
    assert.equal(switchNote({ from: { name: 'Work' }, running: 2, stopped: [{ branch: 'a' }, { branch: 'b' }] }, 'Personal').label, 'Continue all 2 on Personal');
    assert.match(switchNote({ from: { name: 'Work' }, running: 1, stopped: [] }, 'Personal').text, /keeps using Work/);

    // A list of branches limits what is continued: one that isn't stopped is ignored.
    const other = await call('/p/branches/continue-stopped', { branches: ['feature/not-stopped'] });
    assert.deepEqual(other.data, { continued: [], problems: [] });
    assert.equal(project.jobs.list()[branch].status, 'limit', 'a branch not in the list stays stopped');

    // Same account, limit not reset: the page offers to carry on at the reset time instead.
    const job = project.jobs.list()[branch];
    assert.ok(continueChoice(job, { id: 'work', name: 'Work' }).waitUntil > Date.now());
    assert.equal(continueChoice(job, { id: 'personal', name: 'Personal' }).waitUntil, null, 'another account: carry on now');

    // "Continue at …": nothing happens before then; once the time has come, Claude carries on by itself.
    fs.rmSync(path.join(dir, 'hang'));
    const later = await call('/p/branches/continue-later', { branch, at: Date.now() + HOUR });
    assert.equal(later.status, 200, later.data.error);
    await project.continueDue();
    assert.equal(project.jobs.list()[branch].status, 'limit');
    project.jobs.list()[branch].continueAt = Date.now() - 1; // as if the hour had passed
    useAccount({ id: 'personal', name: 'Personal', dir: null });
    await project.continueDue();
    await until(() => project.jobs.list()[branch]?.status === 'done');
    assert.match(runs(dir)[1], /--resume s1/);
    assert.equal(task().status, 'done', 'the task followed the work and is done');
    assert.equal(project.jobs.list()[branch].attempts[0].status, 'limit');

    // Nothing is waiting any more.
    const none = await call('/p/branches/continue-stopped', {});
    assert.deepEqual(none.data, { continued: [], problems: [] });
  } finally {
    server?.close();
    project?.close();
    cleanup();
  }
});
