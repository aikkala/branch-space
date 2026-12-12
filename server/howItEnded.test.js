// Every way Branch Space can end leaves a trace in the app log (howItEnded.js, running.js, bin/branch-space.js and
// the signals in server/index.js): run with npm test. Real servers run with made-up home folders, on free ports far
// from 3001; never the person's own Branch Space or ~/.branch-space.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatEntry, parseLog } from './appLog.js';
import { HANGUP_TEXT, endedUnexpectedlyText, killedText, lastSignOfLife, receivedText } from './howItEnded.js';
import { noteRunning, runningNotes } from './running.js';

delete process.env.BRANCH_SPACE_LOG_FILE; // (each made-up home keeps its own log)
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const posix = process.platform !== 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tmp, app;
before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-how-it-ended-')));
  app = copyApp(path.join(tmp, 'the app'));
});
after(() => {
  // Whatever a failed test left running.
  for (const name of fs.readdirSync(tmp)) {
    for (const note of runningNotes(path.join(tmp, name, '.branch-space'))) {
      try {
        process.kill(-note.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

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

const portIsFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
async function freePort() {
  for (;;) {
    const port = 20000 + Math.floor(Math.random() * 30000);
    if ((await Promise.all([0, 1, 2].map((i) => portIsFree(port + i)))).every(Boolean)) return port;
  }
}
async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await check();
    if (got) return got;
    await sleep(100);
  }
  throw new Error('timed out');
}
async function hello(port) {
  try {
    return await (await fetch(`http://127.0.0.1:${port}/api/hello`, { signal: AbortSignal.timeout(2000) })).json();
  } catch {
    return null;
  }
}

/** A made-up home folder: { home, state (its Branch Space folder), env (for the command) }. */
function newHome(name) {
  const home = path.join(tmp, `${name} home`);
  fs.mkdirSync(home);
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('BRANCH_SPACE_')) delete env[k];
  for (const k of ['REPO', 'PORT', 'DATA_DIR', 'CLONE_DIR', 'BRANCH', 'RUNNER']) delete env[k];
  Object.assign(env, { HOME: home, CLAUDE_BIN: 'false', REMOTE_SYNC_SECONDS: '0', PR_CHECK_SECONDS: '0', BRANCH_SPACE_UPDATE_CHECK_MINUTES: '0', BRANCH_SPACE_NO_OPEN: '1' });
  return { home, state: path.join(home, '.branch-space'), env };
}
const logOf = (state) => {
  try {
    return parseLog(fs.readFileSync(path.join(state, 'logs', 'app.log'), 'utf8'));
  } catch {
    return [];
  }
};
const notesIn = (state) => {
  try {
    return fs.readdirSync(path.join(state, 'running'));
  } catch {
    return [];
  }
};

/** Start the `branch-space` command as a person would (in its own process group, as in a terminal), until it answers. */
async function startCommand({ env }, file = path.join(app, 'bin', 'branch-space.js')) {
  const port = await freePort();
  const child = spawn(process.execPath, [file, '--no-open', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  child.stdout.resume();
  child.stderr.resume();
  const ended = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
  await until(() => hello(port));
  return { child, port, ended };
}
/** The process ids of the processes `pid` started. */
function childrenOf(pid) {
  return execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter(([, ppid]) => ppid === pid)
    .map(([p]) => p);
}

// ---- the words ------------------------------------------------------------------------------------------------------

test('each way of ending has plain words, and out of memory gets a hint', () => {
  assert.equal(killedText('SIGKILL'), 'Branch Space was stopped by the system (signal SIGKILL). This often means the computer ran out of memory.');
  assert.equal(killedText('SIGTERM'), 'Branch Space was stopped by the system (signal SIGTERM).');
  assert.deepEqual(receivedText('SIGHUP'), { level: 'warn', text: HANGUP_TEXT });
  assert.equal(HANGUP_TEXT, 'Branch Space stopped because the terminal it ran in was closed.');
  assert.equal(receivedText('SIGINT').level, 'info');
  assert.match(receivedText('SIGINT').text, /Ctrl-C/);
  assert.equal(receivedText('SIGTERM').level, 'info');
  assert.match(receivedText('SIGTERM').text, /logged out/);
  const at = new Date('2026-12-01T10:20:00Z');
  const text = endedUnexpectedlyText(at);
  assert.ok(text.startsWith(`The last run of Branch Space ended unexpectedly (last sign of life around ${at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}).`), text);
  assert.match(text, /ran out of memory/);
  assert.match(endedUnexpectedlyText(null), /^The last run of Branch Space ended unexpectedly\. /);
});

test('the last sign of life is the last entry of the log, or when the run started', () => {
  const file = path.join(tmp, 'sign of life', 'app.log');
  assert.equal(lastSignOfLife({ startedAt: 1000 }, file).getTime(), 1000); // no log yet
  assert.equal(lastSignOfLife({}, file), null);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    formatEntry({ at: new Date('2026-12-01T10:00:00Z'), source: 'server', text: 'started' }),
    formatEntry({ at: new Date('2026-12-01T11:30:00Z'), source: 'server', text: 'still here' }),
    '    and the rest of it, without a time\n',
  ].join(''));
  assert.equal(lastSignOfLife({ startedAt: Date.parse('2026-12-01T09:00:00Z') }, file).toISOString(), '2026-12-01T11:30:00.000Z');
  // (A note written after the last entry: the run started then.)
  assert.equal(lastSignOfLife({ startedAt: Date.parse('2026-12-01T12:00:00Z') }, file).toISOString(), '2026-12-01T12:00:00.000Z');
});

// ---- the "running" marker -----------------------------------------------------------------------------------------

test('a running marker left behind is reported once as an unexpected end, and one still running is not', () => {
  const state = path.join(tmp, 'marker', '.branch-space');
  const file = path.join(state, 'logs', 'app.log');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, formatEntry({ at: new Date('2026-12-01T11:30:00Z'), source: 'server', text: 'the last thing it said' }));
  noteRunning({ home: state, port: 5 });
  // This process runs: its marker stays, nothing is said.
  assert.deepEqual(runningNotes(state).map((n) => n.pid), [process.pid]);
  assert.equal(logOf(state).length, 1);
  // A marker whose process ended (here: one with the same number started later, as after the computer restarted).
  const marker = path.join(state, 'running', `${process.pid}.json`);
  fs.writeFileSync(marker, JSON.stringify({ ...JSON.parse(fs.readFileSync(marker, 'utf8')), born: 'gone', startedAt: Date.parse('2026-12-01T10:00:00Z') }));
  assert.deepEqual(runningNotes(state), []);
  assert.deepEqual(notesIn(state), []);
  const [, said] = logOf(state);
  assert.equal(said.level, 'error');
  assert.equal(said.text, endedUnexpectedlyText(new Date('2026-12-01T11:30:00Z')));
  // Said once only.
  assert.deepEqual(runningNotes(state), []);
  assert.equal(logOf(state).length, 2);
});

test('a server that notes a signal still ends by that signal, so the command sees what it saw before', { skip: !posix }, async () => {
  const script = path.join(tmp, 'ends.mjs');
  fs.writeFileSync(script, `import { endBySignal } from ${JSON.stringify(path.join(appDir, 'server', 'howItEnded.js'))};
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { console.log('noted ' + s); endBySignal(s); });
setInterval(() => {}, 1000);
console.log('ready');`);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (/ready/.test(out)) child.kill(sig);
    });
    const [code, signal] = await new Promise((r) => child.on('exit', (...a) => r(a)));
    assert.equal(signal, sig, `${sig}: ${code}`);
    assert.match(out, new RegExp(`noted ${sig}`));
  }
});

// ---- the real command and server ----------------------------------------------------------------------------------

test('a server ended by the system (out of memory) is in the log, with the hint', { skip: !posix }, async () => {
  const h = newHome('killed');
  const { child, port, ended } = await startCommand(h);
  const [server] = childrenOf(child.pid);
  assert.ok(server, 'the server runs');
  process.kill(server, 'SIGKILL');
  await ended;
  assert.equal(await hello(port), null);
  const errors = logOf(h.state).filter((e) => e.level === 'error');
  assert.deepEqual(errors.map((e) => e.text), [killedText('SIGKILL')]);
  assert.deepEqual(notesIn(h.state), []); // the command itself stopped cleanly
});

for (const [sig, level, words] of [
  ['SIGHUP', 'warn', /^Branch Space stopped because the terminal it ran in was closed\.$/],
  ['SIGINT', 'info', /Ctrl-C/],
  ['SIGTERM', 'info', /logged out/],
]) {
  test(`${sig} to everything (${sig === 'SIGHUP' ? 'the terminal closed' : sig === 'SIGINT' ? 'Ctrl-C' : 'logging out'}) is said once, and is no error`, { skip: !posix }, async () => {
    const h = newHome(`signal ${sig}`);
    const { child, port, ended } = await startCommand(h);
    process.kill(-child.pid, sig); // (as the terminal does: the command and the server get it at once)
    await ended;
    await sleep(700); // (anything said late would be in by now)
    assert.equal(await hello(port), null);
    const log = logOf(h.state);
    const said = log.filter((e) => words.test(e.text));
    assert.equal(said.length, 1, JSON.stringify(log));
    assert.equal(said[0].level, level);
    assert.deepEqual(log.filter((e) => e.level === 'error'), []);
    assert.deepEqual(notesIn(h.state), []);
  });
}

test('when everything is killed at once, the next start says the last run ended unexpectedly; updates and --stop do not', { skip: !posix }, async () => {
  const h = newHome('all at once');
  const first = await startCommand(h);
  assert.equal(notesIn(h.state).length, 1);
  process.kill(-first.child.pid, 'SIGKILL'); // (the out-of-memory killer taking the whole group: nobody writes a word)
  await first.ended;
  assert.equal(notesIn(h.state).length, 1); // left behind
  assert.deepEqual(logOf(h.state).filter((e) => e.level === 'error'), []);

  // The next start: an app whose server can be asked to restart, as "Update app" does.
  const restarting = copyApp(path.join(tmp, 'a restarting app'));
  const real = fs.readFileSync(path.join(restarting, 'server', 'index.js'), 'utf8');
  fs.writeFileSync(path.join(restarting, 'server', 'index.js'), `${real}
app._router.stack.unshift(...(() => { const r = express.Router(); r.get('/test-restart', (_q, s) => { s.end(); fs.writeFileSync(reopenFile, JSON.stringify({ projects: [], download: false })); setTimeout(() => process.exit(75), 50); }); return r.stack; })());
`);
  const file = path.join(restarting, 'bin', 'branch-space.js');
  const second = await startCommand(h, file);
  const log = logOf(h.state);
  const errors = log.filter((e) => e.level === 'error');
  assert.equal(errors.length, 1, JSON.stringify(errors));
  // Said first thing on the new start, with the time of the last thing the killed run wrote.
  const lastOfBefore = log[log.indexOf(errors[0]) - 1];
  assert.equal(errors[0].text, endedUnexpectedlyText(new Date(lastOfBefore.at)));
  assert.equal(notesIn(h.state).length, 1); // only the new run's

  // Restarting for an update, then --stop: clean stops, nothing more to report.
  await fetch(`http://127.0.0.1:${second.port}/test-restart`);
  await until(() => logOf(h.state).some((e) => /starting again|starting the new version/.test(e.text)));
  await until(() => hello(second.port));
  const stop = spawn(process.execPath, [file, '--stop'], { env: h.env, stdio: 'ignore' });
  assert.equal(await new Promise((r) => stop.on('exit', r)), 0);
  await second.ended;
  await sleep(700);
  assert.deepEqual(notesIn(h.state), []);
  assert.equal(logOf(h.state).filter((e) => e.level === 'error').length, 1);
  assert.ok(!logOf(h.state).some((e) => /stopped by the system/.test(e.text)));

  // And the start after that has nothing to report.
  const third = await startCommand(h);
  process.kill(-third.child.pid, 'SIGTERM');
  await third.ended;
  assert.equal(logOf(h.state).filter((e) => e.level === 'error').length, 1);
});
