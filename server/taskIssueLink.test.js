// Run with: npm test
// A task linked to the project's own GitHub issues: the "Issue:" line in Claude's task block in the chat, keeping it
// through task edits, the job being told, and the merge's message saying "Fixes #N" so GitHub closes the issue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo, withFixesLines } from './repo.js';
import { Tasks, cleanIssue, issueFields } from './tasks.js';
import { GithubOverview } from './github.js';
import { issuePrompt, systemPrompt } from './jobs.js';
import { Chats, chatSystemPrompt, issueNumbers, takeTaskEdits, takeTasks, taskListNote } from './chat.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const commit = (cwd, msg) => git([...ID, 'commit', '-q', '-m', msg], { cwd });
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `branch-space-${name}-`));

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello\n');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  return repoDir;
}

/** A stand-in for the claude CLI that replies with reply.json. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(fake, `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
r=$(cat "${dir}/reply.json")
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`, { mode: 0o755 });
  return fake;
}

async function settle(chats, branch) {
  let b, view;
  do [b, view] = await once(chats, 'chat');
  while (b !== branch || view.status === 'thinking');
  return view;
}

// ---- the chat's instructions and the task block ----------------------------------------------------------------

test('Claude in the chat is told to add an "Issue:" line when a task comes from an issue, and how to change it', () => {
  const prompt = chatSystemPrompt({ branch: 'main', defaultBranch: 'main' });
  assert.match(prompt, /always add a line "Issue: <its number>" straight after the Title line/);
  assert.match(prompt, /"Issue: 20"/);
  assert.match(prompt, /never guess a number/);
  assert.match(prompt, /"Issue: none" unlinks them/);
});

test('the "Issue:" line of a task block links the task, after the Title, Model, Reasoning and Why lines', () => {
  const reply = [
    'Added it.',
    '```task\nTitle: Fix the blank start screen\nIssue: 20\nThe start screen is blank after updating; make it show the projects again.\n```',
    '```task\nTitle: Two at once\nReasoning: low\nWhy: small\nIssue: #20, #23\nFix both.\n```',
    '```task\nTitle: From an address\nIssue: https://github.com/o/p/issues/41\nFix it.\n```',
    '```task\nTitle: Plain\nNo issue here, just 3 things to do.\n```',
  ].join('\n');
  const { text, tasks } = takeTasks(reply);
  assert.equal(text.trim(), 'Added it.');
  assert.deepEqual(tasks.map((t) => t.issues), [[20], [20, 23], [41], undefined]);
  // The line is taken out of the description.
  assert.equal(tasks[0].prompt, 'The start screen is blank after updating; make it show the projects again.');
  assert.equal(tasks[1].prompt, 'Fix both.');
  assert.doesNotMatch(tasks.map((t) => t.prompt).join('\n'), /Issue:/);
});

test('a task for another project does not keep this project\'s issue numbers', () => {
  const { tasks } = takeTasks('```task\nTitle: Over there\nProject: Other\nIssue: 5\nDo it.\n```');
  assert.equal(tasks[0].project, 'Other');
  assert.equal(tasks[0].issues, undefined);
});

test('issue numbers are read from what Claude wrote on the line', () => {
  assert.deepEqual(issueNumbers('20'), [20]);
  assert.deepEqual(issueNumbers('#20 and #3'), [3, 20]);
  assert.deepEqual(issueNumbers('o/p#7'), [7]);
  assert.deepEqual(issueNumbers('#12: Crash in v1.2'), [12]);
  assert.deepEqual(issueNumbers([4, '5']), [4, 5]);
  assert.deepEqual(issueNumbers('none'), []);
  assert.equal(issueNumbers(undefined), null);
});

test('a task-edit block changes the linked issues only when it has an "Issue:" line', () => {
  const { edits } = takeTaskEdits([
    '```task-edit\nTask: 1\nTitle: Dark mode\nAdd a dark mode, with a switch.\n```',
    '```task-edit\nTask: 2\nTitle: Crash\nIssue: 21\nFix the crash.\n```',
    '```task-edit\nTask: 3\nIssue: none\n```',
  ].join('\n'));
  assert.deepEqual(edits[0], { id: '1', title: 'Dark mode', prompt: 'Add a dark mode, with a switch.' });
  assert.deepEqual(edits[1], { id: '2', title: 'Crash', prompt: 'Fix the crash.', issues: [21] });
  assert.deepEqual(edits[2], { id: '3', title: '', prompt: '', issues: [] });
});

test('the task list Claude is told about says which issue each task fixes', () => {
  const note = taskListNote([{ id: '4', title: 'Crash', prompt: 'Fix it', status: 'waiting', issue: { number: 20 } }]);
  assert.match(note, /Task 4: "Crash" \[Issue: 20\]/);
});

// ---- the task list -------------------------------------------------------------------------------------------

test('a task keeps its issues ({ number, url, title }), and a task edit keeps them unless it changes them', () => {
  const dir = tmp('issuelink-tasks');
  try {
    assert.deepEqual(cleanIssue('#20'), { number: 20, url: null, title: null });
    assert.equal(cleanIssue('x'), null);
    assert.deepEqual(issueFields([20, { number: 20 }, 23]).alsoIssues, [{ number: 23, url: null, title: null }]);

    const list = new Tasks(null, dir);
    const t = list.add({ prompt: 'Fix the blank start screen', base: 'main', issue: [{ number: 20, url: 'https://github.com/o/p/issues/20', title: 'Blank start screen' }, 23] });
    assert.deepEqual(t.issue, { number: 20, url: 'https://github.com/o/p/issues/20', title: 'Blank start screen' });
    assert.deepEqual(t.alsoIssues, [{ number: 23, url: null, title: null }]);

    // A new description (or title) alone keeps the issues.
    list.edit(t.id, { prompt: 'Fix the blank start screen and say why it was blank' });
    list.edit(t.id, { title: 'Blank screen' });
    assert.equal(t.issue.number, 20);
    assert.equal(t.alsoIssues[0].number, 23);
    // Changing them: only these from now on; [] unlinks.
    list.edit(t.id, { issues: [21] });
    assert.deepEqual([t.issue.number, t.alsoIssues], [21, undefined]);
    list.edit(t.id, { issues: [] });
    assert.equal(t.issue, null);
    // (Kept across restarts.)
    list.edit(t.id, { issues: [{ number: 9, title: 'Nine' }] });
    assert.equal(new Tasks(null, dir).tasks[0].issue.title, 'Nine');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('in the chat, a task block with "Issue: 20" links the task, and a later task-edit keeps or changes it', async () => {
  const dir = tmp('issuelink-chat');
  try {
    const repoDir = await makeRepo(dir);
    const tasks = new Tasks(null, path.join(dir, 'tasks'));
    const asked = [];
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
      bin: fakeClaude(dir),
      // (As in project.js: the issue's title and address are looked up, here without GitHub.)
      addTask: async ({ issues, ...t }) => {
        asked.push(issues);
        return tasks.add({ ...t, issue: (issues ?? []).map((number) => ({ number, title: `Issue ${number}`, url: `https://github.com/o/p/issues/${number}` })) });
      },
      listTasks: () => tasks.tasks,
      editTask: (id, changes) => tasks.edit(id, changes),
    });

    fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify('Added.\n```task\nTitle: Fix the blank start screen\nIssue: 20\nMake the start screen show the projects again.\n```'));
    await chats.send('Make a task for issue #20', 'main');
    let view = await settle(chats, 'main');
    assert.deepEqual(asked, [[20]]);
    const task = tasks.tasks[0];
    assert.deepEqual(task.issue, { number: 20, url: 'https://github.com/o/p/issues/20', title: 'Issue 20' });
    // The chat's message about it carries the issue, for "Fixes issue #20" under it.
    assert.deepEqual(view.messages.at(-1).issues, [task.issue]);

    // A task-edit without an "Issue:" line keeps it…
    fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify('Changed.\n```task-edit\nTask: 1\nTitle: Fix the blank start screen\nMake the start screen show the projects again, and say why.\n```'));
    await chats.send('Also say why', 'main');
    view = await settle(chats, 'main');
    assert.equal(task.prompt, 'Make the start screen show the projects again, and say why.');
    assert.equal(task.issue.number, 20);
    assert.match(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8'), /Task 1: "Fix the blank start screen" \[Issue: 20\]/);

    // …and one with an "Issue:" line changes it.
    fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify('Changed.\n```task-edit\nTask: 1\nTitle: Fix the blank start screen\nIssue: 22\n```'));
    await chats.send('It is issue 22, not 20', 'main');
    view = await settle(chats, 'main');
    assert.equal(task.issue.number, 22);
    assert.equal(view.messages.at(-1).issues[0].number, 22);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an issue linked by number gets its title and address from GitHub', async () => {
  const calls = [];
  const repo = { run: async () => ({ code: 0, stdout: 'https://github.com/o/p.git\n' }) };
  const run = async (cmd, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'view' && args[2] === '20') return { code: 0, stdout: JSON.stringify({ number: 20, title: 'Blank start screen', url: 'https://github.com/o/p/issues/20' }), stderr: '' };
    return { code: 1, stdout: '', stderr: 'not found' };
  };
  const overview = new GithubOverview(repo, { run });
  const got = await overview.issueBasics([20, 99, { number: 5, title: 'Known', url: 'u' }]);
  assert.deepEqual(got, [
    { number: 20, title: 'Blank start screen', url: 'https://github.com/o/p/issues/20' },
    // GitHub couldn't say: its address is made from the repository's name.
    { number: 99, title: null, url: 'https://github.com/o/p/issues/99' },
    { number: 5, title: 'Known', url: 'u' },
  ]);
  assert.equal(calls.filter((c) => c.includes('issue view 5')).length, 0, 'what is known already is not asked again');
});

// ---- the job and the merge -------------------------------------------------------------------------------------

test('a job for a linked task is told which issue it fixes, and that the merge says "Fixes #N"', () => {
  assert.deepEqual(issuePrompt([]), []);
  const prompt = systemPrompt({ kind: 'task', branch: 'feature/x', base: 'main', worktree: '/nowhere', issues: [{ number: 20, title: 'Blank start screen' }] });
  assert.match(prompt, /This task fixes issue #20 \("Blank start screen"\) of the project's own GitHub repository\./);
  assert.match(prompt, /Branch Space adds "Fixes #20" to the merge into the main line itself/);
  assert.doesNotMatch(systemPrompt({ kind: 'task', branch: 'feature/y', base: 'main', worktree: '/nowhere' }), /This task fixes issue/);
});

test('"Fixes #N" lines are added to a message once per issue', () => {
  assert.equal(withFixesLines("Merge branch 'a' into main", [20]), "Merge branch 'a' into main\n\nFixes #20");
  assert.equal(withFixesLines('Fix the screen\n\nMore words.', [23, 20, 20]), 'Fix the screen\n\nMore words.\n\nFixes #20\nFixes #23');
  // An issue the message closes already isn't repeated (#2 is not #20).
  assert.equal(withFixesLines('Fix it (closes #20)', [20, 2]), 'Fix it (closes #20)\n\nFixes #2');
  assert.equal(withFixesLines('Nothing', []), 'Nothing');
});

test('merging a linked branch writes "Fixes #N" in the merge\'s message, also when combined into one step', async () => {
  const dir = tmp('issuelink-merge');
  try {
    const repoDir = await makeRepo(dir);
    const repo = new Repo(repoDir);
    const work = async (branch, file) => {
      await git(['checkout', '-q', '-b', branch, 'main'], { cwd: repoDir });
      fs.writeFileSync(path.join(repoDir, file), 'fixed\n');
      await git(['add', '.'], { cwd: repoDir });
      await commit(repoDir, `Work on ${branch}\n\nRelease-note: The start screen shows the projects again.`);
      await git(['checkout', '-q', 'main'], { cwd: repoDir });
      // (Nobody has main checked out, so the merge is built without touching files.)
      await git(['checkout', '-q', '--detach'], { cwd: repoDir });
    };
    await work('feature/a', 'a.txt');
    const merged = await repo.merge('feature/a', 'main', { issues: [20] });
    assert.equal(merged.status, 'clean');
    const { stdout: msg } = await git(['log', '-1', '--format=%B', 'main'], { cwd: repoDir });
    assert.match(msg, /^Merge branch 'feature\/a' into main\n/);
    assert.match(msg, /^Fixes #20$/m);
    assert.match(msg, /Release-note: The start screen shows the projects again\./, 'the release note still travels along');

    await work('feature/b', 'b.txt');
    const squashed = await repo.merge('feature/b', 'main', { method: 'squash', message: async () => 'Show the projects again', issues: [21, 22] });
    assert.equal(squashed.method, 'squash');
    const { stdout: msg2 } = await git(['log', '-1', '--format=%B', 'main'], { cwd: repoDir });
    assert.equal(msg2.trim(), 'Show the projects again\n\nFixes #21\nFixes #22');

    // Without issues, the message is as before.
    await work('feature/c', 'c.txt');
    await repo.merge('feature/c', 'main');
    const { stdout: msg3 } = await git(['log', '-1', '--format=%B', 'main'], { cwd: repoDir });
    assert.doesNotMatch(msg3, /Fixes/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
