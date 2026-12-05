// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { Consoles, KEEP_MS, MAX_KEPT, TAIL, cleanPrompt, consoleFile, findPictures } from './consoles.js';
import { checkCommand } from './chatRuns.js';

const posix = process.platform !== 'win32';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-consoles-'));
  const work = path.join(dir, 'work');
  const data = path.join(dir, 'data');
  fs.mkdirSync(work);
  return { dir, work, data };
}

/** Wait until `check(console)` holds for console `id`. */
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

const touch = (file, text = 'x', mtime = null) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (mtime != null) fs.utimesSync(file, mtime / 1000, mtime / 1000);
};

test('pictures and web pages made since the command started are found, newest first; tools\' folders are left out', () => {
  const { dir, work } = setup();
  try {
    const start = Date.now() - 60_000;
    touch(path.join(work, 'old.png'), 'x', start - 10_000); // from before: not shown
    touch(path.join(work, 'plots', 'a.png'), 'x', start + 1000);
    touch(path.join(work, 'plots', 'b.SVG'), 'x', start + 3000);
    touch(path.join(work, 'report', 'index.html'), '<p>hi</p>', start + 2000);
    touch(path.join(work, 'notes.txt'), 'x', start + 4000); // not a picture
    touch(path.join(work, 'node_modules', 'pkg', 'logo.png'), 'x', start + 5000);
    touch(path.join(work, '.git', 'x.png'), 'x', start + 5000);
    touch(path.join(work, '.venv', 'lib', 'y.png'), 'x', start + 5000);
    const found = findPictures(work, start);
    assert.deepEqual(found.map((p) => [p.path, p.kind]), [['plots/b.SVG', 'image'], ['report/index.html', 'page'], ['plots/a.png', 'image']]);
    assert.equal(findPictures(work, start, { limit: 1 }).length, 1);
    assert.deepEqual(findPictures(null, 0), []);
    assert.deepEqual(findPictures(path.join(work, 'nothing-here'), 0), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a console only hands out its own pictures and the files next to its pages, never anything outside its folder', () => {
  const { dir, work } = setup();
  try {
    touch(path.join(work, 'plots', 'a.png'));
    touch(path.join(work, 'report', 'index.html'));
    touch(path.join(work, 'report', 'style.css'));
    touch(path.join(work, 'report', 'img', 'b.png'));
    touch(path.join(work, 'secret.env'));
    touch(path.join(dir, 'outside.png'));
    fs.symlinkSync(path.join(dir, 'outside.png'), path.join(work, 'report', 'link.png'));
    const c = { folder: work, pictures: [{ path: 'plots/a.png', kind: 'image' }, { path: 'report/index.html', kind: 'page' }] };
    assert.equal(consoleFile(c, 'plots/a.png'), fs.realpathSync(path.join(work, 'plots', 'a.png')));
    assert.ok(consoleFile(c, 'report/index.html'));
    assert.ok(consoleFile(c, 'report/style.css'), 'what a page loads next to itself');
    assert.ok(consoleFile(c, 'report/img/b.png'));
    assert.equal(consoleFile(c, 'secret.env'), null, 'not one of its files');
    assert.equal(consoleFile(c, '../outside.png'), null);
    assert.equal(consoleFile(c, 'report/../../outside.png'), null);
    assert.equal(consoleFile(c, 'report/link.png'), null, 'not through a link to outside the folder');
    assert.equal(consoleFile(c, ''), null);
    assert.equal(consoleFile({ ...c, folder: null }, 'plots/a.png'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sudo\'s question is shown as one short line of plain text', () => {
  assert.equal(cleanPrompt('[sudo] password for ann: '), '[sudo] password for ann:');
  assert.equal(cleanPrompt('a\x1b[31mb\nc'), 'a [31mb c');
  assert.equal(cleanPrompt('x'.repeat(500)).length, 200);
  assert.equal(cleanPrompt(undefined), '');
});

test('commands that use sudo are asked about every time, also behind another program', () => {
  for (const cmd of ['sudo apt install jq', 'env sudo systemctl restart web', 'nice -n 5 sudo ./x.sh', 'DEBUG=1 sudo -u svc tool status', 'doas reboot', 'pkexec ls']) {
    const check = checkCommand(cmd, null);
    assert.equal(check.simple, false, cmd);
  }
  assert.match(checkCommand('env sudo ls', null).why, /administrator/);
  assert.equal(checkCommand('npm test', null).simple, true);
});

test('a console runs its command live, keeps its output and how it ended, and remembers the chat that started it', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { scanMs: 50, askpass: false });
  try {
    const events = { started: 0, ended: [] };
    consoles.on('started', () => events.started++);
    consoles.on('ended', (c) => events.ended.push(c.status));
    const ok = await consoles.start({ command: 'echo one; sleep 0.3; echo two', folder: work, branch: 'main', chat: { id: 'chat-1', branch: 'main' }, runId: 'r1' });
    assert.equal(ok.status, 'running');
    assert.equal(consoles.runningCount, 1);
    assert.deepEqual(consoles.runningFor('main').map((c) => c.id), [ok.id]);
    assert.ok(consoles.runningIn(work));
    assert.equal(consoles.byRun('r1').id, ok.id);
    await until(consoles, ok.id, (c) => c.status === 'running' && c.output.includes('one') && !c.output.includes('two'));
    const done = await until(consoles, ok.id, (c) => c.status !== 'running');
    assert.equal(done.status, 'done');
    assert.equal(done.exitCode, 0);
    assert.match(done.output, /one\ntwo/);
    assert.deepEqual(done.chat, { id: 'chat-1', branch: 'main' });

    const bad = await consoles.start({ command: 'echo oops >&2; exit 3', folder: work, branch: 'feature/x' });
    const failed = await until(consoles, bad.id, (c) => c.status !== 'running');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.exitCode, 3);
    assert.match(failed.output, /oops/);
    assert.equal(events.started, 2);
    assert.deepEqual(events.ended, ['done', 'failed']);

    // The list has every console, newest first, with only the end of the output.
    touch(path.join(work, 'big.sh'), `head -c ${TAIL * 3} /dev/zero | tr '\\0' 'a'; echo; echo the-end\n`);
    const big = await consoles.start({ command: 'sh big.sh', folder: work });
    await until(consoles, big.id, (c) => c.status === 'done');
    const listed = consoles.list();
    assert.deepEqual(listed.map((c) => c.id), [big.id, bad.id, ok.id]);
    assert.equal(listed[0].output, undefined);
    assert.ok(listed[0].tail.length <= TAIL);
    assert.match(listed[0].tail, /the-end/);
    assert.ok(listed[0].outputSize > TAIL * 3);

    // Kept after a restart; closing takes one off the list, or all finished ones at once.
    const again = new Consoles(data, { askpass: false });
    assert.equal(again.list().length, 3);
    assert.equal(again.get(ok.id).output.includes('two'), true);
    const gone = [];
    again.on('gone', (id) => gone.push(id));
    again.close(ok.id);
    assert.deepEqual(gone, [ok.id]);
    assert.equal(again.closeFinished(), 2);
    assert.deepEqual(new Consoles(data, { askpass: false }).list(), []);
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a running console can be stopped, but not closed; one running when the app stopped shows as stopped', { skip: !posix && 'needs POSIX signals' }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { askpass: false });
  try {
    const c = await consoles.start({ command: 'echo started; sleep 30', folder: work });
    await until(consoles, c.id, (x) => x.output.includes('started'));
    assert.throws(() => consoles.close(c.id), /still running/);
    consoles.save();
    // (As if the app stopped now: a new copy reads what was saved.)
    const after = new Consoles(data, { askpass: false });
    assert.equal(after.get(c.id).status, 'stopped');
    assert.match(after.get(c.id).note, /app stopped/);

    consoles.stop(c.id);
    assert.equal(consoles.get(c.id).stopping, true);
    const stopped = await until(consoles, c.id, (x) => x.status !== 'running');
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.stopping, false);
    consoles.close(c.id);
    assert.equal(consoles.get(c.id), null);
    assert.throws(() => consoles.stop('nope'), /isn't there/);
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('finished consoles are forgotten after a week, or beyond the newest ones kept', () => {
  const { dir, data } = setup();
  try {
    let now = 10 * KEEP_MS;
    const consoles = new Consoles(data, { askpass: false, now: () => now });
    for (let i = 0; i < MAX_KEPT + 5; i++) {
      consoles.items.set(`f${i}`, { id: `f${i}`, command: 'x', status: 'done', startedAt: now - 1000 + i, endedAt: now - 1000 + i });
    }
    consoles.items.set('old', { id: 'old', command: 'x', status: 'done', startedAt: 0, endedAt: now - KEEP_MS - 1 });
    consoles.items.set('run', { id: 'run', command: 'x', status: 'running', startedAt: 0 });
    consoles.tidy();
    assert.equal(consoles.items.has('old'), false, 'a week old');
    assert.equal(consoles.items.has('run'), true, 'running ones are never forgotten');
    assert.equal([...consoles.items.values()].filter((c) => c.status === 'done').length, MAX_KEPT);
    assert.equal(consoles.items.has(`f${MAX_KEPT + 4}`), true, 'the newest stay');
    assert.equal(consoles.items.has('f0'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pictures a running command makes show in its console as they come, and its output mentions none of the old ones', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { scanMs: 50, askpass: false });
  try {
    touch(path.join(work, 'before.png'), 'x', Date.now() - 600_000);
    const c = await consoles.start({ command: 'sleep 0.2; mkdir -p out; echo a > out/plot.png; sleep 0.4; echo "<p>r</p>" > out/report.html; sleep 0.3', folder: work });
    const first = await until(consoles, c.id, (x) => x.pictures.length === 1);
    assert.equal(first.status, 'running');
    assert.equal(first.pictures[0].path, 'out/plot.png');
    const both = await until(consoles, c.id, (x) => x.pictures.length === 2);
    assert.deepEqual(both.pictures.map((p) => p.kind).sort(), ['image', 'page']);
    const done = await until(consoles, c.id, (x) => x.status === 'done');
    assert.deepEqual(done.pictures.map((p) => p.path).sort(), ['out/plot.png', 'out/report.html']);
    assert.ok(consoleFile(consoles.items.get(c.id), 'out/plot.png'));
    assert.equal(consoleFile(consoles.items.get(c.id), 'before.png'), null, 'only what this command made');
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A stand-in for the real sudo, first on the PATH after Branch Space's own: it says how it was called, and with -A
 * asks SUDO_ASKPASS for the password, as the real one does. The right password is "open sesame".
 */
function fakeSudo(dir) {
  const bin = path.join(dir, 'fake-bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'sudo'), `#!/bin/sh
echo "sudo was called with: $*"
[ "$1" = "-A" ] || { echo "sudo: a password is required" >&2; exit 1; }
shift
pw=$("$SUDO_ASKPASS" "[sudo] password for ann: ") || { echo "sudo: no password was provided" >&2; exit 1; }
[ "$pw" = "open sesame" ] || { echo "sudo: 1 incorrect password attempt" >&2; exit 1; }
echo "sudo: password accepted"
exec "$@"
`, { mode: 0o755 });
  return bin;
}

test('when sudo asks for the password, the console shows a box; the password goes to sudo only and is never kept', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { scanMs: 50 });
  try {
    const env = { ...process.env, PATH: `${fakeSudo(dir)}${path.delimiter}${process.env.PATH}` };
    const seen = [];
    consoles.on('console', (c) => seen.push(JSON.stringify(c)));
    const asked = [];
    consoles.on('password', (c) => asked.push(c.password.prompt));
    // (sudo inside a script the command runs works too.)
    touch(path.join(work, 'setup.sh'), 'echo installing\nsudo echo installed as admin\n');
    const c = await consoles.start({ command: 'sh setup.sh', folder: work, env });
    const waiting = await until(consoles, c.id, (x) => !!x.password);
    assert.equal(waiting.status, 'running');
    assert.equal(waiting.password.prompt, '[sudo] password for ann:', 'it says which question sudo asks');
    assert.equal(waiting.password.attempt, 1);
    assert.deepEqual(asked, ['[sudo] password for ann:']);
    assert.match(waiting.output, /sudo was called with: -A echo installed as admin/, 'Branch Space\'s sudo asks the real one to use the box');
    assert.throws(() => consoles.answerPassword(c.id, ''), /Type the password/);

    consoles.answerPassword(c.id, 'open sesame');
    assert.equal(consoles.get(c.id).password, null);
    const done = await until(consoles, c.id, (x) => x.status !== 'running');
    assert.equal(done.status, 'done', done.output);
    assert.match(done.output, /password accepted\ninstalled as admin/);
    assert.throws(() => consoles.answerPassword(c.id, 'open sesame'), /isn't asking/);

    // Nowhere to be found: not in the output, what the page was sent, or what was saved.
    assert.ok(!done.output.includes('open sesame'));
    assert.ok(seen.length > 0 && seen.every((s) => !s.includes('open sesame')));
    assert.ok(!fs.readFileSync(path.join(data, 'consoles.json'), 'utf8').includes('open sesame'));
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cancelling the password box makes sudo fail as it would without one, and a wrong password asks again', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { scanMs: 50 });
  try {
    const env = { ...process.env, PATH: `${fakeSudo(dir)}${path.delimiter}${process.env.PATH}` };
    const c = await consoles.start({ command: 'sudo apt-get install jq', folder: work, env });
    await until(consoles, c.id, (x) => !!x.password);
    consoles.cancelPassword(c.id);
    const done = await until(consoles, c.id, (x) => x.status !== 'running');
    assert.equal(done.status, 'failed');
    assert.equal(done.passwordCancelled, true, 'Claude is told the password was cancelled');
    assert.match(done.output, /no password was provided/);
    assert.equal(done.password, null);

    // A wrong password: the real sudo would ask again (here: the command asks twice), and the box says so.
    const twice = await consoles.start({ command: 'sudo true; sudo echo second', folder: work, env });
    await until(consoles, twice.id, (x) => x.password?.attempt === 1);
    consoles.answerPassword(twice.id, 'wrong');
    const again = await until(consoles, twice.id, (x) => x.password?.attempt === 2);
    assert.match(again.output, /incorrect password/);
    consoles.answerPassword(twice.id, 'open sesame');
    const end = await until(consoles, twice.id, (x) => x.status !== 'running');
    assert.match(end.output, /second/);

    // Asked for a console that isn't running (or by someone who doesn't know its secret): no password.
    const helper = await consoles.helperReady();
    const reply = await new Promise((resolve, reject) => {
      const conn = net.createConnection(helper.socket);
      let got = '';
      conn.setEncoding('utf8');
      conn.on('connect', () => conn.write('{"key":"guessed","prompt":"x"}\n'));
      conn.on('data', (d) => (got += d));
      conn.on('close', () => resolve(got));
      conn.on('error', reject);
    });
    assert.deepEqual(JSON.parse(reply), { cancel: true });
    assert.equal(fs.statSync(path.dirname(helper.socket)).mode & 0o077, 0, 'only this user can reach the helper');
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without the password helper (Windows), sudo is left as it is', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { askpass: false });
  try {
    const env = { ...process.env, PATH: `${fakeSudo(dir)}${path.delimiter}${process.env.PATH}` };
    const c = await consoles.start({ command: 'sudo true', folder: work, env });
    const done = await until(consoles, c.id, (x) => x.status !== 'running');
    assert.equal(done.status, 'failed');
    assert.match(done.output, /a password is required/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
