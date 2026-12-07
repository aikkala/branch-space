// A console's full terminal: a real terminal for programs that need one (vim, top, ssh asking for a password).
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { git } from './git.js';
import { openProject } from './project.js';
import { Consoles } from './consoles.js';
import {
  MAX_PTYS, PtySession, connectTerminal, firstCommand, keepEnd, ptyEnv, ptyPython, ptySize, routeUpgrade, sameOrigin, typeWhenSettled, userShell,
} from './pty.js';
import { fullEndedWords, fullTerminalUrl, needsFullTerminal } from '../web/src/consoles.js';

const python = ptyPython();
const noPty = !python && 'needs Python 3 (and a POSIX system) for a real terminal';
const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

/** A stand-in for a full terminal's session, recording what it is given. */
class FakePty extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.cols = opts.cols ?? 80;
    this.rows = opts.rows ?? 24;
    this.replay = '';
    this.exited = null;
    this.startedAt = 1000;
    this.typed = [];
    this.sizes = [];
    this.ended = false;
  }
  write(text) {
    this.typed.push(text);
    return true;
  }
  resize(cols, rows) {
    this.sizes.push([cols, rows]);
  }
  end() {
    this.ended = true;
    this.exited = { code: 0 };
    this.emit('exit', this.exited);
  }
  show(text) {
    this.replay += text;
    this.emit('data', text);
  }
}

/** A stand-in for the page's WebSocket. */
class FakeWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
  }
  send(text) {
    this.sent.push(JSON.parse(text));
  }
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Wait until `check()` holds (polling), or fail with `what`. */
async function until(check, what, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await tick(25);
  }
  assert.fail(`timed out waiting for ${what}`);
}

test('a terminal size from the page is kept within bounds', () => {
  assert.deepEqual(ptySize(120, 40), { cols: 120, rows: 40 });
  assert.deepEqual(ptySize('100', '30'), { cols: 100, rows: 30 });
  assert.deepEqual(ptySize(2, 1), { cols: 10, rows: 3 });
  assert.deepEqual(ptySize(99999, 99999), { cols: 500, rows: 200 });
  assert.deepEqual(ptySize('lots', null), { cols: 80, rows: 24 });
});

test('the full terminal\'s shell gets a real terminal\'s settings, without Branch Space\'s own', () => {
  const env = ptyEnv({ PATH: '/helper/bin:/usr/bin', HOME: '/home/me', BRANCH_SPACE_ASKPASS: '/s', BRANCH_SPACE_ASKPASS_KEY: 'k', SUDO_ASKPASS: '/a', NO_COLOR: '1', TERM: 'dumb', VIRTUAL_ENV: '/v' }, { helperBin: '/helper/bin' });
  assert.equal(env.TERM, 'xterm-256color');
  assert.equal(env.COLORTERM, 'truecolor');
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.HOME, '/home/me');
  assert.equal(env.VIRTUAL_ENV, '/v');
  for (const k of ['BRANCH_SPACE_ASKPASS', 'BRANCH_SPACE_ASKPASS_KEY', 'SUDO_ASKPASS', 'NO_COLOR']) assert.equal(k in env, false, k);
});

test('the person\'s shell is their own login shell when it exists', () => {
  assert.equal(userShell({ SHELL: '/bin/sh' }), '/bin/sh');
  assert.equal(userShell({ SHELL: '/no/such/shell' }) !== '/no/such/shell', true);
  assert.equal(userShell({ SHELL: 'relative' }).startsWith('/'), true);
});

test('only Branch Space\'s own page may open a full terminal', () => {
  assert.equal(sameOrigin({ host: '127.0.0.1:3001', origin: 'http://127.0.0.1:3001' }), true);
  assert.equal(sameOrigin({ host: 'localhost:5173', origin: 'http://localhost:5173' }), true);
  // (Through a proxy that keeps the address the browser used.)
  assert.equal(sameOrigin({ host: '127.0.0.1:3001', 'x-forwarded-host': 'me.example.ts.net', origin: 'https://me.example.ts.net' }), true);
  assert.equal(sameOrigin({ host: '127.0.0.1:3001', origin: 'https://evil.example.com' }), false);
  assert.equal(sameOrigin({ host: '127.0.0.1:3001', origin: 'http://127.0.0.1:3002' }), false);
  assert.equal(sameOrigin({ host: '127.0.0.1:3001', origin: 'null' }), false);
  // (Not from a browser at all: like any other request to the app.)
  assert.equal(sameOrigin({ host: '127.0.0.1:3001' }), true);
});

test('only the end of a terminal\'s output is kept to show again, from a line\'s start', () => {
  assert.equal(keepEnd('short', 100), 'short');
  const kept = keepEnd(`${'a'.repeat(50)}\nline two\nline three`, 25);
  assert.equal(kept, 'line two\nline three');
  assert.equal(keepEnd('x'.repeat(50), 10), 'x'.repeat(10));
});

test('the command to type into a new full terminal is one line, not too long', () => {
  assert.equal(firstCommand('vim notes.txt'), 'vim notes.txt');
  assert.equal(firstCommand('  top  '), 'top');
  assert.equal(firstCommand('vim a\nrm -rf b'), 'vim a');
  assert.equal(firstCommand(''), null);
  assert.equal(firstCommand(null), null);
  assert.equal(firstCommand('x'.repeat(9000)), null);
});

test('programs that need a real terminal are told apart from ordinary commands', () => {
  for (const c of ['vim notes.txt', 'nano a', 'top', 'htop', 'less README.md', 'man ls', 'ssh me@server', 'sudo vim /etc/hosts', 'FOO=1 vim x',
    'git log | less', 'make && vim out.txt', 'python3', 'node', 'psql mydb', 'sqlite3 data.db', 'git commit', 'git rebase -i HEAD~3', 'git add -p',
    'docker run -it ubuntu bash', 'docker exec -it web sh', 'sudo -i', 'bash', 'watch -n1 ls', 'tmux', 'su']) {
    assert.equal(needsFullTerminal(c), true, c);
  }
  for (const c of ['ls -la', 'npm test', 'python3 script.py', 'node server.js', 'git status', 'git commit -m "fix"', 'git commit -am fix', 'psql -c "select 1" mydb',
    'docker run ubuntu echo hi', 'vim --version', 'echo vim', 'cat x > less', 'bash run.sh', 'sqlite3 data.db "select 1"', 'sudo apt update', '', 'vim a\nls']) {
    assert.equal(needsFullTerminal(c), false, c);
  }
});

test('the page\'s address for a console\'s full terminal', () => {
  const loc = { protocol: 'https:', host: 'me.example.ts.net' };
  const url = new URL(fullTerminalUrl({ project: 'p 1', t: { id: 't-1', branch: 'feature/x' }, cols: 100, rows: 30, run: 'vim a b', location: loc }));
  assert.equal(url.protocol, 'wss:');
  assert.equal(url.pathname, '/ws/p%201/terminal');
  assert.equal(url.searchParams.get('branch'), 'feature/x');
  assert.equal(url.searchParams.get('id'), 't-1');
  assert.equal(url.searchParams.get('cols'), '100');
  assert.equal(url.searchParams.get('run'), 'vim a b');
  const plain = new URL(fullTerminalUrl({ project: 'p', t: { id: null, branch: 'main' }, cols: 80, rows: 24, location: { protocol: 'http:', host: 'localhost:3001' } }));
  assert.equal(plain.protocol, 'ws:');
  assert.equal(plain.searchParams.has('id'), false);
  assert.equal(plain.searchParams.has('run'), false);
  assert.match(fullEndedWords(0), /ended\.$/);
  assert.match(fullEndedWords(2), /exit code was 2/);
});

test('a console opens one full terminal, where the person\'s shell is, and ends it with the console or branch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-fullterm-'));
  const folder = path.join(dir, 'work');
  fs.mkdirSync(path.join(folder, 'sub'), { recursive: true });
  const made = [];
  const consoles = new Consoles(null, { askpass: false, pty: (opts) => {
    const p = new FakePty(opts);
    made.push(p);
    return p;
  } });
  try {
    const views = [];
    consoles.on('terminal', (t) => views.push(t));
    const first = consoles.firstTerminal('feature');
    const other = consoles.openTerminal('feature', 'server');
    // (Where the person's own shell is, and what it set, as their input line remembers it.)
    consoles.shells.set(first.id, { place: { rel: 'sub' }, set: { MY_VAR: 'yes' }, unset: ['DROP_ME'] });
    const opened = consoles.openFull({ terminal: first.id, folder, env: { PATH: '/usr/bin', DROP_ME: '1', BRANCH_SPACE_X: 'no' }, cols: 90, rows: 20 });
    assert.equal(opened.fresh, true);
    assert.equal(made.length, 1);
    assert.equal(made[0].opts.cwd, path.join(folder, 'sub'));
    assert.equal(made[0].opts.env.MY_VAR, 'yes');
    assert.equal('DROP_ME' in made[0].opts.env, false);
    assert.equal('BRANCH_SPACE_X' in made[0].opts.env, false);
    assert.equal(made[0].opts.env.TERM, 'xterm-256color');
    assert.equal(made[0].opts.cols, 90);
    assert.equal(views.at(-1).id, first.id);
    assert.deepEqual(views.at(-1).full, { since: 1000 });
    assert.equal(consoles.terminalView(consoles.terminal(other.id)).full, null);

    // Opening it again joins the one open there.
    const again = consoles.openFull({ terminal: first.id, folder, env: {} });
    assert.equal(again.fresh, false);
    assert.equal(again.session, made[0]);
    assert.equal(made.length, 1);

    // Its folder counts as in use, so the branch's copy isn't made afresh under it.
    assert.equal(consoles.runningIn(folder), true);

    // A console with its full terminal open isn't closed by mistake.
    consoles.openFull({ terminal: other.id, folder, env: {} });
    assert.throws(() => consoles.closeTerminal(other.id), /full terminal is still open/);
    assert.equal(consoles.endFull(other.id), true);
    assert.equal(made[1].ended, true);
    assert.equal(consoles.fullOf(other.id), null);
    assert.equal(views.at(-1).id, other.id);
    assert.equal(views.at(-1).full, null);
    consoles.closeTerminal(other.id);

    // The branch closed: its full terminals end with it, and none opens there any more.
    consoles.branchGone('feature', { merged: true });
    assert.equal(made[0].ended, true);
    assert.equal(consoles.runningIn(folder), false);
    assert.throws(() => consoles.openFull({ terminal: first.id, folder, env: {} }), /branch was closed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only so many full terminals are open at once', () => {
  const consoles = new Consoles(null, { askpass: false, pty: (opts) => new FakePty(opts) });
  for (let i = 0; i < MAX_PTYS; i++) {
    const branch = `b${i}`;
    consoles.openFull({ terminal: consoles.firstTerminal(branch).id, folder: os.tmpdir(), env: {} });
  }
  const more = consoles.firstTerminal('one-more');
  assert.throws(() => consoles.openFull({ terminal: more.id, folder: os.tmpdir(), env: {} }), /At most/);
  consoles.endAllFull();
  consoles.openFull({ terminal: more.id, folder: os.tmpdir(), env: {} });
});

test('the page and a full terminal talk over the WebSocket', async () => {
  const pty = new FakePty({ cols: 80, rows: 24 });
  const ws = new FakeWs();
  let ended = 0;
  connectTerminal(ws, pty, { fresh: true, onEnd: () => ended++ });
  assert.deepEqual(ws.sent[0], { type: 'ready', fresh: true, replay: '', skipped: null, cols: 80, rows: 24 });
  pty.show('$ ');
  assert.deepEqual(ws.sent.at(-1), { type: 'output', data: '$ ' });
  ws.emit('message', JSON.stringify({ type: 'input', data: 'ls\r' }));
  ws.emit('message', JSON.stringify({ type: 'resize', cols: 100, rows: 30 }));
  ws.emit('message', 'not json');
  ws.emit('message', JSON.stringify({ type: 'input', data: 42 }));
  assert.deepEqual(pty.typed, ['ls\r']);
  assert.deepEqual(pty.sizes, [[100, 30]]);
  ws.emit('message', JSON.stringify({ type: 'end' }));
  assert.equal(ended, 1);
  pty.end();
  assert.deepEqual(ws.sent.at(-1), { type: 'exit', code: 0 });
  // (A page gone: nothing more is sent to it.)
  ws.emit('close');
  const before = ws.sent.length;
  pty.emit('data', 'late');
  assert.equal(ws.sent.length, before);
});

test('a page joining a terminal already open sees its latest output, and its command isn\'t typed over what runs there', () => {
  const pty = new FakePty({ cols: 80, rows: 24 });
  pty.replay = 'earlier output';
  const ws = new FakeWs();
  connectTerminal(ws, pty, { fresh: false, run: 'vim notes.txt' });
  assert.equal(ws.sent[0].replay, 'earlier output');
  assert.equal(ws.sent[0].skipped, 'vim notes.txt');
  assert.deepEqual(pty.typed, []);
  // It asks what runs there to draw its screen again.
  ws.emit('message', JSON.stringify({ type: 'redraw', cols: 100, rows: 30 }));
  assert.deepEqual(pty.sizes[0], [100, 29]);
});

test('the command for a new terminal is typed once its shell has shown its prompt and gone quiet', async () => {
  const pty = new FakePty({});
  typeWhenSettled(pty, 'vim notes.txt', { quietMs: 30, maxMs: 2000 });
  await tick(60);
  assert.deepEqual(pty.typed, []);
  pty.show('loading…');
  await tick(10);
  pty.show('$ ');
  await tick(10);
  assert.deepEqual(pty.typed, []);
  await tick(60);
  assert.deepEqual(pty.typed, ['vim notes.txt\r']);
  pty.show('more');
  await tick(60);
  assert.deepEqual(pty.typed, ['vim notes.txt\r']);
  // (A shell that shows nothing still gets it, after a while.)
  const quiet = new FakePty({});
  typeWhenSettled(quiet, 'top', { quietMs: 30, maxMs: 80 });
  await tick(120);
  assert.deepEqual(quiet.typed, ['top\r']);
});

test('a real terminal: programs see a terminal of the page\'s size, can ask on the keyboard, and end with their exit code', { skip: noPty, timeout: 20000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-pty-'));
  try {
    const s = new PtySession({ argv: ['/bin/sh'], cwd: dir, env: ptyEnv({ PATH: process.env.PATH, HOME: dir, PS1: '$ ' }), cols: 100, rows: 30 });
    let out = '';
    s.on('data', (d) => (out += d));
    s.write('tty; stty size; echo "term=$TERM"; pwd\r');
    await until(() => /term=xterm-256color/.test(out) && out.includes(dir), 'the first answers');
    assert.match(out, /\/dev\/(pts\/\d+|ttys\d+)/);
    assert.match(out, /30 100/);
    s.resize(120, 40);
    s.write('stty size\r');
    await until(() => /40 120/.test(out), 'the new size');
    // (What ssh or su do: ask on the terminal itself, not on the program's input.)
    s.write(`${python} -c "import getpass; print('got', getpass.getpass('Password: '))"\r`);
    await until(() => /Password: /.test(out), 'the password question');
    s.write('hunter2\r');
    await until(() => /got hunter2/.test(out), 'the answer');
    assert.equal(out.match(/hunter2/g).length, 1, 'what is typed at a password question isn\'t shown');
    const exited = new Promise((r) => s.once('exit', r));
    s.write('exit 3\r');
    assert.equal((await exited).code, 3);
    assert.equal(s.write('more'), false);
    assert.match(s.replay, /got hunter2/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ending a full terminal hangs up what runs in it, as closing a window would', { skip: noPty, timeout: 20000 }, async () => {
  const s = new PtySession({ argv: ['/bin/sh', '-c', 'sleep 30'], cwd: os.tmpdir(), env: ptyEnv({ PATH: process.env.PATH }) });
  await tick(200);
  const exited = new Promise((r) => s.once('exit', r));
  const t0 = Date.now();
  s.end();
  await exited;
  assert.equal(Date.now() - t0 < 4000, true);
});

test('through the app: a console\'s own real terminal opens over its WebSocket in the branch\'s folder, only for the app\'s own page', { skip: noPty, timeout: 30000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-fullterm-routes-')));
  let project;
  let server;
  const sockets = [];
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    const wss = new WebSocketServer({ noServer: true });
    const terminalWss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req, socket, head) => routeUpgrade(req, socket, head, { projectOf: (id) => (id === 'p1' ? project : null), wss, terminalWss }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const host = `127.0.0.1:${server.address().port}`;
    const open = (query, origin = `http://${host}`) => {
      const ws = new WebSocket(`ws://${host}/ws/p1/terminal?${new URLSearchParams(query)}`, { origin });
      sockets.push(ws);
      const got = [];
      ws.on('message', (m) => got.push(JSON.parse(String(m))));
      return { ws, got, text: () => got.filter((m) => m.type === 'output').map((m) => m.data).join('') };
    };

    // Another web site open in the browser can't.
    const evil = new WebSocket(`ws://${host}/ws/p1/terminal?branch=main`, { origin: 'https://evil.example.com' });
    sockets.push(evil);
    const refused = await new Promise((r) => {
      evil.on('unexpected-response', (_req, res) => r(res.statusCode));
      evil.on('error', () => r('error'));
    });
    assert.equal(refused, 403);

    // The app's page: the console is a real terminal in the project's folder (the main line), which the person types
    // into. (A command asked for along with it isn't typed: the console itself is the terminal.)
    const a = open({ branch: 'main', cols: '90', rows: '25', run: 'echo not-typed' });
    await until(() => a.got.some((m) => m.type === 'ready'), 'ready');
    assert.equal(a.got[0].fresh, true);
    await until(() => a.text().includes('\x1b]133;B\x07'), 'its prompt');
    a.ws.send(JSON.stringify({ type: 'input', data: 'tty; stty size; pwd\r' }));
    await until(() => /25 90/.test(a.text()) && a.text().includes(repoDir), 'the command\'s answers');
    assert.match(a.text(), /\/dev\/(pts\/\d+|ttys\d+)/);
    assert.doesNotMatch(a.text(), /not-typed/);
    const first = project.chats.consoles.firstTerminal('main', { chat: project.chats.get('main').id });
    assert.notEqual(project.chats.consoles.shellOf(first.id), null);
    const state = await (await fetch(`http://${host}/api/state`)).json();
    const shown = state.terminals.find((t) => t.id === first.id);
    assert.equal(shown.live, true);
    assert.notEqual(shown.shell, null);
    // (What the person ran there is a run of theirs, as a command typed into the console always was.)
    await until(() => project.chats.consoles.terminalRuns(first.id).some((c) => c.kind === 'own' && c.status === 'done'), 'their run');

    // A second page (or the same one after a reload) joins it and sees what it showed.
    const b = open({ branch: 'main', id: first.id, cols: '90', rows: '25' });
    await until(() => b.got.some((m) => m.type === 'ready'), 'the second page ready');
    assert.equal(b.got[0].fresh, false);
    assert.match(b.got[0].replay, /25 90/);
    b.ws.send(JSON.stringify({ type: 'input', data: 'echo from-b\r' }));
    await until(() => /from-b/.test(a.text()), 'what one page types shows on the other');

    // A branch that isn't there.
    const nope = open({ branch: 'no-such-branch' });
    await until(() => nope.got.some((m) => m.type === 'error'), 'the error');
    assert.match(nope.got.find((m) => m.type === 'error').message, /no branch called/);

    // Ending it from the page.
    const res = await fetch(`http://${host}/api/terminals/full-end`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: first.id }) });
    assert.equal((await res.json()).ended, true);
    await until(() => a.got.some((m) => m.type === 'exit') && b.got.some((m) => m.type === 'exit'), 'both pages told it ended');
    assert.equal(project.chats.consoles.shellOf(first.id), null);
  } finally {
    for (const ws of sockets) ws.terminate();
    project?.chats?.consoles?.endAllFull();
    project?.close?.();
    await new Promise((r) => (server ? server.close(r) : r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
