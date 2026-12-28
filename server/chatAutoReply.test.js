// Run with: npm test
// When a command the person approved in a chat finishes quickly, Claude replies by itself (see Chats.replyByItself):
// once for commands that end close together, never for long ones, never while it replies already, and never set off by
// a reply it gave by itself without the person approving something in between.
// Likewise once the person has answered every card where Claude asked for access (a folder to read): one reply by itself,
// told what was allowed and what wasn't, unless the person wrote since the card appeared (see Chats.noteAccessAnswered).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { AUTO_REPLY_TEXT, Chats, GATHER_MS, QUICK_JOB_MS, accessAnsweredText } from './chat.js';
import { autoReplyWhy, autoReplyWords } from '../web/src/chatRun.js';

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

/**
 * A stand-in for the claude CLI: reply N is reply-N.txt (or "reply N"); logs its input. With a file `slow-claude`
 * in `dir`, it takes as many seconds as that file says to reply.
 */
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
if [ -e "${dir}/slow-claude" ]; then sleep "$(cat "${dir}/slow-claude")"; fi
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
const claudeSaid = (v) => v.messages.filter((m) => m.role === 'claude');
const ready = (v) => idle(v) && runsOf(v).length > 0 && runsOf(v).every((r) => !r.checking);

/** A chat on `main` whose commands run in `work`, replying by itself after `quickJobMs`, gathering for `gatherMs`. */
async function setup({ quickJobMs = 5000, gatherMs = 300 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-autoreply-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'quick.sh'), 'echo quick done\n');
  fs.writeFileSync(path.join(work, 'other.sh'), 'echo other done\n');
  fs.writeFileSync(path.join(work, 'wait.sh'), 'sleep 1\necho waited\n');
  fs.writeFileSync(path.join(work, 'short.sh'), 'sleep 0.4\necho short done\n');
  const repoDir = await makeRepo(dir);
  const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, quickJobMs, gatherMs });
  return { dir, work, chats };
}

test('the time limit and the gathering wait are named, and the note says plainly why Claude spoke', () => {
  assert.equal(QUICK_JOB_MS, 60_000);
  assert.ok(GATHER_MS >= 1000 && GATHER_MS <= 5000);
  assert.match(AUTO_REPLY_TEXT, /not a message from the person/);
  assert.match(AUTO_REPLY_TEXT, /the person approves it first/);
  assert.equal(autoReplyWords(null), '');
  assert.equal(autoReplyWords({ commands: 1 }), 'After the command finished');
  assert.equal(autoReplyWords({ commands: 2 }), 'After the 2 commands finished');
  assert.equal(autoReplyWords({ files: 1 }), 'When the files were ready');
  assert.equal(autoReplyWords({ files: 1, unfinished: 1 }), "When the files couldn't be finished");
  assert.equal(autoReplyWords({ files: 2, unfinished: 1 }), 'After the work you started ended');
  assert.equal(autoReplyWords({ files: 1, commands: 1 }), 'After the work you started ended');
  assert.match(autoReplyWhy({ commands: 1 }), /finished within a minute/);
  assert.match(autoReplyWhy({ files: 1 }), /the files you had Claude make/);
});

test('a quick command gets one reply by itself, told as with a message, and marked as such', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, chats } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Let me run it.\n```run\nbash quick.sh\n```');
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'It printed "quick done", so it works.');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', ready);
    await chats.approveRun('main', runsOf(view)[0].id);
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    const auto = claudeSaid(view)[1];
    assert.equal(auto.text, 'It printed "quick done", so it works.');
    assert.deepEqual(auto.autoReply, { commands: 1 });
    assert.equal(view.messages.filter((m) => m.role === 'user').length, 1, 'no message of the person\'s was made up');
    const told = runsLog(dir)[1];
    assert.ok(told.includes(AUTO_REPLY_TEXT), 'Claude is told why it replies');
    assert.match(told, /Command 1: `bash quick\.sh`[^\n]*finished OK \(exit code 0\) after \d+ s\. \(This is new to you\.\)/);
    assert.match(told, /quick done/);
    assert.match(told, /Its full output \(1 line\) is in \S+\.txt/);
    assert.equal(chats.jobs.get(runsOf(view)[0].jobId).told, true);

    // Only one: nothing more by itself, and the next message doesn't tell it as new again.
    await sleep(800);
    assert.equal(runsLog(dir).length, 2);
    await chats.send('thanks', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 3);
    assert.doesNotMatch(runsLog(dir)[2], /This is new to you/);
    assert.equal(claudeSaid(chats.viewOf('main'))[2].autoReply, undefined, 'a reply to the person isn\'t marked');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a command that runs past the time limit never gets a reply by itself; it goes with the next message', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, chats } = await setup({ quickJobMs: 500, gatherMs: 200 });
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Running it.\n```run\nbash wait.sh\n```');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', ready);
    await chats.approveRun('main', runsOf(view)[0].id);
    view = await until(chats, 'main', (v) => runsOf(v)[0].status === 'done');
    await sleep(700);
    assert.equal(runsLog(dir).length, 1, 'Claude was not asked to reply');
    assert.equal(claudeSaid(chats.viewOf('main')).length, 1);
    await chats.send('how did it go?', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    assert.match(runsLog(dir)[1], /`bash wait\.sh`[^\n]*finished OK[^\n]*This is new to you/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commands of one reply that finish close together get one reply by itself for all of them', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, chats } = await setup({ gatherMs: 300 });
  try {
    // (The second runs after the first and takes longer than the gathering wait, but within the time limit.)
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Two things:\n```run\nbash quick.sh\n```\n```run\nbash wait.sh\n```');
    await chats.send('run both', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', ready);
    const [a, b] = runsOf(view);
    await chats.approveRun('main', a.id);
    await chats.approveRun('main', b.id);
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    assert.deepEqual(claudeSaid(view)[1].autoReply, { commands: 2 });
    await sleep(800);
    assert.equal(runsLog(dir).length, 2, 'one reply, not one each');
    const told = runsLog(dir)[1];
    assert.match(told, /Command 1: `bash quick\.sh`[^\n]*This is new to you/);
    assert.match(told, /Command 2: `bash wait\.sh`[^\n]*finished OK[^\n]*This is new to you/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no reply by itself while Claude is replying already, or when the person writes first: the next message tells it', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, chats } = await setup({ gatherMs: 600 });
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Running it.\n```run\nbash short.sh\n```');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', ready);
    // The command ends while Claude replies to the person's next message.
    await chats.approveRun('main', runsOf(view)[0].id);
    fs.writeFileSync(path.join(dir, 'slow-claude'), '1.5');
    await chats.send('meanwhile, a question', 'main');
    assert.equal(chats.viewOf('main').status, 'thinking');
    view = await until(chats, 'main', (v) => runsOf(v)[0].status === 'done');
    assert.equal(view.status, 'thinking', 'it ended while Claude was replying');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    fs.rmSync(path.join(dir, 'slow-claude'));
    await sleep(1000);
    assert.equal(runsLog(dir).length, 2, 'no second reply by itself');
    await chats.send('so?', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 3);
    assert.match(runsLog(dir)[2], /`bash short\.sh`[^\n]*finished OK[^\n]*This is new to you/);

    // A quick one whose result the person asks about before the reply by itself starts: only their message is answered.
    fs.writeFileSync(path.join(dir, 'reply-4.txt'), 'Running it.\n```run\nbash quick.sh\n```');
    await chats.send('run the quick one', 'main');
    view = await until(chats, 'main', (v) => ready(v) && runsOf(v).length === 2);
    await chats.approveRun('main', runsOf(view)[1].id);
    await until(chats, 'main', (v) => runsOf(v)[1].status === 'done');
    await chats.send('did it run?', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 5);
    await sleep(1000);
    assert.equal(runsLog(dir).length, 5);
    assert.match(runsLog(dir)[4], /`bash quick\.sh`[^\n]*This is new to you/);
    assert.ok(!claudeSaid(chats.viewOf('main')).some((m) => m.autoReply));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a reply by itself never sets off another by itself; a command the person approves after it may, once', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, chats } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Running it.\n```run\nbash quick.sh\n```');
    // Its reply by itself asks for the always-allowed command again (it runs without asking) and for another one.
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'Again, and one more:\n```run\nbash quick.sh\n```\n```run\nbash other.sh\n```');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', ready);
    await chats.approveRun('main', runsOf(view)[0].id, { always: true });
    view = await until(chats, 'main', (v) => idle(v) && runsOf(v).length === 3 && runsOf(v)[1].status === 'done' && !runsOf(v)[2].checking);
    assert.ok(claudeSaid(view)[1].autoReply);
    assert.equal(runsOf(view)[1].auto, true, 'it ran without the person');
    assert.equal(runsOf(view)[1].fromAutoReply, true);
    assert.equal(runsOf(view)[2].status, 'asking', 'the other one waits for the person');
    await sleep(900);
    assert.equal(runsLog(dir).length, 2, 'no reply by itself after a command nobody approved');

    // The person approves the other one: its result gets a reply by itself again.
    await chats.approveRun('main', runsOf(view)[2].id);
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 3);
    assert.ok(claudeSaid(view)[2].autoReply);
    assert.match(runsLog(dir)[2], /`bash other\.sh`[^\n]*This is new to you/);
    await sleep(900);
    assert.equal(runsLog(dir).length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a command moved to the Console still gets a reply by itself; one the person runs in the Console doesn\'t', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, chats } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Running it.\n```run\nbash short.sh\n```');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', ready);
    await chats.approveRun('main', runsOf(view)[0].id);
    view = await until(chats, 'main', (v) => runsOf(v)[0].status === 'running');
    chats.moveToConsole('main', runsOf(view)[0].id);
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    assert.ok(claudeSaid(view)[1].autoReply);
    assert.match(runsLog(dir)[1], /`bash short\.sh`/);
    assert.match(runsLog(dir)[1], /Run 1 \(the latest\)[^\n]*finished OK[^\n]*This is new to you/, 'told in the Console\'s tabs');

    const { job } = await chats.consoleRun({ command: 'bash quick.sh', branch: 'main', defaultBranch: 'main' });
    await new Promise((resolve) => {
      const look = () => chats.jobs.get(job.id)?.status !== 'running' && (chats.jobs.off('job', look), resolve());
      chats.jobs.on('job', look);
      look();
    });
    await sleep(800);
    assert.equal(runsLog(dir).length, 2, 'the person\'s own Console command gets no reply by itself');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- after the person answered the cards where Claude asked for access (a folder to read) ----------------------------

/** A chat like setup()'s, plus two folders outside the project Claude may ask to read, and a home of its own for the checks. */
async function accessSetup({ gatherMs = 300, quickJobMs = 5000 } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-autoaccess-')));
  const a = path.join(dir, 'shared', 'dataset');
  const b = path.join(dir, 'shared', 'notes');
  for (const d of [a, b, path.join(dir, 'home'), path.join(dir, 'state'), path.join(dir, 'work')]) fs.mkdirSync(d, { recursive: true });
  const repoDir = await makeRepo(dir);
  const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
    bin: fakeClaude(dir), runFolder: () => path.join(dir, 'work'), quickJobMs, gatherMs,
    readFolderChecks: { home: path.join(dir, 'home'), stateDir: path.join(dir, 'state') },
  });
  const asks = (...folders) => folders.map((f) => `\`\`\`read-folder\nfolder: ${f}\nwhy: The files I need are there.\n\`\`\``).join('\n');
  return { dir, a, b, chats, asks };
}

const cardsOf = (v) => v.messages.filter((m) => m.role === 'read-folder');

test('what Claude is told and what the page says after access cards were answered', () => {
  const told = accessAnsweredText([
    { role: 'read-folder', folder: '/data/set', status: 'added' },
    { role: 'read-folder', folder: '/other', status: 'declined' },
  ]);
  assert.match(told, /not a message from the person/);
  assert.match(told, /They allowed the folder \/data\/set: you may read it now/);
  assert.match(told, /chose not to allow the folder \/other \(Not now\): carry on without it/);
  assert.match(told, /Carry on with their request now/);
  assert.match(accessAnsweredText([{ role: 'read-folder', folder: '/x', status: 'refused', reason: 'Not ~/.ssh' }]), /could not be added \(Not ~\/\.ssh\): carry on without it/);
  assert.match(accessAnsweredText([{ role: 'read-folder', folder: '/x', status: 'already' }]), /may read already: you may read it now/);
  assert.equal(accessAnsweredText([]), '');
  assert.equal(autoReplyWords({ access: 1 }), 'After you allowed access');
  assert.equal(autoReplyWords({ access: 2, declined: 2 }), 'After you declined access');
  assert.equal(autoReplyWords({ access: 2, declined: 1 }), 'After you answered the access requests');
  assert.equal(autoReplyWords({ access: 1, commands: 1 }), 'After you answered and the work you started ended');
  assert.match(autoReplyWhy({ access: 1 }), /you answered what Claude asked for access to/);
});

test('allowing a folder Claude asked for gets one reply by itself, which may read it and is told so', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, a, chats, asks } = await accessSetup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), `I need the dataset.\n${asks(a)}`);
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'The CSVs have 3 columns.');
    await chats.send('check the parser against the dataset', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && cardsOf(v).length === 1);
    assert.equal(cardsOf(view)[0].status, 'asking');
    assert.ok(cardsOf(view)[0].turn, 'the card knows which reply asked for it');
    await sleep(600);
    assert.equal(runsLog(dir).length, 1, 'nothing by itself while the card waits');

    chats.allowReadFolder('main', cardsOf(view)[0].id);
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    const auto = claudeSaid(view)[1];
    assert.equal(auto.text, 'The CSVs have 3 columns.');
    assert.deepEqual(auto.autoReply, { access: 1 });
    assert.equal(view.messages.filter((m) => m.role === 'user').length, 1, 'no message of the person\'s was made up');
    const told = runsLog(dir)[1];
    assert.ok(told.includes(`--add-dir ${a} `), 'the reply by itself may read the folder');
    assert.ok(told.includes(`They allowed the folder ${a}: you may read it now (read-only).`), 'told which access was just granted');
    assert.match(told, /not a message from the person/);
    assert.equal(cardsOf(view)[0].reported, true);

    // Only one, and the next message doesn't tell it again.
    await sleep(800);
    assert.equal(runsLog(dir).length, 2);
    await chats.send('thanks', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 3);
    assert.doesNotMatch(runsLog(dir)[2], /They allowed the folder|About the folders you asked to read/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('several cards of one reply: one reply by itself once all are answered, told which were allowed and which declined', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, a, b, chats, asks } = await accessSetup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), `I need both.\n${asks(a, b)}`);
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'Going on with the dataset only.');
    await chats.send('compare them', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && cardsOf(v).length === 2);
    const [first, second] = cardsOf(view);
    assert.equal(first.turn, second.turn);

    chats.allowReadFolder('main', first.id);
    await sleep(800);
    assert.equal(runsLog(dir).length, 1, 'waits while another card of the same reply waits');

    chats.declineReadFolder('main', second.id);
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    assert.deepEqual(claudeSaid(view)[1].autoReply, { access: 2, declined: 1 });
    const told = runsLog(dir)[1];
    assert.ok(told.includes(`They allowed the folder ${a}: you may read it now`));
    assert.ok(told.includes(`They chose not to allow the folder ${b} (Not now): carry on without it`));
    assert.ok(told.includes(`--add-dir ${a} `));
    assert.ok(!told.includes(`--add-dir ${b} `), 'not the declined one');
    await sleep(800);
    assert.equal(runsLog(dir).length, 2, 'one reply for both');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('declining every card still gets a reply by itself, so Claude carries on without them', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, a, chats, asks } = await accessSetup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), `I need the dataset.\n${asks(a)}`);
    await chats.send('check it', 'main', { defaultBranch: 'main' });
    const view = await until(chats, 'main', (v) => idle(v) && cardsOf(v).length === 1);
    chats.declineReadFolder('main', cardsOf(view)[0].id);
    const after = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    assert.deepEqual(claudeSaid(after)[1].autoReply, { access: 1, declined: 1 });
    assert.ok(runsLog(dir)[1].includes(`They chose not to allow the folder ${a} (Not now)`));
    assert.ok(!runsLog(dir)[1].includes(`--add-dir ${a} `));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no reply by itself when the person wrote after the card appeared, or writes before it starts: their message tells it', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, a, b, chats, asks } = await accessSetup({ gatherMs: 600 });
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), `I need the dataset.\n${asks(a)}`);
    await chats.send('check it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && cardsOf(v).length === 1);
    // The person writes first, and only then allows the folder.
    await chats.send('also, what is in README?', 'main');
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    chats.allowReadFolder('main', cardsOf(view)[0].id);
    await sleep(1200);
    assert.equal(runsLog(dir).length, 2, 'no reply by itself after the person wrote');
    await chats.send('go on', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 3);
    assert.match(runsLog(dir)[2], /About the folders you asked to read: The person allowed .*dataset: you may read it now/);
    assert.ok(runsLog(dir)[2].includes(`--add-dir ${a} `));

    // A card answered and the person writing before the reply by itself starts: only their message is answered.
    fs.writeFileSync(path.join(dir, 'reply-4.txt'), `And the notes.\n${asks(b)}`);
    await chats.send('and the notes?', 'main');
    view = await until(chats, 'main', (v) => idle(v) && cardsOf(v).length === 2);
    chats.allowReadFolder('main', cardsOf(view)[1].id);
    await chats.send('thanks, read them', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 5);
    await sleep(1200);
    assert.equal(runsLog(dir).length, 5);
    assert.ok(runsLog(dir)[4].includes(`--add-dir ${b} `));
    assert.ok(!claudeSaid(chats.viewOf('main')).some((m) => m.autoReply), 'no reply was given by itself');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a card answered while Claude replies by itself to something else gets its own reply after that one', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, a, chats, asks } = await accessSetup();
  try {
    fs.writeFileSync(path.join(dir, 'work', 'quick.sh'), 'echo quick done\n');
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), `Running it, and I need the dataset.\n\`\`\`run\nbash quick.sh\n\`\`\`\n${asks(a)}`);
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => ready(v) && cardsOf(v).length === 1);
    // The command's reply by itself is slow; the folder is allowed while it goes on.
    fs.writeFileSync(path.join(dir, 'slow-claude'), '1');
    await chats.approveRun('main', runsOf(view)[0].id);
    view = await until(chats, 'main', (v) => v.status === 'thinking');
    chats.allowReadFolder('main', cardsOf(view)[0].id);
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 3);
    fs.rmSync(path.join(dir, 'slow-claude'));
    assert.deepEqual(claudeSaid(view)[1].autoReply, { commands: 1 });
    assert.deepEqual(claudeSaid(view)[2].autoReply, { access: 1 });
    assert.ok(runsLog(dir)[2].includes(`They allowed the folder ${a}`));
    await sleep(800);
    assert.equal(runsLog(dir).length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
