// Run with: npm test — carrying Claude's saved conversation over when stopped work carries on on another account.
// Temporary folders stand in for the accounts' Claude settings folders; the real ~/.claude is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';
import { setAccountLookup } from './claude.js';
import { projectAccount, listAccounts } from './accounts.js';
import { carryConversation, claudeConfigDir, conversationFolderName, findConversation } from './carryConversation.js';
import { carryOverText, switchNote } from '../web/src/usageStop.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-carry-'));

/** Saves a conversation the way Claude Code does, in the settings folder `configDir`, for work in `cwd`. */
function saveConversation(configDir, cwd, sessionId, text = '{"type":"user"}\n') {
  const folder = path.join(configDir, 'projects', conversationFolderName(cwd));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, `${sessionId}.jsonl`), text);
  return path.join(folder, `${sessionId}.jsonl`);
}

test('the conversation folder is named after the working folder, every character other than a letter or digit made "-"', () => {
  assert.equal(conversationFolderName('/home/me/.branch-space/w/feature_keep-it'), '-home-me--branch-space-w-feature-keep-it');
});

test('the settings folder of an account: its own, else what Claude Code uses by itself', () => {
  assert.equal(claudeConfigDir({ id: 'team', dir: '/x/.claude-team' }, { env: {}, home: '/h' }), '/x/.claude-team');
  assert.equal(claudeConfigDir({ id: 'default', dir: null }, { env: {}, home: '/h' }), path.join('/h', '.claude'));
  assert.equal(claudeConfigDir({ id: 'default', dir: null }, { env: { CLAUDE_CONFIG_DIR: '/elsewhere' }, home: '/h' }), '/elsewhere');
});

test('the conversation is copied to the same place in the new account\'s folder, and the old account keeps its copy', () => {
  const dir = tmp();
  try {
    const cwd = path.join(dir, 'worktrees', 'feature_dark');
    const from = { id: 'personal', name: 'Personal', dir: path.join(dir, 'claude-personal') };
    const to = { id: 'team', name: 'Team', dir: path.join(dir, 'claude-team') };
    const source = saveConversation(from.dir, cwd, 'abc-123', 'the conversation\n');
    fs.mkdirSync(path.join(path.dirname(source), 'abc-123', 'tool-results'), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(source), 'abc-123', 'tool-results', 'out.txt'), 'long output');

    const carried = carryConversation({ sessionId: 'abc-123', cwd, from, to });
    assert.equal(carried.copied, true);
    const copy = path.join(to.dir, 'projects', conversationFolderName(cwd), 'abc-123.jsonl');
    assert.equal(carried.file, copy);
    assert.equal(fs.readFileSync(copy, 'utf8'), 'the conversation\n');
    assert.equal(fs.readFileSync(source, 'utf8'), 'the conversation\n', 'copied, not moved');
    assert.equal(fs.readFileSync(path.join(path.dirname(copy), 'abc-123', 'tool-results', 'out.txt'), 'utf8'), 'long output');
    assert.equal(findConversation(to.dir, 'abc-123', cwd), copy, 'Claude Code on the new account finds it there');

    // Found in a folder named differently (as Claude Code may for a long path): copied to that same place.
    const odd = path.join(from.dir, 'projects', 'shortened-name');
    fs.mkdirSync(odd, { recursive: true });
    fs.writeFileSync(path.join(odd, 'def-456.jsonl'), 'other\n');
    const again = carryConversation({ sessionId: 'def-456', cwd, from, to });
    assert.equal(again.file, path.join(to.dir, 'projects', 'shortened-name', 'def-456.jsonl'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nothing is copied for the same account, a missing conversation or an odd session id', () => {
  const dir = tmp();
  try {
    const cwd = path.join(dir, 'w');
    const from = { id: 'personal', name: 'Personal', dir: path.join(dir, 'a') };
    const to = { id: 'team', name: 'Team', dir: path.join(dir, 'b') };
    saveConversation(from.dir, cwd, 's1');
    assert.deepEqual(carryConversation({ sessionId: 's1', cwd, from, to: from }), { same: true });
    assert.deepEqual(carryConversation({ sessionId: 's1', cwd, from, to: { ...to, dir: from.dir } }), { same: true }, 'one folder under two names');
    const missing = carryConversation({ sessionId: 'gone', cwd, from, to });
    assert.equal(missing.copied, false);
    assert.match(missing.reason, /isn't in Personal's Claude folder/);
    assert.equal(carryConversation({ sessionId: '../../etc/passwd', cwd, from, to }).copied, false);
    assert.equal(carryConversation({ sessionId: 's1', cwd, from: null, to }).copied, false);
    assert.ok(!fs.existsSync(to.dir), 'nothing was made in the new account\'s folder');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Carrying on a job stopped by the usage limit ----

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

/**
 * A stand-in for the claude CLI that keeps its conversations like Claude Code: in $CLAUDE_CONFIG_DIR/projects/<the
 * working folder, made a name>/s1.jsonl. Asked to resume a conversation it doesn't have there, it fails at once
 * ("No conversation found"). If the file `limit` exists it stops at the usage limit.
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
echo work > "work-$n.txt"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Working"}]}}'
if [ -e "${dir}/limit" ]; then echo '{"type":"result","is_error":true,"result":"Claude AI usage limit reached"}'; exit 1; fi
echo '{"type":"result","result":"All done"}'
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

/** Branch Space with two accounts, Personal and Team, each with its own (temporary) Claude settings folder. */
async function setup() {
  const dir = tmp();
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(dir);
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
  const jobs = new Jobs(new Repo(repoDir), path.join(dir, 'data'));
  const cleanup = () => {
    setAccountLookup((project) => projectAccount(project), (id) => listAccounts(undefined, { withPending: true }).find((a) => a.id === id) ?? null);
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, jobs, accounts, state, cleanup };
}

/** Work on feature/dark that Claude's usage limit stopped on Personal. */
async function stoppedOnPersonal({ dir, jobs }) {
  fs.writeFileSync(path.join(dir, 'limit'), '');
  const done = ended(jobs, 'feature/dark');
  await jobs.start({ branch: 'feature/dark', base: 'main', prompt: 'Add a dark mode' });
  const first = await done;
  assert.equal(first.status, 'limit');
  assert.equal(first.account.id, 'personal');
  fs.rmSync(path.join(dir, 'limit'));
  return first;
}

const notes = (job) => fs.readFileSync(job.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'branch-space').map((e) => e.text);

test('continued on another account, Claude picks up its earlier conversation there; the old account keeps its copy', async () => {
  const ctx = await setup();
  const { dir, jobs, accounts, state, cleanup } = ctx;
  try {
    const first = await stoppedOnPersonal(ctx);
    const original = findConversation(accounts.personal.dir, 's1', first.worktree);
    assert.ok(original, 'the stand-in saved its conversation in Personal\'s folder');
    assert.equal(findConversation(accounts.team.dir, 's1', first.worktree), null);

    state.current = accounts.team;
    const done = ended(jobs, 'feature/dark');
    await jobs.continueOn({ branch: 'feature/dark' });
    const second = await done;
    assert.equal(second.status, 'done');
    assert.equal(second.resumed, true, 'the earlier conversation was picked up');
    assert.equal(second.account.id, 'team');

    const all = runs(dir);
    assert.equal(all.length, 2, 'no fresh start was needed');
    assert.match(all[1], /--resume s1/);
    assert.match(all[1], new RegExp(`config: ${accounts.team.dir}`));
    assert.ok(findConversation(accounts.team.dir, 's1', first.worktree), 'the conversation is in Team\'s folder');
    assert.equal(fs.readFileSync(original, 'utf8'), '{"run":1}\n', 'Personal\'s copy is still there, as it was');
    assert.ok(notes(second).some((t) => /copied its earlier conversation there from Personal/.test(t)), 'the log says so');
  } finally {
    cleanup();
  }
});

test('when the conversation can\'t be found on the old account, Claude starts afresh on the new one and the log says why', async () => {
  const ctx = await setup();
  const { dir, jobs, accounts, state, cleanup } = ctx;
  try {
    const first = await stoppedOnPersonal(ctx);
    fs.rmSync(path.join(accounts.personal.dir, 'projects'), { recursive: true, force: true });

    state.current = accounts.team;
    const done = ended(jobs, 'feature/dark');
    await jobs.continueOn({ branch: 'feature/dark' });
    const second = await done;
    assert.equal(second.status, 'done');
    assert.equal(second.resumed, false, 'a fresh conversation');
    const all = runs(dir);
    assert.match(all[1], /--resume s1/);
    assert.doesNotMatch(all[2], /--resume/, 'then started afresh with the task');
    assert.ok(notes(second).some((t) => /Could not bring the earlier conversation over from Personal to Team: its saved conversation isn't in Personal's Claude folder/.test(t)));
    assert.ok(notes(second).some((t) => /starting a fresh one/.test(t)));
    assert.equal(first.worktree, second.worktree, 'on the same branch, with its work');
  } finally {
    cleanup();
  }
});

test('continued on the same account, nothing is copied', async () => {
  const ctx = await setup();
  const { dir, jobs, accounts, cleanup } = ctx;
  try {
    await stoppedOnPersonal(ctx);
    const done = ended(jobs, 'feature/dark');
    await jobs.continueOn({ branch: 'feature/dark' });
    const second = await done;
    assert.equal(second.resumed, true);
    assert.equal(runs(dir).length, 2);
    assert.ok(!fs.existsSync(accounts.team.dir), 'Team\'s folder was never touched');
    assert.ok(!notes(second).some((t) => /conversation over|copied its earlier conversation/.test(t)));
  } finally {
    cleanup();
  }
});

// ---- What the page says ----

test('where continuing on another account is offered, one line says Claude picks up its conversation there, or starts fresh keeping the work', () => {
  assert.equal(
    carryOverText('Team'),
    "Claude picks up its earlier conversation on Team; if it can't, it starts fresh but keeps all the work on the branch.",
  );
  const note = switchNote({ from: { id: 'default', name: 'Default' }, running: 0, stopped: [{ branch: 'feature/dark' }] }, 'Team');
  assert.equal(note.carry, carryOverText('Team'), 'under the account picker, next to "Continue it on Team"');
  assert.equal(switchNote({ from: null, running: 1, stopped: [] }, 'Team').carry, null, 'nothing stopped: nothing to carry on');
});
