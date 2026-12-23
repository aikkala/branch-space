// Run with: npm test
// Approving a command or job card (Chats.approveRun) looks at its folder, branch and dependencies before it acts, which
// takes a moment. Approved twice meanwhile (the same card open in two tabs or on the phone and the computer, or "Start
// now" pressed in one and "Add to queue" in the other), it must still run once: the second approval is refused.
// And a card the app was still looking at when it stopped is looked at again once it is back, so it can be approved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';

const posix = process.platform !== 'win32';

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  return repoDir;
}

/** A stand-in for the claude CLI: reply N is reply-N.txt (or "reply N"); logs its input. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/reply-$n.txt" ]; then r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply-$n.txt"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

const runsLog = (dir) => {
  try {
    return fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);
  } catch {
    return [];
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function until(chats, branch, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      chats.off('chat', listen);
      fn(value);
    };
    const listen = (b) => {
      if (b === branch && check(chats.viewOf(branch))) done(resolve, chats.viewOf(branch));
    };
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.viewOf(branch)).slice(0, 2000)}`)), ms);
    chats.on('chat', listen);
    listen(branch);
  });
}

const runsOf = (v) => v.messages.filter((m) => m.role === 'run');
const idle = (v) => v.status === 'idle';
const ready = (v) => idle(v) && runsOf(v).length > 0 && runsOf(v).every((r) => !r.checking);

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-twice-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'wait.sh'), 'sleep 1\necho waited\n');
  const repoDir = await makeRepo(dir);
  const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, quickJobMs: 0 });
  return { dir, chats };
}

test('a job approved twice at once goes into the queue once, with one Console job', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, chats } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Queueing it.\n```job name="wait"\nbash wait.sh\n```');
    await chats.send('run it as a job', 'main', { defaultBranch: 'main' });
    const view = await until(chats, 'main', ready);
    const id = runsOf(view)[0].id;
    const tries = await Promise.allSettled([chats.approveRun('main', id, { queue: true }), chats.approveRun('main', id, { queue: true })]);
    assert.deepEqual(tries.map((t) => t.status).sort(), ['fulfilled', 'rejected']);
    assert.match(tries.find((t) => t.status === 'rejected').reason.message, /already dealt with/);
    assert.equal(chats.jobs.list().length, 1, 'one job');
    assert.equal(chats.console.list().length, 1, 'one Console job');
  } finally {
    chats.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a job started in one place and added to the queue in another at the same time runs once', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, chats } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Here it is.\n```job name="wait"\nbash wait.sh\n```');
    await chats.send('run it as a job', 'main', { defaultBranch: 'main' });
    const view = await until(chats, 'main', ready);
    const id = runsOf(view)[0].id;
    const tries = await Promise.allSettled([chats.approveRun('main', id), chats.approveRun('main', id, { queue: true })]);
    assert.equal(tries.filter((t) => t.status === 'fulfilled').length, 1);
    await sleep(300);
    assert.equal(chats.jobs.list().length, 1, 'one job');
  } finally {
    chats.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a card still being looked at when the app stopped is looked at again after the restart, and can then be approved', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, chats } = await setup();
  let again = null;
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Running it.\n```run\nbash wait.sh\n```');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    await until(chats, 'main', ready);
    // As saved when the app stopped while the card was still being looked at.
    const saved = JSON.parse(fs.readFileSync(chats.file, 'utf8'));
    saved.main.messages = saved.main.messages.map((m) => (m.role === 'run' ? { ...m, checking: true } : m));
    fs.writeFileSync(chats.file, JSON.stringify(saved));
    chats.jobs.endAll();
    again = new Chats(chats.repo, path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => path.join(dir, 'work'), quickJobMs: 0 });
    const view = await until(again, 'main', (v) => runsOf(v)[0]?.checking === false, 5000);
    assert.equal(runsOf(view)[0].status, 'asking', 'it still waits for the person');
    await again.approveRun('main', runsOf(view)[0].id);
    await until(again, 'main', (v) => runsOf(v)[0].status === 'done');
  } finally {
    again?.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
