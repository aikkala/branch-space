// Run with: npm test — a branch's chat after the project's Claude account changed: the conversation that built the
// branch (and the chat's own) is in the other account's Claude folder, so it is copied over before Claude continues it.
// Temporary folders stand in for the accounts' Claude settings folders; the real ~/.claude is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';
import { Chats } from './chat.js';
import { setAccountLookup } from './claude.js';
import { projectAccount, listAccounts } from './accounts.js';
import { carryToAccount, findConversation } from './carryConversation.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-account-'));
const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

/**
 * A stand-in for the claude CLI that keeps its conversations like Claude Code: in $CLAUDE_CONFIG_DIR/projects/<the
 * working folder, made a name>/s1.jsonl. Asked to resume a conversation it doesn't have there, it fails at once
 * ("No conversation found"). It replies "reply N".
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "config: $CLAUDE_CONFIG_DIR"; echo "args: $*"; } >> "${dir}/runs.log"
folder="$CLAUDE_CONFIG_DIR/projects/$(pwd | sed 's/[^a-zA-Z0-9]/-/g')"
id=; prev=
for a in "$@"; do [ "$prev" = "--resume" ] && id=$a; prev=$a; done
if [ -n "$id" ] && [ ! -e "$folder/$id.jsonl" ]; then echo "No conversation found with session ID: $id" >&2; exit 1; fi
mkdir -p "$folder"
echo '{"run":'$n'}' >> "$folder/s1.jsonl"
case "$*" in *--append-system-prompt*) ;; *) echo work > "work-$n.txt";; esac
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"result","result":"reply '$n'","session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

const runs = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);

function ended(jobs, branch) {
  return new Promise((resolve) => {
    const on = (job) => {
      if (job.branch === branch && job.status !== 'running') {
        jobs.off('job', on);
        resolve(job);
      }
    };
    jobs.on('job', on);
  });
}

async function settle(chats, branch) {
  let b, view;
  do [b, view] = await once(chats, 'chat');
  while (b !== branch || view.status === 'thinking');
  return view;
}

/** Branch Space with two accounts, Personal and Team; feature/dark was built on Personal. */
async function setup() {
  const dir = tmp();
  const before = process.env.CLAUDE_BIN;
  const bin = fakeClaude(dir);
  process.env.CLAUDE_BIN = bin;
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  const accounts = {
    personal: { id: 'personal', name: 'Personal', dir: path.join(dir, 'claude-personal') },
    team: { id: 'team', name: 'Team', dir: path.join(dir, 'claude-team') },
  };
  const state = { current: accounts.personal };
  setAccountLookup(() => state.current, (id) => accounts[id] ?? null);
  const repo = new Repo(repoDir);
  const dataDir = path.join(dir, 'data');
  const jobs = new Jobs(repo, dataDir);
  const chats = new Chats(repo, dataDir, { bin, buildSession: (b) => jobs.buildSession(b), building: (b) => jobs.liveWork(b) });
  const cleanup = () => {
    setAccountLookup((project) => projectAccount(project), (id) => listAccounts(undefined, { withPending: true }).find((a) => a.id === id) ?? null);
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const done = ended(jobs, 'feature/dark');
  await jobs.start({ branch: 'feature/dark', base: 'main', prompt: 'Add a dark mode' });
  const built = await done;
  assert.equal(built.status, 'done');
  assert.equal(built.account.id, 'personal');
  return { dir, jobs, chats, accounts, state, built, cleanup };
}

test('the build session tells which Claude account built the branch', async () => {
  const { jobs, cleanup } = await setup();
  try {
    assert.deepEqual(jobs.buildSession('feature/dark').account, { id: 'personal', name: 'Personal' });
  } finally {
    cleanup();
  }
});

test('after the account changed, the branch chat continues the conversation that built the branch, copied to the new account', async () => {
  const { dir, chats, accounts, state, built, cleanup } = await setup();
  try {
    const original = findConversation(accounts.personal.dir, 's1', built.worktree);
    assert.ok(original, 'the build\'s conversation is in Personal\'s folder');
    const before = fs.readFileSync(original, 'utf8');
    state.current = accounts.team;

    await chats.send('What did you build?', 'feature/dark');
    const view = await settle(chats, 'feature/dark');
    assert.equal(view.error, null);
    assert.equal(view.fromBuild, true, 'it continues the builder\'s conversation');
    const all = runs(dir);
    assert.equal(all.length, 2, 'the build and one chat turn: no fresh start was needed');
    assert.match(all[1], /--resume s1 --fork-session/);
    assert.match(all[1], new RegExp(`config: ${accounts.team.dir}`));
    assert.ok(findConversation(accounts.team.dir, 's1', built.worktree), 'now in Team\'s folder too');
    assert.equal(fs.readFileSync(original, 'utf8'), before, 'Personal keeps its copy as it was');
    assert.equal(view.account, undefined, 'which account it ran on stays on the server');
    assert.equal(chats.chats.get('feature/dark').account.id, 'team', 'the chat remembers the account its conversation is on');
  } finally {
    cleanup();
  }
});

test('the chat\'s own conversation is copied over too when the account changes between messages', async () => {
  const { dir, chats, accounts, state, cleanup } = await setup();
  try {
    await chats.send('What did you build?', 'feature/dark');
    await settle(chats, 'feature/dark');
    assert.equal(chats.chats.get('feature/dark').account.id, 'personal');
    // The chat's conversation is in Personal's folder; the project now uses Team.
    state.current = accounts.team;
    await chats.send('And why?', 'feature/dark');
    const view = await settle(chats, 'feature/dark');
    assert.equal(view.error, null);
    const all = runs(dir);
    assert.equal(all.length, 3, 'no fresh start was needed');
    assert.match(all[2], /--resume s1/);
    assert.doesNotMatch(all[2], /--fork-session/);
    assert.match(all[2], new RegExp(`config: ${accounts.team.dir}`));
    assert.equal(view.fromBuild, true);
  } finally {
    cleanup();
  }
});

test('when the old account\'s conversation is gone, the chat starts afresh with what was built, as before', async () => {
  const { dir, chats, accounts, state, cleanup } = await setup();
  try {
    fs.rmSync(path.join(accounts.personal.dir, 'projects'), { recursive: true, force: true });
    state.current = accounts.team;
    await chats.send('What did you build?', 'feature/dark');
    const view = await settle(chats, 'feature/dark');
    assert.equal(view.error, null);
    assert.equal(view.fromBuild, false);
    const all = runs(dir);
    assert.match(all[1], /--resume s1 --fork-session/);
    assert.doesNotMatch(all[2], /--resume/);
  } finally {
    cleanup();
  }
});

test('one plain line says what happened when carrying a conversation to another account', () => {
  const dir = tmp();
  try {
    const cwd = path.join(dir, 'w');
    const personal = { id: 'personal', name: 'Personal', dir: path.join(dir, 'a') };
    const team = { id: 'team', name: 'Team', dir: path.join(dir, 'b') };
    const byId = (id) => ({ personal, team })[id] ?? null;
    assert.equal(carryToAccount({ sessionId: 's1', cwd, from: null, to: team, byId }), null, 'not known: nothing to do');
    assert.equal(carryToAccount({ sessionId: 's1', cwd, from: { id: 'team' }, to: team, byId }), null, 'same account');
    const missing = carryToAccount({ sessionId: 's1', cwd, from: { id: 'personal' }, to: team, byId });
    assert.equal(missing.copied, false);
    assert.match(missing.text, /Could not bring the earlier conversation over from Personal to Team/);
    const gone = carryToAccount({ sessionId: 's1', cwd, from: { id: 'old', name: 'Old' }, to: team, byId });
    assert.match(gone.text, /Old is no longer one of Branch Space's Claude accounts/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
