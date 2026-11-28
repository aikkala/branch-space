// Run with: npm test
// Claude in the chat can draft an issue for the project's own code (a ```project-issue block), kept apart from the
// ```issue block for Branch Space itself. The person checks and sends it from the "New issue" window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatSystemPrompt, turnPrompt, takeIssues, takeProjectIssues, issueHowTo, projectIssueHowTo } from './chat.js';

test('project-issue blocks come out of a reply, with their title and text', () => {
  const { text, issues } = takeProjectIssues('Here is a draft.\n```project-issue\nTitle: Sign-up forgets email\nAfter **signing up** the email is gone.\n```\nCheck it below.');
  assert.equal(text, 'Here is a draft.\n\nCheck it below.');
  assert.deepEqual(issues, [{ title: 'Sign-up forgets email', body: 'After **signing up** the email is gone.' }]);
  assert.deepEqual(takeProjectIssues('```project-issue\n**Title:** Idea\nBody: Dark mode').issues, [{ title: 'Idea', body: 'Dark mode' }]);
  assert.deepEqual(takeProjectIssues('No issue here').issues, []);
});

test('a project-issue block and a Branch Space issue block are never mixed up', () => {
  const reply = 'Two.\n```project-issue\nTitle: For the project\nProject text\n```\n```issue\nTitle: For Branch Space\nApp text\n```';
  const project = takeProjectIssues(reply);
  assert.deepEqual(project.issues, [{ title: 'For the project', body: 'Project text' }]);
  assert.deepEqual(takeIssues(project.text).issues, [{ title: 'For Branch Space', body: 'App text' }]);
  // Each one alone leaves the other's block where it is.
  assert.deepEqual(takeIssues('```project-issue\nTitle: P\nx\n```').issues, []);
  assert.deepEqual(takeProjectIssues('```issue\nTitle: B\nx\n```').issues, []);
});

test('the chat prompt says when to offer a task and when to draft an issue for the project', () => {
  const prompt = chatSystemPrompt({ branch: 'main', defaultBranch: 'main', github: 'owner/project' });
  assert.ok(prompt.includes(projectIssueHowTo('owner/project')));
  assert.match(prompt, /```project-issue\nTitle:/);
  assert.match(prompt, /first offer to add it as a task/);
  assert.match(prompt, /create, draft, file or write an issue for this project/);
  assert.match(prompt, /owner\/project/);
  assert.match(prompt, /nothing is posted before they do/);
  // The Branch Space issue rules are still there, and no longer say a project issue must become a task.
  assert.ok(prompt.includes(issueHowTo()));
  assert.match(issueHowTo(), /```issue\nTitle:/);
  assert.doesNotMatch(issueHowTo(), /is not for this: offer to add a task instead/);
  assert.match(issueHowTo(), /it is a project-issue, described next/);
});

test('when the project is not on GitHub, Claude explains that and offers a task instead', () => {
  const prompt = chatSystemPrompt({ branch: 'main', defaultBranch: 'main' });
  assert.ok(prompt.includes(projectIssueHowTo(null)));
  assert.match(projectIssueHowTo(null), /not on GitHub[\s\S]*offer to add a task instead/);
  assert.doesNotMatch(projectIssueHowTo(null), /```project-issue/);
  // A chat that continues the session that built the branch is reminded every message.
  assert.ok(turnPrompt({ text: 'hi', branch: 'b', continuesBuild: true, github: 'o/p' }).includes(projectIssueHowTo('o/p')));
  assert.ok(!turnPrompt({ text: 'hi', branch: 'b' }).includes(projectIssueHowTo(null)));
});

/** A repo with one commit, and a fake claude that always replies `reply`. */
function setup(reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-project-issue-'));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(fake, `#!/bin/sh
cat > "${dir}/stdin.txt"
printf '%s\\n' "$*" > "${dir}/args.txt"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
printf '%s\\n' '{"type":"result","result":${JSON.stringify(reply).replace(/'/g, '')},"session_id":"s1"}'
`, { mode: 0o755 });
  return { dir, repoDir, fake };
}

async function initRepo(repoDir) {
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
}

async function reply(chats, text) {
  await chats.send(text, 'main');
  let view;
  do [, view] = await once(chats, 'chat');
  while (view.status === 'thinking');
  return view;
}

test('an issue Claude drafts for the project becomes a card to check and send, not a task or a Branch Space issue', async () => {
  const { dir, repoDir, fake } = setup('Ready to check and send.\n```project-issue\nTitle: Sign-up forgets email\nThe email is gone after signing up.\n```');
  try {
    await initRepo(repoDir);
    const added = [];
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake, addTask: (t) => (added.push(t), { id: '1', ...t }), github: async () => 'owner/project' });
    const view = await reply(chats, 'Please draft an issue for this: sign-up forgets the email');
    assert.deepEqual(added, []);
    assert.deepEqual(view.messages.map((m) => m.role), ['user', 'claude', 'project-issue']);
    assert.equal(view.messages[1].text, 'Ready to check and send.');
    assert.equal(view.messages[2].title, 'Sign-up forgets email');
    assert.equal(view.messages[2].body, 'The email is gone after signing up.');
    // Claude was told the project is on GitHub.
    assert.match(fs.readFileSync(path.join(dir, 'args.txt'), 'utf8'), /project-issue/);
    // It is not counted as a message among the closed chats.
    chats.reset('main');
    assert.equal(chats.archiveView()[0].count, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when the project is not on GitHub, no issue card is made from the chat', async () => {
  const { dir, repoDir, fake } = setup('Sorry.\n```project-issue\nTitle: X\nY\n```');
  try {
    await initRepo(repoDir);
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake, github: async () => null });
    const view = await reply(chats, 'Draft an issue for this project');
    assert.deepEqual(view.messages.map((m) => m.role), ['user', 'claude']);
    assert.match(fs.readFileSync(path.join(dir, 'args.txt'), 'utf8'), /not on GitHub/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
