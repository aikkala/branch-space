// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { checkForUpdate, canSwitchFrom, writeBranchFile, Updater } from './update.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

test('offers an update only when main has commits the running copy lacks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-update-'));
  const runner = path.join(dir, 'runner');
  const repo = path.join(dir, 'repo');
  try {
    fs.mkdirSync(repo);
    await git(['init', '-q', '-b', 'main'], { cwd: repo });
    await commit(repo, 'a.txt', '1');
    // Like scripts/self-host.sh: a detached copy of main next to the repository.
    await git(['worktree', 'add', '-q', '--detach', runner, 'main'], { cwd: repo });

    let s = await checkForUpdate(runner, 'main');
    assert.equal(s.available, false);
    assert.equal(s.behind, 0);

    await commit(repo, 'a.txt', '2');
    await commit(repo, 'b.txt', '1');
    s = await checkForUpdate(runner, 'main');
    assert.equal(s.available, true);
    assert.equal(s.behind, 2);

    // Unknown branch or not a git folder: no answer rather than an error.
    assert.equal(await checkForUpdate(runner, 'no-such-branch'), null);
    assert.equal(await checkForUpdate(os.tmpdir(), 'main'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('restarts straight away when idle, otherwise waits for jobs to finish', () => {
  let busy = true;
  let restarts = 0;
  const u = new Updater({ isBusy: () => busy, restart: () => restarts++ });

  assert.deepEqual(u.request(), { pending: true, restarting: false, target: null, action: null });
  assert.equal(restarts, 0);
  assert.equal(u.check(), false);

  busy = false;
  assert.equal(u.check(), true);
  assert.equal(restarts, 1);
  assert.deepEqual(u.status(), { pending: true, restarting: true, target: null, action: null });

  // Only once, and it can't be cancelled any more.
  u.check();
  u.request();
  assert.equal(restarts, 1);
  assert.deepEqual(u.cancel(), { pending: true, restarting: true, target: null, action: null });
});

test('a cancelled update does not restart', () => {
  let busy = true;
  let restarts = 0;
  const u = new Updater({ isBusy: () => busy, restart: () => restarts++ });
  u.request();
  u.cancel();
  busy = false;
  assert.equal(u.check(), false);
  assert.equal(restarts, 0);

  // Idle when asked: restart at once.
  u.request();
  assert.equal(restarts, 1);
});

test('switching branches restarts with the chosen branch; cancelling forgets it', () => {
  let busy = true;
  const restarts = [];
  const u = new Updater({ isBusy: () => busy, restart: (target) => restarts.push(target) });

  assert.deepEqual(u.request('feature/x'), { pending: true, restarting: false, target: 'feature/x', action: null });
  u.cancel();
  assert.deepEqual(u.status(), { pending: false, restarting: false, target: null, action: null });

  u.request('feature/y');
  busy = false;
  u.check();
  assert.deepEqual(restarts, ['feature/y']);
});

test('knows which branches can switch back, and writes the branch file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-switch-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    fs.mkdirSync(path.join(dir, 'server'));
    await commit(dir, 'server/index.js', 'const old = true;');
    await git(['branch', 'old'], { cwd: dir });
    await commit(dir, 'server/index.js', 'process.env.BRANCH_SPACE_BRANCH_FILE');

    assert.equal(await canSwitchFrom(dir, 'main'), true);
    assert.equal(await canSwitchFrom(dir, 'old'), false);
    assert.equal(await canSwitchFrom(dir, 'no-such-branch'), false);

    const file = path.join(dir, 'runner.branch');
    writeBranchFile(file, 'feature/x');
    assert.equal(fs.readFileSync(file, 'utf8').trim(), 'feature/x');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
