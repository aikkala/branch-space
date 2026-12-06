// Run with: npm test
// The chat's commands run in the project's own folder, which may be on another branch than the chat (issue #14):
// Claude is told which branch the folder is on, and the person is warned before a command runs there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, runPlace } from './chat.js';
import { folderHead, folderMismatch, folderNote, runReport, sameMismatch } from './chatRuns.js';
import { folderWarning, runWhere } from '../web/src/chatRun.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

/** A project on main with an old branch, its folder switched to that old branch, and a script only main has. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-folderbranch-'));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  await git(['branch', 'old-branch'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'search.sh'), 'echo found 3\n');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'add search');
  await git(['checkout', '-q', 'old-branch'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'search.sh'), 'echo old search\n'); // (not saved: there in the folder)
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
  return { dir, repoDir, fake };
}

const runsLog = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);
const lastRun = (view) => view.messages.filter((m) => m.role === 'run').at(-1);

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

test('a folder on another branch than the chat is a mismatch; one on the branch, or at its commit, is not', () => {
  assert.equal(folderMismatch({ branch: 'main', sha: 'a' }, 'main', 'b'), null);
  assert.equal(folderMismatch({ branch: null, sha: 'a' }, 'feature/x', 'a'), null, 'a copy opened at the branch\'s commit');
  assert.deepEqual(folderMismatch({ branch: 'old-branch', sha: 'c' }, 'main', 'a'), { folderBranch: 'old-branch', sha: 'c' });
  assert.deepEqual(folderMismatch({ branch: null, sha: 'c' }, 'main', 'a'), { folderBranch: null, sha: 'c' });
  assert.equal(folderMismatch(null, 'main', 'a'), null, 'unknown: no warning');
  assert.equal(sameMismatch(null, undefined), true);
  assert.equal(sameMismatch({ folderBranch: 'x', sha: 'c' }, { folderBranch: 'x', sha: 'c' }), true);
  assert.equal(sameMismatch({ folderBranch: 'x', sha: 'c' }, null), false);
});

test('Claude is told which branch the project folder is on, and warned when it is not the chat\'s', () => {
  assert.match(folderNote({ branch: 'main', sha: 'a' }, 'main', 'a'), /on branch `main` right now, the same as this chat/);
  const warn = folderNote({ branch: 'old-branch', sha: 'c' }, 'main', 'a');
  assert.match(warn, /on branch `old-branch` right now, NOT on `main`/);
  assert.match(warn, /do not suggest pulling, merging or switching branches/);
  assert.match(folderNote({ branch: null, sha: 'c0ffee12' }, 'main', 'a'), /commit c0ffee1 \(on no branch\)/);
  assert.match(runPlace('main', 'main', '/p', { here: { branch: 'old-branch', sha: 'c' }, sha: 'a' }), /project's own folder \(\/p\).*NOT on `main`/);
  assert.doesNotMatch(runPlace('feature/x', 'main', null, { here: { branch: 'old-branch', sha: 'c' } }), /old-branch/, 'other branches run in their own copy');
  assert.match(runReport([{ command: 'bash search.sh', status: 'done', exitCode: 0, output: '', branch: 'main', mismatch: { folderBranch: 'old-branch', sha: 'c' } }]), /Ran `bash search.sh` \(in a folder on branch `old-branch`, not on `main`\)/);
});

test('the command card warns in plain words, and asks to run anyway', () => {
  const m = { status: 'asking', mismatch: { folderBranch: 'old-branch', sha: 'c0ffee12' } };
  assert.equal(folderWarning(m, 'main'), 'Your project folder currently has branch old-branch open, not main. The command runs on what the folder has, so it may not match what Claude looked at. Run anyway?');
  assert.match(folderWarning({ ...m, mismatch: { folderBranch: null, sha: 'c0ffee12' } }, 'main'), /currently has an older point \(c0ffee1\) open that isn't on any branch, not main/);
  assert.equal(folderWarning({ ...m, status: 'done' }, 'main'), 'This ran in your project folder while it was on the branch old-branch, not on main.');
  assert.doesNotMatch(folderWarning({ ...m, role: 'later' }, 'main'), /Run anyway/);
  assert.equal(folderWarning({ status: 'asking' }, 'main'), '');
});

test('in the main chat with the folder on an old branch: Claude knows, the card warns, and an always allowed command asks', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    assert.deepEqual((await folderHead(repoDir)).branch, 'old-branch');
    assert.equal(await folderHead(dir), null, 'not a git folder');
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Running it.\n\n```run\nbash search.sh\n```');
    fs.writeFileSync(path.join(dir, 'reply-3.txt'), 'Again.\n\n```run\nbash search.sh\n```');
    const data = path.join(dir, 'data');
    const chats = new Chats(new Repo(repoDir), data, { bin: fake });
    await chats.send('run the search', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    const first = runsLog(dir)[0];
    assert.match(first, /that folder is on branch `old-branch` right now, NOT on `main`/, 'Claude is told, in its setup and its message');
    let run = lastRun(view);
    assert.equal(run.status, 'asking');
    assert.equal(run.mismatch.folderBranch, 'old-branch');
    assert.equal(run.where, 'project', 'the main chat runs in the project folder');
    assert.equal(runWhere(run, 'main', 'main'), 'Runs in your project folder.');

    // Run anyway, and remember it: it runs in the folder as it is, and Claude hears where it ran.
    await chats.approveRun('main', run.id, { always: true });
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, 'old search\n');
    view = await until(chats, 'main', (v) => v.status === 'idle' && v.messages.at(-1).text === 'reply 2');
    assert.match(runsLog(dir)[1], /Ran `bash search.sh` \(in a folder on branch `old-branch`, not on `main`\)/);

    // Even though it is always allowed now, it asks again while the folder is on the other branch.
    await chats.send('again', 'main');
    view = await until(chats, 'main', (v) => v.status === 'idle' && v.messages.filter((m) => m.role === 'run').length === 2 && !lastRun(v).checking);
    assert.equal(lastRun(view).status, 'asking');
    assert.notEqual(lastRun(view).auto, true);
    await chats.skipRun('main', lastRun(view).id);

    // Back on main: no warning, Claude is told it is the same, and the allowed command runs without asking.
    fs.rmSync(path.join(repoDir, 'search.sh'));
    await git(['checkout', '-q', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(dir, 'reply-4.txt'), '```run\nbash search.sh\n```');
    await chats.send('and now?', 'main');
    view = await until(chats, 'main', (v) => v.messages.filter((m) => m.role === 'run').length === 3 && lastRun(v).status === 'done');
    assert.match(runsLog(dir)[3], /on branch `main` right now, the same as this chat/);
    assert.equal(lastRun(view).auto, true);
    assert.equal(lastRun(view).mismatch, null);
    assert.equal(lastRun(view).output, 'found 3\n');
    await until(chats, 'main', (v) => v.status === 'idle' && v.messages.at(-1).text === 'reply 5');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when the folder moves to another branch after the card was shown, approving asks again', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.rmSync(path.join(repoDir, 'search.sh'));
    await git(['checkout', '-q', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash search.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    assert.equal(lastRun(view).mismatch, null);
    await git(['checkout', '-q', 'old-branch'], { cwd: repoDir });
    await assert.rejects(chats.approveRun('main', lastRun(view).id), /moved to another branch/);
    view = chats.viewOf('main');
    assert.equal(lastRun(view).status, 'asking');
    assert.equal(lastRun(view).mismatch.folderBranch, 'old-branch');
    await chats.approveRun('main', lastRun(view).id); // (now the person saw the warning: run anyway)
    view = await until(chats, 'main', (v) => v.status === 'idle' && v.messages.at(-1).text === 'reply 2');
    assert.match(lastRun(view).output, /No such file/, 'the old branch has no such script');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the card says where a command runs: a branch\'s own copy, or the project folder when that branch is open there', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.rmSync(path.join(repoDir, 'search.sh'));
    await git(['checkout', '-q', 'main'], { cwd: repoDir });
    await git(['branch', 'feature/x'], { cwd: repoDir });
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash search.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    await chats.send('run it', 'feature/x', { defaultBranch: 'main' });
    let view = await until(chats, 'feature/x', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    assert.equal(lastRun(view).where, 'copy');
    assert.equal(lastRun(view).mismatch, null);
    assert.equal(runWhere(lastRun(view), 'feature/x', 'main'), "Runs in this branch's own copy.");
    await chats.skipRun('feature/x', lastRun(view).id);

    // The project folder now has feature/x open: its chat's commands run there, and the card says so.
    await git(['checkout', '-q', 'feature/x'], { cwd: repoDir });
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), '```run\nbash search.sh\n```');
    await chats.send('and here?', 'feature/x');
    view = await until(chats, 'feature/x', (v) => v.status === 'idle' && v.messages.filter((m) => m.role === 'run').length === 2 && !lastRun(v).checking);
    assert.equal(lastRun(view).where, 'project');
    assert.equal(runWhere(lastRun(view), 'feature/x', 'main'), 'Runs in your project folder.');
    await chats.skipRun('feature/x', lastRun(view).id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a command for later says where it will run, and warns when the project folder is on another branch', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    chats.get('main').defaultBranch = 'main';
    const main = await chats.laterMessage('main', { command: 'bash search.sh', wait: 'everything' });
    assert.equal(main.where, 'project');
    assert.equal(main.mismatch.folderBranch, 'old-branch');
    assert.equal(runWhere(main, 'main', 'main'), 'Runs in your project folder.');
    assert.match(folderWarning(main, 'main'), /^Your project folder currently has branch old-branch open, not main\./);
    await git(['branch', 'feature/y', 'main'], { cwd: repoDir });
    chats.get('feature/y').defaultBranch = 'main';
    const other = await chats.laterMessage('feature/y', { command: 'bash search.sh', wait: 'everything' });
    assert.equal(other.where, 'copy');
    assert.equal(other.mismatch, undefined);
    assert.ok(!fs.existsSync(chats.ownRunFolder('feature/y')), 'saying where it will run makes no copy yet');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch\'s own copy isn\'t made afresh under a command of Claude\'s that still runs there', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.rmSync(path.join(repoDir, 'search.sh'));
    await git(['checkout', '-q', 'main'], { cwd: repoDir });
    await git(['branch', 'feature/z', 'main'], { cwd: repoDir });
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    chats.get('feature/z');
    const first = await chats.runFolder('feature/z');
    assert.notEqual(path.resolve(first), path.resolve(repoDir), 'the branch has its own copy');
    const before = (await git(['rev-parse', 'HEAD'], { cwd: first })).stdout.trim();
    fs.writeFileSync(path.join(first, 'server.log'), 'still here');

    // A command of Claude's runs in that copy while the branch moves on.
    const c = await chats.consoles.start({ command: 'sleep 30', folder: first, env: process.env, branch: 'feature/z', kind: 'run', runId: 'r1', terminal: chats.consoles.firstTerminal('feature/z').id });
    try {
      await git(['checkout', '-q', 'feature/z'], { cwd: repoDir });
      fs.writeFileSync(path.join(repoDir, 'more.txt'), 'more');
      await git(['add', '.'], { cwd: repoDir });
      await commit(repoDir, 'moves on');
      await git(['checkout', '-q', 'main'], { cwd: repoDir });

      assert.equal(await chats.runFolder('feature/z'), first);
      assert.equal((await git(['rev-parse', 'HEAD'], { cwd: first })).stdout.trim(), before, 'the copy was left as it was');
      assert.equal(fs.readFileSync(path.join(first, 'server.log'), 'utf8'), 'still here');
    } finally {
      chats.consoles.stop(c.id);
    }

    // Once nothing runs there, the next command gets the copy brought up to date.
    for (let i = 0; i < 100 && chats.consoles.runningIn(first); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(chats.consoles.runningIn(first), false);
    assert.equal(await chats.runFolder('feature/z'), first);
    assert.ok(fs.existsSync(path.join(first, 'more.txt')), 'brought up to date once nothing runs there');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
