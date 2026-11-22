// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import {
  BACK_SCRIPT,
  MY_BRANCH,
  applyRestart,
  myVersionState,
  runsMyVersion,
  updateMyVersion,
  useMyVersion,
  useOfficialVersion,
} from './myversion.js';
import { checkForUpdate, fetchUpdates, installedSource } from './update.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
// Stands in for scripts/install.sh (it is the repository's own install script here, so the back-to-official script can
// run it too): records each install, and fails when version.txt says "broken".
const INSTALL_SH = 'cat version.txt feature.txt 2>/dev/null | tr "\\n" " " >> ../installs.log; echo >> ../installs.log; ! grep -q broken version.txt feature.txt 2>/dev/null\n';

async function commit(cwd, file, text) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

/**
 * "GitHub" (bare), a working copy for the official version, the installed copy, and a customised copy made like
 * customise.js makes it (cloned, its remote pointing at GitHub).
 */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-myversion-'));
  const github = path.join(dir, 'github.git');
  const dev = path.join(dir, 'dev');
  const app = path.join(dir, 'app');
  const custom = path.join(dir, 'custom');
  const stateDir = path.join(dir, 'state');
  await git(['init', '-q', '--bare', '-b', 'main', github]);
  await git(['clone', '-q', github, dev]);
  await git(['checkout', '-q', '-b', 'main'], { cwd: dev });
  await commit(dev, 'scripts/install.sh', INSTALL_SH);
  await commit(dev, 'version.txt', 'v1\n');
  await git(['push', '-q', 'origin', 'main'], { cwd: dev });
  await git(['clone', '-q', github, app]);
  await git(['clone', '-q', github, custom]);

  const publish = async (file, text) => {
    await commit(dev, file, text);
    await git(['push', '-q', 'origin', 'main'], { cwd: dev });
  };
  const read = (file) => {
    try {
      return fs.readFileSync(path.join(app, file), 'utf8').trim();
    } catch {
      return null;
    }
  };
  const branch = async () => (await git(['symbolic-ref', '--short', 'HEAD'], { cwd: app })).stdout.trim();
  const fetchOfficial = () => fetchUpdates(app, { branch: 'main', remote: 'origin' });
  const opts = { stateDir, install: ['bash', ['scripts/install.sh']], stdio: 'ignore', log: () => {} };
  const state = () => myVersionState(app, { stateDir, customPath: custom });
  return {
    dir, app, dev, custom, stateDir, opts, publish, read, branch, fetchOfficial, state,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('"Use my version" runs the customised version, and going back puts the official one back', async () => {
  const s = await setup();
  try {
    // Nothing customised yet: nothing to use.
    assert.equal(s.state().newer, 0);
    assert.equal(s.state().running, false);

    await commit(s.custom, 'feature.txt', 'my feature\n');
    assert.equal(s.state().newer, 1);

    const r = useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    assert.deepEqual(r, { switched: true, note: null, broken: false });
    assert.equal(await s.branch(), MY_BRANCH);
    assert.equal(runsMyVersion(s.app), true);
    assert.equal(s.read('feature.txt'), 'my feature');
    assert.equal(s.state().running, true);
    assert.equal(s.state().newer, 0);
    assert.equal(s.state().accepted, false);
    assert.ok(fs.existsSync(path.join(s.stateDir, BACK_SCRIPT)));

    // It still follows the official main line on GitHub for updates.
    assert.deepEqual(await installedSource(s.app, { stateDir: s.stateDir }), { branch: 'main', remote: 'origin', customised: true });

    // More changes in the customised copy: offered again.
    await commit(s.custom, 'feature.txt', 'my feature, better\n');
    assert.equal(s.state().newer, 1);
    assert.equal(useMyVersion(s.app, { customPath: s.custom, ...s.opts }).switched, true);
    assert.equal(s.read('feature.txt'), 'my feature, better');

    const back = useOfficialVersion(s.app, s.opts);
    assert.deepEqual(back, { switched: true, note: null, broken: false });
    assert.equal(await s.branch(), 'main');
    assert.equal(s.read('feature.txt'), null);
    assert.equal(fs.existsSync(path.join(s.stateDir, BACK_SCRIPT)), false);
    assert.equal((await git(['branch', '--list', MY_BRANCH], { cwd: s.app })).stdout.trim(), '');
    // Already official: nothing to do.
    assert.equal(useOfficialVersion(s.app, s.opts).switched, false);
  } finally {
    s.cleanup();
  }
});

test('a customised version that cannot be installed leaves the app as it was', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'feature.txt', 'broken\n');
    const r = useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    assert.equal(r.switched, false);
    assert.equal(r.broken, false);
    assert.match(r.note, /couldn't be installed/);
    assert.equal(await s.branch(), 'main');
    assert.equal(s.read('feature.txt'), null);
    assert.equal(fs.existsSync(path.join(s.stateDir, BACK_SCRIPT)), false);

    // A copy that has gone missing.
    const gone = useMyVersion(s.app, { customPath: path.join(s.dir, 'nowhere'), ...s.opts });
    assert.equal(gone.switched, false);
    assert.match(gone.note, /couldn't be found/);
  } finally {
    s.cleanup();
  }
});

test('the back-to-official script works from a terminal', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'feature.txt', 'my feature\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    const script = path.join(s.stateDir, BACK_SCRIPT);
    const r = spawnSync('bash', [script], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /back on the official version/);
    assert.equal(await s.branch(), 'main');
    assert.equal(fs.existsSync(script), false);
    assert.equal(s.state().running, false);
  } finally {
    s.cleanup();
  }
});

test('updating a customised version brings in the official changes and keeps the customisation', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'feature.txt', 'my feature\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    const running = (await git(['rev-parse', 'HEAD'], { cwd: s.app })).stdout.trim();

    await s.publish('version.txt', 'v2\n');
    await s.fetchOfficial();
    const check = await checkForUpdate(s.app, 'main', { remote: 'origin', running });
    assert.equal(check.available, true);

    const r = updateMyVersion(s.app, s.opts);
    assert.deepEqual(r, { updated: true, note: null, broken: false, clash: false });
    assert.equal(await s.branch(), MY_BRANCH);
    assert.equal(s.read('version.txt'), 'v2');
    assert.equal(s.read('feature.txt'), 'my feature');
    const now = (await git(['rev-parse', 'HEAD'], { cwd: s.app })).stdout.trim();
    assert.equal((await checkForUpdate(s.app, 'main', { remote: 'origin', running: now })).available, false);

    // Nothing newer: nothing to do.
    assert.equal(updateMyVersion(s.app, s.opts).updated, false);

    // Using a newer customisation keeps the official changes brought in.
    await commit(s.custom, 'feature.txt', 'my feature, better\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    assert.equal(s.read('version.txt'), 'v2');
    assert.equal(s.read('feature.txt'), 'my feature, better');
  } finally {
    s.cleanup();
  }
});

test('when the official changes clash with the customisation, the app keeps its version and says so', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'version.txt', 'v1 my way\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    const before = (await git(['rev-parse', 'HEAD'], { cwd: s.app })).stdout.trim();

    await s.publish('version.txt', 'v2\n');
    const r = updateMyVersion(s.app, s.opts);
    assert.equal(r.updated, false);
    assert.equal(r.clash, true);
    assert.match(r.note, /same things as your customisation/);
    assert.equal((await git(['rev-parse', 'HEAD'], { cwd: s.app })).stdout.trim(), before);
    assert.equal(s.read('version.txt'), 'v1 my way');
    assert.equal((await git(['status', '--porcelain'], { cwd: s.app })).stdout.trim(), '');
    assert.equal(s.state().clash, true);

    // The official version moves on: it may not clash any more, so it is offered again.
    await s.publish('other.txt', 'more\n');
    await s.fetchOfficial();
    assert.equal(s.state().clash, false);
  } finally {
    s.cleanup();
  }
});

test('knows when the official version has accepted the customisation', async () => {
  for (const how of ['merge', 'squash']) {
    const s = await setup();
    try {
      await commit(s.custom, 'feature.txt', 'my feature\n');
      useMyVersion(s.app, { customPath: s.custom, ...s.opts });
      assert.equal(s.state().accepted, false);

      // The official version takes the customisation (as it is, or squashed into one change), and moves on.
      await git(['fetch', '-q', s.custom, 'main:from-custom'], { cwd: s.dev });
      if (how === 'merge') await git([...ID, 'merge', '-q', '--no-edit', 'from-custom'], { cwd: s.dev });
      else {
        await git(['merge', '-q', '--squash', 'from-custom'], { cwd: s.dev });
        await git([...ID, 'commit', '-q', '-m', 'Add the feature'], { cwd: s.dev });
      }
      await s.publish('version.txt', 'v2\n');
      assert.equal(s.state().accepted, false, 'not known before asking GitHub');
      await s.fetchOfficial();
      assert.equal(s.state().accepted, true, how);
    } finally {
      s.cleanup();
    }
  }
});

test('the restart does what the server asked for', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'feature.txt', 'my feature\n');
    const mine = applyRestart(s.app, { action: 'mine', customisation: { path: s.custom, branch: 'main' }, ...s.opts });
    assert.deepEqual(mine, { changed: true, note: null, broken: false });
    assert.equal(await s.branch(), MY_BRANCH);
    const official = applyRestart(s.app, { action: 'official', ...s.opts });
    assert.deepEqual(official, { changed: true, note: null, broken: false });
    assert.equal(await s.branch(), 'main');
    assert.equal(applyRestart(s.app, { action: null, ...s.opts }), null);
  } finally {
    s.cleanup();
  }
});
