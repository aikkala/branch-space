// Sending a task added to the wrong project by mistake to another open project. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { belongsIn, elsewhereRules, systemPrompt } from './jobs.js';
import { Tasks, canSendTask } from './tasks.js';
import { saveAttachment, attachmentPath } from './attachments.js';
import { canSendTask as pageCanSend, sendTargets, suggestedTarget } from '../web/src/taskActions.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

async function repoWithCommit(dir, message) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), message);
  await git(['add', 'a.txt'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', message], { cwd: dir });
}

test('only a task Claude has not started on, or one it skipped, can be sent (server and page agree)', () => {
  const cases = [
    [{ status: 'waiting' }, true],
    [{ status: 'skipped' }, true],
    [{ status: 'waiting', resumeFrom: 'feature/x' }, false],
    [{ status: 'building' }, false],
    [{ status: 'failed' }, false],
    [{ status: 'question' }, false],
    [{ status: 'done' }, false],
  ];
  for (const [task, want] of cases) {
    assert.equal(canSendTask(task), want, JSON.stringify(task));
    assert.equal(pageCanSend(task), want, `page: ${JSON.stringify(task)}`);
  }
});

test('Claude is told about the other open projects and may say a task is meant for one of them', () => {
  assert.deepEqual(elsewhereRules([]), []);
  const prompt = systemPrompt({ branch: 'feature/x', base: 'main', kind: 'task', otherProjects: ['website', 'mobile-app'] });
  assert.match(prompt, /other projects open in Branch Space: `website`, `mobile-app`/);
  assert.match(prompt, /OTHER-PROJECT:/);
  const plain = systemPrompt({ branch: 'feature/x', base: 'main', kind: 'task' });
  assert.doesNotMatch(plain, /OTHER-PROJECT:/, 'no other projects open: nothing said about them');
});

test('belongsIn reads the project Claude names, only when it is one of the open ones', () => {
  const names = ['website', 'Mobile App'];
  const said = (line) => `Looked around.\n\n${line}\nSKIPPED: This is about the website, not this library.`;
  assert.equal(belongsIn(said('OTHER-PROJECT: website'), names), 'website');
  assert.equal(belongsIn(said('**OTHER-PROJECT:** `Mobile App`.'), names), 'Mobile App');
  assert.equal(belongsIn(said('OTHER-PROJECT: mobile app'), names), 'Mobile App', 'case does not matter');
  assert.equal(belongsIn(said('OTHER-PROJECT: something-else'), names), null, 'not an open project');
  assert.equal(belongsIn('SKIPPED: too vague', names), null);
  assert.equal(belongsIn(said('OTHER-PROJECT: website'), []), null);
});

test('a skipped task keeps the project Claude says it is meant for; putting it back forgets that', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-send-tasks-'));
  try {
    const tasks = new Tasks(null, dir);
    const t = tasks.add({ prompt: 'Add a contact form to the website', base: 'main' });
    Object.assign(t, { status: 'building', branch: 'feature/contact' });
    tasks.jobEnded({ branch: 'feature/contact', status: 'skipped', skipReason: 'Meant for the website.', belongsIn: 'website' });
    assert.equal(t.status, 'skipped');
    assert.equal(t.belongsIn, 'website');
    assert.deepEqual(tasks.parcel(t.id), { title: t.title, prompt: t.prompt, attachments: [] });
    tasks.retry(t.id);
    assert.equal(t.belongsIn, null);
    // Started on and stopped by the usage limit: its work is on a branch here, so it stays.
    Object.assign(t, { status: 'waiting', resumeFrom: 'feature/contact' });
    assert.throws(() => tasks.parcel(t.id), /already started/);
    Object.assign(t, { status: 'building', resumeFrom: null });
    assert.throws(() => tasks.parcel(t.id), /Claude is working on this task/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page offers the other open projects, and the one Claude named first', () => {
  const projects = [{ id: 'here', name: 'library' }, { id: 'w', name: 'website' }, { id: 'a', name: 'app' }];
  const targets = sendTargets(projects, 'here');
  assert.deepEqual(targets.map((p) => p.id), ['a', 'w'], 'this project is left out; by name');
  assert.equal(suggestedTarget({ status: 'skipped', belongsIn: 'Website' }, targets)?.id, 'w');
  assert.equal(suggestedTarget({ status: 'skipped', belongsIn: 'closed-project' }, targets), null);
  assert.equal(suggestedTarget({ status: 'waiting', belongsIn: 'website' }, targets), null);
});

test('sending a task: it goes on the other project\'s list with its files, and comes off this one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-send-route-'));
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

    const file = saveAttachment(library.dataDir, { name: 'sketch.png', type: 'image/png', data: Buffer.from('picture') });
    const added = await call('/tasks', { prompt: 'Add a contact form to the website', base: 'main', attachments: [file] });
    assert.equal(added.status, 200);
    const id = added.data.task.id;

    const nowhere = await call('/tasks/send', { id, to: 'not-open' });
    assert.notEqual(nowhere.status, 200, 'a project that is not open is refused');
    assert.equal(library.tasks.tasks.length, 1, 'and the task stays');

    // The other project can't take it: the task is back, as it was.
    const realReceive = website.receiveTask;
    website.receiveTask = async () => { throw new Error('disk full'); };
    const failed = await call('/tasks/send', { id, to: website.id });
    website.receiveTask = realReceive;
    assert.notEqual(failed.status, 200);
    assert.equal(library.tasks.tasks.length, 1, 'a failed send puts the task back');
    assert.equal(library.tasks.tasks[0].id, id);
    assert.equal(library.tasks.tasks[0].status, 'waiting');

    // While the other project takes it, it is already off this list (autopilot can't start it here).
    let seenHere = null;
    website.receiveTask = async (...a) => { seenHere = library.tasks.tasks.length; return realReceive(...a); };
    const sent = await call('/tasks/send', { id, to: website.id });
    website.receiveTask = realReceive;
    assert.equal(seenHere, 0, 'off this list during the hand-over');
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    assert.equal(sent.data.sent.to.name, 'website');
    assert.equal(sent.data.tasks.tasks.length, 0, 'it came off this list');
    assert.equal(library.tasks.tasks.length, 0);

    const there = website.tasks.tasks;
    assert.equal(there.length, 1);
    assert.equal(there[0].prompt, 'Add a contact form to the website');
    assert.equal(there[0].status, 'waiting');
    assert.equal(there[0].base, 'main', 'starts from the other project\'s main line');
    assert.equal(there[0].sentFrom, 'library');
    assert.equal(there[0].attachments.length, 1);
    const copy = attachmentPath(website.dataDir, there[0].attachments[0]);
    assert.ok(copy, 'the attached file was copied to the other project');
    assert.equal(fs.readFileSync(copy, 'utf8'), 'picture');
  } finally {
    server?.close();
    for (const p of open.values()) p.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
