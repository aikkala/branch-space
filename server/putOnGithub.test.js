// "Put it on GitHub…" in the project menu: a project kept on this computer only is put on GitHub later, with the
// same step as the start screen. The routes end to end, with a stand-in for the GitHub command-line tool whose
// "repositories" are bare repos in a temporary folder (never the real GitHub). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { checkGithubName, githubNameFor } from './newProject.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const out = async (cwd, args) => (await git(args, { cwd })).stdout.trim();

test('the suggested GitHub name is the folder name with odd characters as dashes', () => {
  assert.equal(githubNameFor('my-app'), 'my-app');
  assert.equal(githubNameFor('My Holiday Photos'), 'My-Holiday-Photos');
  assert.equal(githubNameFor('  ünï code! '), 'n-code');
  assert.equal(githubNameFor('!!!'), 'my-project');
});

test('a GitHub name with spaces or slashes is refused plainly', () => {
  assert.equal(checkGithubName(' tidy.name_1 '), 'tidy.name_1');
  assert.throws(() => checkGithubName(''), /Choose a name/);
  assert.throws(() => checkGithubName('two words'), /without spaces/);
  assert.throws(() => checkGithubName('a/b'), /only have letters/);
  assert.throws(() => checkGithubName('..'), /only have letters/);
});

async function setup(dir, { signedIn = true } = {}) {
  const hub = path.join(dir, 'hub');
  fs.mkdirSync(hub);
  const ghLog = path.join(dir, 'gh.log');
  const fakeGh = path.join(dir, 'fake-gh.sh');
  // auth status: signed in or not. repo create NAME FLAG --source DIR --remote origin [--push]: a bare repo in the
  // hub, connected as origin; "taken" already exists on the account.
  fs.writeFileSync(fakeGh, `#!/bin/sh
echo "$*" >> "${ghLog}"
if [ "$1 $2" = "auth status" ]; then
  ${signedIn ? 'echo "Logged in to github.com account someone" >&2; exit 0' : 'echo "You are not logged into any GitHub hosts. To log in, run: gh auth login" >&2; exit 1'}
fi
if [ "$1 $2" = "repo create" ]; then
  if [ "$3" = "taken" ]; then echo "GraphQL: Name already exists on this account (createRepository)" >&2; exit 1; fi
  git init -q --bare "${hub}/$3.git" && git -C "$6" remote add origin "${hub}/$3.git" || exit 1
  echo "https://github.com/someone/$3"; exit 0
fi
if [ "$1 $2" = "api user" ]; then echo someone; exit 0; fi
echo '[]'
`, { mode: 0o755 });
  process.env.GH_BIN = fakeGh;
  process.env.CLAUDE_BIN = '/bin/false';
  return { hub, ghLog };
}

async function makeRepo(dir) {
  fs.mkdirSync(dir);
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
  await git(['add', '.'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: dir });
  // The folder has another branch open: it is main that goes to GitHub all the same.
  await git(['checkout', '-q', '-b', 'side'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'b.txt'), 'side\n');
  await git(['add', '.'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'side work'], { cwd: dir });
}

async function serve(project) {
  const app = express();
  app.use(express.json());
  app.use('/api', project.router);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const call = async (url, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {});
    return { status: res.status, data: await res.json() };
  };
  return { server, call };
}

const opts = (dir) => ({ dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0, downloadSeconds: 0 });

test('a project only on this computer can be put on GitHub from its page, sending its main line', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-put-on-github-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const { hub, ghLog } = await setup(dir);
    const folder = path.join(dir, 'My Notes');
    await makeRepo(folder);
    project = await openProject(folder, opts(dir));
    let call;
    ({ server, call } = await serve(project));

    // The page offers it: the project has no shared copy.
    let state = (await call('/state')).data;
    assert.equal(state.repo.onlyHere, true);
    assert.equal(state.repo.github, null);

    // Ready, with the folder's name made fit for GitHub.
    const ready = await call('/github/put-on');
    assert.equal(ready.status, 200, ready.data.error);
    assert.deepEqual(ready.data, { ready: true, name: 'My-Notes', login: 'someone' });

    // A name GitHub would refuse is caught first; one already taken is said plainly, and nothing is connected.
    assert.match((await call('/github/put-on', { name: 'My Notes' })).data.error, /without spaces/);
    const taken = await call('/github/put-on', { name: 'taken', visibility: 'public' });
    assert.equal(taken.status, 400);
    assert.match(taken.data.error, /wasn't put on GitHub: You already have a project called taken on GitHub/);
    assert.equal((await call('/state')).data.repo.onlyHere, true);

    // Done: private by default, connected, and main (not the open branch) is on GitHub.
    const done = await call('/github/put-on', { name: 'my-notes' });
    assert.equal(done.status, 200, done.data.error);
    assert.deepEqual(done.data, { ok: true, url: 'https://github.com/someone/my-notes', visibility: 'private', branch: 'main', note: null });
    assert.match(fs.readFileSync(ghLog, 'utf8'), /repo create my-notes --private --source .*My Notes --remote origin\n/);
    const bare = path.join(hub, 'my-notes.git');
    assert.equal(await out(bare, ['rev-parse', 'refs/heads/main']), await out(folder, ['rev-parse', 'main']));
    assert.equal((await git(['rev-parse', '--verify', '-q', 'refs/heads/side'], { cwd: bare, allowFail: true })).code !== 0, true);
    assert.equal(await out(folder, ['config', 'branch.main.remote']), 'origin');
    assert.equal(await out(folder, ['rev-parse', '--abbrev-ref', 'HEAD']), 'side', "the person's open branch is left as it was");

    // From now on the menu no longer offers it, and asking again is refused.
    state = (await call('/state')).data;
    assert.equal(state.repo.onlyHere, false);
    const again = await call('/github/put-on', { name: 'other' });
    assert.equal(again.status, 400);
    assert.match(again.data.error, /connected to a shared copy already/);
  } finally {
    server?.close();
    project?.close();
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without a GitHub sign-in the page is told how to sign in', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-put-on-github-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    await setup(dir, { signedIn: false });
    const folder = path.join(dir, 'notes');
    await makeRepo(folder);
    project = await openProject(folder, opts(dir));
    let call;
    ({ server, call } = await serve(project));
    const { data } = await call('/github/put-on');
    assert.equal(data.ready, false);
    assert.equal(data.name, 'notes');
    assert.match(data.help, /aren't signed in to GitHub.*gh auth login/s);
  } finally {
    server?.close();
    project?.close();
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
