// Run with: npm test
// "Run again" in the Console keeps the branches of other projects the last run used (see Chats.rerun and ranChoice in
// runDeps.js): a choice made for that command only, or saved for the branch it ran on, also when the rerun goes to
// another branch of this project; a new choice in the request replaces it; and a remembered branch that is gone from
// the other project is refused with a warning, never quietly swapped for that project's own folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { RunDeps, ranChoice } from './runDeps.js';
import { rerunDepsWords } from '../web/src/runDeps.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

/**
 * A temporary world: the library `lib` (branches main and feature/rescale), installed editable into the venv of the
 * project `app` (branches main and feature/x), and Chats for `app` with RunDeps. Commands on feature/x run in `work`.
 */
async function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-rerun-deps-'));
  const lib = path.join(dir, 'lib');
  fs.mkdirSync(path.join(lib, 'src', 'libpkg'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: lib });
  fs.writeFileSync(path.join(lib, 'src', 'libpkg', '__init__.py'), "VERSION = 'main'\n");
  await git(['add', '.'], { cwd: lib });
  await commit(lib, 'library');
  await git(['switch', '-q', '-c', 'feature/rescale'], { cwd: lib });
  fs.writeFileSync(path.join(lib, 'src', 'libpkg', '__init__.py'), "VERSION = 'rescale'\n");
  await git(['add', '.'], { cwd: lib });
  await commit(lib, 'rescaled');
  await git(['switch', '-q', 'main'], { cwd: lib });

  const app = path.join(dir, 'app');
  fs.mkdirSync(app);
  await git(['init', '-q', '-b', 'main'], { cwd: app });
  fs.writeFileSync(path.join(app, 'README.md'), 'analysis');
  await git(['add', '.'], { cwd: app });
  await commit(app, 'first');
  await git(['branch', 'feature/x'], { cwd: app });

  const prefix = path.join(dir, 'venv');
  const site = path.join(prefix, 'lib', 'python3.11', 'site-packages');
  fs.mkdirSync(site, { recursive: true });
  fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(site, '__editable__.libpkg-0.1.pth'), `${path.join(lib, 'src')}\n`);
  const env = { kind: 'venv', folder: prefix, prefix, python: path.join(prefix, 'bin', 'python'), found: true };
  const rd = new RunDeps(path.join(dir, 'data'), { candidates: () => [{ path: lib, name: 'lib', linked: true }], projectEnv: () => env, projectPath: app });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const chats = new Chats(new Repo(app), path.join(dir, 'chatdata'), {
    bin: '/bin/false', projectEnv: () => env, runDeps: rd, runFolder: (branch) => (branch === 'main' ? app : work),
  });
  return { dir, lib, app, rd, chats, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** Job `id` once it has ended. */
function ended(chats, id) {
  return new Promise((resolve) => {
    const check = () => {
      const j = chats.jobs.get(id);
      if (j && j.status !== 'running' && j.status !== 'queued') resolve(j);
      else setTimeout(check, 30);
    };
    check();
  });
}

const used = (job) => (job.deps ?? []).map((d) => [d.name, d.use, d.chosen]);

test('ranChoice keeps only what was chosen (for the command, or saved for its branch), with its own folder as null', () => {
  assert.equal(ranChoice([]), null);
  assert.equal(ranChoice([{ path: '/p/lib', use: null, chosen: null }]), null, 'a default own folder follows the branch it runs on next');
  assert.deepEqual(ranChoice([{ path: '/p/lib', use: 'feature/x', chosen: 'branch' }, { path: '/p/b', use: null, chosen: 'command' }, { path: '/p/c', use: null, chosen: null }]),
    { '/p/lib': 'feature/x', '/p/b': null });
});

test('a rerun keeps the branch of another project picked for that command only', async () => {
  const w = await world();
  try {
    const { tab, job } = await w.chats.consoleRun({ command: 'echo "PP=$PYTHONPATH"', branch: 'main', defaultBranch: 'main', depChoice: { [w.lib]: 'feature/rescale' } });
    assert.deepEqual(job.depChoice, { [w.lib]: 'feature/rescale' }, 'the run records the choice it ran with');
    await ended(w.chats, job.id);
    const again = await w.chats.rerun(tab.id, { defaultBranch: 'main' });
    assert.deepEqual(used(again.job), [['lib', 'feature/rescale', 'command']], 'not the library\'s own folder');
    assert.match(w.chats.jobs.tailText((await ended(w.chats, again.job.id)).id, 10000), /dep-copies/);
  } finally {
    w.cleanup();
  }
});

test('a run records a choice saved for its branch, also from the queue, and a rerun on another branch keeps it', async () => {
  const w = await world();
  try {
    w.rd.set('feature/x', w.lib, 'feature/rescale');
    // Straight away: the choice saved for feature/x is recorded on the job.
    const { tab, job } = await w.chats.consoleRun({ command: 'echo hi', branch: 'feature/x', defaultBranch: 'main' });
    assert.deepEqual(job.depChoice, { [w.lib]: 'feature/rescale' });
    await ended(w.chats, job.id);
    // Through the queue: recorded the same way once it starts.
    const queued = await w.chats.consoleRun({ command: 'echo queued', branch: 'feature/x', defaultBranch: 'main', queue: true });
    const q = await ended(w.chats, queued.job.id);
    assert.deepEqual(used(q), [['lib', 'feature/rescale', 'branch']]);
    assert.deepEqual(q.depChoice, { [w.lib]: 'feature/rescale' });

    // feature/x was merged: the rerun goes to main, which has no saved choice, and still uses feature/rescale.
    assert.deepEqual(w.rd.settingFor('main'), {});
    const plan = await w.chats.rerunPlan(tab.id, { branch: 'main' });
    assert.deepEqual(plan.deps.map((d) => [d.name, d.use]), [['lib', 'feature/rescale']], 'the preview says so before it runs');
    const again = await w.chats.rerun(tab.id, { branch: 'main', defaultBranch: 'main' });
    assert.deepEqual(used(again.job), [['lib', 'feature/rescale', 'command']]);
    await ended(w.chats, again.job.id);
    // And the queued tab, run again on main, goes back into the queue with it too.
    const queuedAgain = await w.chats.rerun(queued.tab.id, { branch: 'main', defaultBranch: 'main' });
    assert.deepEqual(used(await ended(w.chats, queuedAgain.job.id)), [['lib', 'feature/rescale', 'command']]);
  } finally {
    w.cleanup();
  }
});

test('a choice given with the rerun replaces the last run\'s', async () => {
  const w = await world();
  try {
    const { tab, job } = await w.chats.consoleRun({ command: 'echo hi', branch: 'main', defaultBranch: 'main', depChoice: { [w.lib]: 'feature/rescale' } });
    await ended(w.chats, job.id);
    const own = await w.chats.rerun(tab.id, { defaultBranch: 'main', depChoice: { [w.lib]: null } });
    assert.deepEqual(used(own.job), [['lib', null, 'command']], 'its own folder, as picked');
    await ended(w.chats, own.job.id);
    // `{}`: nothing chosen for it, so it follows the branch (main has none: its own folder).
    const none = await w.chats.rerun(tab.id, { defaultBranch: 'main', depChoice: {} });
    assert.deepEqual(used(none.job), [['lib', null, null]]);
    await ended(w.chats, none.job.id);
    // And the next plain rerun keeps what that one ran with.
    const plain = await w.chats.rerun(tab.id, { defaultBranch: 'main' });
    assert.deepEqual(used(plain.job), [['lib', null, null]]);
    await ended(w.chats, plain.job.id);
  } finally {
    w.cleanup();
  }
});

test('a remembered branch gone from the other project gives a warning, not a quiet fallback to its own folder', async () => {
  const w = await world();
  try {
    const { tab, job } = await w.chats.consoleRun({ command: 'echo hi', branch: 'main', defaultBranch: 'main', depChoice: { [w.lib]: 'feature/rescale' } });
    await ended(w.chats, job.id);
    // feature/rescale was merged and deleted in the library.
    await git(['branch', '-D', 'feature/rescale'], { cwd: w.lib });
    const plan = await w.chats.rerunPlan(tab.id);
    assert.deepEqual(plan.missing, [{ path: w.lib, name: 'lib', use: 'feature/rescale' }]);
    assert.equal(plan.deps[0].missing, true);
    assert.match(plan.deps[0].warning, /no branch called feature\/rescale/);
    const runs = w.chats.console.get(tab.id).runs.length;
    await assert.rejects(w.chats.rerun(tab.id, { defaultBranch: 'main' }), (err) => {
      assert.match(err.message, /lib has no branch called feature\/rescale any more/);
      assert.deepEqual(err.missing.map((d) => d.use), ['feature/rescale']);
      return true;
    });
    assert.equal(w.chats.console.get(tab.id).runs.length, runs, 'nothing ran');
    // The person picks its own folder: it runs.
    const own = await w.chats.rerun(tab.id, { defaultBranch: 'main', depChoice: { [w.lib]: null } });
    assert.deepEqual(used(own.job), [['lib', null, 'command']]);
    await ended(w.chats, own.job.id);
  } finally {
    w.cleanup();
  }
});

test('the Run again hover text names the branches of other projects it uses, or the one that is gone', () => {
  assert.equal(rerunDepsWords([]), '');
  assert.equal(rerunDepsWords([{ path: '/p/cyc', name: 'mujoco-cyclist', use: 'feature/x' }]), 'It uses mujoco-cyclist on branch feature/x.');
  assert.equal(rerunDepsWords([{ path: '/p/cyc', name: 'mujoco-cyclist', use: 'feature/x' }, { path: '/p/lib', name: 'lib', use: null, on: 'main' }]),
    'It uses mujoco-cyclist on branch feature/x and lib\'s own folder (on main).');
  assert.equal(rerunDepsWords([{ path: '/p/cyc', name: 'mujoco-cyclist', use: 'feature/x', missing: true }, { path: '/p/lib', name: 'lib', use: null }]),
    'mujoco-cyclist has no branch feature/x any more: pick which version to use first.');
});
