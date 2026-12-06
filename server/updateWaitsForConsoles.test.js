// Restarting for an update waits for what the person uses in the consoles too (their own commands, an open full
// terminal with vim or ssh in it), not only for Claude's work, and the page says what it waits for.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Consoles } from './consoles.js';
import { openProject } from './project.js';
import { Updater, restartWaitsFor } from './update.js';
import { consolesInUse, waitSentence, waitShort, waitTitle } from '../web/src/updateWait.js';

const posix = process.platform !== 'win32';
const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

/** A stand-in for a full terminal's session. */
class FakePty extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.replay = '';
    this.exited = null;
    this.startedAt = 1000;
  }
  write() {
    return true;
  }
  resize() {}
  end() {
    this.exited = { code: 0 };
    this.emit('exit', this.exited);
  }
}

/** Wait until `check()` holds, looking again whenever the consoles change. */
function until(consoles, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      consoles.off('console', listen);
      fn(value);
    };
    const listen = () => check() && done(resolve);
    const timer = setTimeout(() => done(reject, new Error('timed out')), ms);
    consoles.on('console', listen);
    listen();
  });
}

test('a waiting restart also waits for the consoles, and tells the page when what it waits for changes', () => {
  let waiting = { claude: 0, commands: 0, terminals: 1 };
  const busy = () => waiting.claude + waiting.commands + waiting.terminals > 0;
  let restarts = 0;
  const statuses = [];
  const u = new Updater({ isBusy: busy, waitingFor: () => waiting, restart: () => restarts++ });
  u.on('status', (s) => statuses.push(s));

  u.request();
  assert.equal(restarts, 0, 'an open full terminal keeps the app from restarting');
  assert.equal(statuses.length, 1, 'asking tells the page once');

  // Nothing changed: the page isn't told again.
  assert.equal(u.check(), false);
  assert.equal(statuses.length, 1);

  // The person starts a command too: the page hears of it.
  waiting = { claude: 0, commands: 1, terminals: 1 };
  assert.equal(u.check(), false);
  assert.equal(statuses.length, 2);

  // The full terminal ends, the command still runs.
  waiting = { claude: 0, commands: 1, terminals: 0 };
  assert.equal(u.check(), false);
  assert.equal(statuses.length, 3);
  assert.equal(restarts, 0);

  // All done: it restarts.
  waiting = { claude: 0, commands: 0, terminals: 0 };
  assert.equal(u.check(), true);
  assert.equal(restarts, 1);
  assert.equal(statuses.at(-1).restarting, true);
});

test('what a restart waits for adds up the open projects, keeping the person\'s commands apart from Claude\'s work', () => {
  const project = (busy, commands, terminals) => ({ busyCount: () => busy, consolesInUse: () => ({ commands, terminals }) });
  // (A project's busyCount counts the person's running commands too.)
  assert.deepEqual(restartWaitsFor([project(3, 1, 0), project(0, 0, 2)]), { claude: 2, commands: 1, terminals: 2 });
  assert.deepEqual(restartWaitsFor([]), { claude: 0, commands: 0, terminals: 0 });
  assert.deepEqual(restartWaitsFor([{ busyCount: () => 1 }]), { claude: 1, commands: 0, terminals: 0 });
});

test('a console counts as in use while its full terminal is open, and says when it opens and ends', () => {
  const consoles = new Consoles(null, { askpass: false, pty: (opts) => new FakePty(opts) });
  const events = [];
  consoles.on('fullStarted', (id) => events.push(['started', id]));
  consoles.on('fullEnded', (id) => events.push(['ended', id]));
  const t = consoles.firstTerminal('feature/x');
  assert.deepEqual(consoles.inUse, { commands: 0, terminals: 0 });

  const { session } = consoles.openFull({ terminal: t.id, folder: os.tmpdir(), env: {} });
  assert.deepEqual(consoles.inUse, { commands: 0, terminals: 1 });
  // Opening it again finds the same one: no second event.
  consoles.openFull({ terminal: t.id, folder: os.tmpdir(), env: {} });
  assert.deepEqual(events, [['started', t.id]]);

  session.end();
  assert.deepEqual(consoles.inUse, { commands: 0, terminals: 0 });
  assert.deepEqual(events, [['started', t.id], ['ended', t.id]]);
});

test('a command the person typed counts as in use while it runs; a command from the chat does not', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-update-wait-')));
  const consoles = new Consoles(path.join(dir, 'data'), { askpass: false, scanMs: 50 });
  try {
    const t = consoles.firstTerminal('feature/x');
    const own = await consoles.runOwn({ terminal: t.id, command: 'sleep 30', folder: dir });
    const chat = await consoles.start({ command: 'sleep 30', folder: dir, branch: 'feature/x', kind: 'run', terminal: t.id });
    assert.deepEqual(consoles.inUse, { commands: 1, terminals: 0 });
    assert.equal(consoles.runningCount, 2);
    consoles.stop(own.id);
    consoles.stop(chat.id);
    await until(consoles, () => consoles.runningCount === 0);
    assert.deepEqual(consoles.inUse, { commands: 0, terminals: 0 });
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('in a project, opening and ending a full terminal tells the app, which may be waiting to restart', { timeout: 30000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-update-wait-project-')));
  let project;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    let changes = 0;
    project = await openProject(repoDir, {
      dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0,
      onBusyChange: () => changes++,
    });
    const consoles = project.chats.consoles;
    consoles.makePty = Object.assign((opts) => new FakePty(opts), { custom: true });
    assert.deepEqual(project.consolesInUse(), { commands: 0, terminals: 0 });

    const before = changes;
    const { session } = consoles.openFull({ terminal: consoles.firstTerminal('main').id, folder: repoDir, env: {} });
    assert.equal(changes, before + 1);
    assert.deepEqual(project.consolesInUse(), { commands: 0, terminals: 1 });
    assert.deepEqual(restartWaitsFor([project]), { claude: 0, commands: 0, terminals: 1 });

    session.end();
    assert.equal(changes, before + 2);
    assert.deepEqual(restartWaitsFor([project]), { claude: 0, commands: 0, terminals: 0 });
  } finally {
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page says in plain words what the restart waits for', () => {
  assert.equal(consolesInUse({}), '');
  assert.equal(consolesInUse({ terminals: 1 }), 'a full terminal open');
  assert.equal(consolesInUse({ terminals: 2, commands: 1 }), '2 full terminals open and a command of yours running');
  assert.equal(consolesInUse({ commands: 3 }), '3 of your commands running');

  // Only Claude: as before.
  assert.equal(waitShort({ busy: 2, consoles: { commands: 0, terminals: 0 } }), 'when Claude is done (2 running)');
  assert.equal(waitShort(null, 1), 'when Claude is done (1 running)');
  assert.equal(waitSentence({ busy: 1 }), 'as soon as Claude has finished (1 job still running)');
  // Only the consoles.
  assert.equal(waitShort({ busy: 0, consoles: { terminals: 1 } }), 'when the consoles are free (a full terminal open)');
  assert.equal(
    waitSentence({ busy: 0, consoles: { terminals: 1 } }),
    'as soon as you are done in the consoles (a full terminal open, which a restart would end)',
  );
  // Both.
  assert.equal(
    waitShort({ busy: 2, consoles: { commands: 1 } }),
    'when Claude is done (2 running) and the consoles are free (a command of yours running)',
  );
  assert.match(waitSentence({ busy: 2, consoles: { commands: 1 } }), /^as soon as Claude has finished \(2 jobs still running\) and you are done in the consoles/);

  assert.equal(waitTitle({ busy: 1 }), 'The app restarts once Claude has finished. Click to cancel.');
  assert.match(waitTitle({ busy: 0, consoles: { terminals: 1 } }), /a full terminal open.*typing exit/);
});
