// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import {
  checkForUpdate,
  canSwitchFrom,
  describeTried,
  fetchRemoteBranch,
  isOwnRemoteBranch,
  othersCodeWarning,
  writeBranchFile,
  Updater,
} from './update.js';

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

// ---- trying a branch or a PR (self-host) ---------------------------------------------------------------------------

test('says in words what the app is trying', () => {
  assert.deepEqual(describeTried('feature/x'), { kind: 'branch', ref: 'refs/heads/feature/x', label: 'feature/x', branch: 'feature/x', number: null });
  assert.deepEqual(describeTried('refs/remotes/origin/feature-x'), {
    kind: 'remote', ref: 'refs/remotes/origin/feature-x', label: 'origin/feature-x', branch: 'origin/feature-x', number: null,
  });
  assert.deepEqual(describeTried('refs/branch-space/pr/12'), { kind: 'pr', ref: 'refs/branch-space/pr/12', label: 'PR #12', branch: null, number: 12 });
  assert.equal(describeTried(null), null);
});

test('warns plainly before trying someone else\'s code', () => {
  const pr = othersCodeWarning({ label: 'PR #12', author: 'octocat', pr: 12 });
  assert.match(pr, /octocat's code/);
  assert.match(pr, /your files/);
  assert.match(pr, /signed in/);
  assert.match(pr, /review it first/);
  assert.match(othersCodeWarning({ label: 'origin/x' }), /someone else's code/);
});

test('can try a branch from GitHub or a PR: downloads it, follows it for updates and knows whose it is', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-try-'));
  const github = path.join(dir, 'github.git');
  const repo = path.join(dir, 'repo');
  const other = path.join(dir, 'other');
  const runner = path.join(dir, 'runner');
  try {
    await git(['init', '-q', '--bare', '-b', 'main', github]);
    await git(['clone', '-q', github, repo]);
    await git(['checkout', '-q', '-b', 'main'], { cwd: repo });
    await git(['config', 'user.email', 'test@example.com'], { cwd: repo }); // as commit() signs
    fs.mkdirSync(path.join(repo, 'server'));
    await commit(repo, 'server/index.js', 'process.env.BRANCH_SPACE_BRANCH_FILE');
    await git(['push', '-q', 'origin', 'main'], { cwd: repo });

    // Someone else pushes a branch, and a PR's code (GitHub keeps it under refs/pull/N/head).
    await git(['clone', '-q', github, other]);
    await git(['checkout', '-q', '-b', 'feature-x'], { cwd: other });
    await git(['-c', 'user.name=Other', '-c', 'user.email=other@example.com', 'commit', '-q', '--allow-empty', '-m', 'theirs'], { cwd: other });
    await git(['push', '-q', 'origin', 'feature-x', 'feature-x:refs/pull/7/head'], { cwd: other });

    const ref = await fetchRemoteBranch(repo, 'origin/feature-x');
    assert.equal(ref, 'refs/remotes/origin/feature-x');
    assert.equal(await isOwnRemoteBranch(repo, 'origin/feature-x'), false);
    assert.equal(await canSwitchFrom(repo, ref), true);
    await assert.rejects(fetchRemoteBranch(repo, 'origin/no-such-branch'), /Couldn't download origin\/no-such-branch/);

    // The person's own branch on GitHub.
    await git(['push', '-q', 'origin', 'main:mine'], { cwd: repo });
    await fetchRemoteBranch(repo, 'origin/mine');
    assert.equal(await isOwnRemoteBranch(repo, 'origin/mine'), true);

    // The app runs from the PR's downloaded code (like scripts/self-host.sh does), and is offered the newer version
    // once it has been downloaded again.
    const pr = 'refs/branch-space/pr/7';
    await git(['fetch', '-q', 'origin', `+refs/pull/7/head:${pr}`], { cwd: repo });
    await git(['worktree', 'add', '-q', '--detach', runner, pr], { cwd: repo });
    assert.equal((await checkForUpdate(runner, pr)).available, false);
    await git(['-c', 'user.name=Other', '-c', 'user.email=other@example.com', 'commit', '-q', '--allow-empty', '-m', 'more'], { cwd: other });
    await git(['push', '-q', 'origin', 'feature-x:refs/pull/7/head'], { cwd: other });
    await git(['fetch', '-q', 'origin', `+refs/pull/7/head:${pr}`], { cwd: repo });
    const check = await checkForUpdate(runner, pr);
    assert.equal(check.available, true);
    assert.equal(check.behind, 1);

    // The branch file can hold the full ref.
    const file = path.join(dir, 'runner.branch');
    writeBranchFile(file, pr);
    assert.equal(fs.readFileSync(file, 'utf8').trim(), pr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('trying a branch of the customisation restarts with it', () => {
  const restarts = [];
  const u = new Updater({ isBusy: () => false, restart: (target, action) => restarts.push([target, action]) });
  assert.deepEqual(u.request('feature/x', 'try'), { pending: true, restarting: true, target: 'feature/x', action: 'try' });
  assert.deepEqual(restarts, [['feature/x', 'try']]);
});
