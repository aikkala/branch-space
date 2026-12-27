// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo, UNTRACKED_SHOWN, parseUnsaved, savedBranchBase, unsavedStamp, untrackedTree } from './repo.js';
import { fileDiff } from './codemap.js';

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

test('finds branches whose work was merged into another branch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await git(['checkout', '-q', '-b', 'gather'], { cwd: dir });
    await commit(dir, 'g.txt', '1');
    await git(['checkout', '-q', '-b', 'feature'], { cwd: dir });
    await commit(dir, 'f.txt', '1');
    await git(['checkout', '-q', '-b', 'other', 'gather'], { cwd: dir });
    await commit(dir, 'o.txt', '1');
    // 'fresh' was only started from gather and has nothing of its own; gather then moves on.
    await git(['branch', 'fresh', 'gather'], { cwd: dir });
    await git(['checkout', '-q', 'main'], { cwd: dir });

    const repo = new Repo(dir);
    await repo.merge('feature', 'gather');
    const branches = await repo.branches();
    const found = await repo.mergedInto(branches);
    assert.deepEqual(found, { feature: ['gather'] });
    // Only the named branches are checked.
    assert.deepEqual(await repo.mergedInto(branches, ['other']), {});

    // New work on the merged branch: it is no longer all in gather.
    await git(['checkout', '-q', 'feature'], { cwd: dir });
    await commit(dir, 'f.txt', '2');
    assert.deepEqual(await repo.mergedInto(await repo.branches()), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Run `fn` with git stamping commits and branch moves at `seconds` (so the order of moves is clear in the tests).
async function at(seconds, fn) {
  process.env.GIT_COMMITTER_DATE = `@${seconds} +0000`;
  try {
    return await fn();
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
}

test('a branch fast-forwarded into main (no merge commit) counts as merged; a just-started one does not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    const t = 1_700_000_000;
    await at(t, async () => {
      await git(['init', '-q', '-b', 'main'], { cwd: dir });
      await commit(dir, 'a.txt', '1');
    });
    // 'early' is started from main and never gets anything of its own; main moves on past it.
    await at(t + 10, () => git(['branch', 'early', 'main'], { cwd: dir }));
    await at(t + 20, () => git(['checkout', '-q', '-b', 'feature'], { cwd: dir }));
    await at(t + 30, () => commit(dir, 'f.txt', '1'));
    // 'next' is started from feature's work (and adds its own): feature was not merged into it.
    await at(t + 40, () => git(['checkout', '-q', '-b', 'next'], { cwd: dir }));
    await at(t + 50, () => commit(dir, 'n.txt', '1'));
    // Fast-forward main to feature, as from a terminal: no merge commit.
    await at(t + 60, () => git(['checkout', '-q', 'main'], { cwd: dir }));
    await at(t + 70, () => git(['merge', '-q', '--ff-only', 'feature'], { cwd: dir }));
    // 'fresh' is started from main just now: nothing of its own.
    await at(t + 80, () => git(['branch', 'fresh', 'main'], { cwd: dir }));

    const repo = new Repo(dir);
    const branches = await repo.branches();
    assert.equal(branches.find((b) => b.name === 'main').sha, branches.find((b) => b.name === 'feature').sha);
    const found = await repo.mergedInto(branches);
    assert.deepEqual(found.feature, ['main'], 'the fast-forwarded branch counts as merged into main (not into next)');
    assert.equal(found.fresh, undefined, 'a branch just started from main is not merged');
    assert.equal(found.early, undefined, 'a branch started from main that main moved past is not merged');
    assert.deepEqual(Object.keys(found), ['feature']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a just-started branch brought up to date with main does not count as merged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    const t = 1_700_000_000;
    await at(t, async () => {
      await git(['init', '-q', '-b', 'main'], { cwd: dir });
      await commit(dir, 'a.txt', '1');
    });
    await at(t + 10, () => git(['branch', 'idle', 'main'], { cwd: dir }));
    await at(t + 20, () => commit(dir, 'a.txt', '2'));
    // The branch catches up with main (it moves, but only onto main's own work).
    await at(t + 30, () => git(['checkout', '-q', 'idle'], { cwd: dir }));
    await at(t + 40, () => git(['merge', '-q', '--ff-only', 'main'], { cwd: dir }));
    await at(t + 50, () => git(['checkout', '-q', 'main'], { cwd: dir }));

    const repo = new Repo(dir);
    assert.deepEqual(await repo.mergedInto(await repo.branches()), {});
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

    // Branches only on the remote (e.g. a PR opened on GitHub) are compared with the main line under their drawn name.
    const vs = await repo.remoteVsDefault(remotes, branches, 'main');
    assert.equal(vs['origin/only-there'].status, 'clean');
    assert.equal(vs['origin/main'].status, 'merged');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a branch only on GitHub that clashes with the main line is seen as clashing, with or without a local main line', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    const up = path.join(tmp, 'up');
    const dir = path.join(tmp, 'here');
    await git(['init', '-q', '-b', 'main', up]);
    await commit(up, 'a.txt', '1');
    await git(['checkout', '-q', '-b', 'clash'], { cwd: up });
    await commit(up, 'a.txt', 'theirs');
    await git(['checkout', '-q', '-b', 'fine', 'main'], { cwd: up });
    await commit(up, 'f.txt', '1');
    await git(['checkout', '-q', 'main'], { cwd: up });
    await commit(up, 'a.txt', 'ours');
    await git(['clone', '-q', up, dir]);

    const repo = new Repo(dir);
    const remotes = await repo.remoteBranches();
    let vs = await repo.remoteVsDefault(remotes, await repo.branches(), 'main');
    assert.equal(vs['origin/clash'].status, 'conflict');
    assert.deepEqual(vs['origin/clash'].files, ['a.txt']);
    assert.equal(vs['origin/fine'].status, 'clean');

    // No local main line: checked against GitHub's copy of it instead (which is then left out).
    vs = await repo.remoteVsDefault(remotes, [], 'main');
    assert.equal(vs['origin/clash'].status, 'conflict');
    assert.equal(vs['origin/fine'].status, 'clean');
    assert.equal(vs['origin/main'], undefined);
    assert.deepEqual(await repo.remoteVsDefault(remotes, [], 'nowhere'), {});
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('shows one commit: its message, what it changed and which branches have it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    const repo = new Repo(dir);
    const first = await repo.resolve('main');
    await commit(dir, 'a.txt', '2');
    await git(['branch', 'old', first], { cwd: dir });

    const info = await repo.commitInfo(first);
    assert.equal(info.sha, first);
    assert.equal(info.subject, 'edit a.txt');
    assert.equal(info.author, 'Test');
    assert.deepEqual(info.parents, []);
    assert.match(info.diffstat, /a\.txt/);
    // Newest-first: 'old' ends here, main has one newer commit on top.
    assert.deepEqual(info.branches, [{ name: 'old', newer: 0, merged: true }, { name: 'main', newer: 1, merged: false }]);
    assert.equal(info.main, 'main');
    assert.deepEqual(info.remoteBranches, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commitInfo marks branches already merged into the main line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    const repo = new Repo(dir);
    const base = await repo.resolve('main');
    await git(['checkout', '-q', '-b', 'done'], { cwd: dir });
    await commit(dir, 'b.txt', 'done');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await git([...ID, 'merge', '-q', '--no-ff', '-m', 'merge done', 'done'], { cwd: dir });
    await git(['checkout', '-q', '-b', 'open', base], { cwd: dir });
    await commit(dir, 'c.txt', 'open');
    await git(['checkout', '-q', 'main'], { cwd: dir });

    const info = await repo.commitInfo(base, { main: 'main' });
    const byName = Object.fromEntries(info.branches.map((b) => [b.name, b.merged]));
    assert.deepEqual(byName, { main: false, done: true, open: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commitInfo lists remote branches when no local branch has the commit, and nothing when no ref reaches it', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  const up = path.join(tmp, 'up');
  const dir = path.join(tmp, 'here');
  try {
    fs.mkdirSync(up);
    await git(['init', '-q', '-b', 'main'], { cwd: up });
    await commit(up, 'a.txt', '1');
    await git(['checkout', '-q', '-b', 'feature-x'], { cwd: up });
    await commit(up, 'x.txt', 'x');
    const onlyRemote = (await git(['rev-parse', 'HEAD'], { cwd: up })).stdout.trim();
    await git(['checkout', '-q', 'main'], { cwd: up });
    await git(['clone', '-q', up, dir], { cwd: tmp });
    const repo = new Repo(dir);

    const remoteOnly = await repo.commitInfo(onlyRemote, { remote: 'origin', main: 'main' });
    assert.deepEqual(remoteOnly.branches, []);
    assert.deepEqual(remoteOnly.remoteBranches, ['origin/feature-x']);
    assert.equal(remoteOnly.remote, 'origin');

    // A commit on a branch that was then deleted: no branch, here or on the remote, reaches it.
    await git(['checkout', '-q', '-b', 'gone'], { cwd: dir });
    await commit(dir, 'g.txt', 'g');
    const lost = await repo.resolve('gone');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await git(['branch', '-q', '-D', 'gone'], { cwd: dir });
    const orphan = await repo.commitInfo(lost, { remote: 'origin', main: 'main' });
    assert.deepEqual(orphan.branches, []);
    assert.deepEqual(orphan.remoteBranches, []);

    // origin/HEAD is never listed as a branch.
    const onMain = await repo.commitInfo('origin/main', { remote: 'origin', main: 'main' });
    assert.deepEqual(onMain.branches.map((b) => b.name), ['main']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('previews a merge, and can take a fresh merge back out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  const env = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await git(['checkout', '-q', '-b', 'feature'], { cwd: dir });
    await commit(dir, 'b.txt', '1');
    await commit(dir, 'c.txt', '1');
    await git(['checkout', '-q', '--detach'], { cwd: dir }); // neither branch checked out
    const repo = new Repo(dir);

    const preview = await repo.mergePreview('main', 'feature');
    assert.equal(preview.status, 'clean');
    assert.equal(preview.commits, 2);
    assert.deepEqual(preview.changed.sort(), ['b.txt', 'c.txt']);

    const mainBefore = await repo.resolve('main');
    const res = await repo.merge('feature', 'main');
    assert.equal(res.status, 'clean');
    assert.equal(res.before, mainBefore);
    assert.equal(res.after, await repo.resolve('main'));
    assert.notEqual(res.after, mainBefore);
    assert.equal((await repo.mergePreview('main', 'feature')).status, 'merged');

    // Refuses when main has moved on since the merge.
    await assert.rejects(repo.undoMerge('main', res.before, mainBefore), /changed since/);
    await repo.undoMerge('main', res.before, res.after);
    assert.equal(await repo.resolve('main'), mainBefore);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rolls a branch back to an earlier commit, and can undo it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await commit(dir, 'b.txt', '1');
    await commit(dir, 'c.txt', '1');
    await git(['checkout', '-q', '--detach'], { cwd: dir }); // not checked out anywhere
    await git(['branch', 'side', 'main~2'], { cwd: dir });
    const repo = new Repo(dir);
    const head = await repo.resolve('main');
    const back = await repo.resolve('main~2');

    const preview = await repo.rollbackPreview('main', back.slice(0, 7));
    assert.equal(preview.sha, back);
    assert.equal(preview.head, head);
    assert.equal(preview.count, 2);
    assert.deepEqual(preview.commits.map((c) => c.subject), ['edit c.txt', 'edit b.txt']);
    assert.deepEqual(preview.changed.sort(), ['b.txt', 'c.txt']);
    assert.equal(preview.shared, 0);
    assert.equal(preview.folder, null);

    // Points that aren't earlier commits of the branch are refused.
    await assert.rejects(repo.rollbackPreview('main', head), /at that commit already/);
    await git(['checkout', '-q', 'side'], { cwd: dir });
    await commit(dir, 'd.txt', '1');
    await git(['checkout', '-q', '--detach'], { cwd: dir });
    await assert.rejects(repo.rollback('main', await repo.resolve('side')), /isn't an earlier point/);
    await assert.rejects(repo.rollback('main', back, { expectHead: back }), /changed in the meantime/);
    await assert.rejects(repo.rollback('nope', back), /no branch called/);

    const res = await repo.rollback('main', back, { expectHead: head });
    assert.deepEqual(res, { mode: 'move', before: head, after: back });
    assert.equal(await repo.resolve('main'), back);

    await repo.putBack('main', res.before, res.after, { what: 'roll back' });
    assert.equal(await repo.resolve('main'), head);
    await assert.rejects(repo.putBack('main', res.before, res.after, { what: 'roll back' }), /changed since the roll back/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commits already sent elsewhere are undone with a new commit instead of taken off', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  const env = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await commit(dir, 'a.txt', '2');
    await commit(dir, 'b.txt', '1');
    await git(['checkout', '-q', '--detach'], { cwd: dir });
    const repo = new Repo(dir);
    const head = await repo.resolve('main');
    const back = await repo.resolve('main~2');
    // The shared copy has the first of the two newer commits.
    await git(['update-ref', 'refs/remotes/origin/main', 'main~1'], { cwd: dir });

    const preview = await repo.rollbackPreview('main', back);
    assert.equal(preview.count, 2);
    assert.equal(preview.shared, 1);
    await assert.rejects(repo.rollback('main', back, { mode: 'move' }), /already been sent to origin/);
    assert.equal(await repo.resolve('main'), head);

    const res = await repo.rollback('main', back, { mode: 'restore' });
    assert.equal(res.mode, 'restore');
    assert.equal(res.before, head);
    assert.equal(await repo.resolve('main'), res.after);
    // A new commit on top of the old tip, with the files exactly as they were back then.
    assert.equal((await repo.run(['rev-parse', `${res.after}^`])).stdout.trim(), head);
    assert.equal((await repo.run(['rev-parse', `${res.after}^{tree}`])).stdout.trim(), (await repo.run(['rev-parse', `${back}^{tree}`])).stdout.trim());
    assert.match((await repo.run(['show', '-s', '--format=%B', res.after])).stdout, /Roll back to .*edit a\.txt/);

    // Not sent yet: can be undone. Once sent, it can't.
    await git(['update-ref', 'refs/remotes/origin/main', res.after], { cwd: dir });
    await assert.rejects(repo.putBack('main', res.before, res.after, { what: 'roll back' }), /already been sent/);
    await git(['update-ref', 'refs/remotes/origin/main', head], { cwd: dir });
    await repo.putBack('main', res.before, res.after, { what: 'roll back' });
    assert.equal(await repo.resolve('main'), head);

    // Shared copy at the roll back point itself: nothing newer was sent, so taking them off is fine (and undoable).
    await git(['update-ref', 'refs/remotes/origin/main', back], { cwd: dir });
    assert.equal((await repo.rollbackPreview('main', back)).shared, 0);
    const moved = await repo.rollback('main', back);
    await repo.putBack('main', moved.before, moved.after, { what: 'roll back' });
    assert.equal(await repo.resolve('main'), head);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rolling back a checked-out branch updates its files and never loses unsaved changes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await commit(dir, 'a.txt', '2');
    await commit(dir, 'notes.txt', 'kept');
    const repo = new Repo(dir);
    const head = await repo.resolve('main');
    const back = await repo.resolve('main~2');
    assert.equal(fs.realpathSync((await repo.rollbackPreview('main', back)).folder), fs.realpathSync(dir));

    // An unsaved change in a file the roll back would change: refused, nothing touched.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'mine');
    await assert.rejects(repo.rollback('main', back), /uncommitted changes/);
    assert.equal(await repo.resolve('main'), head);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'mine');
    await git(['checkout', '--', 'a.txt'], { cwd: dir });

    // An unsaved file elsewhere is kept; the branch's files go back.
    fs.writeFileSync(path.join(dir, 'scratch.txt'), 'draft');
    const res = await repo.rollback('main', back);
    assert.equal(await repo.resolve('main'), back);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), '1');
    assert.equal(fs.existsSync(path.join(dir, 'notes.txt')), false);
    assert.equal(fs.readFileSync(path.join(dir, 'scratch.txt'), 'utf8'), 'draft');

    await repo.putBack('main', res.before, res.after, { what: 'roll back' });
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), '2');
    assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'kept');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses to merge a branch that still has unresolved conflict markers in it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', 'one\n');
    // A file on main that legitimately contains marker-like lines (e.g. a test fixture) never blocks anything.
    await commit(dir, 'fixture.txt', '<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n');
    await git(['checkout', '-q', '-b', 'half-fixed'], { cwd: dir });
    // An earlier attempt at sorting out a clash stopped half way and its work was saved as it was.
    await commit(dir, 'a.txt', '<<<<<<< HEAD\none\n=======\nuno\n>>>>>>> other\n');
    await commit(dir, 'b.txt', 'fine\n');
    await git(['checkout', '-q', '-b', 'good', 'main'], { cwd: dir });
    await commit(dir, 'c.txt', 'fine\n');
    await commit(dir, 'fixture.txt', '<<<<<<< ours\nx\n=======\nz\n>>>>>>> theirs\n');
    await git(['checkout', '-q', '--detach'], { cwd: dir });

    const repo = new Repo(dir);
    const mainBefore = await repo.resolve('main');
    const check = await repo.mergeCheck('main', 'half-fixed');
    assert.equal(check.status, 'conflict');
    assert.equal(check.unresolved, true);
    assert.deepEqual(check.files, ['a.txt']);

    const result = await repo.merge('half-fixed', 'main');
    assert.equal(result.status, 'conflict');
    assert.equal(await repo.resolve('main'), mainBefore, 'main must not move');

    // Once the clash is really sorted out, it merges.
    await git(['checkout', '-q', 'half-fixed'], { cwd: dir });
    await commit(dir, 'a.txt', 'uno\n');
    await git(['checkout', '-q', '--detach'], { cwd: dir });
    assert.equal((await repo.merge('half-fixed', 'main')).status, 'clean');

    assert.equal((await repo.mergeCheck('main', 'good')).status, 'clean');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the unsaved count is the tracked files with edits (what blocks a move); untracked folders count apart, per file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await commit(dir, 'b.txt', '1');
    const repo = new Repo(dir);

    // Only untracked output folders (git status --untracked-files=normal shows them as 2 lines): nothing unsaved.
    for (const f of ['out/run1/x.json', 'out/run1/y.json', 'out/run2/z.json', 'data/big.csv']) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), 'x');
    }
    let here = await repo.checkout('main');
    assert.equal(here.unsaved, 0, 'untracked folders are no unsaved warning');
    assert.equal(here.untracked, 4, 'every new file is counted, not each folder');
    assert.equal(await repo.unsavedCount(), 0);
    assert.equal((await repo.unsavedFiles()).length, 0);

    // Tracked edits beside them: the count is the tracked edits alone, the same files unsavedFiles() lists.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'changed');
    fs.rmSync(path.join(dir, 'b.txt'));
    here = await repo.checkout('main');
    assert.equal(here.unsaved, 2);
    assert.equal(here.untracked, 4);
    assert.equal(await repo.unsavedCount(), (await repo.unsavedFiles()).length);
    const info = await repo.unsavedInfo('main');
    assert.equal(info.total, here.unsaved);
    assert.equal(info.untrackedTotal, here.untracked);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the new files in the unsaved-changes info come with sizes, and beyond the cap as folders whose counts and sizes still add up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    const repo = new Repo(dir);
    const put = (f, n) => {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), 'x'.repeat(n));
    };
    put('top.txt', 3);
    put('out/run1/x.json', 10);
    put('out/run1/y.json', 20);
    put('out/run2/deep/z.json', 100);
    const info = await repo.unsavedInfo('main');
    assert.equal(info.untrackedTotal, 4);
    assert.deepEqual(info.untracked, [
      { path: 'out/run1/x.json', size: 10 }, { path: 'out/run1/y.json', size: 20 }, { path: 'out/run2/deep/z.json', size: 100 }, { path: 'top.txt', size: 3 },
    ]);
    assert.deepEqual(info.untrackedFolders, []);

    // The same files with a cap of 3: folders with counts and sizes instead, every file still counted.
    const paths = info.untracked.map((u) => u.path);
    const within = await untrackedTree(dir, paths, 4);
    assert.deepEqual(within.files.length, 4, 'at the cap the files are all listed');
    const over = await untrackedTree(dir, paths, 3);
    assert.deepEqual(over.files, []);
    assert.deepEqual(over.folders, [
      { path: '', count: 1, size: 3 }, { path: 'out/run1', count: 2, size: 30 }, { path: 'out/run2/deep', count: 1, size: 100 },
    ]);
    // Fewer folders still: the deepest fold into the ones they are in, and nothing is lost.
    const rolled = await untrackedTree(dir, paths, 2);
    assert.deepEqual(rolled.folders, [{ path: '', count: 1, size: 3 }, { path: 'out', count: 3, size: 130 }]);
    const one = await untrackedTree(dir, paths, 1);
    assert.deepEqual(one.folders, [{ path: '', count: 4, size: 133 }]);
    // A file gone meanwhile counts as size 0.
    assert.deepEqual((await untrackedTree(dir, ['gone.txt'])).files, [{ path: 'gone.txt', size: 0 }]);
    assert.equal(UNTRACKED_SHOWN, 20000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reads what the project folder has open: a branch, with unsaved changes and a shared copy that moved on', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    const repo = new Repo(dir);
    const first = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();

    assert.deepEqual(await repo.checkout('main'), { sha: first, branch: 'main', unsaved: 0, untracked: 0, behind: null, at: null });

    // An edited tracked file counts as unsaved; a new file git doesn't track is counted apart.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'changed');
    fs.writeFileSync(path.join(dir, 'new.txt'), 'new');
    assert.equal((await repo.checkout('main')).unsaved, 1);
    assert.equal((await repo.checkout('main')).untracked, 1);
    assert.equal(await repo.unsavedCount(), 1);
    await git(['checkout', '-q', '--', 'a.txt'], { cwd: dir });
    fs.rmSync(path.join(dir, 'new.txt'));

    // The shared copy (origin/main) has two newer commits the folder doesn't have yet.
    await commit(dir, 'a.txt', '2');
    await commit(dir, 'a.txt', '3');
    const newer = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await git(['update-ref', 'refs/remotes/origin/main', newer], { cwd: dir });
    await git(['reset', '-q', '--hard', first], { cwd: dir });
    await git(['remote', 'add', 'origin', 'https://example.com/project.git'], { cwd: dir });
    await git(['config', 'branch.main.remote', 'origin'], { cwd: dir });
    await git(['config', 'branch.main.merge', 'refs/heads/main'], { cwd: dir });
    const here = await repo.checkout('main');
    assert.equal(here.branch, 'main');
    assert.deepEqual(here.behind, { count: 2, of: 'origin/main', shared: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reads what the project folder has open: a bare commit, not on a branch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    const first = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await commit(dir, 'a.txt', '2');
    await commit(dir, 'a.txt', '3');
    await commit(dir, 'a.txt', '4');
    await git(['branch', 'feature', 'HEAD~1'], { cwd: dir });
    const repo = new Repo(dir);

    // An older commit of main: three changes behind main (main is preferred over the closer 'feature').
    await git(['checkout', '-q', '--detach', first], { cwd: dir });
    let here = await repo.checkout('main');
    assert.equal(here.sha, first);
    assert.equal(here.branch, null);
    assert.deepEqual(here.behind, { count: 3, of: 'main', shared: false });

    // Without the main line, the branch that moved on the least is used.
    here = await repo.checkout('trunk');
    assert.deepEqual(here.behind, { count: 2, of: 'feature', shared: false });

    // Exactly where a branch is, but not on it.
    await git(['checkout', '-q', '--detach', 'feature'], { cwd: dir });
    here = await repo.checkout('main');
    assert.equal(here.at, 'feature');
    assert.equal(here.behind, null);

    // A commit no branch has: still pinned, and included in the graph's commits.
    await commit(dir, 'b.txt', 'loose');
    here = await repo.checkout('main');
    assert.equal(here.branch, null);
    assert.equal(here.behind, null);
    assert.equal(here.at, null);
    assert.ok(!(await repo.commits()).some((c) => c.sha === here.sha));
    assert.ok((await repo.commits(400, [here.sha])).some((c) => c.sha === here.sha));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('notices switching the project folder to another commit even when no branch moves', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await commit(dir, 'a.txt', '2');
    await git(['branch', 'other'], { cwd: dir });
    const repo = new Repo(dir);
    const before = await repo.refsFingerprint({ head: true });
    const refsOnly = await repo.refsFingerprint();

    await git(['checkout', '-q', 'other'], { cwd: dir }); // same commit, other branch
    const onOther = await repo.refsFingerprint({ head: true });
    assert.notEqual(onOther, before);

    await git(['checkout', '-q', '--detach', 'HEAD~1'], { cwd: dir });
    const detached = await repo.refsFingerprint({ head: true });
    assert.notEqual(detached, onOther);
    assert.equal(await repo.refsFingerprint(), refsOnly); // branches themselves never moved
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a folder with no files of its own (bare) has nothing to pin', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '--bare', '-b', 'main'], { cwd: dir });
    assert.equal(await new Repo(dir).checkout('main'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('moving the "Your project folder" pin opens another commit in the project folder, onto a branch when one is there', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  const busy = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-busy-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    const first = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await commit(dir, 'a.txt', '2');
    const second = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await git(['branch', 'feature'], { cwd: dir }); // same point as main
    await git(['branch', 'zz-old', first], { cwd: dir });
    const repo = new Repo(dir);

    // An older commit only some other branch ends at: onto that branch.
    let moved = await repo.moveHere({ sha: first, defaultBranch: 'main' });
    assert.deepEqual(moved, { before: { sha: second, branch: 'main' }, after: { sha: first, branch: 'zz-old' }, saved: null });
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), '1');

    // A point where both main and feature end: main wins.
    moved = await repo.moveHere({ sha: second, defaultBranch: 'main' });
    assert.deepEqual(moved.after, { sha: second, branch: 'main' });

    // Dropping it where it already is changes nothing.
    moved = await repo.moveHere({ sha: second, defaultBranch: 'main' });
    assert.deepEqual(moved.before, moved.after);

    // A commit in the middle of a line (no branch ends there): opened on no branch.
    await commit(dir, 'a.txt', '3');
    moved = await repo.moveHere({ sha: second, detach: true, defaultBranch: 'main' });
    assert.deepEqual(moved.after, { sha: second, branch: null });
    await git(['branch', '-q', '-D', 'zz-old'], { cwd: dir });
    moved = await repo.moveHere({ sha: first, defaultBranch: 'main' });
    assert.deepEqual(moved.after, { sha: first, branch: null });

    // Undo goes back onto the branch it was on.
    moved = await repo.moveHere({ branch: 'main', defaultBranch: 'main' });
    assert.equal(moved.after.branch, 'main');

    // A branch open in another folder (e.g. Claude's) is skipped: the commit opens on no branch instead.
    await git(['branch', 'busy', first], { cwd: dir });
    await git(['worktree', 'add', '-q', path.join(busy, 'wt'), 'busy'], { cwd: dir });
    moved = await repo.moveHere({ sha: first, defaultBranch: 'main' });
    assert.deepEqual(moved.after, { sha: first, branch: null });
    await assert.rejects(repo.moveHere({ branch: 'busy', defaultBranch: 'main' }), /open in another folder/);
    await repo.moveHere({ branch: 'main', defaultBranch: 'main' });

    // Changes nobody committed yet: refused, and nothing moves.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'edited');
    await assert.rejects(repo.moveHere({ sha: first, defaultBranch: 'main' }), /1 file in your project folder has changes/);
    assert.equal((await repo.checkout('main')).branch, 'main');
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'edited');
    await git(['checkout', '-q', '--', 'a.txt'], { cwd: dir });

    // A new file (not in any commit) that only lives here comes along; one that would be overwritten stops the move.
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine');
    moved = await repo.moveHere({ sha: first, defaultBranch: 'main' });
    assert.equal(moved.after.sha, first);
    assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'mine');
    fs.rmSync(path.join(dir, 'notes.txt'));
    await repo.moveHere({ branch: 'main', defaultBranch: 'main' });
    await commit(dir, 'b.txt', 'on main');
    await repo.moveHere({ sha: first, defaultBranch: 'main' });
    fs.writeFileSync(path.join(dir, 'b.txt'), 'mine');
    await assert.rejects(repo.moveHere({ branch: 'main', defaultBranch: 'main' }), /would overwrite them: b\.txt/);

    await assert.rejects(repo.moveHere({ sha: 'f'.repeat(40), defaultBranch: 'main' }), /isn't in this project/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(busy, { recursive: true, force: true });
  }
});

test('branches with no history in common show as unmergeable instead of failing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-unrelated-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', 'one\n');
    await git(['checkout', '-q', '--orphan', 'fresh'], { cwd: dir });
    await git(['rm', '-rq', '--cached', '.'], { cwd: dir });
    await commit(dir, 'b.txt', 'two\n');
    await git(['checkout', '-q', '--detach'], { cwd: dir });

    const repo = new Repo(dir);
    const mainBefore = await repo.resolve('main');
    const check = await repo.mergeCheck('main', 'fresh');
    assert.equal(check.status, 'conflict');
    assert.equal(check.unrelated, true);
    assert.deepEqual(check.files, []);
    assert.equal((await repo.merge('fresh', 'main')).status, 'conflict');
    assert.equal(await repo.resolve('main'), mainBefore, 'main must not move');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('main line: the chosen branch while it exists, else the shared copy\'s default, else main', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  const saved = process.env.DEFAULT_BRANCH;
  delete process.env.DEFAULT_BRANCH;
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await git(['branch', 'release'], { cwd: dir });
    await git(['branch', 'feature'], { cwd: dir });

    const repo = new Repo(dir);
    assert.equal(await repo.defaultBranch(), 'main');
    assert.equal(await repo.chosenMainLine(), null);

    // The shared copy (GitHub) says its default is `release`.
    await git(['update-ref', 'refs/remotes/origin/release', 'release'], { cwd: dir });
    await git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release'], { cwd: dir });
    assert.equal(await repo.defaultBranch(), 'release');

    // Chosen in Settings: wins, and is kept for the next time the project is opened.
    await repo.setMainLine('feature');
    assert.equal(await repo.defaultBranch(), 'feature');
    assert.equal(await new Repo(dir).defaultBranch(), 'feature');
    await assert.rejects(repo.setMainLine('nope'), /no branch called/);

    // The chosen branch is gone: worked out again, without forgetting the choice.
    await git(['branch', '-D', 'feature'], { cwd: dir });
    assert.equal(await repo.defaultBranch(), 'release');
    assert.equal(await repo.chosenMainLine(), 'feature');

    await repo.setMainLine(null);
    assert.equal(await new Repo(dir).chosenMainLine(), null);
  } finally {
    if (saved === undefined) delete process.env.DEFAULT_BRANCH;
    else process.env.DEFAULT_BRANCH = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a merge keeps the release notes of the branch\'s own commits in its message', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  const message = async (ref) => (await git(['log', '-1', '--format=%B', ref], { cwd: dir })).stdout.trim();
  const work = async (branch, from, messages) => {
    await git(['checkout', '-q', '-b', branch, from], { cwd: dir });
    for (const [i, m] of messages.entries()) {
      fs.writeFileSync(path.join(dir, `${branch.replace(/\W/g, '_')}-${i}.txt`), m);
      await git(['add', '-A'], { cwd: dir });
      await git([...ID, 'commit', '-q', '-m', m], { cwd: dir });
    }
  };
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await git(['config', 'user.name', 'Test'], { cwd: dir });
    await git(['config', 'user.email', 'test@example.com'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    // An older note already on main is not the branch's own, so it isn't repeated.
    await commit(dir, 'old.txt', '1');
    await git([...ID, 'commit', '-q', '--amend', '-m', 'Old work\n\nRelease-note: Something from before.'], { cwd: dir });
    await work('feature/search', 'main', [
      'Add search\n\nRelease-note: You can search the task list.\nCo-Authored-By: Claude <noreply@anthropic.com>',
      'Search tests\n\nRelease-note: none',
      'Search box\n\nRelease-note: You can search the task list.',
      'Highlight results\n\nRelease-note: Matches are highlighted\n  as you type.',
    ]);
    await work('feature/tidy', 'main', ['Tidy\n\nRelease-note: none']);
    await work('feature/plain', 'main', ['Plain work']);
    await git(['branch', 'gather', 'main'], { cwd: dir });
    await git(['checkout', '-q', 'main'], { cwd: dir });
    const repo = new Repo(dir);

    // Into a branch nobody has checked out (the merge commit is built directly).
    assert.equal((await repo.merge('feature/search', 'gather')).status, 'clean');
    assert.equal(await message('gather'), [
      "Merge branch 'feature/search' into gather",
      '',
      'Release-note: You can search the task list.',
      'Release-note: Matches are highlighted as you type.',
    ].join('\n'));

    // Every note said "none": the merge says so, so the release draft can leave it out.
    assert.equal((await repo.merge('feature/tidy', 'gather')).status, 'clean');
    assert.equal(await message('gather'), "Merge branch 'feature/tidy' into gather\n\nRelease-note: none");

    // No notes at all: the plain message, as before.
    assert.equal((await repo.merge('feature/plain', 'gather')).status, 'clean');
    assert.equal(await message('gather'), "Merge branch 'feature/plain' into gather");

    // Into the checked-out main line: the gathered notes come along once each, older ones on main are left out.
    assert.equal((await repo.merge('gather', 'main')).status, 'clean');
    assert.equal(await message('main'), [
      "Merge branch 'gather' into main",
      '',
      'Release-note: You can search the task list.',
      'Release-note: Matches are highlighted as you type.',
    ].join('\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- a move refused for unsaved edits, and resolving it (the "unsaved changes" window) ----------------------------

/** A project folder on main (a.txt, b.txt, c.txt committed twice, a branch `old` at the first commit). */
async function unsavedSetup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-unsaved-'));
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await git(['config', 'user.name', 'Test'], { cwd: dir });
  await git(['config', 'user.email', 'test@example.com'], { cwd: dir });
  for (const f of ['a.txt', 'b.txt', 'c.txt']) await commit(dir, f, `${f} 1\n`);
  const first = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
  await git(['branch', 'old'], { cwd: dir });
  await commit(dir, 'a.txt', 'a.txt 2\n');
  const second = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
  return { dir, first, second, repo: new Repo(dir) };
}

/** Edit a.txt, delete b.txt, rename c.txt to d.txt, and add an untracked notes.txt. */
function makeEdits(dir) {
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a.txt edited\n');
  fs.rmSync(path.join(dir, 'b.txt'));
  return git(['mv', 'c.txt', 'd.txt'], { cwd: dir }).then(() => fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine\n'));
}

const read = (dir, f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);

test('a move refused for unsaved edits lists the changed tracked files (path and kind), not untracked ones', async () => {
  const { dir, second, repo } = await unsavedSetup();
  try {
    await makeEdits(dir);
    assert.deepEqual(await repo.unsavedFiles(), [
      { path: 'a.txt', kind: 'changed' },
      { path: 'b.txt', kind: 'deleted' },
      { path: 'd.txt', oldPath: 'c.txt', kind: 'renamed' },
    ]);
    const err = await repo.moveHere({ branch: 'old', defaultBranch: 'main' }).then(() => null, (e) => e);
    assert.ok(err, 'refused');
    assert.match(err.message, /3 files in your project folder have changes/);
    assert.equal(err.unsaved.sha, second);
    assert.equal(err.unsaved.branch, 'main');
    assert.equal(err.unsaved.total, 3);
    assert.deepEqual(err.unsaved.files.map((f) => f.path), ['a.txt', 'b.txt', 'd.txt']);
    assert.equal(err.unsaved.stamp, unsavedStamp(err.unsaved.files));
    assert.equal(read(dir, 'a.txt'), 'a.txt edited\n', 'nothing touched');
    assert.equal((await repo.checkout('main')).branch, 'main');
    // Only untracked files: nothing to list, and the move goes ahead as before.
    assert.deepEqual(parseUnsaved(''), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Discard changes and move" throws away the tracked edits only, then moves (untracked files stay)', async () => {
  const { dir, first, repo } = await unsavedSetup();
  try {
    await makeEdits(dir);
    const stamp = unsavedStamp(await repo.unsavedFiles());
    const moved = await repo.moveHere({ branch: 'old', defaultBranch: 'main', unsaved: { how: 'discard', stamp } });
    assert.deepEqual(moved.after, { sha: first, branch: 'old' });
    assert.equal(moved.saved, null);
    assert.equal(read(dir, 'a.txt'), 'a.txt 1\n');
    assert.equal(read(dir, 'b.txt'), 'b.txt 1\n', 'the deleted file is back');
    assert.equal(read(dir, 'c.txt'), 'c.txt 1\n', 'the renamed file is back under its name');
    assert.equal(read(dir, 'd.txt'), 'c.txt 1\n', 'its new name is left as a new file, never deleted');
    assert.equal(read(dir, 'notes.txt'), 'mine\n', 'untracked files are left alone');
    assert.deepEqual(await repo.unsavedFiles(), []);
    assert.deepEqual(await repo.branches().then((bs) => bs.map((b) => b.name).sort()), ['main', 'old'], 'no branch made');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Keep them on a new branch and move" commits the edits on saved/<date> at the old point, then moves', async () => {
  const { dir, first, second, repo } = await unsavedSetup();
  try {
    await makeEdits(dir);
    const moved = await repo.moveHere({ branch: 'old', defaultBranch: 'main', unsaved: { how: 'keep' } });
    assert.match(moved.saved, /^saved\/\d{4}-\d{2}-\d{2}$/);
    assert.equal(moved.saved, savedBranchBase());
    assert.deepEqual(moved.before, { sha: second, branch: 'main' });
    assert.deepEqual(moved.after, { sha: first, branch: 'old' });
    // The new branch: one commit on top of where the folder was, with the edits (and not the untracked file).
    const tip = (await git(['rev-parse', moved.saved], { cwd: dir })).stdout.trim();
    assert.equal((await git(['rev-parse', `${tip}^`], { cwd: dir })).stdout.trim(), second);
    assert.equal((await git(['log', '-1', '--format=%s', tip], { cwd: dir })).stdout.trim(), 'Changes saved before moving');
    const files = (await git(['ls-tree', '--name-only', tip], { cwd: dir })).stdout.split('\n').filter(Boolean);
    assert.deepEqual(files, ['a.txt', 'd.txt']);
    assert.equal((await git(['show', `${tip}:a.txt`], { cwd: dir })).stdout, 'a.txt edited\n');
    // main itself didn't move; the folder is clean and the untracked file is still there.
    assert.equal(await repo.resolve('main'), second);
    assert.deepEqual(await repo.unsavedFiles(), []);
    assert.equal(read(dir, 'notes.txt'), 'mine\n');
    assert.ok((await repo.branches()).some((b) => b.name === moved.saved), 'the new branch shows like any other');

    // Again the same day: the name is made unique.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'again\n');
    const again = await repo.moveHere({ branch: 'main', defaultBranch: 'main', unsaved: { how: 'keep' } });
    assert.equal(again.saved, `${savedBranchBase()}-2`);
    assert.equal(again.after.branch, 'main');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('keeping edits works when the folder is on no branch', async () => {
  const { dir, first, second, repo } = await unsavedSetup();
  try {
    await git(['checkout', '-q', '--detach', first], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'edited on no branch\n');
    const moved = await repo.moveHere({ branch: 'main', defaultBranch: 'main', unsaved: { how: 'keep' } });
    assert.deepEqual(moved.before, { sha: first, branch: null });
    assert.deepEqual(moved.after, { sha: second, branch: 'main' });
    const tip = (await git(['rev-parse', moved.saved], { cwd: dir })).stdout.trim();
    assert.equal((await git(['rev-parse', `${tip}^`], { cwd: dir })).stdout.trim(), first);
    assert.equal((await git(['show', `${tip}:a.txt`], { cwd: dir })).stdout, 'edited on no branch\n');
    assert.match((await git(['log', '-1', '--format=%b', tip], { cwd: dir })).stdout, new RegExp(`the point ${first.slice(0, 7)}`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nothing is thrown away when keeping the edits fails, or the list changed, or the move is impossible', async () => {
  const { dir, second, repo } = await unsavedSetup();
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'precious\n');
    // Saving fails (the commit can't be made): stopped, said plainly, nothing discarded or moved.
    const run = repo.run.bind(repo);
    repo.run = (args, opts) => (args[0] === 'commit-tree' ? Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: disk full' }) : run(args, opts));
    await assert.rejects(repo.moveHere({ branch: 'old', defaultBranch: 'main', unsaved: { how: 'keep' } }),
      /^Error: Nothing was moved or discarded\. Your changes couldn't be committed: fatal: disk full/);
    repo.run = run;
    assert.equal(read(dir, 'a.txt'), 'precious\n');
    assert.equal((await repo.checkout('main')).branch, 'main');
    assert.equal(await repo.resolve('main'), second);
    assert.ok(!(await repo.branchExists(savedBranchBase())), 'no branch left behind');
    assert.deepEqual((await repo.unsavedFiles()).map((f) => f.path), ['a.txt']);

    // The files changed since the window was opened: refused again with the new list.
    const stale = unsavedStamp([{ path: 'other.txt', kind: 'changed' }]);
    const err = await repo.moveHere({ branch: 'old', defaultBranch: 'main', unsaved: { how: 'discard', stamp: stale } }).then(() => null, (e) => e);
    assert.match(err.message, /have changed since you looked/);
    assert.deepEqual(err.unsaved.files, [{ path: 'a.txt', kind: 'changed' }]);
    assert.equal(read(dir, 'a.txt'), 'precious\n');

    // A new file in the way of the move: refused before anything is discarded.
    await repo.moveHere({ branch: 'old', defaultBranch: 'main', unsaved: { how: 'keep' } });
    await git(['branch', '-q', '-D', savedBranchBase()], { cwd: dir });
    await commit(dir, 'e.txt', 'on old\n'); // old now has e.txt
    await repo.moveHere({ branch: 'main', defaultBranch: 'main' });
    fs.writeFileSync(path.join(dir, 'e.txt'), 'my own e\n');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'precious again\n');
    await assert.rejects(repo.moveHere({ branch: 'old', defaultBranch: 'main', unsaved: { how: 'discard' } }), /^Error: Nothing was changed\. .*overwrite them: e\.txt/);
    assert.equal(read(dir, 'a.txt'), 'precious again\n');
    assert.equal(read(dir, 'e.txt'), 'my own e\n');
    assert.equal((await repo.checkout('main')).branch, 'main');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the changes window can compare the last commit with a file as it is in the folder now', async () => {
  const { dir, second, repo } = await unsavedSetup();
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a.txt edited\n');
    const d = await fileDiff(repo, second, null, { path: 'a.txt' });
    const lines = d.hunks.flatMap((h) => h.lines);
    assert.deepEqual(lines.filter((l) => l.t !== 'same').map((l) => `${l.t}:${l.text}`), ['del:a.txt 2', 'add:a.txt edited']);
    fs.rmSync(path.join(dir, 'b.txt'));
    const gone = await fileDiff(repo, second, null, { path: 'b.txt' });
    assert.deepEqual(gone.hunks.flatMap((h) => h.lines).map((l) => l.t), ['del']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A temporary repository with `main` (a.txt) and identity set, for the audit tests below. */
async function auditRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-audit-'));
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await git(['config', 'user.name', 'Test'], { cwd: dir });
  await git(['config', 'user.email', 'test@example.com'], { cwd: dir });
  await commit(dir, 'a.txt', '1\n');
  return { dir, repo: new Repo(dir) };
}

test('a branch whose name starts with a dash is read, compared and merged like any other', async () => {
  const { dir, repo } = await auditRepo();
  try {
    // git branch refuses such names, but one can still arrive (update-ref, another tool, a push from elsewhere).
    await git(['checkout', '-q', '-b', 'work'], { cwd: dir });
    await commit(dir, 'b.txt', 'b\n');
    await git(['update-ref', 'refs/heads/-x', 'HEAD'], { cwd: dir });
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await git(['branch', '-q', '-D', 'work'], { cwd: dir });
    assert.deepEqual((await repo.branches()).map((b) => b.name).sort(), ['-x', 'main']);
    // What the picture asks of every branch.
    assert.equal((await repo.mergeCheck('main', '-x')).status, 'clean');
    assert.equal((await repo.mergePreview('main', '-x')).commits, 1);
    // Merged into main, which the project folder has open.
    const done = await repo.merge('-x', 'main');
    assert.notEqual(done.before, done.after);
    assert.ok(fs.existsSync(path.join(dir, 'b.txt')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch with the same name as a tag keeps its own name and is the one merged and removed', async () => {
  const { dir, repo } = await auditRepo();
  try {
    await git(['tag', 'v1'], { cwd: dir }); // the tag stays on main's first commit
    await git(['checkout', '-q', '-b', 'v1'], { cwd: dir });
    await commit(dir, 'b.txt', 'b\n');
    const tip = (await git(['rev-parse', 'refs/heads/v1'], { cwd: dir })).stdout.trim();
    await git(['checkout', '-q', 'main'], { cwd: dir });
    assert.deepEqual((await repo.branches()).map((b) => b.name).sort(), ['main', 'v1']);
    assert.equal(await repo.resolve('v1'), tip);
    // Compared and merged as the branch, not the tag (which is already in main).
    assert.equal((await repo.mergeCheck('main', 'v1')).status, 'clean');
    const done = await repo.merge('v1', 'main');
    assert.notEqual(done.before, done.after);
    assert.ok(fs.existsSync(path.join(dir, 'b.txt')));
    assert.deepEqual(await repo.mergedInto(await repo.branches(), ['v1']), { v1: ['main'] });
    assert.equal((await repo.commitInfo(tip)).branches.map((b) => b.name).sort().join(), 'main,v1');
    assert.equal(await repo.removeBranch('v1'), tip);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the main line's history shows even when a file in the folder has the branch's name", async () => {
  const { dir, repo } = await auditRepo();
  try {
    fs.writeFileSync(path.join(dir, 'main'), 'a program built from main.c\n'); // e.g. gcc -o main main.c
    const { commits } = await repo.details('main', null);
    assert.equal(commits.length, 1);
    assert.equal(commits[0].subject, 'edit a.txt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('new untracked files in the folder do not stop a merge into the branch open there', async () => {
  const { dir, repo } = await auditRepo();
  try {
    await git(['checkout', '-q', '-b', 'feat'], { cwd: dir });
    await commit(dir, 'b.txt', 'b\n');
    await git(['checkout', '-q', '-b', 'feat2', 'main'], { cwd: dir });
    await commit(dir, 'c.txt', 'c\n');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '2\n');
    fs.writeFileSync(path.join(dir, 'notes.log'), 'mine\n'); // untracked, not in the way
    const done = await repo.merge('feat', 'main');
    assert.notEqual(done.before, done.after);
    assert.ok(fs.existsSync(path.join(dir, 'b.txt')));
    // Combined into one step too.
    const squashed = await repo.merge('feat2', 'main', { method: 'squash', message: 'feat2 in one step' });
    assert.notEqual(squashed.before, squashed.after);
    assert.ok(fs.existsSync(path.join(dir, 'c.txt')));
    assert.equal(read(dir, 'notes.log'), 'mine\n');
    // Edits to tracked files still stop it.
    await git(['checkout', '-q', '-b', 'feat3', 'feat'], { cwd: dir });
    await commit(dir, 'd.txt', 'd\n');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'edited\n');
    await assert.rejects(repo.merge('feat3', 'main'), /uncommitted changes/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a merge in the folder that git stops half way leaves the folder as it was', async () => {
  const { dir, repo } = await auditRepo();
  try {
    await git(['checkout', '-q', '-b', 'feat'], { cwd: dir });
    await commit(dir, 'b.txt', 'b\n');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '2\n');
    const before = (await git(['rev-parse', 'main'], { cwd: dir })).stdout.trim();
    // The project's own hook turns the merge commit down after git has already merged the files.
    const hook = path.join(dir, '.git', 'hooks', 'pre-merge-commit');
    fs.writeFileSync(hook, '#!/bin/sh\necho "not today" >&2\nexit 1\n');
    fs.chmodSync(hook, 0o755);
    await assert.rejects(repo.merge('feat', 'main'), /not today/);
    assert.equal((await git(['rev-parse', 'main'], { cwd: dir })).stdout.trim(), before);
    assert.equal((await git(['status', '--porcelain'], { cwd: dir })).stdout, '');
    assert.notEqual((await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: dir, allowFail: true })).code, 0);
    assert.ok(!fs.existsSync(path.join(dir, 'b.txt')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file names with non-ASCII characters are listed as they are in conflicts and previews', async () => {
  const { dir, repo } = await auditRepo();
  try {
    await commit(dir, 'ünï cödé.txt', '1\n');
    await git(['checkout', '-q', '-b', 'feat'], { cwd: dir });
    await commit(dir, 'ünï cödé.txt', 'feat\n');
    await commit(dir, 'nëw.txt', 'n\n');
    await git(['checkout', '-q', '-b', 'feat2', 'main'], { cwd: dir });
    await commit(dir, 'ブランチ.md', 'b\n');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await commit(dir, 'ünï cödé.txt', 'main\n');
    assert.deepEqual((await repo.mergeCheck('main', 'feat')).files, ['ünï cödé.txt']);
    assert.deepEqual((await repo.mergePreview('main', 'feat2')).changed, ['ブランチ.md']);
    const tip = await repo.resolve('feat');
    assert.deepEqual((await repo.rollbackPreview('feat', `${tip}~2`)).changed.sort(), ['nëw.txt', 'ünï cödé.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
