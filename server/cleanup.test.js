// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { findMerged, removeRemoteBranch, restoreRemoteBranch, explainRemoteRefusal } from './cleanup.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

const sha = async (cwd, ref) => (await git(['rev-parse', ref], { cwd })).stdout.trim();
const remoteHas = async (bare, branch) =>
  (await git([`--git-dir=${bare}`, 'show-ref', '--verify', '-q', `refs/heads/${branch}`], { allowFail: true })).code === 0;

/**
 * main with: `done` (merged into main), `wip` (own work, not merged), `fresh` (exactly at main), `old` (an older point
 * of main), `squashed` (its PR was accepted with a squash), all sent to a bare "origin".
 */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-cleanup-'));
  const work = path.join(dir, 'work');
  const origin = path.join(dir, 'origin.git');
  await git(['init', '-q', '--bare', '-b', 'main', origin]);
  fs.mkdirSync(work);
  await git(['init', '-q', '-b', 'main'], { cwd: work });
  await commit(work, 'a.txt', '1');
  await git(['branch', 'old'], { cwd: work });
  await git(['checkout', '-q', '-b', 'done'], { cwd: work });
  await commit(work, 'd.txt', '1');
  await git(['checkout', '-q', '-b', 'wip', 'main'], { cwd: work });
  await commit(work, 'w.txt', '1');
  await git(['checkout', '-q', '-b', 'squashed', 'main'], { cwd: work });
  await commit(work, 's.txt', '1');
  await git(['checkout', '-q', 'main'], { cwd: work });
  await git([...ID, 'merge', '-q', '--no-ff', '-m', 'merge done', 'done'], { cwd: work });
  await git(['branch', 'fresh'], { cwd: work });
  await git(['remote', 'add', 'origin', origin], { cwd: work });
  await git(['push', '-q', 'origin', 'main', 'done', 'wip', 'fresh', 'old', 'squashed'], { cwd: work });
  await git(['fetch', '-q', 'origin'], { cwd: work });
  return { dir, work, origin, repo: new Repo(work) };
}

test('finds the branches here and on the remote whose work is all in the main line', async () => {
  const { dir, work, repo } = await setup();
  try {
    const prs = { squashed: { state: 'merged', headSha: await sha(work, 'squashed') } };
    const found = await findMerged(repo, { defaultBranch: 'main', prs });
    const names = (list) => list.map((b) => b.name).sort();
    assert.deepEqual(names(found.local), ['done', 'old', 'squashed']);
    assert.deepEqual(names(found.remote), ['origin/done', 'origin/old', 'origin/squashed']);
    assert.equal(found.local.find((b) => b.name === 'squashed').reason, 'pr-accepted');
    assert.equal(found.local.find((b) => b.name === 'done').reason, 'in-main');
    assert.deepEqual(found.skipped, []);

    // Busy branches and ones with an open PR are left alone, and say why.
    const busy = await findMerged(repo, {
      defaultBranch: 'main',
      prs: { done: { state: 'open' } },
      busy: (b) => (b === 'old' ? 'Claude is still working on it' : null),
    });
    assert.deepEqual(names(busy.local), []);
    assert.deepEqual(names(busy.remote), ['origin/old']);
    assert.deepEqual(busy.skipped.map((s) => s.name).sort(), ['done', 'old', 'origin/done']);

    // Work added to a branch after its PR was accepted makes it count as not merged again.
    await git(['checkout', '-q', 'squashed'], { cwd: work });
    await commit(work, 's.txt', '2');
    await git(['checkout', '-q', 'main'], { cwd: work });
    assert.ok(!(await findMerged(repo, { defaultBranch: 'main', prs })).local.some((b) => b.name === 'squashed'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('counts a branch as merged once the remote main line has it, even if main here is behind', async () => {
  const { dir, work, repo } = await setup();
  try {
    // Accepted on the remote: origin/main has wip, main here doesn't yet.
    await git(['checkout', '-q', '-b', 'tmp', 'main'], { cwd: work });
    await git([...ID, 'merge', '-q', '--no-ff', '-m', 'merge wip', 'wip'], { cwd: work });
    await git(['push', '-q', 'origin', 'tmp:main'], { cwd: work });
    await git(['checkout', '-q', 'main'], { cwd: work });
    await git(['branch', '-D', 'tmp'], { cwd: work });
    await git(['fetch', '-q', 'origin'], { cwd: work });
    const found = await findMerged(repo, { defaultBranch: 'main' });
    assert.ok(found.local.some((b) => b.name === 'wip'));
    assert.ok(found.remote.some((b) => b.name === 'origin/wip'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('leaves out a branch that is open in a folder outside the app', async () => {
  const { dir, work, repo } = await setup();
  try {
    const elsewhere = path.join(dir, 'elsewhere');
    await git(['worktree', 'add', '-q', elsewhere, 'done'], { cwd: work });
    const found = await findMerged(repo, { defaultBranch: 'main', ownWorktrees: path.join(dir, 'app-worktrees') });
    assert.ok(!found.local.some((b) => b.name === 'done'));
    assert.match(found.skipped.find((s) => s.name === 'done').why, /open in the folder/);
    // In one of the app's own folders, it can go.
    const own = await findMerged(repo, { defaultBranch: 'main', ownWorktrees: dir });
    assert.ok(own.local.some((b) => b.name === 'done'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removes a branch on the remote and puts it back', async () => {
  const { dir, work, origin, repo } = await setup();
  try {
    const target = (await findMerged(repo, { defaultBranch: 'main' })).remote.find((b) => b.name === 'origin/done');
    await removeRemoteBranch(repo, target);
    assert.equal(await remoteHas(origin, 'done'), false);
    assert.ok(!(await repo.remoteBranches()).some((b) => b.name === 'origin/done'));
    assert.ok(await repo.branchExists('done'), 'the branch here is not touched');

    await restoreRemoteBranch(repo, target);
    assert.equal(await remoteHas(origin, 'done'), true);
    assert.ok((await repo.remoteBranches()).some((b) => b.name === 'origin/done'));

    // Putting back doesn't overwrite a different branch of that name that appeared there meanwhile.
    await removeRemoteBranch(repo, target);
    await git(['push', '-q', 'origin', 'wip:refs/heads/done'], { cwd: work });
    await assert.rejects(restoreRemoteBranch(repo, target), /again/);
    assert.equal((await git([`--git-dir=${origin}`, 'rev-parse', 'done'])).stdout.trim(), await sha(work, 'wip'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('leaves a branch on the remote alone if someone added to it meanwhile', async () => {
  const { dir, work, origin, repo } = await setup();
  try {
    const target = (await findMerged(repo, { defaultBranch: 'main' })).remote.find((b) => b.name === 'origin/done');
    // Someone else sends more work to `done` (not downloaded here).
    const other = path.join(dir, 'other');
    await git(['clone', '-q', origin, other]);
    await git(['checkout', '-q', 'done'], { cwd: other });
    await commit(other, 'more.txt', '1');
    await git(['push', '-q', 'origin', 'done'], { cwd: other });

    await assert.rejects(removeRemoteBranch(repo, target), /newer changes/);
    assert.equal(await remoteHas(origin, 'done'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('explains refusals in plain words', () => {
  assert.match(explainRemoteRefusal('remote: error: GH006: Protected branch update failed', { name: 'origin/x' }), /protects origin\/x/);
  assert.match(explainRemoteRefusal('fatal: could not read Username', { name: 'origin/x' }), /doesn't know who you are/);
  assert.match(explainRemoteRefusal('remote: Permission denied (403)', { name: 'origin/x' }), /permission/);
});

test('the project routes list, clear and bring back merged branches', async () => {
  const { dir, work, origin } = await setup();
  const { openProject } = await import('./project.js');
  const express = (await import('express')).default;
  const project = await openProject(work, { dataDir: path.join(dir, 'data'), syncSeconds: 0, prCheckSeconds: 0, log: { log() {}, error() {} } });
  const app = express();
  app.use(express.json());
  app.use('/', project.router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (url, body) => {
    const res = await fetch(`${base}${url}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return res.json();
  };
  try {
    const { merged } = await call('/state');
    assert.deepEqual(merged.local.map((b) => b.name).sort(), ['done', 'old']);
    assert.deepEqual(merged.remote.map((b) => b.name).sort(), ['origin/done', 'origin/old']);

    const res = await call('/branches/clear-merged', { local: ['done', 'wip'], remote: ['origin/done'] });
    assert.deepEqual(res.local, ['done']);
    assert.deepEqual(res.remote, ['origin/done']);
    assert.deepEqual(res.failed.map((f) => f.name), ['wip'], 'a branch with work not in main is never removed');
    assert.ok(await project.repo.branchExists('wip'));
    assert.equal(await project.repo.branchExists('done'), false);
    assert.equal(await remoteHas(origin, 'done'), false);

    const undo = await call('/branches/clear-merged/undo', { local: res.local, remote: res.remote });
    assert.deepEqual(undo.failed, []);
    assert.ok(await project.repo.branchExists('done'));
    assert.equal(await remoteHas(origin, 'done'), true);
  } finally {
    server.close();
    project.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
