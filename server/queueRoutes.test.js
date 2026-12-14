// The project's queue through the app's own routes (see server/runQueue.js and the /chat/run and /console routes in
// project.js): Claude marks run blocks for the queue, the person adds them to it (or runs one now), and they run one at
// a time in the order approved, the next starting by itself when one ends (also after one failed), while a command run
// straight away runs beside them; one is taken out of the queue, one started at once with "Start now", one added from
// the Console; and Claude is told what waits. Run with: npm test
import { test } from 'node:test';
import { movedWords } from '../web/src/consoleTabs.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';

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

test('queued jobs run one at a time in the order approved, beside commands run now, and Claude hears of the queue', { skip: !posix && 'needs a POSIX shell', timeout: 90000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-queue-routes-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    // A "heavy" step: notes when it starts and ends in a shared log, takes a while, and fails when called "fail".
    const steps = path.join(dir, 'steps.log');
    fs.writeFileSync(path.join(repoDir, 'step.sh'), `echo "start $1" >> "${steps}"\nsleep "\${2:-0.4}"\necho "end $1" >> "${steps}"\necho "step $1 done"\n[ "$1" != fail ] || exit 3\n`);
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    Object.assign(process.env, { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' });

    const dataDir = path.join(dir, 'data');
    project = await openProject(repoDir, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    project.chats.bin = fakeClaude(dir);
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = (u) => `http://127.0.0.1:${server.address().port}/api${u}`;
    const post = async (u, body = {}) => {
      const res = await fetch(url(u), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };
    const call = async (u, body) => {
      const { status, data } = await post(u, body);
      assert.equal(status, 200, data.error);
      return data;
    };
    const jobs = project.chats.jobs;
    const chat = () => project.chats.viewOf('main');
    const card = (id) => chat().messages.find((m) => m.id === id);
    const job = (id) => jobs.get(card(id)?.jobId ?? id);
    const ended = (id) => until(() => ['done', 'failed', 'stopped'].includes(job(id)?.status) && job(id));
    const runsLog = () => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);
    const log = () => (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8').trim().split('\n') : []);

    // Claude asks for three heavy runs as jobs, and one quick check as a command.
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), [
      'I will put the three runs in the queue.',
      '```job name="one"\nsh step.sh 1\n```',
      '```job\nsh step.sh fail\n```',
      '```job\nsh step.sh 3\n```',
      '```run\nsh step.sh now 1.2\n```',
    ].join('\n\n'));
    await call('/chat', { text: 'run these one after another', branch: 'main' });
    const view = await until(() => {
      const v = chat();
      const runs = v.messages.filter((x) => x.role === 'run');
      return v.status === 'idle' && runs.length === 4 && runs.every((m) => !m.checking) && v;
    });
    const [q1, q2, q3, now] = view.messages.filter((m) => m.role === 'run');
    assert.deepEqual([q1, q2, q3, now].map((m) => !!m.queue), [true, true, true, false], 'the card knows which are jobs, for the queue');
    assert.deepEqual([q1, q2, q3, now].map((m) => !!m.job), [true, true, true, false]);
    assert.equal(q1.console, 'one');

    // The person adds the three jobs to the queue, in order (each waits in a Console job of its own), and runs the quick check now.
    await call('/chat/run/approve', { branch: 'main', id: q1.id, queue: true });
    await call('/chat/run/approve', { branch: 'main', id: q2.id, queue: true });
    await call('/chat/run/approve', { branch: 'main', id: q3.id, queue: true });
    await call('/chat/run/approve', { branch: 'main', id: now.id });
    // A command of the person's own from the Console joins the same queue, after them.
    const fromConsole = await call('/console/jobs', { command: 'sh step.sh 4', branch: 'main', queue: true });
    assert.equal(fromConsole.job.status, 'queued');
    assert.equal(fromConsole.job.queue, true);
    assert.deepEqual(fromConsole.tab.runs, [fromConsole.job.id], 'it waits in a tab of its own');
    assert.deepEqual([q1, q2, q3].map((m) => card(m.id).tabN), [1, 2, 3], 'the chat\'s jobs are Jobs 1 to 3 in the Console');
    assert.equal(card(now.id).movedTo, undefined, 'the command stays on its card');

    // The first runs; the others wait their turn, each with its place; the check run now runs beside it.
    await until(() => job(q1.id)?.status === 'running' && job(now.id)?.status === 'running');
    assert.equal(card(q1.id).status, 'running');
    assert.equal(card(q2.id).status, 'queued');
    assert.equal(card(q3.id).status, 'queued');
    assert.equal(job(q2.id).status, 'queued');
    assert.equal(jobs.get(q1.jobId ?? card(q1.id).jobId).name, 'one');

    // Claude is told the queue with the person's next message: what runs from it, and what waits, in order.
    await call('/chat', { text: 'how far is the queue?', branch: 'main' });
    await until(() => chat().status === 'idle');
    const told = runsLog().at(-1);
    assert.match(told, /The project's queue/);
    assert.match(told, /Running now: `sh step\.sh 1`/);
    assert.match(told, /Waiting, 3 in line:\n {2}1\. `sh step\.sh fail` \(from Job 2 in the Console[^\n]*\n {2}2\. `sh step\.sh 3`[^\n]*\n {2}3\. `sh step\.sh 4` \(from Job 4 in the Console/);
    assert.match(told, /Job 3 \(you started it here\): `sh step\.sh 3`\nRun 1 \(the latest\), on branch `main`, added to the queue \d\d:\d\d[^\n]*: WAITING IN THE QUEUE \(2nd in line\)/, 'the jobs say their place');
    assert.match(told, /Command 1: `sh step\.sh now 1\.2`/, 'the command is one of the chat\'s commands');
    assert.match(told, /```job name="train-1"/, 'and how to ask for a job');

    // The person takes the third out of the queue: it never runs, and its card says so.
    await call('/chat/run/unqueue', { branch: 'main', id: q3.id });
    assert.equal(card(q3.id).status, 'stopped');
    assert.equal(card(q3.id).note, 'taken out of the queue');
    assert.equal((await post('/chat/run/unqueue', { branch: 'main', id: q3.id })).status, 400, 'it isn\'t waiting any more');

    // The rest run one after another, the next starting by itself even after one failed.
    const last = await ended(fromConsole.job.id);
    assert.equal(last.status, 'done');
    assert.equal((await ended(q2.id)).status, 'failed');
    assert.equal((await ended(q1.id)).status, 'done');
    await ended(now.id);
    const queued = log().filter((l) => !l.endsWith(' now'));
    assert.deepEqual(queued, ['start 1', 'end 1', 'start fail', 'end fail', 'start 4', 'end 4'], 'one at a time, in the order approved');
    const lines = log();
    assert.ok(lines.indexOf('start now') < lines.indexOf('end 1'), 'the command run now started while the queue ran');
    assert.ok(lines.indexOf('end now') > lines.indexOf('start fail'), 'and went on beside it');
    assert.equal(card(q1.id).status, 'done');
    assert.equal(card(q2.id).status, 'failed');
    assert.equal(card(q2.id).exitCode, 3);
    // Each kept its own output.
    assert.match(jobs.tailText(card(q1.id).jobId), /step 1 done/);
    assert.match(jobs.tailText(fromConsole.job.id), /step 4 done/);

    // "Start now": a long one holds the queue; the next is started at once instead of waiting, and holds nothing up.
    const long = await call('/console/jobs', { command: 'sh step.sh long 20', branch: 'main', queue: true });
    await until(() => jobs.get(long.job.id).status === 'running');
    const second = await call('/console/jobs', { command: 'sh step.sh skip', branch: 'main', queue: true });
    const third = await call('/console/jobs', { command: 'sh step.sh after', branch: 'main', queue: true });
    assert.equal(jobs.get(second.job.id).status, 'queued');
    const started = await call(`/chat-jobs/${second.job.id}/start-now`);
    assert.equal(started.job.status, 'running');
    assert.equal(started.job.queue, false, 'it left the queue');
    await ended(second.job.id);
    assert.equal(jobs.get(third.job.id).status, 'queued', 'the queue still waits for the long one');
    assert.match((await post(`/chat-jobs/${second.job.id}/start-now`)).data.error, /isn't waiting in the queue/);
    // A tab waiting in the queue can't be closed or run again until it has run or left the queue.
    assert.equal((await post(`/console/tabs/${third.tab.id}/close`)).status, 400);
    // Stopping the long one lets the next start.
    jobs.stop(long.job.id);
    assert.equal((await ended(long.job.id)).status, 'stopped');
    assert.equal((await ended(third.job.id)).status, 'done');
    // A waiting one in the Console can be taken out of the queue too.
    const blocker = await call('/console/jobs', { command: 'sh step.sh block 20', branch: 'main', queue: true });
    const waiting = await call('/console/jobs', { command: 'sh step.sh never', branch: 'main', queue: true });
    await until(() => jobs.get(blocker.job.id).status === 'running');
    assert.equal((await call(`/chat-jobs/${waiting.job.id}/unqueue`)).job.status, 'stopped');
    jobs.force(blocker.job.id);
    await ended(blocker.job.id);
    assert.ok(!log().includes('start never'));

    // Waiting commands keep waiting across a restart of the app, and the first starts by itself once it is back.
    const hold = await call('/console/jobs', { command: 'sh step.sh hold 20', branch: 'main', queue: true });
    await until(() => jobs.get(hold.job.id).status === 'running');
    fs.writeFileSync(path.join(dir, `reply-${Number(fs.readFileSync(path.join(dir, 'count'), 'utf8')) + 1}.txt`), 'Queued.\n\n```job\nsh step.sh restart\n```');
    await call('/chat', { text: 'queue one more', branch: 'main' });
    const more = await until(() => {
      const m = chat().messages.filter((x) => x.role === 'run').at(-1);
      return chat().status === 'idle' && m?.command === 'sh step.sh restart' && !m.checking && m;
    });
    await call('/chat/run/approve', { branch: 'main', id: more.id, queue: true });
    assert.equal(card(more.id).status, 'queued');
    // (Closing the project stops what runs; nothing more starts from the queue meanwhile.)
    project.stopWork();
    await ended(hold.job.id);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(job(more.id).status, 'queued', 'it still waits');
    project.close();
    project = await openProject(repoDir, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const reopened = () => project.chats.viewOf('main').messages.find((m) => m.id === more.id);
    assert.equal(reopened().status, 'queued', 'its card still says it waits');
    assert.equal(project.chats.jobs.get(more.jobId ?? reopened().jobId).status, 'queued');
    await until(() => reopened().status === 'done', 30000);
    assert.ok(log().includes('end restart'));
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    await new Promise((r) => (server ? server.close(r) : r()));
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('jobs from a chat wait in the Console in the order approved; a command always runs at once on its card and can be kept as a job once finished', { skip: !posix && 'needs a POSIX shell', timeout: 90000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-queue-move-')));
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

    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    project.chats.bin = fakeClaude(dir);
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = (u) => `http://127.0.0.1:${server.address().port}/api${u}`;
    const post = async (u, body = {}) => {
      const res = await fetch(url(u), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };
    const call = async (u, body) => {
      const { status, data } = await post(u, body);
      assert.equal(status, 200, data.error);
      return data;
    };
    const jobs = project.chats.jobs;
    const chat = () => project.chats.viewOf('main');
    const card = (id) => chat().messages.find((m) => m.id === id);
    const job = (id) => jobs.get(card(id)?.jobId ?? id);
    const ended = (id) => until(() => ['done', 'failed', 'stopped'].includes(job(id)?.status) && job(id));
    const log = () => (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8').trim().split('\n') : []);
    const waitingOrder = () => jobs.list().filter((j) => j.status === 'queued').sort((a, b) => a.queuedAt - b.queuedAt).map((j) => j.command);

    // A long command holds the queue, so what is added after it waits.
    const blocker = await call('/console/jobs', { command: 'sh step.sh block 20', branch: 'main', queue: true });
    await until(() => jobs.get(blocker.job.id).status === 'running');

    // Claude asks for jobs, and one command that still has the words older run blocks used for the Console and the queue.
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), [
      'Lining them up.',
      '```job\nsh step.sh a\n```',
      '```job\nsh step.sh b\n```',
      '```job\nsh step.sh c\n```',
      '```run queue console\nsh step.sh e 3\n```',
      '```job\nsh step.sh f\n```',
      '```job\nsh step.sh g\n```',
    ].join('\n\n'));
    await call('/chat', { text: 'queue these', branch: 'main' });
    const view = await until(() => {
      const v = chat();
      const runs = v.messages.filter((x) => x.role === 'run');
      return v.status === 'idle' && runs.length === 6 && runs.every((m) => !m.checking) && v;
    });
    const [a, b, c, e, f, g] = view.messages.filter((m) => m.role === 'run');
    assert.deepEqual([a.job, a.toConsole, a.queue], [true, true, true], 'a job goes to the Console and the queue');
    assert.deepEqual([!!e.job, !!e.toConsole, !!e.queue], [false, false, false], 'a run block is a command: the older words are not heeded');
    for (const m of [a, b, c]) await call('/chat/run/approve', { branch: 'main', id: m.id, queue: true });
    assert.deepEqual(waitingOrder(), ['sh step.sh a', 'sh step.sh b', 'sh step.sh c']);
    for (const m of [a, b, c]) {
      assert.equal(card(m.id).status, 'queued');
      assert.ok(card(m.id).movedTo, 'it waits in a Console job of its own');
      assert.equal(job(m.id).tab, card(m.id).movedTo);
    }
    assert.match(movedWords(card(b.id)), /^Job \d+, waiting in the queue in the Console$/);
    assert.ok(!project.chats.jobs.forChat(chat().id).some((j) => j.id === job(b.id).id), 'it is not one of the chat\'s commands');
    // A waiting job can't be closed.
    assert.equal((await post(`/console/tabs/${card(b.id).movedTo}/close`)).status, 400);

    // One taken out of the queue: its line in the chat says so, not that it ran.
    await call('/chat/run/approve', { branch: 'main', id: f.id, queue: true });
    await call(`/chat-jobs/${card(f.id).jobId}/unqueue`);
    assert.equal(card(f.id).status, 'stopped');
    assert.equal(movedWords(card(f.id)), `Job ${card(f.id).tabN}, taken out of the queue`);

    // One whose turn comes while Claude is working on its branch can't start: its line says so, not that it ran.
    await call('/chat/run/approve', { branch: 'main', id: g.id, queue: true });
    const { liveWork } = project.chats;
    project.chats.liveWork = async () => true;
    try {
      await project.chats.startQueued(card(g.id).jobId);
    } finally {
      project.chats.liveWork = liveWork;
    }
    assert.equal(card(g.id).status, 'failed');
    assert.match(job(g.id).error, /Claude was working on main/);
    assert.equal(movedWords(card(g.id)), `Job ${card(g.id).tabN} couldn't run`);

    // The command runs straight away on its card, even when an older page asks for the queue or the Console.
    await call('/chat/run/approve', { branch: 'main', id: e.id, queue: true, inConsole: true });
    await until(() => card(e.id)?.status === 'running' && card(e.id));
    assert.equal(card(e.id).movedTo, undefined, 'it stays on its card');
    assert.ok(!job(e.id).tab);
    assert.ok(!job(e.id).queue, 'not part of the queue');
    // "Keep as a job" only once it has finished; then it is a job in the Console, holding that run.
    const early = await post('/console/keep', { branch: 'main', id: e.id });
    assert.equal(early.status, 400);
    assert.match(early.data.error, /still running/);
    await ended(e.id);
    const kept = await call('/console/keep', { branch: 'main', id: e.id });
    assert.deepEqual(kept.tab.runs, [card(e.id).jobId]);
    assert.equal(card(e.id).kept, true);
    assert.equal(movedWords(card(e.id)), `Kept as Job ${kept.tab.n} in the Console`);
    assert.equal(project.chats.console.get(kept.tab.id).byClaude, undefined, 'a job the person chose to keep');

    // The queue goes on: the jobs run from their Console jobs, one at a time, in the order approved.
    jobs.force(blocker.job.id);
    await ended(blocker.job.id);
    for (const m of [a, b, c]) assert.equal((await ended(m.id)).status, 'done');
    const queued = log().filter((l) => /^(start|end) [abc]$/.test(l));
    assert.deepEqual(queued, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c'], 'in the order approved');
    assert.match(jobs.tailText(job(b.id).id), /step b done/);
    assert.equal(card(b.id).status, 'done');
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    await new Promise((r) => (server ? server.close(r) : r()));
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('slots: jobs in different slots run side by side, a job in the same slot waits for the one before it, and the person picks, moves and reruns into slots', { skip: !posix && 'needs a POSIX shell', timeout: 90000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-queue-slots-')));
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
    const chat = () => project.chats.viewOf('main');
    const card = (id) => chat().messages.find((m) => m.id === id);
    const job = (id) => jobs().get(card(id)?.jobId ?? id);
    const ended = (id) => until(() => ['done', 'failed', 'stopped'].includes(job(id)?.status) && job(id));
    const runsLog = () => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);
    const log = () => (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8').trim().split('\n') : []);

    // One slot until the person chooses more: the queue as it always was.
    assert.deepEqual(await get('/job-slots'), { slots: 1 });
    assert.equal((await get('/state')).jobSlots ?? 1, 1);
    assert.equal((await post('/job-slots', { slots: 0 })).status, 400);
    assert.match((await post('/job-slots', { slots: 'many' })).data.error, /whole number from 1 to 8/);
    assert.deepEqual(await call('/job-slots', { slots: 2 }), { slots: 2 });

    // Claude suggests slot 1 for a long run and for one that needs its results, and slot 1 for a third, which the
    // person puts in slot 2 instead (their pick on the card wins).
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), [
      'Training first; the evaluation needs its output, so slot 1 too.',
      '```job name="train" slot="1"\nsh step.sh A 120\n```',
      '```job name="eval" slot="1"\nsh step.sh B 0.2\n```',
      '```job name="plots" slot="1"\nsh step.sh C 20\n```',
    ].join('\n\n'));
    await call('/chat', { text: 'train, then evaluate, and make the plots', branch: 'main' });
    const view = await until(() => {
      const v = chat();
      const runs = v.messages.filter((x) => x.role === 'run');
      return v.status === 'idle' && runs.length === 3 && runs.every((m) => !m.checking) && v;
    });
    const [a, b, c] = view.messages.filter((m) => m.role === 'run');
    assert.deepEqual([a.slotAsked, b.slotAsked, c.slotAsked], [1, 1, 1], 'the card knows the slot Claude suggested');
    await call('/chat/run/approve', { branch: 'main', id: a.id, queue: true });
    await call('/chat/run/approve', { branch: 'main', id: b.id, queue: true });
    await call('/chat/run/approve', { branch: 'main', id: c.id, queue: true, slot: 2 });
    assert.deepEqual([job(a.id).slot, job(b.id).slot, job(c.id).slot], [1, 1, 2]);
    assert.equal(card(c.id).queueSlot, 2, 'its line in the chat knows its slot');

    // Slots 1 and 2 run side by side; the evaluation waits in slot 1 for the training.
    await until(() => job(a.id).status === 'running' && job(c.id).status === 'running');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(job(b.id).status, 'queued', 'a job never starts before the earlier ones in its slot have ended');

    // Claude is told the slots and what runs and waits in each.
    await call('/chat', { text: 'how far are the jobs?', branch: 'main' });
    await until(() => chat().status === 'idle');
    const told = runsLog().at(-1);
    assert.match(told, /The project's job slots \(2 lines that run side by side/);
    assert.match(told, /- Slot 1:\n {2}Running now: `sh step\.sh A 120`[^\n]*\n {2}1st waiting: `sh step\.sh B 0\.2`/);
    assert.match(told, /- Slot 2:\n {2}Running now: `sh step\.sh C 20`/);
    assert.match(told, /WAITING IN THE QUEUE \(slot 1, 1st waiting\)/, 'its Console job says where it waits');
    assert.match(told, /```job slot="1"```/, 'and how to suggest a slot');

    // Slot 2 frees up while the evaluation still waits behind the training: it is offered, never moved by itself.
    jobs().stop(job(c.id).id);
    await ended(c.id);
    const { slotOffers } = await import('./runQueue.js');
    const offers = slotOffers(jobs().list(), 2);
    assert.deepEqual(offers.map((o) => [o.slot, o.job.id, o.from, o.behind.id]), [[2, job(b.id).id, 1, job(a.id).id]]);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(job(b.id).status, 'queued');
    assert.equal(job(b.id).slot, 1);
    // Moving it: only to one of the project's slots, and not to the one it is in.
    assert.match((await post(`/chat-jobs/${job(b.id).id}/slot`, { slot: 5 })).data.error, /There is no slot 5: the project has 2 slots/);
    assert.match((await post(`/chat-jobs/${job(b.id).id}/slot`, { slot: 1 })).data.error, /in slot 1 already/);
    const moved = await call(`/chat-jobs/${job(b.id).id}/slot`, { slot: 2 });
    assert.equal(moved.job.slot, 2);
    await ended(b.id);
    assert.equal(job(a.id).status, 'running', 'it ran beside the training once moved');
    assert.ok(!log().includes('end A'), 'the training still runs');
    assert.match((await post(`/chat-jobs/${job(b.id).id}/slot`, { slot: 1 })).data.error, /isn't waiting in the queue/);

    // "Run again" goes back to the slot it ran in, through the queue.
    const tabB = card(b.id).movedTo;
    const again = await call(`/console/tabs/${tabB}/rerun`, {});
    assert.equal(again.job.slot, 2);
    assert.equal(again.job.queue, true);
    await ended(again.job.id);
    // …unless the person runs it straight away ("Edit and run again" → Run).
    const straight = await call(`/console/tabs/${tabB}/rerun`, { queue: false });
    assert.ok(!straight.job.queue);
    await ended(straight.job.id);

    // "Add to queue" in the Console: into the slot picked, or by default the first empty one, else the one with the
    // fewest waiting.
    const picked = await call('/console/jobs', { command: 'sh step.sh D 0.2', branch: 'main', queue: true, slot: 1 });
    assert.equal(picked.job.slot, 1);
    assert.equal(picked.job.status, 'queued', 'it waits for the training in slot 1');
    const free = await call('/console/jobs', { command: 'sh step.sh E 0.2', branch: 'main', queue: true });
    assert.equal(free.job.slot, 2, 'slot 1 runs the training, so the first empty one is slot 2');
    await ended(free.job.id);
    await call(`/chat-jobs/${picked.job.id}/unqueue`);

    // The number of slots is kept with the project.
    jobs().stop(job(a.id).id);
    await ended(a.id);
    project.close();
    project = await open();
    assert.equal(project.chats.slotCount, 2);
    assert.deepEqual(await get('/job-slots'), { slots: 2 });
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    await new Promise((r) => (server ? server.close(r) : r()));
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
