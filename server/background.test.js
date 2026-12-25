// `branch-space --background` and `--stop` (background.js, running.js, stopApp.js): run with npm test. Starts real
// servers, each with a made-up home folder and on free ports, never the person's own Branch Space or port 3001.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { projectId } from './project.js';
import { parseLog } from './appLog.js';
import { busyWords, startedText, stopRunning } from './background.js';
import { alreadyRunning, bornOf, findRunning, noteRunning, readNote, runningNotes } from './running.js';
import { allUnder, answerStop, startedBy } from './stopApp.js';
import { followDesktop, parseEnvironment, takeDesktopSettings } from './desktopEnv.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const posix = process.platform !== 'win32';

const portIsFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });

/** A port that is free, with the next ones free too. (Far from 3001 and the ones after it.) */
async function freePorts() {
  for (;;) {
    const port = 20000 + Math.floor(Math.random() * 30000);
    if ((await Promise.all([0, 1, 2, 3].map((i) => portIsFree(port + i)))).every(Boolean)) return port;
  }
}

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await check();
    if (got) return got;
    await sleep(100);
  }
  throw new Error('timed out');
}

/** The headers with the login token of the Branch Space keeping its things in `state` (see loginToken.js). */
function authOf(state) {
  try {
    return { authorization: `Bearer ${fs.readFileSync(path.join(state, 'token'), 'utf8').trim()}` };
  } catch {
    return {};
  }
}

/** What the Branch Space on `port` says about itself; with the login token of `state`, which adds the open projects. */
async function hello(port, state = null) {
  try {
    return await (await fetch(`http://127.0.0.1:${port}/api/hello`, { headers: state ? authOf(state) : {}, signal: AbortSignal.timeout(2000) })).json();
  } catch {
    return null;
  }
}

/** A POST to the Branch Space on `port`, with the login token of `state` when given. */
const post = (port, url, body, type = 'application/json', state = null) =>
  fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'Content-Type': type, ...(state ? authOf(state) : {}) }, body: JSON.stringify(body) });

/** The address printed for the Branch Space on `port`: with its login token. */
const printedAt = (port) => `http://127\\.0\\.0\\.1:${port}/\\?token=[\\w-]+`;

/** The environment for a command: a made-up HOME, and nothing from the Branch Space running these tests. */
function envFor(home, extra = {}) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('BRANCH_SPACE_')) delete env[name];
  for (const name of ['REPO', 'PORT', 'DATA_DIR', 'CLONE_DIR', 'BRANCH', 'RUNNER']) delete env[name];
  return { ...env, HOME: home, CLAUDE_BIN: 'false', REMOTE_SYNC_SECONDS: '0', PR_CHECK_SECONDS: '0', BRANCH_SPACE_UPDATE_CHECK_MINUTES: '0', BRANCH_SPACE_NO_OPEN: '1', ...extra };
}

/** Run a command to its end, without a terminal: { code, out }. Each gets 60 seconds. */
function run(cmd, args, env) {
  const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return new Promise((resolve) => child.on('exit', (code) => setTimeout(() => resolve({ code, out }), 20)));
}

let tmp, repo, app;
const command = (args, env, file = path.join(app, 'bin', 'branch-space.js')) => run(process.execPath, [file, ...args], env);
const newHome = (name) => {
  const home = path.join(tmp, `${name} home`); // (with a space)
  fs.mkdirSync(home);
  return home;
};
const logOf = (home) => parseLog(fs.readFileSync(path.join(home, '.branch-space', 'logs', 'app.log'), 'utf8'));

/** The log, or nothing while it is not there or is being written. */
function safeLog(home) {
  try {
    return logOf(home);
  } catch {
    return [];
  }
}

/** A copy of the app in `dir`, with a stand-in web page; its packages come from this copy. */
function copyApp(dir) {
  fs.mkdirSync(dir);
  fs.cpSync(path.join(appDir, 'bin'), path.join(dir, 'bin'), { recursive: true });
  fs.cpSync(path.join(appDir, 'server'), path.join(dir, 'server'), { recursive: true, filter: (f) => !f.endsWith('.test.js') });
  fs.copyFileSync(path.join(appDir, 'package.json'), path.join(dir, 'package.json'));
  fs.symlinkSync(path.join(appDir, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<!doctype html><title>Branch Space</title>');
  return dir;
}

async function makeRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  await git(['add', 'a.txt'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: dir });
  return dir;
}

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-background-')));
  repo = await makeRepo(path.join(tmp, 'a project'));
  app = copyApp(path.join(tmp, 'the app'));
});

after(() => {
  // Whatever a failed test left running.
  for (const name of fs.readdirSync(tmp)) {
    for (const note of [...runningNotes(path.join(tmp, name, '.branch-space')), ...runningNotes(path.join(tmp, name))]) {
      try {
        process.kill(posix ? -note.pid : note.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A stand-in for a running Branch Space; `onStop(body)` answers { status, body }. Notes every request. */
function fakeBranchSpace(port, { home, onStop = () => ({ status: 404, body: {} }) } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (c) => (text += c));
    req.on('end', () => {
      requests.push(`${req.method} ${req.url.split('?')[0]}${text ? ` ${text}` : ''}`);
      const answer = req.url.split('?')[0] === '/api/hello' ? { status: 200, body: { app: 'branch-space', mode: 'host', home, projects: [] } } : onStop(text ? JSON.parse(text) : {});
      res.writeHead(answer.status, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify(answer.body));
      if (answer.body.stopping) server.close();
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, requests })));
}

// ---- started and stopped for real ---------------------------------------------------------------------------------

test('started in the background it keeps running, is not started twice, and is stopped again', async () => {
  const home = newHome('first');
  const env = envFor(home);
  const port = await freePorts();
  const first = await command(['--background', '--port', String(port), repo], env);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, new RegExp(`is running in the background: ${printedAt(port)}\n`));
  assert.match(first.out, /To stop it, run: branch-space --stop\n/);
  const said = await hello(port, path.join(home, '.branch-space'));
  assert.equal(said.home, path.join(home, '.branch-space'));
  assert.deepEqual(said.projects.map((p) => p.id), [projectId(repo)]);

  // Again, also when another port is asked for: the one that runs is named, and no second one starts.
  for (const p of [port, port + 2]) {
    const again = await command(['--background', '--port', String(p)], env);
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, new RegExp(`already running at http://127\\.0\\.0\\.1:${port}`));
    assert.match(again.out, /To stop it, run: branch-space --stop/);
  }
  assert.equal(await hello(port + 1), null);
  assert.equal(await hello(port + 2), null);

  const [note] = runningNotes(path.join(home, '.branch-space'));
  const stopped = await command(['--stop'], env); // (found by its note: the port isn't one of the usual ones)
  assert.equal(stopped.code, 0, stopped.out);
  assert.match(stopped.out, /Branch Space has stopped\./);
  assert.equal(await hello(port), null);
  assert.equal(bornOf(note.pid), null);
  assert.deepEqual(fs.readdirSync(path.join(home, '.branch-space', 'running')), []);

  // Everything is in the app log, once, and stopping on purpose is no error.
  const log = logOf(home);
  const count = (re) => log.filter((e) => re.test(e.text)).length;
  assert.equal(count(/^Branch Space [\d.]+: http/), 1);
  assert.equal(count(/^branch-space: opened /), 1);
  assert.equal(count(/^branch-space: stopping, as asked/), 1);
  assert.deepEqual(log.filter((e) => e.level === 'error'), []);

  const nothing = await command(['--stop', '--port', String(port)], env);
  assert.equal(nothing.code, 1);
  assert.match(nothing.out, /so nothing was stopped/);
});

test('with a public address set, the start prints the login link on it next to the one on this computer', async () => {
  const home = newHome('public');
  const env = envFor(home);
  const port = await freePorts();
  fs.mkdirSync(path.join(home, '.branch-space'), { recursive: true });
  fs.writeFileSync(path.join(home, '.branch-space', 'public-url'), 'https://bs.example.org\n');
  const first = await command(['--background', '--port', String(port), repo], env);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, new RegExp(`is running in the background:\n {2}this computer: +${printedAt(port)}\n {2}public address, for other devices: https://bs\\.example\\.org/\\?token=[\\w-]+\n`));
  // The server's own startup line too (it is in the app log), and the command when it finds it running already.
  const log = logOf(home).map((e) => e.text);
  assert.ok(log.some((t) => new RegExp(`^branch-space: this computer: +${printedAt(port)}$`).test(t)), log.join('\n'));
  assert.ok(log.some((t) => /^branch-space: public address, for other devices: https:\/\/bs\.example\.org\/\?token=[\w-]+$/.test(t)));
  const again = await command(['--background', '--port', String(port)], env);
  assert.match(again.out, new RegExp(`already running at ${printedAt(port)}`));
  assert.match(again.out, /\n {2}public address, for other devices: https:\/\/bs\.example\.org\/\?token=[\w-]+\n/);
  assert.equal((await command(['--stop'], env)).code, 0);
});

test('a start that fails is reported with its reason, and leaves nothing running', async () => {
  const home = newHome('fails');
  const port = await freePorts();
  // The server can't start at all.
  const broken = copyApp(path.join(tmp, 'a broken app'));
  fs.writeFileSync(path.join(broken, 'server', 'index.js'), "throw new Error('the engine is missing')");
  const r = await command(['--background', '--port', String(port)], envFor(home), path.join(broken, 'bin', 'branch-space.js'));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /could not be started in the background/);
  assert.match(r.out, /the engine is missing/);
  assert.doesNotMatch(r.out, /is running in the background/);
  assert.deepEqual(runningNotes(path.join(home, '.branch-space')), []);
  // A part of the command itself is missing: not even the app log gets to hear of it by itself.
  fs.writeFileSync(path.join(broken, 'server', 'index.js'), '');
  fs.appendFileSync(path.join(broken, 'bin', 'useHome.js'), "\nif (process.env.BRANCH_SPACE_STARTED) throw new Error('half an update');\n");
  const half = await command(['--background', '--port', String(port)], envFor(home), path.join(broken, 'bin', 'branch-space.js'));
  assert.equal(half.code, 1, half.out);
  assert.match(half.out, /half an update/);
  assert.equal(logOf(home).filter((e) => /half an update/.test(e.text)).length, 1);
  // A folder that isn't a project is said straight away.
  const wrong = await command(['--background', path.join(tmp, 'nowhere')], envFor(home));
  assert.equal(wrong.code, 1);
  assert.match(wrong.out, /There is no folder at/);
});

test('while Claude works, stopping is refused without a terminal; with --force Claude is ended too', { skip: !posix }, async () => {
  const home = newHome('busy');
  const port = await freePorts();
  const pidFile = path.join(tmp, 'claude.pid');
  const claude = path.join(tmp, 'claude');
  // (Doesn't listen when asked to end, as a worst case.)
  fs.writeFileSync(claude, `#!/bin/sh\ncase "$*" in *--version*) exit 0;; esac\ntrap '' TERM\necho $$ > '${pidFile}'\nwhile :; do sleep 0.2; done\n`, { mode: 0o755 });
  const env = envFor(home, { CLAUDE_BIN: claude, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e.x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e.x' });
  assert.equal((await command(['--background', '--port', String(port), repo], env)).code, 0);
  const started = await post(port, `/api/p/${projectId(repo)}/branches`, { from: 'main', name: 'work', prompt: 'Do something' }, undefined, path.join(home, '.branch-space'));
  assert.equal(started.status, 200, await started.clone().text());
  const claudePid = await until(() => fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8')));

  const refused = await command(['--stop'], env);
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /Claude is working on 1 thing, so Branch Space was not stopped/);
  assert.match(refused.out, /branch-space --stop --force/);
  assert.ok(await hello(port));
  assert.ok(bornOf(claudePid));

  const forced = await command(['--stop', '--force'], env);
  assert.equal(forced.code, 0, forced.out);
  assert.match(forced.out, /has stopped/);
  assert.equal(await hello(port), null);
  assert.equal(bornOf(claudePid), null, 'Claude does not work on by itself');
});

test('a test copy and the usual one are each stopped only by their own command', async () => {
  const home = newHome('both');
  const testHome = path.join(tmp, 'a test copy');
  const env = envFor(home);
  const port = await freePorts();
  assert.equal((await command(['--background', '--port', String(port)], env)).code, 0);
  const copy = await command(['--background', '--port', String(port), '--home', testHome], env);
  assert.equal(copy.code, 0, copy.out);
  assert.ok(copy.out.includes(`To stop it, run: branch-space --stop --home '${testHome}'`));
  assert.equal((await hello(port)).testCopy, false);
  assert.equal((await hello(port + 1)).home, testHome);

  // The test copy's switch is off limits, and it has no service to turn on.
  const login = await (await fetch(`http://127.0.0.1:${port + 1}/api/login-start`, { headers: authOf(testHome) })).json();
  assert.equal(login.supported, false);
  assert.equal((await post(port + 1, '/api/login-start', { on: true }, undefined, testHome)).status, 400);
  // Neither with the usual one's login token: each copy has its own.
  assert.equal((await post(port + 1, '/api/login-start', { on: true }, undefined, path.join(home, '.branch-space'))).status, 401);

  // The usual command, told the test copy's port: no.
  const wrong = await command(['--stop', '--force', '--port', String(port + 1)], env);
  assert.equal(wrong.code, 1, wrong.out);
  assert.match(wrong.out, /nothing was stopped/);
  assert.ok(await hello(port + 1));
  // Asking the server itself for another copy, or from a web page (which can't send JSON unasked), changes nothing.
  assert.equal((await post(port + 1, '/api/stop', { home: path.join(home, '.branch-space'), force: true }, undefined, testHome)).status, 400);
  assert.equal((await post(port + 1, '/api/stop', { home: testHome, force: true }, 'text/plain', testHome)).status, 400);
  // And without its login token (another user account on this computer), nothing at all.
  assert.equal((await post(port + 1, '/api/stop', { home: testHome, force: true })).status, 401);

  const testStop = await command(['--stop', '--home', testHome], env);
  assert.equal(testStop.code, 0, testStop.out);
  assert.equal(await hello(port + 1), null);
  assert.ok(await hello(port), 'the usual one still runs');
  // Now only the usual one is left: the test copy's command finds nothing of its own.
  const none = await command(['--stop', '--home', testHome], env);
  assert.match(none.out, /not running/);
  assert.ok(await hello(port));
  assert.equal((await command(['--stop'], env)).code, 0);
  assert.equal(await hello(port), null);
});

test('restarting for an update keeps working in the background, and at login no second copy starts', async () => {
  const home = newHome('update');
  const port = await freePorts();
  const restarting = copyApp(path.join(tmp, 'a restarting app'));
  // The server asks once for a restart (as "Update app" does when the new version is installed already).
  const real = fs.readFileSync(path.join(restarting, 'server', 'index.js'), 'utf8');
  fs.writeFileSync(path.join(restarting, 'server', 'index.js'), `${real}
app._router.stack.unshift(...(() => { const r = express.Router(); r.get('/test-restart', (_q, s) => { s.end(); fs.writeFileSync(reopenFile, JSON.stringify({ projects: [], download: false })); setTimeout(() => process.exit(75), 50); }); return r.stack; })());
`);
  const file = path.join(restarting, 'bin', 'branch-space.js');
  const env = envFor(home);
  assert.equal((await command(['--background', '--port', String(port)], env, file)).code, 0);
  const [note] = runningNotes(path.join(home, '.branch-space'));
  await fetch(`http://127.0.0.1:${port}/test-restart`).catch(() => {}); // it may exit before the reply is complete
  // Wait for the condition, not the clock: the restart message, then the server answering again (a slow machine
  // takes longer, so the limit is generous).
  await until(() => safeLog(home).some((e) => /starting the new version/.test(e.text)), 60000);
  await until(() => hello(port), 60000);
  assert.equal(readNote(note.pid, path.join(home, '.branch-space')).port, port); // the same program runs it still

  // What the login service runs, while it is running already:
  const login = await command(['--no-open'], { ...env, BRANCH_SPACE_STARTED: 'login' }, file);
  assert.equal(login.code, 0);
  // The login command's line is in the log somewhere, not necessarily last: the restarted server's own lines reach the
  // log through the background parent, which on a busy machine can write one after the login command's line.
  await until(() => safeLog(home).some((e) => /already running at .*, so it was not started again/.test(e.text)));
  assert.equal(runningNotes(path.join(home, '.branch-space')).length, 1);
  const stopped = await command(['--stop'], env, file);
  assert.equal(stopped.code, 0, stopped.out);
});

test('npm run self-host works the same: in the background, through an update, and stopped', { skip: !posix }, async () => {
  const home = newHome('self');
  const port = await freePorts();
  const own = path.join(tmp, 'own repo');
  copyApp(own);
  fs.rmSync(path.join(own, 'node_modules'));
  fs.rmSync(path.join(own, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(own, 'scripts'));
  fs.copyFileSync(path.join(appDir, 'scripts', 'self-host.sh'), path.join(own, 'scripts', 'self-host.sh'));
  await git(['init', '-q', '-b', 'main'], { cwd: own });
  await git(['add', '.'], { cwd: own });
  await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: own });
  // Stand-ins for installing and building.
  const tools = path.join(tmp, 'self tools');
  fs.mkdirSync(tools);
  fs.writeFileSync(path.join(tools, 'npm'), `#!/bin/sh\n[ -e node_modules ] || ln -s '${path.join(appDir, 'node_modules')}' node_modules\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(tools, 'npx'), '#!/bin/sh\nmkdir -p dist && echo page > dist/index.html\n', { mode: 0o755 });
  const env = envFor(home, { PATH: `${tools}:${process.env.PATH}`, PORT: String(port), RUNNER: path.join(home, '.branch-space', 'runner') });
  const script = path.join(own, 'scripts', 'self-host.sh');

  const first = await run('bash', [script, '--background'], env);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, new RegExp(`is running in the background: ${printedAt(port)}\n`));
  const state = path.join(home, '.branch-space');
  const [note] = runningNotes(state);
  assert.equal(note.way, 'self-host');
  const again = await run('bash', [script, '--background'], env);
  assert.match(again.out, /already running at/);
  // Started at login while it runs: it leaves the running one, and the pinned copy under it, alone.
  const login = await run('bash', [script], { ...env, BRANCH_SPACE_STARTED: 'login' });
  assert.equal(login.code, 0, login.out);
  assert.match(logOf(home).at(-1).text, /so it was not started again/);

  // "Update app": the script moves to the newer version and starts the server again.
  fs.writeFileSync(path.join(own, 'new.txt'), 'new');
  await git(['add', 'new.txt'], { cwd: own });
  await git([...ID, 'commit', '-q', '-m', 'the newer version'], { cwd: own });
  const update = await post(port, '/api/update', {}, undefined, state);
  assert.equal(update.status, 200, await update.clone().text());
  await until(() => logOf(home).some((e) => /Runner on main at .* the newer version/.test(e.text)));
  await until(() => hello(port));
  assert.deepEqual(runningNotes(state).map((n) => n.pid), [note.pid]);

  const stopped = await command(['--stop'], env);
  assert.equal(stopped.code, 0, stopped.out);
  assert.equal(await hello(port), null);
  assert.equal(bornOf(note.pid), null);
  assert.deepEqual(fs.readdirSync(path.join(state, 'running')), []);
  // Nothing twice in the log, and no errors.
  const log = logOf(home);
  assert.equal(log.filter((e) => /Runner on main at .* first/.test(e.text)).length, 1);
  assert.equal(log.filter((e) => new RegExp(`^branch-space: ${printedAt(port)}$`).test(e.text)).length, 2); // once for each start
  assert.deepEqual(log.filter((e) => e.level === 'error' && !/^Preparing worktree/.test(e.text)), []); // (git says that as if it were one)
});

// ---- stopping, with stand-ins --------------------------------------------------------------------------------------

/** stopRunning with what it prints kept. */
async function stopWith(options) {
  const said = [];
  const asked = [];
  const code = await stopRunning({
    waitMs: 5000, say: (t) => said.push(t), complain: (t) => said.push(t), ...options,
    ask: options.answer === undefined ? null : async (q) => (asked.push(q), options.answer),
  });
  return { code, said: said.join('\n'), asked };
}

test('in a terminal it warns and asks before interrupting; "no" leaves it running', async () => {
  const home = path.join(tmp, 'asks');
  const port = await freePorts();
  const busy = { claude: 2, commands: 1 };
  const { server, requests } = await fakeBranchSpace(port, {
    home, onStop: (body) => (body.force ? { status: 200, body: { stopping: true } } : { status: 409, body: { busy } }),
  });
  try {
    const no = await stopWith({ home, testCopy: true, port, answer: false });
    assert.equal(no.code, 1);
    assert.deepEqual(no.asked, ['Claude is working on 2 things and 1 command is running. Stopping Branch Space now interrupts that. Stop it anyway?']);
    assert.match(no.said, /keeps running/);
    assert.ok(!requests.some((r) => r.includes('"force":true')));
    const yes = await stopWith({ home, testCopy: true, port, answer: true });
    assert.equal(yes.code, 0, yes.said);
    assert.ok(requests.some((r) => r.includes('"force":true')));
  } finally {
    server.close();
  }
});

test('another Branch Space and other programs on the port are never asked to stop', async () => {
  const home = path.join(tmp, 'mine');
  const port = await freePorts();
  const other = await fakeBranchSpace(port, { home: path.join(tmp, 'theirs') });
  const seen = [];
  const stranger = http.createServer((req, res) => (seen.push(`${req.method} ${req.url.split('?')[0]}`), res.end('{"app":"something else"}')));
  await new Promise((r) => stranger.listen(port + 1, '127.0.0.1', r));
  try {
    const r = await stopWith({ home, testCopy: true, port, force: true });
    assert.equal(r.code, 0);
    assert.match(r.said, /not running/);
    assert.match(r.said, /Another one runs at .*It was left alone/);
    for (const p of [port, port + 1]) assert.equal((await stopWith({ home, testCopy: true, port: p, onlyPort: true, force: true })).code, 1);
    assert.deepEqual([...new Set([...other.requests, ...seen])], ['GET /api/hello']);
  } finally {
    other.server.close();
    stranger.close();
  }
});

test('an older running copy, or two at once, is explained', async () => {
  const home = path.join(tmp, 'older');
  const port = await freePorts();
  const one = await fakeBranchSpace(port, { home });
  const two = await fakeBranchSpace(port + 1, { home });
  try {
    const many = await stopWith({ home, port });
    assert.equal(many.code, 1);
    assert.match(many.said, new RegExp(`runs more than once: .*:${port}, .*:${port + 1}\\. .*--stop --port ${port}`));
    const old = await stopWith({ home, port, onlyPort: true });
    assert.equal(old.code, 1);
    assert.match(old.said, /older version.*Ctrl-C/);
  } finally {
    one.server.close();
    two.server.close();
  }
});

test('a background copy that runs an older version (trying an old branch) can be stopped too', { skip: !posix }, async () => {
  const home = path.join(tmp, 'old version');
  const port = await freePorts();
  const file = path.join(tmp, 'old server.mjs');
  fs.writeFileSync(file, `import http from 'node:http';
http.createServer((req, res) => {
  const hello = req.url.split('?')[0] === '/api/hello';
  res.writeHead(hello ? 200 : 404, { Connection: 'close' });
  res.end(JSON.stringify(hello ? { app: 'branch-space', mode: 'host', home: ${JSON.stringify(home)}, projects: [{ busy: 1 }] } : { error: 'Unknown request' }));
}).listen(${port}, '127.0.0.1');`);
  // As scripts/self-host.sh runs it: a shell that waits for the server, and leaves the note.
  const shell = spawn('bash', ['-c', '"$0" "$1"; exit', process.execPath, file], { stdio: 'ignore', detached: true });
  const ended = new Promise((r) => shell.on('exit', r));
  noteRunning({ home, pid: shell.pid, port, way: 'self-host' });
  await until(() => hello(port));
  const busy = await stopWith({ home, port });
  assert.equal(busy.code, 1);
  assert.match(busy.said, /Claude is working on 1 thing, so Branch Space was not stopped/);
  const r = await stopWith({ home, port, force: true });
  assert.equal(r.code, 0, r.said);
  await ended;
  assert.equal(await hello(port), null);
});

test('while it starts or updates itself, stopping waits for another time and nothing new starts', { skip: !posix }, async () => {
  const home = path.join(tmp, 'updating');
  const port = await freePorts();
  const child = spawn('sleep', ['60']);
  const ended = new Promise((r) => child.on('exit', r));
  noteRunning({ home, pid: child.pid, port });
  const r = await stopWith({ home, port });
  assert.equal(r.code, 1);
  assert.match(r.said, /starting or updating itself right now/);
  assert.equal(child.exitCode, null);
  assert.match(await alreadyRunning({ home, port }), /starting or updating itself/);
  assert.equal(await alreadyRunning({ home, port, except: child.pid }), null);
  assert.equal((await stopWith({ home, port, force: true })).code, 0);
  await ended;
});

test('a server started with node server/index.js on another port is found by --stop through its note', { skip: !posix }, async () => {
  const home = newHome('direct');
  const state = path.join(home, '.branch-space');
  const port = await freePorts();
  const env = envFor(home, { BRANCH_SPACE_HOME: state, PORT: String(port) });
  const server = spawn(process.execPath, [path.join(app, 'server', 'index.js')], { env, stdio: 'ignore' });
  const ended = new Promise((r) => server.on('exit', r));
  try {
    await until(() => hello(port));
    assert.equal(readNote(server.pid, state)?.port, port);
    // Looking starts at 3001, far from this port: only the note leads there.
    const r = await command(['--stop', '--home', state], env);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /has stopped/);
    await ended;
    assert.equal(await hello(port), null);
    assert.equal(readNote(server.pid, state), null);
  } finally {
    server.kill();
  }
});

test('when nothing is found, --stop says which ports it looked at', async () => {
  const home = path.join(tmp, 'nothing-found');
  const r = await stopWith({ home, testCopy: true, port: 3001 });
  assert.equal(r.code, 0);
  assert.match(r.said, /Looked at ports 3001 to 3020/);
  assert.match(r.said, /--port <number>/);
});

test('a note left by a crash, or whose number another program has now, is thrown away', async () => {
  const home = path.join(tmp, 'notes');
  noteRunning({ home, port: 5 });
  assert.deepEqual(runningNotes(home).map((n) => [n.pid, n.port]), [[process.pid, 5]]);
  const file = path.join(home, 'running', `${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), born: 'before the computer restarted' }));
  assert.deepEqual(runningNotes(home), []);
  assert.ok(!fs.existsSync(file));
  assert.deepEqual(await findRunning({ home, port: await freePorts(), span: 1 }), { copies: [], starting: [], others: [] });
});

// ---- the words and the small parts -----------------------------------------------------------------------------------

test('the command says what does not go together', async () => {
  const env = envFor(newHome('words'));
  for (const args of [['--background', '--stop'], ['--force'], ['--stop', repo]]) {
    const r = await command(args, env);
    assert.equal(r.code, 2, r.out);
  }
  const help = await command(['--help'], env);
  for (const option of ['--background', '--stop', '--force']) assert.ok(help.out.includes(option), option);
  assert.equal(busyWords({ claude: 1, commands: 0 }), 'Claude is working on 1 thing');
  assert.equal(busyWords({ claude: 0, commands: 2 }), '2 commands are running');
  assert.match(startedText({ port: 4, home: '/x', testCopy: false }), /http:\/\/127\.0\.0\.1:4\/\n.*\nTo stop it, run: branch-space --stop$/);
  // With the login token of its folder in the address, so the page opens logged in.
  const withToken = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-started-'));
  fs.writeFileSync(path.join(withToken, 'token'), 'abcdefghijklmnopqrstuvwxyz012345\n');
  assert.match(startedText({ port: 4, home: withToken, testCopy: false }), /http:\/\/127\.0\.0\.1:4\/\?token=abcdefghijklmnopqrstuvwxyz012345\n/);
  fs.rmSync(withToken, { recursive: true, force: true });
});

test('a request to stop is only followed for its own folder, and while busy only with force', () => {
  const free = { claude: 0, commands: 0 };
  const busy = { claude: 0, commands: 1 };
  assert.equal(answerStop({ home: '/a' }, { ownHome: '/a', busy: free }).stop, true);
  for (const body of [undefined, {}, { home: '' }, { home: '/b' }, { home: ['/a'] }, { force: true }]) {
    assert.equal(answerStop(body, { ownHome: '/a', busy: free }).status, 400);
  }
  assert.deepEqual(answerStop({ home: '/a' }, { ownHome: '/a', busy }), { status: 409, body: { busy }, stop: false });
  assert.equal(answerStop({ home: '/a', force: 'yes' }, { ownHome: '/a', busy }).stop, false);
  assert.equal(answerStop({ home: '/a', force: true }, { ownHome: '/a', busy }).stop, true);
});

test('ending Claude\'s work reaches what it started, not a viewer the person opened', () => {
  // 10: the server, in group 9. 11: Claude, 12 and 13: its command (a group of its own). 20: a viewer. 30: unrelated.
  const ps = ' 9 1 9\n 10 9 9\n 11 10 9\n 12 11 12\n 13 12 12\n 20 10 20\n 21 20 20\n 30 1 30\n';
  assert.deepEqual(startedBy(10, ps), [11, 12, 13]);
  assert.deepEqual(startedBy(10, ''), []);
  assert.deepEqual(allUnder(9, ps), [10, 11, 12, 13, 20, 21]);
});

test('started at login, it takes over the desktop\'s settings once they are there, and lets go of them', async () => {
  const found = parseEnvironment("DISPLAY=:0\nXAUTHORITY=$'/run/user/1/it\\'s here'\nSECRET=x\nnonsense\n");
  assert.deepEqual(found, { DISPLAY: ':0', XAUTHORITY: "/run/user/1/it's here", SECRET: 'x' });
  const env = { PATH: '/p', LANG: 'C' };
  const taken = new Set();
  assert.equal(takeDesktopSettings(env, { PATH: '/other' }, taken), false);
  assert.equal(takeDesktopSettings(env, found, taken), true);
  assert.deepEqual(env, { PATH: '/p', LANG: 'C', DISPLAY: ':0', XAUTHORITY: "/run/user/1/it's here" });
  assert.equal(takeDesktopSettings(env, {}, taken), false); // logged out of the desktop
  assert.deepEqual(env, { PATH: '/p', LANG: 'C' });

  const answers = ['', null, 'WAYLAND_DISPLAY=wayland-0\n'];
  const live = {};
  const stop = followDesktop(live, { ask: async () => (answers.length > 1 ? answers.shift() : answers[0]), soonMs: 10, laterMs: 10 });
  await until(() => live.WAYLAND_DISPLAY === 'wayland-0', 2000);
  stop();
});

test('a plain start next to a copy that is still updating warns and starts nothing', { skip: !posix }, async () => {
  const home = newHome('plain-while-updating');
  const port = await freePorts();
  const child = spawn('sleep', ['60']);
  const ended = new Promise((r) => child.on('exit', r));
  try {
    noteRunning({ home: path.join(home, '.branch-space'), pid: child.pid, port });
    const r = await command(['--no-open', '--port', String(port)], envFor(home, { BRANCH_SPACE_HOME: path.join(home, '.branch-space') }));
    assert.equal(r.code, 1);
    assert.match(r.out, /starting or updating itself right now, so no second copy was started/);
    assert.equal(await hello(port), null);
  } finally {
    child.kill();
    await ended;
  }
});
