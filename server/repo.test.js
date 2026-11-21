// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

test('counts commits: all of them on the main line, only the new ones elsewhere', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await commit(dir, 'a.txt', '2');
    await commit(dir, 'a.txt', '3');
    await git(['checkout', '-q', '-b', 'feature'], { cwd: dir });
    await commit(dir, 'b.txt', '1');
    await commit(dir, 'b.txt', '2');
    await git(['branch', 'empty', 'main'], { cwd: dir });

    const repo = new Repo(dir);
    const branches = await repo.branches();
    assert.deepEqual(await repo.commitCounts(branches, 'main'), { main: 3, feature: 2, empty: 0 });

    // Main moves on; the cache must not return stale numbers.
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await commit(dir, 'c.txt', '1');
    assert.deepEqual(await repo.commitCounts(await repo.branches(), 'main'), { main: 4, feature: 2, empty: 0 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removes a branch and can bring it back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-own-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await git(['checkout', '-q', '-b', 'copy'], { cwd: dir });
    await commit(dir, 'b.txt', '1');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    const repo = new Repo(dir);
    const head = await repo.resolve('copy');

    // Not merged anywhere: still removed, and the commit is returned for undo.
    assert.equal(await repo.removeBranch('copy'), head);
    assert.equal(await repo.branchExists('copy'), false);
    await repo.restoreBranch('copy', head);
    assert.equal(await repo.resolve('copy'), head);
    await assert.rejects(repo.restoreBranch('copy', head), /exists again/);

    // Checked out in someone's own folder: refused.
    await assert.rejects(repo.removeBranch('main'), /is open in the folder/);
    await assert.rejects(repo.removeBranch('nope'), /no branch called/);

    // Checked out in one of the app's own working folders: that folder goes too.
    const wt = path.join(own, 'copy');
    await git(['worktree', 'add', '-q', wt, 'copy'], { cwd: dir });
    await repo.removeBranch('copy', { ownWorktrees: own });
    assert.equal(await repo.branchExists('copy'), false);
    assert.equal(fs.existsSync(wt), false);
    assert.equal((await repo.worktrees()).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(own, { recursive: true, force: true });
  }
});

test('reads remote branches separately and compares them with the local ones', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-remotes-'));
  try {
    const up = path.join(tmp, 'up');
    const dir = path.join(tmp, 'here');
    await git(['init', '-q', '-b', 'main', up]);
    await commit(up, 'a.txt', '1');
    await git(['checkout', '-q', '-b', 'shared'], { cwd: up });
    await commit(up, 's.txt', '1');
    await git(['checkout', '-q', '-b', 'only-there'], { cwd: up });
    await commit(up, 'o.txt', '1');
    await git(['checkout', '-q', 'main'], { cwd: up });
    await git(['clone', '-q', up, dir]);
    await git(['branch', '-q', 'shared', 'origin/shared'], { cwd: dir });

    // Upstream moves `shared` on; here, main gets a commit of its own.
    await git(['checkout', '-q', 'shared'], { cwd: up });
    await commit(up, 's.txt', '2');
    await git(['fetch', '-q', 'origin'], { cwd: dir });
    await commit(dir, 'a.txt', '2');

    const repo = new Repo(dir);
    const branches = await repo.branches();
    const remotes = await repo.remoteBranches();
    assert.deepEqual(remotes.map((r) => r.name).sort(), ['origin/main', 'origin/only-there', 'origin/shared']);
    const shared = remotes.find((r) => r.name === 'origin/shared');
    assert.equal(shared.remote, 'origin');
    assert.equal(shared.branch, 'shared');
    assert.deepEqual(branches.map((b) => b.name).sort(), ['main', 'shared']); // local list is unchanged

    assert.deepEqual(await repo.remoteComparison(remotes, branches), {
      'origin/main': { local: 'main', ahead: 0, behind: 1 },
      'origin/shared': { local: 'shared', ahead: 1, behind: 0 },
      'origin/only-there': { local: null, ahead: 0, behind: 0 },
    });

    // Remote-only commits are part of the graph.
    const subjects = (await repo.commits()).map((c) => c.subject);
    assert.ok(subjects.includes('edit o.txt'));

    // A remote branch can be checked for merging into a local one by name.
    assert.equal((await repo.mergeCheck('shared', 'origin/shared')).status, 'clean');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
