// Run with: npm test — "Bring in GitHub's changes": when a branch here and its copy on the shared remote have both
// changed, one button downloads the copy, tries joining the two without changing anything, and merges it in only
// when nothing clashes. Clashes, a busy branch and unsaved changes leave everything as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { explainRefusal, sendBranch } from './publish.js';
import { bothChangedRemote, newerRemoteCopy } from '../web/src/layout.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
// The joining step is made by the app's own git calls: give them a name and email (a fresh copy may have none).
Object.assign(process.env, { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' });
const sha = async (cwd, ref) => (await git(['rev-parse', ref], { cwd })).stdout.trim();
const commit = async (cwd, file, text) => {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `change ${file}`], { cwd });
};
const ancestor = async (cwd, a, b) => (await git(['merge-base', '--is-ancestor', a, b], { cwd, allowFail: true })).code === 0;

/**
 * A shared copy (`origin`) and the project here (`work`) on `main`, plus another copy (`other`). `other` sends a
 * change of main to the shared copy that has not been downloaded here; `work` makes a change of its own on main. With
 * `clash`, both change the same line of `a.txt`; otherwise each changes a different file. `work` may be left on
 * another branch (`here`), so main isn't open in the project folder.
 */
async function setup({ clash = false, here = 'main' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-bringin-'));
  const origin = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  const other = path.join(dir, 'other');
  await git(['init', '-q', '--bare', '-b', 'main', origin]);
  await git(['clone', '-q', origin, work]);
  await git(['checkout', '-q', '-b', 'main'], { cwd: work });
  await commit(work, 'a.txt', 'a\n');
  await git(['push', '-q', 'origin', 'main'], { cwd: work });
  await git(['clone', '-q', origin, other]);
  await commit(other, clash ? 'a.txt' : 'theirs.txt', 'from the other copy\n');
  await commit(other, 'theirs-2.txt', 'and another\n');
  await git(['push', '-q', 'origin', 'main'], { cwd: other });
  await commit(work, clash ? 'a.txt' : 'ours.txt', 'made here\n');
  if (here !== 'main') await git(['checkout', '-q', '-b', here], { cwd: work });
  return { dir, origin, work, other };
}

async function serve(work, dir) {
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
    return { status: res.status, ...(await res.json()) };
  };
  return { project, call, close: () => { server.close(); project.close(); } };
}

const cleanUp = (close, dir) => {
  close();
  fs.rmSync(dir, { recursive: true, force: true });
};

test('both changed, no clash: the newest copy is downloaded and merged in, and main then has both sides', async () => {
  const { dir, work } = await setup({ here: 'elsewhere' });
  const { call, close } = await serve(work, dir);
  try {
    const ours = await sha(work, 'refs/heads/main');
    const res = await call('/branches/bring-in-remote', { branch: 'main' });
    assert.equal(res.status, 200, res.error);
    assert.equal(res.result, 'merged');
    assert.equal(res.brought, 2, 'both of the other copy\'s changes, which had not been downloaded yet');
    assert.equal(res.message, 'Brought in 2 changes from the shared copy. Nothing clashed.');
    assert.doesNotMatch(res.message, /fast-forward|rebase|merge-tree/i, 'plain words');
    assert.equal(res.isDefault, true, 'the page offers "Send main" afterwards');
    assert.equal(res.before, ours);
    const now = await sha(work, 'refs/heads/main');
    assert.equal(res.after, now);
    // Both sides are in main now, and nothing was rewritten: main still has its own step and GitHub's.
    assert.ok(await ancestor(work, ours, now), 'the change made here is kept');
    assert.ok(await ancestor(work, 'refs/remotes/origin/main', now), "GitHub's newest changes are in");
    const files = (await git(['ls-tree', '--name-only', 'main'], { cwd: work })).stdout.split('\n');
    for (const f of ['a.txt', 'ours.txt', 'theirs.txt', 'theirs-2.txt']) assert.ok(files.includes(f), `${f} is in main`);
    // Nothing was sent: GitHub's main is as the other copy left it.
    const { remoteVsLocal } = await call('/state');
    assert.deepEqual(remoteVsLocal['origin/main'], { local: 'main', ahead: 0, behind: 2 }, 'main here is now only ahead (its change and the joining step)');
    // Sending is a separate press, and now works without overwriting anything.
    const sent = await call('/send-main', {});
    assert.equal(sent.status, 200, sent.error);
    assert.equal(await sha(work, 'refs/remotes/origin/main'), now);
  } finally {
    cleanUp(close, dir);
  }
});

test('the merge in the project folder brings the files along too', async () => {
  const { dir, work } = await setup();
  const { call, close } = await serve(work, dir);
  try {
    const res = await call('/branches/bring-in-remote', { branch: 'main' });
    assert.equal(res.status, 200, res.error);
    assert.equal(res.result, 'merged');
    assert.equal(await sha(work, 'HEAD'), res.after);
    assert.ok(fs.existsSync(path.join(work, 'theirs.txt')), "GitHub's files are in the folder");
    assert.ok(fs.existsSync(path.join(work, 'ours.txt')), 'and the ones made here stay');
    assert.equal((await git(['status', '--porcelain'], { cwd: work })).stdout.trim(), '', 'nothing left half done');
  } finally {
    cleanUp(close, dir);
  }
});

test('when the two would clash, nothing changes and the clashing files are reported', async () => {
  const { dir, work } = await setup({ clash: true });
  const { call, close } = await serve(work, dir);
  try {
    const before = await sha(work, 'refs/heads/main');
    const res = await call('/branches/bring-in-remote', { branch: 'main' });
    assert.equal(res.status, 200, res.error);
    assert.equal(res.result, 'clash');
    assert.deepEqual(res.files, ['a.txt']);
    assert.equal(res.source, 'origin/main', 'the page opens "These branches clash" for GitHub\'s copy into main');
    assert.equal(res.target, 'main');
    assert.equal(await sha(work, 'refs/heads/main'), before, 'main is untouched');
    assert.equal(fs.readFileSync(path.join(work, 'a.txt'), 'utf8'), 'made here\n', 'the folder too');
    assert.equal((await git(['status', '--porcelain'], { cwd: work })).stdout.trim(), '', 'no half-done merge left behind');
    // It was downloaded first, so the picture shows what it clashes with.
    assert.ok(!(await ancestor(work, 'refs/remotes/origin/main', before)), "GitHub's newest copy is known here now");
  } finally {
    cleanUp(close, dir);
  }
});

test('a branch Claude is busy with is refused and left as it is', async () => {
  const { dir, work } = await setup({ here: 'elsewhere' });
  const { project, call, close } = await serve(work, dir);
  try {
    const before = await sha(work, 'refs/heads/main');
    const real = project.jobs.isRunning.bind(project.jobs);
    project.jobs.isRunning = (b) => b === 'main' || real(b);
    const res = await call('/branches/bring-in-remote', { branch: 'main' });
    assert.equal(res.status, 400);
    assert.match(res.error, /Claude is still working on 'main'\. Wait for it to finish first\./);
    assert.equal(await sha(work, 'refs/heads/main'), before);
  } finally {
    cleanUp(close, dir);
  }
});

test('a branch open with unsaved changes is refused, and the edits are untouched', async () => {
  const { dir, work } = await setup();
  fs.writeFileSync(path.join(work, 'a.txt'), 'edited, not saved\n');
  const { call, close } = await serve(work, dir);
  try {
    const before = await sha(work, 'refs/heads/main');
    const res = await call('/branches/bring-in-remote', { branch: 'main' });
    assert.equal(res.status, 400);
    assert.match(res.error, /open in your project folder with changes that haven't been saved/);
    assert.equal(await sha(work, 'refs/heads/main'), before);
    assert.equal(fs.readFileSync(path.join(work, 'a.txt'), 'utf8'), 'edited, not saved\n', 'the edits are untouched');
  } finally {
    cleanUp(close, dir);
  }
});

test('an unknown branch, and one that already has everything, are refused', async () => {
  const { dir, work } = await setup({ here: 'elsewhere' });
  const { call, close } = await serve(work, dir);
  try {
    const none = await call('/branches/bring-in-remote', { branch: 'nope' });
    assert.equal(none.status, 400);
    assert.match(none.error, /no branch called 'nope'/);
    assert.equal((await call('/branches/bring-in-remote', { branch: 'main' })).status, 200);
    const again = await call('/branches/bring-in-remote', { branch: 'main' });
    assert.equal(again.status, 400);
    assert.match(again.error, /already has everything/);
  } finally {
    cleanUp(close, dir);
  }
});

test('when only the shared copy has changed, the branch simply takes its newest version', async () => {
  const { dir, work } = await setup({ here: 'elsewhere' });
  await git(['update-ref', 'refs/heads/main', 'main~1'], { cwd: work }); // take the change made here away again
  const { call, close } = await serve(work, dir);
  try {
    const res = await call('/branches/bring-in-remote', { branch: 'main' });
    assert.equal(res.status, 200, res.error);
    assert.equal(res.result, 'moved');
    assert.equal(await sha(work, 'refs/heads/main'), await sha(work, 'refs/remotes/origin/main'), 'no joining step: one line again');
  } finally {
    cleanUp(close, dir);
  }
});

test('when sending is refused because GitHub has newer changes, the advice points to the new button', async () => {
  const advice = explainRefusal('! [rejected] main -> main (fetch first)\nerror: failed to push some refs', { branch: 'main', label: 'GitHub' });
  assert.match(advice, /press "Bring in GitHub's changes" in main's panel/);
  assert.doesNotMatch(advice, /fast-forward|rebase|merge-tree/i);

  // For real: the push is refused, and the message says the same.
  const { dir, work } = await setup({ here: 'elsewhere' });
  try {
    const repo = { run: (args, opts = {}) => git(args, { cwd: work, allowFail: true, ...opts }) };
    await assert.rejects(sendBranch(repo, 'main'), /press "Bring in the shared copy's changes" in main's panel/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the panels offer the button only when the branch here and its copy there have both changed', () => {
  const remoteVsLocal = {
    'origin/main': { local: 'main', ahead: 2, behind: 1 }, // both changed
    'origin/pr': { local: 'pr', ahead: 1, behind: 0 }, // only GitHub changed: "Get the newest version" instead
    'origin/mine': { local: 'mine', ahead: 0, behind: 3 }, // only here changed: nothing to bring in
    'origin/same': { local: 'same', ahead: 0, behind: 0 },
    'origin/away': { local: null, ahead: 0, behind: 0 },
  };
  assert.equal(bothChangedRemote('main', remoteVsLocal), 'origin/main');
  assert.equal(newerRemoteCopy('main', remoteVsLocal), null, 'and not "Get the newest version"');
  for (const b of ['pr', 'mine', 'same', 'away', 'nope', null]) assert.equal(bothChangedRemote(b, remoteVsLocal), null, String(b));
  assert.equal(newerRemoteCopy('pr', remoteVsLocal), 'origin/pr');
});
