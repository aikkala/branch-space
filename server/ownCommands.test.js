// The person's own commands, typed into a branch's console as in a terminal (Consoles.runOwn): their own shell that
// remembers where they moved to and what they set, typing to a running program, sudo's password box, and Claude
// seeing them only where the person lets it. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Consoles, HIDDEN_TYPED, readShellState, shellChanges, shellPlace, shellWhere } from './consoles.js';
import { consolesNote, ownNote } from './chatRuns.js';

const posix = process.platform !== 'win32';

function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-own-')));
  const work = path.join(dir, 'work');
  fs.mkdirSync(path.join(work, 'sub'), { recursive: true });
  return { dir, work, data: path.join(dir, 'data') };
}

/** Wait until `check(run)` holds for run `id`. */
function until(consoles, id, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      consoles.off('console', listen);
      fn(value);
    };
    const listen = () => {
      const c = consoles.get(id);
      if (c && check(c)) done(resolve, c);
    };
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(consoles.get(id)).slice(0, 1500)}`)), ms);
    consoles.on('console', listen);
    listen();
  });
}
const ended = (consoles, id) => until(consoles, id, (c) => c.status !== 'running');

test('what the person\'s shell changed is worked out from its settings before and after, leaving out its own and Branch Space\'s', () => {
  const before = { HOME: '/home/ann', PATH: '/helper/bin:/usr/bin', OLD: '1', SHLVL: '1', BRANCH_SPACE_ASKPASS_KEY: 'k' };
  const after = { HOME: '/home/ann', PATH: '/helper/bin:/w/.venv/bin:/usr/bin', VIRTUAL_ENV: '/w/.venv', SHLVL: '2', PWD: '/w', BRANCH_SPACE_ASKPASS_KEY: 'k' };
  assert.deepEqual(shellChanges(before, after, { helperBin: '/helper/bin' }), { set: { PATH: '/w/.venv/bin:/usr/bin', VIRTUAL_ENV: '/w/.venv' }, unset: ['OLD'] });
  // (Only the helper's folder moved in PATH: nothing to remember.)
  assert.deepEqual(shellChanges({ PATH: '/helper/bin:/usr/bin' }, { PATH: '/usr/bin' }, { helperBin: '/helper/bin' }), { set: {}, unset: [] });

  assert.deepEqual(readShellState('/w/sub\0A=1\0B=x=y\0'), { cwd: '/w/sub', env: { A: '1', B: 'x=y' } });
  assert.equal(readShellState(''), null);
  assert.equal(readShellState('not/absolute\0A=1'), null);

  assert.deepEqual(shellPlace('/w', '/w'), { rel: '' });
  assert.deepEqual(shellPlace('/w', '/w/sub/deeper'), { rel: 'sub/deeper' });
  assert.deepEqual(shellPlace('/w', '/etc'), { abs: '/etc' });
  assert.equal(shellWhere({ rel: '' }), '');
  assert.equal(shellWhere({ rel: 'sub' }), 'sub');
  assert.equal(shellWhere({ abs: path.join(os.homedir(), 'x') }), '~/x');
});

test('the person\'s commands run in their own shell, which remembers the folder they moved to and what they set', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { scanMs: 50 });
  try {
    const t = consoles.firstTerminal('main');
    let r = await consoles.runOwn({ terminal: t.id, command: 'cd sub && export GREETING=hello && echo moved', folder: work });
    assert.equal(r.kind, 'own');
    assert.equal(r.here, '');
    let done = await ended(consoles, r.id);
    assert.equal(done.status, 'done', done.output);
    assert.equal(done.output, 'moved\n');
    assert.equal(consoles.terminalView(t).here, 'sub', 'the input line shows where the shell is now');

    r = await consoles.runOwn({ terminal: t.id, command: 'pwd; echo "$GREETING"; exit 3', folder: work });
    assert.equal(r.here, 'sub');
    done = await ended(consoles, r.id);
    assert.equal(done.status, 'failed');
    assert.equal(done.exitCode, 3, 'its own exit code, as in a terminal');
    assert.equal(done.output, `${path.join(work, 'sub')}\nhello\n`);

    r = await consoles.runOwn({ terminal: t.id, command: 'unset GREETING; cd ..; echo "[${GREETING}]"', folder: work });
    done = await ended(consoles, r.id);
    assert.equal(done.output, '[]\n');
    r = await consoles.runOwn({ terminal: t.id, command: 'pwd; echo "[${GREETING}]"', folder: work });
    done = await ended(consoles, r.id);
    assert.equal(done.output, `${work}\n[]\n`);

    // A mistake in what was typed is only that command's problem.
    r = await consoles.runOwn({ terminal: t.id, command: 'if then', folder: work });
    done = await ended(consoles, r.id);
    assert.equal(done.status, 'failed');
    assert.match(done.output, /syntax error/);

    // Another console has a shell of its own.
    const other = consoles.openTerminal('main', 'tests');
    r = await consoles.runOwn({ terminal: other.id, command: 'pwd', folder: work });
    assert.equal((await ended(consoles, r.id)).output, `${work}\n`);

    await assert.rejects(consoles.runOwn({ terminal: t.id, command: '   ', folder: work }), /Type a command/);
    // (What it remembers isn't saved: it may hold secrets, and starts afresh with the app, like a new terminal.)
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'consoles.json'), 'utf8'));
    assert.ok(saved.terminals.every((x) => !('set' in x) && !('place' in x)));
    assert.equal(new Consoles(data).shells.size, 0);
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the person can type to their running command; something hidden shows only as dots; Claude\'s commands take no typing', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { scanMs: 50 });
  try {
    const t = consoles.firstTerminal('main');
    const seen = [];
    consoles.on('console', (c) => seen.push(JSON.stringify(c)));
    const r = await consoles.runOwn({ terminal: t.id, command: 'echo "Name?"; read name; echo "Secret?"; read secret; echo "hello $name, ${#secret} letters"', folder: work });
    await until(consoles, r.id, (c) => c.output.includes('Name?'));
    consoles.send(r.id, 'Ann');
    await until(consoles, r.id, (c) => c.output.includes('Secret?'));
    consoles.send(r.id, 'hunter22', { hidden: true });
    const done = await ended(consoles, r.id);
    assert.equal(done.status, 'done', done.output);
    assert.equal(done.output, `Name?\nAnn\nSecret?\n${HIDDEN_TYPED}\nhello Ann, 8 letters\n`);
    assert.ok(seen.every((s) => !s.includes('hunter22')), 'what was typed hidden is never sent to the page');
    assert.ok(!fs.readFileSync(path.join(data, 'consoles.json'), 'utf8').includes('hunter22'));
    assert.throws(() => consoles.send(r.id, 'more'), /finished/);

    // "Done typing" ends a program that reads until there is no more.
    const cat = await consoles.runOwn({ terminal: t.id, command: 'cat', folder: work });
    consoles.send(cat.id, 'one line');
    consoles.endInput(cat.id);
    assert.equal((await ended(consoles, cat.id)).output, 'one line\none line\n');

    const claude = await consoles.start({ command: 'sleep 5', folder: work, branch: 'main', kind: 'run' });
    assert.throws(() => consoles.send(claude.id, 'x'), /Only the commands you typed/);
    consoles.stop(claude.id);
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('while the person\'s command runs in a console, Claude\'s next command goes to another, and the person can still type beside Claude\'s', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { scanMs: 50 });
  try {
    const t = consoles.firstTerminal('main');
    consoles.lookAt('main', t.id);
    const server = await consoles.runOwn({ terminal: t.id, command: 'sleep 30', folder: work });
    const picked = consoles.pickTerminal('main');
    assert.equal(picked.moved, true);
    assert.notEqual(picked.terminal.id, t.id, 'Claude\'s command never goes into the person\'s busy console');

    // Claude's command running in a console doesn't stop the person typing there.
    const other = picked.terminal;
    const claude = await consoles.start({ command: 'sleep 30', folder: work, branch: 'main', terminal: other.id });
    assert.equal(claude.terminal, other.id);
    const mine = await consoles.runOwn({ terminal: other.id, command: 'echo beside it', folder: work });
    assert.equal((await ended(consoles, mine.id)).output, 'beside it\n');
    assert.equal(consoles.get(claude.id).status, 'running', 'and Claude\'s goes on undisturbed');
    consoles.force(server.id);
    consoles.force(claude.id);
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A stand-in for the real sudo that asks SUDO_ASKPASS for the password; the right one is "open sesame". */
function fakeSudo(dir) {
  const bin = path.join(dir, 'fake-bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'sudo'), `#!/bin/sh
[ "$1" = "-A" ] || { echo "sudo: a password is required" >&2; exit 1; }
shift
pw=$("$SUDO_ASKPASS" "[sudo] password for ann: ") || { echo "sudo: no password was provided" >&2; exit 1; }
[ "$pw" = "open sesame" ] || { echo "sudo: 1 incorrect password attempt" >&2; exit 1; }
exec "$@"
`, { mode: 0o755 });
  return bin;
}

test('sudo\'s password box works for the person\'s commands too, every time, and the password goes nowhere else', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { scanMs: 50 });
  try {
    const env = { ...process.env, PATH: `${fakeSudo(dir)}${path.delimiter}${process.env.PATH}` };
    const t = consoles.firstTerminal('main');
    consoles.setShare(t.id, true);
    const seen = [];
    consoles.on('console', (c) => seen.push(JSON.stringify(c)));
    // (Twice: the shell remembering its settings mustn't lose the way to the password box.)
    for (let i = 0; i < 2; i++) {
      const r = await consoles.runOwn({ terminal: t.id, command: 'sudo echo installed', folder: work, env });
      await until(consoles, r.id, (c) => !!c.password);
      consoles.answerPassword(r.id, 'open sesame');
      const done = await ended(consoles, r.id);
      assert.equal(done.status, 'done', done.output);
      assert.equal(done.output, 'installed\n');
    }
    const told = ownNote(consoles.ownFor('main'));
    assert.match(told, /sudo echo installed/);
    for (const where of [told, fs.readFileSync(path.join(data, 'consoles.json'), 'utf8'), ...seen]) assert.ok(!where.includes('open sesame'));
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude sees the person\'s commands in a new console by default, not in one where they switched it off (nor after switching it back on), and the console says so', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { scanMs: 50 });
  try {
    const t = consoles.firstTerminal('main');
    assert.equal(consoles.terminalView(t).share, true, 'on by default');
    const off = consoles.setShare(t.id, false);
    assert.equal(off.share, false);
    assert.match(off.notes.at(-1).text, /no longer sees/);
    const r = await consoles.runOwn({ terminal: t.id, command: 'echo "it broke" >&2; exit 2', folder: work });
    await ended(consoles, r.id);
    assert.deepEqual(consoles.ownFor('main'), []);
    assert.equal(ownNote(consoles.ownFor('main')), '');

    const on = consoles.setShare(t.id, true);
    assert.equal(on.share, true);
    assert.match(on.notes.at(-1).text, /Claude can now see what you run here \(from now on\)/);
    // (What ran while it was off stays hidden: sharing applies only from the moment it is switched on.)
    assert.equal(ownNote(consoles.ownFor('main')), '');
    const seen = await consoles.runOwn({ terminal: t.id, command: 'echo "it broke" >&2; exit 2', folder: work });
    await ended(consoles, seen.id);
    assert.deepEqual(consoles.ownFor('main')[0].runs.map((x) => x.startedAt), [seen.startedAt], 'only the one run since');
    const told = ownNote(consoles.ownFor('main'));
    assert.match(told, /typed these commands themselves/);
    assert.match(told, /`echo "it broke" >&2; exit 2`: failed with exit code 2/);
    assert.match(told, /it broke/);

    // Kept across a restart; a console where it was switched off tells Claude nothing.
    const again = new Consoles(data);
    assert.equal(again.terminal(t.id).share, true);
    const other = consoles.openTerminal('main', 'private');
    assert.equal(other.share, true, 'a new console is shared too');
    consoles.setShare(other.id, false);
    const secret = await consoles.runOwn({ terminal: other.id, command: 'echo private-thing', folder: work });
    await ended(consoles, secret.id);
    assert.ok(!ownNote(consoles.ownFor('main')).includes('private-thing'));

    consoles.setShare(t.id, false);
    assert.deepEqual(consoles.ownFor('main'), []);
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the list of consoles Claude gets names the person\'s running command only where they let it see', () => {
  const now = 100_000;
  const hidden = consolesNote([{ name: 'Console', running: { hidden: true, startedAt: now - 5000 } }, { name: 'tests', running: null }], now);
  assert.match(hidden, /"Console": busy: the person is running something of their own there/);
  assert.ok(!hidden.includes('`'));
  const shared = consolesNote([{ name: 'Console', running: { command: 'npm run dev', own: true, startedAt: now - 5000 } }, { name: 'tests', running: null }], now);
  assert.match(shared, /running `npm run dev` for .* \(the person typed it themselves\)/);
});
