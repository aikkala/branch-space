// Run with: npm test — pictures and files attached to a task or a chat message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import http from 'node:http';
import express from 'express';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, turnPrompt } from './chat.js';
import { Jobs } from './jobs.js';
import { Tasks } from './tasks.js';
import { openProject } from './project.js';
import {
  MAX_ATTACHMENTS, allAttachments, attachmentPath, attachmentsDir, attachmentsPrompt, cleanAttachments, findAttachment,
  safeFileName, saveAttachment,
} from './attachments.js';
import { checkFiles, formatSize, isImage, pastedName, MAX_ATTACHMENT_BYTES } from '../web/src/attachments.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-attach-'));
const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  await git(['config', 'user.name', 'T'], { cwd: repoDir });
  await git(['config', 'user.email', 't@example.com'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  return repoDir;
}

/** A stand-in for the claude CLI: records its arguments and input in runs.log, then replies "ok". */
function fakeClaude(dir, result = 'ok') {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
printf '%s\\n' '{"type":"result","result":${JSON.stringify(result)}}'
`,
    { mode: 0o755 },
  );
  return fake;
}
const runs = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run').filter(Boolean);

test('attached files are kept in the data folder under a safe name, and only real ones are accepted back', () => {
  const dir = tmp();
  try {
    const a = saveAttachment(dir, { name: '../../evil/Screen shot.png', type: 'image/png', data: Buffer.from('png!') });
    assert.equal(a.name, 'Screen shot.png');
    assert.equal(a.size, 4);
    const file = attachmentPath(dir, a);
    assert.equal(path.dirname(path.dirname(file)), attachmentsDir(dir));
    assert.equal(fs.readFileSync(file, 'utf8'), 'png!');
    assert.equal(findAttachment(dir, a.id).name, 'Screen shot.png');

    assert.throws(() => saveAttachment(dir, { name: 'x', data: Buffer.alloc(0) }), /empty/);
    assert.equal(safeFileName('..'), 'file');
    assert.equal(safeFileName('a:b?.txt'), 'a_b_.txt');

    // Made-up, missing or repeated records are dropped; the name on disk wins.
    const cleaned = cleanAttachments(dir, [{ ...a, name: 'other.png' }, a, { id: '../../etc' }, { id: '0123456789abcdef' }, null]);
    assert.deepEqual(cleaned, [{ id: a.id, name: 'Screen shot.png', size: 4, type: 'image/png' }]);
    assert.deepEqual(cleanAttachments(dir, 'nope'), []);
    const many = Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, i) => saveAttachment(dir, { name: `f${i}.txt`, data: Buffer.from('x') }));
    assert.throws(() => cleanAttachments(dir, many), /at most/);

    const note = attachmentsPrompt(dir, [a, { id: 'ffffffffffffffff', name: 'gone.txt' }]);
    assert.match(note, /Screen shot\.png: .*Screen shot\.png/);
    assert.match(note, /Read tool/);
    assert.doesNotMatch(note, /gone\.txt/, 'a file that is not there any more is not mentioned');
    assert.equal(attachmentsPrompt(dir, []), '');
    assert.deepEqual(allAttachments([a], null ?? [], [a, many[0]]).map((x) => x.id), [a.id, many[0].id]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page checks files before attaching them and names pasted pictures', () => {
  const { ok, problems } = checkFiles([
    { name: 'a.png', size: 10 },
    { name: 'empty.txt', size: 0 },
    { name: 'huge.mov', size: MAX_ATTACHMENT_BYTES + 1 },
    { name: 'b.png', size: 10 },
  ], MAX_ATTACHMENTS - 1);
  assert.deepEqual(ok.map((f) => f.name), ['a.png']);
  assert.equal(problems.length, 3);
  assert.match(problems[2], /b\.png was left out/);
  assert.equal(formatSize(500), '500 bytes');
  assert.equal(formatSize(2048), '2 KB');
  assert.equal(formatSize(3.5 * 1024 * 1024), '3.5 MB');
  assert.ok(isImage({ type: 'image/png' }));
  assert.ok(isImage({ name: 'x.JPG' }));
  assert.ok(!isImage({ name: 'x.pdf', type: 'application/pdf' }));
  assert.equal(pastedName({ name: 'image.png', type: 'image/png' }, new Date(2026, 10, 26, 9, 5, 7)), 'pasted-2026-11-26-090507.png');
  assert.equal(pastedName({ name: 'design.jpg', type: 'image/jpeg' }), 'design.jpg');
});

test('a chat message can carry files: Claude is told where they are and may read their folder', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    const added = [];
    const chats = new Chats(new Repo(repoDir), dataDir, {
      bin: fakeClaude(dir, 'Nice picture.\n\n```task\nTitle: Use the new logo\nPut the attached logo in the header.\n```'),
      addTask: (t) => {
        added.push(t);
        return { id: '1', ...t };
      },
    });
    const logo = saveAttachment(dataDir, { name: 'logo.png', type: 'image/png', data: Buffer.from('png') });
    await assert.rejects(chats.send('', 'main'), /Type a message/);
    await chats.send('', 'main', { defaultBranch: 'main', attachments: [logo] });
    let view;
    do [, view] = await once(chats, 'chat');
    while (view.status === 'thinking');
    assert.equal(view.error, null);
    assert.deepEqual(view.messages[0].attachments, [logo]);
    const [run] = runs(dir);
    assert.match(run, new RegExp(`--add-dir ${attachmentsDir(dataDir).replace(/[/\\]/g, '.')}`));
    assert.match(run, /logo\.png: \S+logo\.png/);
    assert.match(run, /See the attached files/, 'a message with only files still asks Claude something');
    // A task Claude adds from the chat takes the conversation's files along.
    assert.deepEqual(added[0].attachments, [logo]);

    // Repeated conversations mention earlier files by name.
    assert.match(turnPrompt({ text: 'And?', branch: 'main', history: [{ role: 'user', text: 'Look', attachments: [logo] }] }), /Person: Look \(attached: logo\.png\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task\'s files go with it to the Claude that builds it', async () => {
  const dir = tmp();
  const before = process.env.CLAUDE_BIN;
  try {
    process.env.CLAUDE_BIN = fakeClaude(dir, 'All done');
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    const shot = saveAttachment(dataDir, { name: 'bug.png', type: 'image/png', data: Buffer.from('png') });

    // The task list keeps them and hands them to the job.
    const list = new Tasks(null, path.join(dir, 'tasks'));
    const task = list.add({ prompt: 'Fix what the screenshot shows', base: 'main', attachments: [shot] });
    assert.deepEqual(task.attachments, [shot]);
    assert.equal(list.add({ prompt: 'No files', base: 'main' }).attachments, undefined);
    const started = [];
    await list.start(task.id, { startJob: async (j) => started.push(j), taken: [] });
    assert.deepEqual(started[0].attachments, [shot]);

    const jobs = new Jobs(new Repo(repoDir), dataDir);
    const job = await jobs.start({ branch: 'feature/fix', base: 'main', prompt: 'Fix what the screenshot shows', attachments: [shot] });
    assert.deepEqual(job.attachments, [shot]);
    await new Promise((resolve) => {
      const on = (j) => j.branch === 'feature/fix' && j.status !== 'running' && (jobs.off('job', on), resolve());
      jobs.on('job', on);
    });
    const [run] = runs(dir);
    assert.match(run, /--add-dir \S+attachments/);
    assert.match(run, /attached these files to the task[\s\S]*bug\.png: \S+bug\.png/);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page sends a file, gets its record back, and can show it again; a task keeps it', async () => {
  const dir = tmp();
  let server;
  let project;
  try {
    const repoDir = await makeRepo(dir);
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0, downloadSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api`;

    // Even a file that looks like JSON is taken as it is.
    const up = await fetch(`${base}/attachments?name=${encodeURIComponent('notes.json')}&type=application/json`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: '{"a":1}',
    });
    const { attachment } = await up.json();
    assert.equal(up.status, 200);
    assert.deepEqual({ name: attachment.name, size: attachment.size, type: attachment.type }, { name: 'notes.json', size: 7, type: 'application/json' });

    const back = await fetch(`${base}/attachments/${attachment.id}`);
    assert.equal(back.status, 200);
    assert.equal(await back.text(), '{"a":1}');
    assert.equal(back.headers.get('content-security-policy'), 'sandbox');
    assert.equal((await fetch(`${base}/attachments/nothere`)).status, 404);

    const res = await fetch(`${base}/tasks`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Use these notes', base: 'main', attachments: [attachment, { id: 'made-up' }] }),
    });
    const { task } = await res.json();
    assert.deepEqual(task.attachments.map((a) => a.id), [attachment.id]);
  } finally {
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('editing a waiting task can add and take off its attached files; only real ones are kept', async () => {
  const dir = tmp();
  let server;
  let project;
  try {
    const repoDir = await makeRepo(dir);
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0, downloadSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const post = async (url, body) => {
      const res = await fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      assert.equal(res.status, 200, json.error);
      return json;
    };
    const upload = async (name) => {
      const res = await fetch(`${base}/attachments?name=${encodeURIComponent(name)}&type=text/plain`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: `contents of ${name}`,
      });
      return (await res.json()).attachment;
    };
    const one = await upload('one.txt');
    const two = await upload('two.txt');

    const { task } = await post('/tasks', { prompt: 'Use these notes', base: 'main', draft: true, attachments: [one] });
    assert.equal(task.status, 'draft');
    const files = async () => (await post('/tasks/edit', { id: task.id })).tasks.tasks.find((t) => t.id === task.id).attachments;
    // An edit that leaves `attachments` out keeps them.
    assert.deepEqual((await files()).map((a) => a.id), [one.id]);

    // Add one and keep the other; a made-up record is left out.
    let { tasks } = await post('/tasks/edit', { id: task.id, attachments: [one, two, { id: '0123456789abcdef', name: 'x' }] });
    assert.deepEqual(tasks.tasks.find((t) => t.id === task.id).attachments.map((a) => [a.id, a.name]), [[one.id, 'one.txt'], [two.id, 'two.txt']]);

    // Take the first off.
    ({ tasks } = await post('/tasks/edit', { id: task.id, attachments: [two] }));
    assert.deepEqual(tasks.tasks.find((t) => t.id === task.id).attachments.map((a) => a.id), [two.id]);

    // Take them all off, with a new description in the same edit.
    ({ tasks } = await post('/tasks/edit', { id: task.id, prompt: 'Use no notes', attachments: [] }));
    const edited = tasks.tasks.find((t) => t.id === task.id);
    assert.equal(edited.prompt, 'Use no notes');
    assert.equal(edited.attachments, undefined);
  } finally {
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task whose files changed is planned in again', () => {
  const dir = tmp();
  try {
    const tasks = new Tasks({ defaultBranch: 'main' }, dir);
    const task = tasks.add({ prompt: 'Look at the picture', base: 'main', attachments: [{ id: 'aaaaaaaaaaaaaaaa', name: 'a.png', size: 1, type: 'image/png' }] });
    tasks.plan.plannedIds = [task.id];
    task.why = 'first because it is small';
    // The same files again: nothing changes.
    tasks.edit(task.id, { attachments: [{ id: 'aaaaaaaaaaaaaaaa', name: 'a.png', size: 1, type: 'image/png' }] });
    assert.deepEqual(tasks.plan.plannedIds, [task.id]);
    tasks.edit(task.id, { attachments: [] });
    assert.equal(tasks.get(task.id).attachments, undefined);
    assert.deepEqual(tasks.plan.plannedIds, []);
    assert.equal(tasks.get(task.id).why, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
