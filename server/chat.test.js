// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, THINKING, turnPrompt, BUILD_REMINDER, chatSystemPrompt, chatStandingSections, takeTasks, taskBlock, taskHowTo, taskModelHowTo, otherProjectHowTo, duringBuildSystemPrompt, duringBuildStandingSections, duringBuildPrompt } from './chat.js';

// What a chat is told with a message about what can change between turns (see chatStandingSections), all of it.
const standing = (o) => chatStandingSections(o).map((s) => s.text).join('');
import { sessionFromLog } from './jobs.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  await git(['checkout', '-q', '-b', 'feature/extra'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'extra.txt'), 'more');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'extra');
  await git(['checkout', '-q', 'main'], { cwd: repoDir });
  return repoDir;
}

/**
 * A stand-in for the claude CLI. Each run appends a record (cwd, args, files, stdin) to runs.log and replies
 * with "reply N" in session "s1". If the file `fail` exists, or it is asked to resume session "gone", it fails instead.
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "cwd: $(pwd)"; echo "args: $*"; echo "connectors: \${ENABLE_CLAUDEAI_MCP_SERVERS:-on}"; echo "files: $(ls | tr '\\n' ' ')"; echo "stdin: $input"; } >> "${dir}/runs.log"
if [ -e "${dir}/fail" ]; then echo "No conversation found" >&2; exit 1; fi
case "$*" in *"--resume gone"*) echo "No conversation found with session ID: gone" >&2; exit 1;; esac
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"README.md"}}]}}'
if [ -e "${dir}/reply.json" ]; then r=$(cat "${dir}/reply.json"); else r='"reply '$n'"'; fi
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

// The chat's own copy is removed in the background after the reply, so wait for that instead of guessing how long it takes.
async function folderGone(folder, ms = 10000) {
  const until = Date.now() + ms;
  while (fs.existsSync(folder) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
}

const runs = (dir) =>
  fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);

const cwdOf = (run) => run.match(/cwd: (.*)/)[1];

test('the request says the build is done, or repeats what was built and the chat when it must', () => {
  assert.equal(turnPrompt({ text: 'Hi', branch: 'main' }), 'Hi');
  assert.match(turnPrompt({ text: 'Hi', branch: 'b', fromBuild: true }), /Your work above is finished and saved on branch `b`/);
  const background = turnPrompt({ text: 'Hi', branch: 'b', build: { task: 'Add dark mode', summary: 'Added it' } });
  assert.match(background, /It was asked to:\nAdd dark mode/);
  assert.match(background, /it reported:\nAdded it/);
  const repeated = turnPrompt({ text: 'And?', branch: 'main', history: [{ role: 'user', text: 'Q1' }, { role: 'claude', text: 'A1' }] });
  assert.match(repeated, /Person: Q1\n\nYou: A1/);
  assert.ok(repeated.endsWith('And?'));
  assert.match(chatSystemPrompt({ branch: 'main', defaultBranch: 'main' }), /do not change anything/);
});

test('a chat that continues the session that built the branch is told how to add tasks, or reminded in one line', () => {
  assert.doesNotMatch(turnPrompt({ text: 'Hi', branch: 'main' }), /```task/, 'a fresh chat has it in its standing instructions');
  const first = turnPrompt({ text: 'Add it as a task', branch: 'b', fromBuild: true });
  assert.match(first, /```task\nTitle:/);
  assert.match(first, /new branch made from `b`/);
  assert.ok(first.endsWith('Add it as a task'));
  assert.match(turnPrompt({ text: 'And this too', branch: 'b', continuesBuild: true }), /```task\nTitle:/);
  // Between the full how-tos, one line still names the task block, so the builder doesn't say it can't add tasks.
  const reminded = turnPrompt({ text: 'And this too', branch: 'b', continuesBuild: true, remindOnly: true });
  assert.doesNotMatch(reminded, /```task\nTitle:/);
  assert.ok(reminded.startsWith(BUILD_REMINDER));
  assert.match(BUILD_REMINDER, /```task block/);
  assert.match(BUILD_REMINDER, /never say you can't add tasks/);
  assert.ok(BUILD_REMINDER.length < 400);
  assert.doesNotMatch(turnPrompt({ text: 'Hi', branch: 'main', remindOnly: true }), /Branch Space's chat/, 'only for the build session');
  assert.match(chatSystemPrompt({ branch: 'b', defaultBranch: 'main' }), /```task\nTitle:/);
});

test('each branch has its own chat; a built branch continues the session that built it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    const buildFolder = path.join(dataDir, 'worktrees', 'feature_extra');
    const builds = { 'feature/extra': { sessionId: 'build-1', folder: buildFolder, task: 'Add extra', summary: 'Done' } };
    const opts = { bin: fakeClaude(dir), buildSession: (b) => builds[b] ?? null };
    const chats = new Chats(new Repo(repoDir), dataDir, opts);

    const started = await chats.send('What did you build?', 'feature/extra', { defaultBranch: 'main' });
    assert.equal(started.status, 'thinking');
    assert.equal(started.sessionId, undefined, 'the session id is not sent to the browser');
    await assert.rejects(chats.send('again', 'feature/extra'), /still replying/);
    let view = await settle(chats, 'feature/extra');
    assert.equal(view.error, null);
    assert.equal(view.fromBuild, true);
    assert.deepEqual(view.messages.map((m) => [m.role, m.text]), [['user', 'What did you build?'], ['claude', 'reply 1']]);

    // The first message continues a copy of the build session, from the folder it ran in, on the branch as it is now.
    const [first] = runs(dir);
    assert.match(first, /--resume build-1 --fork-session/);
    assert.match(first, /--disallowedTools \S*Edit/);
    // It reads only in its folders (no rule lets Read go elsewhere) and opens only the allowed sites, checked by a hook too.
    assert.match(first, /--allowedTools WebSearch,Read\(\/\/[^,]*tasks\.json\),WebFetch\(domain:github\.com\),WebFetch\(domain:\*\.github\.com\)/);
    assert.doesNotMatch(first, /--allowedTools \S*(?<!\()Read(?!\()/);
    assert.match(first, /--settings \{"hooks":\{"PreToolUse":\[\{"matcher":"Read\|Glob\|Grep\|LS\|NotebookRead\|WebFetch".*chat-guard\.js/);
    assert.match(first, /You can only read files in the folders Branch Space gives you/);
    // The chat starts without MCP servers or claude.ai connectors: it never uses them, and they slow its start.
    assert.match(first, /--strict-mcp-config\n/);
    assert.doesNotMatch(first, /--mcp-config/);
    assert.match(first, /connectors: false/);
    assert.match(first, /files: .*extra.txt/);
    assert.match(first, /Your work above is finished/);
    assert.match(first.split('stdin:')[1], /```task/, 'the build session is told how to add tasks');
    assert.match(first, /--disallowedTools \S*TaskCreate/, "Claude Code's own to-do tools aren't mistaken for the task list");
    assert.match(first, /--disallowedTools \S*ScheduleWakeup,CronCreate,CronDelete/, 'no timer keeps the chat open after its reply');
    assert.equal(cwdOf(first), buildFolder);
    await folderGone(buildFolder);
    assert.ok(!fs.existsSync(buildFolder), 'the folder is put away between messages, so Claude can work there again');

    // Later messages continue the chat's own session.
    await chats.send('Anything risky?', 'feature/extra', { defaultBranch: 'main' });
    view = await settle(chats, 'feature/extra');
    const second = runs(dir)[1];
    assert.match(second, /--resume s1/);
    assert.doesNotMatch(second, /--fork-session/);
    assert.doesNotMatch(second.split('stdin:')[1], /```task\nTitle:/, 'the whole how-to is not repeated in the next message');
    assert.match(second.split('stdin:')[1], /We are still in Branch Space's chat[\s\S]*```task block/, 'later messages in that session are reminded in one line');
    assert.equal(cwdOf(second), buildFolder);
    assert.equal(view.fromBuild, true);

    // The main line has its own, separate conversation (nothing to continue there).
    await chats.send('Hello main', 'main', { defaultBranch: 'main' });
    const mainView = await settle(chats, 'main');
    const third = runs(dir)[2];
    assert.doesNotMatch(third, /--resume/);
    assert.doesNotMatch(third.split('stdin:')[1], /```task/, 'a fresh chat has it in its standing instructions only');
    assert.match(third, /files: README.md \n/);
    assert.notEqual(cwdOf(third), buildFolder);
    assert.equal(mainView.messages.length, 2);
    assert.equal(chats.viewOf('feature/extra').messages.length, 4);
    assert.deepEqual(Object.keys(chats.view()).sort(), ['feature/extra', 'main']);

    // Nothing in the real repository changed.
    assert.equal((await git(['status', '--porcelain'], { cwd: repoDir })).stdout, '');
    assert.equal((await git(['branch', '--show-current'], { cwd: repoDir })).stdout.trim(), 'main');

    // If the chat's session can't be continued, it starts afresh with the conversation repeated, without an error.
    fs.writeFileSync(path.join(dir, 'fail'), '');
    await chats.send('Third', 'feature/extra');
    view = await settle(chats, 'feature/extra');
    assert.match(view.error, /No conversation found/, 'when nothing works, the error is shown');
    fs.rmSync(path.join(dir, 'fail'));
    await chats.send('Fourth', 'feature/extra');
    view = await settle(chats, 'feature/extra');
    assert.equal(view.error, null);
    const last = runs(dir).at(-1);
    assert.doesNotMatch(last, /--resume/);
    assert.match(last, /Person: What did you build\?/);
    assert.match(last, /You: reply 2/);
    assert.match(last, /It was asked to:\nAdd extra/);

    // Kept across restarts; "New chat" forgets one branch's conversation only.
    const reloaded = new Chats(new Repo(repoDir), dataDir, opts);
    assert.equal(reloaded.viewOf('feature/extra').messages.length, view.messages.length);
    reloaded.reset('feature/extra');
    assert.deepEqual(reloaded.viewOf('feature/extra').messages, []);
    assert.equal(new Chats(new Repo(repoDir), dataDir).viewOf('main').messages.length, 2);

    // A removed branch's conversation can be brought back with it.
    const saved = reloaded.forget('main');
    assert.equal(reloaded.viewOf('main').messages.length, 0);
    reloaded.restore(saved);
    assert.equal(reloaded.viewOf('main').messages.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when the build session is gone, the chat starts afresh with what was built', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
      bin: fakeClaude(dir),
      buildSession: () => ({ sessionId: 'gone', folder: path.join(dir, 'data', 'worktrees', 'x'), task: 'Add extra', summary: 'All done' }),
    });
    await chats.send('What did you build?', 'feature/extra');
    const view = await settle(chats, 'feature/extra');
    assert.equal(view.error, null);
    assert.equal(view.fromBuild, false);
    assert.equal(view.messages.at(-1).text, 'reply 2');
    const [tried, fresh] = runs(dir);
    assert.match(tried, /--resume gone --fork-session/);
    assert.doesNotMatch(fresh, /--resume/);
    assert.match(fresh, /It was asked to:\nAdd extra/);
    assert.match(fresh, /it reported:\nAll done/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('while Claude is still building, the side chat is told the work is unfinished, read-only and cut off from the builder', () => {
  const system = duringBuildSystemPrompt({ branch: 'b', folder: '/work/b' });
  assert.match(system, /the work\s+is NOT finished yet/);
  assert.match(system, /You can NOT change anything/);
  assert.match(system, /cannot run commands/);
  assert.match(system, /cannot pass messages or instructions to the\s+builder/);
  assert.match(system, /\/work\/b/);
  assert.doesNotMatch(system, /```run/, 'no commands from the side chat');
  const turn = duringBuildPrompt({ text: 'How is it going?', branch: 'b', live: { task: 'Add dark mode', activity: 'Edit: a.css', steps: ['Read: a.css', 'Said: Adding it'], commits: 'abc First step', changed: '?? new.css' } });
  assert.match(turn, /still working on branch `b`/);
  assert.match(turn, /asked to:\n"""\nAdd dark mode/);
  assert.match(turn, /Said: Adding it/);
  assert.match(turn, /abc First step/);
  assert.match(turn, /\?\? new\.css/);
  assert.ok(turn.endsWith('How is it going?'));
});

test('the one chat from before becomes the chat of the branch it was about', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    fs.mkdirSync(dataDir);
    fs.writeFileSync(
      path.join(dataDir, 'chat.json'),
      JSON.stringify({ branch: 'feature/extra', status: 'idle', sessionId: 'old', messages: [{ role: 'user', text: 'Q' }, { role: 'claude', text: 'A' }] }),
    );
    const chats = new Chats(new Repo(repoDir), dataDir, { bin: fakeClaude(dir), buildSession: () => ({ sessionId: 'build-1', folder: path.join(dataDir, 'w') }) });
    assert.equal(chats.viewOf('feature/extra').messages.length, 2);
    await chats.send('More', 'feature/extra');
    await settle(chats, 'feature/extra');
    const [run] = runs(dir);
    assert.doesNotMatch(run, /--resume/, 'the old session ran elsewhere, and the build session would lose the chat');
    assert.match(run, /Person: Q\n\nYou: A/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reports a failure when Claude cannot be started', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: path.join(dir, 'no-such-claude') });
    await assert.rejects(chats.send('   ', 'main'), /Type a message/);
    await chats.send('Hello', 'main');
    const view = await settle(chats, 'main');
    assert.equal(view.status, 'idle');
    assert.match(view.error, /Could not start Claude/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('finds the session id of older work in its log', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const log = path.join(dir, 'job.jsonl');
    fs.writeFileSync(log, '{"type":"system","subtype":"init","session_id":"abc-123","tools":[]}\n{"type":"result"}\n');
    assert.equal(sessionFromLog(log), 'abc-123');
    assert.equal(sessionFromLog(path.join(dir, 'missing.jsonl')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('task blocks in a reply become tasks, and the rest of the reply stays', () => {
  const reply = 'Sure, I added it.\n\n```task\nTitle: Dark mode\nAdd a dark mode toggle in the header.\nRemember the choice.\n```\n\nAnything else?';
  const { text, tasks } = takeTasks(reply);
  assert.equal(text, 'Sure, I added it.\n\nAnything else?');
  assert.deepEqual(tasks, [{ title: 'Dark mode', prompt: 'Add a dark mode toggle in the header.\nRemember the choice.' }]);

  const json = takeTasks('```task\n{"title": "A", "description": "Do A"}\n```\n```task\n**Title:** B\nDo B');
  assert.deepEqual(json.tasks, [{ title: 'A', prompt: 'Do A' }, { title: 'B', prompt: 'Do B' }]);
  assert.equal(json.text, '');

  // Ordinary code blocks and empty task blocks are left alone.
  assert.deepEqual(takeTasks('```js\nx()\n```').tasks, []);
  assert.equal(takeTasks('```task\nTitle: Nothing\n```').tasks.length, 0);
  assert.match(chatSystemPrompt({ branch: 'main', defaultBranch: 'main' }), /```task/);
});

test('Claude is told to offer to add a task when the person wants something built', () => {
  const prompt = chatSystemPrompt({ branch: 'main', defaultBranch: 'main' });
  assert.match(prompt, /offer to put it on the task list/);
  assert.match(prompt, /feature, a bug fix/);
  assert.match(prompt, /Only add tasks the person asked for or agreed to/);
});

test('asked in the chat, Claude adds a task to the list', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const added = [];
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
      bin: fakeClaude(dir),
      addTask: (t) => {
        if (t.title === 'Bad') throw new Error('nope');
        added.push(t);
        return { id: String(added.length), title: t.title, prompt: t.prompt };
      },
    });
    const reply = 'Done.\n```task\nTitle: Dark mode\nAdd dark mode.\n```\n```task\nTitle: Bad\nBroken\n```';
    fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify(reply));
    await chats.send('Please add a dark mode task', 'feature/extra');
    let view = await settle(chats, 'feature/extra');
    assert.deepEqual(added, [{ title: 'Dark mode', prompt: 'Add dark mode.', base: 'feature/extra' }]);
    assert.deepEqual(view.messages.map((m) => m.role), ['user', 'claude', 'task', 'task']);
    assert.equal(view.messages[1].text, 'Done.');
    assert.equal(view.messages[2].taskId, '1');
    assert.equal(view.messages[3].error, 'nope');

    // The added task is part of the conversation when it has to be repeated.
    fs.rmSync(path.join(dir, 'reply.json'));
    Object.assign(chats.get('feature/extra'), { sessionId: null });
    await chats.send('Thanks', 'feature/extra');
    view = await settle(chats, 'feature/extra');
    assert.match(runs(dir).at(-1), /You: \(Added the task "Dark mode" to the task list\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"New chat" keeps the old conversation among the closed ones, and it can be gone back to', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    const opts = { bin: fakeClaude(dir) };
    const chats = new Chats(new Repo(repoDir), dataDir, opts);
    const archived = [];
    chats.on('archive', (list) => archived.push(list));

    await chats.send('First idea', 'main', { defaultBranch: 'main' });
    await settle(chats, 'main');
    chats.reset('main');
    assert.deepEqual(chats.viewOf('main').messages, []);
    let [closed] = chats.archiveView();
    assert.equal(closed.branch, 'main');
    // The preview is the last thing said (Claude's reply here), and the time is when it was said.
    const firstTalk = chats.archive[0].messages;
    assert.equal(closed.preview, firstTalk.at(-1).text.replace(/\s+/g, ' ').trim().slice(0, 140));
    assert.equal(closed.lastAt, firstTalk.at(-1).at);
    assert.equal(closed.count, 2);
    assert.equal(closed.sessionId, undefined, 'the session id stays on the server');
    assert.equal(archived.length, 1, 'the page hears about it');

    // A second conversation; going back to the first closes the second in its place.
    await chats.send('Second idea', 'main', { defaultBranch: 'main' });
    await settle(chats, 'main');
    assert.equal(chats.reopen(closed.id), 'main');
    assert.equal(chats.viewOf('main').messages[0].text, 'First idea');
    assert.deepEqual(chats.archive.map((c) => c.messages[0].text), ['Second idea']);

    // Kept across restarts, and Claude carries on in the reopened conversation's own session.
    const reloaded = new Chats(new Repo(repoDir), dataDir, opts);
    assert.equal(reloaded.viewOf('main').messages[0].text, 'First idea');
    assert.equal(reloaded.archiveView().length, 1);
    await reloaded.send('More on that', 'main', { defaultBranch: 'main' });
    await settle(reloaded, 'main');
    assert.match(runs(dir).at(-1), /--resume s1/);

    // An empty conversation isn't kept; a closed one can be deleted for good.
    reloaded.reset('feature/extra');
    assert.equal(reloaded.archiveView().length, 1);
    reloaded.removeClosed(reloaded.archiveView()[0].id);
    assert.deepEqual(reloaded.archiveView(), []);
    assert.throws(() => reloaded.reopen('nope'), /isn't there any more/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a question Claude asks is a message in the chat, which can be talked over without answering it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    const buildFolder = path.join(dataDir, 'worktrees', 'feature_extra');
    const question = 'Blue or green?\n- blue\n- green';
    let waiting = true;
    const opts = {
      bin: fakeClaude(dir),
      buildSession: () => ({ sessionId: 'build-1', folder: buildFolder, task: 'Add a button', summary: `Made it.\n\nQUESTION: ${question}` }),
      asking: () => (waiting ? { question } : null),
    };
    const chats = new Chats(new Repo(repoDir), dataDir, opts);
    chats.askQuestion('feature/extra', { question, pictures: [{ name: 'a.png', caption: 'Option A' }], askedAt: 111 });
    chats.askQuestion('feature/extra', { question, askedAt: 111 }); // the same question again: no change
    let view = chats.viewOf('feature/extra');
    assert.equal(view.messages.length, 1);
    assert.equal(view.messages[0].role, 'question');
    assert.deepEqual(view.messages[0].pictures, [{ name: 'a.png', caption: 'Option A' }]);
    assert.equal(chats.waitingQuestion('feature/extra').askedAt, 111);
    assert.deepEqual(chats.questionTalk('feature/extra'), []);

    // Talking it over continues the builder's own session (it knows the question), told this is not the answer.
    await chats.send('What do you mean by green?', 'feature/extra', { defaultBranch: 'main' });
    view = await settle(chats, 'feature/extra');
    assert.equal(view.error, null);
    const [first] = runs(dir);
    assert.match(first, /--resume build-1 --fork-session/);
    assert.match(first, /stopped your work above on branch `feature\/extra` to ask me a question/);
    assert.match(first, /is not my answer yet/);
    assert.match(first, /NOT their answer/, 'the standing instructions say chat messages are not the answer');
    assert.match(first, /Blue or green\?/);
    assert.ok(chats.waitingQuestion('feature/extra'), 'a chat message does not answer the question');
    assert.deepEqual(chats.questionTalk('feature/extra'), [
      { role: 'user', text: 'What do you mean by green?' },
      { role: 'claude', text: 'reply 1' },
    ]);

    // "New chat" brings the waiting question along, so it can still be answered there.
    chats.reset('feature/extra');
    view = chats.viewOf('feature/extra');
    assert.deepEqual(view.messages.map((m) => m.role), ['question']);
    assert.equal(chats.archive[0].messages.length, 3, 'the old conversation, with the question, is kept');

    // Answered: the chat shows the answer under the question, and it stays readable there.
    chats.questionAnswered('feature/extra', { answer: 'Green, please' });
    waiting = false;
    const answered = chats.viewOf('feature/extra').messages[0];
    assert.equal(answered.answer, 'Green, please');
    assert.equal(answered.decided, false);
    assert.ok(answered.answeredAt);
    assert.equal(chats.waitingQuestion('feature/extra'), null);
    assert.deepEqual(chats.questionTalk('feature/extra'), []);
    // Kept across restarts.
    const reloaded = new Chats(new Repo(repoDir), dataDir, opts);
    assert.equal(reloaded.viewOf('feature/extra').messages[0].answer, 'Green, please');

    // Later talk repeats the earlier question and its answer when the conversation is told again.
    const repeated = turnPrompt({ text: 'And now?', branch: 'feature/extra', history: reloaded.viewOf('feature/extra').messages });
    assert.match(repeated, /Builder: \[Claude, working on the branch, stopped to ask:\] Blue or green\?[\s\S]*The person answered: Green, please/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('while not waiting on a question, the chat is not told about one', () => {
  assert.doesNotMatch(chatSystemPrompt({ branch: 'b', defaultBranch: 'main' }), /NOT their answer/);
  assert.doesNotMatch(standing({ branch: 'b' }), /NOT their answer/);
  // (It changes between turns, so it comes with the message, never in the system prompt: see chatStandingSections.)
  assert.match(standing({ branch: 'b', asking: { question: 'Which?' } }), /paused[\s\S]*Which\?[\s\S]*Answer and carry on/);
  assert.match(turnPrompt({ text: 'Hi', branch: 'b', fromBuild: true }), /Your work above is finished/);
  assert.doesNotMatch(turnPrompt({ text: 'Hi', branch: 'b', fromBuild: true, asking: { question: 'Which?' } }), /Your work above is finished/);
});

test('a task block may say which other open project the task is for', () => {
  const { text, tasks } = takeTasks('Added it to bike-fit.\n```task\nTitle: Saddle height\nProject: bike-fit\nWork out the saddle height.\n```');
  assert.equal(text, 'Added it to bike-fit.');
  assert.deepEqual(tasks, [{ title: 'Saddle height', prompt: 'Work out the saddle height.', project: 'bike-fit' }]);
  // Also written before the title, in bold or quoted, or in JSON.
  assert.equal(takeTasks('```task\n**Project:** "bike-fit"\nTitle: A\nDo A\n```').tasks[0].project, 'bike-fit');
  assert.equal(takeTasks('```task\n{"title": "A", "description": "Do A", "project": "bike-fit"}\n```').tasks[0].project, 'bike-fit');
  // Without the line the task stays here; a "Project:" further down is part of the description.
  assert.deepEqual(takeTasks('```task\nTitle: A\nDo A.\nProject: the new page\n```').tasks, [{ title: 'A', prompt: 'Do A.\nProject: the new page' }]);
});

test('Claude is told about the other open projects, and to use one only when the person says so', () => {
  assert.doesNotMatch(standing({ branch: 'main' }), /Project: </, 'nothing about it with no other project open');
  const prompt = standing({ branch: 'main', others: ['bike-fit', 'mujoco-cyclist'] });
  assert.match(prompt, /other projects open in Branch Space: "bike-fit", "mujoco-cyclist"/);
  assert.match(prompt, /Project: <its name/);
  assert.match(prompt, /Only when the person says a task is for one of those projects/);
  assert.match(prompt, /Never pick another project yourself/);
  assert.match(prompt, /say which project's list it went on/);
  // Also repeated to a chat that continues the session that built the branch.
  assert.ok(turnPrompt({ text: 'hi', branch: 'b', continuesBuild: true, standing: standing({ branch: 'b', others: ['bike-fit'] }) }).includes(otherProjectHowTo(['bike-fit'])));
});

test('asked in the chat to add a task to another open project, it goes on that project\'s list', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const here = [];
    const sent = [];
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
      bin: fakeClaude(dir),
      name: 'branch-space',
      otherProjects: () => [{ id: 'bf1', name: 'bike-fit' }, { id: 'mc1', name: 'mujoco-cyclist' }],
      addTask: (t) => {
        here.push(t);
        return { id: `h${here.length}`, title: t.title, prompt: t.prompt };
      },
      sendTask: async ({ to, title, prompt }) => {
        sent.push({ to, title, prompt });
        return { id: 't9', title, prompt };
      },
    });
    const reply = [
      'Added them.',
      '```task\nTitle: Saddle height\nProject: Bike-Fit\nWork out the saddle height.\n```',
      '```task\nTitle: Here\nDo it here.\n```',
      '```task\nTitle: Own\nProject: branch-space\nAlso here.\n```',
      '```task\nTitle: Lost\nProject: nowhere\nCan\'t go anywhere.\n```',
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify(reply));
    await chats.send('Add the saddle task to bike-fit, and the other one here', 'main', { defaultBranch: 'main' });
    let view = await settle(chats, 'main');
    // Claude was told which other projects are open.
    assert.match(runs(dir).at(-1), /other projects open in Branch Space: "bike-fit", "mujoco-cyclist"/);

    assert.deepEqual(sent, [{ to: { id: 'bf1', name: 'bike-fit' }, title: 'Saddle height', prompt: 'Work out the saddle height.' }]);
    assert.deepEqual(here.map((t) => t.title), ['Here', 'Own'], 'a task naming no project, or this one, stays here');
    const [, , other, plain, own, lost] = view.messages;
    assert.equal(other.text, 'Added the task "Saddle height" to bike-fit\'s task list');
    assert.deepEqual(other.project, { id: 'bf1', name: 'bike-fit' });
    assert.equal(other.taskId, 't9');
    assert.equal(plain.text, 'Added the task "Here" to the task list');
    assert.equal(plain.project, undefined);
    assert.equal(own.project, undefined);
    assert.match(lost.error, /nowhere isn't open in Branch Space/);

    // Where it went is part of the conversation when it has to be repeated.
    fs.rmSync(path.join(dir, 'reply.json'));
    Object.assign(chats.get('main'), { sessionId: null });
    await chats.send('Thanks', 'main', { defaultBranch: 'main' });
    view = await settle(chats, 'main');
    assert.match(runs(dir).at(-1), /You: \(Added the task "Saddle height" to bike-fit's task list\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Close chats older than a day" closes for good only the other branches\' chats not used for a day, in one go', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const dataDir = path.join(dir, 'data');
    const now = 1_000_000_000_000;
    const day = 24 * 60 * 60 * 1000;
    const chats = new Chats(new Repo(dir), dataDir, { bin: 'claude', asking: (b) => (b === 'paused' ? { question: 'Which?' } : null) });
    const said = (text, at) => [{ role: 'user', text, at }, { role: 'claude', text: 'ok', at: at + 1 }];
    const put = (branch, messages, extra = {}) => chats.chats.set(branch, { ...chats.get(branch), messages, ...extra });
    put('old-1', said('old one', now - 3 * day));
    put('old-2', said('another old one', now - 2 * day));
    put('recent', said('from this morning', now - day / 2)); // used less than a day ago
    put('shown', said('the one on show', now - 5 * day)); // the chat the person is looking at
    put('replying', said('Claude replies', now - 5 * day), { status: 'thinking' });
    put('paused', said('work waits on a question', now - 5 * day)); // the job asks (see `asking` above)
    put('question-in-chat', [...said('asked', now - 5 * day), { role: 'question', text: 'Which?', askedAt: now - 5 * day, at: now - 5 * day }]);
    // A command set up to run later still waits there; a job running in the Console doesn't hold its chat (see below).
    put('command', [...said('a command waits', now - 5 * day), { role: 'later', id: 'l1', status: 'waiting', at: now - 5 * day }]);
    put('console', said('a command runs in its console', now - 5 * day));
    chats.jobs.items.set('k1', { id: 'k1', status: 'running', branch: 'console', command: 'sleep 100', tab: 't1' }); // (a job in the shared Console)
    put('removed', said('branch is gone', now - 5 * day));
    const heard = { archive: 0, chat: 0, chats: [] };
    chats.on('archive', () => heard.archive++);
    chats.on('chat', () => heard.chat++);
    chats.on('chats', (views) => heard.chats.push(views));

    const branches = ['old-1', 'old-2', 'recent', 'shown', 'replying', 'paused', 'question-in-chat', 'command', 'console'];
    const closed = await chats.closeOlderThan({ now, except: 'shown', branches });
    assert.deepEqual(closed.sort(), ['console', 'old-1', 'old-2']);
    assert.equal(chats.jobs.items.get('k1').status, 'running', 'the job in the Console goes on');
    assert.deepEqual(chats.archiveView(), [], 'they are not put among the closed chats');
    assert.deepEqual(chats.viewOf('old-1').messages, [], 'their branch starts with an empty chat');
    for (const b of ['recent', 'shown', 'replying', 'paused', 'question-in-chat', 'command', 'removed']) {
      assert.ok(chats.viewOf(b).messages.length, `${b} is left alone`);
    }
    assert.equal(heard.archive, 0, 'the closed list does not change');
    assert.equal(heard.chat, 0);
    assert.deepEqual(heard.chats.map((v) => Object.keys(v).sort()), [['console', 'old-1', 'old-2']], 'the emptied chats are sent together');

    // Gone for good, also after a restart.
    const reloaded = new Chats(new Repo(dir), dataDir, { bin: 'claude' });
    assert.equal(reloaded.archiveView().length, 0);
    assert.ok(!reloaded.chats.has('old-1'));
    assert.ok(reloaded.chats.has('recent'));

    // With nothing to close, nothing changes and the page isn't told.
    assert.deepEqual(await chats.closeOlderThan({ now, except: 'shown', branches }), []);
    assert.equal(heard.chats.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the × by a chat about another branch closes it for good, but not while it is busy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const dataDir = path.join(dir, 'data');
    const now = 1_000_000_000_000;
    const chats = new Chats(new Repo(dir), dataDir, { bin: 'claude', asking: (b) => (b === 'paused' ? { question: 'Which?' } : null) });
    const said = (text, at) => [{ role: 'user', text, at }, { role: 'claude', text: 'ok', at: at + 1 }];
    const put = (branch, messages, extra = {}) => chats.chats.set(branch, { ...chats.get(branch), messages, ...extra });
    put('feature/a', said('just now', now)); // recent: the × works whatever its age
    put('replying', said('Claude replies', now), { status: 'thinking' });
    put('paused', said('work waits', now));
    put('command', [...said('a command waits', now), { role: 'later', id: 'l1', status: 'waiting', at: now }]);
    put('console', said('a command runs in its console', now));
    chats.jobs.items.set('k1', { id: 'k1', status: 'running', branch: 'console', command: 'sleep 100', tab: 't1' }); // (a job in the shared Console)
    const heard = [];
    chats.on('chat', (branch, view) => heard.push([branch, view.messages.length]));
    chats.on('archive', () => heard.push(['archive']));

    await chats.closeChat('feature/a');
    assert.deepEqual(chats.viewOf('feature/a').messages, []);
    assert.deepEqual(chats.archiveView(), [], 'not kept among the closed chats');
    assert.deepEqual(heard, [['feature/a', 0]], 'the page hears the chat is empty now');
    assert.ok(!new Chats(new Repo(dir), dataDir, { bin: 'claude' }).chats.has('feature/a'), 'and it stays gone after a restart');

    await assert.rejects(chats.closeChat('replying'), /replying/);
    await assert.rejects(chats.closeChat('paused'), /answer/);
    await assert.rejects(chats.closeChat('command'), /command/);
    for (const b of ['replying', 'paused', 'command']) assert.ok(chats.viewOf(b).messages.length, `${b} is left alone`);
    await chats.closeChat('console');
    assert.deepEqual(chats.viewOf('console').messages, [], 'a job running in the Console does not hold its chat open');
    assert.equal(chats.jobs.items.get('k1').status, 'running', 'and goes on');
    await chats.closeChat('nothing-here'); // no chat: nothing happens
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a plain sentence about the tool shows while it is in use; when its step finishes, the chat is back to thinking', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-steps-'));
  try {
    const repoDir = await makeRepo(dir);
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(
      fake,
      `#!/bin/sh
cat > /dev/null
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"README.md"}}]}}'
echo '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"hello"}]}}'
echo '{"type":"result","result":"done","session_id":"s1"}'
`,
      { mode: 0o755 },
    );
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    const seen = [];
    chats.on('chat', (b, view) => {
      if (view.status === 'thinking') seen.push(view.activity);
    });
    const started = await chats.send('Look around', 'main', { defaultBranch: 'main' });
    assert.equal(started.activity, THINKING, 'no "Starting Claude…" or "reading your message" line');
    const view = await settle(chats, 'main');
    assert.equal(view.error, null);
    const looking = seen.findIndex((a) => a === 'Reading README.md');
    assert.ok(looking >= 0, `the tool step was shown: ${JSON.stringify(seen)}`);
    assert.equal(seen.at(-1), THINKING, 'after the step finished, the chat thinks again');
    assert.ok(seen.slice(looking + 1).includes(THINKING));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resend sends an unanswered message again without repeating it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-resend-'));
  const repo = new Repo(await makeRepo(dir));
  const chats = new Chats(repo, path.join(dir, 'data'), { bin: fakeClaude(dir) });
  fs.writeFileSync(path.join(dir, 'fail'), '');
  await chats.send('hello', 'main', { defaultBranch: 'main' });
  const failed = await settle(chats, 'main');
  assert.ok(failed.error);
  fs.rmSync(path.join(dir, 'fail'));
  await chats.resend('main', { defaultBranch: 'main' });
  const view = await settle(chats, 'main');
  assert.equal(view.error, null);
  assert.deepEqual(view.messages.map((m) => m.role + ':' + m.text), ['user:hello', 'claude:reply 2']);
  await assert.rejects(chats.resend('main', {}), /no unanswered message/);
});

// Claude in the chat may suggest the model and reasoning level for a task it adds (see taskBlock, taskModelHowTo).
const ALL_MODELS = { suggest: true };

test('Model, Reasoning and Why lines in a task block are read as Claude\'s suggestion, not the task text', () => {
  const { text, tasks } = takeTasks('Added it.\n```task\nTitle: Fix the typo\nModel: sonnet\nReasoning: low\nWhy: a one-word text fix\nFix the typo on the start screen.\n```', { planModels: ALL_MODELS });
  assert.equal(text, 'Added it.');
  assert.deepEqual(tasks, [{ title: 'Fix the typo', prompt: 'Fix the typo on the start screen.', model: { model: 'sonnet', effort: 'low', by: 'chat', why: 'a one-word text fix' } }]);
  // Plain names, bold labels and either order are fine; lines further down stay part of the description.
  const loose = taskBlock({ body: '**Title:** A\n**Reasoning:** Extra high\n**Model:** "Opus"\nDo A.\nModel: this line stays' }, { planModels: ALL_MODELS });
  assert.deepEqual(loose.model, { model: 'opus', effort: 'xhigh', by: 'chat' });
  assert.equal(loose.prompt, 'Do A.\nModel: this line stays');
  // Only one of the two.
  assert.deepEqual(taskBlock({ body: 'Title: A\nReasoning: medium\nDo A.' }, { planModels: ALL_MODELS }).model, { model: '', effort: 'medium', by: 'chat' });
  // The JSON form.
  assert.deepEqual(
    taskBlock({ body: '{"title": "A", "description": "Do A", "model": "haiku", "effort": "low", "why": "tiny"}' }, { planModels: ALL_MODELS }),
    { title: 'A', prompt: 'Do A', model: { model: 'haiku', effort: 'low', by: 'chat', why: 'tiny' } },
  );
});

test('a task for another project drops Claude\'s model suggestion, wherever the Project line is', () => {
  for (const body of [
    'Title: Saddle height\nProject: bike-fit\nModel: opus\nReasoning: high\nWhy: careful maths\nWork out the saddle height.',
    'Title: Saddle height\nModel: opus\nReasoning: high\nProject: bike-fit\nWork out the saddle height.',
    'Project: bike-fit\nTitle: Saddle height\nModel: opus\nWork out the saddle height.',
  ]) {
    assert.deepEqual(taskBlock({ body }, { planModels: ALL_MODELS }), { title: 'Saddle height', prompt: 'Work out the saddle height.', project: 'bike-fit' }, body);
  }
  assert.deepEqual(
    taskBlock({ body: '{"title": "A", "description": "Do A", "project": "bike-fit", "model": "opus"}' }, { planModels: ALL_MODELS }),
    { title: 'A', prompt: 'Do A', project: 'bike-fit' },
  );
});

test('a task block without Model or Reasoning lines has no model of its own', () => {
  assert.deepEqual(takeTasks('```task\nTitle: A\nDo A.\n```', { planModels: ALL_MODELS }).tasks, [{ title: 'A', prompt: 'Do A.' }]);
  // A Why line alone suggests nothing (and still stays out of the text).
  assert.deepEqual(taskBlock({ body: 'Title: A\nWhy: no idea\nDo A.' }, { planModels: ALL_MODELS }), { title: 'A', prompt: 'Do A.' });
});

test('a model or level that is not allowed right now is dropped quietly, keeping the task', () => {
  // Unticked in Settings: the reasoning level is kept.
  assert.deepEqual(
    taskBlock({ body: 'Title: A\nModel: fable\nReasoning: high\nDo A.' }, { planModels: { suggest: true, allowed: ['sonnet', 'haiku'] } }),
    { title: 'A', prompt: 'Do A.', model: { model: '', effort: 'high', by: 'chat' } },
  );
  // Its usage limit is used up.
  assert.deepEqual(taskBlock({ body: 'Title: A\nModel: opus\nDo A.' }, { planModels: { suggest: true, full: ['opus'] } }), { title: 'A', prompt: 'Do A.' });
  // Unknown model and level.
  assert.deepEqual(taskBlock({ body: 'Title: A\nModel: gpt-9\nReasoning: enormous\nDo A.' }, { planModels: ALL_MODELS }), { title: 'A', prompt: 'Do A.' });
  // Suggesting switched off in Settings, or not given at all: no model, and the lines still stay out of the text.
  for (const planModels of [{ suggest: false }, null]) {
    assert.deepEqual(taskBlock({ body: 'Title: A\nModel: opus\nReasoning: high\nDo A.' }, { planModels }), { title: 'A', prompt: 'Do A.' });
  }
});

test('the chat is told about the Model and Reasoning lines only when Claude may choose a model for each task', () => {
  const models = { planModels: { suggest: true, allowed: ['opus', 'sonnet'], full: ['opus'] }, buildDefault: { model: 'sonnet', effort: 'medium' } };
  const howTo = taskModelHowTo(models);
  assert.match(howTo, /"Model: <model id>" and "Reasoning: <level>"/);
  assert.match(howTo, /Why: /);
  assert.match(howTo, /Only these models may be used: "sonnet" \(Sonnet \(faster\)\)\./);
  assert.match(howTo, /Not now: "opus"/, 'the models whose usage limit is used up are named');
  assert.match(howTo, /Leave the line out to keep the usual choice \(Sonnet \(faster\), medium reasoning\)/);
  assert.match(howTo, /Reasoning levels: "low"/);

  assert.ok(taskHowTo('main', [], models).includes(howTo));
  assert.ok(standing({ branch: 'main', models }).includes(howTo), 'with the message (the usage limits change)');
  assert.ok(!chatSystemPrompt({ branch: 'main', defaultBranch: 'main', models }).includes(howTo));
  assert.ok(!duringBuildSystemPrompt({ branch: 'b', folder: '/w', models }).includes(howTo), 'nor in the side chat\'s');
  assert.ok(duringBuildStandingSections({ models }).map((s) => s.text).join('').includes(howTo), 'the side chat is told it with the message');
  for (const off of [null, { planModels: { suggest: false } }]) {
    assert.doesNotMatch(taskHowTo('main', [], off), /Model:|Reasoning:/);
    assert.doesNotMatch(standing({ branch: 'main', models: off }), /"Model: <model id>"/);
  }
});

test('a task Claude adds in the chat keeps its suggested model, only while Settings allows suggesting', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const added = [];
    let planModels = { suggest: true, allowed: ['sonnet', 'haiku'] };
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
      bin: fakeClaude(dir),
      taskModels: () => ({ planModels, buildDefault: { model: '', effort: '' } }),
      addTask: (t) => {
        added.push(t);
        return { id: String(added.length), title: t.title, prompt: t.prompt, ...(t.model ? { model: t.model } : {}) };
      },
    });
    const reply = 'Added it.\n```task\nTitle: Fix the typo\nModel: sonnet\nReasoning: low\nWhy: a one-word fix\nFix the typo.\n```';
    fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify(reply));
    await chats.send('Add a task for the typo', 'feature/extra');
    let view = await settle(chats, 'feature/extra');
    assert.match(runs(dir).at(-1), /"Model: <model id>"/, 'Claude was told it may suggest a model');
    assert.match(runs(dir).at(-1), /Only these models may be used: "sonnet" \(Sonnet \(faster\)\), "haiku"/);
    const suggestion = { model: 'sonnet', effort: 'low', by: 'chat', why: 'a one-word fix' };
    assert.deepEqual(added, [{ title: 'Fix the typo', prompt: 'Fix the typo.', base: 'feature/extra', model: suggestion }]);
    assert.deepEqual(view.messages.at(-1).model, suggestion, 'the chat message shows the suggestion');

    // Switched off in Settings: Claude isn't told, and a model it names anyway is not kept.
    planModels = { suggest: false };
    await chats.send('And again', 'feature/extra');
    view = await settle(chats, 'feature/extra');
    assert.doesNotMatch(runs(dir).at(-1), /"Model: <model id>"/);
    assert.deepEqual(added[1], { title: 'Fix the typo', prompt: 'Fix the typo.', base: 'feature/extra' });
    assert.equal(view.messages.at(-1).model, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
