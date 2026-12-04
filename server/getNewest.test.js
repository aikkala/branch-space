// Run with: npm test — "Get the newest version from GitHub": a branch here that is only behind its copy on the
// shared remote takes that copy's newest changes, and is never merged or moved when that could lose anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const sha = async (cwd, ref) => (await git(['rev-parse', ref], { cwd })).stdout.trim();
const commit = async (cwd, file, text) => {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `change ${file}`], { cwd });
};

/**
 * A shared copy (`origin`), the project here (`work`) with branches `pr` and `div`, and another copy (`other`) that
 * sends a newer change to both. `div` here also gets a change of its own, so it has diverged; `pr` is only behind.
 */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-newest-'));
  const origin = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  const other = path.join(dir, 'other');
  await git(['init', '-q', '--bare', '-b', 'main', origin]);
  await git(['clone', '-q', origin, work]);
  await git(['checkout', '-q', '-b', 'main'], { cwd: work });
  await commit(work, 'a.txt', 'a');
  await git(['branch', 'pr'], { cwd: work });
  await git(['branch', 'div'], { cwd: work });
  await git(['push', '-q', 'origin', 'main', 'pr', 'div'], { cwd: work });
  await git(['clone', '-q', origin, other]);
  for (const b of ['pr', 'div']) {
    await git(['checkout', '-q', b], { cwd: other });
    await commit(other, `${b}-fix.txt`, 'fixed elsewhere');
  }
  await git(['push', '-q', 'origin', 'pr', 'div'], { cwd: other });
  await git(['checkout', '-q', 'div'], { cwd: work });
  await commit(work, 'div-own.txt', 'only here');
  await git(['checkout', '-q', 'main'], { cwd: work });
  await git(['fetch', '-q', 'origin'], { cwd: work });
  return { dir, origin, work };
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

test('the page is told which branches here are only behind, ahead of or both changed from their copy on the remote', async () => {
  const { dir, work } = await setup();
  const { call, close } = await serve(work, dir);
  try {
    const { remoteVsLocal } = await call('/state');
    assert.deepEqual(remoteVsLocal['origin/pr'], { local: 'pr', ahead: 1, behind: 0 }, 'pr is only behind');
    assert.deepEqual(remoteVsLocal['origin/div'], { local: 'div', ahead: 1, behind: 1 }, 'div has changed on both sides');
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch that is only behind takes the newest version from the remote, and then matches it', async () => {
  const { dir, work } = await setup();
  const { call, close } = await serve(work, dir);
  try {
    const res = await call('/branches/get-newest', { branch: 'pr' });
    assert.equal(res.status, 200, res.error);
    assert.equal(res.result, 'moved');
    assert.equal(await sha(work, 'refs/heads/pr'), await sha(work, 'refs/remotes/origin/pr'));
    const { remoteVsLocal } = await call('/state');
    assert.deepEqual(remoteVsLocal['origin/pr'], { local: 'pr', ahead: 0, behind: 0 }, 'one line again');
    // Asking again says it is already up to date.
    const again = await call('/branches/get-newest', { branch: 'pr' });
    assert.equal(again.status, 400);
    assert.match(again.error, /already the same/);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the branch's PR record then knows nothing is waiting to be sent", async () => {
  const { dir, work } = await setup();
  const old = await sha(work, 'refs/heads/pr');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'prs.json'), JSON.stringify({
    pr: { number: 16, base: 'main', state: 'open', remote: 'origin', headSha: old, mergeable: 'CONFLICTING', mergeableSha: old },
  }));
  const { call, close } = await serve(work, dir);
  try {
    assert.equal((await call('/branches/get-newest', { branch: 'pr' })).status, 200);
    const { prs } = await call('/state');
    assert.equal(prs.pr.headSha, await sha(work, 'refs/remotes/origin/pr'));
    assert.equal(prs.pr.mergeableSha, old, "GitHub's old answer stays tied to the old version");
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch with changes of its own is never merged or moved', async () => {
  const { dir, work } = await setup();
  const { call, close } = await serve(work, dir);
  try {
    const before = await sha(work, 'refs/heads/div');
    const res = await call('/branches/get-newest', { branch: 'div' });
    assert.equal(res.status, 400);
    assert.match(res.error, /changes of its own/);
    assert.doesNotMatch(res.error, /fast-forward|rebase|merge|commit/i, 'plain words');
    assert.equal(await sha(work, 'refs/heads/div'), before);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch open in a folder with unsaved changes is refused and left as it is', async () => {
  const { dir, work } = await setup();
  await git(['checkout', '-q', 'pr'], { cwd: work });
  fs.writeFileSync(path.join(work, 'a.txt'), 'edited, not saved');
  const { call, close } = await serve(work, dir);
  try {
    const before = await sha(work, 'refs/heads/pr');
    const res = await call('/branches/get-newest', { branch: 'pr' });
    assert.equal(res.status, 400);
    assert.match(res.error, /open in your project folder with changes that haven't been saved/);
    assert.equal(await sha(work, 'refs/heads/pr'), before);
    assert.equal(fs.readFileSync(path.join(work, 'a.txt'), 'utf8'), 'edited, not saved', 'the edits are untouched');

    // Once the edits are put aside, the folder moves along with the branch.
    await git(['checkout', '-q', '--', 'a.txt'], { cwd: work });
    const ok = await call('/branches/get-newest', { branch: 'pr' });
    assert.equal(ok.status, 200, ok.error);
    assert.equal(await sha(work, 'HEAD'), await sha(work, 'refs/remotes/origin/pr'));
    assert.ok(fs.existsSync(path.join(work, 'pr-fix.txt')), 'the folder has the newest files');
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown branch is refused', async () => {
  const { dir, work } = await setup();
  const { call, close } = await serve(work, dir);
  try {
    const res = await call('/branches/get-newest', { branch: 'nope' });
    assert.equal(res.status, 400);
    assert.match(res.error, /no branch called 'nope'/);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
