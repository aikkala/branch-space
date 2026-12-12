// Run with: npm test
// A task added in one chat and built on its own branch: the quiet "open its chat" line under it, and the short handoff
// note the branch's chat starts with when it is still empty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Tasks } from './tasks.js';
import { Chats, duringBuildPrompt, handoffMessage, handoffNote, taskBlock, taskHowTo, turnPrompt } from './chat.js';
import { chatHistory, taskChatLink } from '../web/src/chatHistory.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  await git(['branch', 'feature/dark-mode'], { cwd: repoDir });
  await git(['branch', 'feature/other'], { cwd: repoDir });
  return repoDir;
}

/** A stand-in for the claude CLI: logs what it was sent (with its arguments) and replies with reply.json, or "ok". */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/reply.json" ]; then r=$(cat "${dir}/reply.json"); rm "${dir}/reply.json"; else r='"ok"'; fi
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

const runs = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run').filter(Boolean);

test('Claude may sum up what was talked about in a task block, and it stays out of the task', () => {
  assert.match(taskHowTo('main'), /"Discussed: <one or two plain sentences/);

  const head = taskBlock({ body: 'Title: Dark mode\nDiscussed: The person reads at night and the white page hurts.\nAdd a dark mode with a switch in Settings.' });
  assert.deepEqual(head, { title: 'Dark mode', prompt: 'Add a dark mode with a switch in Settings.', discussed: 'The person reads at night and the white page hurts.' });

  // Also as the last line, in bold, or in JSON.
  const last = taskBlock({ body: 'Title: Dark mode\nAdd a dark mode.\n\n**Discussed:** Night reading.' });
  assert.deepEqual(last, { title: 'Dark mode', prompt: 'Add a dark mode.', discussed: 'Night reading.' });
  assert.equal(taskBlock({ body: '{"title":"Dark mode","description":"Add it","discussed":"Night reading"}' }).discussed, 'Night reading');

  // Without one, nothing is kept; a task for another project doesn't keep it either.
  assert.deepEqual(taskBlock({ body: 'Title: Dark mode\nAdd a dark mode.' }), { title: 'Dark mode', prompt: 'Add a dark mode.' });
  assert.deepEqual(taskBlock({ body: 'Title: Fix it\nProject: bike-fit\nDiscussed: Why.\nFix the saddle maths.' }), { title: 'Fix it', prompt: 'Fix the saddle maths.', project: 'bike-fit' });
  // A very long summary is cut short.
  assert.ok(taskBlock({ body: `Title: T\nDiscussed: ${'word '.repeat(400)}\nDo it.` }).discussed.length < 610);
});

test('the handoff note gives the task and what was talked about, not the conversation', () => {
  assert.equal(handoffMessage('b', { title: '', prompt: '' }), null);
  const m = handoffMessage('feature/dark-mode', { from: 'main', fromName: 'the chat on the main line', taskId: 3, title: 'Dark mode', prompt: 'Add a dark mode.', discussed: 'Night reading.' });
  assert.equal(m.role, 'handoff');
  assert.equal(m.taskId, '3');
  assert.equal(m.text, 'Opened from the chat on the main line, where the task "Dark mode" was added. Night reading.');
  const note = handoffNote(m);
  assert.match(note, /opened this chat from the chat on the main line/);
  assert.match(note, /The task: "Dark mode"\nAdd a dark mode\./);
  assert.match(note, /What was talked about there: Night reading\./);
  assert.doesNotMatch(handoffNote({ ...m, discussed: undefined }), /talked about there/);

  // Claude is told it: in the conversation repeated to it, to a continued session that never saw it, and in the side chat.
  assert.match(turnPrompt({ text: 'Hi', branch: 'b', history: [m] }), /Branch Space: \(The person opened this chat/);
  assert.match(turnPrompt({ text: 'Hi', branch: 'b', fromBuild: true, handoff: [m] }), /\(The person opened this chat[\s\S]*Your work above is finished|Your work above is finished[\s\S]*\(The person opened this chat/);
  assert.match(duringBuildPrompt({ text: 'Hi', branch: 'b', live: {}, history: [{ role: 'handoff', text: note }] }), /Branch Space: \(The person opened this chat/);
});

test('the line under a task shows once its branch exists, and opens that branch\'s chat', () => {
  const branches = [{ name: 'main' }, { name: 'feature/dark-mode' }];
  const m = { role: 'task', taskId: '1', title: 'Dark mode', prompt: 'Add it' };
  const tasks = [{ id: '1', status: 'done', branch: 'feature/dark-mode' }];
  assert.deepEqual(taskChatLink(m, tasks, { branches, current: 'main' }), { branch: 'feature/dark-mode', lead: 'Built on its own branch —', link: 'open its chat' });
  assert.equal(taskChatLink(m, [{ ...tasks[0], status: 'building' }], { branches, current: 'main' }).lead, 'Being built on its own branch —');

  // Nothing yet (or any more) to offer.
  assert.equal(taskChatLink(m, [{ id: '1', status: 'waiting' }], { branches, current: 'main' }), null, 'no branch yet');
  assert.equal(taskChatLink(m, tasks, { branches: [{ name: 'main' }], current: 'main' }), null, 'its branch was removed');
  assert.equal(taskChatLink(m, tasks, { branches, current: 'feature/dark-mode' }), null, 'already in that chat');
  assert.equal(taskChatLink(m, [], { branches, current: 'main' }), null, 'no longer on the list');
  assert.equal(taskChatLink({ ...m, error: 'nope' }, tasks, { branches, current: 'main' }), null);
  assert.equal(taskChatLink({ ...m, project: { id: 'x', name: 'bike-fit' } }, tasks, { branches, current: 'main' }), null);
  assert.equal(taskChatLink({ role: 'claude', text: 'hi' }, tasks, { branches, current: 'main' }), null);

  // A chat that holds only the handoff note isn't counted as talk in "Earlier chats".
  const chats = { 'feature/dark-mode': { branch: 'feature/dark-mode', messages: [{ role: 'handoff', text: 'Opened from…', at: 5 }] } };
  assert.equal(chatHistory({ chats, branches, current: 'main' }).open[0].count, 0);
});

test('opening the branch\'s chat from the task starts an empty chat with the handoff note, and Claude hears it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-handoff-'));
  try {
    const repoDir = await makeRepo(dir);
    const tasks = new Tasks(null, path.join(dir, 'tasks'));
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
      bin: fakeClaude(dir),
      addTask: (t) => tasks.add(t),
      listTasks: () => tasks.tasks,
    });

    // In the main line's chat, Claude adds a task with a short summary of the talk.
    fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify('Added it.\n```task\nTitle: Dark mode\nDiscussed: The person reads at night and the white page hurts their eyes.\nAdd a dark mode with a switch in Settings.\n```'));
    await chats.send('Can we have a dark mode? I read at night.', 'main', { defaultBranch: 'main' });
    const main = await settle(chats, 'main');
    const said = main.messages.find((m) => m.role === 'task');
    assert.equal(said.discussed, 'The person reads at night and the white page hurts their eyes.');
    const task = tasks.tasks.find((t) => t.id === said.taskId);
    assert.equal(task.prompt, 'Add a dark mode with a switch in Settings.', 'the summary is not part of the task');

    // Claude built it on its own branch (and the description was changed on the list meanwhile).
    task.branch = 'feature/dark-mode';
    task.status = 'done';
    task.prompt = 'Add a dark mode with a switch in Settings, remembered in the browser.';

    // Not for a branch the task wasn't built on, nor without a task.
    assert.equal(chats.handoff('feature/other', { from: 'main', taskId: task.id, defaultBranch: 'main' }), false);
    assert.equal(chats.handoff('feature/dark-mode', { from: 'main', taskId: null, defaultBranch: 'main' }), false);
    assert.equal(chats.viewOf('feature/other').messages.length, 0);

    assert.equal(chats.handoff('feature/dark-mode', { from: 'main', taskId: task.id, defaultBranch: 'main' }), true);
    const [note] = chats.viewOf('feature/dark-mode').messages;
    assert.equal(chats.viewOf('feature/dark-mode').messages.length, 1);
    assert.equal(note.role, 'handoff');
    assert.equal(note.title, 'Dark mode');
    assert.equal(note.prompt, 'Add a dark mode with a switch in Settings, remembered in the browser.', 'the task as it is on the list now');
    assert.equal(note.discussed, 'The person reads at night and the white page hurts their eyes.');
    assert.equal(note.fromName, 'the chat on the main line');

    // Opening it again adds nothing: the chat already has a message.
    assert.equal(chats.handoff('feature/dark-mode', { from: 'main', taskId: task.id, defaultBranch: 'main' }), false);
    assert.equal(chats.viewOf('feature/dark-mode').messages.length, 1);

    // Claude in the branch's chat hears the note with the person's first message there.
    await chats.send('Does it work on the phone too?', 'feature/dark-mode', { defaultBranch: 'main' });
    const view = await settle(chats, 'feature/dark-mode');
    assert.deepEqual(view.messages.map((m) => m.role), ['handoff', 'user', 'claude']);
    const sent = runs(dir).at(-1);
    assert.match(sent, /Branch Space: \(The person opened this chat from the chat on the main line/);
    assert.match(sent, /remembered in the browser/);
    assert.match(sent, /What was talked about there: The person reads at night/);
    assert.doesNotMatch(sent, /Can we have a dark mode\?/, 'not the copied conversation');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a chat with messages already is only opened, and the builder\'s session is still continued after a handoff note', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-handoff-'));
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    const tasks = new Tasks(null, path.join(dir, 'tasks'));
    const task = tasks.add({ title: 'Dark mode', prompt: 'Add a dark mode.', base: 'main' });
    task.branch = 'feature/dark-mode';
    task.status = 'done';
    const chats = new Chats(new Repo(repoDir), dataDir, {
      bin: fakeClaude(dir),
      addTask: (t) => tasks.add(t),
      listTasks: () => tasks.tasks,
      buildSession: (b) => (b === 'feature/dark-mode' ? { sessionId: 'build-1', folder: path.join(dataDir, 'worktrees', 'dm') } : null),
    });

    // Already talked about: left as it is.
    await chats.send('Hello', 'feature/other', { defaultBranch: 'main' });
    await settle(chats, 'feature/other');
    const otherTask = tasks.add({ title: 'Other', prompt: 'Other work.', base: 'main' });
    otherTask.branch = 'feature/other';
    assert.equal(chats.handoff('feature/other', { from: 'main', taskId: otherTask.id, defaultBranch: 'main' }), false);
    assert.deepEqual(chats.viewOf('feature/other').messages.map((m) => m.role), ['user', 'claude']);

    // Empty: the note is added, and the first message still continues the session that built the branch, told the note.
    assert.equal(chats.handoff('feature/dark-mode', { from: 'main', taskId: task.id, defaultBranch: 'main' }), true);
    await chats.send('Try it out?', 'feature/dark-mode', { defaultBranch: 'main' });
    await settle(chats, 'feature/dark-mode');
    const sent = runs(dir).at(-1);
    assert.match(sent, /--resume build-1 --fork-session/);
    assert.match(sent, /\(The person opened this chat from the chat on the main line[\s\S]*The task: "Dark mode"\nAdd a dark mode\./);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
