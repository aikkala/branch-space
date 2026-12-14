// Run with: npm test
// Claude in the chat asks (in a ```job block) to stop a job, close or remove a Console tab, or take a command off the
// queue (see chatJobActions.js and Chats.approveJobAction): the block is read, its job found by number or name (never
// guessed), the card waits for the person, close refuses running jobs, and stop is the gentle Ctrl+C unless Claude
// asked for a force stop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { takeBlocks } from './chatBlocks.js';
import { runHowTo } from './chatRuns.js';
import { consoleNote } from './consoleTabs.js';
import { JOB_ACTION_BLOCKS, actionProblem, describeTarget, findTarget, jobActionBlock, jobActionHowTo, jobActionReport, targetWords } from './chatJobActions.js';
import { jobActionCard } from '../web/src/jobAction.js';

const posix = process.platform !== 'win32';
const block = (info, body) => jobActionBlock({ info, body });

// ---- reading the block ----------------------------------------------------------------------------------------

test('a job block says what to do on its first line and names one job in its body', () => {
  assert.deepEqual(block('stop', 'Job 2'), { action: 'stop', force: false, want: 'Job 2' });
  assert.deepEqual(block('stop force', 'Tab 3'), { action: 'stop', force: true, want: 'Tab 3' });
  assert.deepEqual(block('force-stop', 'Tab 3'), { action: 'stop', force: true, want: 'Tab 3' });
  assert.deepEqual(block('close', '\n  Tab 1 "tests"  \n'), { action: 'close', force: false, want: 'Tab 1 "tests"' });
  assert.deepEqual(block('remove', 'server'), { action: 'remove', force: false, want: 'server' });
  assert.deepEqual(block('unqueue', 'queue 1'), { action: 'unqueue', force: false, want: 'queue 1' });
  assert.deepEqual(block('dequeue', 'queue 2'), { action: 'unqueue', force: false, want: 'queue 2' });
  // (force only means something for stop)
  assert.deepEqual(block('close force', 'Tab 1'), { action: 'close', force: false, want: 'Tab 1' });
  // (the name may also be on the first line)
  assert.deepEqual(block('stop name="dev server"', ''), { action: 'stop', force: false, want: 'dev server' });
  // No action, or no job named: not taken.
  assert.equal(block('', 'Job 1'), null);
  assert.equal(block('restart', 'Job 1'), null);
  assert.equal(block('stop', '   '), null);
  assert.equal(block('stop', 'x'.repeat(500)), null);
});

test('job blocks are taken out of the reply like the others; one quoted in another block stays its text', () => {
  const reply = 'I will stop it.\n```job stop\nJob 1\n```\nAnd close the tab:\n```job close\nTab 2\n```\n````task\nTitle: x\n```job stop\nJob 9\n```\n````';
  const { text, found } = takeBlocks(reply, JOB_ACTION_BLOCKS);
  assert.deepEqual(found.map((f) => f.value), [
    { action: 'stop', force: false, want: 'Job 1' },
    { action: 'close', force: false, want: 'Tab 2' },
  ]);
  assert.match(text, /I will stop it\./);
  assert.match(text, /Job 9/, 'the quoted one stays in the reply');
  // An unusable block stays in the reply for the person to see.
  assert.match(takeBlocks('```job\nJob 1\n```', JOB_ACTION_BLOCKS).text, /```job/);
});

test('the target is read as a number Claude was told, or else a name', () => {
  // "Command 2": a command on its card in the chat; "Job 3": a job in the Console (once called "Tab 3", which still works).
  assert.deepEqual(targetWords('Command 2'), { kind: 'command', n: 2 });
  assert.deepEqual(targetWords('command #2 (named "server")'), { kind: 'command', n: 2 });
  assert.deepEqual(targetWords('Job 3 "tests"'), { kind: 'tab', n: 3 });
  assert.deepEqual(targetWords('job #3'), { kind: 'tab', n: 3 });
  assert.deepEqual(targetWords('Tab 3 "tests"'), { kind: 'tab', n: 3 });
  assert.deepEqual(targetWords('Console tab 3'), { kind: 'tab', n: 3 });
  assert.deepEqual(targetWords('queue 1'), { kind: 'queue', slot: 1, n: 1 }, 'queue 1: slot 1, as before there were slots');
  assert.deepEqual(targetWords('"dev server"'), { name: 'dev server' });
  assert.deepEqual(targetWords('name="dev server"'), { name: 'dev server' });
  assert.deepEqual(targetWords('`npm test`'), { name: 'npm test' });
});

// ---- finding the job --------------------------------------------------------------------------------------------

const job = (id, over = {}) => ({ id, command: `cmd ${id}`, branch: 'main', status: 'running', chat: { id: 'c1', branch: 'main' }, ...over });
const lists = () => {
  const a = job('a', { name: 'server' });
  const b = job('b', { status: 'done' });
  const t1 = job('t1', { tab: 'T1', name: 'tests', branch: 'fix', chat: null, source: 'person', status: 'done' });
  const t2 = job('t2', { tab: 'T2', name: 'server', branch: 'fix', chat: null, status: 'running' });
  const t3 = job('t3', { tab: 'T3', name: 'old', status: 'done' });
  const q1 = job('q1', { status: 'queued', queue: true, chat: { id: 'c2', branch: 'other' }, name: 'train' });
  return {
    jobs: [a, b],
    tabs: [
      { id: 'T1', n: 1, name: 'tests', closed: false, latest: t1, busy: false, from: null },
      { id: 'T2', n: 2, name: 'server', closed: false, latest: t2, busy: true, from: { chat: 'c1', branch: 'main' }, byClaude: true },
      { id: 'T3', n: 3, name: 'old', closed: true, latest: t3, busy: false, from: null },
    ],
    queue: [q1],
  };
};

test('a command is found by its number in this chat, a job by its number in the Console, or one by its place in the queue', () => {
  const l = lists();
  const j2 = findTarget('Command 2', l).target;
  assert.equal(j2.jobId, 'b');
  assert.equal(j2.command, 'cmd b');
  assert.equal(j2.kind, 'command');
  const t2 = findTarget('Job 2', l).target;
  assert.deepEqual([t2.tabId, t2.jobId, t2.branch, t2.status, t2.kept, t2.chatBranch], ['T2', 't2', 'fix', 'running', false, 'main']);
  assert.equal(findTarget('Tab 2', l).target.tabId, 'T2', 'the older word for a Console job still works');
  assert.equal(findTarget('Job 1', l).target.kept, true, 'a job the person ran themselves is one they keep');
  const q = findTarget('queue 1', l).target;
  assert.deepEqual([q.jobId, q.status, q.place, q.chatBranch], ['q1', 'queued', 1, 'other']);
});

test('a number that names nothing is refused, saying what there is', () => {
  const l = lists();
  assert.match(findTarget('Command 7', l).why, /There is no Command 7 in this chat \(it has Commands 1 and 2\)/);
  assert.match(findTarget('Job 9', l).why, /There is no Job 9 in the Console/);
  assert.match(findTarget('queue 3', l).why, /Nothing is waiting at place 3 in the queue \(1 job waits there\)/);
  assert.equal(findTarget('Command 7', l).target, undefined);
});

test('a command keeps the number the chat gave it, also when one before it was kept as a job', () => {
  const l = lists();
  // (Command 2 went to the Console with "Keep as a job": the chat's commands are now 1 and 3.)
  const jobs = [{ ...l.jobs[0], n: 1 }, { ...l.jobs[1], n: 3 }];
  assert.equal(findTarget('Command 3', { ...l, jobs }).target.jobId, 'b');
  assert.match(findTarget('Command 2', { ...l, jobs }).why, /There is no Command 2 in this chat \(it has Commands 1 and 3\)/);
});

test('a name is never guessed: one that matches nothing or several jobs is refused', () => {
  const l = lists();
  const unknown = findTarget('"web"', l);
  assert.equal(unknown.target, undefined);
  assert.match(unknown.why, /No command or job is called "web"/);
  const two = findTarget('server', l);
  assert.equal(two.target, undefined);
  assert.match(two.why, /"server" could be any of 2/);
  assert.deepEqual(two.matches, ['Command 1 (named "server") `cmd a`', 'Job 2 (named "server") `cmd t2`']);
  // One match, by name (case doesn't matter) or else by its exact command.
  assert.equal(findTarget('Tests', l).target.tabId, 'T1');
  assert.equal(findTarget('train', { ...l, action: 'unqueue' }).target.jobId, 'q1');
  assert.equal(findTarget('`cmd b`', l).target.jobId, 'b');
  // A closed tab counts only when it is to be removed.
  assert.match(findTarget('old', { ...l, action: 'stop' }).why, /No command or job is called "old"/);
  assert.equal(findTarget('old', { ...l, action: 'remove' }).target.tabId, 'T3');
});

// ---- what stands in the way --------------------------------------------------------------------------------------

test('close and remove only take jobs in the Console that have ended: a running one must be stopped first', () => {
  const l = lists();
  const running = findTarget('Job 2', l).target;
  assert.equal(actionProblem('close', running), 'It is still running. It must be stopped first.');
  assert.equal(actionProblem('remove', running), 'It is still running. It must be stopped first.');
  assert.equal(actionProblem('close', findTarget('Job 1', l).target), null);
  assert.equal(actionProblem('close', findTarget('Job 3', l).target), 'This job is closed already.');
  assert.equal(actionProblem('remove', findTarget('Job 3', l).target), null);
  // A command's card in the chat isn't a job in the Console.
  assert.match(actionProblem('close', findTarget('Command 2', l).target), /It is a command: its card stays in the chat\. Only jobs in the Console can be closed or removed/);
  // One waiting in the queue is taken off it first.
  const queued = describeTarget({ kind: 'tab', n: 4, job: job('x', { status: 'queued', tab: 'T4' }), tab: { id: 'T4', n: 4 } });
  assert.match(actionProblem('close', queued), /taken off the queue first/);
  // Files Claude made are removed by the person, who is asked about them.
  const made = describeTarget({ kind: 'tab', n: 5, tab: { id: 'T5', n: 5, made: 'd1', busy: false } });
  assert.match(actionProblem('remove', made), /Remove it yourself in the Console/);
  assert.equal(actionProblem('close', null), 'That job isn\'t there any more.');
});

test('stop only takes a running job, and unqueue only a waiting one', () => {
  const l = lists();
  assert.equal(actionProblem('stop', findTarget('Command 1', l).target), null);
  assert.match(actionProblem('stop', findTarget('Command 2', l).target), /it has already ended/);
  assert.match(actionProblem('stop', findTarget('queue 1', l).target), /waiting in the queue\. Take it off the queue instead/);
  assert.equal(actionProblem('unqueue', findTarget('queue 1', l).target), null);
  assert.match(actionProblem('unqueue', findTarget('Command 1', l).target), /already started.*Stop it instead/);
  const stopping = { ...findTarget('Command 1', l).target, stopping: true };
  assert.match(actionProblem('stop', stopping), /already been asked to stop/);
  assert.equal(actionProblem('stop', stopping, { force: true }), null, 'a force stop after a stop that hangs is fine');
});

// ---- what the person and Claude are told ----------------------------------------------------------------------------

test('the card names the job, its branch (another branch plainly), a force stop and a kept tab', () => {
  const l = lists();
  const stop = jobActionCard({ action: 'stop', force: true, status: 'asking', target: findTarget('Job 2', l).target }, 'main');
  assert.equal(stop.label, 'Claude asks to force stop Job 2:');
  assert.equal(jobActionCard({ action: 'stop', status: 'asking', target: findTarget('Command 1', l).target }, 'main').label, 'Claude asks to stop Command 1:');
  assert.equal(stop.command, 'cmd t2');
  assert.equal(stop.name, 'server');
  assert.equal(stop.branch, 'This is on another branch: fix.');
  assert.equal(stop.where, 'Job 2 in the Console.');
  assert.equal(stop.state, 'Running now.');
  assert.match(stop.notes[0], /^Force stop: it is ended at once/);
  assert.equal(stop.yes, 'Force stop it');
  const close = jobActionCard({ action: 'close', status: 'asking', target: findTarget('Job 1', l).target, problem: null }, 'fix');
  assert.equal(close.branch, 'On branch fix.');
  assert.ok(close.notes.some((n) => /You chose to keep this job in the Console/.test(n)));
  const blocked = jobActionCard({ action: 'close', status: 'asking', target: findTarget('Job 2', l).target, problem: 'It is still running. It must be stopped first.' }, 'main');
  assert.equal(blocked.problem, 'It is still running. It must be stopped first.');
  const unclear = jobActionCard({ action: 'stop', status: 'unclear', want: 'server', why: '"server" could be any of 2 jobs: …' }, 'main');
  assert.match(unclear.label, /Claude asked to stop “server”, but it isn't clear which one that is/);
  assert.match(unclear.result, /Nothing was done\. Claude hears this with your next message/);
});

test('Claude is told how to ask, the rules, and what came of each request', () => {
  const how = runHowTo();
  assert.ok(how.includes(jobActionHowTo()));
  assert.match(how, /```job stop\nJob 3\n```/);
  assert.match(how, /Command 2 \(a command on its card in this chat\), Job 3 \(a job in the Console\), a place in the queue as you are told it\s+\(slot 2, 1st waiting/);
  assert.match(how, /`stop force` ends it at once.*only when the person explicitly asks for a force\s+stop/);
  assert.match(how, /ask to stop it first and then to close it/);
  assert.match(how, /close or remove one only when the person named that\s+job, never as part\s+of a general clean-up/);
  assert.match(how, /ask them instead of guessing/);
  const told = jobActionReport([
    { action: 'stop', status: 'done', result: 'Command 1 `x` was asked to stop' },
    { action: 'close', status: 'skipped', target: { kind: 'tab', n: 2, command: 'y' } },
    { action: 'stop', status: 'unclear', want: 'web', why: 'No command or job is called "web".' },
  ]);
  assert.match(told, /The person approved it: Command 1 `x` was asked to stop\./);
  assert.match(told, /The person chose not to close Job 2 `y`\./);
  assert.match(told, /Your request to stop "web" was not shown to the person to approve: No command or job is called "web"\. Ask the person which one they mean/);
  assert.match(told, /name it by its number \(Command N, Job N or queue N\)/);
  // A job Claude started itself is marked; the others are the person's.
  const note = consoleNote([{ n: 1, name: null, byClaude: true, closed: false, runs: [{ command: 'npm test', status: 'done', branch: 'main' }] }]);
  assert.match(note, /Job 1 \(you started it here\): `npm test`/);
  assert.match(note, /the\s+others are jobs the person chose to keep/);
});

// ---- in a real chat ----------------------------------------------------------------------------------------------

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  return repoDir;
}

/** A stand-in for the claude CLI: reply N is reply-N.txt (or "reply N"); logs its input. */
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

const runsLog = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);

function until(check, ms = 10000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      let v;
      try {
        v = check();
      } catch (err) {
        return reject(err);
      }
      if (v) return resolve(v);
      if (Date.now() - start > ms) return reject(new Error('timed out'));
      setTimeout(tick, 50);
    };
    tick();
  });
}

const actionsOf = (v) => v.messages.filter((m) => m.role === 'job-action');
const runsOf = (v) => v.messages.filter((m) => m.role === 'run');

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-jobactions-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  // (Ctrl+C makes it say so and end by itself: that is how a gentle stop shows.)
  fs.writeFileSync(path.join(work, 'long.sh'), 'trap \'echo "got Ctrl+C, tidying up"; exit 130\' INT\necho started\nwhile true; do sleep 0.1; done\n');
  const repoDir = await makeRepo(dir);
  const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, quickJobMs: 0 });
  // (Which of the job's stops is used.)
  const calls = [];
  const { stop, force } = chats.jobs;
  chats.jobs.stop = (id) => (calls.push(['stop', id]), stop.call(chats.jobs, id));
  chats.jobs.force = (id) => (calls.push(['force', id]), force.call(chats.jobs, id));
  return { dir, work, chats, calls };
}

const idle = (chats) => chats.viewOf('main').status === 'idle';

test('in the chat: stop waits for the person, then is the gentle Ctrl+C; a force stop only when asked', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, chats, calls } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Starting it.\n```run name="long"\nbash long.sh\n```');
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'I will stop it, then close it.\n```job stop\nCommand 1\n```\n```job close\nCommand 1\n```');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    await until(() => idle(chats) && runsOf(chats.viewOf('main')).some((r) => !r.checking));
    await chats.approveRun('main', runsOf(chats.viewOf('main'))[0].id);
    const jobId = await until(() => {
      const r = runsOf(chats.viewOf('main'))[0];
      return r.status === 'running' && r.jobId && chats.jobs.tailText(r.jobId).includes('started') ? r.jobId : null;
    });

    await chats.send('please stop it', 'main');
    await until(() => idle(chats) && actionsOf(chats.viewOf('main')).length === 2);
    let [stop, close] = actionsOf(chats.viewOf('main'));
    // Nothing happens before the person says yes; the card names the job.
    assert.equal(stop.status, 'asking');
    assert.deepEqual([stop.target.command, stop.target.name, stop.target.branch, stop.target.status], ['bash long.sh', 'long', 'main', 'running']);
    assert.equal(stop.problem, null);
    assert.equal(chats.jobs.get(jobId).status, 'running');
    assert.deepEqual(calls, []);
    // Close isn't for a command's card in the chat.
    assert.match(close.problem, /Only jobs in the Console/);
    assert.throws(() => chats.approveJobAction('main', close.id), /Only jobs in the Console/);

    chats.approveJobAction('main', stop.id);
    assert.deepEqual(calls, [['stop', jobId]], 'the gentle stop, not a force stop');
    await until(() => chats.jobs.get(jobId).status !== 'running');
    assert.match(chats.jobs.tailText(jobId), /got Ctrl\+C, tidying up/, 'the job had the chance to finish up');
    [stop, close] = actionsOf(chats.viewOf('main'));
    assert.equal(stop.status, 'done');
    assert.throws(() => chats.approveJobAction('main', stop.id), /already dealt with/);

    // Claude hears with the next message what came of it (and the request it never got approved is skipped).
    fs.writeFileSync(path.join(dir, 'reply-3.txt'), 'Ending it at once.\n```job stop force\nlong\n```');
    await chats.send('force stop it', 'main');
    await until(() => idle(chats) && actionsOf(chats.viewOf('main')).length === 3);
    const told = runsLog(dir)[2];
    assert.match(told, /The person approved it: Command 1 \(named "long"\) `bash long\.sh` was asked to stop, as Ctrl\+C would/);
    assert.match(told, /The person chose not to close Command 1/);
    const forced = actionsOf(chats.viewOf('main'))[2];
    assert.equal(forced.force, true);
    // It has ended already, so there is nothing to force stop.
    assert.match(forced.problem, /it has already ended/);
    assert.throws(() => chats.approveJobAction('main', forced.id), /already ended/);
    assert.deepEqual(calls, [['stop', jobId]]);
  } finally {
    for (const j of chats.jobs.list()) if (j.status === 'running') chats.jobs.force(j.id);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('in the chat: a force stop asked for is a force stop', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, chats, calls } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash long.sh\n```');
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), '```job stop force\nCommand 1\n```');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    await until(() => idle(chats) && runsOf(chats.viewOf('main')).some((r) => !r.checking));
    await chats.approveRun('main', runsOf(chats.viewOf('main'))[0].id);
    const jobId = await until(() => runsOf(chats.viewOf('main'))[0].jobId);
    await until(() => chats.jobs.get(jobId).status === 'running');
    await chats.send('it hangs, force stop it', 'main');
    await until(() => idle(chats) && actionsOf(chats.viewOf('main')).length === 1);
    chats.approveJobAction('main', actionsOf(chats.viewOf('main'))[0].id);
    assert.deepEqual(calls, [['force', jobId]]);
    await until(() => chats.jobs.get(jobId).status !== 'running');
  } finally {
    for (const j of chats.jobs.list()) if (j.status === 'running') chats.jobs.force(j.id);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('in the chat: unknown or ambiguous names are shown as unclear and told to Claude, never acted on', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, chats, calls } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```job stop\n"web"\n```\n```job close\nJob 4\n```');
    await chats.send('stop the web thing', 'main', { defaultBranch: 'main' });
    await until(() => idle(chats) && actionsOf(chats.viewOf('main')).length === 2);
    const [web, tab] = actionsOf(chats.viewOf('main'));
    assert.equal(web.status, 'unclear');
    assert.match(web.why, /No command or job is called "web"/);
    assert.equal(tab.status, 'unclear');
    assert.match(tab.why, /There is no Job 4 in the Console/);
    assert.throws(() => chats.approveJobAction('main', web.id), /already dealt with/);
    assert.deepEqual(calls, []);
    await chats.send('the one on port 8000', 'main');
    await until(() => idle(chats) && runsLog(dir).length === 2);
    assert.match(runsLog(dir)[1], /Your request to stop "web" was not shown to the person to approve: No command or job is called "web"\. Ask the person which one they mean/);
    // (Told once.)
    await chats.send('ok', 'main');
    await until(() => idle(chats) && runsLog(dir).length === 3);
    assert.doesNotMatch(runsLog(dir)[2], /Your request to stop "web"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('in the chat: a running Console tab of another branch is named, can only be closed once stopped, and the queue gives up a waiting command', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, work, chats, calls } = await setup();
  try {
    await git(['branch', 'fix'], { cwd: chats.repo.path });
    // (Every branch runs in the same test folder here.)
    const { tab, job: started } = await chats.consoleRun({ command: 'bash long.sh', branch: 'fix', defaultBranch: 'main', name: 'server' });
    await until(() => chats.jobs.get(started.id).status === 'running');
    // Two queued: the first starts, the second waits.
    const { job: q1 } = await chats.consoleRun({ command: 'bash long.sh', branch: 'main', defaultBranch: 'main', name: 'q-one', queue: true });
    const { job: q2 } = await chats.consoleRun({ command: 'bash long.sh', branch: 'main', defaultBranch: 'main', name: 'q-two', queue: true });
    await until(() => chats.jobs.get(q1.id).status === 'running');
    assert.equal(chats.jobs.get(q2.id).status, 'queued');

    fs.writeFileSync(path.join(dir, 'reply-1.txt'), [
      `\`\`\`job close\nJob ${tab.n}\n\`\`\``,
      `\`\`\`job stop\nserver\n\`\`\``,
      '```job unqueue\nqueue 1\n```',
    ].join('\n'));
    await chats.send('stop the server and close its tab, and drop the second training', 'main', { defaultBranch: 'main' });
    await until(() => idle(chats) && actionsOf(chats.viewOf('main')).length === 3);
    let [close, stop, unqueue] = actionsOf(chats.viewOf('main'));
    // Close: it still runs, so it must be stopped first; the person kept this tab (they ran it).
    assert.equal(close.problem, 'It is still running. It must be stopped first.');
    assert.equal(close.target.kept, true);
    assert.throws(() => chats.approveJobAction('main', close.id), /must be stopped first/);
    assert.equal(chats.console.get(tab.id).closed, false);
    // Stop: the card names the other branch.
    assert.equal(stop.target.branch, 'fix');
    assert.equal(jobActionCard(stop, 'main').branch, 'This is on another branch: fix.');
    chats.approveJobAction('main', stop.id);
    assert.deepEqual(calls, [['stop', started.id]]);
    await until(() => chats.jobs.get(started.id).status !== 'running');
    // Now it has ended, the close can be approved.
    [close] = actionsOf(await until(() => (actionsOf(chats.viewOf('main'))[0].problem === null ? chats.viewOf('main') : null)));
    chats.approveJobAction('main', close.id);
    assert.equal(chats.console.get(tab.id).closed, true);
    // Unqueue: the waiting one leaves the queue without running; the running one goes on.
    assert.equal(unqueue.target.jobId, q2.id);
    chats.approveJobAction('main', unqueue.id);
    assert.equal(chats.jobs.get(q2.id).status, 'stopped');
    assert.equal(chats.jobs.get(q2.id).note, 'taken out of the queue');
    assert.equal(chats.jobs.get(q1.id).status, 'running');
    assert.ok(fs.existsSync(work));
  } finally {
    for (const j of chats.jobs.list()) if (j.status === 'running') chats.jobs.force(j.id);
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
