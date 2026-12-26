// Run with: npm test
// A fresh install starts on the newest release, not the newest change (startOnNewestRelease, scripts/install.sh).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { saveUpdateChoice, startOnNewestRelease, updateInstalledCopy } from './selfupdate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const INSTALL = ['bash', ['-c', 'true']];

async function commit(cwd, file, text) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

/** "GitHub" (a bare repository) and a working copy to publish versions and releases from. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-start-on-release-'));
  const github = path.join(dir, 'github.git');
  const dev = path.join(dir, 'dev');
  const home = path.join(dir, 'home');
  await git(['init', '-q', '--bare', '-b', 'main', github]);
  await git(['clone', '-q', github, dev]);
  await git(['checkout', '-q', '-b', 'main'], { cwd: dev });
  const publish = async (text, release = null) => {
    await commit(dev, 'version.txt', text);
    if (release) await git([...ID, 'tag', '-a', release, '-m', release], { cwd: dev });
    await git(['push', '-q', '--tags', 'origin', 'main'], { cwd: dev });
  };
  /** A new download of Branch Space, as the install instructions make it. */
  const download = async (name = 'app') => {
    const app = path.join(dir, name);
    await git(['clone', '-q', github, app]);
    return app;
  };
  const version = (app) => fs.readFileSync(path.join(app, 'version.txt'), 'utf8');
  const branchOf = async (app) => (await git(['symbolic-ref', '--short', 'HEAD'], { cwd: app })).stdout.trim();
  return { dir, dev, home, publish, download, version, branchOf, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a fresh download moves to the newest release, staying on its branch', async () => {
  const s = await setup();
  try {
    await s.publish('v1');
    await s.publish('1.0', 'v1.0');
    await s.publish('1.1', 'v1.1');
    await s.publish('not released yet');
    const app = await s.download();
    assert.equal(s.version(app), 'not released yet');

    assert.deepEqual(startOnNewestRelease(app, { stateDir: s.home }), { moved: 'v1.1' });
    assert.equal(s.version(app), '1.1');
    assert.equal(await s.branchOf(app), 'main');

    // Choosing "Every change" later still brings the newest version.
    const result = updateInstalledCopy(app, { install: INSTALL, stdio: 'ignore', log: () => {}, releasesOnly: false });
    assert.equal(result.updated, true);
    assert.equal(s.version(app), 'not released yet');
  } finally {
    s.cleanup();
  }
});

test('a copy already installed, or with work of its own, is left as it is', async () => {
  const s = await setup();
  try {
    await s.publish('1.0', 'v1.0');
    await s.publish('not released yet');

    // Already installed: updates and version switches install into a copy that has node_modules.
    const installed = await s.download('installed');
    fs.mkdirSync(path.join(installed, 'node_modules'));
    assert.deepEqual(startOnNewestRelease(installed, { stateDir: s.home }), { skipped: 'already installed' });
    assert.equal(s.version(installed), 'not released yet');

    // A step of its own on top of GitHub's version.
    const own = await s.download('own');
    await commit(own, 'mine.txt', 'mine');
    assert.deepEqual(startOnNewestRelease(own, { stateDir: s.home }), { skipped: 'has changes of its own' });
    assert.equal(s.version(own), 'not released yet');

    // Changed files not yet saved.
    const edited = await s.download('edited');
    fs.writeFileSync(path.join(edited, 'version.txt'), 'edited');
    assert.deepEqual(startOnNewestRelease(edited, { stateDir: s.home }), { skipped: 'has changes of its own' });
    assert.equal(s.version(edited), 'edited');

    // Not on a branch.
    const detached = await s.download('detached');
    await git(['checkout', '-q', '--detach'], { cwd: detached });
    assert.deepEqual(startOnNewestRelease(detached, { stateDir: s.home }), { skipped: 'not on a branch' });
  } finally {
    s.cleanup();
  }
});

test('with "Every change" chosen, or no release yet, the newest version stays', async () => {
  const s = await setup();
  try {
    await s.publish('no releases');
    const none = await s.download('none');
    assert.deepEqual(startOnNewestRelease(none, { stateDir: s.home }), { skipped: 'no releases yet' });
    assert.equal(s.version(none), 'no releases');

    await s.publish('1.0', 'v1.0');
    const atRelease = await s.download('at-release');
    assert.deepEqual(startOnNewestRelease(atRelease, { stateDir: s.home }), { skipped: 'already on the newest release' });

    await s.publish('not released yet');
    saveUpdateChoice(s.home, { releasesOnly: false });
    const every = await s.download('every');
    assert.deepEqual(startOnNewestRelease(every, { stateDir: s.home }), { skipped: 'updates go to every change' });
    assert.equal(s.version(every), 'not released yet');
  } finally {
    s.cleanup();
  }
});

// The install instructions end to end: clone, then scripts/install.sh. npm is stood in for, so nothing is installed.
test('scripts/install.sh on a fresh download installs the newest release', async () => {
  const s = await setup();
  try {
    // A Branch Space with this install script and what it needs to find the release.
    const files = ['scripts/install.sh', 'scripts/start-on-release.mjs', 'server/selfupdate.js', 'server/projects.js',
      'server/git.js', 'server/remote.js', 'server/home.js', 'server/signedOut.js'];
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(s.dev, f)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, f), path.join(s.dev, f));
    }
    await git(['add', '.'], { cwd: s.dev });
    await git([...ID, 'commit', '-q', '-m', 'Branch Space'], { cwd: s.dev });
    await s.publish('1.0', 'v1.0');
    await s.publish('not released yet');
    const app = await s.download();

    // Stand-ins for npm and npx (which builds the page): note what they were asked and which version they were in.
    const bin = path.join(s.dir, 'bin');
    fs.mkdirSync(bin);
    const npmLog = path.join(s.dir, 'npm.log');
    fs.writeFileSync(path.join(bin, 'npm'), `#!/usr/bin/env bash
if [ "$1" = prefix ]; then echo "${s.dir}"; exit 0; fi
echo "$1 $(cat version.txt)" >> "${npmLog}"
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'npx'), `#!/usr/bin/env bash
echo "$1 $2 $(cat version.txt)" >> "${npmLog}"
`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, BRANCH_SPACE_HOME: s.home };
    delete env.BRANCH_SPACE_STARTED_ON_RELEASE;
    const run = spawnSync('bash', [path.join(app, 'scripts', 'install.sh')], { env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Starting from the latest release of Branch Space, v1\.0\./);
    assert.equal(s.version(app), '1.0');
    assert.equal(await s.branchOf(app), 'main');
    // Installed and built once, in the release.
    assert.deepEqual(fs.readFileSync(npmLog, 'utf8').trim().split('\n'), ['install 1.0', 'vite build 1.0', 'link 1.0']);

    // Run again (as an update does, once installed): stays as it is.
    fs.mkdirSync(path.join(app, 'node_modules'));
    const again = spawnSync('bash', [path.join(app, 'scripts', 'install.sh')], { env, encoding: 'utf8' });
    assert.equal(again.status, 0, again.stderr);
    assert.doesNotMatch(again.stdout, /latest release/);
    assert.equal(s.version(app), '1.0');
  } finally {
    s.cleanup();
  }
});
