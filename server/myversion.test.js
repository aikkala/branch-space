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
  TRY_BRANCH,
  applyRestart,
  liveInstalled,
  readRecord,
  myVersionState,
  runsCustomised,
  runsMyVersion,
  runsTriedBranch,
  stopTrying,
  tryBranch,
  updateMyVersion,
  useMyVersion,
  useOfficialVersion,
} from './myversion.js';
import { checkForUpdate, fetchUpdates, installedSource } from './update.js';
import { saveUpdateChoice } from './selfupdate.js';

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
  // The tests below follow every change unless they say otherwise (releases only is the app's default).
  const state = (more = {}) => myVersionState(app, { stateDir, customPath: custom, releasesOnly: false, ...more });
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

test('a change taken out of the customisation by rewriting its history stays out, and the official changes stay in', async () => {
  for (const updated of [false, true]) {
    const s = await setup();
    try {
      await commit(s.custom, 'keep.txt', 'kept\n');
      await commit(s.custom, 'removed.txt', 'taken out later\n');
      assert.equal(useMyVersion(s.app, { customPath: s.custom, ...s.opts }).switched, true);
      assert.equal(s.read('removed.txt'), 'taken out later');
      if (updated) {
        await s.publish('version.txt', 'v2\n');
        assert.equal(updateMyVersion(s.app, s.opts).updated, true);
      }

      // The person rewrites the history of their copy: the last change is taken out, and another one made.
      await git(['reset', '-q', '--hard', 'HEAD~1'], { cwd: s.custom });
      await commit(s.custom, 'new.txt', 'new\n');
      assert.equal(s.state().newer, 1);

      assert.deepEqual(useMyVersion(s.app, { customPath: s.custom, ...s.opts }), { switched: true, note: null, broken: false });
      assert.equal(await s.branch(), MY_BRANCH);
      assert.equal(s.read('removed.txt'), null, 'the change taken out does not come back');
      assert.equal(s.read('keep.txt'), 'kept');
      assert.equal(s.read('new.txt'), 'new');
      assert.equal(s.read('version.txt'), updated ? 'v2' : 'v1', 'the official changes the app had are kept');
      assert.equal(s.state().newer, 0);
    } finally {
      s.cleanup();
    }
  }
});

test('a customisation that only lost changes is offered, and used as it is', async () => {
  for (const updated of [false, true]) {
    const s = await setup();
    try {
      await commit(s.custom, 'keep.txt', 'kept\n');
      await commit(s.custom, 'removed.txt', 'taken out later\n');
      useMyVersion(s.app, { customPath: s.custom, ...s.opts });
      if (updated) {
        await s.publish('version.txt', 'v2\n');
        assert.equal(updateMyVersion(s.app, s.opts).updated, true);
      }
      assert.equal(s.state().newer, 0);

      // Only taken out: nothing new was made, but the app's version is no longer the person's.
      await git(['reset', '-q', '--hard', 'HEAD~1'], { cwd: s.custom });
      assert.equal(s.state().newer, 1);
      assert.equal(useMyVersion(s.app, { customPath: s.custom, ...s.opts }).switched, true);
      assert.equal(s.read('removed.txt'), null);
      assert.equal(s.read('keep.txt'), 'kept');
      assert.equal(s.read('version.txt'), updated ? 'v2' : 'v1');
      assert.equal(s.state().newer, 0);
    } finally {
      s.cleanup();
    }
  }
});

test('going back to your version after trying a branch leaves out a change taken out of it meanwhile', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'removed.txt', 'taken out later\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    await s.publish('version.txt', 'v2\n');
    assert.equal(updateMyVersion(s.app, s.opts).updated, true);

    await customBranch(s, 'feature/x', 'feature.txt', 'trying it\n');
    assert.equal(tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts }).switched, true);
    await git(['reset', '-q', '--hard', 'HEAD~1'], { cwd: s.custom });

    assert.equal(stopTrying(s.app, { customPath: s.custom, ...s.opts }).switched, true);
    assert.equal(await s.branch(), MY_BRANCH);
    assert.equal(s.read('removed.txt'), null);
    assert.equal(s.read('feature.txt'), null);
    assert.equal(s.read('version.txt'), 'v2');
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

// ---- "Try this branch" ---------------------------------------------------------------------------------------------

/** Make branch `name` in the customised copy with `file` set to `text`, and go back to its main line. */
async function customBranch(s, name, file, text) {
  const exists = (await git(['rev-parse', '--verify', '-q', `refs/heads/${name}`], { cwd: s.custom, allowFail: true })).code === 0;
  await git(['checkout', '-q', ...(exists ? [] : ['-b']), name], { cwd: s.custom });
  await commit(s.custom, file, text);
  await git(['checkout', '-q', 'main'], { cwd: s.custom });
}

const branchExists = async (cwd, name) => (await git(['branch', '--list', name], { cwd })).stdout.trim() !== '';

test('"Try this branch" runs a branch of the customisation, and going back puts the official version back', async () => {
  const s = await setup();
  try {
    await customBranch(s, 'feature/x', 'feature.txt', 'trying it\n');
    const r = tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts });
    assert.deepEqual(r, { switched: true, note: null, broken: false });
    assert.equal(await s.branch(), TRY_BRANCH);
    assert.equal(runsTriedBranch(s.app), true);
    assert.equal(runsCustomised(s.app), true);
    assert.equal(runsMyVersion(s.app), false);
    assert.equal(s.read('feature.txt'), 'trying it');
    assert.ok(fs.existsSync(path.join(s.stateDir, BACK_SCRIPT)));
    assert.deepEqual(s.state().trying, { branch: 'feature/x', from: 'official', merged: false, gone: false, newer: 0 });
    assert.equal(s.state().running, true);

    // It still follows the official main line, but is not updated while trying.
    assert.deepEqual(await installedSource(s.app, { stateDir: s.stateDir }), { branch: 'main', remote: 'origin', customised: true, trying: true });
    await s.publish('version.txt', 'v2\n');
    const update = updateMyVersion(s.app, s.opts);
    assert.equal(update.updated, false);
    assert.match(update.note, /trying a branch/);
    assert.equal(s.read('version.txt'), 'v1');

    // The branch moves on: the newer version can be tried.
    await customBranch(s, 'feature/x', 'feature.txt', 'trying it, better\n');
    assert.equal(s.state().trying.newer, 1);
    assert.equal(tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts }).switched, true);
    assert.equal(s.read('feature.txt'), 'trying it, better');
    assert.equal(s.state().trying.newer, 0);

    const back = useOfficialVersion(s.app, s.opts);
    assert.deepEqual(back, { switched: true, note: null, broken: false });
    assert.equal(await s.branch(), 'main');
    assert.equal(s.read('feature.txt'), null);
    assert.equal(await branchExists(s.app, TRY_BRANCH), false);
    assert.equal(s.state().trying, null);
    assert.equal(fs.existsSync(path.join(s.stateDir, BACK_SCRIPT)), false);
  } finally {
    s.cleanup();
  }
});

test('trying a branch while running your version goes back to your version, with the official changes it had', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'mine.txt', 'my version\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    await s.publish('version.txt', 'v2\n');
    assert.equal(updateMyVersion(s.app, s.opts).updated, true);

    await customBranch(s, 'feature/x', 'feature.txt', 'trying it\n');
    assert.equal(tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts }).switched, true);
    assert.equal(s.state().trying.from, 'mine');
    assert.equal(s.read('feature.txt'), 'trying it');
    assert.equal(s.read('version.txt'), 'v1', 'the branch is tried as it is');
    // The person's version is kept to go back to.
    assert.equal(await branchExists(s.app, MY_BRANCH), true);

    const back = useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    assert.deepEqual(back, { switched: true, note: null, broken: false });
    assert.equal(await s.branch(), MY_BRANCH);
    assert.equal(s.read('mine.txt'), 'my version');
    assert.equal(s.read('version.txt'), 'v2', 'keeps the official changes the app had');
    assert.equal(s.read('feature.txt'), null);
    assert.equal(await branchExists(s.app, TRY_BRANCH), false);
    assert.equal(s.state().trying, null);
  } finally {
    s.cleanup();
  }
});

test('knows when the tried branch is merged into your version, or removed', async () => {
  const s = await setup();
  try {
    await customBranch(s, 'feature/x', 'feature.txt', 'trying it\n');
    tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts });
    await git([...ID, 'merge', '-q', '--no-ff', '--no-edit', 'feature/x'], { cwd: s.custom });
    assert.equal(s.state().trying.merged, true);
    await git(['branch', '-q', '-d', 'feature/x'], { cwd: s.custom });
    assert.equal(s.state().trying.merged, true);
    assert.equal(s.state().trying.gone, false);

    // Another branch, removed without being merged.
    await customBranch(s, 'feature/y', 'feature.txt', 'another try\n');
    tryBranch(s.app, { customPath: s.custom, branch: 'feature/y', ...s.opts });
    assert.equal(s.state().trying.branch, 'feature/y');
    assert.equal(s.state().trying.merged, false);
    await git(['branch', '-q', '-D', 'feature/y'], { cwd: s.custom });
    assert.equal(s.state().trying.gone, true);
  } finally {
    s.cleanup();
  }
});

test('a branch that cannot be installed leaves the app on what it ran before', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'mine.txt', 'my version\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    const before = (await git(['rev-parse', 'HEAD'], { cwd: s.app })).stdout.trim();
    await customBranch(s, 'feature/x', 'feature.txt', 'broken\n');
    const r = tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts });
    assert.equal(r.switched, false);
    assert.equal(r.broken, false);
    assert.match(r.note, /feature\/x couldn't be installed/);
    assert.equal(await s.branch(), MY_BRANCH);
    assert.equal((await git(['rev-parse', 'HEAD'], { cwd: s.app })).stdout.trim(), before);
    assert.equal(await branchExists(s.app, TRY_BRANCH), false);
    assert.equal(s.state().trying, null);
    assert.ok(fs.existsSync(path.join(s.stateDir, BACK_SCRIPT)), 'the way back to the official version is still there');

    // A branch that isn't there.
    const missing = tryBranch(s.app, { customPath: s.custom, branch: 'no-such-branch', ...s.opts });
    assert.equal(missing.switched, false);
    assert.match(missing.note, /couldn't be read/);
    assert.equal(await s.branch(), MY_BRANCH);
  } finally {
    s.cleanup();
  }
});

test('the way back works while trying: the restart, stopping and the terminal script', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'mine.txt', 'my version\n');
    await customBranch(s, 'feature/x', 'feature.txt', 'trying it\n');

    // The server asked to try the branch.
    const tried = applyRestart(s.app, { action: 'try', customisation: { path: s.custom, branch: 'main' }, tryBranch: 'feature/x', ...s.opts });
    assert.deepEqual(tried, { changed: true, note: null, broken: false });
    assert.equal(await s.branch(), TRY_BRANCH);

    // It stopped right after it started: back to what ran before (the official version here).
    assert.equal(stopTrying(s.app, s.opts).switched, true);
    assert.equal(await s.branch(), 'main');

    // From the person's version: back to it.
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts });
    assert.equal(stopTrying(s.app, s.opts).switched, true);
    assert.equal(await s.branch(), MY_BRANCH);
    assert.equal(s.read('mine.txt'), 'my version');

    // The terminal script still goes back to the official version.
    tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts });
    const r = spawnSync('bash', [path.join(s.stateDir, BACK_SCRIPT)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(await s.branch(), 'main');
    assert.equal(s.state().running, false);
    assert.equal(s.state().trying, null);
  } finally {
    s.cleanup();
  }
});

test('releases only: a customised version brings in the newest official release, not every change', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'feature.txt', 'my feature\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    const only = { ...s.opts, releasesOnly: true };

    await s.publish('version.txt', 'v2\n');
    await git([...ID, 'tag', '-a', 'v2.0', '-m', 'v2.0'], { cwd: s.dev });
    await git(['push', '-q', 'origin', 'v2.0'], { cwd: s.dev });
    await s.publish('version.txt', 'v3 unreleased\n');

    assert.equal(updateMyVersion(s.app, only).updated, true);
    assert.equal(s.read('version.txt'), 'v2');
    assert.equal(s.read('feature.txt'), 'my feature');
    assert.equal(updateMyVersion(s.app, only).updated, false, 'already at the newest release');
  } finally {
    s.cleanup();
  }
});

test('releases only: going back to the official version stops at the newest release, not the newest change', async () => {
  // Each way of saying the choice: given directly, or saved in Settings (as the `branch-space` command does).
  for (const how of ['given', 'saved']) {
    for (const releasesOnly of [true, false]) {
      const s = await setup();
      try {
        await commit(s.custom, 'feature.txt', 'my feature\n');
        useMyVersion(s.app, { customPath: s.custom, ...s.opts });

        // While the customised version runs, the official version makes a release and then moves on unreleased.
        await s.publish('version.txt', 'v2\n');
        await git([...ID, 'tag', '-a', 'v2.0', '-m', 'v2.0'], { cwd: s.dev });
        await git(['push', '-q', 'origin', 'v2.0'], { cwd: s.dev });
        await s.publish('version.txt', 'v3 unreleased\n');
        // The app's regular check (with the releases when the person chose releases only).
        await fetchUpdates(s.app, { branch: 'main', remote: 'origin' }, { tags: true });

        let opts = s.opts;
        if (how === 'given') opts = { ...s.opts, releasesOnly };
        else saveUpdateChoice(s.stateDir, { releasesOnly });
        const back = useOfficialVersion(s.app, opts);
        assert.deepEqual(back, { switched: true, note: null, broken: false });
        assert.equal(await s.branch(), 'main');
        assert.equal(s.read('feature.txt'), null);
        assert.equal(s.read('version.txt'), releasesOnly ? 'v2' : 'v3 unreleased', `${how}, releases only: ${releasesOnly}`);
      } finally {
        s.cleanup();
      }
    }
  }
});

test('releases only: going back with no release yet, or from a newer version, never goes back in time', async () => {
  const s = await setup();
  try {
    const only = { ...s.opts, releasesOnly: true };
    // No releases at all: back to the official version the app had, without the unreleased changes.
    await commit(s.custom, 'feature.txt', 'my feature\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    await s.publish('version.txt', 'v2 unreleased\n');
    await s.fetchOfficial();
    assert.equal(useOfficialVersion(s.app, only).switched, true);
    assert.equal(s.read('version.txt'), 'v1');

    // The official version the app had is newer than the newest release (it followed every change before): kept.
    await git(['merge', '-q', '--ff-only', 'origin/main'], { cwd: s.app });
    await git([...ID, 'tag', '-a', 'v1.0', '-m', 'v1.0', 'HEAD~1'], { cwd: s.dev });
    await git(['push', '-q', 'origin', 'v1.0'], { cwd: s.dev });
    await fetchUpdates(s.app, { branch: 'main', remote: 'origin' }, { tags: true });
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    assert.equal(useOfficialVersion(s.app, only).switched, true);
    assert.equal(s.read('version.txt'), 'v2 unreleased');
  } finally {
    s.cleanup();
  }
});

test('releases only: your changes count as in the official version only once a release has them', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'feature.txt', 'my feature\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    await git([...ID, 'tag', '-a', 'v1.0', '-m', 'v1.0'], { cwd: s.dev });
    await git(['push', '-q', 'origin', 'v1.0'], { cwd: s.dev });

    // The official version takes the customisation, but hasn't released it yet.
    await git(['fetch', '-q', s.custom, 'main:from-custom'], { cwd: s.dev });
    await git([...ID, 'merge', '-q', '--no-edit', 'from-custom'], { cwd: s.dev });
    await git(['push', '-q', 'origin', 'main'], { cwd: s.dev });
    await fetchUpdates(s.app, { branch: 'main', remote: 'origin' }, { tags: true });
    assert.equal(s.state().accepted, true, 'every change: accepted');
    assert.equal(s.state({ releasesOnly: true }).accepted, false, 'releases only: not in a release yet');
    // Read from the saved choice when not given.
    saveUpdateChoice(s.stateDir, { releasesOnly: true });
    assert.equal(myVersionState(s.app, { stateDir: s.stateDir, customPath: s.custom }).accepted, false);

    // Released: now going back keeps the changes.
    await git([...ID, 'tag', '-a', 'v2.0', '-m', 'v2.0'], { cwd: s.dev });
    await git(['push', '-q', 'origin', 'v2.0'], { cwd: s.dev });
    await fetchUpdates(s.app, { branch: 'main', remote: 'origin' }, { tags: true });
    assert.equal(myVersionState(s.app, { stateDir: s.stateDir, customPath: s.custom }).accepted, true);
    assert.equal(useOfficialVersion(s.app, s.opts).switched, true);
    assert.equal(s.read('feature.txt'), 'my feature');
  } finally {
    s.cleanup();
  }
});

test('releases only: a clash with the newest release is remembered until a newer release', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'version.txt', 'v1 my way\n');
    useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    await s.publish('version.txt', 'v2\n');
    await git([...ID, 'tag', '-a', 'v2.0', '-m', 'v2.0'], { cwd: s.dev });
    await git(['push', '-q', 'origin', 'v2.0'], { cwd: s.dev });
    assert.equal(updateMyVersion(s.app, { ...s.opts, releasesOnly: true }).clash, true);
    assert.equal(s.state({ releasesOnly: true }).clash, true);
    // Unreleased changes don't count as moving on.
    await s.publish('other.txt', 'more\n');
    await fetchUpdates(s.app, { branch: 'main', remote: 'origin' }, { tags: true });
    assert.equal(s.state({ releasesOnly: true }).clash, true);
  } finally {
    s.cleanup();
  }
});

test('when the folder leaves the tried branch while the app runs, trying is no longer reported or refused', async () => {
  const s = await setup();
  try {
    await commit(s.custom, 'feature.txt', 'my feature\n');
    await git(['checkout', '-q', '-b', 'try-me'], { cwd: s.custom });
    await commit(s.custom, 'feature.txt', 'tried\n');
    assert.equal(tryBranch(s.app, { customPath: s.custom, branch: 'try-me', ...s.opts }).switched, true);
    // What the server remembers from its start: it was trying.
    const atStart = await installedSource(s.app, { stateDir: s.stateDir });
    assert.equal(atStart.trying, true);
    assert.equal(liveInstalled(s.app, atStart, s.stateDir).trying, true);
    assert.ok(readRecord(s.stateDir).trying);

    // Someone moves the folder off trying-a-branch (the record still says trying).
    await git(['checkout', '-q', 'main'], { cwd: s.app });
    const live = liveInstalled(s.app, atStart, s.stateDir);
    assert.equal(live.trying, undefined);
    assert.equal(live.customised, undefined);
    assert.equal(live.branch, 'main');
    assert.equal(s.state().trying, null);
    assert.equal(readRecord(s.stateDir).trying, null, 'the leftover trying entry is cleared');
    // The update isn't refused because of trying.
    const r = updateMyVersion(s.app, { ...s.opts, releasesOnly: false });
    assert.notEqual(r.note?.includes('trying a branch right now'), true);
    assert.equal(liveInstalled(s.app, null, s.stateDir), null);
  } finally {
    s.cleanup();
  }
});
