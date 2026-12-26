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
import { Chats, chatStandingSections, chatSystemPrompt, turnPrompt, takeIssues, takeProjectIssues, issueHowTo, projectIssueHowTo, otherProjectIssueHowTo } from './chat.js';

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

test('an issue draft may name another open project the person said it is for', () => {
  const { issues } = takeProjectIssues('```project-issue\nTitle: Saddle too high\nProject: bike-fit\nIt is too high.\n```');
  assert.deepEqual(issues, [{ title: 'Saddle too high', body: 'It is too high.', project: 'bike-fit' }]);
  // A "Project:" further down is part of the text; the Branch Space issue block never takes one.
  assert.deepEqual(takeProjectIssues('```project-issue\nTitle: A\nText.\nProject: the new page\n```').issues, [{ title: 'A', body: 'Text.\nProject: the new page' }]);
  assert.deepEqual(takeIssues('```issue\nTitle: B\nProject: bike-fit\nx\n```').issues, [{ title: 'B', body: 'Project: bike-fit\nx' }]);
});

test('Claude is told it may draft an issue for another open project, only when the person says so', () => {
  // (With the message, since other projects open and close: the system prompt stays the same.)
  const prompt = chatStandingSections({ branch: 'main', github: 'o/p', others: ['bike-fit'] }).map((s) => s.text).join('');
  assert.ok(prompt.includes(otherProjectIssueHowTo(['bike-fit'])));
  assert.ok(!chatSystemPrompt({ branch: 'main', defaultBranch: 'main', github: 'o/p', others: ['bike-fit'] }).includes(otherProjectIssueHowTo(['bike-fit'])));
  assert.match(otherProjectIssueHowTo(['bike-fit']), /Only when the person says an issue is for one of them/);
  assert.match(otherProjectIssueHowTo(['bike-fit']), /Never pick another project yourself/);
  assert.match(otherProjectIssueHowTo(['bike-fit']), /person checks it and sends it/);
  assert.doesNotMatch(chatSystemPrompt({ branch: 'main', defaultBranch: 'main', github: 'o/p' }), /Only when the person says an issue is for/);
  // Not on GitHub itself: still no issues for this project, but one for another open project can be drafted.
  const local = projectIssueHowTo(null, ['bike-fit']);
  assert.match(local, /not on GitHub/);
  assert.match(local, /```project-issue\nTitle: <one short line>\nProject: <the project>/);
});

test('a drafted issue for another open project names it on its card, so the window opens with it chosen', async () => {
  const answer = [
    'Ready.',
    '```project-issue\nTitle: Saddle too high\nProject: Bike-Fit\nIt is.\n```',
    '```project-issue\nTitle: Elsewhere\nProject: nowhere\nX\n```',
    '```project-issue\nTitle: Mine\nHere.\n```',
  ].join('\n');
  const { dir, repoDir, fake } = setup(answer);
  try {
    await initRepo(repoDir);
    // This project isn't on GitHub: its own draft gets no card, the other project's does.
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
      bin: fake, name: 'here', github: async () => null, otherProjects: () => [{ id: 'bf1', name: 'bike-fit' }],
    });
    const view = await reply(chats, 'Draft an issue for bike-fit about the saddle');
    assert.match(fs.readFileSync(path.join(dir, 'stdin.txt'), 'utf8'), /other projects open in Branch Space are "bike-fit"/);
    const cards = view.messages.filter((m) => m.role === 'project-issue');
    assert.equal(cards.length, 2);
    assert.deepEqual(cards[0].project, { id: 'bf1', name: 'bike-fit' });
    assert.equal(cards[0].text, 'Drafted an issue for bike-fit: "Saddle too high"');
    assert.equal(cards[1].project, undefined);
    assert.equal(cards[1].wanted, 'nowhere');
    // Where it was for is part of the conversation when it has to be repeated.
    assert.match(turnPrompt({ text: 'hi', branch: 'main', history: [cards[0]] }), /Drafted an issue for bike-fit's GitHub page/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
