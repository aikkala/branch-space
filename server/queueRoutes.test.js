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

test('queued commands run one at a time in the order approved, beside commands run now, and Claude hears of the queue', { skip: !posix && 'needs a POSIX shell', timeout: 90000 }, async () => {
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

    // Claude marks three heavy commands for the queue, and one quick check that isn't.
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), [
      'I will put the three runs in the queue.',
      '```run queue name="one"\nsh step.sh 1\n```',
      '```run queue\nsh step.sh fail\n```',
      '```run queue\nsh step.sh 3\n```',
      '```run\nsh step.sh now 1.2\n```',
    ].join('\n\n'));
    await call('/chat', { text: 'run these one after another', branch: 'main' });
    const view = await until(() => {
      const v = chat();
      const runs = v.messages.filter((x) => x.role === 'run');
      return v.status === 'idle' && runs.length === 4 && runs.every((m) => !m.checking) && v;
    });
    const [q1, q2, q3, now] = view.messages.filter((m) => m.role === 'run');
    assert.deepEqual([q1, q2, q3, now].map((m) => !!m.queue), [true, true, true, false], 'the card knows which Claude marked for the queue');
    assert.equal(q1.console, 'one');

    // The person adds the three to the queue, in order, and runs the quick check now.
    await call('/chat/run/approve', { branch: 'main', id: q1.id, queue: true });
    await call('/chat/run/approve', { branch: 'main', id: q2.id, queue: true });
    await call('/chat/run/approve', { branch: 'main', id: q3.id, queue: true });
    await call('/chat/run/approve', { branch: 'main', id: now.id });
    // A command of the person's own from the Console joins the same queue, after them.
    const fromConsole = await call('/console/jobs', { command: 'sh step.sh 4', branch: 'main', queue: true });
    assert.equal(fromConsole.job.status, 'queued');
    assert.equal(fromConsole.job.queue, true);
    assert.deepEqual(fromConsole.tab.runs, [fromConsole.job.id], 'it waits in a tab of its own');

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
    assert.match(told, /Waiting, 3 in line:\n {2}1\. `sh step\.sh fail` \(from the chat about `main`[^\n]*\n {2}2\. `sh step\.sh 3`[^\n]*\n {2}3\. `sh step\.sh 4` \(from Console tab 1/);
    assert.match(told, /`sh step\.sh 3`, added to the queue \d\d:\d\d: WAITING IN THE QUEUE \(2nd in line\)/, 'the chat\'s own jobs say their place');
    assert.match(told, /```run queue```/, 'and how to ask for it');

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
    fs.writeFileSync(path.join(dir, `reply-${Number(fs.readFileSync(path.join(dir, 'count'), 'utf8')) + 1}.txt`), 'Queued.\n\n```run queue\nsh step.sh restart\n```');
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

test('a command waiting in the queue moves to the Console keeping its place, and "In the Console" sends approved commands there', { skip: !posix && 'needs a POSIX shell', timeout: 90000 }, async () => {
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

    // Claude asks for five commands: three the person adds to the queue from the chat, one marked for the Console.
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), [
      'Lining them up.',
      '```run queue\nsh step.sh a\n```',
      '```run queue\nsh step.sh b\n```',
      '```run queue\nsh step.sh c\n```',
      '```run queue console\nsh step.sh d\n```',
      '```run\nsh step.sh e\n```',
      '```run queue console\nsh step.sh f\n```',
      '```run queue console\nsh step.sh g\n```',
    ].join('\n\n'));
    await call('/chat', { text: 'queue these', branch: 'main' });
    const view = await until(() => {
      const v = chat();
      const runs = v.messages.filter((x) => x.role === 'run');
      return v.status === 'idle' && runs.length === 7 && runs.every((m) => !m.checking) && v;
    });
    const [a, b, c, d, e, f, g] = view.messages.filter((m) => m.role === 'run');
    assert.equal(d.toConsole, true, 'the card knows Claude marked it for the Console (its tick box starts ticked)');
    assert.ok(!a.toConsole);
    for (const m of [a, b, c]) await call('/chat/run/approve', { branch: 'main', id: m.id, queue: true });
    assert.deepEqual(waitingOrder(), ['sh step.sh a', 'sh step.sh b', 'sh step.sh c']);

    // "Move to Console" on the middle one, while it waits.
    const before = job(b.id);
    const moved = await call('/console/move', { branch: 'main', id: b.id });
    assert.deepEqual(moved.tab.runs, [before.id], 'it gets a tab of its own, holding the same job');
    const after = jobs.get(before.id);
    assert.equal(after.status, 'queued', 'it still waits');
    assert.equal(after.queue, true, 'in the queue');
    assert.equal(after.queuedAt, before.queuedAt, 'with the same place in the line');
    assert.equal(after.tab, moved.tab.id);
    assert.deepEqual(waitingOrder(), ['sh step.sh a', 'sh step.sh b', 'sh step.sh c'], 'the line is unchanged');
    assert.equal(card(b.id).movedTo, moved.tab.id, 'the card becomes the one line pointing to the tab');
    assert.equal(card(b.id).tabN, moved.tab.n);
    assert.equal(card(b.id).status, 'queued');
    assert.ok(!project.chats.jobs.forChat(chat().id).some((j) => j.id === before.id), 'it is no longer shown as a card of the chat');
    // Moving it again gives the same tab.
    assert.equal((await call('/console/move', { branch: 'main', id: b.id })).tab.id, moved.tab.id);
    // A waiting tab can't be closed (as for one queued from the Console).
    assert.equal((await post(`/console/tabs/${moved.tab.id}/close`)).status, 400);

    // "In the Console" ticked on "Add to queue": it waits in a Console tab at once, at the end of the line.
    await call('/chat/run/approve', { branch: 'main', id: d.id, queue: true, inConsole: true });
    assert.equal(card(d.id).status, 'queued');
    assert.ok(card(d.id).movedTo, 'it went straight to a Console tab');
    assert.equal(job(d.id).tab, card(d.id).movedTo);
    assert.deepEqual(waitingOrder(), ['sh step.sh a', 'sh step.sh b', 'sh step.sh c', 'sh step.sh d']);

    // One sent to the Console's queue and then taken out: its line in the chat says so, not that it ran.
    await call('/chat/run/approve', { branch: 'main', id: f.id, queue: true, inConsole: true });
    assert.match(movedWords(card(f.id)), /^Waiting in the queue in the Console, tab /);
    await call(`/chat-jobs/${card(f.id).jobId}/unqueue`);
    assert.equal(card(f.id).status, 'stopped');
    assert.equal(movedWords(card(f.id)), `Taken out of the queue, Console tab ${card(f.id).tabN}`);

    // One whose turn comes while Claude is working on its branch can't start: its line says so, not that it ran.
    await call('/chat/run/approve', { branch: 'main', id: g.id, queue: true, inConsole: true });
    const { liveWork } = project.chats;
    project.chats.liveWork = async () => true;
    try {
      await project.chats.startQueued(card(g.id).jobId);
    } finally {
      project.chats.liveWork = liveWork;
    }
    assert.equal(card(g.id).status, 'failed');
    assert.match(job(g.id).error, /Claude was working on main/);
    assert.equal(movedWords(card(g.id)), `Couldn't run, Console tab ${card(g.id).tabN}`);

    // "In the Console" ticked on "Run now": it runs straight in a Console tab of its own.
    await call('/chat/run/approve', { branch: 'main', id: e.id, inConsole: true });
    await until(() => card(e.id)?.status !== 'approved' && card(e.id));
    assert.ok(card(e.id).movedTo, 'it runs in a Console tab');
    assert.equal(card(e.id).toConsole, true);
    assert.equal(job(e.id).tab, card(e.id).movedTo);
    assert.ok(!job(e.id).queue, 'run now: not part of the queue');

    // The queue goes on: the moved one runs from its tab in its turn, after a and before c.
    jobs.force(blocker.job.id);
    await ended(blocker.job.id);
    for (const m of [a, b, c, d]) assert.equal((await ended(m.id)).status, 'done');
    await ended(e.id);
    const queued = log().filter((l) => /^(start|end) [abcd]$/.test(l));
    assert.deepEqual(queued, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c', 'start d', 'end d'], 'in the same order as before the move');
    assert.match(jobs.tailText(before.id), /step b done/);
    assert.equal(card(b.id).status, 'done');
    assert.equal(card(b.id).movedTo, moved.tab.id, 'its card still points to the tab');
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    await new Promise((r) => (server ? server.close(r) : r()));
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
