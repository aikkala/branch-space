// Run with: npm test
// Each chat has its own consoles (see server/consoles.js and Chats in server/chat.js): which console a chat's commands
// go to, what Claude is told, removing a chat where a program still runs, and the safety checks that look at every
// chat's consoles on a branch, not only the one on show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, RUNNING_QUESTION } from './chat.js';
import { Consoles } from './consoles.js';
import { ownNote, runReport, runningNote } from './chatRuns.js';

const posix = process.platform !== 'win32';

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-consoles-'));
  const work = path.join(dir, 'work');
  const data = path.join(dir, 'data');
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(work);
  fs.mkdirSync(repoDir);
  fs.writeFileSync(path.join(work, 'wait.sh'), `echo started\nwhile [ ! -e "${dir}/go" ]; do sleep 0.05; done\necho finished\n`);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  const consoles = new Consoles(data, { askpass: false, scanMs: 50 });
  const chats = new Chats(new Repo(repoDir), data, { bin: '/bin/false', runFolder: () => work, consoles });
  return { dir, work, data, repoDir, consoles, chats };
}

/** Wait until `check()` holds, looking whenever the consoles change. */
function until(consoles, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      consoles.off('console', listen);
      fn(value);
    };
    const listen = () => {
      const v = check();
      if (v) done(resolve, v);
    };
    const timer = setTimeout(() => done(reject, new Error('timed out')), ms);
    consoles.on('console', listen);
    listen();
  });
}

/** Give the chat about `branch` a message, so it can be closed with "New chat" (kept among the closed ones). */
function said(chats, branch, text) {
  chats.get(branch).messages.push({ role: 'user', text, branch, at: Date.now() - 3 * 24 * 60 * 60 * 1000 });
  return chats.get(branch).id;
}

/** Start `command` from the chat `chatId` about `branch`, in its console as Claude's approved command would run. */
function runFrom(consoles, chatId, branch, work, command = 'sh wait.sh', extra = {}) {
  const { terminal } = consoles.pickTerminal(branch, { chat: chatId });
  return consoles.start({ command, folder: work, branch, chat: { id: chatId, branch }, kind: 'run', terminal: terminal.id, ...extra });
}

test('each chat has its own consoles: a busy tab gets a new one in the same chat, and "New chat" starts with fresh ones', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, consoles, chats } = await setup();
  try {
    const a = said(chats, 'main', 'start the server');
    const first = chats.consoleFor('main').terminal;
    assert.equal(first.chat, a, 'the chat\'s first console is its own');
    assert.equal(first.share, true, 'Claude may see it by default');

    // A server runs in the chat's open tab: the next command opens a new tab in the same chat.
    const server = await runFrom(consoles, a, 'main', work);
    assert.equal(server.terminal, first.id);
    const next = chats.consoleFor('main');
    assert.notEqual(next.terminal.id, first.id);
    assert.equal(next.terminal.chat, a);
    assert.equal(next.fields.busyConsole, first.name, 'the card says the open one was busy');

    // "New chat": the old chat keeps its consoles (and its server); the new one has its own.
    chats.reset('main');
    const b = chats.get('main').id;
    assert.notEqual(b, a);
    assert.deepEqual(consoles.chatTerminals(a).map((t) => t.id).sort(), [first.id, next.terminal.id].sort());
    const fresh = chats.consoleFor('main').terminal;
    assert.equal(fresh.chat, b);
    assert.equal(fresh.first, true);
    assert.ok(!consoles.chatTerminals(a).some((t) => t.id === fresh.id));
    assert.equal(chats.consolesFor('main').length, 1, 'Claude is told only this chat\'s consoles');
    assert.equal(consoles.chatBusy(a).commands, 1, 'the closed chat still counts its running program');
    assert.equal(consoles.chatBusy(b).total, 0);

    // Claude can still name a tab ("run it in the server console"): it opens one in this chat.
    const named = chats.consoleFor('main', 'server').terminal;
    assert.equal(named.name, 'server');
    assert.equal(named.chat, b);
  } finally {
    fs.writeFileSync(path.join(dir, 'go'), '');
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"New chat" keeps a chat without messages among the earlier ones while a program the person started runs in its consoles', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, consoles, chats } = await setup();
  try {
    const id = chats.consoleChat('main');
    const own = await consoles.runOwn({ terminal: consoles.firstTerminal('main', { chat: id }).id, command: 'sh wait.sh', folder: work });
    chats.reset('main');
    assert.equal(chats.archive.some((c) => c.id === id), true, 'kept, so its running program can still be found');
    assert.deepEqual(consoles.chatTerminals(id).map((t) => t.chat), [id]);
    assert.equal(consoles.get(own.id).status, 'running');
    // An empty chat with nothing running is simply dropped, as before.
    chats.consoleChat('main');
    chats.reset('main');
    assert.equal(chats.archive.length, 1);
  } finally {
    fs.writeFileSync(path.join(dir, 'go'), '');
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a chat where a program still runs is removed only after asking; then the program is stopped and its consoles go', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, consoles, chats } = await setup();
  try {
    // A closed chat with a server still running in its console.
    const a = said(chats, 'main', 'start the server');
    const server = await runFrom(consoles, a, 'main', work);
    chats.reset('main');
    assert.ok(chats.archive.some((c) => c.id === a));

    assert.throws(() => chats.removeClosed(a), (err) => err.message === RUNNING_QUESTION && err.running === 1);
    assert.ok(chats.archive.some((c) => c.id === a), 'not removed without asking');
    assert.equal(consoles.get(server.id).status, 'running');
    // "Delete closed chats older than …" leaves it too, unless told to stop it.
    assert.equal(chats.removeClosedOlderThan({ olderThan: 1000 }), 0);

    const ended = new Promise((resolve) => consoles.on('ended', (c) => c.id === server.id && resolve(c)));
    chats.removeClosed(a, { stop: true });
    assert.ok(!chats.archive.some((c) => c.id === a));
    const stopped = await ended;
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.note, 'its chat was removed');
    assert.deepEqual(consoles.chatTerminals(a), [], 'its consoles went once it had stopped');
    assert.equal(consoles.get(server.id), null);

    // A chat without running programs goes as before, with its consoles.
    const b = chats.get('main').id;
    said(chats, 'main', 'hello');
    const done = await runFrom(consoles, b, 'main', work, 'echo hi');
    await until(consoles, () => consoles.get(done.id).status === 'done');
    chats.reset('main');
    chats.removeClosed(b);
    assert.deepEqual(consoles.chatTerminals(b), []);
  } finally {
    fs.writeFileSync(path.join(dir, 'go'), '');
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('closing another branch\'s chat for good asks first while a program runs there; old ones are left unless told to stop', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, consoles, chats } = await setup();
  try {
    const x = said(chats, 'feature/x', 'serve it');
    const server = await runFrom(consoles, x, 'feature/x', work);
    await assert.rejects(chats.closeChat('feature/x'), new RegExp(RUNNING_QUESTION.replace(/[?.]/g, '\\$&')));
    assert.equal(chats.get('feature/x').id, x, 'still there');
    assert.deepEqual(await chats.closeOlderThan({ olderThan: 1000 }), [], '"Close chats older than …" leaves it');
    const ended = new Promise((resolve) => consoles.on('ended', (c) => c.id === server.id && resolve(c)));
    assert.deepEqual(await chats.closeOlderThan({ olderThan: 1000, stop: true }), ['feature/x']);
    assert.equal((await ended).status, 'stopped');
    assert.deepEqual(consoles.chatTerminals(x), []);
  } finally {
    fs.writeFileSync(path.join(dir, 'go'), '');
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the safety checks count every chat\'s consoles on a branch, not only the chat on show', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, consoles, chats } = await setup();
  try {
    // Something runs in a closed chat's console, and the person's own command in the chat on show.
    const a = said(chats, 'main', 'start it');
    const server = await runFrom(consoles, a, 'main', work, 'sh wait.sh', { runId: 'run-a' });
    chats.reset('main');
    const b = chats.get('main').id;
    const own = await consoles.runOwn({ terminal: consoles.firstTerminal('main', { chat: b }).id, command: 'sh wait.sh', folder: work });

    // Merging into main asks first (the page counts the branch's running commands, whichever chat).
    assert.deepEqual(consoles.runningFor('main').map((c) => c.id).sort(), [server.id, own.id].sort());
    // The branch's copy isn't made afresh while something runs in it.
    assert.equal(consoles.runningIn(work), true);
    // An update waits for the person's own command.
    assert.equal(consoles.inUse.commands, 1);
    // Work going on counts both.
    assert.equal(chats.commandCount, 2);
    // A merge notes it in every chat's consoles.
    consoles.noteMerged('main', 'feature/login');
    for (const t of [...consoles.chatTerminals(a), ...consoles.chatTerminals(b)]) assert.match(t.notes.at(-1).text, /Work from feature\/login was added here/);
    // A chat on a branch removed outside Branch Space isn't dropped while something runs in any chat there.
    assert.equal(chats.dropGone([], { defaultBranch: 'other' }).chats.length, 0);

    // `wait: command` on a command running in the closed chat waits for it, then runs.
    chats.get('main').messages.push({ role: 'later', id: 'later-1', command: 'echo after', wait: 'command', afterRun: 'run-a', status: 'waiting', output: '', branch: 'main', at: Date.now() });
    await chats.checkLater();
    assert.equal(chats.findLater('main', 'later-1').status, 'waiting');
    fs.writeFileSync(path.join(dir, 'go'), '');
    await until(consoles, () => consoles.get(server.id).status === 'done');
    await chats.checkLater();
    assert.notEqual(chats.findLater('main', 'later-1').status, 'waiting');
    await until(consoles, () => consoles.runningCount === 0);
    assert.equal(consoles.runningIn(work), false);
  } finally {
    fs.writeFileSync(path.join(dir, 'go'), '');
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('consoles from before they were per chat go to their branch\'s chat; a chat with consoles but no message keeps them across a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-consoles-'));
  try {
    const data = path.join(dir, 'data');
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, 'consoles.json'), JSON.stringify({
      runs: [],
      terminals: [
        { id: 't-old', branch: 'main', name: 'Console', first: true, createdAt: 1, notes: [], gone: null, share: false },
        { id: 't-old-2', branch: 'main', name: 'server', first: false, createdAt: 2, notes: [], gone: null, share: false },
      ],
    }));
    const repo = { path: dir, resolve: async () => 'abc' };
    let chats = new Chats(repo, data, { bin: '/bin/false', runFolder: () => dir });
    const chat = chats.get('main').id;
    assert.deepEqual(chats.consoles.chatTerminals(chat).map((t) => t.id).sort(), ['t-old', 't-old-2']);
    assert.equal(chats.consoles.terminal('t-old').share, false, 'the person\'s earlier choice is kept');
    chats.save();

    // After a restart the chat (no messages, but consoles) is still the same one, with its consoles.
    chats = new Chats(repo, data, { bin: '/bin/false', runFolder: () => dir });
    assert.equal(chats.get('main').id, chat);
    assert.equal(chats.consoles.terminal('t-old').chat, chat);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('what Claude is told about the consoles has obvious secrets blanked; the person\'s own text stays as it was', () => {
  const now = 1_000_000;
  const report = runReport([{ command: 'mysql -u root -pS3cret -e "select 1"', status: 'done', exitCode: 0, output: 'connected with password=hunter2\nAuthorization: Bearer abc.def\n', branch: 'main' }]);
  assert.match(report, /-p\[hidden\]/);
  assert.match(report, /password=\[hidden\]/);
  assert.match(report, /Authorization: Bearer \[hidden\]/);
  assert.ok(!/S3cret|hunter2|abc\.def/.test(report));

  const running = runningNote([{ command: 'serve --token tok123', output: 'api_key: sk-999', startedAt: now - 1000 }], now);
  assert.ok(!/tok123|sk-999/.test(running));
  assert.match(running, /--token \[hidden\]/);

  const own = ownNote([{ name: 'Console', runs: [{ command: 'curl https://ann:pw@example.com', status: 'done', output: 'secret=xyz', startedAt: now - 10, endedAt: now }] }], now);
  assert.match(own, /https:\/\/ann:\[hidden\]@example\.com/);
  assert.match(own, /secret=\[hidden\]/);
  assert.ok(!/:pw@|xyz/.test(own));
});
