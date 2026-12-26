// Run with: npm test
// Claude in the chat removing a task from the task list: a ```task-remove block gives a card, and the task goes only when
// the person presses its button; Undo puts it back as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Tasks, removeRefusal } from './tasks.js';
import { Chats, chatSystemPrompt, taskListNote, taskRemoveBlock, taskRemoveHowTo, takeTaskEdits, takeTaskRemovals, takeTasks, turnPrompt } from './chat.js';
import { splitReply } from './chatBlocks.js';
import { taskRemoveCard } from '../web/src/taskRemove.js';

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
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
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

/** A project with a task list and a chat that can remove from it; `reply` is what Claude says to the first message. */
async function setup(reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-taskremove-'));
  const repoDir = await makeRepo(dir);
  const tasks = new Tasks(null, path.join(dir, 'tasks'));
  const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
    bin: fakeClaude(dir),
    addTask: (t) => tasks.add(t),
    listTasks: () => tasks.tasks,
    editTask: (id, changes) => tasks.edit(id, changes),
    removeTask: (id) => tasks.removeKeeping(id),
    restoreTask: (undo) => tasks.putBack(undo),
  });
  fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify(reply));
  const ask = async (text = 'Drop those tasks') => {
    await chats.send(text, 'main');
    return settle(chats, 'main');
  };
  return { dir, tasks, chats, ask, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('task-remove blocks are read: a number, an optional reason, and nothing else is needed', () => {
  assert.deepEqual(taskRemoveBlock({ body: 'Task: 544\nWhy: folded into task 545' }), { id: '544', why: 'folded into task 545' });
  assert.deepEqual(taskRemoveBlock({ body: '**Task:** #12' }), { id: '12', why: '' });
  assert.deepEqual(taskRemoveBlock({ body: 'Why: no number\nTask: 7' }), { id: '7', why: 'no number' });
  // No number: left for the "couldn't read this block" card.
  assert.equal(taskRemoveBlock({ body: 'Why: no number' }), null);
  assert.equal(taskRemoveBlock({ body: 'Task: the dark mode one' }), null);
  assert.equal(taskRemoveBlock({ body: '' }), null);
  // A number that isn't on the list.
  assert.equal(taskRemoveBlock({ body: 'Task: 9' }, { known: new Set(['1', '2']) }), null);
  assert.deepEqual(taskRemoveBlock({ body: 'Task: 2' }, { known: new Set(['1', '2']) }), { id: '2', why: '' });

  const reply = 'I would drop it.\n```task-remove\nTask: 3\nWhy: folded into task 4\n```\nOK?\n```task-remove\nTask: 5\n```';
  const { text, removals } = takeTaskRemovals(reply);
  assert.equal(text, 'I would drop it.\n\nOK?');
  assert.deepEqual(removals, [{ id: '3', why: 'folded into task 4' }, { id: '5', why: '' }]);
  // Not taken for a task, a change, or the other way round.
  assert.deepEqual(takeTasks(reply).tasks, []);
  assert.deepEqual(takeTaskEdits(reply).edits, []);
  assert.deepEqual(takeTaskRemovals('```task-edit\nTask: 3\nTitle: New\n```').removals, []);
});

test('a task-remove block shown inside a longer outer fence is not acted on', () => {
  const shown = 'Here is how it looks:\n````markdown\n```task-remove\nTask: 3\nWhy: example\n```\n````\nThat is all.';
  const { text, removals } = takeTaskRemovals(shown, { known: new Set(['3']) });
  assert.deepEqual(removals, []);
  assert.equal(text, shown, 'the reply stays as written');
  // …also inside another action block of the same fence length, and inside an ordinary code block.
  assert.deepEqual(takeTaskRemovals('```task\nTitle: T\nQuote:\n```task-remove\nTask: 3\n```\n```').removals, []);
  assert.deepEqual(takeTaskRemovals('````task\nTitle: T\nQuote:\n```task-remove\nTask: 3\n```\n````').removals, []);
  assert.equal(splitReply(shown).filter((p) => typeof p !== 'string').length, 1, 'one block, the outer one');
});

test('Claude is told how to remove a task, with the same rules as changing one, and the example is readable', () => {
  const prompt = chatSystemPrompt({ branch: 'main', defaultBranch: 'main' });
  assert.match(prompt, /```task-remove\nTask: <its number>\nWhy: </);
  assert.match(prompt, /only when the person asks you to or clearly agrees/);
  assert.match(prompt, /Only tasks still waiting \(or saved drafts\) can be removed/);
  assert.match(prompt, /one block per task/);
  assert.match(prompt, /only when they press "Remove task"/);
  assert.match(prompt, /outer fence must be longer than any fence inside it/);
  assert.match(turnPrompt({ text: 'Hi', branch: 'b', fromBuild: true }), /```task-remove/);
  // The block the instructions show is the one the parser reads.
  const example = /```task-remove\n([\s\S]*?)\n```/.exec(taskRemoveHowTo())[1].replace('<its number>', '12');
  assert.deepEqual(taskRemoveBlock({ body: example }), { id: '12', why: '<one sentence on why it can go, for example "folded into task 544">' });
});

test('the task list Claude is told about says which tasks may be removed', () => {
  const note = taskListNote([
    { id: '1', title: 'Old', prompt: 'x', status: 'done' },
    { id: '2', title: 'Dark mode', prompt: 'Add it', status: 'waiting' },
    { id: '3', title: 'Half done', prompt: 'y', status: 'draft' },
  ]);
  assert.match(note, /Task 2: "Dark mode"/);
  assert.match(note, /remove them with a task-remove block/);
  assert.match(note, /Saved drafts[^\n]*remove[^\n]*:\n- Task 3: "Half done"/);
  assert.match(note, /can NOT be changed or removed:\n- Task 1: "Old" \(finished\)/);
});

test('which tasks can be removed: waiting ones and drafts only', () => {
  assert.equal(removeRefusal({ status: 'waiting' }), null);
  assert.equal(removeRefusal({ status: 'draft' }), null);
  for (const status of ['building', 'question', 'done', 'failed', 'skipped', 'suggested']) assert.ok(removeRefusal({ status }), status);
  assert.match(removeRefusal({ status: 'waiting', resumeFrom: 'feature/x' }), /already started/);
  assert.match(removeRefusal({ status: 'building' }), /Claude is building it/);
  assert.match(removeRefusal(undefined), /not on the task list/);
});

test('Tasks.removeKeeping and putBack bring a task back exactly as it was', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-taskremove-'));
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'First', base: 'main' });
    const b = list.add({ prompt: 'Add a dark mode', base: 'main', title: 'Dark mode', issue: [{ number: 20, url: 'https://github.com/o/r/issues/20', title: 'Dark' }, { number: 23 }] });
    const c = list.add({ prompt: 'Third, built on the second', base: 'main' });
    const d = list.add({ prompt: 'Fourth', base: 'main' });
    c.dependsOn = b.id;
    list.autopilot.only = [a.id, b.id, d.id];
    b.why = 'Small, so early';
    const before = structuredClone(b);
    const nextId = list.nextId;

    const { task, undo } = list.removeKeeping(b.id);
    assert.equal(task.id, '2');
    assert.deepEqual(list.tasks.map((t) => t.id), ['1', '3', '4']);
    assert.equal(c.dependsOn, null, 'Tasks.remove clears dependsOn');
    assert.deepEqual(list.autopilot.only, ['1', '4'], '…and autopilot\'s picked list');
    assert.equal(list.nextId, nextId, 'the number is not given to another task');
    JSON.stringify(undo); // plain data: it is kept in the chat

    const back = list.putBack(undo);
    assert.deepEqual(back, before, 'same number, description, linked issues, everything');
    assert.deepEqual(list.tasks.map((t) => t.id), ['1', '2', '3', '4'], 'same place');
    assert.equal(c.dependsOn, '2');
    assert.deepEqual(list.autopilot.only, ['1', '2', '4']);
    assert.equal(list.nextId, nextId);
    assert.throws(() => list.putBack(undo), /back on the list already/);

    // Not a task Claude has started.
    c.status = 'building';
    assert.throws(() => list.removeKeeping(c.id), /can't be removed: Claude is building it/);
    assert.ok(list.tasks.includes(c));
    // A saved draft can go.
    const draft = list.add({ prompt: 'Draft', base: 'main', draft: true });
    assert.equal(list.removeKeeping(draft.id).task.status, 'draft');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Undo does not take a task over another one that built on something else meanwhile', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-taskremove-'));
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'First', base: 'main' });
    const b = list.add({ prompt: 'Second', base: 'main' });
    const c = list.add({ prompt: 'Third', base: 'main' });
    b.dependsOn = a.id;
    const { undo } = list.removeKeeping(a.id);
    assert.equal(b.dependsOn, null);
    c.dependsOn = '3';
    b.dependsOn = c.id;
    list.putBack(undo);
    assert.equal(b.dependsOn, '3', 'still what it was set to meanwhile');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task-remove block gives a card; the task is removed only when the person presses the button, and Undo puts it back', async () => {
  const reply = [
    'Task 2 is covered by task 3, so I suggest removing it.',
    '```task-remove\nTask: 2\nWhy: folded into task 3\n```',
  ].join('\n');
  const t = await setup(reply);
  try {
    t.tasks.add({ title: 'Help page', prompt: 'Add a help page.', base: 'main' });
    const dark = t.tasks.add({ title: 'Dark mode', prompt: 'Add a dark mode.\nWith a moon icon.', base: 'main', issue: [{ number: 20, url: 'https://github.com/o/r/issues/20', title: 'Dark' }] });
    const third = t.tasks.add({ title: 'Themes', prompt: 'Add themes.', base: 'main' });
    third.dependsOn = dark.id;
    t.tasks.autopilot.only = ['1', '2', '3'];
    const before = structuredClone(dark);

    const view = await t.ask('Task 2 is a duplicate');
    // Claude was told it may remove it.
    assert.match(fs.readFileSync(path.join(t.dir, 'runs.log'), 'utf8'), /remove them with a task-remove block/);
    assert.deepEqual(view.messages.map((m) => m.role), ['user', 'claude', 'task-remove']);
    assert.equal(view.messages[1].text, 'Task 2 is covered by task 3, so I suggest removing it.');
    const card = view.messages[2];
    assert.deepEqual([card.status, card.taskId, card.title, card.why], ['asking', '2', 'Dark mode', 'folded into task 3']);
    assert.equal(card.prompt, 'Add a dark mode.\nWith a moon icon.');
    // Nothing is removed yet.
    assert.equal(t.tasks.tasks.length, 3);
    assert.equal(third.dependsOn, '2');
    assert.equal(t.chats.viewOf('main').messages[2].canUndo, undefined);

    // Pressing the button removes it, and only it.
    const after = await t.chats.approveTaskRemove('main', card.id);
    assert.equal(after.messages[2].status, 'removed');
    assert.equal(after.messages[2].canUndo, true);
    assert.equal(after.messages[2].undo, undefined, 'the page is not sent the saved copy');
    assert.deepEqual(t.tasks.tasks.map((x) => x.id), ['1', '3']);
    assert.equal(third.dependsOn, null);
    assert.deepEqual(t.tasks.autopilot.only, ['1', '3']);
    await assert.rejects(() => t.chats.approveTaskRemove('main', card.id), /already dealt with/);
    assert.throws(() => t.chats.declineTaskRemove('main', card.id), /already dealt with/);

    // Undo puts it back exactly as it was.
    const undone = await t.chats.undoTaskRemove('main', card.id);
    assert.equal(undone.messages[2].status, 'restored');
    assert.equal(undone.messages[2].canUndo, undefined);
    assert.deepEqual(t.tasks.tasks.map((x) => x.id), ['1', '2', '3']);
    assert.deepEqual(t.tasks.get('2'), before, 'same number, description and linked issues');
    assert.equal(third.dependsOn, '2');
    assert.deepEqual(t.tasks.autopilot.only, ['1', '2', '3']);
    await assert.rejects(() => t.chats.undoTaskRemove('main', card.id), /nothing to undo/);

    // The next message's task list shows Claude the task is there again.
    fs.writeFileSync(path.join(t.dir, 'reply.json'), JSON.stringify('Fine.'));
    await t.ask('Thanks');
    const sent = fs.readFileSync(path.join(t.dir, 'runs.log'), 'utf8');
    assert.equal(sent.split('Task 2: "Dark mode"').length - 1, 1, 'on the list at the first message');
    // (Put back exactly as it was, so the list is the one Claude was told then: one line says so, see taskListTurn.)
    assert.match(sent.split('=== run').at(-1), /Unchanged since an earlier message in this conversation[^)]*the task list/, 'the second says the list is as it was');
  } finally {
    t.done();
  }
});

test('a conversation told afresh says what happened to each card', () => {
  const card = (status) => ({ role: 'task-remove', status, taskId: '2', title: 'Dark mode', text: 'Asked to remove task 2 "Dark mode"', branch: 'main', at: 1 });
  const told = (status) => turnPrompt({ text: 'Next', branch: 'main', history: [{ role: 'user', text: 'Drop it', branch: 'main', at: 0 }, card(status)] });
  assert.match(told('asking'), /Asked to remove task 2 "Dark mode"; waiting for the person to press "Remove task"/);
  assert.match(told('declined'), /the person chose not to remove it/);
  assert.match(told('removed'), /the person approved it and the task was removed/);
  assert.match(told('restored'), /then the person put it back/);
});

test('saying no leaves the task alone', async () => {
  const t = await setup('```task-remove\nTask: 1\n```');
  try {
    t.tasks.add({ title: 'Help page', prompt: 'Add a help page.', base: 'main' });
    const view = await t.ask();
    const card = view.messages.find((m) => m.role === 'task-remove');
    assert.equal(card.status, 'asking');
    assert.equal(card.why, undefined);
    const after = t.chats.declineTaskRemove('main', card.id);
    assert.equal(after.messages.find((m) => m.role === 'task-remove').status, 'declined');
    assert.equal(t.tasks.tasks.length, 1);
    await assert.rejects(() => t.chats.approveTaskRemove('main', card.id), /already dealt with/);
    assert.deepEqual(taskRemoveCard({ status: 'declined', taskId: '1' }).buttons, []);
  } finally {
    t.done();
  }
});

test('a task that has been started, is building or is finished is not removed: the card says so', async () => {
  const blocks = ['1', '2', '3', '4', '5', '6'].map((n) => `\`\`\`task-remove\nTask: ${n}\n\`\`\``).join('\n');
  const t = await setup(`Dropping them all.\n${blocks}`);
  try {
    const states = ['building', 'done', 'question', 'failed', 'suggested', 'waiting'];
    for (const [i, status] of states.entries()) t.tasks.add({ title: `Task ${i + 1}`, prompt: `Do ${i + 1}`, base: 'main' }).status = status;
    t.tasks.get('6').resumeFrom = 'feature/limited'; // stopped by the usage limit: started already
    const view = await t.ask();
    const cards = view.messages.filter((m) => m.role === 'task-remove');
    assert.equal(cards.length, 6, 'one card each');
    assert.ok(cards.every((c) => c.status === 'refused'));
    assert.match(cards[0].reason, /^Claude is building it\.$/);
    assert.match(cards[1].reason, /finished/);
    assert.match(cards[5].reason, /already started/);
    assert.match(cards[0].text, /which can't be removed/);
    assert.equal(t.tasks.tasks.length, 6, 'nothing was removed');
    assert.deepEqual(taskRemoveCard(cards[0]).buttons, [], 'no button to press');
    await assert.rejects(() => t.chats.approveTaskRemove('main', cards[0].id), /already dealt with/);
    assert.equal(t.tasks.tasks.length, 6);
  } finally {
    t.done();
  }
});

test('a task that is started after the card was shown is not removed when the button is pressed', async () => {
  const t = await setup('```task-remove\nTask: 1\nWhy: duplicate\n```');
  try {
    const task = t.tasks.add({ title: 'Help page', prompt: 'Add a help page.', base: 'main' });
    const view = await t.ask();
    const card = view.messages.find((m) => m.role === 'task-remove');
    assert.equal(card.status, 'asking');
    task.status = 'building'; // autopilot started it meanwhile
    const after = await t.chats.approveTaskRemove('main', card.id);
    const m = after.messages.find((x) => x.role === 'task-remove');
    assert.equal(m.status, 'refused');
    assert.match(m.reason, /Claude is building it/);
    assert.equal(t.tasks.tasks.length, 1);
  } finally {
    t.done();
  }
});

test('a saved draft can be removed', async () => {
  const t = await setup('```task-remove\nTask: 1\n```');
  try {
    t.tasks.add({ title: 'Draft', prompt: 'Unfinished', base: 'main', draft: true });
    const view = await t.ask();
    const card = view.messages.find((m) => m.role === 'task-remove');
    assert.equal(card.status, 'asking');
    await t.chats.approveTaskRemove('main', card.id);
    assert.equal(t.tasks.tasks.length, 0);
    await t.chats.undoTaskRemove('main', card.id);
    assert.equal(t.tasks.get('1').status, 'draft');
  } finally {
    t.done();
  }
});

test('a block with no number or an unknown number shows the "couldn\'t read this block" card, and removes nothing', async () => {
  const t = await setup('```task-remove\nWhy: which one?\n```\n```task-remove\nTask: 9\n```');
  try {
    t.tasks.add({ title: 'Help page', prompt: 'Add a help page.', base: 'main' });
    const view = await t.ask();
    const cards = view.messages.filter((m) => m.role === 'unreadable');
    assert.equal(cards.length, 2);
    assert.ok(cards.every((c) => c.name === 'task-remove'));
    assert.equal(view.messages.filter((m) => m.role === 'task-remove').length, 0);
    assert.equal(t.tasks.tasks.length, 1);
  } finally {
    t.done();
  }
});

test('a task-remove block inside a longer outer fence in a reply gives no card', async () => {
  const t = await setup('This is the format:\n````markdown\n```task-remove\nTask: 1\n```\n````');
  try {
    t.tasks.add({ title: 'Help page', prompt: 'Add a help page.', base: 'main' });
    const view = await t.ask();
    assert.deepEqual(view.messages.map((m) => m.role), ['user', 'claude']);
    assert.match(view.messages[1].text, /```task-remove\nTask: 1/);
    assert.equal(t.tasks.tasks.length, 1);
  } finally {
    t.done();
  }
});

test('the card words: what the person sees in each state', () => {
  assert.deepEqual(taskRemoveCard({ status: 'asking', taskId: '7' }).buttons, ['remove', 'decline']);
  assert.match(taskRemoveCard({ status: 'asking', taskId: '7' }).label, /suggests removing task 7/);
  assert.deepEqual(taskRemoveCard({ status: 'removed', taskId: '7', canUndo: true }).buttons, ['undo']);
  assert.deepEqual(taskRemoveCard({ status: 'removed', taskId: '7' }).buttons, []);
  assert.deepEqual(taskRemoveCard({ status: 'restored', taskId: '7' }).buttons, []);
  assert.equal(taskRemoveCard({ status: 'refused', taskId: '7' }).tone, 'failed');
});
