// "Start Branch Space when I log in" (loginStart.js): run with npm test. Everything goes to temporary folders, and
// the computer's login service is a stand-in, so no real one is ever set up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AGENT, agentFile, desktopEntry, keptSettings, LoginStart, loginPath, readStartScript, SERVICE, serviceFile, startMethod, startScript,
} from './loginStart.js';
import { parseLog } from './appLog.js';

let tmp;
before(() => {
  // (A space, and the characters that mean something in the files written, in every path.)
  tmp = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-login-'))), "it's 100% $HOME");
  fs.mkdirSync(tmp);
});
after(() => fs.rmSync(path.dirname(tmp), { recursive: true, force: true }));

/** A made-up home folder with an installed app, and a stand-in for systemctl that keeps track of what it was asked. */
function makeHome(name, { systemd = true } = {}) {
  const homedir = path.join(tmp, name);
  const stateDir = path.join(homedir, '.branch-space');
  const appDir = path.join(stateDir, 'app');
  const units = path.join(homedir, '.config', 'systemd', 'user');
  fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'bin', 'branch-space.js'), '');
  const asked = [];
  const service = { on: false, active: false, refuse: null };
  const run = async (cmd, args) => {
    assert.equal(cmd, 'systemctl');
    assert.equal(args[0], '--user', 'only ever the person\'s own services');
    const what = args[1];
    asked.push(args.slice(1).join(' '));
    if (!systemd) return { code: 1, out: '', err: 'Failed to connect to bus' };
    if (service.refuse === what) return { code: 1, out: '', err: `Failed to ${what} unit: Access denied` };
    if (what === 'show') return { code: 0, out: `/run/x ${units} /usr/lib/systemd/user\n`, err: '' };
    if (what === 'enable') service.on = fs.existsSync(path.join(units, SERVICE));
    if (what === 'disable') service.on = false;
    if (what === 'is-enabled') return service.on ? { code: 0, out: 'enabled\n', err: '' } : { code: 1, out: 'disabled\n', err: '' };
    if (what === 'is-active') return { code: service.active ? 0 : 3, out: service.active ? 'active\n' : 'inactive\n', err: '' };
    return { code: 0, out: '', err: '' };
  };
  const method = { way: 'command', folder: appDir, script: path.join(appDir, 'bin', 'branch-space.js'), port: 3001, runner: null };
  const make = (more = {}) =>
    new LoginStart({ method, env: { PATH: '/usr/bin' }, homedir, stateDir, platform: 'linux', log: path.join(stateDir, 'logs', 'app.log'), run, ...more });
  return { homedir, stateDir, appDir, units, unit: path.join(units, SERVICE), asked, service, run, method, make };
}

// ---- the way it is started ---------------------------------------------------------------------------------------

test('the start method is the one this copy was started with', () => {
  const command = startMethod({ env: { BRANCH_SPACE_SUPERVISED: '1', BRANCH_SPACE_REOPEN_FILE: '/tmp/r.json' }, appDir: '/home/me/.branch-space/app', repo: '/home/me/project', port: 3005 });
  assert.deepEqual(command, {
    way: 'command', folder: '/home/me/.branch-space/app', script: '/home/me/.branch-space/app/bin/branch-space.js', port: 3005, runner: null,
  });
  // npm run self-host: the script in the project itself, not the pinned copy the server runs from.
  const selfHost = startMethod({
    env: { BRANCH_SPACE_UPDATE_BRANCH: 'feature/x', BRANCH_SPACE_BRANCH_FILE: '/home/me/.branch-space/runner-bs.branch' },
    appDir: '/home/me/.branch-space/runner-bs', repo: '/home/me/bs', port: 3001,
  });
  assert.deepEqual(selfHost, {
    way: 'self-host', folder: '/home/me/bs', script: '/home/me/bs/scripts/self-host.sh', port: 3001, runner: '/home/me/.branch-space/runner-bs',
  });
  // npm run dev, or the server by itself: it can't be started the same way again.
  assert.equal(startMethod({ env: {}, appDir: '/x', repo: '/y' }), null);
});

test('the PATH for login keeps the terminal\'s folders, with Node.js (nvm), and drops those of one run', () => {
  const homedir = '/home/me';
  const stateDir = '/home/me/.branch-space';
  const node = '/home/me/.nvm/versions/node/v24.1.0/bin/node';
  const got = loginPath({
    homedir, stateDir, node,
    path: [
      '/home/me/.branch-space/bs-123/bin', '/home/me/bs/node_modules/.bin', '/usr/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin',
      '', '.', 'bin', '/home/me/.nvm/versions/node/v24.1.0/bin', '/opt/my tools/bin', '/usr/bin', '/usr/bin',
    ].join(':'),
  }).split(':');
  assert.deepEqual(got, ['/home/me/.nvm/versions/node/v24.1.0/bin', '/opt/my tools/bin', '/usr/bin', '/home/me/.local/bin', '/usr/local/bin', '/bin']);
  // Node.js from a folder that isn't on the PATH (fnm, for example) is put first.
  assert.equal(loginPath({ homedir, stateDir, node: '/opt/node/bin/node', path: '/usr/bin' }).split(':')[0], '/opt/node/bin');
});

test('settings are carried over by name: no sign-ins, no passwords, nothing meant for one run', () => {
  const env = {
    NVM_DIR: '/home/me/.nvm', CLAUDE_CONFIG_DIR: '/home/me/.claude-work', GH_BIN: '/opt/gh', LANG: 'en_GB.UTF-8', BRANCH: 'develop',
    HTTPS_PROXY: 'http://me:hunter2@proxy:8080', HTTP_PROXY: 'http://proxy:8080', http_proxy: 'me:hunter2@proxy:8080',
    ANTHROPIC_API_KEY: 'sk-secret', GH_TOKEN: 'ghp_secret', AWS_SECRET_ACCESS_KEY: 'secret', MY_PASSWORD: 'secret',
    BRANCH_SPACE_HOME: '/tmp/test', BRANCH_SPACE_ALSO_OPEN: '["/x"]', BRANCH_SPACE_UPDATE_NOTE: 'n', BRANCH_SPACE_NO_OPEN: '1', REPO: '/x',
    CLAUDE_MODEL: 'two\nlines',
  };
  const kept = { NVM_DIR: '/home/me/.nvm', CLAUDE_CONFIG_DIR: '/home/me/.claude-work', GH_BIN: '/opt/gh', LANG: 'en_GB.UTF-8', HTTP_PROXY: 'http://proxy:8080' };
  assert.deepEqual(keptSettings(env), kept);
  assert.deepEqual(keptSettings(env, { way: 'self-host' }), { ...kept, BRANCH: 'develop' }); // self-host.sh reads BRANCH
});

// ---- the files -----------------------------------------------------------------------------------------------------

test('the service file starts the script once, without administrator rights, and quotes any folder', () => {
  const text = serviceFile('/home/some one/100% $HOME "x"\\y/start.sh');
  assert.match(text, /^ExecStart=\/bin\/sh "\/home\/some one\/100%% \$\$HOME \\"x\\"\\\\y\/start\.sh"$/m);
  assert.match(text, /^Restart=no$/m); // never an endless restart loop
  assert.match(text, /^WantedBy=default\.target$/m);
  assert.doesNotMatch(text, /^(User|Environment|EnvironmentFile|PassEnvironment)=/m);
});

test('systemd itself finds nothing wrong with the service file', (t) => {
  const file = path.join(tmp, 'check', SERVICE);
  fs.mkdirSync(path.dirname(file));
  const script = path.join(tmp, 'check', 'start.sh');
  fs.writeFileSync(script, '');
  fs.writeFileSync(file, serviceFile(script));
  // (Only reads the file.)
  const r = spawnSync('systemd-analyze', ['--user', 'verify', file], { encoding: 'utf8' });
  if (r.error) return t.skip('no systemd here');
  if (r.status !== 0 && !r.stderr.includes(SERVICE)) return t.skip(`systemd can't check here: ${r.stderr}`);
  assert.equal(r.status, 0, r.stderr);
});

test('the desktop entry quotes any folder', () => {
  const text = desktopEntry('/home/some one/100% $HOME/start.sh');
  assert.match(text, /^Exec=\/bin\/sh "\/home\/some one\/100%% \\\\\$HOME\/start\.sh"$/m);
});

test('the Mac\'s file runs the script once at login, and is read back with any folder as it was', (t) => {
  const script = `/Users/some one/<R&D> 100% $HOME "x" it's/start.sh`;
  const text = agentFile(script);
  assert.ok(text.includes(`<string>/Users/some one/&lt;R&amp;D&gt; 100% $HOME "x" it's/start.sh</string>`));
  const file = path.join(tmp, 'agent.plist');
  fs.writeFileSync(file, text);
  // (plutil on a Mac; elsewhere Python, which reads these files too. Both only read it.)
  let read = spawnSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' });
  if (read.error) read = spawnSync('python3', ['-c', 'import json, plistlib, sys; print(json.dumps(plistlib.load(open(sys.argv[1], "rb"))))', file], { encoding: 'utf8' });
  if (read.error) return t.skip('nothing here reads these files');
  assert.equal(read.status, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), {
    Label: AGENT, ProgramArguments: ['/bin/sh', script], RunAtLoad: true, KeepAlive: false, ProcessType: 'Interactive',
  });
});

/** Run a start script with stand-ins for what it starts; returns { status, out, log }. */
function runScript(name, { method, homedir, env = {}, node = process.execPath, pathValue = '/usr/bin:/bin', settings = {} }) {
  const log = path.join(tmp, name, 'logs', 'app.log');
  const file = path.join(tmp, name, 'start.sh');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, startScript({ method, node, pathValue, settings, log }));
  const r = spawnSync('/bin/sh', [file], { encoding: 'utf8', env: { HOME: homedir ?? path.join(tmp, name), PATH: '/nowhere-else', ...env } });
  return { status: r.status, out: r.stdout, err: r.stderr, log: fs.existsSync(log) ? parseLog(fs.readFileSync(log, 'utf8')) : [] };
}

const PRINT = 'if (process.argv.includes("--version")) process.exit(0); console.log(JSON.stringify({ args: process.argv.slice(2), env: process.env }));';

test('the start script runs the branch-space command without a browser, with the terminal\'s PATH and nothing of another run', () => {
  const folder = path.join(tmp, 'app one');
  fs.mkdirSync(path.join(folder, 'bin'), { recursive: true });
  const script = path.join(folder, 'bin', 'branch-space.js');
  fs.writeFileSync(script, PRINT);
  const method = { way: 'command', folder, script, port: 3001 };
  const r = runScript('run-command', {
    method,
    pathValue: '/opt/my tools/bin:/usr/bin:/bin',
    settings: { CLAUDE_CONFIG_DIR: "/home/me/it's mine" },
    env: { BRANCH_SPACE_HOME: '/tmp/test-copy', BRANCH_SPACE_ALSO_OPEN: '["/x"]', BRANCH_SPACE_SUPERVISED: '1', REPO: '/x', PORT: '9', DATA_DIR: '/y', OTHER: 'stays' },
  });
  assert.equal(r.status, 0, r.err);
  const { args, env } = JSON.parse(r.out);
  assert.deepEqual(args, ['--no-open']);
  assert.equal(env.PATH, '/opt/my tools/bin:/usr/bin:/bin');
  assert.equal(env.CLAUDE_CONFIG_DIR, "/home/me/it's mine");
  assert.equal(env.OTHER, 'stays');
  assert.deepEqual(Object.keys(env).filter((k) => k.startsWith('BRANCH_SPACE_')), ['BRANCH_SPACE_STARTED']);
  assert.equal(env.BRANCH_SPACE_STARTED, 'login');
  for (const name of ['REPO', 'PORT', 'DATA_DIR']) assert.equal(env[name], undefined, name);
  assert.deepEqual(r.log, []);
  // Another port than the usual one is kept.
  assert.deepEqual(JSON.parse(runScript('run-port', { method: { ...method, port: 4010 } }).out).args, ['--no-open', '--port', '4010']);
  assert.deepEqual(readStartScript(path.join(tmp, 'run-command', 'start.sh')), { way: 'command', folder, script, port: 3001 });
});

test('the start script runs scripts/self-host.sh, with its pinned copy, branch and port', () => {
  const folder = path.join(tmp, 'self host');
  fs.mkdirSync(path.join(folder, 'scripts'), { recursive: true });
  const script = path.join(folder, 'scripts', 'self-host.sh');
  fs.writeFileSync(script, 'echo "$RUNNER|$BRANCH|${PORT:-}|$BRANCH_SPACE_STARTED|$#"');
  const method = { way: 'self-host', folder, script, port: 3002, runner: '/home/me/.branch-space/runner-x' };
  const r = runScript('run-self-host', { method, settings: { BRANCH: 'develop' }, env: { RUNNER: '/other' } });
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out.trim(), '/home/me/.branch-space/runner-x|develop|3002|login|0');
});

test('a moved or removed app folder ends in one clear message in the app log', () => {
  const folder = path.join(tmp, 'gone');
  const r = runScript('run-gone', { method: { way: 'command', folder, script: path.join(folder, 'bin', 'branch-space.js'), port: 3001 } });
  assert.equal(r.status, 1);
  assert.equal(r.log.length, 1);
  assert.equal(r.log[0].level, 'error');
  assert.match(r.log[0].text, /could not start when you logged in/);
  assert.ok(r.log[0].text.includes(folder));
  assert.match(r.log[0].text, /moved or removed/);
});

test('an app folder the computer keeps closed, as a Mac does with Documents, is said in the app log', (t) => {
  if (process.getuid?.() === 0) return t.skip('an administrator may read everything');
  const folder = path.join(tmp, 'Documents');
  const script = path.join(folder, 'scripts', 'self-host.sh');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, 'echo started', { mode: 0o000 });
  const r = runScript('run-closed', { method: { way: 'self-host', folder, script, port: 3001 } });
  assert.equal(r.status, 1);
  assert.equal(r.out, '');
  assert.equal(r.log.length, 1);
  assert.match(r.log[0].text, /did not let it read .*self-host\.sh\. A Mac guards the folders Desktop, Documents and Downloads/);
});

test('Node.js is found again after nvm replaced it, and a missing one is said plainly', () => {
  const folder = path.join(tmp, 'app nvm');
  const script = path.join(folder, 'bin', 'branch-space.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, PRINT);
  const method = { way: 'command', folder, script, port: 3001 };
  const homedir = path.join(tmp, 'nvm home');
  const bin = (v) => path.join(homedir, '.nvm', 'versions', 'node', v, 'bin');
  for (const v of ['v9.1.0', 'v24.9.0']) {
    fs.mkdirSync(bin(v), { recursive: true });
    fs.symlinkSync(process.execPath, path.join(bin(v), 'node'));
  }
  const gone = path.join(bin('v22.0.0'), 'node');
  const r = runScript('run-nvm', { method, homedir, node: gone });
  assert.equal(r.status, 0, r.err);
  assert.equal(JSON.parse(r.out).env.PATH.split(':')[0], bin('v24.9.0')); // the newest, also for npm and claude
  // None at all: (a PATH with only the few programs the script itself uses)
  const tools = path.join(tmp, 'tools');
  fs.mkdirSync(tools);
  for (const p of ['env', 'sed', 'ls', 'sort', 'tail', 'mkdir', 'dirname', 'date']) {
    const at = ['/usr/bin', '/bin'].map((d) => path.join(d, p)).find((f) => fs.existsSync(f));
    fs.symlinkSync(at, path.join(tools, p));
  }
  const none = runScript('run-no-node', { method, node: gone, pathValue: tools, env: { PATH: '/usr/bin:/bin' } });
  assert.equal(none.status, 1);
  assert.equal(none.log.length, 1);
  assert.match(none.log[0].text, /Node\.js \(version 18 or newer\) was not found/);
});

test('an app that cannot run at all is said in the app log with its reason', () => {
  const folder = path.join(tmp, 'app broken');
  const script = path.join(folder, 'bin', 'branch-space.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, "throw new Error('a file is missing')");
  const r = runScript('run-broken', { method: { way: 'command', folder, script, port: 3001 } });
  assert.equal(r.status, 1);
  assert.equal(r.log.length, 1);
  assert.match(r.log[0].text, /a file is missing/);
});

// ---- the switch ---------------------------------------------------------------------------------------------------

test('turning it on and off sets up the service for the next login, and starts or stops nothing', async () => {
  const h = makeHome('switch');
  const login = h.make({ env: { PATH: '/opt/claude/bin:/usr/bin', ANTHROPIC_API_KEY: 'sk-ant-secret', NVM_DIR: '/n' } });
  const off = { supported: true, on: false, canTurnOn: true, reason: null, note: null, about: null };
  assert.deepEqual(await login.state(), off); // off until the person turns it on
  assert.ok(!fs.existsSync(h.unit));

  assert.deepEqual(await login.set(true), { ...off, on: true });
  assert.equal(h.service.on, true);
  assert.ok(fs.readFileSync(h.unit, 'utf8').includes('login/start.sh'));
  const script = fs.readFileSync(login.script, 'utf8');
  assert.match(script, /\/opt\/claude\/bin/);
  assert.doesNotMatch(script + fs.readFileSync(h.unit, 'utf8'), /sk-ant-secret|ANTHROPIC/);
  assert.equal(fs.statSync(login.script).mode & 0o077, 0); // only for the person

  // The copy started at login runs now: turning it off leaves it, and its service file, alone.
  h.service.active = true;
  assert.deepEqual(await login.set(false), off);
  assert.equal(h.service.on, false);
  assert.ok(fs.existsSync(h.unit));
  h.service.active = false;
  await login.set(false);
  assert.ok(!fs.existsSync(h.unit));
  assert.ok(!fs.existsSync(login.script));

  const verbs = new Set(h.asked.map((a) => a.split(' ')[0]));
  assert.deepEqual([...verbs].sort(), ['daemon-reload', 'disable', 'enable', 'is-active', 'is-enabled', 'show']);
  assert.ok(!h.asked.some((a) => a.includes('--now')));
});

test('the switch shows what the computer says, not what was last chosen', async () => {
  const h = makeHome('real');
  const login = h.make();
  await login.set(true);
  h.service.on = false; // switched off outside Branch Space
  assert.equal((await login.state()).on, false);
});

test('when the computer refuses, it says so plainly, stays off and leaves nothing behind', async () => {
  const h = makeHome('refused');
  h.service.refuse = 'enable';
  const login = h.make();
  await assert.rejects(login.set(true), /could not be set to start when you log in\. The computer said: Failed to enable unit: Access denied/);
  assert.equal((await login.state()).on, false);
  assert.ok(!fs.existsSync(h.unit));
  assert.ok(!fs.existsSync(login.script));
});

test('a test copy never changes what starts at login', async () => {
  const h = makeHome('usual');
  const login = h.make({ stateDir: path.join(tmp, 'a test copy') });
  const s = await login.state();
  assert.equal(s.supported, false);
  assert.match(s.reason, /Only available in your main Branch Space/);
  await assert.rejects(login.set(true), /Only available in your main Branch Space/);
  await assert.rejects(login.set(false), /Only available in your main Branch Space/);
  assert.deepEqual(h.asked, []);
});

test('without systemd the desktop\'s own list is used; without a desktop either, it says it is not available', async () => {
  const h = makeHome('desktop', { systemd: false });
  const login = h.make({ env: { PATH: '/usr/bin', XDG_CURRENT_DESKTOP: 'XFCE' } });
  const entry = path.join(h.homedir, '.config', 'autostart', 'branch-space.desktop');
  assert.equal((await login.set(true)).on, true);
  assert.match(fs.readFileSync(entry, 'utf8'), /^Exec=\/bin\/sh /m);
  // Switched off in the desktop's own settings:
  fs.appendFileSync(entry, 'Hidden=true\n');
  assert.equal((await login.state()).on, false);
  await login.set(false);
  assert.ok(!fs.existsSync(entry));

  const none = h.make({ env: { PATH: '/usr/bin' } });
  const s = await none.state();
  assert.equal(s.supported, false);
  assert.match(s.reason, /Not available on this computer/);
  await assert.rejects(none.set(true), /Not available on this computer/);
});

test('with systemd there, an entry left in the desktop\'s list goes, so it never starts twice', async () => {
  const h = makeHome('both');
  const env = { PATH: '/usr/bin', XDG_CURRENT_DESKTOP: 'GNOME' };
  const entry = path.join(h.homedir, '.config', 'autostart', 'branch-space.desktop');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, '[Desktop Entry]\n');
  const login = h.make({ env });
  assert.equal((await login.state()).on, true);
  await login.set(true);
  assert.ok(!fs.existsSync(entry));
  assert.equal(h.service.on, true);
});

test('not available yet on Windows', async () => {
  const h = makeHome('windows');
  const s = await h.make({ platform: 'win32' }).state();
  assert.equal(s.supported, false);
  assert.equal(s.reason, 'Not available on Windows yet.');
  assert.deepEqual(h.asked, []);
});

test('it says when another copy, or one that is gone, starts at login, and when a sign-in will be missing', async () => {
  const h = makeHome('other');
  await h.make().set(true);
  const other = h.make({ method: { ...h.method, folder: '/elsewhere', script: '/elsewhere/bin/branch-space.js' } });
  assert.match((await other.state()).note, /starts another copy of Branch Space.*app\. Turn this off and on again/);
  // Started in a way that can't be repeated (npm run dev): it can be turned off there, not on.
  const dev = h.make({ method: null });
  assert.equal((await dev.state()).on, true);
  assert.equal((await dev.set(false)).canTurnOn, false);
  await assert.rejects(dev.set(true), /Start Branch Space with the branch-space command/);

  await h.make().set(true);
  fs.rmSync(h.appDir, { recursive: true });
  assert.match((await h.make().state()).note, /It will not work the next time you log in/);

  const token = makeHome('token').make({ env: { PATH: '/usr/bin', GH_TOKEN: 'ghp_x' } });
  assert.equal((await token.state()).note, null); // only matters once it is on
  await token.set(true);
  assert.match((await token.state()).note, /GH_TOKEN/);
  assert.doesNotMatch((await token.state()).note, /ghp_x/);
});

// ---- on a Mac --------------------------------------------------------------------------------------------------------

/** A made-up home folder on a Mac, with a stand-in for launchctl. `words`: how that version of macOS says off and on. */
function makeMac(name, { words = ['disabled', 'enabled'] } = {}) {
  const h = makeHome(name);
  const asked = [];
  const mac = { off: false, refuse: false, silent: false };
  const run = async (cmd, args) => {
    assert.equal(cmd, 'launchctl');
    asked.push(args.join(' '));
    if (args[0] === 'print-disabled') {
      if (mac.silent) return { code: 113, out: '', err: 'Could not find domain for' };
      return { code: 0, out: `disabled services = {\n\t"com.example.other" => ${words[0]}\n\t"${AGENT}" => ${words[mac.off ? 0 : 1]}\n}\n`, err: '' };
    }
    assert.equal(args[0], 'enable');
    if (mac.refuse) return { code: 1, out: '', err: 'Operation not permitted' };
    mac.off = false;
    return { code: 0, out: '', err: '' };
  };
  const make = (more = {}) => h.make({ platform: 'darwin', run, uid: 501, ...more });
  return { ...h, asked, mac, make, agent: path.join(h.homedir, 'Library', 'LaunchAgents', `${AGENT}.plist`) };
}

test('on a Mac, turning it on and off writes and removes its file for the next login, and starts or stops nothing', async () => {
  const m = makeMac('mac');
  const login = m.make({ env: { PATH: '/opt/homebrew/bin:/usr/bin', ANTHROPIC_API_KEY: 'sk-ant-secret' } });
  const off = { supported: true, on: false, canTurnOn: true, reason: null, note: null, about: null };
  assert.deepEqual(await login.state(), off);

  const on = await login.set(true);
  assert.match(on.about, /System Settings → General → Login Items/);
  assert.deepEqual(on, { ...off, on: true, about: on.about });
  assert.ok(fs.readFileSync(m.agent, 'utf8').includes('login/start.sh'));
  assert.equal(fs.statSync(m.agent).mode & 0o022, 0); // the Mac ignores a file others can change
  assert.match(fs.readFileSync(login.script, 'utf8'), /\/opt\/homebrew\/bin/);
  assert.doesNotMatch(fs.readFileSync(login.script, 'utf8') + fs.readFileSync(m.agent, 'utf8'), /sk-ant-secret/);

  assert.deepEqual(await login.set(false), off);
  assert.ok(!fs.existsSync(m.agent));
  assert.ok(!fs.existsSync(login.script));
  assert.deepEqual([...new Set(m.asked)], ['print-disabled gui/501']);
});

test('on a Mac that has it switched off, the switch shows off, and turning it on allows it again', async () => {
  for (const words of [['disabled', 'enabled'], ['true', 'false']]) {
    const m = makeMac(`mac-off-${words[0]}`, { words });
    const login = m.make();
    await login.set(true);
    m.mac.off = true;
    assert.equal((await login.state()).on, false);
    assert.equal((await login.set(true)).on, true);
    assert.ok(m.asked.includes(`enable gui/501/${AGENT}`));

    // The Mac refuses: said plainly, and nothing is left behind.
    Object.assign(m.mac, { off: true, refuse: true });
    await assert.rejects(login.set(true), /could not be set to start when you log in\. The computer said: Operation not permitted/);
    assert.ok(!fs.existsSync(m.agent));
    assert.ok(!fs.existsSync(login.script));
  }
});

test('on a Mac that doesn\'t answer (over ssh, for example), its file is what counts', async () => {
  const m = makeMac('mac-silent');
  m.mac.silent = true;
  assert.equal((await m.make().set(true)).on, true);
  assert.equal((await m.make().set(false)).on, false);
});

test('on a Mac, a copy in a guarded folder comes with a warning', async () => {
  const m = makeMac('mac-guarded');
  const folder = path.join(m.homedir, 'Documents', 'branch-space');
  const script = path.join(folder, 'scripts', 'self-host.sh');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, '');
  const guarded = await m.make({ method: { way: 'self-host', folder, script, port: 3001, runner: null } }).set(true);
  assert.equal(guarded.on, true);
  assert.match(guarded.note, /Branch Space is in .*Documents.*your Mac guards that place.*Move it somewhere else/);
  assert.equal((await m.make().set(true)).note, null);
});

test('a test copy on a Mac never changes what starts at login', async () => {
  const m = makeMac('mac-test-copy');
  const login = m.make({ stateDir: path.join(tmp, 'a test copy on a mac') });
  assert.equal((await login.state()).supported, false);
  await assert.rejects(login.set(true), /Only available in your main Branch Space/);
  assert.ok(!fs.existsSync(m.agent));
  assert.deepEqual(m.asked, []);
});
