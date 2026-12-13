// Run with: npm test — each chat's short topic title, written by a small, fast Claude, and the line shown until then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { MAX_TOPIC, askTopic, cleanTopic, firstAsked, hasFirstExchange, topicInput, topicPrompt } from './chatTopic.js';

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

/**
 * A stand-in for the claude CLI. A chat reply (stream-json) is "reply N"; a request for a title (`--output-format
 * json`) is logged to topics.log and answered "Topic N", or fails as with a used-up usage limit while the file
 * `topic-fail` exists.
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
case "$*" in
  *"--output-format json"*)
    t=$(( $(cat "${dir}/topics" 2>/dev/null || echo 0) + 1 ))
    echo $t > "${dir}/topics"
    { echo "=== topic $t"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/topics.log"
    if [ -e "${dir}/topic-fail" ]; then echo '{"type":"result","is_error":true,"result":"You have hit your usage limit"}'; exit 1; fi
    printf '%s\\n' '{"type":"result","is_error":false,"result":"\\"Topic '$t'.\\""}'
    exit 0;;
esac
echo '{"type":"system","subtype":"init","session_id":"s1"}'
printf '%s\\n' '{"type":"result","result":"reply '$n'","session_id":"s1"}'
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

async function waitFor(check, ms = 5000) {
  const until = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const topicRuns = (dir) => {
  try {
    return fs.readFileSync(path.join(dir, 'topics.log'), 'utf8').split('=== topic ').filter(Boolean);
  } catch {
    return [];
  }
};

const said = (role, text, at = 1) => ({ role, text, at });

test('until a chat has a title, the first thing the person asked shows, on one line', () => {
  const messages = [
    { role: 'handoff', text: 'Carried on from another chat', at: 1 },
    said('claude', 'Hello, what shall we look at?'),
    said('user', '  '),
    said('user', 'Why is the  logo\nso small?'),
    said('claude', 'It is set to 16px.'),
    said('user', 'Yes'),
  ];
  assert.equal(firstAsked(messages), 'Why is the logo so small?');
  assert.equal(firstAsked([said('claude', 'Only Claude spoke')]), '');
  assert.equal(firstAsked(), '');
});

test('a chat has its first exchange once the person asked and Claude replied', () => {
  assert.equal(hasFirstExchange([said('user', 'Hi')]), false);
  assert.equal(hasFirstExchange([said('claude', 'Hello'), said('user', 'Hi')]), false, 'a reply has to come after the question');
  assert.equal(hasFirstExchange([said('user', 'Hi'), { role: 'task', title: 'A task' }]), false);
  assert.equal(hasFirstExchange([said('user', 'Hi'), said('claude', 'Hello')]), true);
});

test('Claude is shown a short, trimmed version of the conversation and asked only for the title', () => {
  const messages = [
    said('user', 'Make the logo bigger'),
    said('claude', 'x'.repeat(2000)),
    { role: 'run', command: 'npm test', text: 'should not be shown' },
  ];
  for (let i = 0; i < 150; i++) messages.push(said(i % 2 ? 'claude' : 'user', `Message ${i} about the chat list`));
  messages.push(said('user', 'And finally the swipe notices'));
  const input = topicInput(messages);
  assert.ok(input.length <= 4000, `small input (${input.length})`);
  assert.match(input, /^Person: Make the logo bigger\nClaude: x+…\n\[…\]\n/, 'how it began, each message cut short, the middle left out');
  assert.ok(input.endsWith('Person: And finally the swipe notices'), 'and what it ended up being about');
  assert.doesNotMatch(input, /npm test/);
  const prompt = topicPrompt(messages);
  assert.match(prompt, /2 to 6 words/);
  assert.match(prompt, /Reply with only the title/);
  assert.equal(topicInput([said('user', 'Hi'), said('claude', 'Hello')]), 'Person: Hi\nClaude: Hello');
});

test("Claude's reply becomes a clean one-line title", () => {
  assert.equal(cleanTopic('"Logo, swipe notices, chat list."'), 'Logo, swipe notices, chat list');
  assert.equal(cleanTopic('Title: **Dark mode**\nMore text'), 'Dark mode');
  assert.equal(cleanTopic('\n\n  # Chat list  \n'), 'Chat list');
  assert.equal(cleanTopic(''), '');
  assert.equal(cleanTopic(null), '');
  assert.ok(cleanTopic('word '.repeat(40)).length <= MAX_TOPIC);
});

test('a chat gets a title in the background after its first exchange, kept with it, and brought up to date on "New chat"', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-topic-'));
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    const bin = fakeClaude(dir);
    const opts = { bin, nameTopic: (prompt) => askTopic(prompt, { cwd: dir, bin }) };
    const chats = new Chats(new Repo(repoDir), dataDir, opts);

    await chats.send('Can we make the logo bigger?', 'main', { defaultBranch: 'main' });
    let view = await settle(chats, 'main');
    assert.equal(view.error, null);
    const topic = await waitFor(() => chats.viewOf('main').topic);
    assert.equal(topic, 'Topic 1');
    const [first] = topicRuns(dir);
    assert.match(first, /--model haiku/, 'a small, fast model');
    assert.match(first, /--effort low/);
    assert.match(first, /--strict-mcp-config/, 'without connectors');
    assert.match(first, /Person: Can we make the logo bigger\?\nClaude: reply 1/, 'made from what was said');

    // Not made again with every message.
    await chats.send('Yes', 'main', { defaultBranch: 'main' });
    view = await settle(chats, 'main');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(topicRuns(dir).length, 1);
    assert.equal(chats.viewOf('main').topic, 'Topic 1');

    // "New chat": the closed chat's title is written again, from the whole conversation.
    const archived = once(chats, 'archive');
    chats.reset('main');
    await archived;
    const closed = await waitFor(() => chats.archiveView().find((c) => c.topic === 'Topic 2'));
    assert.equal(closed.asked, 'Can we make the logo bigger?');
    assert.equal(closed.preview, view.messages.at(-1).text, 'the last thing said is still there for the second line');
    assert.match(topicRuns(dir)[1], /Person: Can we make the logo bigger\?\nClaude: reply \d\nPerson: Yes\nClaude: reply \d/);

    // Kept across restarts, and nothing is remade when the list is read.
    const reloaded = new Chats(new Repo(repoDir), dataDir, opts);
    assert.equal(reloaded.archiveView()[0].topic, 'Topic 2');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(topicRuns(dir).length, 2);

    // Reopened, it keeps its title; closed again with nothing new said, the title isn't written again.
    reloaded.reopen(closed.id);
    assert.equal(reloaded.viewOf('main').topic, 'Topic 2');
    reloaded.reset('main');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(topicRuns(dir).length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when writing the title fails the chat carries on without one, and it is tried again next time', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-topic-'));
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    const bin = fakeClaude(dir);
    const chats = new Chats(new Repo(repoDir), dataDir, { bin, nameTopic: (prompt) => askTopic(prompt, { cwd: dir, bin }) });

    fs.writeFileSync(path.join(dir, 'topic-fail'), '');
    await chats.send('How do I run the tests?', 'main', { defaultBranch: 'main' });
    const view = await settle(chats, 'main');
    assert.equal(view.error, null, 'the reply is not held up or spoilt');
    assert.equal(view.messages.at(-1).text, 'reply 1');
    await waitFor(() => topicRuns(dir).length === 1);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(chats.viewOf('main').topic, undefined, 'left without a title');

    fs.rmSync(path.join(dir, 'topic-fail'));
    await chats.send('Thanks', 'main', { defaultBranch: 'main' });
    await settle(chats, 'main');
    assert.equal(await waitFor(() => chats.viewOf('main').topic), 'Topic 2');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('old chats without a title show the first thing asked, and are not all named at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-topic-'));
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const old = (i) => ({ id: `old-${i}`, branch: 'main', closedAt: 1000 + i, messages: [said('user', `Old question ${i}`, i), said('claude', 'Yes', i + 1)] });
    fs.writeFileSync(path.join(dataDir, 'chat-archive.json'), JSON.stringify([old(1), old(2), { ...old(3), topic: 'Named before' }]));
    let asked = 0;
    const chats = new Chats(new Repo(repoDir), dataDir, { bin: fakeClaude(dir), nameTopic: async () => { asked++; return 'Never'; } });
    const list = chats.archiveView();
    assert.deepEqual(list.map((c) => [c.topic, c.asked, c.preview]), [[null, 'Old question 1', 'Yes'], [null, 'Old question 2', 'Yes'], ['Named before', 'Old question 3', 'Yes']]);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(asked, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
