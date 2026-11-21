// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chat, turnPrompt, chatSystemPrompt } from './chat.js';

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
 * with "reply N" in session "s1". If the file `fail` exists it fails instead.
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "cwd: $(pwd)"; echo "args: $*"; echo "files: $(ls | tr '\\n' ' ')"; echo "stdin: $input"; } >> "${dir}/runs.log"
if [ -e "${dir}/fail" ]; then echo "No conversation found" >&2; exit 1; fi
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"README.md"}}]}}'
echo '{"type":"result","result":"reply '$n'","session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

async function settle(chat) {
  let view;
  do [view] = await once(chat, 'chat');
  while (view.status === 'thinking');
  return view;
}

const runs = (dir) =>
  fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);

test('the request mentions a change of branch and repeats the chat only when asked to', () => {
  assert.equal(turnPrompt({ text: 'Hi', branch: 'main' }), 'Hi');
  assert.match(turnPrompt({ text: 'Hi', branch: 'b', previousBranch: 'main' }), /now looking at branch `b` instead of `main`/);
  const repeated = turnPrompt({ text: 'And?', branch: 'main', history: [{ role: 'user', text: 'Q1' }, { role: 'claude', text: 'A1' }] });
  assert.match(repeated, /Person: Q1\n\nYou: A1/);
  assert.ok(repeated.endsWith('And?'));
  assert.match(chatSystemPrompt({ branch: 'main', defaultBranch: 'main' }), /do not change anything/);
});

test('chats read-only about a branch and continues the same Claude session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    const chat = new Chat(new Repo(repoDir), dataDir, { bin: fakeClaude(dir) });

    const started = await chat.send('What do you think of dark mode?', 'main', { defaultBranch: 'main' });
    assert.equal(started.status, 'thinking');
    assert.equal(started.sessionId, undefined, 'the session id is not sent to the browser');
    await assert.rejects(chat.send('again', 'main'), /still replying/);
    let view = await settle(chat);
    assert.equal(view.error, null);
    assert.deepEqual(view.messages.map((m) => [m.role, m.text]), [['user', 'What do you think of dark mode?'], ['claude', 'reply 1']]);

    // Second message, about another branch: same folder, continues the session, and Claude is told about the switch.
    await chat.send('And here?', 'feature/extra', { defaultBranch: 'main' });
    view = await settle(chat);
    assert.equal(view.messages.at(-1).text, 'reply 2');
    const [first, second] = runs(dir);
    assert.match(first, /--disallowedTools \S*Edit/);
    assert.match(first, /--allowedTools Read,Glob,Grep/);
    assert.doesNotMatch(first, /--resume/);
    assert.match(first, /files: README.md \n/);
    assert.match(second, /--resume s1/);
    assert.match(second, /files: .*extra.txt/);
    assert.match(second, /now looking at branch `feature\/extra`/);
    assert.equal(first.match(/cwd: (.*)/)[1], second.match(/cwd: (.*)/)[1]);
    assert.notEqual(first.match(/cwd: (.*)/)[1], repoDir);

    // Nothing in the real repository changed.
    assert.equal((await git(['status', '--porcelain'], { cwd: repoDir })).stdout, '');
    assert.equal((await git(['branch', '--show-current'], { cwd: repoDir })).stdout.trim(), 'main');

    // If the session can't be continued, the next message starts afresh with the conversation repeated.
    fs.writeFileSync(path.join(dir, 'fail'), '');
    await chat.send('Third', 'feature/extra');
    view = await settle(chat);
    assert.match(view.error, /No conversation found/);
    fs.rmSync(path.join(dir, 'fail'));
    await chat.send('Fourth', 'feature/extra');
    view = await settle(chat);
    const fourth = runs(dir)[3];
    assert.doesNotMatch(fourth, /--resume/);
    assert.match(fourth, /Person: What do you think of dark mode\?/);
    assert.match(fourth, /You: reply 2/);

    // Kept across restarts; "New chat" forgets everything.
    const reloaded = new Chat(new Repo(repoDir), dataDir);
    assert.equal(reloaded.view().messages.length, view.messages.length);
    reloaded.reset();
    assert.deepEqual(reloaded.view().messages, []);
    assert.equal(new Chat(new Repo(repoDir), dataDir).state.sessionId, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reports a failure when Claude cannot be started', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-'));
  try {
    const repoDir = await makeRepo(dir);
    const chat = new Chat(new Repo(repoDir), path.join(dir, 'data'), { bin: path.join(dir, 'no-such-claude') });
    await assert.rejects(chat.send('   ', 'main'), /Type a message/);
    await chat.send('Hello', 'main');
    const view = await settle(chat);
    assert.equal(view.status, 'idle');
    assert.match(view.error, /Could not start Claude/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
