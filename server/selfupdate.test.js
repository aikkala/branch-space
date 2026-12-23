// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { checkCopy, noteDefaultUpdateChoice, readUpdateChoice, saveUpdateChoice, updateInstalledCopy, versionText } from './selfupdate.js';
import { checkForUpdate, fetchUpdates, installedSource, readReopenFile, startedVersion, writeReopenFile } from './update.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
// Stands in for scripts/install.sh: fails when the version says "broken", and records each install.
const INSTALL = ['bash', ['-c', 'echo "$(cat version.txt)" >> ../installs.log; ! grep -q broken version.txt']];
const quiet = { install: INSTALL, stdio: 'ignore', log: () => {} };

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

/** "GitHub" (a bare repository), a working copy to push new versions from, and the installed copy. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-selfupdate-'));
  const github = path.join(dir, 'github.git');
  const dev = path.join(dir, 'dev');
  const app = path.join(dir, 'app');
  await git(['init', '-q', '--bare', '-b', 'main', github]);
  await git(['clone', '-q', github, dev]);
  await git(['checkout', '-q', '-b', 'main'], { cwd: dev });
  await commit(dev, 'version.txt', 'v1');
  await git(['push', '-q', 'origin', 'main'], { cwd: dev });
  await git(['clone', '-q', github, app]);
  const publish = async (text) => {
    await commit(dev, 'version.txt', text);
    await git(['push', '-q', 'origin', 'main'], { cwd: dev });
  };
  const version = () => fs.readFileSync(path.join(app, 'version.txt'), 'utf8');
  const installs = () => fs.readFileSync(path.join(dir, 'installs.log'), 'utf8').trim().split('\n');
  return { dir, dev, app, publish, version, installs, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the installed copy sees when GitHub has a newer version', async () => {
  const s = await setup();
  try {
    const source = await installedSource(s.app);
    assert.deepEqual(source, { branch: 'main', remote: 'origin' });
    assert.equal((await checkForUpdate(s.app, 'main', { remote: 'origin' })).available, false);

    await s.publish('v2');
    // Not known until it has asked GitHub.
    assert.equal((await checkForUpdate(s.app, 'main', { remote: 'origin' })).available, false);
    assert.equal(await fetchUpdates(s.app, source), true);
    const check = await checkForUpdate(s.app, 'main', { remote: 'origin' });
    assert.equal(check.available, true);
    assert.equal(check.behind, 1);

    // Not a checkout on a branch: it can't update itself.
    await git(['checkout', '-q', '--detach'], { cwd: s.app });
    assert.equal(await installedSource(s.app), null);
  } finally {
    s.cleanup();
  }
});

test('pulls and installs the new version', async () => {
  const s = await setup();
  try {
    await s.publish('v2');
    assert.deepEqual(updateInstalledCopy(s.app, quiet), { updated: true, note: null, broken: false });
    assert.equal(s.version(), 'v2');
    assert.deepEqual(s.installs(), ['v2']);

    // Nothing newer: nothing to install.
    assert.deepEqual(updateInstalledCopy(s.app, quiet), { updated: false, note: null, broken: false });
  } finally {
    s.cleanup();
  }
});

test('goes back to the previous version when the new one does not install', async () => {
  const s = await setup();
  try {
    await s.publish('broken');
    const r = updateInstalledCopy(s.app, quiet);
    assert.equal(r.updated, false);
    assert.equal(r.broken, false);
    assert.match(r.note, /still running the version it had before/);
    assert.equal(s.version(), 'v1');
    // The new version was tried, then the previous one installed again.
    assert.deepEqual(s.installs(), ['broken', 'v1']);
  } finally {
    s.cleanup();
  }
});

test("doesn't update over changes of the person's own", async () => {
  const s = await setup();
  try {
    await s.publish('v2');
    fs.writeFileSync(path.join(s.app, 'version.txt'), 'my own');
    assert.match(checkCopy(s.app).error, /changes of its own/);
    const r = updateInstalledCopy(s.app, quiet);
    assert.equal(r.updated, false);
    assert.match(r.note, /changes of its own/);
    assert.equal(s.version(), 'my own');
  } finally {
    s.cleanup();
  }
});

test('remembers which projects to open again after the restart', () => {
  const file = path.join(os.tmpdir(), `branch-space-reopen-test-${process.pid}.json`);
  writeReopenFile(file, ['/home/me/project', 'https://github.com/owner/repo']);
  const none = { action: null, customisation: null, tryBranch: null };
  assert.deepEqual(readReopenFile(file), { projects: ['/home/me/project', 'https://github.com/owner/repo'], download: true, ...none });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(readReopenFile(file), { projects: [], download: true, ...none });

  // The newest version is installed already: only restart.
  writeReopenFile(file, ['/home/me/project'], { download: false });
  assert.deepEqual(readReopenFile(file), { projects: ['/home/me/project'], download: false, ...none });

  // Switching to the customised version, and back.
  writeReopenFile(file, ['/a'], { action: 'mine', customisation: { path: '/c', branch: 'main' } });
  assert.deepEqual(readReopenFile(file), { projects: ['/a'], download: true, action: 'mine', customisation: { path: '/c', branch: 'main' }, tryBranch: null });
  writeReopenFile(file, ['/a'], { action: 'official' });
  assert.deepEqual(readReopenFile(file), { projects: ['/a'], download: true, action: 'official', customisation: null, tryBranch: null });

  // Trying a branch of the customisation; without the branch there is nothing to try.
  writeReopenFile(file, ['/a'], { action: 'try', customisation: { path: '/c', branch: 'main' }, tryBranch: 'feature/x' });
  assert.deepEqual(readReopenFile(file), { projects: ['/a'], download: true, action: 'try', customisation: { path: '/c', branch: 'main' }, tryBranch: 'feature/x' });
  writeReopenFile(file, ['/a'], { action: 'try' });
  assert.equal(readReopenFile(file).action, null);

  // Written by an older server: just the projects.
  fs.writeFileSync(file, JSON.stringify({ projects: ['/a'] }));
  assert.deepEqual(readReopenFile(file), { projects: ['/a'], download: true, ...none });
});

test('after `branch-space --update` in a terminal, the running app still offers a restart', async () => {
  const s = await setup();
  try {
    const source = await installedSource(s.app);
    const running = await startedVersion(s.app);
    const check = () => checkForUpdate(s.app, 'main', { remote: 'origin', running });
    assert.deepEqual(
      { available: (await check()).available, restartOnly: (await check()).restartOnly },
      { available: false, restartOnly: false },
    );

    // Someone runs `branch-space --update` while the app runs: the disk has v2, the app still runs v1.
    await s.publish('v2');
    assert.equal(updateInstalledCopy(s.app, quiet).updated, true);
    let c = await check();
    assert.equal(c.available, true);
    assert.equal(c.restartOnly, true);
    assert.equal(c.behind, 1);
    assert.notEqual(c.installed, c.running);
    // Compared with the disk (what the app used to do), there would be nothing to offer.
    assert.equal((await checkForUpdate(s.app, 'main', { remote: 'origin' })).available, false);

    // An even newer version on GitHub: the restart has to download it.
    await s.publish('v3');
    assert.equal(await fetchUpdates(s.app, source), true);
    c = await check();
    assert.equal(c.available, true);
    assert.equal(c.restartOnly, false);
    assert.equal(c.behind, 2);
  } finally {
    s.cleanup();
  }
});

test('releases only: the copy moves to the newest release, not to every change', async () => {
  const { dir, dev, app, publish, version, cleanup } = await setup();
  const release = async (name) => {
    await git([...ID, 'tag', '-a', name, '-m', name], { cwd: dev });
    await git(['push', '-q', 'origin', name], { cwd: dev });
  };
  try {
    const only = { ...quiet, releasesOnly: true };
    // No releases yet: nothing happens, and the page says why.
    await publish('v2');
    await fetchUpdates(app, { branch: 'main', remote: 'origin' }, { tags: true });
    let check = await checkForUpdate(app, 'main', { remote: 'origin', releasesOnly: true });
    assert.equal(check.available, false);
    assert.equal(check.release, null);
    assert.match(updateInstalledCopy(app, only).note, /no releases yet/);
    assert.equal(version(), 'v1');

    // v1.9 and then v1.10 released, then more work that isn't a release yet.
    await release('v1.9');
    await publish('v3');
    await release('v1.10');
    await publish('v4 unreleased');
    await fetchUpdates(app, { branch: 'main', remote: 'origin' }, { tags: true });
    check = await checkForUpdate(app, 'main', { remote: 'origin', releasesOnly: true });
    assert.equal(check.available, true);
    assert.equal(check.release, 'v1.10');
    assert.equal(updateInstalledCopy(app, only).updated, true);
    assert.equal(version(), 'v3', 'at v1.10, not the newest change');
    assert.equal((await checkForUpdate(app, 'main', { remote: 'origin', releasesOnly: true })).available, false);

    // Every change again: the next update takes the newest change.
    assert.equal(updateInstalledCopy(app, quiet).updated, true);
    assert.equal(version(), 'v4 unreleased');

  } finally {
    cleanup();
  }
});

test('with nothing chosen, the app updates to releases only', async () => {
  const { dir, dev, app, publish, version, cleanup } = await setup();
  try {
    // A new install, or someone who never picked.
    assert.deepEqual(readUpdateChoice(dir), { releasesOnly: true });
    await git([...ID, 'tag', '-a', 'v1.0', '-m', 'v1.0'], { cwd: dev });
    await git(['push', '-q', 'origin', 'v1.0'], { cwd: dev });
    await publish('v2 unreleased');
    assert.deepEqual(updateInstalledCopy(app, { ...quiet, ...readUpdateChoice(dir) }), { updated: false, note: null, broken: false });
    assert.equal(version(), 'v1', 'a change that is not in a release is not installed');

    await git([...ID, 'tag', '-a', 'v1.1', '-m', 'v1.1'], { cwd: dev });
    await git(['push', '-q', 'origin', 'v1.1'], { cwd: dev });
    assert.equal(updateInstalledCopy(app, { ...quiet, ...readUpdateChoice(dir) }).updated, true);
    assert.equal(version(), 'v2 unreleased');
  } finally {
    cleanup();
  }
});

test('a choice made in Settings is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-choice-'));
  try {
    for (const releasesOnly of [false, true]) {
      saveUpdateChoice(dir, { releasesOnly });
      assert.deepEqual(readUpdateChoice(dir), { releasesOnly });
      // Writing down the default leaves it alone.
      noteDefaultUpdateChoice(dir);
      assert.deepEqual(readUpdateChoice(dir), { releasesOnly });
    }
    // "Every change", as saved by versions where releases only wasn't the default yet.
    fs.writeFileSync(path.join(dir, 'updates.json'), '{"releasesOnly":false}');
    noteDefaultUpdateChoice(dir);
    assert.deepEqual(readUpdateChoice(dir), { releasesOnly: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the default is written down for an older `branch-space` command, marked as not chosen', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-choice-'));
  const dir = path.join(tmp, 'not-made-yet');
  const file = path.join(dir, 'updates.json');
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  try {
    noteDefaultUpdateChoice(dir);
    // An older command only takes `releasesOnly: true` to mean releases only.
    assert.deepEqual(saved(), { releasesOnly: true, byDefault: true });
    // Choosing in Settings drops the mark.
    saveUpdateChoice(dir, { releasesOnly: false });
    assert.deepEqual(saved(), { releasesOnly: false });

    // A file that says nothing (or can't be read) counts as nothing chosen.
    for (const text of ['{}', 'null', 'not json']) {
      fs.writeFileSync(file, text);
      assert.deepEqual(readUpdateChoice(dir), { releasesOnly: true }, text);
      noteDefaultUpdateChoice(dir);
      assert.deepEqual(saved(), { releasesOnly: true, byDefault: true }, text);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('versionText names the release the copy is at, not package.json\'s version', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-version-'));
  try {
    assert.equal(versionText(dir, '0.1.0'), '0.1.0', 'not a git checkout: package.json\'s version');
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    await git(['add', '.'], { cwd: dir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: dir });
    const sha = async () => (await git(['rev-parse', '--short=7', 'HEAD'], { cwd: dir })).stdout.trim();
    assert.equal(versionText(dir, '0.1.0'), `0.1.0 (${await sha()})`, 'no release yet');
    await git(['tag', 'v0.4'], { cwd: dir });
    await git([...ID, 'commit', '-q', '--allow-empty', '-m', 'second'], { cwd: dir });
    await git(['tag', 'v0.5'], { cwd: dir });
    assert.equal(versionText(dir, '0.1.0'), 'v0.5');
    await git([...ID, 'commit', '-q', '--allow-empty', '-m', 'third'], { cwd: dir });
    assert.equal(versionText(dir, '0.1.0'), `v0.5 + later changes (${await sha()})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
