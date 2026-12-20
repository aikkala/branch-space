// Run with: npm test
// A task Claude adds from a chat may be built right on the chat's own branch ("Branch: this" in the task block),
// instead of on a new branch made from it: only that branch, never the main line or a branch merged into it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Tasks } from './tasks.js';
import { Chats, branchLineHowTo, meansThisBranch, takeTasks, taskBlock, taskHowTo, taskListNote } from './chat.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-branch-'));

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  await git(['branch', 'feature/x'], { cwd: repoDir });
  return repoDir;
}

test('Claude in the chat is told when to add "Branch: this", and to give the reason in "Discussed:"', () => {
  const how = taskHowTo('feature/x');
  assert.ok(how.includes(branchLineHowTo('feature/x')));
  assert.match(how, /add a line "Branch: this" straight after the Title line/);
  assert.match(how, /direct follow-up to the unmerged work on\s+`feature\/x`/);
  assert.match(how, /Give the reason in the "Discussed:" line/);
  assert.match(how, /not the main line or a branch already merged into it/);
});

test('the "Branch:" line of a task block is read and kept out of the description', () => {
  const block = taskBlock({ body: 'Title: Fix the new button\nBranch: this\nDiscussed: A follow-up to the button just built here.\nMake the button keep its colour on hover.' });
  assert.deepEqual(block, { title: 'Fix the new button', prompt: 'Make the button keep its colour on hover.', discussed: 'A follow-up to the button just built here.', branch: 'this' });
  assert.equal(taskBlock({ body: '{"title": "A", "description": "Do A", "branch": "this"}' }).branch, 'this');
  assert.equal(taskBlock({ body: 'Title: A\nDo A' }).branch, undefined, 'no line: a new branch as usual');
  assert.equal(takeTasks('```task\nTitle: A\n**Branch:** this\nDo A\n```').tasks[0].branch, 'this');

  assert.ok(meansThisBranch('this', 'feature/x'));
  assert.ok(meansThisBranch('This branch', 'feature/x'));
  assert.ok(meansThisBranch('`feature/x`', 'feature/x'), 'the branch\'s own name means the same');
  assert.ok(!meansThisBranch('feature/other', 'feature/x'), 'another branch is never used');
});

test('in the chat, "Branch: this" builds the task right on the chat\'s branch, and is ignored (saying so) on the main line', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const tasks = new Tasks(null, path.join(dir, 'tasks'));
    const refusal = async (branch) => (branch === 'main' ? 'main is the main line, and Claude doesn\'t work on it directly' : null);
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: 'false', addTask: (t) => tasks.add(t), onBaseRefusal: refusal });

    const on = await chats.taskMessage('feature/x', { title: 'Fix it', prompt: 'Fix the button', branch: 'this', discussed: 'A follow-up to the button built here.' });
    assert.equal(on.error, undefined);
    assert.equal(on.onBase, true);
    assert.equal(on.base, 'feature/x');
    assert.match(on.text, /to be built right on feature\/x/);
    const task = tasks.get(on.taskId);
    assert.equal(task.onBase, true);
    assert.equal(task.base, 'feature/x');
    assert.match(taskListNote(tasks.tasks), /"Fix it" \(continues feature\/x\)/, 'the task list Claude is told about says so');

    const main = await chats.taskMessage('main', { title: 'On main', prompt: 'Do it on main', branch: 'this' });
    assert.equal(main.onBase, undefined);
    assert.match(main.onBaseIgnored, /main is the main line/);
    assert.equal(tasks.get(main.taskId).onBase, undefined, 'built on a new branch from main as usual');

    const other = await chats.taskMessage('feature/x', { title: 'Elsewhere', prompt: 'Do it there', branch: 'feature/other' });
    assert.match(other.onBaseIgnored, /only this chat's own branch \(feature\/x\) can be continued/);
    assert.equal(tasks.get(other.taskId).onBase, undefined);

    const plain = await chats.taskMessage('feature/x', { title: 'Plain', prompt: 'Do it' });
    assert.equal(plain.onBase, undefined);
    assert.equal(plain.onBaseIgnored, undefined);
    assert.equal(tasks.get(plain.taskId).onBase, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
