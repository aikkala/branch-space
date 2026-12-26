// Run with: npm test
// Commands the chat sets up to run by themselves once some work has finished (see chatLater.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatSystemPrompt, duringBuildSystemPrompt, turnPrompt, workingNote } from './chat.js';
import { laterCheck, laterHowTo, takeLaters, waitKind } from './chatLater.js';
import { laterCard } from '../web/src/chatRun.js';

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

/** A stand-in for the claude CLI: run N replies with the contents of reply-N.txt (or "reply N"), and logs its input. */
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

const claudeTurns = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean).length;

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

const later = (view) => view.messages.filter((m) => m.role === 'later').at(-1);
const idle = (view) => view.status === 'idle';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatlater-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  return { dir, work };
}

test('when-done blocks are taken out of a reply, with what to wait for', () => {
  const { text, laters } = takeLaters(
    'Sure.\n\n```when-done\nwait: work\nonly if it worked: yes\nrun: git push origin feature/x\n```\n\nAnd:\n```when-done\nwait for: everything\nrun: shutdown -h now\n```',
  );
  assert.equal(text, 'Sure.\n\nAnd:');
  assert.deepEqual(laters, [
    { command: 'git push origin feature/x', wait: 'work', onlyIfOk: true },
    { command: 'shutdown -h now', wait: 'everything', onlyIfOk: false },
  ]);
  // A command with a colon in it stays whole; a block without a run: line uses its other lines.
  assert.equal(takeLaters('```when-done\nwait: command\nrun: git push origin HEAD:main\n```').laters[0].command, 'git push origin HEAD:main');
  assert.equal(takeLaters('```when-done\nwait: the render\n$ poweroff\n```').laters[0].command, 'poweroff');
  assert.equal(takeLaters('```when-done\nwait: soon-ish\nrun: poweroff\n```').laters[0].wait, null, 'an unknown wait is not guessed');
  assert.deepEqual(takeLaters('```when-done\nwait: work\n```').laters, [], 'no command, no card');
  assert.deepEqual(takeLaters('```run\nnpm test\n```').laters, [], 'run blocks are not taken');
  assert.equal(waitKind("this branch's work"), 'work');
  assert.equal(waitKind('when everything is done'), 'everything');
  // "job" is a run in the Console now; Claude's work on the branch is its task.
  assert.equal(waitKind('job'), 'job');
  assert.equal(waitKind('the training job'), 'job');
  assert.equal(waitKind('task'), 'work');
  assert.equal(takeLaters('```when-done\nwait: job\nrun: poweroff\n```').laters[0].wait, 'job');
});

test('a waiting command starts once its work ends by itself, and never when it was stopped', () => {
  const m = (wait, extra = {}) => ({ wait, ...extra });
  assert.deepEqual(laterCheck(m('work'), { work: 'running' }), { wait: true, idleSince: null });
  assert.deepEqual(laterCheck(m('work'), { work: 'question' }).wait, true, 'paused on a question is not finished');
  assert.deepEqual(laterCheck(m('work'), { work: 'done' }), { go: true });
  assert.deepEqual(laterCheck(m('work'), { work: 'failed' }), { go: true });
  assert.match(laterCheck(m('work', { onlyIfOk: true }), { work: 'failed' }).cancel, /without finishing/);
  assert.match(laterCheck(m('work'), { work: 'stopped' }).cancel, /stopped/);
  assert.match(laterCheck(m('work'), { work: 'interrupted' }).cancel, /stopped/);
  assert.match(laterCheck(m('work'), { work: null }).cancel, /isn't there/);
  // (Work Claude's usage limit stopped carries on later, at the reset time or on another account: it isn't over.)
  assert.deepEqual(laterCheck(m('work'), { work: 'limit' }), { wait: true, idleSince: null }, 'stopped at the usage limit is not finished');
  assert.deepEqual(laterCheck(m('work', { onlyIfOk: true }), { work: 'limit' }), { wait: true, idleSince: null });

  assert.equal(laterCheck(m('command'), { run: { status: 'asking' } }).wait, true);
  assert.equal(laterCheck(m('command'), { run: { status: 'running' } }).wait, true);
  assert.deepEqual(laterCheck(m('command'), { run: { status: 'done' } }), { go: true });
  assert.match(laterCheck(m('command', { onlyIfOk: true }), { run: { status: 'failed' } }).cancel, /problem/);
  assert.match(laterCheck(m('command'), { run: { status: 'stopped' } }).cancel, /stopped/);
  assert.match(laterCheck(m('command'), { run: { status: 'skipped' } }).cancel, /not run/);
  assert.match(laterCheck(m('command'), { run: null }).cancel, /isn't in the chat/);

  // A job: it may wait in the queue a long time first, and may be taken out of it before it ever runs.
  assert.equal(laterCheck(m('job'), { run: { status: 'queued' } }).wait, true);
  assert.equal(laterCheck(m('job'), { run: { status: 'running' } }).wait, true);
  assert.deepEqual(laterCheck(m('job'), { run: { status: 'done' } }), { go: true });
  assert.match(laterCheck(m('job', { onlyIfOk: true }), { run: { status: 'failed' } }).cancel, /the job it waited for ended with a problem/);
  assert.match(laterCheck(m('job'), { run: { status: 'stopped', queuedAt: 5 } }).cancel, /taken out of the queue before it ran/);
  assert.match(laterCheck(m('job'), { run: { status: 'stopped', queuedAt: 5, startedAt: 9 } }).cancel, /the job it waited for was stopped/);
  assert.match(laterCheck(m('job'), { run: null }).cancel, /the job it waited for isn't in the chat/);

  // Everything: only after a minute (here 1000 ms) with nothing running anywhere.
  assert.deepEqual(laterCheck(m('everything'), { busy: 2, now: 0, settle: 1000 }), { wait: true, idleSince: null });
  assert.deepEqual(laterCheck(m('everything'), { busy: 0, now: 50, settle: 1000 }), { wait: true, idleSince: 50 });
  assert.deepEqual(laterCheck(m('everything', { idleSince: 50 }), { busy: 0, now: 900, settle: 1000 }), { wait: true, idleSince: 50 });
  assert.deepEqual(laterCheck(m('everything', { idleSince: 50 }), { busy: 1, now: 900, settle: 1000 }), { wait: true, idleSince: null }, 'work starting again starts the wait over');
  assert.deepEqual(laterCheck(m('everything', { idleSince: 50 }), { busy: 0, now: 1050, settle: 1000 }), { go: true });
});

test('Claude is told how to set up a command for later, in the chat and in the side chat while it builds', () => {
  const prompt = chatSystemPrompt({ branch: 'main', defaultBranch: 'main' });
  assert.match(prompt, /```when-done\nwait: <work, command, job or everything>/);
  assert.match(prompt, /`wait: job` waits for the latest job asked for in this chat/);
  assert.match(prompt, /Only do this when the person asks for it/);
  assert.match(prompt, /each message says whether it is/);
  assert.equal(chatSystemPrompt({ branch: 'main', defaultBranch: 'main', working: true }), prompt, 'whether Claude works there comes with the message');
  assert.match(workingNote(true), /Claude is working on this branch right now/);
  assert.match(workingNote(false), /not working on this branch right now/);
  assert.match(laterHowTo({ working: false }), /which it is not right now/);
  const side = duringBuildSystemPrompt({ branch: 'feature/x', folder: '/tmp/x' });
  assert.match(side, /```when-done/);
  assert.match(side, /it runs only after the work has finished/);
  assert.match(laterHowTo({ platform: 'linux' }), /\(Linux\)/);
  assert.match(turnPrompt({ text: 'hi', branch: 'b', continuesBuild: true }), /```when-done/, 'repeated to the builder\'s own session');
  const told = turnPrompt({ text: 'hi', branch: 'b', history: [{ role: 'later', command: 'poweroff', wait: 'everything', status: 'waiting' }] });
  assert.match(told, /Set up `poweroff` to run by itself once everything was done: the person approved it and it is waiting/);
});

test('approved once, the command runs by itself when Claude\'s work on the branch finishes, without Claude', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'I will push it once the work is done.\n\n```when-done\nwait: work\nonly if it worked: yes\nrun: echo pushed > pushed.txt\n```');
    let status = 'question'; // (the main chat is used while the work is paused on a question)
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, workStatus: () => status });
    await chats.send('push it when the work is done', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && later(v));
    let m = later(view);
    assert.equal(m.status, 'asking', 'it waits for the person');
    assert.equal(m.command, 'echo pushed > pushed.txt');
    assert.equal(view.messages.find((x) => x.role === 'claude').text, 'I will push it once the work is done.');

    await chats.checkLater();
    status = 'done';
    await chats.checkLater();
    assert.equal(fs.existsSync(path.join(work, 'pushed.txt')), false, 'nothing runs before the person approves');
    status = 'running';

    await chats.approveLater('main', m.id);
    assert.equal(later(chats.viewOf('main')).status, 'waiting');
    await chats.checkLater();
    assert.equal(later(chats.viewOf('main')).status, 'waiting', 'still working');
    status = 'done';
    await chats.checkLater();
    view = await until(chats, 'main', (v) => later(v).status === 'done');
    m = later(view);
    assert.equal(fs.readFileSync(path.join(work, 'pushed.txt'), 'utf8'), 'pushed\n');
    assert.equal(m.exitCode, 0);
    assert.equal(m.folder, work);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(claudeTurns(dir), 1, 'Claude is not involved when it runs');
    await assert.rejects(chats.approveLater('main', m.id), /already dealt with/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one waiting for Claude\'s work is not set up when nothing is being worked on, and stopped work cancels it', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    const block = '```when-done\nwait: work\nrun: touch ran.txt\n```';
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), block);
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), block);
    let status = null;
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, workStatus: () => status });
    await chats.send('later', 'main', { defaultBranch: 'main' });
    let m = later(await until(chats, 'main', (v) => idle(v) && later(v)));
    assert.equal(m.status, 'failed');
    assert.match(m.error, /isn't working on this branch/);
    await assert.rejects(chats.approveLater('main', m.id), /already dealt with/);

    status = 'question';
    await chats.send('again', 'main', { defaultBranch: 'main' });
    m = later(await until(chats, 'main', (v) => idle(v) && later(v)?.status === 'asking'));
    await chats.approveLater('main', m.id);
    status = 'stopped';
    await chats.checkLater();
    m = later(chats.viewOf('main'));
    assert.equal(m.status, 'cancelled');
    assert.match(m.note, /stopped before it finished/);
    assert.equal(fs.existsSync(path.join(work, 'ran.txt')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"when everything is done" waits until nothing has run anywhere for a while', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Done deal.\n```when-done\nwait: everything\nrun: echo bye > bye.txt\n```');
    let busy = 2;
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, busyEverywhere: () => busy + chats.laterRunningCount, settleMs: 1000 });
    await chats.send('when everything is done, say bye', 'main', { defaultBranch: 'main' });
    const m = later(await until(chats, 'main', (v) => idle(v) && later(v)));
    assert.equal(m.onlyIfOk, false);
    await chats.approveLater('main', m.id);
    await chats.checkLater({ now: 0 });
    busy = 0;
    await chats.checkLater({ now: 10 });
    assert.equal(later(chats.viewOf('main')).idleSince, 10);
    await chats.checkLater({ now: 500 });
    assert.equal(later(chats.viewOf('main')).status, 'waiting', 'not quiet for long enough yet');
    busy = 1;
    await chats.checkLater({ now: 600 });
    busy = 0;
    await chats.checkLater({ now: 1200 });
    assert.equal(later(chats.viewOf('main')).status, 'waiting', 'work started again, so the quiet starts over');
    await chats.checkLater({ now: 2300 });
    await until(chats, 'main', (v) => later(v).status === 'done');
    assert.equal(fs.readFileSync(path.join(work, 'bye.txt'), 'utf8'), 'bye\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one waiting for a chat command runs after it, or not at all when that went wrong and it should only run if it worked', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(work, 'render.sh'), 'echo rendering\n');
    fs.writeFileSync(path.join(work, 'broken.sh'), 'exit 3\n');
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Rendering, then I turn it off.\n```run\nbash render.sh\n```\n```when-done\nwait: command\nrun: echo off > off.txt\n```');
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), '```run\nbash broken.sh\n```\n```when-done\nwait: command\nonly if it worked: yes\nrun: echo again > again.txt\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('render, then turn off', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && later(v) && !v.messages.find((x) => x.role === 'run').checking);
    let m = later(view);
    const run = view.messages.find((x) => x.role === 'run');
    assert.equal(m.afterRun, run.id, 'it waits for the command asked for in the same reply');
    await chats.approveLater('main', m.id);
    await chats.checkLater();
    assert.equal(later(chats.viewOf('main')).status, 'waiting', 'the render was not approved yet');
    await chats.approveRun('main', run.id);
    await until(chats, 'main', (v) => v.messages.find((x) => x.role === 'run').status === 'done');
    await chats.checkLater();
    await until(chats, 'main', (v) => later(v).status === 'done');
    assert.equal(fs.readFileSync(path.join(work, 'off.txt'), 'utf8'), 'off\n');

    await chats.send('again with the broken one', 'main', { defaultBranch: 'main' });
    view = await until(chats, 'main', (v) => idle(v) && later(v)?.command === 'echo again > again.txt' && !v.messages.filter((x) => x.role === 'run').at(-1).checking);
    m = later(view);
    await chats.approveLater('main', m.id);
    await chats.approveRun('main', view.messages.filter((x) => x.role === 'run').at(-1).id);
    await until(chats, 'main', (v) => v.messages.filter((x) => x.role === 'run').at(-1).status === 'failed');
    await chats.checkLater();
    m = later(chats.viewOf('main'));
    assert.equal(m.status, 'cancelled');
    assert.match(m.note, /ended with a problem/);
    assert.equal(fs.existsSync(path.join(work, 'again.txt')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a waiting command can be cancelled, keeps waiting after a restart and comes along to a new chat', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    const data = path.join(dir, 'data');
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```when-done\nwait: everything\nrun: echo one > one.txt\n```\n```when-done\nwait: everything\nrun: echo two > two.txt\n```');
    let busy = 1;
    const opts = { bin: fakeClaude(dir), runFolder: () => work, busyEverywhere: () => busy, settleMs: 0 };
    const chats = new Chats(new Repo(repoDir), data, opts);
    await chats.send('later', 'main', { defaultBranch: 'main' });
    const view = await until(chats, 'main', (v) => idle(v) && v.messages.filter((x) => x.role === 'later').length === 2);
    const [one, two] = view.messages.filter((x) => x.role === 'later');
    await chats.approveLater('main', one.id);
    await chats.approveLater('main', two.id);
    chats.cancelLater('main', two.id);
    assert.equal(chats.viewOf('main').messages.find((x) => x.id === two.id).status, 'cancelled');

    // After a restart it still waits; "New chat" takes it along, leaving the rest among the closed chats.
    const again = new Chats(new Repo(repoDir), data, opts);
    assert.equal(again.viewOf('main').messages.find((x) => x.id === one.id).status, 'waiting');
    again.reset('main');
    const fresh = again.viewOf('main').messages;
    assert.deepEqual(fresh.map((x) => [x.role, x.id]), [['later', one.id]]);
    assert.equal(again.archive[0].messages.some((x) => x.id === one.id), false);
    assert.deepEqual(await again.closeOlderThan({ olderThan: -1 }), [], 'a chat with a waiting command is not closed for being old');

    busy = 0;
    await again.checkLater();
    await until(again, 'main', (v) => v.messages.find((x) => x.id === one.id).status === 'done');
    assert.equal(fs.existsSync(path.join(work, 'one.txt')), true);
    assert.equal(fs.existsSync(path.join(work, 'two.txt')), false, 'the cancelled one never runs');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the card says plainly what it waits for and what happened', () => {
  const asking = laterCard({ status: 'asking', wait: 'work', onlyIfOk: true, command: 'git push' });
  assert.equal(asking.label, 'Claude suggests running this by itself later:');
  assert.match(asking.state, /once Claude's work on this branch has finished\. Only if that work went well\./);
  assert.match(asking.state, /even if nobody is at the computer/);
  assert.match(laterCard({ status: 'waiting', wait: 'command', afterCommand: 'bash render.sh' }).state, /Waiting until the command bash render\.sh has finished/);
  assert.match(laterCard({ status: 'waiting', wait: 'everything', idleSince: 5 }).state, /after a minute of quiet/);
  assert.equal(laterCard({ status: 'done', startedAt: 0, endedAt: 3000 }).state, 'Finished in 3 s.');
  assert.equal(laterCard({ status: 'cancelled', note: 'you cancelled it' }).state, 'You cancelled it.');
  assert.equal(laterCard({ status: 'failed', exitCode: null, error: 'Nope' }).tone, 'failed');
});

test('wait: job waits for the latest job asked for in the chat; wait: command for the latest command', async () => {
  const runs = [
    { id: 'c1', role: 'run', command: 'npm test', status: 'running' },
    { id: 'j1', role: 'run', command: 'python train.py', status: 'queued', job: true },
    { id: 'c2', role: 'run', command: 'ls', status: 'done' },
  ];
  const fake = { plannedRunFolder: async () => null, runWhereOf: () => 'copy', runs: () => runs, isWorking: async () => false };
  const later = (wait, opts) => Chats.prototype.laterMessage.call(fake, 'main', { command: 'poweroff', wait }, opts);
  const job = await later('job');
  assert.deepEqual([job.status, job.afterRun, job.afterCommand], ['asking', 'j1', 'python train.py'], 'a job waiting in the queue counts');
  assert.equal((await later('command')).afterRun, 'c1', 'the latest command not yet ended, never a job');
  // One asked for in the same reply comes first.
  const same = await later('job', { newRuns: [{ id: 'j2', command: 'python eval.py', job: true }, { id: 'c3', command: 'ls' }] });
  assert.equal(same.afterRun, 'j2');
  // No job at all: it can't be set up, and says so.
  runs.splice(1, 1);
  const none = await later('job');
  assert.equal(none.status, 'failed');
  assert.match(none.error, /No job from this chat is running or waiting/);
});
