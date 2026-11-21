// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { checkForUpdate, Updater } from './update.js';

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

  assert.deepEqual(u.request(), { pending: true, restarting: false });
  assert.equal(restarts, 0);
  assert.equal(u.check(), false);

  busy = false;
  assert.equal(u.check(), true);
  assert.equal(restarts, 1);
  assert.deepEqual(u.status(), { pending: true, restarting: true });

  // Only once, and it can't be cancelled any more.
  u.check();
  u.request();
  assert.equal(restarts, 1);
  assert.deepEqual(u.cancel(), { pending: true, restarting: true });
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
