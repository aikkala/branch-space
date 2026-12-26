// Run with: npm test
// Choosing between "Every change" and "Releases only" from the terminal: `scripts/install.sh --every-change` and
// `branch-space --update --every-change` / `--releases-only` (see server/selfupdate.js). Temporary state folders and
// temporary git repositories with release tags; npm and the install script are stood in for, so nothing is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { aheadText, chooseUpdates, readUpdateChoice, saveUpdateChoice, startOnNewestRelease, updateInstalledCopy } from './selfupdate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const quiet = { install: ['bash', ['-c', 'true']], stdio: 'ignore', log: () => {} };

async function commit(cwd, file, text) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

/** "GitHub" (a bare repository), a working copy to publish versions and releases from, and Branch Space's folder. */
async function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-update-choice-')));
  const github = path.join(dir, 'github.git');
  const dev = path.join(dir, 'dev');
  const home = path.join(dir, 'home', '.branch-space');
  await git(['init', '-q', '--bare', '-b', 'main', github]);
  await git(['clone', '-q', github, dev]);
  await git(['checkout', '-q', '-b', 'main'], { cwd: dev });
  /** Copy these files of this Branch Space (relative to it) into the published one. */
  const include = async (files) => {
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(dev, f)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, f), path.join(dev, f));
    }
    await git(['add', '.'], { cwd: dev });
    await git([...ID, 'commit', '-q', '-m', 'Branch Space'], { cwd: dev });
  };
  const publish = async (text, release = null) => {
    await commit(dev, 'version.txt', text);
    if (release) await git([...ID, 'tag', '-a', release, '-m', release], { cwd: dev });
    await git(['push', '-q', '--tags', 'origin', 'main'], { cwd: dev });
  };
  const download = async (name = 'app') => {
    const app = path.join(dir, name);
    await git(['clone', '-q', github, app]);
    return app;
  };
  const version = (app) => fs.readFileSync(path.join(app, 'version.txt'), 'utf8');
  const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'updates.json'), 'utf8'));
  return { dir, dev, home, include, publish, download, version, saved, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// ---- scripts/install.sh --every-change ---------------------------------------------------------------------------

const INSTALL_FILES = ['scripts/install.sh', 'scripts/start-on-release.mjs', 'server/selfupdate.js', 'server/projects.js',
  'server/git.js', 'server/remote.js', 'server/home.js', 'server/signedOut.js'];

/**
 * Runs the downloaded copy's install script with stand-ins for npm and npx (which builds the page) that note what they
 * were asked, in which version.
 */
function runInstall(s, app, args) {
  const bin = path.join(s.dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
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
  const run = spawnSync('bash', [path.join(app, 'scripts', 'install.sh'), ...args], { env, encoding: 'utf8' });
  const npm = fs.existsSync(npmLog) ? fs.readFileSync(npmLog, 'utf8').trim().split('\n') : [];
  return { ...run, npm };
}

test('install.sh --every-change installs the commit downloaded, not the latest release, and saves the choice', async () => {
  const s = await setup();
  try {
    await s.include(INSTALL_FILES);
    await s.publish('1.0', 'v1.0');
    await s.publish('tip of main');
    const app = await s.download();

    const run = runInstall(s, app, ['--every-change']);
    assert.equal(run.status, 0, run.stderr);
    assert.doesNotMatch(run.stdout, /Starting from the latest release/);
    assert.match(run.stdout, /updates will follow every change/);
    assert.equal(s.version(app), 'tip of main');
    assert.deepEqual(run.npm, ['install tip of main', 'vite build tip of main', 'link tip of main']);
    // The person's own choice (not `byDefault`), so later updates follow main.
    assert.deepEqual(s.saved(), { releasesOnly: false });
    assert.deepEqual(readUpdateChoice(s.home), { releasesOnly: false });
  } finally {
    s.cleanup();
  }
});

test('install.sh with an unknown option says how to use it and installs nothing', async () => {
  const s = await setup();
  try {
    await s.include(INSTALL_FILES);
    await s.publish('1.0', 'v1.0');
    await s.publish('tip of main');
    const app = await s.download();

    const run = runInstall(s, app, ['--every-chnage']);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /Unknown option: --every-chnage/);
    assert.match(run.stderr, /Usage: scripts\/install\.sh \[--every-change\]/);
    assert.deepEqual(run.npm, []);
    assert.equal(s.version(app), 'tip of main', 'not moved either');
    assert.equal(fs.existsSync(path.join(s.home, 'updates.json')), false);

    const help = runInstall(s, app, ['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /--every-change/);
    assert.deepEqual(help.npm, []);
  } finally {
    s.cleanup();
  }
});

test('startOnNewestRelease with everyChange stays put and saves "Every change" as the person\'s own', async () => {
  const s = await setup();
  try {
    await s.publish('1.0', 'v1.0');
    await s.publish('tip of main');
    const app = await s.download();
    // Even over the default written down for older commands.
    fs.mkdirSync(s.home, { recursive: true });
    fs.writeFileSync(path.join(s.home, 'updates.json'), '{"releasesOnly":true,"byDefault":true}');
    assert.deepEqual(startOnNewestRelease(app, { stateDir: s.home, everyChange: true }), { skipped: 'every change chosen' });
    assert.equal(s.version(app), 'tip of main');
    assert.deepEqual(s.saved(), { releasesOnly: false });
  } finally {
    s.cleanup();
  }
});

// ---- releases only, when already past the newest release ----------------------------------------------------------

test('switching to releases only while newer than the latest release doesn\'t move back', async () => {
  const s = await setup();
  try {
    await s.publish('1.0', 'v1.0');
    await s.publish('newer than v1.0');
    const app = await s.download();
    // Releases only: never back to v1.0; the next release comes when it is out.
    const result = updateInstalledCopy(app, { ...quiet, releasesOnly: true });
    assert.deepEqual(result, { updated: false, note: null, broken: false, ahead: 'v1.0' });
    assert.equal(s.version(app), 'newer than v1.0');
    assert.match(aheadText(result.ahead), /newer than the latest release \(v1\.0\).*next release will be installed when it comes out/);

    // More changes that aren't released: still stays.
    await s.publish('even newer');
    assert.equal(updateInstalledCopy(app, { ...quiet, releasesOnly: true }).updated, false);
    assert.equal(s.version(app), 'newer than v1.0');

    // The next release: moves to it.
    await s.publish('1.1', 'v1.1');
    await s.publish('after v1.1');
    assert.deepEqual(updateInstalledCopy(app, { ...quiet, releasesOnly: true }), { updated: true, note: null, broken: false });
    assert.equal(s.version(app), '1.1');
    // At the release itself: plainly up to date, not "ahead".
    assert.deepEqual(updateInstalledCopy(app, { ...quiet, releasesOnly: true }), { updated: false, note: null, broken: false });
  } finally {
    s.cleanup();
  }
});

test('chooseUpdates saves the choice as the person\'s own and says what it is now', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-choose-'));
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'updates.json'), 'utf8'));
  try {
    assert.equal(chooseUpdates(dir, { releasesOnly: false }), 'Updates now follow every change.');
    assert.deepEqual(saved(), { releasesOnly: false });
    assert.equal(chooseUpdates(dir, { releasesOnly: false }), 'Updates already follow every change.');
    assert.equal(chooseUpdates(dir, { releasesOnly: true }), 'Updates now follow releases only.');
    assert.deepEqual(saved(), { releasesOnly: true });
    // The default written down (not chosen) is the same as releases only; choosing it makes it the person's own.
    fs.writeFileSync(path.join(dir, 'updates.json'), '{"releasesOnly":true,"byDefault":true}');
    assert.equal(chooseUpdates(dir, { releasesOnly: true }), 'Updates already follow releases only.');
    assert.deepEqual(saved(), { releasesOnly: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- branch-space --update --every-change / --releases-only -------------------------------------------------------

/**
 * An installed Branch Space with this branch-space command and server modules, a stand-in install script that notes
 * the version it installs, and this copy's node_modules. HOME is a temporary folder, so ~/.branch-space is s.home.
 */
async function installedCommand(s) {
  const files = ['package.json', ...fs.readdirSync(path.join(ROOT, 'bin')).map((f) => `bin/${f}`),
    ...fs.readdirSync(path.join(ROOT, 'server')).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js')).map((f) => `server/${f}`)];
  await s.include(files);
  await commit(s.dev, 'scripts/install.sh', `echo "$(cat version.txt)" >> "${path.join(s.dir, 'installs.log')}"\n`);
}

function branchSpace(s, app, args) {
  if (!fs.existsSync(path.join(app, 'node_modules'))) fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'));
  const env = { ...process.env, HOME: path.dirname(s.home), GIT_CONFIG_NOSYSTEM: '1' };
  for (const name of ['BRANCH_SPACE_HOME', 'NODE_TEST_CONTEXT', 'BRANCH_SPACE_STARTED']) delete env[name];
  return spawnSync(process.execPath, [path.join(app, 'bin', 'branch-space.js'), ...args], { env, encoding: 'utf8', timeout: 60000 });
}

test('branch-space --update --every-change saves the choice, then updates to the newest change', async () => {
  const s = await setup();
  try {
    await installedCommand(s);
    await s.publish('1.0', 'v1.0');
    const app = await s.download();
    await s.publish('unreleased change');

    // Plain --update follows the saved choice (releases only, by default): nothing newer released.
    let run = branchSpace(s, app, ['--update']);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /already up to date/);
    assert.equal(s.version(app), '1.0');

    run = branchSpace(s, app, ['--update', '--every-change']);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Updates now follow every change\./);
    assert.match(run.stdout, /Updated\./);
    assert.equal(s.version(app), 'unreleased change');
    assert.deepEqual(s.saved(), { releasesOnly: false });

    // From now on plain --update follows every change.
    await s.publish('another change');
    run = branchSpace(s, app, ['--update']);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(s.version(app), 'another change');
  } finally {
    s.cleanup();
  }
});

test('branch-space --update --releases-only saves the choice and, ahead of the latest release, stays put', async () => {
  const s = await setup();
  try {
    await installedCommand(s);
    await s.publish('1.0', 'v1.0');
    await s.publish('unreleased change');
    const app = await s.download();
    saveUpdateChoice(s.home, { releasesOnly: false });

    const run = branchSpace(s, app, ['--releases-only', '--update']);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Updates now follow releases only\./);
    assert.match(run.stdout, /newer than the latest release \(v1\.0\), so it stays where it is: the next release will be installed when it comes out/);
    assert.equal(s.version(app), 'unreleased change', 'not moved back to v1.0');
    assert.deepEqual(s.saved(), { releasesOnly: true });
    assert.equal(fs.existsSync(path.join(s.dir, 'installs.log')), false, 'nothing installed');
  } finally {
    s.cleanup();
  }
});

test('--every-change and --releases-only need --update, only one of them, and never in a test copy', async () => {
  const s = await setup();
  try {
    await installedCommand(s);
    await s.publish('1.0', 'v1.0');
    const app = await s.download();

    let run = branchSpace(s, app, ['--every-change']);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /go with --update/);
    run = branchSpace(s, app, ['--update', '--every-change', '--releases-only']);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /only one of --every-change and --releases-only/);
    assert.equal(fs.existsSync(path.join(s.home, 'updates.json')), false);

    // A test copy (--home) never changes the app it shares, nor how it updates.
    const testHome = path.join(s.dir, 'test-copy');
    run = branchSpace(s, app, ['--home', testHome, '--update', '--every-change']);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /test copy/);
    assert.equal(fs.existsSync(path.join(testHome, 'updates.json')), false);
    assert.equal(fs.existsSync(path.join(s.home, 'updates.json')), false);

    // The help says how.
    run = branchSpace(s, app, ['--help']);
    assert.match(run.stdout, /--update --every-change/);
    assert.match(run.stdout, /--update --releases-only/);
  } finally {
    s.cleanup();
  }
});
