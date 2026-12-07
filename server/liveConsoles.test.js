import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Consoles, commandToType, madeLines } from './consoles.js';
import { ptyPython } from './pty.js';

// Consoles as real terminals (see consoles.js and shell.js): a real bash in a real terminal, shared by the person
// (typing straight into it) and Claude (its approved commands typed in by Branch Space).

const can = !!ptyPython() && fs.existsSync('/bin/bash');
const skip = can ? false : 'needs Python 3 and bash';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = check();
    if (v) return v;
    await wait(25);
  }
  throw new Error('timed out');
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-live-'));
  const home = path.join(dir, 'home');
  const folder = path.join(dir, 'work');
  fs.mkdirSync(home);
  fs.mkdirSync(folder);
  // (A plain bash: none of the computer's own settings.)
  const env = { PATH: process.env.PATH, HOME: home, SHELL: '/bin/bash', LANG: 'C.UTF-8', PS1: '$ ' };
  const consoles = new Consoles(path.join(dir, 'data'), { terminals: true, askpass: false, scanMs: 50 });
  const ended = [];
  consoles.on('ended', (c) => ended.push(c));
  return { dir, folder, env, consoles, ended, done: () => { consoles.endAll(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

const chat = { id: 'chat-1', branch: 'feature/x' };

test('a console is a real terminal, and Claude\'s command is typed into it with its output and exit code', { skip }, async () => {
  const s = setup();
  try {
    const t = s.consoles.firstTerminal('feature/x', { chat: 'chat-1' });
    assert.equal(s.consoles.terminalView(t).live, true);
    const c = await s.consoles.start({ command: 'echo hello there; exit_code_test() { return 3; }; exit_code_test', folder: s.folder, env: s.env, branch: 'feature/x', chat, kind: 'run', runId: 'm1', terminal: t.id });
    assert.equal(c.inTerminal, true);
    const done = await until(() => s.ended.find((x) => x.id === c.id));
    assert.equal(done.status, 'failed');
    assert.equal(done.exitCode, 3);
    assert.match(done.output, /hello there/);
    // (The terminal shows it all, with the markers the page reads: Claude's command, its start and its end.)
    const shell = s.consoles.shellOf(t.id);
    assert.match(shell.replay, /\x1b\]633;W;claude\x07/);
    assert.match(shell.replay, new RegExp(`\\x1b\\]133;C;who=claude;run=${c.id}\\x07`));
    assert.match(shell.replay, /\x1b\]133;D;3\x07/);
  } finally {
    s.done();
  }
});

test('the person\'s own commands typed into the terminal become their runs, which Claude sees where allowed', { skip }, async () => {
  const s = setup();
  try {
    const t = s.consoles.firstTerminal('feature/x', { chat: 'chat-1' });
    const { session } = s.consoles.openShell({ terminal: t.id, folder: s.folder, env: s.env });
    await session.ready();
    session.write('echo mine && mkdir sub && cd sub\r');
    const own = await until(() => s.ended.find((x) => x.kind === 'own'));
    assert.equal(own.command, 'echo mine && mkdir sub && cd sub');
    assert.equal(own.status, 'done');
    assert.match(own.output, /mine/);
    const shared = s.consoles.ownFor('feature/x', { chat: 'chat-1' });
    assert.equal(shared[0].runs[0].command, 'echo mine && mkdir sub && cd sub');
    // (The folder it moved to is followed: Claude's next command goes back to the branch's folder first.)
    await until(() => s.consoles.terminalView(t).here === 'sub');
    const c = await s.consoles.start({ command: 'pwd', folder: s.folder, env: s.env, branch: 'feature/x', chat, kind: 'run', runId: 'm2', terminal: t.id });
    const done = await until(() => s.ended.find((x) => x.id === c.id));
    assert.equal(done.output.trim().split('\n').at(-1), fs.realpathSync(s.folder));
    s.consoles.setShare(t.id, false);
    assert.deepEqual(s.consoles.ownFor('feature/x', { chat: 'chat-1' }), []);
    // Typed while it was off: hidden from Claude after it is switched back on too (sharing applies from then on).
    session.write('echo typed-while-off\r');
    const quiet = await until(() => s.ended.find((x) => x.kind === 'own' && x.command === 'echo typed-while-off'));
    assert.equal(quiet.shared, false);
    s.consoles.setShare(t.id, true);
    const after = s.consoles.ownFor('feature/x', { chat: 'chat-1' });
    assert.deepEqual(after[0].runs, [], 'neither it nor what was seen before switching off');
    session.write('echo typed-while-on\r');
    await until(() => s.ended.find((x) => x.kind === 'own' && x.command === 'echo typed-while-on'));
    assert.deepEqual(s.consoles.ownFor('feature/x', { chat: 'chat-1' })[0].runs.map((x) => x.command), ['echo typed-while-on']);
  } finally {
    s.done();
  }
});

test('Claude\'s command never goes where something runs or where the person has started typing', { skip }, async () => {
  const s = setup();
  try {
    const t = s.consoles.firstTerminal('feature/x', { chat: 'chat-1' });
    const { session } = s.consoles.openShell({ terminal: t.id, folder: s.folder, env: s.env });
    await session.ready();
    // The person has half a command line typed: the console isn't free.
    session.write('echo half');
    await until(() => s.consoles.terminalView(t).shell?.typing);
    const picked = s.consoles.pickTerminal('feature/x', { chat: 'chat-1' });
    assert.notEqual(picked.terminal.id, t.id);
    assert.equal(picked.moved, true);
    const c = await s.consoles.start({ command: 'echo from claude', folder: s.folder, env: s.env, branch: 'feature/x', chat, kind: 'run', runId: 'm3' });
    assert.notEqual(c.terminal, t.id);
    await until(() => s.ended.find((x) => x.id === c.id));
    // (What the person typed is still there, untouched.)
    assert.doesNotMatch(session.replay, /from claude/);
    session.write('\x15'); // Ctrl+U: the line is cleared
    // Something runs in the second one: the next command goes elsewhere again.
    const second = s.consoles.shellOf(c.terminal);
    second.write('sleep 5\r');
    await until(() => s.consoles.busyTerminal(c.terminal));
    const d = await s.consoles.start({ command: 'echo third', folder: s.folder, env: s.env, branch: 'feature/x', chat, kind: 'run', runId: 'm4', terminal: c.terminal });
    assert.notEqual(d.terminal, c.terminal);
    const third = await until(() => s.ended.find((x) => x.id === d.id));
    assert.equal(third.status, 'done');
  } finally {
    s.done();
  }
});

test('Stop presses Ctrl+C in the terminal, and the command is stopped, not failed', { skip }, async () => {
  const s = setup();
  try {
    const c = await s.consoles.start({ command: 'sleep 30', folder: s.folder, env: s.env, branch: 'feature/x', chat, kind: 'run', runId: 'm5' });
    await until(() => s.consoles.shellOf(c.terminal)?.current?.id === c.id);
    s.consoles.stop(c.id);
    const done = await until(() => s.ended.find((x) => x.id === c.id));
    assert.equal(done.status, 'stopped');
    // (The terminal is free again for the next.)
    await until(() => s.consoles.shellOf(c.terminal)?.free);
  } finally {
    s.done();
  }
});

test('a password question in the terminal is noticed, and the answer is typed into it', { skip }, async () => {
  const s = setup();
  try {
    const asked = [];
    s.consoles.on('password', (c) => asked.push(c));
    const c = await s.consoles.start({ command: 'read -s -p "[sudo] password for you: " pw; echo; echo "got ${#pw}"', folder: s.folder, env: s.env, branch: 'feature/x', chat, kind: 'run', runId: 'm6' });
    await until(() => asked.length);
    assert.equal(asked[0].password.inTerminal, true);
    assert.match(asked[0].password.prompt, /password for you/);
    s.consoles.answerPassword(c.id, 'secret');
    const done = await until(() => s.ended.find((x) => x.id === c.id));
    assert.match(done.output, /got 6/);
    assert.doesNotMatch(done.output, /secret/);
  } finally {
    s.done();
  }
});

test('pictures a command made are named under it in the terminal, as links the page opens', () => {
  const lines = madeLines({ id: 'r1', pictures: [{ path: 'out/plot.png', kind: 'image' }, { path: 'report.html', kind: 'page' }] }, 'done\n');
  assert.match(lines, /\x1b\]8;;bs-file:r1\/out\/plot\.png\x07/);
  assert.match(lines, /shown in the chat/);
  assert.match(lines, /bs-file:r1\/report\.html/);
  assert.equal(madeLines({ id: 'r1', pictures: [] }), '');
});

test('a command of several lines is typed as one, after moving to the branch\'s folder when needed', () => {
  assert.equal(commandToType('npm test'), 'npm test');
  assert.equal(commandToType('a\nb', "/it's"), "cd -- '/it'\\''s' && {\na\nb\n}");
});
