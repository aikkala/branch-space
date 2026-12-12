// Run with: npm test
// The page's "open its chat" line under a task: POST /api/chat/handoff opens the task branch's chat, starting it with
// the handoff note only while it is empty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

test('the handoff route starts an empty branch chat with a note about the task, and leaves a used one alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-handoff-routes-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const { openProject } = await import('./project.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    fs.mkdirSync(app, { recursive: true });
    await git(['init', '-q', '-b', 'main'], { cwd: app });
    fs.writeFileSync(path.join(app, 'a.txt'), 'a\n');
    await git(['add', '-A'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: app });
    await git(['branch', 'feature/dark-mode'], { cwd: app });
    await git(['branch', 'feature/help'], { cwd: app });

    const dataDir = path.join(dir, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const tasks = [
      { id: '1', title: 'Dark mode', prompt: 'Add a dark mode.', base: 'main', status: 'done', branch: 'feature/dark-mode', createdAt: 1 },
      { id: '2', title: 'Help page', prompt: 'Add a help page.', base: 'main', status: 'done', branch: 'feature/help', createdAt: 2 },
    ];
    fs.writeFileSync(path.join(dataDir, 'tasks.json'), JSON.stringify({ tasks, nextId: 3 }));
    const taskMsg = (t, extra = {}) => ({ role: 'task', taskId: t.id, title: t.title, prompt: t.prompt, text: `Added the task "${t.title}" to the task list`, branch: 'main', at: 3, ...extra });
    fs.writeFileSync(path.join(dataDir, 'chats.json'), JSON.stringify({
      main: { branch: 'main', status: 'idle', messages: [
        { role: 'user', text: 'I read at night, can we have a dark mode?', at: 1 },
        { role: 'claude', text: 'Added it.', at: 2 },
        taskMsg(tasks[0], { discussed: 'The person reads at night.' }),
        taskMsg(tasks[1]),
      ] },
      'feature/help': { branch: 'feature/help', status: 'idle', messages: [{ role: 'user', text: 'Already here', at: 4 }, { role: 'claude', text: 'Hi', at: 5 }] },
    }));

    project = await openProject(app, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0 });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const call = async (url, body) => {
      const res = await fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };

    let r = await call('/chat/handoff', { branch: 'feature/dark-mode', from: 'main', taskId: '1' });
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.added, true);
    assert.equal(r.data.chat.messages.length, 1);
    const [note] = r.data.chat.messages;
    assert.equal(note.role, 'handoff');
    assert.equal(note.title, 'Dark mode');
    assert.equal(note.prompt, 'Add a dark mode.');
    assert.equal(note.discussed, 'The person reads at night.');
    assert.equal(note.fromName, 'the chat on the main line');
    assert.equal(note.text, 'Opened from the chat on the main line, where the task "Dark mode" was added. The person reads at night.');

    // Again: nothing more is added.
    r = await call('/chat/handoff', { branch: 'feature/dark-mode', from: 'main', taskId: '1' });
    assert.equal(r.data.added, false);
    assert.equal(r.data.chat.messages.length, 1);

    // A branch chat that already has messages is only opened.
    r = await call('/chat/handoff', { branch: 'feature/help', from: 'main', taskId: '2' });
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.added, false);
    assert.deepEqual(r.data.chat.messages.map((m) => m.role), ['user', 'claude']);

    // A branch that isn't there is refused.
    r = await call('/chat/handoff', { branch: 'feature/gone', from: 'main', taskId: '1' });
    assert.equal(r.status >= 400, true);
    assert.match(r.data.error, /no branch called/);
  } finally {
    server?.close();
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
