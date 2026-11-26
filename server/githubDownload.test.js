// Run with: npm test
// Keeping GitHub's branches downloaded for a project opened from a folder (fetchRemoteBranches, and the
// background download and "Check GitHub now" in project.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { Repo } from './repo.js';
import { fetchRemoteBranches, hasOrigin } from './remote.js';
import { openProject } from './project.js';
import { githubCheckText, ago } from '../web/src/githubCheck.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}
const sha = async (cwd, ref) => (await git(['rev-parse', ref], { cwd })).stdout.trim();
const localRefs = async (cwd) => (await git(['for-each-ref', 'refs/heads', '--format=%(refname) %(objectname)'], { cwd })).stdout;

/**
 * A "GitHub" (bare repository), someone else's copy pushing to it, and the person's own folder cloned from it with
 * main behind GitHub, a branch ahead of GitHub, a branch only here, and an unsaved edit.
 */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-download-'));
  const bare = path.join(dir, 'origin.git');
  const other = path.join(dir, 'other');
  const work = path.join(dir, 'work');
  await git(['init', '-q', '--bare', '-b', 'main', bare]);
  await git(['init', '-q', '-b', 'main', other]);
  await commit(other, 'a.txt', '1');
  await git(['checkout', '-q', '-b', 'ahead'], { cwd: other });
  await commit(other, 'b.txt', '1');
  await git(['checkout', '-q', 'main'], { cwd: other });
  await git(['push', '-q', bare, 'main', 'ahead'], { cwd: other });
  await git(['clone', '-q', bare, work]);
  await git(['branch', '-q', 'ahead', 'origin/ahead'], { cwd: work });
  await git(['checkout', '-q', 'ahead'], { cwd: work });
  await commit(work, 'b.txt', 'mine'); // 'ahead' has a commit of its own here
  await git(['checkout', '-q', '-b', 'only-here'], { cwd: work });
  await commit(work, 'c.txt', 'mine');
  await git(['checkout', '-q', 'main'], { cwd: work });
  fs.writeFileSync(path.join(work, 'a.txt'), 'unsaved'); // an edit the person hasn't committed

  // Meanwhile on GitHub: main moves on (so main here is behind), a new branch appears (e.g. a PR's), one goes away.
  await commit(other, 'a.txt', '2');
  await git(['checkout', '-q', '-b', 'from-github'], { cwd: other });
  await commit(other, 'g.txt', '1');
  await git(['push', '-q', bare, 'main', 'from-github'], { cwd: other });
  await git(['push', '-q', bare, '--delete', 'ahead'], { cwd: other });
  return { dir, bare, other, work };
}

test('downloads branches made on GitHub without touching branches or the folder here', async () => {
  const { dir, other, work } = await setup();
  try {
    const repo = new Repo(work);
    assert.ok(!(await repo.remoteBranches()).some((r) => r.name === 'origin/from-github'));
    const before = await localRefs(work);
    const head = await sha(work, 'HEAD');

    const result = await fetchRemoteBranches(work);
    assert.deepEqual(result.added, ['from-github']);
    assert.deepEqual(result.removed, ['ahead']);
    assert.ok(result.changed.includes('main'));

    const remote = await repo.remoteBranches();
    const fromGithub = remote.find((r) => r.name === 'origin/from-github');
    assert.equal(fromGithub?.sha, await sha(other, 'from-github'));
    assert.equal(remote.find((r) => r.name === 'origin/main')?.sha, await sha(other, 'main'));
    assert.ok(!remote.some((r) => r.name === 'origin/ahead'), 'branches removed on GitHub are cleared from origin/…');

    // Local branches (behind, ahead, only here) and the folder are exactly as they were; no new local branch.
    assert.equal(await localRefs(work), before);
    assert.equal(await sha(work, 'HEAD'), head);
    assert.equal(fs.readFileSync(path.join(work, 'a.txt'), 'utf8'), 'unsaved');
    assert.equal((await git(['status', '--porcelain'], { cwd: work })).stdout.trim(), 'M a.txt');

    // Nothing new: nothing changed.
    assert.deepEqual((await fetchRemoteBranches(work)).changed, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('borrows the GitHub sign-in when a plain download is refused, and fails with a clean message', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-download-'));
  try {
    await git(['init', '-q', '-b', 'main', dir]);
    const calls = [];
    const run = async (args) => {
      calls.push(args);
      return { code: 128, stdout: '', stderr: "fatal: could not read Username for 'https://u:secret@github.com': terminal prompts disabled" };
    };
    await assert.rejects(fetchRemoteBranches(dir, { run }), (err) => !err.message.includes('secret'));
    assert.equal(calls.length, 2);
    assert.ok(calls[1].some((a) => /gh(\S*)? auth git-credential/.test(a)), 'second try uses the GitHub CLI sign-in');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a folder project downloads in the background, and being offline is quiet', async () => {
  const { dir, other, work } = await setup();
  let project;
  let server;
  try {
    const errors = [];
    project = await openProject(work, {
      dataDir: path.join(dir, 'data'), syncSeconds: 0, prCheckSeconds: 0, downloadSeconds: 0,
      log: { log() {}, error: (e) => errors.push(e) },
    });
    const graphs = [];
    project.addClient({ readyState: 1, send: (d) => graphs.push(JSON.parse(d)), on() {}, close() {} });
    assert.ok(await hasOrigin(work));

    // The download at opening runs in the background; asking again shares or repeats it.
    const r = await project.downloadFromGithub();
    assert.ok(!r.error, r.error);
    const remote = await project.repo.remoteBranches();
    assert.equal(remote.find((x) => x.name === 'origin/from-github')?.sha, await sha(other, 'from-github'));
    assert.ok(graphs.some((m) => m.type === 'graph'), 'the picture is told to redraw');
    assert.ok(!(await localRefs(work)).includes('refs/heads/from-github'));

    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}/api`;
    let state = await (await fetch(`${base}/state`)).json();
    assert.ok(state.githubCheck.okAt > 0);
    assert.equal(state.githubCheck.error, null);

    // Offline: GitHub can't be reached. Nothing throws; the failure is remembered for the page.
    await git(['remote', 'set-url', 'origin', path.join(dir, 'missing.git')], { cwd: work });
    const offline = await project.downloadFromGithub();
    assert.ok(offline.error);
    const res = await fetch(`${base}/github/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 200);
    state = await (await fetch(`${base}/state`)).json();
    assert.ok(state.githubCheck.error);
    assert.equal(githubCheckText(state.githubCheck).text, "Couldn't reach GitHub");
    assert.deepEqual(errors, []);
  } finally {
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('says when GitHub was last checked, in plain words', () => {
  const now = 10_000_000;
  assert.equal(ago(now - 5_000, now), 'just now');
  assert.equal(ago(now - 3 * 60_000, now), '3 min ago');
  assert.equal(ago(now - 2 * 3600_000, now), '2 hours ago');
  assert.equal(githubCheckText(null).text, '');
  assert.equal(githubCheckText({ okAt: null, error: null, checking: true }, now).text, 'Checking…');
  assert.equal(githubCheckText({ okAt: now - 3 * 60_000, error: null }, now).text, 'Last checked 3 min ago');
  const failed = githubCheckText({ okAt: now - 600_000, error: 'offline', errorAt: now - 60_000 }, now);
  assert.equal(failed.text, "Couldn't reach GitHub");
  assert.ok(failed.failed);
  // A success after the failure wins.
  assert.equal(githubCheckText({ okAt: now, error: 'offline', errorAt: now - 60_000 }, now).text, 'Last checked just now');
});
