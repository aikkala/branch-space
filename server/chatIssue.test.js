// Run with: npm test
// Claude in any project's chat can write an issue for Branch Space itself, for the person to check and send.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatSystemPrompt, turnPrompt, takeIssues, issueHowTo } from './chat.js';
import { systemPrompt, BRANCH_SPACE_ISSUE_RULES } from './jobs.js';

test('the chat tells Claude it can write an issue for Branch Space, in every project', () => {
  const prompt = chatSystemPrompt({ branch: 'main', defaultBranch: 'main' });
  assert.ok(prompt.includes(issueHowTo()));
  assert.match(prompt, /```issue/);
  assert.match(prompt, /Never say you cannot create issues/);
  // A chat that continues the session that built the branch is reminded every message.
  assert.ok(turnPrompt({ text: 'hi', branch: 'b', continuesBuild: true }).includes(issueHowTo()));
  assert.ok(!turnPrompt({ text: 'hi', branch: 'b' }).includes(issueHowTo()));
});

test('issue blocks come out of a reply, with their title and text', () => {
  const { text, issues } = takeIssues('Here it is.\n```issue\nTitle: Merge button does nothing\nI pressed **merge** and nothing happened.\n```\nCheck it below.');
  assert.equal(text, 'Here it is.\n\nCheck it below.');
  assert.deepEqual(issues, [{ title: 'Merge button does nothing', body: 'I pressed **merge** and nothing happened.' }]);
  assert.deepEqual(takeIssues('```issue\n**Title:** Idea\nBody: Dark sewer theme').issues, [{ title: 'Idea', body: 'Dark sewer theme' }]);
  assert.deepEqual(takeIssues('No issue here').issues, []);
});

test('a build task that only asks for a Branch Space issue is told how the person can send it', () => {
  const prompt = systemPrompt({ kind: 'task', branch: 'feature/x', base: 'main', worktree: '/nowhere' });
  for (const line of BRANCH_SPACE_ISSUE_RULES) assert.ok(prompt.includes(line));
  assert.match(prompt, /Report an issue/);
});

test('an issue Claude writes in the chat becomes a message to check and send, not a task', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-issue-'));
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    const reply = 'Ready to check and send.\n```issue\nTitle: Chat forgets pictures\nPictures go missing after a restart.\n```';
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(fake, `#!/bin/sh
cat > "${dir}/stdin.txt"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
printf '%s\\n' '{"type":"result","result":${JSON.stringify(reply).replace(/'/g, '')},"session_id":"s1"}'
`, { mode: 0o755 });
    const added = [];
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake, addTask: (t) => (added.push(t), { id: '1', ...t }) });
    await chats.send('Please create an issue for Branch Space: pictures vanish', 'main');
    let view;
    do [, view] = await once(chats, 'chat');
    while (view.status === 'thinking');
    assert.deepEqual(added, []);
    assert.deepEqual(view.messages.map((m) => m.role), ['user', 'claude', 'issue']);
    assert.equal(view.messages[1].text, 'Ready to check and send.');
    assert.equal(view.messages[2].title, 'Chat forgets pictures');
    assert.equal(view.messages[2].body, 'Pictures go missing after a restart.');
    // It is not counted as a message among the closed chats.
    chats.reset('main');
    assert.equal(chats.archiveView()[0].count, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
