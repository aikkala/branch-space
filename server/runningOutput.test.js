// Run with: npm test
// While a command from the chat still runs, each message the person sends carries its output so far to Claude
// (the latest few hundred lines), clearly marked as still running, and the chat says so under the message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, duringBuildPrompt } from './chat.js';
import { RUNNING_CHARS, RUNNING_LINES, outputSoFar, runningNote, sawRunning } from './chatRuns.js';
import { sawRunningWords } from '../web/src/chatRun.js';

const numbered = (n, word = 'step') => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join('\n');

test('the output so far is trimmed to its latest few hundred lines', () => {
  assert.ok(RUNNING_LINES >= 200, 'a few hundred lines');
  const long = outputSoFar(`${numbered(1000)}\n`);
  assert.equal(long.shown, RUNNING_LINES);
  assert.equal(long.total, 1000);
  assert.equal(long.cut, true);
  assert.ok(long.text.startsWith(`step ${1000 - RUNNING_LINES + 1}\n`), 'starts at a whole line');
  assert.ok(long.text.endsWith('step 1000'), 'ends with the newest line');

  const short = outputSoFar('loading\nepoch 1 loss 0.9\n');
  assert.deepEqual(short, { text: 'loading\nepoch 1 loss 0.9', shown: 2, total: 2, cut: false });
  assert.deepEqual(outputSoFar(''), { text: '', shown: 0, total: 0, cut: false });

  // Very long lines don't fill Claude's view: at most RUNNING_CHARS characters, cut at a line's start.
  const wide = outputSoFar(Array.from({ length: 300 }, (_, i) => `${i}:${'x'.repeat(500)}`).join('\n'));
  assert.ok(wide.text.length <= RUNNING_CHARS);
  assert.match(wide.text, /^\d+:x/);
  assert.match(wide.text, /^299:x+$/m);
  assert.ok(wide.shown < 300 && wide.cut);
  // One single enormous line keeps its end.
  const one = outputSoFar('y'.repeat(RUNNING_CHARS * 2));
  assert.equal(one.text.length, RUNNING_CHARS);
});

test('Claude is told the latest output of a running command, marked as still running', () => {
  const now = 10_000_000;
  const note = runningNote([{ command: 'python simulate.py', output: `${numbered(5000, 'iteration')}\nWARNING: loss is nan\n`, startedAt: now - 2 * 3600_000 }], now);
  assert.match(note, /STILL RUNNING: `python simulate\.py` has been running for 2 h 0 min/);
  assert.match(note, new RegExp(`The latest ${RUNNING_LINES} lines of its output so far \\(earlier output left out; 5001 lines in all\\), the command still running:`));
  assert.match(note, /WARNING: loss is nan\n```/, 'the newest line is there');
  assert.match(note, /iteration 4999/);
  assert.doesNotMatch(note, /iteration 100\n/, 'the oldest lines are left out');
  assert.match(note, /not its end/);
  assert.match(note, /looks healthy/);

  // Short output is shown whole; one the console already shortened says earlier output was left out.
  assert.match(runningNote([{ command: 'npm run search', output: 'searching…\n', startedAt: now }], now), /All of its output so far \(1 line\), the command still running:\n```\nsearching…\n```/);
  assert.match(runningNote([{ command: 'npm run search', output: 'searching…\n', truncated: true, startedAt: now }], now), /The latest 1 line of its output so far \(earlier output left out\)/);
  assert.match(runningNote([{ command: 'sleep 99', output: '', startedAt: now }], now), /It has printed nothing yet/);
  assert.match(runningNote([{ command: 'bash nightly.sh', kind: 'later', output: 'go', startedAt: now }], now), /`bash nightly\.sh` \(it was set up in this chat to run by itself\)/);
  assert.equal(runningNote([], now), '');
});

test('the person\'s message notes that Claude saw the output so far, in plain words', () => {
  assert.deepEqual(sawRunning([]), {});
  assert.deepEqual(sawRunning([{ command: 'serve --token abc', output: numbered(1000) }]), { sawRunning: [{ command: 'serve --token [hidden]', lines: RUNNING_LINES }] });
  assert.equal(sawRunningWords(undefined), '');
  assert.equal(sawRunningWords([{ command: 'python simulate.py', lines: 300 }]), 'Sent with what python simulate.py has printed so far, while it still runs (its latest 300 lines).');
  assert.equal(sawRunningWords([{ command: 'sleep 99', lines: 0 }]), 'Sent with what sleep 99 has printed so far, while it still runs (it had printed nothing yet).');
  assert.equal(sawRunningWords([{ command: 'a', lines: 1 }, { command: 'b', lines: 2 }]), 'Sent with what 2 commands still running have printed so far.');
});

test('the side chat held while Claude still builds is told about running commands too', () => {
  const running = runningNote([{ command: 'python simulate.py', output: 'epoch 3', startedAt: 0 }], 1000);
  const turn = duringBuildPrompt({ text: 'How is the simulation doing?', branch: 'b', live: {}, running });
  assert.match(turn, /STILL RUNNING: `python simulate\.py`[\s\S]*epoch 3[\s\S]*---\n\nHow is the simulation doing\?$/);
  assert.doesNotMatch(duringBuildPrompt({ text: 'Hi', branch: 'b', live: {} }), /STILL RUNNING/);
});

// --- With a real chat: a command set up to run by itself is one "from this chat" too. ---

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

/** A stand-in for the claude CLI: run N replies with the contents of reply-N.txt (or "reply N"), and logs its input. */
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

const runsLog = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);

function until(chats, branch, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      chats.off('chat', listen);
      chats.consoles.off('console', listen2);
      fn(value);
    };
    const listen = (b) => {
      if (b === branch && check(chats.viewOf(branch))) done(resolve, chats.viewOf(branch));
    };
    const listen2 = () => listen(branch);
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.viewOf(branch)).slice(0, 1500)}`)), ms);
    chats.on('chat', listen);
    chats.consoles.on('console', listen2);
    listen(branch);
  });
}

const later = (view) => view.messages.filter((m) => m.role === 'later').at(-1);
const idle = (view) => view.status === 'idle';

test('a long command set up in the chat to run by itself: asking how it goes shows Claude its latest output', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-running-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  // A "simulation" that prints 500 lines, then a warning, then keeps running.
  fs.writeFileSync(path.join(work, 'sim.sh'), 'i=1; while [ $i -le 500 ]; do echo "iteration $i"; i=$((i+1)); done\necho "WARNING: energy drifting"\nsleep 30\necho never\n');
  let chats;
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'I will start it once the work is done.\n\n```when-done\nwait: work\nrun: bash sim.sh\n```');
    let status = 'question';
    chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, workStatus: () => status });
    await chats.send('start the simulation once the work is done', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && later(v));
    await chats.approveLater('main', later(view).id);
    status = 'done';
    await chats.checkLater();
    view = await until(chats, 'main', (v) => later(v).status === 'running' && later(v).consoleId);
    const consoleId = later(view).consoleId;
    await until(chats, 'main', () => /WARNING/.test(chats.consoles.get(consoleId)?.output ?? ''));

    await chats.send("how's it going?", 'main');
    view = await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 2');
    const told = runsLog(dir)[1];
    assert.match(told, /STILL RUNNING: `bash sim\.sh` \(it was set up in this chat to run by itself\)/);
    assert.match(told, new RegExp(`The latest ${RUNNING_LINES} lines of its output so far`));
    assert.match(told, /iteration 500\nWARNING: energy drifting\n```/);
    assert.doesNotMatch(told, /iteration 1\n/);
    const asked = view.messages.find((m) => m.role === 'user' && m.text === "how's it going?");
    assert.deepEqual(asked.sawRunning, [{ command: 'bash sim.sh', lines: RUNNING_LINES }]);
    assert.equal(later(view).status, 'running', 'it goes on running');
  } finally {
    chats?.consoles.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
