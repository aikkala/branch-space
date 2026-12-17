// "Pause the queue" / "Resume the queue" (see Chats.setQueuePaused in chat.js, readQueuePaused in runQueue.js and the
// /queue-paused routes in project.js), through the app's own routes as in queueRoutes.test.js: while paused nothing new
// starts from the queue in any slot, jobs already running go on to the end, new jobs (from a chat's job block or the
// Console) still join their slot's line and wait, "Start now" still lets one through, reordering, moving and removing
// still work, Claude is told the queue is paused, the pause is remembered across a restart, and resuming starts the first
// waiting job in each free slot. Also the words the page and Claude get for it. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { queueNote, readQueuePaused, saveQueuePaused } from './runQueue.js';
import { jobState } from './chatJobs.js';
import { queueLabel, queueWords, slotLines, slotPickWords, slotState } from '../web/src/runQueue.js';
import { jobCard, runCard } from '../web/src/chatRun.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const posix = process.platform !== 'win32';

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('timed out');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

test('pausing the queue: nothing new starts, running jobs go on, Start now and reordering still work, it is remembered, and resuming starts each free slot', { skip: !posix && 'needs a POSIX shell', timeout: 120000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-queue-pause-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    const steps = path.join(dir, 'steps.log');
    fs.writeFileSync(path.join(repoDir, 'step.sh'), `echo "start $1" >> "${steps}"\nsleep "\${2:-0.2}"\necho "end $1" >> "${steps}"\necho "step $1 done"\n`);
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    Object.assign(process.env, { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' });

    const dataDir = path.join(dir, 'data');
    const open = () => openProject(repoDir, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    project = await open();
    project.chats.bin = fakeClaude(dir);
    const app = express();
    app.use(express.json());
    app.use('/api', (req, res, next) => project.router(req, res, next));
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = (u) => `http://127.0.0.1:${server.address().port}/api${u}`;
    const post = async (u, body = {}) => {
      const res = await fetch(url(u), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };
    const get = async (u) => (await fetch(url(u))).json();
    const call = async (u, body) => {
      const { status, data } = await post(u, body);
      assert.equal(status, 200, data.error);
      return data;
    };
    const jobs = () => project.chats.jobs;
    const status = (id) => jobs().get(id)?.status;
    const chat = () => project.chats.viewOf('main');
    const ended = (id) => until(() => ['done', 'failed', 'stopped'].includes(status(id)) && jobs().get(id));
    const runsLog = () => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);
    const log = () => (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8').trim().split('\n') : []);
    const add = async (name, secs, slot) => (await call('/console/jobs', { command: `sh step.sh ${name} ${secs}`, branch: 'main', queue: true, slot })).job.id;

    // Not paused until the person pauses it; only a plain yes or no is taken.
    assert.deepEqual(await get('/queue-paused'), { paused: false });
    assert.equal((await get('/state')).queuePaused, false);
    assert.equal((await post('/queue-paused', { paused: 'yes' })).status, 400);
    assert.deepEqual(await call('/job-slots', { slots: 2 }), { slots: 2 });

    // A job runs in slot 1; then the person pauses the queue.
    const a = await add('A', 1.5, 1);
    await until(() => status(a) === 'running');
    assert.deepEqual(await call('/queue-paused', { paused: true }), { paused: true });
    assert.equal((await get('/state')).queuePaused, true);

    // New jobs from the Console go into their slot's line but wait, also in the free slot 2.
    const b = await add('B', 0.2, 1);
    const c = await add('C', 0.2, 2);
    const d = await add('D', 0.2, 2);
    const e = await add('E', 0.2, 2);
    assert.deepEqual([b, c, d, e].map((id) => jobs().get(id).slot), [1, 2, 2, 2]);
    await sleep(400);
    assert.deepEqual([b, c, d, e].map(status), ['queued', 'queued', 'queued', 'queued'], 'nothing new starts while paused, not even in a free slot');

    // The running one is not stopped: it goes on to the end. Its slot's next job still waits after it ended.
    assert.equal((await ended(a)).status, 'done', 'it finished normally');
    await sleep(500);
    assert.equal(status(b), 'queued', 'the next one in its slot did not start');
    assert.ok(!log().includes('start B'));

    // A job Claude suggests in a chat, once approved for the queue, waits too; and Claude was told the queue is paused.
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'I will line it up.\n\n```job name="eval" slot="2"\nsh step.sh F 0.2\n```');
    await call('/chat', { text: 'line up the evaluation', branch: 'main' });
    const asked = await until(() => {
      const m = chat().messages.filter((x) => x.role === 'run').at(-1);
      return chat().status === 'idle' && m && !m.checking && m;
    });
    const told = runsLog().at(-1);
    assert.match(told, /The person has PAUSED the queue: nothing new starts from it, in any slot, until they press "Resume the queue"/);
    assert.match(told, /does not start until they resume the queue: tell them so/);
    assert.match(told, /Only the person can pause or resume the queue; you cannot\./);
    assert.match(told, /WAITING IN THE QUEUE \(slot 1, 1st waiting\), not started yet \(the queue is paused/);
    await call('/chat/run/approve', { branch: 'main', id: asked.id, queue: true });
    const fromChat = chat().messages.find((m) => m.id === asked.id);
    assert.equal(fromChat.status, 'queued');
    const f = fromChat.jobId;
    assert.equal(jobs().get(f).slot, 2);
    await sleep(300);
    assert.equal(status(f), 'queued', 'a job from a chat waits too');

    // Reordering, moving between slots and taking a job off the queue still work while paused (and start nothing).
    await call(`/chat-jobs/${e}/move`, { to: 'first' });
    await call(`/chat-jobs/${d}/slot`, { slot: 1 });
    assert.deepEqual(project.chats.jobs.list().filter((j) => j.status === 'queued').sort((x, y) => x.slot - y.slot || x.queuedAt - y.queuedAt).map((j) => j.id), [b, d, e, c, f]);
    assert.equal((await call(`/chat-jobs/${f}/unqueue`)).job.status, 'stopped');
    await sleep(300);
    assert.deepEqual([b, c, d, e].map(status), ['queued', 'queued', 'queued', 'queued'], 'still nothing started');

    // "Start now" lets one job through at once while the rest stay paused.
    const started = await call(`/chat-jobs/${c}/start-now`);
    assert.equal(started.job.status, 'running');
    assert.equal((await ended(c)).status, 'done');
    await sleep(400);
    assert.deepEqual([b, d, e].map(status), ['queued', 'queued', 'queued'], 'the others still wait');

    // The pause is kept with the project: after a restart nothing starts by itself, even past the usual moment.
    project.close();
    project = await open();
    assert.equal(project.chats.queuePaused, true);
    assert.deepEqual(await get('/queue-paused'), { paused: true });
    await sleep(5800); // (QUEUE_RESUME_MS: when waiting jobs would start after a restart)
    assert.deepEqual([b, d, e].map(status), ['queued', 'queued', 'queued'], 'still paused after the restart');

    // Resume: each free slot starts its first waiting job (slot 1: B, slot 2: E), then goes on in order (D after B).
    assert.deepEqual(await call('/queue-paused', { paused: false }), { paused: false });
    await until(() => ['running', 'done'].includes(status(b)) && ['running', 'done'].includes(status(e)));
    assert.equal((await ended(b)).status, 'done');
    assert.equal((await ended(e)).status, 'done');
    assert.equal((await ended(d)).status, 'done');
    const order = log();
    assert.ok(order.indexOf('start D') > order.indexOf('end B'), 'within slot 1, D waited for B');
    assert.ok(order.indexOf('start E') < order.indexOf('end B'), 'slot 2 started beside slot 1');
    assert.equal(readQueuePaused(dataDir), false, 'resumed is remembered too');
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    await new Promise((r) => (server ? server.close(r) : r()));
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the paused state is kept in the project\'s data folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-queue-paused-'));
  try {
    assert.equal(readQueuePaused(dir), false, 'not paused until the person pauses it');
    assert.equal(saveQueuePaused(dir, true), true);
    assert.equal(readQueuePaused(dir), true);
    assert.equal(saveQueuePaused(dir, false), false);
    assert.equal(readQueuePaused(dir), false);
    fs.writeFileSync(path.join(dir, 'queue-paused.json'), 'not json');
    assert.equal(readQueuePaused(dir), false, 'a broken file reads as not paused');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude is told when the queue is paused, also when it is empty, and its waiting jobs say so', () => {
  assert.equal(queueNote([], { slots: 1 }), '', 'nothing to say about an empty queue that runs');
  const empty = queueNote([], { slots: 1, paused: true });
  assert.match(empty, /is empty\./);
  assert.match(empty, /PAUSED the queue/);
  const jobs = [
    { id: 'r', status: 'running', queue: true, command: 'train', startedAt: 1, slot: 1 },
    { id: 'w', status: 'queued', queue: true, command: 'eval', queuedAt: 5, slot: 1 },
  ];
  assert.doesNotMatch(queueNote(jobs, { slots: 2 }), /PAUSED/);
  assert.match(queueNote(jobs, { slots: 2, paused: true }), /Slot 1:[\s\S]*1st waiting: `eval`[\s\S]*PAUSED the queue/);
  assert.match(queueNote(jobs, { slots: 1, paused: true }), /Waiting, 1 in line[\s\S]*PAUSED the queue/);
  assert.equal(jobState({ ...jobs[1], place: 1, slots: 1, paused: true }), 'WAITING IN THE QUEUE (1st in line), not started yet (the queue is paused, so it waits until the person resumes it)');
  assert.equal(jobState({ ...jobs[1], place: 1, slots: 1 }), 'WAITING IN THE QUEUE (1st in line), not started yet');
});

test('on the page, waiting jobs read "waiting (queue paused)" while the queue is paused', () => {
  const jobs = [
    { id: 'r', status: 'running', queue: true, command: 'train', name: 'train', startedAt: 1, slot: 1 },
    { id: 'w1', status: 'queued', queue: true, command: 'eval', queuedAt: 5, slot: 1 },
    { id: 'w2', status: 'queued', queue: true, command: 'plots', queuedAt: 6, slot: 1 },
  ];
  assert.equal(queueWords(jobs, 'w1', 1, true), 'Waiting (queue paused): next in line. Nothing new starts from the queue until you resume it.');
  assert.equal(queueWords(jobs, 'w2', 2, true), 'Waiting in slot 1 (queue paused): 2nd in line. Nothing new starts from the queue until you resume it.');
  assert.match(queueWords(jobs, 'w1', 1), /^Waiting: next in line\. It starts by itself/, 'as before when not paused');
  const m = { role: 'run', id: 'm', jobId: 'w1', status: 'queued', queuedAt: 5, command: 'eval' };
  assert.match(jobCard(m, jobs[1], 10, jobs, true).state, /^Waiting \(queue paused\)/);
  assert.equal(runCard({ ...m, jobId: 'gone' }, 10, jobs, true).state, 'Waiting (queue paused) until you resume the queue.');
  assert.equal(queueLabel(jobs, true), 'Job queue paused: 2 queued');
  assert.equal(queueLabel([], true), 'Job queue paused', 'shown even when empty, so it can be resumed');
  assert.equal(queueLabel([], false), '');
  assert.equal(queueLabel(jobs), 'Job queue: 2 queued');
  const [line] = slotLines(jobs, 1);
  assert.equal(slotState(line, [], true), 'running “train”, 2 waiting (queue paused)');
  assert.equal(slotState(line, []), 'running “train”, 2 waiting');
  assert.equal(slotPickWords([], 2, true), 'The queue is paused, so it waits in slot 2 and starts only once you resume the queue.');
  assert.equal(slotPickWords([], 2), 'Slot 2 is free, so it starts right away.');
});
