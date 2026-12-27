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
import { busyFolderWords, folderHead, folderMismatch, folderNote, openElsewhereWords, runReport, sameMismatch, unsavedFolderWords } from './chatRuns.js';
import { anywayNote, folderOpen, folderWarning, runOnLine, runOnTitle, runWhere, startWords, switchChoice, switchedNote } from '../web/src/chatRun.js';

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

test('a command set up for later warns in plain words about the folder', () => {
  const m = { status: 'asking', role: 'later', mismatch: { folderBranch: 'old-branch', sha: 'c0ffee12' } };
  assert.equal(folderWarning(m, 'main'), 'Your project folder currently has branch old-branch open, not main. The command runs on what the folder has, so it may not match what Claude looked at.');
  assert.match(folderWarning({ ...m, mismatch: { folderBranch: null, sha: 'c0ffee12' } }, 'main'), /currently has an older point \(c0ffee1\) open that isn't on any branch, not main/);
  assert.equal(folderWarning({ ...m, status: 'done' }, 'main'), 'This ran in your project folder while it was on the branch old-branch, not on main.');
  assert.doesNotMatch(folderWarning(m, 'main'), /anyway/);
  assert.equal(folderWarning({ status: 'asking' }, 'main'), '');
});

// ---- the command card's "Runs on" line says which code really runs ---------------------------------------------------

const folderOnBranch = { folderBranch: 'autopilot/2026-12-27', sha: 'a1b2c3d4e5' };
const folderOnCommit = { folderBranch: null, sha: 'c0ffee1234' };

test('"Runs on" with the folder on the chat\'s branch: main, with no warning and nothing about the folder', () => {
  const m = { status: 'asking', where: 'project', mismatch: null };
  assert.deepEqual(runOnLine(m, 'main'), { lead: 'Runs on', on: 'main', back: '', why: '', folder: false });
  assert.equal(folderOpen(m), null);
  assert.equal(startWords(m), 'Start now');
  assert.equal(anywayNote(m), '');
  assert.equal(runOnTitle(m, 'main', 'main'), 'Runs in your project folder.');
  // Afterwards nothing is said about a command that ran where it was meant to.
  assert.equal(runOnLine({ ...m, status: 'done' }, 'main'), null);
});

test('"Runs on" with the folder on another branch names that branch and why, not the chat\'s', () => {
  const m = { status: 'asking', where: 'project', mismatch: folderOnBranch };
  const line = runOnLine(m, 'main');
  assert.deepEqual(line, {
    lead: 'Runs on', on: 'autopilot/2026-12-27', back: '', folder: true,
    why: 'the branch your project folder has open (this chat is about main)',
  });
  assert.doesNotMatch(JSON.stringify(line), /main, \(this chat\)|main \(this chat\)/, 'never claims main (this chat)');
  assert.deepEqual(folderOpen(m), { name: 'autopilot/2026-12-27', detached: false });
  // The choices name their outcome; the hover text explains.
  assert.equal(startWords(m), 'Run on autopilot/2026-12-27 anyway');
  assert.equal(startWords(m, true), 'Start on autopilot/2026-12-27 anyway');
  assert.match(anywayNote(m), /^It runs on autopilot\/2026-12-27, what your project folder has open\. $/);
  assert.match(anywayNote(m, true), /whatever your project folder has open when its turn comes \(now autopilot\/2026-12-27\)/);
  const title = runOnTitle({ ...m }, 'main', 'main');
  assert.match(title, /Your project folder has the branch autopilot\/2026-12-27 open, so that is the code it uses, not main's\./);
  assert.match(title, /“Switch the folder to main and run” runs main's code instead\./);
  // Waiting in the queue: the folder is looked at again when it starts.
  assert.match(runOnTitle({ ...m, status: 'queued' }, 'main', 'main'), /looked at again when it starts/);
  // Claude named another branch for it: said as what it was meant for.
  assert.equal(runOnLine({ ...m, runOn: 'main' }, 'feature/x').why, 'the branch your project folder has open (meant for main)');
});

test('"Runs on" with the folder on a commit that is on no branch shows its short sha', () => {
  const m = { status: 'asking', where: 'project', mismatch: folderOnCommit };
  assert.deepEqual(runOnLine(m, 'main'), {
    lead: 'Runs on', on: 'c0ffee1', back: '', folder: true,
    why: "the commit your project folder has open, which isn't on any branch (this chat is about main)",
  });
  assert.equal(startWords(m), 'Run on c0ffee1 anyway');
  assert.match(runOnTitle(m, 'main', 'main'), /a commit \(c0ffee1\) that isn't on any branch/);
});

test('once the folder was switched the line is back to the chat\'s branch, with no warning', () => {
  const asking = { status: 'asking', where: 'project', mismatch: folderOnBranch };
  assert.ok(switchChoice(asking, 'main'));
  // The server clears the mismatch when it switched the folder (see Chats.switchFolderAndRun).
  const switched = { ...asking, mismatch: null, switched: { folderBranch: 'autopilot/2026-12-27', sha: 'a1b2c3d4e5' } };
  assert.deepEqual(runOnLine({ ...switched, status: 'running' }, 'main'), null, 'it runs on main, as meant');
  assert.deepEqual(runOnLine({ ...switched, status: 'asking' }, 'main'), { lead: 'Runs on', on: 'main', back: '', why: '', folder: false });
  assert.equal(startWords(switched), 'Start now');
  assert.equal(switchChoice(switched, 'main'), null);
  assert.match(switchedNote(switched, 'main'), /switched from autopilot\/2026-12-27 to main for this command, and stays on main/);
});

test('after the run the line says what it really ran on, in the past tense', () => {
  const ran = { status: 'done', where: 'project', mismatch: folderOnBranch };
  assert.deepEqual(runOnLine(ran, 'main'), {
    lead: 'Ran on', on: 'autopilot/2026-12-27', back: '', folder: true,
    why: 'the branch your project folder had open (this chat is about main)',
  });
  assert.equal(runOnLine({ ...ran, status: 'running' }, 'main').lead, 'Running on');
  assert.equal(runOnLine({ ...ran, status: 'failed', exitCode: 2 }, 'main').lead, 'Ran on');
  assert.equal(runOnLine({ ...ran, mismatch: folderOnCommit }, 'main').why, "the commit your project folder had open, which isn't on any branch (this chat is about main)");
  assert.match(runOnTitle(ran, 'main', 'main'), /It ran on what the folder had open then, the branch autopilot\/2026-12-27, not on main\./);
  // A run that never started ran on nothing: the line doesn't claim it did.
  assert.equal(runOnLine({ ...ran, status: 'skipped' }, 'main'), null);
  assert.equal(runOnLine({ ...ran, status: 'failed', exitCode: null }, 'main'), null);
  // …and a job's card shows the folder as it was when the job started (its `mismatch` is replaced then).
  const queued = { status: 'queued', jobId: 'j', where: 'project', mismatch: null };
  assert.equal(runOnLine(queued, 'main'), null, 'nothing to say while it waits on main as meant');
  assert.equal(runOnLine({ ...queued, status: 'running', mismatch: folderOnBranch }, 'main').on, 'autopilot/2026-12-27');
});

test('in the main chat with the folder on an old branch: Claude knows, the card warns, and an always allowed command asks', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    assert.deepEqual((await folderHead(repoDir)).branch, 'old-branch');
    assert.equal(await folderHead(dir), null, 'not a git folder');
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Running it.\n\n```run\nbash search.sh\n```');
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'Again.\n\n```run\nbash search.sh\n```');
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
    // The card names the code that really runs (the folder's branch), once, with why; no "main" claimed.
    assert.deepEqual(runOnLine(run, 'main'), { lead: 'Runs on', on: 'old-branch', back: '', folder: true, why: 'the branch your project folder has open (this chat is about main)' });
    assert.equal(startWords(run), 'Run on old-branch anyway');

    // Run anyway, and remember it: it runs in the folder as it is, and Claude hears where it ran (with the next message).
    await chats.approveRun('main', run.id, { always: true });
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, 'old search\n');
    assert.equal(chats.jobs.get(lastRun(view).jobId).mismatch.folderBranch, 'old-branch', 'the job keeps where it ran');
    // …and afterwards the card still says what it ran on, not main.
    assert.equal(runOnLine(lastRun(view), 'main').lead, 'Ran on');
    assert.equal(runOnLine(lastRun(view), 'main').on, 'old-branch');

    // Even though it is always allowed now, it asks again while the folder is on the other branch.
    await chats.send('again', 'main');
    view = await until(chats, 'main', (v) => v.status === 'idle' && v.messages.filter((m) => m.role === 'run').length === 2 && !lastRun(v).checking);
    assert.equal(lastRun(view).status, 'asking');
    assert.notEqual(lastRun(view).auto, true);
    assert.match(runsLog(dir)[1], /Command 1: `bash search.sh` \(it ran in a folder on branch `old-branch`, not on this chat's branch\)/);
    await chats.skipRun('main', lastRun(view).id);

    // Back on main: no warning, Claude is told it is the same, and the allowed command runs without asking.
    fs.rmSync(path.join(repoDir, 'search.sh'));
    await git(['checkout', '-q', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(dir, 'reply-3.txt'), '```run\nbash search.sh\n```');
    await chats.send('and now?', 'main');
    view = await until(chats, 'main', (v) => v.messages.filter((m) => m.role === 'run').length === 3 && lastRun(v).status === 'done');
    assert.match(runsLog(dir)[2], /on branch `main` right now, the same as this chat/);
    assert.equal(lastRun(view).auto, true);
    assert.equal(lastRun(view).mismatch, null);
    assert.equal(lastRun(view).output, 'found 3\n');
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
    view = await until(chats, 'main', (v) => lastRun(v).status === 'failed');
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
    const c = chats.jobs.start({ command: 'sleep 30', folder: first, env: process.env, branch: 'feature/z', runId: 'r1' });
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
      chats.jobs.force(c.id);
    }

    // Once nothing runs there, the next command gets the copy brought up to date.
    for (let i = 0; i < 100 && chats.jobs.runningIn(first); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(chats.jobs.runningIn(first), false);
    assert.equal(await chats.runFolder('feature/z'), first);
    assert.ok(fs.existsSync(path.join(first, 'more.txt')), 'brought up to date once nothing runs there');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- "Switch the folder to <branch> and run" ----------------------------------------------------------------------

/** The main chat with a command card waiting, while the project folder has old-branch open (and nothing unsaved). */
async function waitingCard({ keepNewFile = false } = {}) {
  const env = await setup();
  if (!keepNewFile) fs.rmSync(path.join(env.repoDir, 'search.sh'));
  fs.writeFileSync(path.join(env.dir, 'reply-1.txt'), 'Running it.\n\n```run\nbash search.sh\n```');
  const chats = new Chats(new Repo(env.repoDir), path.join(env.dir, 'data'), { bin: env.fake });
  await chats.send('run the search', 'main', { defaultBranch: 'main' });
  const view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
  return { ...env, chats, run: lastRun(view) };
}

test('the card offers to switch the project folder, and says it stays switched', () => {
  const m = { status: 'asking', where: 'project', mismatch: { folderBranch: 'old-branch', sha: 'c0ffee12' } };
  const choice = switchChoice(m, 'main');
  assert.equal(choice.label, 'Switch the folder to main and run');
  assert.match(choice.hint, /leaves your project folder on main afterwards/);
  assert.equal(switchChoice({ ...m, where: 'copy' }, 'main'), null, 'a branch\'s own copy is never switched');
  assert.equal(switchChoice({ ...m, mismatch: null }, 'main'), null);
  assert.equal(switchChoice({ ...m, status: 'done' }, 'main'), null);
  assert.equal(switchChoice({ ...m, checking: true }, 'main'), null);
  assert.equal(switchedNote({ switched: { folderBranch: 'old-branch', sha: 'c' } }, 'main'), 'Your project folder was switched from old-branch to main for this command, and stays on main.');
  assert.equal(switchedNote({}, 'main'), '');
  assert.match(runReport([{ command: 'bash search.sh', status: 'done', exitCode: 0, output: '', branch: 'main', switched: { folderBranch: 'old-branch', sha: 'c' } }]),
    /switched from branch `old-branch` to `main` first; it stays there/);
});

test('the refusals say why in plain words, and that the command can still run anyway', () => {
  assert.match(unsavedFolderWords(1, 'old-branch'), /^Your project folder has uncommitted changes in 1 file \(on old-branch\), so it wasn't switched/);
  assert.match(unsavedFolderWords(3), /in 3 files, so/);
  const busy = busyFolderWords([{ command: 'npm test', tab: 't1' }, { command: 'make train', queuedAt: 1 }, { command: 'ls', chat: { branch: 'main' } }, { command: 'x' }]);
  assert.match(busy, /^Something is running in your project folder right now \(“npm test” in the Console, “make train” from the queue, “ls” from the chat about main and 1 more\), so it wasn't switched/);
  assert.match(openElsewhereWords('main', '/w/run-main', true), /^main is open in one of Branch Space's own working folders \(\/w\/run-main\) right now/);
  assert.match(openElsewhereWords('main', '/elsewhere'), /open in another folder \(\/elsewhere\)/);
  for (const words of [busy, unsavedFolderWords(1), openElsewhereWords('main', '/w')]) {
    assert.match(words, /You can still run the command anyway, or cancel it\.$/);
    assert.doesNotMatch(words, /unsaved|not saved/i, 'developer words: uncommitted changes');
  }
});

test('switching a clean project folder: it moves to the chat\'s branch, stays there, and the command runs on it', async () => {
  const { dir, repoDir, chats, run } = await waitingCard();
  try {
    assert.equal(run.mismatch.folderBranch, 'old-branch');
    assert.ok(switchChoice(run, 'main'), 'the card offers the switch');
    await chats.switchFolderAndRun('main', run.id);
    const view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, 'found 3\n', 'it ran on main');
    assert.equal(lastRun(view).mismatch, null);
    assert.deepEqual(lastRun(view).switched, { folderBranch: 'old-branch', sha: run.mismatch.sha });
    assert.equal(runOnLine(lastRun(view), 'main'), null, 'after the switch it ran on main, as the card said: nothing to warn about');
    assert.equal(chats.jobs.get(lastRun(view).jobId).mismatch, null, 'the job ran on the chat\'s branch');
    assert.equal((await folderHead(repoDir)).branch, 'main', 'the folder stays on main afterwards');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a queued job\'s card shows the folder as it was when the job started, not when it was approved', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Queueing it.\n\n```job\nbash search.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    chats.setQueuePaused(true);
    await chats.send('run the search', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    const run = lastRun(view);
    assert.equal(run.job, true);
    assert.equal(runOnLine(run, 'main').on, 'old-branch', 'asked while the folder is on old-branch');
    assert.equal(startWords(run, true), 'Start on old-branch anyway');
    await chats.approveRun('main', run.id, { queue: true });
    assert.equal(lastRun(chats.viewOf('main')).status, 'queued');
    // The folder moves to main while the job waits: when it starts, its card shows main as it was meant (no mismatch).
    fs.rmSync(path.join(repoDir, 'search.sh'));
    await git(['checkout', '-q', 'main'], { cwd: repoDir });
    chats.setQueuePaused(false);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, 'found 3\n', 'it ran on main');
    assert.equal(lastRun(view).mismatch, null);
    assert.equal(runOnLine(lastRun(view), 'main'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a queued job that starts while the folder is on another branch says what it ran on', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Queueing it.\n\n```job\nbash search.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    await chats.send('run the search', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    await chats.approveRun('main', lastRun(view).id, { queue: true });
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, 'old search\n', 'it ran on what the folder had');
    const line = runOnLine(lastRun(view), 'main');
    assert.equal(line.lead, 'Ran on');
    assert.equal(line.on, 'old-branch');
    assert.equal(chats.jobs.get(lastRun(view).jobId).mismatch.folderBranch, 'old-branch');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a project folder with unsaved changes isn\'t switched, and the card still asks', async () => {
  const { dir, repoDir, chats, run } = await waitingCard();
  try {
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'changed, not saved');
    await assert.rejects(chats.switchFolderAndRun('main', run.id), /^Error: Your project folder has uncommitted changes in 1 file \(on old-branch\), so it wasn't switched/);
    assert.equal((await folderHead(repoDir)).branch, 'old-branch');
    assert.equal(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8'), 'changed, not saved', 'the changes are untouched');
    const now = lastRun(chats.viewOf('main'));
    assert.equal(now.status, 'asking', '"Run anyway" and "Cancel" are still there');
    assert.equal(now.mismatch.folderBranch, 'old-branch');
    assert.equal(now.switched, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the project folder isn\'t switched while something runs in it', async () => {
  const { dir, repoDir, chats, run } = await waitingCard();
  const tab = chats.jobs.start({ command: 'sleep 30', folder: repoDir, env: process.env, branch: 'old-branch', tab: 'tab-1', source: 'person' });
  try {
    await assert.rejects(chats.switchFolderAndRun('main', run.id), /Something is running in your project folder right now \(“sleep 30” in the Console\), so it wasn't switched/);
    assert.equal((await folderHead(repoDir)).branch, 'old-branch');
    assert.equal(lastRun(chats.viewOf('main')).status, 'asking');
  } finally {
    chats.jobs.force(tab.id);
  }
  try {
    for (let i = 0; i < 100 && chats.jobs.runningIn(repoDir); i++) await new Promise((r) => setTimeout(r, 100));
    // Once it has ended, the switch goes ahead.
    await chats.switchFolderAndRun('main', run.id);
    await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal((await folderHead(repoDir)).branch, 'main');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the unsaved-changes refusal carries the files, and resolving it (keep or discard) switches the folder and runs', async () => {
  const { dir, repoDir, chats, run } = await waitingCard();
  try {
    await git(['config', 'user.name', 'T'], { cwd: repoDir });
    await git(['config', 'user.email', 't@example.com'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'changed, not saved');
    fs.writeFileSync(path.join(repoDir, 'scratch.txt'), 'untracked'); // (left alone)
    const err = await chats.switchFolderAndRun('main', run.id).then(() => null, (e) => e);
    assert.match(err.message, /^Your project folder has uncommitted changes in 1 file \(on old-branch\)/);
    assert.deepEqual(err.unsaved.files, [{ path: 'README.md', kind: 'changed' }], 'the page can open the window with the files');
    assert.equal(err.unsaved.branch, 'old-branch');

    // "Keep them on a new branch": kept, switched, and the command runs on main.
    await chats.switchFolderAndRun('main', run.id, { unsaved: { how: 'keep', stamp: err.unsaved.stamp } });
    const view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, 'found 3\n', 'it ran on main');
    const saved = lastRun(view).switched.saved;
    assert.match(saved, /^saved\/\d{4}-\d{2}-\d{2}$/);
    assert.match(switchedNote(lastRun(view), 'main'), new RegExp(`committed on the new branch ${saved}\\.$`));
    assert.equal((await git(['show', `${saved}:README.md`], { cwd: repoDir })).stdout, 'changed, not saved');
    assert.equal((await git(['rev-parse', `${saved}^`], { cwd: repoDir })).stdout.trim(), (await git(['rev-parse', 'old-branch'], { cwd: repoDir })).stdout.trim());
    assert.equal((await folderHead(repoDir)).branch, 'main');
    assert.equal(fs.readFileSync(path.join(repoDir, 'scratch.txt'), 'utf8'), 'untracked');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Discard changes" from a command card throws the edits away, switches the folder and runs', async () => {
  const { dir, repoDir, chats, run } = await waitingCard();
  try {
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'changed, not saved');
    await chats.switchFolderAndRun('main', run.id, { unsaved: { how: 'discard' } });
    const view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, 'found 3\n');
    assert.equal(lastRun(view).switched.saved, undefined);
    assert.equal(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8'), 'hello');
    assert.equal((await folderHead(repoDir)).branch, 'main');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the project folder isn\'t switched to a branch open in another folder, nor over new files in the way', async () => {
  const { dir, repoDir, chats, run } = await waitingCard({ keepNewFile: true });
  try {
    // A new file the person made (search.sh) has the same name as one on main: plain words, not git's own.
    await assert.rejects(chats.switchFolderAndRun('main', run.id), /Your project folder wasn't switched to main: Some new files .* search\.sh\. .*run the command anyway/);
    assert.equal((await folderHead(repoDir)).branch, 'old-branch');
    fs.rmSync(path.join(repoDir, 'search.sh'));

    const ours = path.join(dir, 'data', 'worktrees', 'run-main');
    await git(['worktree', 'add', '-q', ours, 'main'], { cwd: repoDir });
    await assert.rejects(chats.switchFolderAndRun('main', run.id), /main is open in one of Branch Space's own working folders \(.*run-main\) right now/);
    await git(['worktree', 'remove', '--force', ours], { cwd: repoDir });

    const other = path.join(dir, 'elsewhere');
    await git(['worktree', 'add', '-q', other, 'main'], { cwd: repoDir });
    await assert.rejects(chats.switchFolderAndRun('main', run.id), /main is open in another folder \(.*elsewhere\) right now, and a branch can only be open in one folder at a time/);
    assert.equal((await folderHead(repoDir)).branch, 'old-branch');
    assert.equal(lastRun(chats.viewOf('main')).status, 'asking');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
