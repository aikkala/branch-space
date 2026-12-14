// The person changes a command Claude suggested in the chat before it runs (or before it is set up to run later).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, turnPrompt } from './chat.js';
import { changedNote, editedCommand, runReport } from './chatRuns.js';
import { laterSaid } from './chatLater.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  return repoDir;
}

/** A stand-in for the claude CLI: reply N is reply-N.txt (or "reply N"); it logs what it was given. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/reply-$n.txt" ]; then r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply-$n.txt"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

const runsLog = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);

function until(chats, branch, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      chats.off('chat', listen);
      fn(value);
    };
    const listen = (b) => {
      if (b === branch && check(chats.viewOf(branch))) done(resolve, chats.viewOf(branch));
    };
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.viewOf(branch)).slice(0, 1500)}`)), ms);
    chats.on('chat', listen);
    listen(branch);
  });
}

const lastRun = (view) => view.messages.filter((m) => m.role === 'run').at(-1);
const later = (view) => view.messages.filter((m) => m.role === 'later').at(-1);
const idle = (view) => view.status === 'idle';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatrunedit-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  // (It says which arguments it was given, to tell which command really ran.)
  fs.writeFileSync(path.join(work, 'search.sh'), 'echo "searched with: $*"\n');
  return { dir, work };
}

test('a changed command is cleaned up like Claude\'s own, and Claude is told what it was changed from', () => {
  assert.equal(editedCommand('  $ bash search.sh --limit 2  \n'), 'bash search.sh --limit 2');
  assert.equal(editedCommand('bash a.sh \\\n  --x\n\n'), 'bash a.sh \\\n--x');
  assert.throws(() => editedCommand('   \n '), /Write the command to run/);
  assert.throws(() => editedCommand('x'.repeat(2001)), /too long/);

  assert.equal(changedNote({ command: 'a' }), '');
  assert.equal(changedNote({ command: 'a', suggested: 'a' }), '');
  assert.equal(changedNote({ command: 'b', suggested: 'a' }), ' (the person changed it from your `a`)');

  const report = runReport([
    { command: 'bash search.sh --limit 2', suggested: 'bash search.sh --limit 10', status: 'done', exitCode: 0, output: 'ok\n' },
    { command: 'npm test -- x', suggested: 'npm test', status: 'skipped' },
  ]);
  assert.match(report, /Ran `bash search.sh --limit 2` \(the person changed it from your `bash search.sh --limit 10`\): it finished with exit code 0/);
  assert.match(report, /The person chose not to run `npm test -- x` \(the person changed it from your `npm test`\)/);

  assert.match(laterSaid({ command: 'echo off', suggested: 'shutdown now', wait: 'work', status: 'waiting' }), /`echo off` \(the person changed it from your `shutdown now`\) to run by itself/);
  const history = turnPrompt({ text: 'next', branch: 'main', history: [{ role: 'run', command: 'b', suggested: 'a', status: 'skipped' }] });
  assert.match(history, /Asked to run `b` \(the person changed it from your `a`\); the person chose not to run it/);
});

test('the person can change a suggested command before running it; the changed one runs and Claude hears so', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'I will search.\n\n```run\nbash search.sh --limit 10\n```');
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'It searched with 2.');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('search please', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    const id = lastRun(view).id;
    assert.equal(lastRun(view).canAlways, true);

    // Changed into something that is asked about every time: it says why, and can't be always allowed.
    view = await chats.editRun('main', id, 'bash -c "ls"');
    assert.equal(lastRun(view).command, 'bash -c "ls"');
    assert.equal(lastRun(view).suggested, 'bash search.sh --limit 10');
    assert.equal(lastRun(view).status, 'asking', 'nothing runs until the person chooses to');
    assert.equal(lastRun(view).canAlways, false);
    assert.match(lastRun(view).why, /code written right into the command/);
    await assert.rejects(chats.approveRun('main', id, { always: true }), /can't be always allowed/);

    // Back to Claude's own: no longer marked as changed.
    view = await chats.editRun('main', id, 'bash search.sh --limit 10');
    assert.equal(lastRun(view).suggested, undefined);
    assert.equal(lastRun(view).canAlways, true);

    await assert.rejects(chats.editRun('main', id, '  '), /Write the command to run/);
    await assert.rejects(chats.editRun('main', 'nope', 'ls'), /isn't in the chat any more/);

    view = await chats.editRun('main', id, '$ bash search.sh --limit 2');
    assert.equal(lastRun(view).command, 'bash search.sh --limit 2');
    assert.equal(lastRun(view).suggested, 'bash search.sh --limit 10', 'what Claude suggested is kept through several changes');
    assert.equal(runsLog(dir).length, 1, 'changing it doesn\'t ask Claude anything');

    // The changed command is the one that runs, and Claude is told it was changed.
    await chats.approveRun('main', id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, 'searched with: --limit 2\n');
    await chats.send('how did it go?', 'main');
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'It searched with 2.');
    assert.match(runsLog(dir)[1], /Command 1: `bash search.sh --limit 2` \(the person changed it from your `bash search.sh --limit 10`\) \(on branch `[^`]+`[^)]*\), started \d\d:\d\d: finished OK \(exit code 0\)/);

    await assert.rejects(chats.editRun('main', id, 'bash search.sh'), /already dealt with/, 'once it ran, it can\'t be changed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a changed command that is always allowed still waits for the person', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash search.sh --limit 10\n```');
    const data = path.join(dir, 'data');
    const chats = new Chats(new Repo(repoDir), data, { bin: fakeClaude(dir), runFolder: () => work });
    chats.allowed.add('bash search.sh');
    await chats.send('search', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    view = await chats.editRun('main', lastRun(view).id, 'bash search.sh');
    assert.equal(lastRun(view).status, 'asking', 'the person changed it to run it themselves, so it waits for them');
    assert.equal(lastRun(view).canAlways, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a command set up to run later can be changed before it is approved, and its card follows a changed command it waits for', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Searching, then I note it.\n```run\nbash search.sh --limit 10\n```\n```when-done\nwait: command\nrun: echo done > done.txt\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('search, then note it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && later(v) && !lastRun(v).checking);
    const m = later(view);
    assert.equal(m.afterCommand, 'bash search.sh --limit 10');

    view = await chats.editRun('main', lastRun(view).id, 'bash search.sh --limit 3');
    assert.equal(later(view).afterCommand, 'bash search.sh --limit 3', 'it names the command as it is now');

    view = chats.editLater('main', m.id, 'echo finished > done.txt');
    assert.equal(later(view).command, 'echo finished > done.txt');
    assert.equal(later(view).suggested, 'echo done > done.txt');
    assert.equal(later(view).status, 'asking');
    assert.throws(() => chats.editLater('main', m.id, ''), /Write the command to run/);

    await chats.approveLater('main', m.id);
    assert.throws(() => chats.editLater('main', m.id, 'echo x'), /already dealt with/, 'once approved, exactly that command runs');
    await chats.approveRun('main', lastRun(chats.viewOf('main')).id);
    await chats.checkLater();
    await until(chats, 'main', (v) => lastRun(v).status === 'done');
    await chats.checkLater();
    await until(chats, 'main', (v) => later(v).status === 'done');
    assert.equal(fs.readFileSync(path.join(work, 'done.txt'), 'utf8'), 'finished\n', 'the changed command is the one that ran');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
