// Run with: npm test
// "Let Claude see what I run here" applies only from the moment it is switched on (see Consoles.setShare): each of the
// person's own commands notes as it starts whether Claude may see it, so a command run while it was off never reaches
// Claude, not after switching it on either, and switching it off mid-command hides that command from then on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { Consoles } from './consoles.js';
import { consolesNote, ownNote } from './chatRuns.js';

const skip = process.platform === 'win32' && 'needs a POSIX shell';

async function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-share-')));
  const work = path.join(dir, 'work');
  const data = path.join(dir, 'data');
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(work);
  fs.mkdirSync(repoDir);
  // (Prints a line, waits until told to go on, then prints another.)
  fs.writeFileSync(path.join(work, 'wait.sh'), `echo "first-$1"\nwhile [ ! -e "${dir}/go-$1" ]; do sleep 0.05; done\necho "second-$1"\n`);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  const consoles = new Consoles(data, { askpass: false, scanMs: 50 });
  const chats = new Chats(new Repo(repoDir), data, { bin: '/bin/false', runFolder: () => work, consoles });
  const chat = chats.get('main').id;
  const t = consoles.firstTerminal('main', { chat });
  const go = (name) => fs.writeFileSync(path.join(dir, `go-${name}`), '');
  const done = () => {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, work, data, consoles, chats, chat, t, go, done };
}

/** Wait until `check(run)` holds for run `id`. */
function until(consoles, id, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      clearTimeout(timer);
      consoles.off('console', listen);
      fn(value);
    };
    const listen = () => {
      const c = consoles.get(id);
      if (c && check(c)) finish(resolve, c);
    };
    const timer = setTimeout(() => finish(reject, new Error(`timed out: ${JSON.stringify(consoles.get(id)).slice(0, 1500)}`)), ms);
    consoles.on('console', listen);
    listen();
  });
}
const ended = (consoles, id) => until(consoles, id, (c) => c.status !== 'running');

/** Everything Claude is told about the person's own commands with a message (see Chats.send). */
const told = (s) => ownNote(s.consoles.ownFor('main', { chat: s.chat })) + consolesNote(s.chats.consolesFor('main'));

test('a command run while sharing was off stays hidden from Claude after sharing is switched on', { skip, timeout: 30000 }, async () => {
  const s = await setup();
  try {
    s.consoles.setShare(s.t.id, false);
    const quiet = await s.consoles.runOwn({ terminal: s.t.id, command: 'echo private-thing', folder: s.work });
    assert.equal((await ended(s.consoles, quiet.id)).shared, false, 'it notes that Claude may not see it');
    // One still running while it was off, too.
    const running = await s.consoles.runOwn({ terminal: s.t.id, command: 'sh wait.sh off', folder: s.work });
    await until(s.consoles, running.id, (c) => /first-off/.test(c.output));

    const on = s.consoles.setShare(s.t.id, true);
    assert.equal(on.share, true);
    assert.equal(on.notes.at(-1).text, 'Claude can now see what you run here (from now on).');
    assert.deepEqual(s.consoles.ownFor('main', { chat: s.chat }), [{ name: s.t.name, runs: [] }]);
    // (The running one is only said to keep the console busy, not what it is.)
    let now = told(s);
    assert.match(now, /something of their own/);
    for (const secret of ['private-thing', 'wait.sh', 'first-off']) assert.ok(!now.includes(secret), `${secret} stays hidden`);

    s.go('off');
    await ended(s.consoles, running.id);
    now = told(s);
    for (const secret of ['private-thing', 'wait.sh', 'second-off']) assert.ok(!now.includes(secret), `${secret} stays hidden after it ended`);
  } finally {
    s.done();
  }
});

test('a command run while sharing is on is told to Claude, while it runs and once it ended', { skip, timeout: 30000 }, async () => {
  const s = await setup();
  try {
    assert.equal(s.consoles.terminalView(s.t).share, true, 'on by default');
    const r = await s.consoles.runOwn({ terminal: s.t.id, command: 'sh wait.sh on', folder: s.work });
    assert.equal(r.shared, true);
    await until(s.consoles, r.id, (c) => /first-on/.test(c.output));
    let now = told(s);
    assert.match(now, /`sh wait\.sh on`: still running/);
    assert.match(now, /first-on/, 'its latest output so far');
    assert.match(now, /running `sh wait\.sh on` for .* \(the person typed it themselves\)/);

    s.go('on');
    await ended(s.consoles, r.id);
    now = told(s);
    assert.match(now, /`sh wait\.sh on`: finished fine/);
    assert.match(now, /second-on/);
  } finally {
    s.done();
  }
});

test('switching sharing off mid-command hides that command from then on, also after switching it back on', { skip, timeout: 30000 }, async () => {
  const s = await setup();
  try {
    const earlier = await s.consoles.runOwn({ terminal: s.t.id, command: 'echo earlier-thing', folder: s.work });
    await ended(s.consoles, earlier.id);
    const r = await s.consoles.runOwn({ terminal: s.t.id, command: 'sh wait.sh mid', folder: s.work });
    await until(s.consoles, r.id, (c) => /first-mid/.test(c.output));
    assert.match(told(s), /sh wait\.sh mid/, 'seen while sharing is on');

    const off = s.consoles.setShare(s.t.id, false);
    assert.equal(off.notes.at(-1).text, 'Claude no longer sees what you run here.');
    assert.equal(s.consoles.get(r.id).shared, false);
    let now = told(s);
    assert.ok(!now.includes('wait.sh'), 'not named any more');
    assert.match(now, /something of their own/);

    // Back on while it still runs: it stays hidden, its further output too, and so does what ran before.
    s.consoles.setShare(s.t.id, true);
    s.go('mid');
    await ended(s.consoles, r.id);
    now = told(s);
    for (const secret of ['wait.sh', 'first-mid', 'second-mid', 'earlier-thing']) assert.ok(!now.includes(secret), `${secret} stays hidden`);

    // What runs from now on is seen again.
    const next = await s.consoles.runOwn({ terminal: s.t.id, command: 'echo later-thing', folder: s.work });
    await ended(s.consoles, next.id);
    const runs = s.consoles.ownFor('main', { chat: s.chat })[0].runs;
    assert.deepEqual(runs.map((x) => x.command), ['echo later-thing']);
  } finally {
    s.done();
  }
});

test('the person\'s commands saved before each noted whether Claude may see them count as not seen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-share-old-'));
  try {
    const at = Date.now() - 60_000;
    const own = { kind: 'own', branch: 'main', chat: null, terminal: 't-1', status: 'done', exitCode: 0, startedAt: at, endedAt: at + 10, output: 'old output\n' };
    fs.writeFileSync(path.join(dir, 'consoles.json'), JSON.stringify({
      terminals: [{ id: 't-1', branch: 'main', chat: 'c1', name: 'Console', first: true, createdAt: at - 10, notes: [], gone: null, share: true }],
      runs: [
        { id: 'old', command: 'echo old-thing', ...own },
        { id: 'old-running', command: 'echo old-running', ...own, status: 'running', exitCode: null, endedAt: null },
        { id: 'new', command: 'echo new-thing', ...own, shared: true },
      ],
    }));
    const consoles = new Consoles(dir);
    assert.equal(consoles.get('old').shared, false);
    assert.equal(consoles.get('old-running').shared, false);
    assert.deepEqual(consoles.ownFor('main', { chat: 'c1' })[0].runs.map((x) => x.command), ['echo new-thing']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
