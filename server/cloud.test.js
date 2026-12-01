// Run with: npm test
// Trial: building a task in Claude's cloud (server/cloud.js). GitHub is played by a bare repository on disk, and the
// cloud session by a fake `launch` (or a fake `claude` command), so nothing here reaches the internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Tasks, startable } from './tasks.js';
import { CloudBuilds, cloudPrompt, cloudStep, cloudUnavailable, launchCloud, parseCloudStart, startFailure } from './cloud.js';
import { cloudBlockedReason, cloudFailed, cloudProgress } from '../web/src/cloudBuild.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-cloud-'));
const quiet = { error() {}, log() {} };
const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

/** A project folder with GitHub (a bare repository) as `origin`. `pushed`: whether main is on GitHub yet. */
async function makeProject({ pushed = true } = {}) {
  const dir = tmp();
  const origin = path.join(dir, 'github.git');
  const repoDir = path.join(dir, 'repo');
  await git(['init', '-q', '--bare', '-b', 'main', origin]);
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  await git(['remote', 'add', 'origin', origin], { cwd: repoDir });
  if (pushed) await git(['push', '-q', 'origin', 'main'], { cwd: repoDir });
  return { dir, origin, repoDir };
}

/** What the cloud session does in the end: push a branch with some work to GitHub. */
async function cloudPushes(project, branch, file = 'cloud.txt') {
  const work = path.join(project.dir, `cloud-${Math.random().toString(36).slice(2)}`);
  await git(['clone', '-q', project.origin, work]);
  await git(['checkout', '-q', '-B', branch, 'origin/main'], { cwd: work });
  fs.writeFileSync(path.join(work, file), 'built in the cloud');
  await git(['add', '.'], { cwd: work });
  await git([...ID, 'commit', '-q', '-m', 'Cloud work'], { cwd: work });
  await git(['push', '-q', 'origin', branch], { cwd: work });
}

/** A project's task list and cloud builds, with a clock the test moves and a record of what was launched and said. */
async function setup({ github = 'me/proj', pushed = true, launch } = {}) {
  const project = await makeProject({ pushed });
  const repo = new Repo(project.repoDir);
  const tasks = new Tasks(repo, path.join(project.dir, 'data'));
  const launched = [];
  const told = [];
  const clock = { now: 1_000_000 };
  const cloud = new CloudBuilds({
    repo,
    tasks,
    project: { id: 'p1', name: 'proj' },
    github: async () => github,
    notify: (e) => told.push(e),
    log: quiet,
    now: () => clock.now,
    giveUpMs: 60 * 60 * 1000,
    steadyMs: 30 * 1000,
    launch: launch ?? (async (opts) => {
      launched.push(opts);
      return { url: 'https://claude.ai/code/session_01TEST?from=cli&m=0', sessionId: 'session_01TEST' };
    }),
  });
  return { project, repo, tasks, cloud, launched, told, clock };
}

test('the cloud is only offered for projects on GitHub, with a plain reason otherwise', () => {
  assert.equal(cloudUnavailable({ github: 'me/proj' }), null);
  assert.match(cloudUnavailable({ github: null }), /isn't on GitHub/);
  assert.equal(cloudBlockedReason({ github: 'me/proj' }), null);
  assert.match(cloudBlockedReason({ github: null }), /isn't on GitHub/);
  assert.match(cloudBlockedReason(null), /isn't on GitHub/);
});

test("the cloud session is told the task, where to start, and exactly which branch to push", () => {
  const text = cloudPrompt({ title: 'Add dark mode', prompt: 'Add a dark mode toggle.\nKeep it simple.', branch: 'feature/add-dark-mode', base: 'main' });
  assert.match(text, /Add a dark mode toggle\.\nKeep it simple\./);
  assert.match(text, /git fetch origin main/);
  assert.match(text, /git checkout -B feature\/add-dark-mode FETCH_HEAD/);
  assert.match(text, /git push -u origin feature\/add-dark-mode/);
  assert.match(text, /do not open a pull request/);
  assert.match(text, /aren't in git/);
});

test("reads the session's address from what claude --cloud prints", () => {
  const printed = 'Created cloud session: Add dark mode\nSession ID: session_01HJKLMNOP\nView: https://claude.ai/code/session_01HJKLMNOP?from=cli&m=0\nResume with: claude --teleport session_01HJKLMNOP\n';
  assert.deepEqual(parseCloudStart(printed), { url: 'https://claude.ai/code/session_01HJKLMNOP?from=cli&m=0', sessionId: 'session_01HJKLMNOP' });
  // Without the "Session ID" line, the id comes from the address.
  assert.deepEqual(parseCloudStart('View: https://claude.ai/code/session_01ABC?from=cli'), { url: 'https://claude.ai/code/session_01ABC?from=cli', sessionId: 'session_01ABC' });
  assert.equal(parseCloudStart('Cloud sessions are disabled by your organization\'s policy.'), null);
  assert.match(startFailure("Cloud sessions are disabled by your organization's policy.\n", 1), /didn't start the work: Cloud sessions are disabled/);
  assert.match(startFailure('', 2), /stopped with code 2/);
});

test('a branch counts as finished once it stays the same for a while; nothing for too long gives up', () => {
  const opts = { giveUpMs: 1000, steadyMs: 100 };
  const start = { startedAt: 0, seenSha: null, seenAt: null };
  assert.equal(cloudStep(start, null, { ...opts, now: 500 }).action, 'wait');
  assert.equal(cloudStep(start, null, { ...opts, now: 1500 }).action, 'give-up');
  const first = cloudStep(start, 'aaa', { ...opts, now: 1500 }); // arrived: wait to see it doesn't change
  assert.deepEqual(first, { action: 'wait', seenSha: 'aaa', seenAt: 1500 });
  assert.equal(cloudStep({ ...start, ...first }, 'aaa', { ...opts, now: 1550 }).action, 'wait');
  assert.deepEqual(cloudStep({ ...start, ...first }, 'bbb', { ...opts, now: 1550 }), { action: 'wait', seenSha: 'bbb', seenAt: 1550 });
  assert.equal(cloudStep({ ...start, ...first }, 'aaa', { ...opts, now: 1600 }).action, 'done');
});

test('a project not on GitHub refuses to send a task to the cloud, and the task stays waiting', async () => {
  const { tasks, cloud, launched } = await setup({ github: null });
  const task = tasks.add({ prompt: 'Add dark mode', base: 'main' });
  await assert.rejects(cloud.start(task.id), /isn't on GitHub/);
  assert.equal(tasks.get(task.id).status, 'waiting');
  assert.equal(launched.length, 0);
});

test("a task starting from a branch that isn't on GitHub (or has work only here) isn't sent", async () => {
  const { project, tasks, cloud, launched } = await setup({ pushed: false });
  const task = tasks.add({ prompt: 'Add dark mode', base: 'main' });
  await assert.rejects(cloud.start(task.id), /main, which isn't on GitHub/);
  await git(['push', '-q', 'origin', 'main'], { cwd: project.repoDir });
  fs.writeFileSync(path.join(project.repoDir, 'more.txt'), 'only here');
  await git(['add', '.'], { cwd: project.repoDir });
  await git([...ID, 'commit', '-q', '-m', 'not pushed'], { cwd: project.repoDir });
  await assert.rejects(cloud.start(task.id), /has work on this computer that isn't on GitHub yet/);
  assert.equal(tasks.get(task.id).status, 'waiting');
  assert.equal(launched.length, 0);
});

test("sending a task to the cloud: it is building there, under the branch name it would get here, and autopilot leaves it alone", async () => {
  const { tasks, cloud, launched } = await setup();
  const task = tasks.add({ prompt: 'Add dark mode', base: 'main' });
  const sent = await cloud.start(task.id);
  assert.equal(sent.status, 'cloud');
  assert.equal(sent.branch, 'feature/add-dark-mode');
  assert.equal(sent.startedFrom, 'main');
  assert.equal(sent.cloud.url, 'https://claude.ai/code/session_01TEST?from=cli&m=0');
  assert.equal(launched.length, 1);
  assert.match(launched[0].prompt, /git push -u origin feature\/add-dark-mode/);
  assert.equal(launched[0].name, 'Add dark mode');
  // Not started again by autopilot, not removable, not editable while it is out there.
  assert.deepEqual(startable(tasks.tasks, 3), []);
  assert.throws(() => tasks.remove(task.id), /in the cloud/);
  assert.throws(() => tasks.edit(task.id, { prompt: 'x' }), /still waiting/);
  assert.match(cloudProgress(sent, sent.cloud.startedAt + 5 * 60 * 1000), /started 5 minutes ago/);
});

test('a branch name already used on GitHub is not given to the cloud', async () => {
  const { project, tasks, cloud } = await setup();
  await cloudPushes(project, 'feature/add-dark-mode');
  const task = tasks.add({ prompt: 'Add dark mode', base: 'main' });
  assert.equal((await cloud.start(task.id)).branch, 'feature/add-dark-mode-2');
});

test("when the cloud can't start, the task is waiting again and the reason is passed on", async () => {
  const { tasks, cloud } = await setup({ launch: async () => { throw new Error("Claude's cloud didn't start the work: Cloud sessions need a claude.ai sign-in."); } });
  const task = tasks.add({ prompt: 'Add dark mode', base: 'main' });
  await assert.rejects(cloud.start(task.id), /claude\.ai sign-in/);
  const after = tasks.get(task.id);
  assert.equal(after.status, 'waiting');
  assert.equal(after.cloud, null);
});

test("once the cloud's branch is on GitHub and settled, it comes in as a branch here, the task is done and the person is told", async () => {
  const { project, repo, tasks, cloud, told, clock } = await setup();
  const task = tasks.add({ prompt: 'Add dark mode', base: 'main' });
  await cloud.start(task.id);
  await cloud.check(); // nothing on GitHub yet
  assert.equal(tasks.get(task.id).status, 'cloud');
  assert.ok(tasks.get(task.id).cloud.checkedAt);

  await cloudPushes(project, 'feature/add-dark-mode');
  clock.now += 60 * 1000;
  await cloud.check(); // there now, but maybe still being pushed: wait a moment
  assert.equal(tasks.get(task.id).status, 'cloud');
  assert.equal(await repo.branchExists('feature/add-dark-mode'), false);

  clock.now += 60 * 1000;
  await cloud.check();
  const done = tasks.get(task.id);
  assert.equal(done.status, 'done');
  assert.equal(done.branch, 'feature/add-dark-mode');
  assert.equal(await repo.branchExists('feature/add-dark-mode'), true);
  const { stdout } = await git(['show', 'feature/add-dark-mode:cloud.txt'], { cwd: project.repoDir });
  assert.equal(stdout, 'built in the cloud');
  assert.equal(told.length, 1);
  assert.equal(told[0].kind, 'done');
  assert.match(told[0].what, /in the cloud/);
  assert.deepEqual(told[0].open, { branch: 'feature/add-dark-mode', place: 'branch' });
});

test('nothing pushed in time: the task did not finish, the person is told, and it can go to the cloud again', async () => {
  const { tasks, cloud, told, clock, launched } = await setup();
  const task = tasks.add({ prompt: 'Add dark mode', base: 'main' });
  await cloud.start(task.id);
  clock.now += 2 * 60 * 60 * 1000;
  await cloud.check();
  const failed = tasks.get(task.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.branch, null);
  assert.match(failed.note, /Nothing came back from Claude's cloud within 1 hour/);
  assert.ok(cloudFailed(failed));
  assert.equal(told.length, 1);
  assert.equal(told[0].kind, 'unfinished');

  const again = await cloud.start(task.id);
  assert.equal(again.status, 'cloud');
  assert.equal(again.cloud.failed, false);
  assert.equal(launched.length, 2);
});

test('stopping waiting leaves the task unfinished (without a notification), ready to try again or build here', async () => {
  const { tasks, cloud, told } = await setup();
  const task = tasks.add({ prompt: 'Add dark mode', base: 'main' });
  await cloud.start(task.id);
  cloud.stopWaiting(task.id);
  const stopped = tasks.get(task.id);
  assert.equal(stopped.status, 'failed');
  assert.match(stopped.note, /stopped waiting/);
  assert.equal(told.length, 0);
  // "Build it here instead" puts it back in the queue first: no trace of the cloud left.
  const back = tasks.retry(task.id);
  assert.equal(back.status, 'waiting');
  assert.equal(back.cloud, null);
  assert.throws(() => cloud.stopWaiting(task.id), /isn't being built in the cloud/);
});

test('a task in the cloud is still followed after a restart', async () => {
  const { project, repo, tasks, cloud, clock } = await setup();
  const task = tasks.add({ prompt: 'Add dark mode', base: 'main' });
  await cloud.start(task.id);
  // The app restarts: a new task list from the saved file, and a new watcher.
  const tasks2 = new Tasks(repo, path.join(project.dir, 'data'));
  tasks2.reconcile({}); // no jobs ran here: a task in the cloud is not "interrupted"
  assert.equal(tasks2.get(task.id).status, 'cloud');
  const cloud2 = new CloudBuilds({ repo, tasks: tasks2, project: { id: 'p1', name: 'proj' }, log: quiet, now: () => clock.now, steadyMs: 0 });
  await cloudPushes(project, 'feature/add-dark-mode');
  await cloud2.check();
  await cloud2.check();
  assert.equal(tasks2.get(task.id).status, 'done');
  cloud.close();
});

/** A stand-in `claude` command that prints `out`, then exits with `code` (or keeps running when `code` is null). */
function fakeClaude(dir, out, code) {
  const bin = path.join(dir, 'claude');
  const end = code === null ? 'exec sleep 30' : `exit ${code}`;
  fs.writeFileSync(bin, `#!/bin/sh\necho "args: $1 | $3 $4" >&2\nprintf '%s' '${out.replace(/'/g, "'\\''")}'\n${end}\n`);
  fs.chmodSync(bin, 0o755);
  return bin;
}

test('launchCloud starts `claude --cloud` and reads which session it made', async () => {
  const dir = tmp();
  const bin = fakeClaude(dir, 'Created cloud session: Add dark mode\nView: https://claude.ai/code/session_01XYZ?from=cli&m=0\n', 0);
  const got = await launchCloud({ prompt: 'the task', name: 'Add dark mode', cwd: dir, bin });
  assert.deepEqual(got, { url: 'https://claude.ai/code/session_01XYZ?from=cli&m=0', sessionId: 'session_01XYZ' });
});

test("launchCloud passes on claude's reason when it can't start a session", async () => {
  const dir = tmp();
  const bin = fakeClaude(dir, "Cloud sessions are disabled by your organization's policy.\n", 1);
  await assert.rejects(launchCloud({ prompt: 'the task', name: 'x', cwd: dir, bin }), /didn't start the work: Cloud sessions are disabled/);
  await assert.rejects(launchCloud({ prompt: 'the task', name: 'x', cwd: dir, bin: path.join(dir, 'missing') }), /isn't installed/);
});

test('launchCloud does not wait for a claude command that stays open after making the session', async () => {
  const dir = tmp();
  const bin = fakeClaude(dir, 'View: https://claude.ai/code/session_01OPEN\n', null);
  const started = Date.now();
  const got = await launchCloud({ prompt: 'the task', name: 'x', cwd: dir, bin });
  assert.equal(got.sessionId, 'session_01OPEN');
  assert.ok(Date.now() - started < 15000);
});
