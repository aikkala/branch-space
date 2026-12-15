// Temporary slots of the project's queue (see server/runQueue.js), through the app's own routes as in
// queueRoutes.test.js: "+ New slot" on a job's card adds it to a new slot after the last one, which starts it right
// away; other jobs can be added behind it or moved into it; Claude can't make one (its suggestion of a slot that isn't
// there is not followed) but is told which slots are temporary; pausing the queue holds them too; one goes away once it
// is empty; and one with jobs waiting in it survives a restart. Run with: npm test
import { test } from 'node:test';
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

test('temporary slots: "+ New slot" makes one after the last slot, used like any other, held by a pause, gone once empty, kept across a restart while jobs wait', { skip: !posix && 'needs a POSIX shell', timeout: 90000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-temp-slots-')));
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
    const slotsNow = () => project.chats.slotsNow();
    const approve = (id, body = {}) => post('/chat/run/approve', { branch: 'main', id, queue: true, ...body });

    // Two usual slots.
    assert.deepEqual(await call('/job-slots', { slots: 2 }), { slots: 2 });
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), [
      'Two trainings, then more.',
      '```job name="train-a"\nsh step.sh A 120\n```',
      '```job name="train-b"\nsh step.sh B 120\n```',
      '```job name="extra"\nsh step.sh C 120\n```',
      '```job name="behind"\nsh step.sh D 0.2\n```',
      'This one can run beside them, so slot 3.',
      '```job name="eager" slot="3"\nsh step.sh E 0.2\n```',
      '```job name="later"\nsh step.sh F 0.2\n```',
    ].join('\n\n'));
    await call('/chat', { text: 'run them all', branch: 'main' });
    const view = await until(() => {
      const v = chat();
      const runs = v.messages.filter((x) => x.role === 'run');
      return v.status === 'idle' && runs.length === 6 && runs.every((m) => !m.checking) && v;
    });
    const [a, b, c, d, e, f] = view.messages.filter((m) => m.role === 'run');
    await call('/chat/run/approve', { branch: 'main', id: a.id, queue: true, slot: 1 });
    await call('/chat/run/approve', { branch: 'main', id: b.id, queue: true, slot: 2 });
    await until(() => job(a.id).status === 'running' && job(b.id).status === 'running');
    assert.equal(slotsNow(), 2);

    // Claude can't make a slot: its slot="3" (no such slot) is not followed; the job goes to the usual default.
    assert.equal(e.slotAsked, 3);
    // Nor can a slot that isn't there be picked by hand: that is said plainly, nothing is added.
    const gone = await approve(e.id, { slot: 3 });
    assert.equal(gone.status, 400);
    assert.match(gone.data.error, /There is no slot 3 any more \(a temporary slot goes away once it is empty\)\. There are 2 slots now/);
    assert.equal(card(e.id).status, 'asking');
    await call('/chat/run/approve', { branch: 'main', id: e.id, queue: true });
    assert.equal(job(e.id).slot, 1, 'not slot 3: Claude only suggests, and there is no slot 3');
    assert.equal(slotsNow(), 2, 'no slot was added');
    await call(`/chat-jobs/${job(e.id).id}/unqueue`);

    // "+ New slot": slot 3, a temporary one, and the job starts right away beside the two trainings.
    await call('/chat/run/approve', { branch: 'main', id: c.id, queue: true, slot: 'new' });
    assert.equal(job(c.id).slot, 3);
    assert.equal(card(c.id).queueSlot, 3, 'its card knows its slot');
    await until(() => job(c.id).status === 'running');
    assert.equal(slotsNow(), 3);
    assert.equal(project.chats.slotCount, 2, 'the setting stays as it was');
    assert.deepEqual(await get('/job-slots'), { slots: 2 });

    // Another job can be added behind it: it waits in slot 3 for the one running there.
    await call('/chat/run/approve', { branch: 'main', id: d.id, queue: true, slot: 3 });
    assert.equal(job(d.id).slot, 3);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(job(d.id).status, 'queued');

    // Moving a waiting job: into any slot there is now, temporary ones too; never into one that isn't there.
    assert.match((await post(`/chat-jobs/${job(d.id).id}/slot`, { slot: 4 })).data.error, /There is no slot 4: the project has 3 slots/);
    assert.equal((await call(`/chat-jobs/${job(d.id).id}/slot`, { slot: 2 })).job.slot, 2);
    assert.equal((await call(`/chat-jobs/${job(d.id).id}/slot`, { slot: 3 })).job.slot, 3, 'and back into the temporary slot');
    // Claude's request to move one is checked against the slots there are now, temporary ones too.
    assert.equal(project.chats.actionOptions({}).slots, 3);

    // Pausing the queue holds temporary slots too: a job in a new slot 4 waits until the queue is resumed.
    await call('/queue-paused', { paused: true });
    await call('/chat/run/approve', { branch: 'main', id: f.id, queue: true, slot: 'new' });
    assert.equal(job(f.id).slot, 4);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(job(f.id).status, 'queued', 'paused: it waits, even in its own new slot');
    assert.equal(slotsNow(), 4, 'it waits there, so slot 4 is there');

    // Claude is told slots 3 and 4 are temporary, and that only the person adds a slot. (Its new message comes after the
    // cards were dealt with: a new message sets aside the cards still waiting.)
    await call('/chat', { text: 'how are the slots?', branch: 'main' });
    await until(() => chat().status === 'idle');
    const told = runsLog().at(-1);
    assert.match(told, /The project's job slots \(4 lines that run side by side/);
    assert.match(told, /- Slot 3 \(temporary\):\n {2}Running now: `sh step\.sh C 120`[^\n]*\n {2}1st waiting: `sh step\.sh D 0\.2`/);
    assert.match(told, /Only the person can add a slot, when approving a job: you cannot, so only ever name a slot listed here\./);
    assert.match(told, /- Slot 4 \(temporary\):\n {2}Nothing runs in it right now\.\n {2}1st waiting: `sh step\.sh F 0\.2`/);
    assert.match(told, /WAITING IN THE QUEUE \(slot 3, 1st waiting\)/);

    // The waiting ones survive a restart, and so do their temporary slots.
    for (const id of [a.id, b.id, c.id]) jobs().stop(job(id).id);
    for (const id of [a.id, b.id, c.id]) await ended(id);
    assert.equal(slotsNow(), 4, 'slot 3 is empty now but slot 4 above it is not: neither goes, nothing is renumbered');
    assert.equal(job(d.id).status, 'queued');
    const dId = job(d.id).id;
    const fId = job(f.id).id;
    project.close();
    project = await open();
    project.chats.bin = fakeClaude(dir);
    assert.deepEqual([jobs().get(dId).status, jobs().get(dId).slot], ['queued', 3]);
    assert.deepEqual([jobs().get(fId).status, jobs().get(fId).slot], ['queued', 4]);
    assert.equal(slotsNow(), 4);
    assert.equal(project.chats.slotCount, 2);

    // Resumed: each starts in its own slot, and once nothing runs or waits in them the temporary slots go away.
    await call('/queue-paused', { paused: false });
    await until(() => ['done', 'failed'].includes(jobs().get(dId).status) && ['done', 'failed'].includes(jobs().get(fId).status));
    assert.deepEqual([jobs().get(dId).status, jobs().get(fId).status], ['done', 'done']);
    assert.equal(slotsNow(), 2, 'back to the usual two slots');
    // So the next "+ New slot" is slot 3 again.
    assert.equal(project.chats.newSlot(), 3);
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    await new Promise((r) => (server ? server.close(r) : r()));
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
