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
import { githubCheckText, githubButtonInfo, githubCheckResult, describeSync, ago } from '../web/src/githubCheck.js';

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

test('for a project opened from a URL, "Check GitHub now" also gets the latest branches and says what it did', async () => {
  const { dir, other, bare } = await setup();
  let project;
  let server;
  try {
    project = await openProject(`file://${bare}`, {
      cloneDir: path.join(dir, 'clone'), dataDir: path.join(dir, 'data'), syncSeconds: 0, prCheckSeconds: 0, downloadSeconds: 0,
      log: { log() {}, error() {} },
    });
    // Something new on the shared copy after opening.
    await git(['checkout', '-q', '-b', 'later'], { cwd: other });
    await commit(other, 'l.txt', '1');
    await git(['push', '-q', bare, 'later'], { cwd: other });

    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const post = async (route) => (await fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    const answer = await post('/github/check');
    assert.ok(answer.download.summary.created.includes('later'), JSON.stringify(answer.download));
    assert.equal(answer.prsError, null);
    assert.equal(githubCheckResult(answer).text, 'Checked GitHub. From the remote: 1 new branch');
    assert.equal(await sha(path.join(dir, 'clone'), 'later'), await sha(other, 'later'));

    // "Get latest" on its own still works (used for shared copies that aren't on GitHub).
    assert.deepEqual((await post('/sync')).summary.created, []);

    // The shared copy can't be reached: the one button shows the error and says which part failed.
    await git(['remote', 'set-url', 'origin', path.join(dir, 'missing.git')], { cwd: path.join(dir, 'clone') });
    const failed = await post('/github/check');
    assert.ok(failed.download.error);
    assert.ok(githubCheckResult(failed).failed);
    const state = await (await fetch(`${base}/state`)).json();
    const info = githubButtonInfo(state.githubCheck, { remote: state.repo.remote });
    assert.ok(info.failed);
    assert.match(info.title, /Getting the latest branches failed/);
  } finally {
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the one "Check GitHub now" button combines the check and the latest branches in plain words', () => {
  const now = 10_000_000;
  const summary = { created: ['a'], updated: [], kept: [], skipped: [] };
  const remote = { url: 'https://github.com/x/y', lastSync: { at: now - 60_000, summary } };
  const ok = githubButtonInfo({ okAt: now - 60_000, error: null }, { remote }, now);
  assert.equal(ok.failed, false);
  assert.equal(ok.text, 'Last checked 1 min ago');
  assert.match(ok.title, /get the latest branches from https:\/\/github.com\/x\/y/);
  assert.match(ok.title, /From the remote: 1 new branch/);

  const prsFailed = githubButtonInfo({ okAt: now, error: null }, { remote, prsError: 'gh is not signed in' }, now);
  assert.ok(prsFailed.failed);
  assert.equal(prsFailed.text, "Couldn't check the PRs");
  assert.match(prsFailed.title, /Asking GitHub about the PRs failed: gh is not signed in/);
  assert.doesNotMatch(prsFailed.title, /Getting the latest branches failed/);

  const bothFailed = githubButtonInfo({ okAt: null, error: 'offline', errorAt: now }, { prsError: 'offline' }, now);
  assert.equal(bothFailed.text, "Couldn't reach GitHub");
  assert.match(bothFailed.title, /Getting the latest branches failed just now .*: offline/);
  assert.match(bothFailed.title, /Asking GitHub about the PRs failed/);

  assert.equal(githubCheckResult({ download: { changed: false } }).text, 'Nothing new on GitHub');
  assert.equal(githubCheckResult({ download: { changed: true } }).text, 'New changes from GitHub are in the picture');
  assert.equal(githubCheckResult({ download: { changed: false, summary: { created: [], updated: [], kept: [], skipped: [] } } }).text, 'Checked GitHub. Already up to date');
  const r = githubCheckResult({ download: { error: 'offline' }, prsError: 'no gh' });
  assert.ok(r.failed);
  assert.equal(r.text, "Checked GitHub, but couldn't get the latest branches (offline) and couldn't ask about the PRs (no gh)");
  assert.equal(describeSync({ created: [], updated: ['m'], kept: [], skipped: [] }), 'From the remote: 1 branch updated');
});
