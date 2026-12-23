// Run with: npm test
// Claude in the chat changing a task already on the task list when the person asks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Tasks } from './tasks.js';
import { Chats, chatSystemPrompt, duringBuildPrompt, takeTaskEdits, takeTasks, taskEditHowTo, taskListNote, turnPrompt } from './chat.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  return repoDir;
}

/** A stand-in for the claude CLI: logs what it was sent to runs.log and replies with reply.json. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
r=$(cat "${dir}/reply.json")
printf '%s\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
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

test('Claude is told how to change a task, and only when the person asks', () => {
  const prompt = chatSystemPrompt({ branch: 'main', defaultBranch: 'main' });
  assert.match(prompt, /```task-edit\nTask: <its number>/);
  assert.match(prompt, /only when the person asks you to/);
  assert.match(prompt, /only tasks still waiting can be changed/);
  // A chat continuing the builder's session is reminded every message, like for adding tasks.
  assert.match(turnPrompt({ text: 'Hi', branch: 'b', fromBuild: true }), /```task-edit/);
});

test('each message tells Claude what is on the task list, and which tasks may be changed', () => {
  assert.equal(taskListNote([]), '');
  const list = [
    { id: '1', title: 'Old work', prompt: 'Done long ago', status: 'done' },
    { id: '2', title: 'Dark mode', prompt: 'Add a dark mode.\nWith a moon icon.', status: 'waiting' },
    { id: '3', title: 'Help page', prompt: 'Add help', status: 'building' },
    { id: '4', title: 'Limited', prompt: 'Stopped by the limit', status: 'waiting', resumeFrom: 'feature/limited' },
  ];
  const note = taskListNote(list);
  assert.match(note, /may change these[^\n]*\n- Task 2: "Dark mode"\n {2}Add a dark mode\.\n {2}With a moon icon\./);
  assert.match(note, /can NOT be changed or removed:\n- Task 1: "Old work" \(finished\)\n- Task 3: "Help page" \(Claude is building it\)\n- Task 4: "Limited" \(carrying on after a usage limit\)/);
  assert.doesNotMatch(note, /Done long ago/, 'only waiting tasks need their descriptions');
  assert.match(taskListNote([list[0]]), /No task is waiting/);

  const turn = turnPrompt({ text: 'Change task 2', branch: 'main', taskList: list });
  assert.match(turn, /task list right now/);
  assert.ok(turn.endsWith('Change task 2'));
  assert.doesNotMatch(turnPrompt({ text: 'Hi', branch: 'main' }), /task list right now/);
  assert.match(duringBuildPrompt({ text: 'Hi', branch: 'b', live: {}, taskList: list }), /Task 2: "Dark mode"/);
});

test('task-edit blocks are taken out of the reply, and are not taken for new tasks', () => {
  const reply = 'Changed it.\n```task-edit\nTask: 2\nTitle: Dark mode everywhere\nAdd a dark mode to every page.\n```\nAnything else?';
  const { text, edits } = takeTaskEdits(reply);
  assert.equal(text, 'Changed it.\n\nAnything else?');
  assert.deepEqual(edits, [{ id: '2', title: 'Dark mode everywhere', prompt: 'Add a dark mode to every page.' }]);
  assert.deepEqual(takeTasks(text).tasks, []);

  // Only a new title; "#" and bold are fine; no task number leaves the block for the person to see.
  assert.deepEqual(takeTaskEdits('```task-edit\n**Task:** #12\nTitle: Shorter\n```').edits, [{ id: '12', title: 'Shorter', prompt: '' }]);
  assert.deepEqual(takeTaskEdits('```task-edit\nTitle: Which?\nSomething\n```').edits, []);
  assert.deepEqual(takeTaskEdits('```task-edit\nTask: 3\n```').edits, []);
  // A new task block is left for takeTasks.
  assert.deepEqual(takeTaskEdits('```task\nTitle: New\nDo it\n```').edits, []);
});

test('Tasks.edit can change just the title, without planning the task in again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-taskedit-'));
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'Add a dark mode', base: 'main' });
    const b = list.add({ prompt: 'Add a help page', base: 'main' });
    list.plan.plannedIds = [a.id, b.id];
    a.why = 'Small, so first';
    list.edit(a.id, { title: '  Night colours ' });
    assert.equal(a.title, 'Night colours');
    assert.equal(a.prompt, 'Add a dark mode');
    assert.equal(a.why, 'Small, so first');
    assert.equal(list.needsPlan(), false);
    // A new description with a title keeps that title.
    list.edit(a.id, { prompt: 'Add a dark mode to every page', title: 'Night colours' });
    assert.equal(a.title, 'Night colours');
    assert.equal(a.prompt, 'Add a dark mode to every page');
    assert.equal(list.needsPlan(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('asked in the chat, Claude changes a waiting task on the list but not one already started', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-taskedit-'));
  try {
    const repoDir = await makeRepo(dir);
    const tasks = new Tasks(null, path.join(dir, 'tasks'));
    const waiting = tasks.add({ title: 'Dark mode', prompt: 'Add a dark mode.', base: 'main' });
    const started = tasks.add({ title: 'Help page', prompt: 'Add a help page.', base: 'main' });
    started.status = 'building';
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
      bin: fakeClaude(dir),
      addTask: (t) => tasks.add(t),
      listTasks: () => tasks.tasks,
      editTask: (id, changes) => tasks.edit(id, changes),
    });
    const reply = [
      'Done.',
      '```task-edit\nTask: 1\nTitle: Dark mode\nAdd a dark mode, with a switch in Settings.\n```',
      '```task-edit\nTask: 2\nTitle: Help\nSomething else.\n```',
      '```task-edit\nTask: 9\nTitle: Gone\nNope.\n```',
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify(reply));
    await chats.send('Make the dark mode task include a switch in Settings', 'main');
    const view = await settle(chats, 'main');

    // Claude was told about the list.
    const sent = fs.readFileSync(path.join(dir, 'runs.log'), 'utf8');
    assert.match(sent, /Task 1: "Dark mode"\n {2}Add a dark mode\./);
    assert.match(sent, /Task 2: "Help page" \(Claude is building it\)/);

    assert.equal(waiting.prompt, 'Add a dark mode, with a switch in Settings.');
    assert.equal(waiting.title, 'Dark mode');
    assert.equal(started.prompt, 'Add a help page.', 'a task Claude is building stays as it was');
    assert.equal(tasks.tasks.length, 2, 'no new task was added');

    assert.deepEqual(view.messages.map((m) => m.role), ['user', 'claude', 'task', 'task', 'task']);
    assert.equal(view.messages[1].text, 'Done.');
    const [ok, refused, missing] = view.messages.slice(2);
    assert.equal(ok.edited, true);
    assert.equal(ok.taskId, '1');
    assert.equal(ok.text, 'Changed the task "Dark mode" on the task list');
    assert.match(refused.error, /still waiting/);
    assert.match(refused.text, /Could not change the task "Help"/);
    assert.match(missing.error, /no such task/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task description cut at 2,000 characters says so, with the task and where its full text is', () => {
  const file = '/home/me/.branch-space/proj-1/tasks.json';
  const long = 'x'.repeat(2500);
  const note = taskListNote([{ id: '7', title: 'Long', status: 'waiting', prompt: long }, { id: '8', title: 'Short', status: 'waiting', prompt: 'brief text' }], { tasksFile: file });
  assert.match(note, new RegExp(`\\(cut at 2,000 characters: the full text is task 7 in ${file.replace(/[.]/g, '\\.')}`));
  assert.equal(note.match(/cut at/g).length, 1, 'only the long one is marked');
  assert.ok(!note.includes('x'.repeat(2001)));
  assert.match(note, /brief text\)?\n?$|brief text\n/);
  assert.ok(!/Task 8[\s\S]*cut at/.test(note));
  const exact = taskListNote([{ id: '9', title: 'Exact', status: 'waiting', prompt: 'y'.repeat(2000) }], { tasksFile: file });
  assert.ok(!exact.includes('cut at'), 'a description of exactly 2,000 characters is not cut');
});

test('the task-edit rules tell Claude to read a cut description in full before rewriting it', () => {
  assert.match(taskEditHowTo(), /cut[\s\S]*tasks\.json[\s\S]*keep everything in it that still holds/);
});
