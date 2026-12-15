// "+ New slot" in the Console's slot picker for "Add to queue" (see web/src/Slots.jsx, SlotPicker): when it is offered,
// and that a job the person types in the Console goes into a new temporary slot, starting at once beside what runs in
// the usual slot, as on a job's card in the chat. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { newSlotOffer } from '../web/src/runQueue.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const posix = process.platform !== 'win32';

test('the Console offers "+ New slot" with several slots, or with one that is busy, and not when there is nothing to wait for', () => {
  assert.equal(newSlotOffer([], 1), null, 'one idle slot: a new slot would do the same');
  assert.equal(newSlotOffer([], 2), 3, 'with several slots it is always offered, numbered after the last');
  const running = { id: 'a', status: 'running', queue: true, slot: 1, queuedAt: 1 };
  assert.equal(newSlotOffer([running], 1), 2, 'one busy slot: offered');
  const waiting = { id: 'b', status: 'queued', slot: 1, queuedAt: 2 };
  assert.equal(newSlotOffer([waiting], 1), 2);
  const many = Array.from({ length: 16 }, (_, i) => ({ id: `j${i}`, status: 'running', queue: true, slot: i + 1, queuedAt: i }));
  assert.equal(newSlotOffer(many, 1), null, 'not when there are the most slots there can be');
});

test('a job added to the queue from the Console with slot "new" goes into a new temporary slot and starts at once', { skip: !posix && 'needs a POSIX shell', timeout: 60000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-new-slot-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'long.sh'), 'sleep 30\n');
    fs.writeFileSync(path.join(repoDir, 'short.sh'), 'sleep 3\necho short done\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    Object.assign(process.env, { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' });
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', (req, res, next) => project.router(req, res, next));
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const post = async (u, body = {}) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${u}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };
    const jobs = () => project.chats.jobs;
    const until = async (check, ms = 20000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const v = await check();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error('timed out');
    };

    const first = await post('/console/jobs', { command: 'sh long.sh', branch: 'main', queue: true });
    assert.equal(first.status, 200, first.data.error);
    await until(() => jobs().list().some((j) => j.status === 'running'));
    assert.equal(project.chats.slotsNow(), 1);

    // One busy slot: a second job added to a new slot starts beside it instead of waiting.
    const second = await post('/console/jobs', { command: 'sh short.sh', branch: 'main', queue: true, slot: 'new' });
    assert.equal(second.status, 200, second.data.error);
    const j = await until(() => jobs().list().find((x) => x.command === 'sh short.sh' && ['running', 'done'].includes(x.status)));
    assert.equal(j.slot, 2, 'in the new slot 2');
    assert.equal(project.chats.slotsNow(), 2);
    await until(() => jobs().list().find((x) => x.command === 'sh short.sh')?.status === 'done');
    // Empty again: the temporary slot goes away.
    assert.equal(project.chats.slotsNow(), 1);
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    await new Promise((r) => (server ? server.close(r) : r()));
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
