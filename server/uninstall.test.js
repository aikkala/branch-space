// `branch-space --uninstall` (uninstall.js): run with npm test. Everything is in temporary folders: a made-up home
// folder with its own ~/.branch-space, temporary project repos, a stand-in for systemctl and for npm's global folder,
// and a stand-in for stopping Branch Space. The real login start and ~/.branch-space are never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { homeProblem, uninstall } from './uninstall.js';
import { SERVICE } from './loginStart.js';

let tmp;
before(() => {
  tmp = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-uninstall-'))), 'a b');
  fs.mkdirSync(tmp);
});
after(() => fs.rmSync(path.dirname(tmp), { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A project repo with a committed .branch-space/ folder and Branch Space's kind of branches. */
function makeProject(folder) {
  fs.mkdirSync(path.join(folder, '.branch-space'), { recursive: true });
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'config', 'user.email', 't@example.com');
  git(folder, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(folder, 'README.md'), 'hi\n');
  fs.writeFileSync(path.join(folder, '.branch-space', 'system.yaml'), 'description: test\n');
  git(folder, 'add', '.');
  git(folder, 'commit', '-q', '-m', 'first');
  for (const b of ['feature/one', 'autopilot/two', 'resolve/three']) git(folder, 'branch', b);
  return folder;
}

/**
 * A made-up person's home folder: ~/.branch-space with an installed app, a recent project with two worktrees in it,
 * start at login on (systemd stand-in), and the branch-space command linked into npm's global folder.
 */
function makeComputer(name, { active = false } = {}) {
  const homedir = path.join(tmp, name);
  const home = path.join(homedir, '.branch-space');
  const appDir = path.join(home, 'app');
  fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'bin', 'branch-space.js'), '');
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'branch-space' }));
  fs.mkdirSync(path.join(home, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(home, 'login'), { recursive: true });
  fs.writeFileSync(path.join(home, 'login', 'start.sh'), '#!/bin/sh\n');

  const project = makeProject(path.join(homedir, 'projects', 'proj'));
  const data = path.join(home, 'proj-12345678');
  for (const b of ['feature/one', 'autopilot/two']) {
    git(project, 'worktree', 'add', '-q', path.join(data, 'worktrees', b.replace('/', '-')), b);
  }
  fs.writeFileSync(path.join(home, 'recent.json'), JSON.stringify([{ path: project, openedAt: 1 }]));

  // The command, as scripts/install.sh links it with npm link.
  const prefix = path.join(homedir, 'npm-global');
  fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(prefix, 'lib', 'node_modules'), { recursive: true });
  fs.symlinkSync(appDir, path.join(prefix, 'lib', 'node_modules', 'branch-space'));
  fs.symlinkSync('../lib/node_modules/branch-space/bin/branch-space.js', path.join(prefix, 'bin', 'branch-space'));

  // systemctl, as a stand-in that notes what it was asked and what was still there at the time.
  const units = path.join(homedir, '.config', 'systemd', 'user');
  fs.mkdirSync(units, { recursive: true });
  const unit = path.join(units, SERVICE);
  fs.writeFileSync(unit, `ExecStart=/bin/sh "${path.join(home, 'login', 'start.sh')}"\n`);
  const service = { on: true, active };
  const events = [];
  const run = async (cmd, args) => {
    assert.equal(cmd, 'systemctl');
    assert.equal(args[0], '--user');
    const what = args[1];
    if (what === 'show') return { code: 0, out: `${units}\n`, err: '' };
    if (what === 'is-enabled') return service.on ? { code: 0, out: 'enabled\n', err: '' } : { code: 1, out: 'disabled\n', err: '' };
    if (what === 'is-active') return { code: service.active ? 0 : 3, out: '', err: '' };
    events.push({ what, homeThere: fs.existsSync(home) });
    if (what === 'disable') service.on = false;
    return { code: 0, out: '', err: '' };
  };
  const stops = [];
  const stop = async (opts) => {
    stops.push({ ...opts, serviceOn: service.on, homeThere: fs.existsSync(home) });
    events.push({ what: 'stop', homeThere: fs.existsSync(home) });
    service.active = false; // the copy the service started has ended
    return 0;
  };
  const output = [];
  const options = (more = {}) => ({
    home, homedir, platform: 'linux', env: { PATH: path.join(homedir, 'no-such-bin') }, run, stop, uid: 1000,
    npmPrefix: async () => prefix, say: (s) => output.push(s), complain: (s) => output.push(s), ...more,
  });
  return { homedir, home, appDir, project, data, prefix, unit, service, events, stops, output, options, text: () => output.join('\n') };
}

const branches = (repo) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').sort();
const worktreePaths = (repo) => git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));

test('it goes in order: start at login is off before Branch Space stops, and both before its folder is gone', async () => {
  const c = makeComputer('order', { active: true });
  const steps = [];
  const code = await uninstall(c.options({ force: true, onStep: (s) => steps.push(s) }));
  assert.equal(code, 0, c.text());
  assert.deepEqual(steps, ['inventory', 'confirm', 'login-start', 'stop', 'worktrees', 'link', 'home', 'summary']);
  const disable = c.events.findIndex((e) => e.what === 'disable');
  const stop = c.events.findIndex((e) => e.what === 'stop');
  assert.ok(disable >= 0 && disable < stop, `disabled, then stopped: ${JSON.stringify(c.events)}`);
  assert.ok(c.events[disable].homeThere, 'the service was disabled while the folder was still there');
  assert.equal(c.stops[0].serviceOn, false);
  assert.equal(c.stops[0].force, true);
  assert.equal(c.stops[0].testCopy, false);
  // The service file stayed while the copy it started ran, and went once that had stopped.
  assert.ok(!fs.existsSync(c.unit), 'the service file is removed');
  assert.ok(!fs.existsSync(c.home), 'the folder is gone');
  assert.ok(!fs.existsSync(path.join(c.prefix, 'bin', 'branch-space')), 'the command link is gone');
  assert.ok(!fs.existsSync(path.join(c.prefix, 'lib', 'node_modules', 'branch-space')), 'npm\'s link to the app is gone');
  assert.match(c.text(), /Removed:[\s\S]*systemd user service[\s\S]*Kept:/);
  assert.match(c.text(), /refs\/heads\/feature refs\/heads\/autopilot refs\/heads\/resolve/);
});

test('without anyone to answer and without --force, nothing is touched', async () => {
  const c = makeComputer('no-tty');
  const steps = [];
  const code = await uninstall(c.options({ ask: null, onStep: (s) => steps.push(s) }));
  assert.equal(code, 1);
  assert.deepEqual(steps, ['inventory', 'confirm']);
  assert.match(c.text(), /Nobody can answer here, so nothing was removed[\s\S]*--uninstall --force/);
  assert.deepEqual(c.events, [], 'systemctl was only asked, and nothing was stopped');
  assert.ok(c.service.on && fs.existsSync(c.unit) && fs.existsSync(c.home));
  assert.ok(fs.lstatSync(path.join(c.prefix, 'bin', 'branch-space')).isSymbolicLink());
  assert.equal(worktreePaths(c.project).length, 3);
});

test('worktrees with uncommitted changes are listed before asking; answering no removes nothing', async () => {
  const c = makeComputer('dirty');
  const dirty = path.join(c.data, 'worktrees', 'feature-one');
  fs.writeFileSync(path.join(dirty, 'README.md'), 'changed\n');
  fs.writeFileSync(path.join(dirty, 'new.txt'), 'new\n');
  let asked = null;
  const code = await uninstall(c.options({ ask: async (question) => ((asked = c.text() + question), false) }));
  assert.equal(code, 1);
  assert.match(asked, /Will be lost:\n {2}Uncommitted changes in 1 worktree:/);
  assert.ok(asked.includes(`${dirty} (feature/one): 2 changed files`), asked);
  assert.ok(!asked.includes('autopilot-two ('), 'a clean worktree isn\'t listed as losing work');
  assert.match(asked, /Chats, task records, Console output, logs[\s\S]*Committed branches stay in each project's own repo/);
  assert.match(asked, /Remove Branch Space from this computer\?$/);
  assert.match(c.text(), /Nothing was removed/);
  assert.ok(fs.existsSync(dirty) && fs.existsSync(c.home) && c.service.on);
});

test('the projects forget the worktrees, and keep every branch and their .branch-space/ folder', async () => {
  const c = makeComputer('prune');
  // One worktree's folder was already deleted by hand: prune still clears its entry.
  fs.rmSync(path.join(c.data, 'worktrees', 'autopilot-two'), { recursive: true, force: true });
  const before = branches(c.project);
  const code = await uninstall(c.options({ force: true }));
  assert.equal(code, 0, c.text());
  assert.deepEqual(worktreePaths(c.project), [c.project]);
  assert.deepEqual(branches(c.project), before);
  assert.deepEqual(before, ['autopilot/two', 'feature/one', 'main', 'resolve/three']);
  assert.ok(fs.existsSync(path.join(c.project, '.branch-space', 'system.yaml')));
  assert.equal(git(c.project, 'status', '--porcelain'), '');
  assert.match(c.text(), /2 worktree entries in /);
});

test('a --home test copy removes only itself: the real starter and command link are left alone', async () => {
  const c = makeComputer('test-copy');
  const testHome = path.join(c.homedir, 'bs-test');
  fs.mkdirSync(path.join(testHome, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(testHome, 'recent.json'), JSON.stringify([{ path: c.project, openedAt: 1 }]));
  const wt = path.join(testHome, 'proj-1', 'worktrees', 'resolve-three');
  git(c.project, 'worktree', 'add', '-q', wt, 'resolve/three');
  const code = await uninstall(c.options({ home: testHome, force: true }));
  assert.equal(code, 0, c.text());
  assert.equal(c.stops[0].testCopy, true);
  assert.equal(c.stops[0].home, testHome);
  assert.ok(!c.events.some((e) => e.what === 'disable' || e.what === 'daemon-reload'), JSON.stringify(c.events));
  assert.ok(c.service.on && fs.existsSync(c.unit), 'the main Branch Space still starts at login');
  assert.ok(fs.lstatSync(path.join(c.prefix, 'bin', 'branch-space')).isSymbolicLink(), 'the command link stays');
  assert.ok(fs.existsSync(c.home) && fs.existsSync(path.join(c.data, 'worktrees', 'feature-one')), 'the main folder is untouched');
  assert.ok(!fs.existsSync(testHome));
  assert.deepEqual(worktreePaths(c.project).sort(), [c.project, path.join(c.data, 'worktrees', 'autopilot-two'), path.join(c.data, 'worktrees', 'feature-one')].sort());
  assert.match(c.text(), /This removes the Branch Space test copy in/);
  assert.match(c.text(), /Left alone:[\s\S]*Start at login \([^)]*\): it starts your main Branch Space[\s\S]*belongs to your main Branch Space/);
});

test('downloaded projects with commits never pushed are warned about', async () => {
  const c = makeComputer('clones');
  const origin = makeProject(path.join(c.homedir, 'origin'));
  const clone = path.join(c.home, 'clones', 'origin');
  execFileSync('git', ['clone', '-q', origin, clone]);
  git(clone, 'config', 'user.email', 't@example.com');
  git(clone, 'config', 'user.name', 'T');
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'local only');
  await uninstall(c.options({ ask: async () => false }));
  assert.ok(c.text().includes(`Work never pushed in downloaded projects:\n    ${clone}: 1 commit not pushed`), c.text());
});

test('on Windows it says so and lists the steps by hand, removing nothing', async () => {
  const c = makeComputer('windows');
  const code = await uninstall(c.options({ platform: 'win32', force: true }));
  assert.equal(code, 1);
  assert.match(c.text(), /isn't supported on Windows yet[\s\S]*branch-space --stop[\s\S]*npm uninstall -g branch-space[\s\S]*git worktree prune/);
  assert.ok(fs.existsSync(c.home) && c.service.on && !c.stops.length);
});

test('a folder that is not Branch Space\'s is never deleted', async () => {
  const homedir = path.join(tmp, 'not-home');
  const other = path.join(homedir, 'Documents');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'thesis.txt'), 'keep me');
  assert.match(homeProblem(other, homedir), /doesn't look like Branch Space's folder/);
  assert.match(homeProblem(homedir, homedir), /your home folder/);
  const said = [];
  const code = await uninstall({ home: other, homedir, platform: 'linux', env: { PATH: '' }, force: true, say: (s) => said.push(s), complain: (s) => said.push(s), stop: async () => assert.fail('nothing stops'), npmPrefix: async () => null, run: async () => ({ code: 1, out: '', err: '' }) });
  assert.equal(code, 1);
  assert.ok(fs.existsSync(path.join(other, 'thesis.txt')));
});

test('when Branch Space keeps running, nothing more is removed', async () => {
  const c = makeComputer('still-running');
  const code = await uninstall(c.options({ force: false, ask: async () => true, stop: async () => 1 }));
  assert.equal(code, 1);
  assert.match(c.text(), /Branch Space still runs, so nothing more was removed \(start at login is already off/);
  assert.ok(fs.existsSync(c.home) && fs.lstatSync(path.join(c.prefix, 'bin', 'branch-space')).isSymbolicLink());
  assert.equal(worktreePaths(c.project).length, 3);
});
