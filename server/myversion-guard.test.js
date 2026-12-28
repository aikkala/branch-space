// Run with: npm test
// The guard around the actions that check out, reset or create branches in the folder Branch Space runs from
// (switchBlocker in myversion.js): not in a folder that is also a project, not over uncommitted changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import {
  MY_BRANCH,
  TRY_BRANCH,
  applyRestart,
  stopTrying,
  switchBlocker,
  tryBranch,
  updateMyVersion,
  useMyVersion,
  useOfficialVersion,
} from './myversion.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const INSTALL_SH = 'echo installed >> ../installs.log\n';

async function commit(cwd, file, text) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

/** "GitHub", the folder Branch Space runs from (`app`), and a customised copy; `stateDir` is Branch Space's own folder. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-guard-'));
  const github = path.join(dir, 'github.git');
  const dev = path.join(dir, 'dev');
  const app = path.join(dir, 'app');
  const custom = path.join(dir, 'custom');
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(stateDir);
  await git(['init', '-q', '--bare', '-b', 'main', github]);
  await git(['clone', '-q', github, dev]);
  await git(['checkout', '-q', '-b', 'main'], { cwd: dev });
  await commit(dev, 'scripts/install.sh', INSTALL_SH);
  await commit(dev, 'version.txt', 'v1\n');
  await git(['push', '-q', 'origin', 'main'], { cwd: dev });
  await git(['clone', '-q', github, app]);
  await git(['clone', '-q', github, custom]);
  await commit(custom, 'feature.txt', 'my feature\n');
  await git(['checkout', '-q', '-b', 'feature/x'], { cwd: custom });
  await commit(custom, 'feature.txt', 'feature x\n');
  await git(['checkout', '-q', 'main'], { cwd: custom });
  const opts = { stateDir, install: ['bash', ['scripts/install.sh']], stdio: 'ignore', log: () => {} };
  const branch = async () => (await git(['symbolic-ref', '--short', 'HEAD'], { cwd: app })).stdout.trim();
  const branches = async () => (await git(['branch', '--format=%(refname:short)'], { cwd: app })).stdout.split('\n').filter(Boolean).sort();
  /** Make `folder` a known project of Branch Space (the recent list). */
  const knownProject = (folder) => fs.writeFileSync(path.join(stateDir, 'recent.json'), JSON.stringify([{ path: folder, openedAt: 1 }]));
  return { dir, app, custom, stateDir, opts, branch, branches, knownProject, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const dirty = (s) => fs.writeFileSync(path.join(s.app, 'version.txt'), 'my own edit\n');

test('refused when the folder Branch Space runs from is a project in the projects list, without touching git', async () => {
  const s = await setup();
  try {
    s.knownProject(s.app);
    const before = await s.branches();

    const use = useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    assert.equal(use.switched, false);
    assert.match(use.note, new RegExp(`running from your project folder ${fs.realpathSync(s.app)}`));
    assert.match(use.note, /using your version would switch that folder/);
    assert.match(use.note, /docs\/customising\.md/);

    const tried = tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts });
    assert.equal(tried.switched, false);
    assert.match(tried.note, /trying a branch would switch that folder/);

    assert.equal(applyRestart(s.app, { action: 'mine', customisation: { path: s.custom, branch: 'main' }, ...s.opts }).changed, false);
    assert.equal(applyRestart(s.app, { action: 'try', customisation: { path: s.custom }, tryBranch: 'feature/x', ...s.opts }).changed, false);

    assert.equal(await s.branch(), 'main');
    assert.deepEqual(await s.branches(), before);
    assert.equal(fs.existsSync(path.join(s.stateDir, 'my-version.json')), false);
    assert.equal(fs.existsSync(path.join(s.dir, 'installs.log')), false);
  } finally {
    s.cleanup();
  }
});

test('refused when the folder is a project open now, or its repository\'s main worktree is', async () => {
  const s = await setup();
  try {
    // Open now (not in the saved list).
    assert.match(switchBlocker(s.app, { stateDir: s.stateDir, openProjects: [s.app], doing: 'trying a branch' }), /project folder/);
    // The app runs from a linked worktree of a project's repository: its main worktree is the person's folder.
    const linked = path.join(s.dir, 'linked');
    await git(['worktree', 'add', '-q', '-b', 'elsewhere', linked], { cwd: s.app });
    assert.match(switchBlocker(linked, { stateDir: s.stateDir, openProjects: [s.app], doing: 'trying a branch' }), /project folder .*app/);
    // An unrelated project doesn't matter.
    assert.equal(switchBlocker(s.app, { stateDir: s.stateDir, openProjects: [s.custom] }), null);
  } finally {
    s.cleanup();
  }
});

test('refused with uncommitted changes to tracked files, which stay as they are', async () => {
  const s = await setup();
  try {
    dirty(s);
    const use = useMyVersion(s.app, { customPath: s.custom, ...s.opts });
    assert.equal(use.switched, false);
    assert.match(use.note, /has uncommitted changes that switching would throw away/);
    assert.match(use.note, new RegExp(s.app.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts }).switched, false);
    assert.equal(await s.branch(), 'main');
    assert.equal(fs.readFileSync(path.join(s.app, 'version.txt'), 'utf8'), 'my own edit\n');
    // New (untracked) files don't count.
    await git(['checkout', '--', 'version.txt'], { cwd: s.app });
    fs.writeFileSync(path.join(s.app, 'notes.txt'), 'untracked\n');
    assert.equal(switchBlocker(s.app, { stateDir: s.stateDir }), null);
  } finally {
    s.cleanup();
  }
});

test('still works in the normal case: a clean folder that is no project', async () => {
  const s = await setup();
  try {
    s.knownProject(s.custom); // other projects are known, this folder is not one
    assert.equal(switchBlocker(s.app, { stateDir: s.stateDir }), null);
    // A changed package-lock.json (what installing makes) doesn't count in the installed copy.
    await commit(s.app, 'package-lock.json', '{}\n');
    fs.writeFileSync(path.join(s.app, 'package-lock.json'), '{"changed":true}\n');
    assert.equal(switchBlocker(s.app, { stateDir: s.stateDir }), null);

    assert.deepEqual(tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts }), { switched: true, note: null, broken: false });
    assert.equal(await s.branch(), TRY_BRANCH);
    assert.deepEqual(useMyVersion(s.app, { customPath: s.custom, ...s.opts }), { switched: true, note: null, broken: false });
    assert.equal(await s.branch(), MY_BRANCH);
    assert.equal(updateMyVersion(s.app, s.opts).note, null);
    assert.equal(useOfficialVersion(s.app, s.opts).switched, true);
    assert.equal(await s.branch(), 'main');
  } finally {
    s.cleanup();
  }
});

test('updating your version is refused from a project folder or over uncommitted changes', async () => {
  const s = await setup();
  try {
    assert.equal(useMyVersion(s.app, { customPath: s.custom, ...s.opts }).switched, true);
    const head = (await git(['rev-parse', 'HEAD'], { cwd: s.app })).stdout.trim();
    s.knownProject(s.app);
    const r = updateMyVersion(s.app, s.opts);
    assert.equal(r.updated, false);
    assert.match(r.note, /updating your version would switch that folder/);
    fs.rmSync(path.join(s.stateDir, 'recent.json'));
    dirty(s);
    assert.match(updateMyVersion(s.app, s.opts).note, /uncommitted changes/);
    assert.equal((await git(['rev-parse', 'HEAD'], { cwd: s.app })).stdout.trim(), head);
  } finally {
    s.cleanup();
  }
});

test('going back stays possible from a project folder when it is clean, and refused over uncommitted changes', async () => {
  const s = await setup();
  try {
    // Switched while it was no project; later the folder became one (or was one all along, before this guard).
    assert.equal(tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts }).switched, true);
    s.knownProject(s.app);
    assert.match(switchBlocker(s.app, { stateDir: s.stateDir, doing: 'trying a branch' }), /project folder/);
    assert.equal(switchBlocker(s.app, { stateDir: s.stateDir, back: true }), null);

    // Uncommitted changes: refused, with the folder left as it is.
    dirty(s);
    const refused = useOfficialVersion(s.app, s.opts);
    assert.equal(refused.switched, false);
    assert.match(refused.note, /uncommitted changes/);
    assert.equal(stopTrying(s.app, s.opts).switched, false);
    assert.equal(await s.branch(), TRY_BRANCH);
    assert.equal(fs.readFileSync(path.join(s.app, 'version.txt'), 'utf8'), 'my own edit\n');
    // Every tracked change counts in a project folder, a changed package-lock.json too.
    await git(['checkout', '--', 'version.txt'], { cwd: s.app });
    await commit(s.app, 'package-lock.json', '{}\n');
    fs.writeFileSync(path.join(s.app, 'package-lock.json'), '{"changed":true}\n');
    assert.match(switchBlocker(s.app, { stateDir: s.stateDir, back: true }), /uncommitted changes/);
    await git(['checkout', '--', 'package-lock.json'], { cwd: s.app });

    // Clean: going back works, in the project folder.
    const back = useOfficialVersion(s.app, s.opts);
    assert.deepEqual(back, { switched: true, note: null, broken: false });
    assert.equal(await s.branch(), 'main');
  } finally {
    s.cleanup();
  }
});

test('going back from trying a branch works through the restart too, and --official does not ask', async () => {
  const s = await setup();
  try {
    assert.equal(tryBranch(s.app, { customPath: s.custom, branch: 'feature/x', ...s.opts }).switched, true);
    s.knownProject(s.app);
    dirty(s);
    assert.equal(applyRestart(s.app, { action: 'official', ...s.opts }).changed, false);
    assert.equal(await s.branch(), TRY_BRANCH);
    // `branch-space --official` is the emergency way back: it passes guard: false.
    const emergency = useOfficialVersion(s.app, { ...s.opts, guard: false });
    assert.equal(emergency.switched, true);
    assert.equal(await s.branch(), 'main');
  } finally {
    s.cleanup();
  }
});
