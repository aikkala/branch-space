// Run with: npm test
// One console per branch (and more when asked): where the commands of a branch's chats show, which console a command
// goes to, notes after a merge, and consoles of closed branches (see server/consoles.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { Consoles, FIRST_NAME, MAX_NOTES, MAX_PER_BRANCH, cleanName } from './consoles.js';
import { consoleAsked, consolesNote, takeRuns } from './chatRuns.js';

const posix = process.platform !== 'win32';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-branch-consoles-'));
  const work = path.join(dir, 'work');
  const data = path.join(dir, 'data');
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'wait.sh'), `while [ ! -e "${dir}/go" ]; do sleep 0.05; done\necho finished\n`);
  return { dir, work, data };
}

/** Wait until `check()` holds, looking whenever `emitter` sends `event`. */
function until(emitter, event, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      emitter.off(event, listen);
      fn(value);
    };
    const listen = () => {
      const v = check();
      if (v) done(resolve, v);
    };
    const timer = setTimeout(() => done(reject, new Error('timed out')), ms);
    emitter.on(event, listen);
    listen();
  });
}

test('a branch has one console to begin with; more can be opened, renamed, cleared and closed', () => {
  const { dir, data } = setup();
  const consoles = new Consoles(data, { askpass: false });
  try {
    const seen = [];
    consoles.on('terminal', (t) => seen.push(t.name));
    const first = consoles.firstTerminal('main');
    assert.equal(first.name, FIRST_NAME);
    assert.equal(first.first, true);
    assert.equal(consoles.firstTerminal('main').id, first.id, 'only one first console per branch');

    const second = consoles.openTerminal('main');
    assert.equal(second.name, 'Console 2');
    const server = consoles.openTerminal('main', '  server  ');
    assert.equal(server.name, 'server');
    assert.equal(consoles.openTerminal('main', 'Server').name, 'Server 2', 'names stay apart');
    assert.deepEqual(consoles.terminalsOf('main').map((t) => t.name), ['Console', 'Console 2', 'server', 'Server 2']);
    assert.deepEqual(consoles.terminalsOf('feature/x'), [], 'other branches have their own');

    assert.equal(consoles.renameTerminal(second.id, 'tests').name, 'tests');
    assert.equal(consoles.renameTerminal(null, 'main one', 'main').name, 'main one', 'the first, named by its branch');
    assert.throws(() => consoles.renameTerminal(second.id, '   '), /Give the console a name/);
    assert.equal(cleanName('a\nb\tc'), 'a b c');

    assert.throws(() => consoles.closeTerminal(first.id), /first console stays/);
    consoles.closeTerminal(second.id);
    assert.equal(consoles.terminal(second.id), null);
    for (let i = consoles.terminalsOf('main').length; i < MAX_PER_BRANCH; i++) consoles.openTerminal('main');
    assert.throws(() => consoles.openTerminal('main'), /at most/);

    // Kept after a restart.
    const again = new Consoles(data, { askpass: false });
    assert.deepEqual(again.terminalsOf('main').map((t) => t.name), consoles.terminalsOf('main').map((t) => t.name));
    assert.ok(seen.includes('server'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a command goes to the console the person looks at, or a free one, or a new one; never waits or interrupts', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { askpass: false, scanMs: 50 });
  try {
    const first = consoles.firstTerminal('main');
    const tests = consoles.openTerminal('main', 'tests');
    assert.equal(consoles.pickTerminal('main').terminal.id, first.id, 'the first console by default');
    consoles.lookAt('main', tests.id);
    assert.equal(consoles.pickTerminal('main').terminal.id, tests.id, 'the one the person looks at');

    // A server keeps "tests" busy: the next command goes to the free first console, the one after to a new console.
    const server = await consoles.start({ command: 'sh wait.sh', folder: work, branch: 'main' });
    assert.equal(server.terminal, tests.id);
    assert.equal(consoles.busyTerminal(tests.id).id, server.id);
    const next = consoles.pickTerminal('main');
    assert.equal(next.terminal.id, first.id);
    assert.equal(next.moved, true);
    assert.equal(next.wanted.id, tests.id);
    const second = await consoles.start({ command: 'sh wait.sh', folder: work, branch: 'main' });
    assert.equal(second.terminal, first.id);
    const third = consoles.pickTerminal('main');
    assert.equal(third.terminal.name, 'Console 3', 'a new console when all are busy');
    assert.equal(third.moved, true);

    // Claude may name a console: a busy one is passed over, a name the branch has no console for opens one.
    assert.equal(consoles.pickTerminal('main', { named: 'TESTS' }).moved, true);
    const named = consoles.pickTerminal('main', { named: 'docs' });
    assert.equal(named.terminal.name, 'docs');
    assert.equal(named.moved, false);
    assert.equal(consoles.pickTerminal('main', { named: 'docs' }).terminal.id, named.terminal.id);

    // Something running stops a console from being closed.
    assert.throws(() => consoles.closeTerminal(tests.id), /still running/);
    fs.writeFileSync(path.join(dir, 'go'), '');
    await until(consoles, 'console', () => consoles.runningCount === 0);
    assert.equal(consoles.busyTerminal(tests.id), null);
    assert.deepEqual(consoles.terminalRuns(tests.id).map((c) => c.id), [server.id]);
    consoles.clearTerminal(tests.id);
    assert.deepEqual(consoles.terminalRuns(tests.id), [], 'clearing takes its finished commands out');
  } finally {
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('after a merge each console of the branch says so; a running program may need a restart', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { askpass: false, scanMs: 50 });
  try {
    const idle = consoles.firstTerminal('main');
    const busy = consoles.openTerminal('main', 'server');
    await consoles.start({ command: 'sh wait.sh', folder: work, branch: 'main', terminal: busy.id });
    consoles.noteMerged('main', 'feature/login');
    assert.deepEqual(consoles.terminal(idle.id).notes.map((n) => n.text), ['Work from feature/login was added here.']);
    assert.deepEqual(consoles.terminal(busy.id).notes.map((n) => n.text), ['Work from feature/login was added here. Running programs may need a restart to use it.']);
    assert.equal(consoles.terminal(busy.id).notes[0].kind, 'merge');
    // A branch with no console yet gets none made for the note (consoles belong to chats, which make their own).
    consoles.noteMerged('autopilot/x', 'feature/a');
    assert.deepEqual(consoles.terminalsOf('autopilot/x'), []);
    for (let i = 0; i < MAX_NOTES + 5; i++) consoles.noteMerged('main', `f${i}`);
    assert.equal(consoles.terminal(idle.id).notes.length, MAX_NOTES, 'only the newest notes are kept');
  } finally {
    fs.writeFileSync(path.join(dir, 'go'), '');
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a closed branch's consoles say so and stay (among the earlier ones) rather than vanishing mid-run", { skip: !posix && 'needs a POSIX shell' }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { askpass: false, scanMs: 50 });
  try {
    const t = consoles.firstTerminal('feature/x');
    const run = await consoles.start({ command: 'sh wait.sh', folder: work, branch: 'feature/x' });
    assert.equal(run.terminal, t.id);
    consoles.branchGone('feature/x', { merged: true });
    const gone = consoles.terminal(t.id);
    assert.ok(gone.gone);
    assert.equal(gone.gone.merged, true);
    assert.match(gone.notes.at(-1).text, /feature\/x was merged and closed/);
    assert.deepEqual(consoles.terminalsOf('feature/x'), [], 'no longer among the open ones');
    assert.equal(consoles.terminalsOf('feature/x', { gone: true })[0].id, t.id);
    consoles.tidy();
    assert.ok(consoles.terminal(t.id), 'kept while something runs in it');
    consoles.closeFinished();
    assert.ok(consoles.terminal(t.id), 'also by "Close all finished"');

    // A new branch of the same name gets a console of its own.
    const fresh = consoles.firstTerminal('feature/x');
    assert.notEqual(fresh.id, t.id);
    assert.deepEqual(consoles.terminalList().map((x) => x.id).sort(), [t.id, fresh.id].sort());
    // Once nothing runs there any more, the closed branch's console can be closed.
    fs.writeFileSync(path.join(dir, 'go'), '');
    await until(consoles, 'console', () => consoles.runningCount === 0);
    consoles.closeTerminal(t.id);
    assert.equal(consoles.terminal(t.id), null);
  } finally {
    fs.writeFileSync(path.join(dir, 'go'), '');
    consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('undoing a removal opens the closed consoles again; consoles from before (a plain list of commands) go to their branch\'s first', () => {
  const { dir, data } = setup();
  try {
    const consoles = new Consoles(data, { askpass: false });
    const t = consoles.firstTerminal('feature/y');
    consoles.branchGone('feature/y');
    assert.match(consoles.terminal(t.id).notes.at(-1).text, /feature\/y was removed/);
    consoles.branchBack('feature/y');
    assert.equal(consoles.terminal(t.id).gone, null);
    assert.equal(consoles.firstTerminal('feature/y').id, t.id);

    fs.mkdirSync(path.join(dir, 'old'));
    fs.writeFileSync(path.join(dir, 'old', 'consoles.json'), JSON.stringify([
      { id: 'a', command: 'npm test', branch: 'main', status: 'done', startedAt: 1, endedAt: 2, output: 'ok' },
      { id: 'b', command: 'npm start', branch: 'main', status: 'running', startedAt: 3, output: '' },
    ]));
    const old = new Consoles(path.join(dir, 'old'), { askpass: false });
    const first = old.terminalsOf('main')[0];
    assert.equal(first.name, FIRST_NAME);
    assert.deepEqual(old.terminalRuns(first.id).map((c) => c.id), ['a', 'b']);
    assert.equal(old.get('b').status, 'stopped', 'one running when the app stopped shows as stopped');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude can name the console a command runs in, and is told the branch\'s consoles and what runs in each', () => {
  const { text, commands, runs } = takeRuns('Starting it.\n```run console="server"\nnpm start\n```\nAnd:\n```run console=tests\nnpm test\n```\n```run\nls\n```');
  assert.equal(text, 'Starting it.\n\nAnd:');
  assert.deepEqual(commands, ['npm start', 'npm test', 'ls']);
  assert.deepEqual(runs.map((r) => r.console), ['server', 'tests', null]);
  assert.equal(consoleAsked(" console='my server'"), 'my server');
  assert.equal(consoleAsked(''), null);

  const now = 1_000_000;
  assert.equal(consolesNote([{ name: 'Console', running: null }], now), '', 'nothing to say for one free console');
  const note = consolesNote([
    { name: 'Console', running: null },
    { name: 'server', running: { command: 'npm start', startedAt: now - 125_000 } },
  ], now);
  assert.match(note, /"Console": free/);
  assert.match(note, /"server": running `npm start` for 2 min/);
});

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/reply-$n.txt" ]; then r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply-$n.txt"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

test('in the chat, a command runs in the console Claude named, a busy console is passed over, and the card names the console', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, data } = setup();
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Starting the server.\n\n```run console="server"\nsh wait.sh\n```');
  fs.writeFileSync(path.join(dir, 'reply-3.txt'), 'And the tests.\n\n```run console="server"\nsh wait.sh\n```');
  const chats = new Chats(new Repo(repoDir), data, { bin: fakeClaude(dir), runFolder: () => work });
  const runs = (b) => chats.viewOf(b).messages.filter((m) => m.role === 'run');
  try {
    await chats.send('start the server in a console called server', 'main', { defaultBranch: 'main' });
    await until(chats, 'chat', () => runs('main')[0] && !runs('main')[0].checking && chats.viewOf('main').status === 'idle');
    await chats.approveRun('main', runs('main')[0].id);
    const first = await until(chats, 'chat', () => runs('main')[0].status === 'running' && runs('main')[0]);
    assert.equal(first.consoleName, 'server', 'the card names the console');
    const server = chats.consoles.terminal(first.terminal);
    assert.equal(server.name, 'server');
    assert.equal(server.branch, 'main');
    assert.equal(chats.consoles.get(first.consoleId).terminal, server.id);

    // Claude is told the branch's consoles and what runs in each.
    await chats.send('what runs now?', 'main');
    await until(chats, 'chat', () => chats.viewOf('main').status === 'idle' && chats.viewOf('main').messages.at(-1).text === 'reply 2');
    assert.match(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8'), /"server": running `sh wait\.sh`/);

    // Asked for the busy "server" console again: it runs in a free one instead and the card says why.
    await chats.send('run it again', 'main');
    await until(chats, 'chat', () => runs('main')[1] && !runs('main')[1].checking && chats.viewOf('main').status === 'idle');
    await chats.approveRun('main', runs('main')[1].id);
    const second = await until(chats, 'chat', () => runs('main')[1].status === 'running' && runs('main')[1]);
    assert.notEqual(second.terminal, server.id);
    assert.equal(second.busyConsole, 'server');
    assert.equal(second.consoleName, FIRST_NAME);
  } finally {
    fs.writeFileSync(path.join(dir, 'go'), '');
    await new Promise((r) => setTimeout(r, 300));
    chats.consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
