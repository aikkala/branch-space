// Run with: npm test
// A chat that continues the session that built the branch is told the chat's how-to (tasks, issues, runs, later,
// files) in full on its first turn and every few turns after, and a one-line reminder in between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { HOW_TO_EVERY, howToTold } from './chatTold.js';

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

// A stand-in for the claude CLI: keeps each run's stdin in runs.log and replies in session "s1"; while the file
// `compact` exists, it says Claude Code compacted the conversation.
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/compact" ]; then echo '{"type":"system","subtype":"compact_boundary"}'; fi
printf '%s\\n' '{"type":"result","result":"ok","session_id":"s1"}'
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

const stdins = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run').filter(Boolean).map((r) => r.split('stdin:')[1]);
const FULL = /```task\nTitle:/;
const REMINDER = /We are still in Branch Space's chat about this branch[\s\S]*```task block/;
const kind = (input) => (FULL.test(input) ? 'full' : REMINDER.test(input) ? 'reminder' : 'none');

test('howToTold: in full the first time and every HOW_TO_EVERY turns, counting the turns between', () => {
  assert.ok(HOW_TO_EVERY >= 2);
  let ago = null;
  const seen = [];
  for (let i = 0; i < 9; i++) {
    const t = howToTold(ago, 4);
    seen.push(t.full);
    ago = t.ago;
  }
  assert.deepEqual(seen, [true, false, false, false, true, false, false, false, true]);
  assert.deepEqual(howToTold(null), { full: true, ago: 0 });
  assert.deepEqual(howToTold('junk'), { full: true, ago: 0 }, 'something unreadable kept with the chat counts as never told');
});

test('the builder\'s session is told the how-to in full on the first turn and every few turns, else in one line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-howto-'));
  try {
    const repoDir = await makeRepo(dir);
    const dataDir = path.join(dir, 'data');
    const buildFolder = path.join(dataDir, 'worktrees', 'feature_extra');
    const chats = new Chats(new Repo(repoDir), dataDir, {
      bin: fakeClaude(dir),
      buildSession: (b) => (b === 'feature/extra' ? { sessionId: 'build-1', folder: buildFolder, task: 'Add extra', summary: 'Done' } : null),
    });
    const say = async (text) => {
      await chats.send(text, 'feature/extra', { defaultBranch: 'main' });
      const view = await settle(chats, 'feature/extra');
      assert.equal(view.error, null);
    };
    const turns = HOW_TO_EVERY * 2 + 1;
    for (let i = 1; i <= turns; i++) await say(`Message ${i}`);
    const kinds = stdins(dir).map(kind);
    const expected = Array.from({ length: turns }, (_, i) => (i % HOW_TO_EVERY === 0 ? 'full' : 'reminder'));
    assert.deepEqual(kinds, expected);
    assert.match(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run')[1], /--fork-session/, 'the first turn forks the build session');
    // The reminder is short: far shorter than the message with the whole how-to.
    const [first, second] = stdins(dir);
    assert.ok(second.length * 4 < first.length, `reminder turn ${second.length} chars, full turn ${first.length}`);

    // Kept across a restart: the count goes on where it was.
    const reloaded = new Chats(new Repo(repoDir), dataDir, { bin: fakeClaude(dir), buildSession: () => null });
    await reloaded.send('After restart', 'feature/extra', { defaultBranch: 'main' });
    await settle(reloaded, 'feature/extra');
    assert.equal(kind(stdins(dir).at(-1)), 'reminder');

    // Once Claude Code compacted the conversation, the next turn tells it in full again.
    fs.writeFileSync(path.join(dir, 'compact'), '');
    await reloaded.send('Long one', 'feature/extra', { defaultBranch: 'main' });
    await settle(reloaded, 'feature/extra');
    fs.rmSync(path.join(dir, 'compact'));
    await reloaded.send('After compaction', 'feature/extra', { defaultBranch: 'main' });
    await settle(reloaded, 'feature/extra');
    assert.equal(kind(stdins(dir).at(-1)), 'full');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a chat that never continued the build session gets neither the how-to nor the reminder in its messages', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-howto-'));
  try {
    const repoDir = await makeRepo(dir);
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir) });
    for (const text of ['One', 'Two']) {
      await chats.send(text, 'main', { defaultBranch: 'main' });
      await settle(chats, 'main');
    }
    assert.deepEqual(stdins(dir).map(kind), ['none', 'none']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
