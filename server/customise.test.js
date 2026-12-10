// "Customise Branch Space": run with npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { currentCustomisation, describeApp, startCustomisation } from './customise.js';
import { launcherRouter } from './launcher.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const OFFICIAL = 'https://example.com/official/branch-space.git';

const out = async (cwd, args) => (await git(args, { cwd })).stdout.trim();

async function commit(dir, file, text, message) {
  fs.writeFileSync(path.join(dir, file), text);
  await git(['add', file], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', message], { cwd: dir });
  return out(dir, ['rev-parse', 'HEAD']);
}

/** An "installed copy": a clone of an "official" repository, as `git clone` + scripts/install.sh leave it. */
async function setup() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-customise-')));
  const official = path.join(tmp, 'official');
  fs.mkdirSync(official);
  await git(['init', '-q', '-b', 'main'], { cwd: official });
  const first = await commit(official, 'app.js', 'one', 'first');
  const stateDir = path.join(tmp, 'state');
  const appDir = path.join(stateDir, 'app');
  await git(['clone', '-q', official, appDir]);
  // The address the installed copy knows the official repository by.
  await git(['remote', 'set-url', 'origin', OFFICIAL], { cwd: appDir });
  return { tmp, official, first, stateDir, appDir };
}

test('makes a separate copy of the running version, pointed at the official repository, and remembers it', async () => {
  const { tmp, first, stateDir, appDir } = await setup();
  try {
    // The installed copy has moved on on disk (e.g. `branch-space --update`), but the app still runs `first`.
    await commit(appDir, 'app.js', 'two', 'second');
    const appHead = await out(appDir, ['rev-parse', 'HEAD']);
    assert.equal(currentCustomisation({ stateDir }), null);

    const { customisation, created } = await startCustomisation(appDir, { stateDir, version: first });
    assert.equal(created, true);
    assert.equal(customisation.path, path.join(stateDir, 'my-branch-space'));
    assert.notEqual(customisation.path, appDir);
    assert.equal(customisation.name, 'my-branch-space');
    assert.equal(customisation.fromVersion, first);

    const copy = customisation.path;
    assert.equal(await out(copy, ['symbolic-ref', '--short', 'HEAD']), 'main');
    assert.equal(await out(copy, ['rev-parse', 'HEAD']), first);
    assert.equal(fs.readFileSync(path.join(copy, 'app.js'), 'utf8'), 'one');
    // Nothing is ever sent into the installed copy: origin is the official repository.
    assert.equal(await out(copy, ['remote', 'get-url', 'origin']), OFFICIAL);
    assert.equal(await out(copy, ['rev-parse', 'origin/main']), first);
    assert.equal(await out(copy, ['rev-parse', '--abbrev-ref', 'main@{upstream}']), 'origin/main');

    // The installed copy was left alone.
    assert.equal(await out(appDir, ['rev-parse', 'HEAD']), appHead);
    assert.equal(await out(appDir, ['status', '--porcelain']), '');

    // Pressing the button again reopens the same copy.
    const again = await startCustomisation(appDir, { stateDir, version: first });
    assert.equal(again.created, false);
    assert.equal(again.customisation.path, copy);
    assert.equal(currentCustomisation({ stateDir }).path, copy);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('starts a new copy (in a new folder) when the old one was removed or the folder is taken', async () => {
  const { tmp, stateDir, appDir } = await setup();
  try {
    const { customisation } = await startCustomisation(appDir, { stateDir });
    fs.rmSync(customisation.path, { recursive: true, force: true });
    assert.equal(currentCustomisation({ stateDir }), null);

    fs.mkdirSync(path.join(stateDir, 'my-branch-space'));
    fs.writeFileSync(path.join(stateDir, 'my-branch-space', 'something.txt'), 'not ours');
    const next = await startCustomisation(appDir, { stateDir });
    assert.equal(next.created, true);
    assert.equal(next.customisation.path, path.join(stateDir, 'my-branch-space-2'));
    assert.equal(fs.readFileSync(path.join(stateDir, 'my-branch-space', 'something.txt'), 'utf8'), 'not ours');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('works from a pinned copy that is not on a branch (npm run self-host)', async () => {
  const { tmp, first, stateDir, appDir } = await setup();
  try {
    const runner = path.join(tmp, 'runner');
    await git(['worktree', 'add', '-q', '--detach', runner, 'main'], { cwd: appDir });
    assert.equal((await describeApp(runner)).branch, null);
    const { customisation } = await startCustomisation(runner, { stateDir, fallbackBranch: 'main' });
    assert.equal(await out(customisation.path, ['symbolic-ref', '--short', 'HEAD']), 'main');
    assert.equal(await out(customisation.path, ['rev-parse', 'HEAD']), first);
    assert.equal(await out(customisation.path, ['remote', 'get-url', 'origin']), OFFICIAL);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('downloads the official repository when the installed copy is not a git project', async () => {
  const { tmp, official, first, stateDir } = await setup();
  try {
    const plain = path.join(tmp, 'plain-install');
    fs.mkdirSync(plain);
    const { customisation } = await startCustomisation(plain, { stateDir, officialUrl: official });
    assert.equal(await out(customisation.path, ['rev-parse', 'HEAD']), first);
    assert.equal(await out(customisation.path, ['remote', 'get-url', 'origin']), official);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the start screen says whether a customisation is in progress, and the button opens it', async () => {
  const { tmp, first, stateDir, appDir } = await setup();
  const opened = [];
  const app = express();
  app.use(express.json());
  app.use('/api/launcher', launcherRouter({
    openFolder: async (folder) => {
      opened.push(folder);
      return { id: 'copy-id', name: path.basename(folder) };
    },
    openProjects: () => opened.map((p) => ({ id: 'copy-id', path: p, name: path.basename(p) })),
    customise: { appDir, version: first, fallbackBranch: 'main', stateDir },
  }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/launcher`;
  const call = async (url, body) => {
    const res = await fetch(base + url, body === undefined ? undefined : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    assert.deepEqual((await call('/customise')).data.customisation, { inProgress: false });

    const first_ = await call('/customise', {});
    assert.equal(first_.status, 200);
    assert.equal(first_.data.created, true);
    assert.deepEqual(first_.data.opened, { id: 'copy-id', name: 'my-branch-space' });
    assert.deepEqual(opened, [path.join(stateDir, 'my-branch-space')]);

    const info = (await call('/customise')).data.customisation;
    assert.equal(info.inProgress, true);
    assert.equal(info.path, path.join(stateDir, 'my-branch-space'));
    assert.equal(info.openId, 'copy-id');

    const second = await call('/customise', {});
    assert.equal(second.data.created, false);
    assert.equal(second.data.path, path.join(stateDir, 'my-branch-space'));
    assert.equal(fs.readdirSync(stateDir).filter((n) => n.startsWith('my-branch-space')).length, 1);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a test copy offers no "Customise Branch Space", and refuses to make a customised copy', async () => {
  const { tmp, first, stateDir, appDir } = await setup();
  const opened = [];
  const app = express();
  app.use(express.json());
  app.use('/api/launcher', launcherRouter({
    openFolder: async (folder) => {
      opened.push(folder);
      return { id: 'copy-id', name: path.basename(folder) };
    },
    customise: { appDir, version: first, fallbackBranch: 'main', stateDir },
    testCopy: { home: stateDir },
  }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url = `http://127.0.0.1:${server.address().port}/api/launcher/customise`;
  try {
    // null: the start screen shows no card, and the project menu no item.
    assert.deepEqual(await (await fetch(url)).json(), { customisation: null });

    for (const body of [{}, { fresh: true }]) {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /Only available in your main Branch Space/);
    }
    assert.deepEqual(opened, []);
    assert.equal(fs.existsSync(path.join(stateDir, 'my-branch-space')), false);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
