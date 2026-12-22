// Run with: npm test
// Files attached in a chat go along with every task Claude adds from it, also one sent to another open project.
// Claude is told so (and which files), and the person can untick a file on the task's card while the task waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { Repo } from './repo.js';
import { saveAttachment, attachmentPath } from './attachments.js';
import { Chats, chatFilesNote, duringBuildPrompt, matchCopies, taskHowTo, turnPrompt } from './chat.js';
import { taskFileChips } from '../web/src/taskFiles.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

async function repoWithCommit(dir, message) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), message);
  await git(['add', 'a.txt'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', message], { cwd: dir });
}

function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
printf '%s\\n' '{"type":"result","result":"Sure.","session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

async function settle(chats, branch) {
  let b, view;
  do [b, view] = await once(chats, 'chat');
  while (b !== branch || view.status === 'thinking');
  return view;
}

test('Claude is told that the chat\'s files go along with a task, and which ones', () => {
  assert.match(taskHowTo('main'), /Files attached anywhere in this chat go along with every task added from it \(also one sent to another project\)/);
  assert.equal(chatFilesNote([]), '');
  const note = chatFilesNote(['sketch.png', 'spec.pdf']);
  assert.match(note, /go along with any task you add from it, also one sent to another project: sketch\.png, spec\.pdf/);
  assert.match(note, /untick/);
  assert.ok(turnPrompt({ text: 'Add it', branch: 'main', chatFiles: ['sketch.png'] }).includes(chatFilesNote(['sketch.png'])));
  assert.ok(!turnPrompt({ text: 'Add it', branch: 'main' }).includes('Files attached in this chat'));
  assert.ok(duringBuildPrompt({ text: 'Add it', branch: 'b', live: {}, chatFiles: ['sketch.png'] }).includes(chatFilesNote(['sketch.png']).trim()));
});

test('each message of a chat with attachments names them all, earlier ones too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-task-files-'));
  try {
    const repoDir = path.join(dir, 'repo');
    await repoWithCommit(repoDir, 'first');
    const dataDir = path.join(dir, 'data');
    const chats = new Chats(new Repo(repoDir), dataDir, { bin: fakeClaude(dir), addTask: () => ({ id: '1' }) });
    const sketch = saveAttachment(dataDir, { name: 'sketch.png', type: 'image/png', data: Buffer.from('picture') });
    const spec = saveAttachment(dataDir, { name: 'spec.pdf', type: 'application/pdf', data: Buffer.from('pdf') });
    await chats.send('Look at this', 'main', { defaultBranch: 'main', attachments: [sketch] });
    await settle(chats, 'main');
    await chats.send('And this', 'main', { defaultBranch: 'main', attachments: [spec] });
    await settle(chats, 'main');
    const said = fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run').filter(Boolean);
    assert.match(said[0], /any task you add from it, also one sent to another project: sketch\.png\./);
    assert.match(said[1], /any task you add from it, also one sent to another project: sketch\.png, spec\.pdf\./);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('matchCopies pairs another project\'s copies with the chat\'s files, skipping ones that were gone', () => {
  const files = [{ id: 'a', name: 'x.png', size: 1 }, { id: 'b', name: 'gone.txt', size: 2 }, { id: 'c', name: 'y.pdf', size: 3 }];
  const copies = [{ id: 'A', name: 'x.png', size: 1 }, { id: 'C', name: 'y.pdf', size: 3 }];
  assert.deepEqual(matchCopies(files, copies), { a: copies[0], c: copies[1] });
  assert.deepEqual(matchCopies(files, []), {});
});

test('the task card ticks every file, unticks the ones taken off, and only offers it while the task waits', () => {
  const m = { attachments: [{ id: 'a', name: 'x.png' }, { id: 'b', name: 'y.pdf' }], filesOff: ['b'] };
  assert.deepEqual(taskFileChips(m, { waiting: true }).map((c) => [c.file.id, c.on, c.canChange]), [['a', true, true], ['b', false, true]]);
  const started = taskFileChips(m, { waiting: false });
  assert.ok(started.every((c) => !c.canChange));
  assert.match(started[0].title, /started/);
  const locked = taskFileChips({ ...m, filesLocked: 'This task is no longer on the task list' }, { waiting: true });
  assert.ok(locked.every((c) => !c.canChange && /no longer on the task list/.test(c.title)));
  assert.deepEqual(taskFileChips({}, { waiting: true }), []);
});

test('unticking a file takes it off the waiting task, on this list and on another project\'s, which keeps its own copy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-task-files-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const { openProject } = await import('./project.js');
  const open = new Map();
  const opts = (name) => ({
    dataDir: path.join(dir, `data-${name}`),
    log: { log() {}, error() {} },
    syncSeconds: 0,
    prCheckSeconds: 0,
    linkCheckSeconds: 0,
    downloadSeconds: 0,
    checkEvidenceAfterJobs: false,
    otherProjects: () => [...open.values()].map((p) => ({ id: p.id, name: p.name })),
    projectById: (id) => open.get(id) ?? null,
  });
  let server;
  try {
    await repoWithCommit(path.join(dir, 'library'), 'Library start');
    await repoWithCommit(path.join(dir, 'website'), 'Website start');
    const library = await openProject(path.join(dir, 'library'), opts('library'));
    const website = await openProject(path.join(dir, 'website'), opts('website'));
    open.set(library.id, library);
    open.set(website.id, website);

    const web = express();
    web.use(express.json());
    web.use('/api', library.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };

    // A chat with two files attached in it.
    const sketch = saveAttachment(library.dataDir, { name: 'sketch.png', type: 'image/png', data: Buffer.from('picture') });
    const spec = saveAttachment(library.dataDir, { name: 'spec.pdf', type: 'application/pdf', data: Buffer.from('pdf') });
    const chats = library.chats;
    chats.get('main').defaultBranch = 'main';
    chats.update('main', { messages: [{ role: 'user', text: 'Here are the files', branch: 'main', at: Date.now(), attachments: [sketch, spec] }] });
    const add = async (block) => {
      const m = await chats.taskMessage('main', block);
      chats.update('main', { messages: [...chats.get('main').messages, m] });
      return m;
    };

    // A task for this project: both files go along, and the card knows them.
    const here = await add({ title: 'Use the sketch', prompt: 'Build the page in the sketch' });
    assert.ok(!here.error, here.error);
    assert.deepEqual(here.attachments.map((a) => a.name), ['sketch.png', 'spec.pdf']);
    const task = () => library.tasks.tasks.find((t) => t.id === here.taskId);
    assert.deepEqual(task().attachments.map((a) => a.id), [sketch.id, spec.id]);

    // Unticking the spec takes it off the task; the card remembers it is off.
    let r = await call('/chat/task-file', { branch: 'main', taskId: here.taskId, fileId: spec.id, keep: false });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(task().attachments.map((a) => a.id), [sketch.id]);
    const card = (view) => view.messages.findLast((m) => m.role === 'task' && m.taskId === here.taskId && !m.project);
    assert.deepEqual(card(r.data.chat).filesOff, [spec.id]);
    assert.ok(attachmentPath(library.dataDir, spec), 'the file itself stays (other messages and tasks may use it)');

    // Ticking it again puts it back; unticking both leaves the task with none.
    r = await call('/chat/task-file', { branch: 'main', taskId: here.taskId, fileId: spec.id, keep: true });
    assert.equal(r.status, 200);
    assert.deepEqual(task().attachments.map((a) => a.id), [sketch.id, spec.id]);
    assert.equal(card(r.data.chat).filesOff, undefined);
    await call('/chat/task-file', { branch: 'main', taskId: here.taskId, fileId: spec.id, keep: false });
    await call('/chat/task-file', { branch: 'main', taskId: here.taskId, fileId: sketch.id, keep: false });
    assert.equal(task().attachments, undefined);

    // A file that isn't on the card is refused.
    r = await call('/chat/task-file', { branch: 'main', taskId: here.taskId, fileId: 'deadbeefdeadbeef', keep: false });
    assert.notEqual(r.status, 200);

    // A task sent to the website: it has its own copies, and unticking takes the website's copy off its task.
    const sent = await add({ title: 'Contact form', prompt: 'Add a contact form', project: 'website' });
    assert.ok(!sent.error, sent.error);
    assert.deepEqual(sent.project, { id: website.id, name: 'website' });
    assert.deepEqual(sent.attachments.map((a) => a.id), [sketch.id, spec.id], 'the card shows this chat\'s files');
    const there = () => website.tasks.tasks.find((t) => t.id === sent.taskId);
    const copies = there().attachments;
    assert.equal(copies.length, 2);
    assert.deepEqual(sent.copies, { [sketch.id]: copies[0], [spec.id]: copies[1] });
    r = await call('/chat/task-file', { branch: 'main', taskId: sent.taskId, project: website.id, fileId: sketch.id, keep: false });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(there().attachments.map((a) => a.id), [copies[1].id], 'only the website\'s copy of the spec is left');
    assert.ok(attachmentPath(website.dataDir, copies[0]), 'its copy is kept, so ticking again can put it back');
    assert.equal(library.tasks.tasks.find((t) => t.id === sent.taskId && t.title === 'Contact form'), undefined, 'nothing changed on this list');
    r = await call('/chat/task-file', { branch: 'main', taskId: sent.taskId, project: website.id, fileId: sketch.id, keep: true });
    assert.equal(r.status, 200);
    assert.deepEqual(there().attachments.map((a) => a.id).sort(), [copies[0].id, copies[1].id].sort());

    // Once Claude has started on a task, its files can't change: refused, and the card stops offering the ticks.
    there().status = 'building';
    r = await call('/chat/task-file', { branch: 'main', taskId: sent.taskId, project: website.id, fileId: spec.id, keep: false });
    assert.notEqual(r.status, 200);
    assert.match(r.data.error, /started on this task/);
    assert.equal(there().attachments.length, 2);
    const sentCard = chats.get('main').messages.findLast((m) => m.role === 'task' && m.project?.id === website.id);
    assert.match(sentCard.filesLocked, /started on this task/);
    task().status = 'building';
    r = await call('/chat/task-file', { branch: 'main', taskId: here.taskId, fileId: spec.id, keep: true });
    assert.notEqual(r.status, 200);
    assert.equal(task().attachments, undefined);
  } finally {
    server?.close();
    for (const p of open.values()) p.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
