// Run with: npm test
// The chat about a branch while Claude is still building it: a separate, read-only Claude answers, the build is
// left alone, and once it has finished the chat carries on in the builder's own conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, THINKING } from './chat.js';
import { Jobs, progressFromLog } from './jobs.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

/**
 * A stand-in for the claude CLI: records each run (cwd, args, stdin) in runs.log and replies "reply N", in the
 * session named in the file `session` (default "s1"). The file `reply` replaces the reply text.
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
sid=$(cat "${dir}/session" 2>/dev/null || echo s1)
{ echo "=== run $n"; echo "cwd: $(pwd)"; echo "args: $*"; echo "connectors: \${ENABLE_CLAUDEAI_MCP_SERVERS:-on}"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"'$sid'"}'
if [ -e "${dir}/reply" ]; then r=$(cat "${dir}/reply"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"'$sid'"}'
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

const runs = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);
const cwdOf = (run) => run.match(/cwd: (.*)/)[1];
const stdinOf = (run) => run.split('stdin:')[1];

/** A project with a branch Claude is building right now: its folder has a commit and a change not committed yet. */
async function building(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  const startSha = (await git(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout.trim();
  const repo = new Repo(repoDir);
  const dataDir = path.join(dir, 'data');
  const jobs = new Jobs(repo, dataDir);
  const worktree = jobs.worktreeFor('feature/dark');
  await git(['worktree', 'add', '-q', '-b', 'feature/dark', worktree, 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(worktree, 'theme.css'), 'body { background: black }');
  await git(['add', '.'], { cwd: worktree });
  await commit(worktree, 'Dark background');
  fs.writeFileSync(path.join(worktree, 'half-done.css'), 'a { color:');
  const log = path.join(dataDir, 'logs', 'feature_dark.jsonl');
  fs.writeFileSync(
    log,
    [
      { type: 'system', subtype: 'init', session_id: 'build-1' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'I will add a dark theme.' }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'half-done.css' } }] } },
    ].map((e) => JSON.stringify(e)).join('\n') + '\n',
  );
  const job = { branch: 'feature/dark', base: 'main', baseSha: startSha, startSha, kind: 'task', status: 'running', prompt: 'Add a dark theme', worktree, log, sessionId: 'build-1', activity: 'Write: half-done.css' };
  jobs.jobs.set('feature/dark', job);
  return { repoDir, repo, dataDir, jobs, job, worktree };
}

test("a job's log gives its latest steps", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-live-'));
  try {
    const log = path.join(dir, 'log.jsonl');
    const lines = [{ type: 'system', subtype: 'init', session_id: 'x' }, 'not json'];
    for (let i = 0; i < 50; i++) lines.push({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: `f${i}.js` } }] } });
    lines.push({ type: 'assistant', message: { content: [{ type: 'text', text: 'Now   the tests.' }] } });
    fs.writeFileSync(log, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
    const steps = progressFromLog(log);
    assert.equal(steps.length, 40);
    assert.equal(steps.at(-1), 'Said: Now the tests.');
    assert.equal(steps.at(-2), 'Reading f49.js');
    assert.deepEqual(progressFromLog(path.join(dir, 'missing')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('while Claude builds a branch, its chat goes to a separate read-only Claude that sees the work in progress', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-live-'));
  try {
    const { repo, dataDir, jobs, job, worktree } = await building(dir);
    const chats = new Chats(repo, dataDir, { bin: fakeClaude(dir), buildSession: (b) => jobs.buildSession(b), building: (b) => jobs.liveWork(b), addTask: () => ({ id: 't1', title: 'T', prompt: 'P' }) });
    const headBefore = (await git(['rev-parse', 'HEAD'], { cwd: worktree })).stdout.trim();
    const statusBefore = (await git(['status', '--porcelain'], { cwd: worktree })).stdout;
    const jobBefore = JSON.stringify(job);

    // The chat is usable: the message is taken, not refused.
    fs.writeFileSync(path.join(dir, 'session'), 'side-1');
    const started = await chats.send('How is it going?', 'feature/dark', { defaultBranch: 'main' });
    assert.equal(started.status, 'thinking');
    assert.equal(chats.usesFolder('feature/dark'), false, "the side chat doesn't hold the branch's folder");
    assert.equal(jobs.folderBusy('feature/dark'), null);
    let view = await settle(chats, 'feature/dark');
    assert.equal(view.error, null);
    assert.deepEqual(view.messages.map((m) => [m.role, m.text, m.duringBuild]), [
      ['user', 'How is it going?', true],
      ['claude', 'reply 1', true],
    ]);

    const [first] = runs(dir);
    // A separate conversation: not the builder's session, in a folder of its own, only reading the builder's folder.
    assert.doesNotMatch(first, /--resume/);
    assert.doesNotMatch(first, /--fork-session/);
    assert.doesNotMatch(first, /build-1/);
    assert.notEqual(cwdOf(first), worktree);
    assert.match(first, new RegExp(`--add-dir ${worktree.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(first, /--disallowedTools \S*Bash\S*Edit\S*Write/);
    assert.match(first, /--allowedTools WebSearch,Read\(\/\/[^,]*tasks\.json\),WebFetch\(domain:/);
    assert.doesNotMatch(first, /--allowedTools \S*(?<!\()Read(?!\()/);
    assert.match(first, /chat-guard\.js/, 'its reads and fetches are checked by the guard hook too');
    // Like every chat, it starts without MCP servers or claude.ai connectors.
    assert.match(first, /--strict-mcp-config\n/);
    assert.match(first, /connectors: false/);
    // It is told the work isn't finished, that it can't change anything nor reach the builder, and how far it got.
    assert.match(first, /NOT finished yet/);
    assert.match(first, /You can NOT change anything/);
    assert.match(first, /cannot pass messages or instructions to the\s+builder/);
    const said = stdinOf(first);
    assert.match(said, /Add a dark theme/);
    assert.match(said, /What it is doing now: Write: half-done.css/);
    assert.match(said, /Said: I will add a dark theme\./);
    assert.match(said, /Dark background/, 'the commits so far');
    assert.match(said, /\?\? half-done\.css/, 'the change not committed yet');
    assert.ok(said.trim().endsWith('How is it going?'));

    // The next side message continues the side conversation, never the builder's.
    fs.writeFileSync(path.join(dir, 'reply'), JSON.stringify('Looks fine.\n\n```run\nnpm test\n```'));
    await chats.send('And the colours?', 'feature/dark');
    view = await settle(chats, 'feature/dark');
    const second = runs(dir)[1];
    assert.match(second, /--resume side-1/);
    assert.doesNotMatch(second, /build-1/);
    assert.equal(cwdOf(second), cwdOf(first));
    assert.match(stdinOf(second), /Said: I will add a dark theme\./, 'each message has the latest progress');
    assert.ok(!view.messages.some((m) => m.role === 'run'), 'no commands from the side chat: they would run in the builder\'s folder');
    assert.equal(view.messages.length, 4);
    fs.rmSync(path.join(dir, 'reply'));

    // The build was left alone: same commit, same uncommitted change, same job record, still running.
    assert.equal((await git(['rev-parse', 'HEAD'], { cwd: worktree })).stdout.trim(), headBefore);
    assert.equal((await git(['status', '--porcelain'], { cwd: worktree })).stdout, statusBefore);
    assert.equal(fs.readFileSync(path.join(worktree, 'half-done.css'), 'utf8'), 'a { color:');
    assert.equal(JSON.stringify(job), jobBefore);
    assert.equal(jobs.isRunning('feature/dark'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('once the build has finished, the chat continues the builder\'s conversation and hands it the side chat', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-live-'));
  try {
    const { repo, repoDir, dataDir, jobs, job, worktree } = await building(dir);
    const opts = { bin: fakeClaude(dir), buildSession: (b) => jobs.buildSession(b), building: (b) => jobs.liveWork(b) };
    const chats = new Chats(repo, dataDir, opts);
    fs.writeFileSync(path.join(dir, 'session'), 'side-1');
    await chats.send('Why black?', 'feature/dark', { defaultBranch: 'main' });
    await settle(chats, 'feature/dark');
    const sideFolder = cwdOf(runs(dir)[0]);
    assert.ok(fs.existsSync(sideFolder));

    // The build finishes (its folder is put away, as Jobs.finish does).
    await git(['add', '-A'], { cwd: worktree });
    await commit(worktree, 'WIP');
    await git(['worktree', 'remove', '--force', worktree], { cwd: repoDir });
    Object.assign(job, { status: 'done', summary: 'Added a dark theme.' });
    assert.equal(await jobs.liveWork('feature/dark'), null);

    // Kept across a restart meanwhile.
    const again = new Chats(repo, dataDir, opts);
    assert.equal(again.viewOf('feature/dark').messages.length, 2);
    fs.writeFileSync(path.join(dir, 'session'), 'chat-1');
    await again.send('So what did you do?', 'feature/dark');
    let view = await settle(again, 'feature/dark');
    assert.equal(view.error, null);
    const after = runs(dir)[1];
    // The builder's own conversation, as after any build, now that it isn't running.
    assert.match(after, /--resume build-1 --fork-session/);
    assert.match(after, /Your work above is finished/);
    assert.equal(cwdOf(after), worktree);
    // …given what was said meanwhile, as background.
    const said = stdinOf(after);
    assert.match(said, /While you were still working on the branch/);
    assert.match(said, /Person: Why black\?\n\nHelper: reply 1/);
    assert.ok(said.trim().endsWith('So what did you do?'));
    assert.equal(view.fromBuild, true);
    // The side chat stays in the history, marked as said during the build.
    assert.deepEqual(view.messages.map((m) => [m.role, !!m.duringBuild]), [['user', true], ['claude', true], ['user', false], ['claude', false]]);
    assert.ok(view.messages.slice(0, 2).every((m) => m.handedOver));
    assert.ok(!fs.existsSync(sideFolder), 'the side conversation is put away');

    // Only once: the next message continues the chat's session without repeating it.
    await again.send('Thanks', 'feature/dark');
    view = await settle(again, 'feature/dark');
    const next = runs(dir)[2];
    assert.match(next, /--resume chat-1/);
    assert.doesNotMatch(stdinOf(next), /While you were still working/);

    // A conversation told afresh (no session to continue) marks those messages in its transcript.
    const fresh = await import('./chat.js').then((m) => m.turnPrompt({ text: 'x', branch: 'feature/dark', history: view.messages }));
    assert.match(fresh, /Person \(while the work was still going on\): Why black\?/);
    assert.match(fresh, /Helper \(while the work was still going on\): reply 1/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('while Claude gets going the chat is marked as thinking (the page shows its thinking words), new or not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-label-'));
  try {
    const { repo, dataDir, jobs, job } = await building(dir);
    const chats = new Chats(repo, dataDir, { bin: fakeClaude(dir), buildSession: (b) => jobs.buildSession(b), building: (b) => jobs.liveWork(b) });
    // The first side chat message of an empty chat: a new conversation.
    const first = await chats.send('How is it going?', 'feature/dark', { defaultBranch: 'main' });
    assert.equal(first.status, 'thinking');
    assert.equal(first.activity, THINKING);
    await settle(chats, 'feature/dark');
    // The next one continues the side conversation.
    const second = await chats.send('And now?', 'feature/dark', { defaultBranch: 'main' });
    assert.equal(second.activity, THINKING);
    await settle(chats, 'feature/dark');
    // After the build, the chat continues (earlier messages exist).
    job.status = 'done';
    jobs.jobs.delete('feature/dark');
    const third = await chats.send('Thanks', 'feature/dark', { defaultBranch: 'main' });
    assert.equal(third.activity, THINKING);
    for (const view of [first, second, third]) assert.doesNotMatch(String(view.activity), /Starting Claude|reading your message/);
    await settle(chats, 'feature/dark');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the side chat while Claude builds may read the folders outside the project allowed in Settings → Project too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-live-'));
  try {
    const { repo, dataDir, jobs } = await building(dir);
    const extra = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-extra-')));
    try {
      const chats = new Chats(repo, dataDir, { bin: fakeClaude(dir), buildSession: (b) => jobs.buildSession(b), building: (b) => jobs.liveWork(b), readFolders: () => [extra] });
      await chats.send('Does it use the dataset?', 'feature/dark', { defaultBranch: 'main' });
      assert.equal((await settle(chats, 'feature/dark')).error, null);
      const [first] = runs(dir);
      assert.ok(first.includes(`--add-dir ${extra} `), 'one more --add-dir');
      assert.ok(first.includes(`Folders chat Claude may read): ${extra}.`), 'named in its instructions');
      const allow = first.match(/chat-guard\.js ([A-Za-z0-9_-]+)/)[1];
      assert.ok(JSON.parse(Buffer.from(allow, 'base64url').toString()).folders.includes(extra), 'and in the guard\'s list');
    } finally {
      fs.rmSync(extra, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
