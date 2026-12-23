// Run with: npm test
// A ```job block names a command of the chat by the number Claude was told for it ("Command 3", see jobsNote and
// commandNumbers): the number it goes by in the chat, which a command kept as a job keeps (it is told as a Console job
// then, so the chat's other commands are told with gaps). The block must find that same command, never the one that
// happens to be third among the chat's jobs.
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
const claudeSaid = (v) => v.messages.filter((m) => m.role === 'claude');

test('"Command 3" in a job block is the command Claude was told as Command 3, also after a command was kept as a job', { skip: !posix && 'needs a POSIX shell', timeout: 40000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-actionnumbers-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const chats = new Chats(new Repo(await makeRepo(dir)), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, quickJobMs: 0 });
  try {
    const step = async (n, reply) => {
      fs.writeFileSync(path.join(dir, `reply-${n}.txt`), reply);
      await chats.send(`message ${n}`, 'main', { defaultBranch: 'main' });
      return until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === n && runsOf(v).every((r) => !r.checking));
    };
    const run = async (n, command, state) => {
      const v = await step(n, `Running it.\n\`\`\`run\n${command}\n\`\`\``);
      await chats.approveRun('main', runsOf(v)[n - 1].id);
      await until(chats, 'main', (x) => runsOf(x)[n - 1].status === state);
    };
    await run(1, 'echo a', 'done');
    await run(2, 'echo b', 'done');
    chats.keepAsJob('main', runsOf(chats.viewOf('main'))[1].id); // Command 2 is a Console job now
    await run(3, 'sleep 20; echo c', 'running');
    await run(4, 'sleep 20; echo d', 'running');
    const view = await step(5, 'Stopping it.\n```job stop\nCommand 3\n```');
    // (Claude was told the chat's commands by these numbers…)
    assert.match(runsLog(dir)[4], /Command 3: `sleep 20; echo c`/);
    assert.match(runsLog(dir)[4], /Command 4: `sleep 20; echo d`/);
    // (…and the card names that same command.)
    const card = view.messages.find((m) => m.role === 'job-action');
    assert.equal(card.status, 'asking', card.why);
    assert.equal(card.target.command, 'sleep 20; echo c');
    assert.equal(card.target.n, 3);
  } finally {
    chats.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
