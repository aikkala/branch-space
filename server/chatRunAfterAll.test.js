// Run with: npm test
// "Run it after all" (see Chats.dropPendingRuns and Chats.restoreRun): a command left waiting when the person writes a
// new message instead is marked `dropped`, and Claude is told it wasn't run. The person can bring its card back: it then
// waits for their approval again, with its details, and runs only once approved. Claude hears how it went once, the
// normal way, and is never told "skipped" a second time. A card the person skipped, or one running or done, can't be
// brought back. Requests to stop, close or move a job (```job blocks) dropped the same way: "Do it after all".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, DROPPED_NOTE } from './chat.js';
import { jobActionReport } from './chatJobActions.js';
import { chatSystemPrompt } from './chat.js';
import { choiceWords, droppedCard, runCard, WROTE_INSTEAD } from '../web/src/chatRun.js';
import { jobActionCard } from '../web/src/jobAction.js';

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
const count = (text, re) => (text.match(new RegExp(re, 'g')) ?? []).length;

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

async function setup({ quickJobMs = 5000, gatherMs = 200 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-afterall-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'quick.sh'), 'echo quick done\n');
  fs.writeFileSync(path.join(work, 'wait.sh'), 'sleep 1\necho waited\n');
  const repoDir = await makeRepo(dir);
  const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, quickJobMs, gatherMs });
  return { dir, work, chats };
}

test('a command dropped by a new message can be run after all: it asks again, runs once approved, and Claude hears how it went once', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, chats } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Let me run it.\n```run name="quick" env="MODE=fast"\nbash quick.sh\n```');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', ready);
    const id = runsOf(view)[0].id;
    assert.equal(runsOf(view)[0].status, 'asking');

    // The person writes instead: the card is dropped (told apart from a skip by a field), and Claude hears it wasn't run.
    await chats.send('actually, first tell me what it does', 'main');
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    let card = runsOf(view)[0];
    assert.equal(card.status, 'skipped');
    assert.equal(card.dropped, true);
    assert.equal(card.note, DROPPED_NOTE);
    assert.equal(card.reported, true, 'Claude heard it with that message');
    assert.match(runsLog(dir)[1], /The person chose not to run `bash quick\.sh` \(the person wrote a new message instead\)\./);
    assert.equal(droppedCard(card), true);
    assert.deepEqual(runCard(card), { label: 'Not run:', state: 'The chat went on without it.', tone: 'off' });

    // Brought back: it waits for the person again, with its details.
    view = await chats.restoreRun('main', id);
    view = await until(chats, 'main', (v) => runsOf(v)[0].status === 'asking' && !runsOf(v)[0].checking);
    card = runsOf(view)[0];
    assert.equal(card.dropped, undefined);
    assert.equal(card.note, undefined);
    assert.equal(card.auto, undefined, 'it didn\'t run by itself');
    assert.equal(card.command, 'bash quick.sh');
    assert.equal(card.console, 'quick', 'its name is kept');
    assert.deepEqual(chats.runs('main')[0].jobVars, [{ name: 'MODE', value: 'fast', secret: false }], 'its variables are kept');
    assert.equal(card.canAlways, false, 'one with Claude\'s variables still asks every time');
    assert.equal(chats.jobs.list().length, 0, 'nothing ran');
    await sleep(300);
    assert.equal(runsOf(chats.viewOf('main'))[0].status, 'asking', 'still waiting for the person');
    // A second press (or another tab) can't bring it back again: it isn't dropped any more.
    await assert.rejects(chats.restoreRun('main', id), /Only a command left when the chat went on/);

    // Approved: it runs, and, being quick, Claude replies by itself, told the result once, as run after all.
    fs.writeFileSync(path.join(dir, 'reply-3.txt'), 'It printed "quick done".');
    await chats.approveRun('main', id);
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 3);
    assert.equal(runsOf(view)[0].status, 'done');
    const told = runsLog(dir)[2];
    assert.match(told, /Command 1 \(named "quick"\): `bash quick\.sh` \([^\n]*the person ran it after all[^\n]*finished OK \(exit code 0\)[^\n]*\(This is new to you\.\)/);
    assert.match(told, /quick done/);
    assert.doesNotMatch(told, /chose not to run/, 'not told "skipped" again');
    await assert.rejects(chats.restoreRun('main', id), /Only a command left when the chat went on/, 'a done card can\'t be brought back');

    // The next message doesn't tell it as new again, nor as skipped.
    await chats.send('thanks', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 4);
    assert.doesNotMatch(runsLog(dir)[3], /This is new to you/);
    assert.doesNotMatch(runsLog(dir)[3], /chose not to run/);
  } finally {
    chats.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a restored card dropped again by another message can be restored again, and Claude isn\'t told it was skipped twice', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, chats } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Running it.\n```run\nbash quick.sh\n```');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', ready);
    const id = runsOf(view)[0].id;
    await chats.send('hm', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    // Meanwhile the person always allowed exactly this command: brought back, it still asks, and nothing runs.
    chats.allowed.add('bash quick.sh');
    await chats.restoreRun('main', id);
    view = await until(chats, 'main', (v) => runsOf(v)[0].status === 'asking' && !runsOf(v)[0].checking);
    assert.equal(runsOf(view)[0].canAlways, true);
    assert.equal(runsOf(view)[0].auto, undefined);
    await sleep(300);
    assert.equal(runsOf(chats.viewOf('main'))[0].status, 'asking', 'not run without the person approving it again');
    assert.equal(chats.jobs.list().length, 0);

    // Another message while it waits again: dropped the same way, but Claude, told once already, isn't told again.
    await chats.send('one more question', 'main');
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 3);
    assert.equal(runsOf(view)[0].status, 'skipped');
    assert.equal(runsOf(view)[0].dropped, true);
    assert.doesNotMatch(runsLog(dir)[2], /chose not to run/);
    assert.equal(count(runsLog(dir).join('\n'), 'The person chose not to run `bash quick\\.sh`'), 1);

    // …and it can be brought back again; Skip then doesn't tell Claude a second time either.
    await chats.restoreRun('main', id);
    await until(chats, 'main', (v) => runsOf(v)[0].status === 'asking' && !runsOf(v)[0].checking);
    await chats.skipRun('main', id);
    view = chats.viewOf('main');
    assert.equal(runsOf(view)[0].status, 'skipped');
    assert.equal(runsOf(view)[0].dropped, undefined, 'skipped by the person now');
    assert.equal(droppedCard(runsOf(view)[0]), false);
    await assert.rejects(chats.restoreRun('main', id), /Only a command left when the chat went on/, 'a card the person skipped can\'t be brought back');
    await chats.send('ok', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 4);
    assert.doesNotMatch(runsLog(dir)[3], /chose not to run/);
  } finally {
    chats.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('restoring is refused for a card the person skipped, one running, or one skipped for another reason', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, chats } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash quick.sh\n```\n```run\nbash wait.sh\n```');
    await chats.send('run them', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', ready);
    const [a, b] = runsOf(view).map((r) => r.id);
    await chats.skipRun('main', a);
    await assert.rejects(chats.restoreRun('main', a), /Only a command left when the chat went on/);
    await chats.approveRun('main', b);
    view = await until(chats, 'main', (v) => runsOf(v)[1].status === 'running');
    await assert.rejects(chats.restoreRun('main', b), /Only a command left when the chat went on/);
    await assert.rejects(chats.restoreRun('main', 'nope'), /isn't in the chat any more/);
    // (Skipped by the app for another reason, say it left the queue: no "after all".)
    const left = { role: 'run', status: 'skipped', note: 'it left the queue' };
    assert.equal(droppedCard(left), false);
    assert.equal(runCard(left).state, 'Skipped (it left the queue).');
    await until(chats, 'main', (v) => runsOf(v)[1].status === 'done');
  } finally {
    chats.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a restored command keeps its place among the commands of its reply: it waits for the one before it', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, chats } = await setup({ quickJobMs: 0 });
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'First wait, then quick.\n```run\nbash wait.sh\n```\n```run\nbash quick.sh\n```');
    await chats.send('run them', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', ready);
    const [a, b] = runsOf(view).map((r) => r.id);
    await chats.approveRun('main', a);
    await until(chats, 'main', (v) => runsOf(v)[0].status === 'running');
    // The person writes while the first runs and the second waits: the second is dropped, the first goes on.
    await chats.send('how long does it take?', 'main');
    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    assert.equal(runsOf(view)[1].dropped, true);
    await chats.restoreRun('main', b);
    await until(chats, 'main', (v) => runsOf(v)[1].status === 'asking' && !runsOf(v)[1].checking);
    await chats.approveRun('main', b);
    view = chats.viewOf('main');
    if (runsOf(view)[0].status === 'running') assert.equal(runsOf(view)[1].status, 'approved', 'it waits for the command before it');
    view = await until(chats, 'main', (v) => runsOf(v)[1].status === 'done');
    const [first, second] = runsOf(view);
    assert.equal(first.status, 'done');
    assert.ok(second.startedAt >= first.endedAt, 'it started only once the one before it had finished');
  } finally {
    chats.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a request about a job dropped by a new message can be done after all; one the person said no to can\'t', async () => {
  const { dir, chats } = await setup();
  try {
    const chat = chats.get('main');
    const ask = (id) => ({ role: 'job-action', id, action: 'stop', status: 'asking', want: 'Job 1', target: { kind: 'job', jobId: 'gone', command: 'sleep 9' }, branch: 'main', at: Date.now() });
    chat.messages.push(ask('x1'), ask('x2'));
    chats.dropPendingRuns('main');
    let [x1, x2] = chats.jobActions('main');
    assert.equal(x1.status, 'skipped');
    assert.equal(x1.dropped, true);
    assert.equal(x1.note, DROPPED_NOTE);
    assert.match(jobActionReport([x1]), /The person chose not to stop .* \(the person wrote a new message instead\)\./);
    assert.equal(jobActionCard(x1).result, 'The chat went on without it.');
    assert.equal(droppedCard(x1), true);
    // (As told with that message.)
    chat.messages = chat.messages.map((m) => ({ ...m, reported: true }));

    chats.restoreJobAction('main', 'x1');
    [x1, x2] = chats.jobActions('main');
    assert.equal(x1.status, 'asking');
    assert.equal(x1.dropped, undefined);
    assert.equal(x1.target.jobId, 'gone', 'what it names is kept');
    assert.throws(() => chats.restoreJobAction('main', 'x1'), /Only a request left when the chat went on/);
    // Dropped again: not told again.
    chats.dropPendingRuns('main');
    [x1] = chats.jobActions('main');
    assert.equal(x1.dropped, true);
    assert.equal(x1.reported, true);
    chats.restoreJobAction('main', 'x1');
    // Done after all: Claude hears that once, as approved after all.
    assert.match(jobActionReport([{ ...chats.jobActions('main')[0], status: 'done', result: 'Job 1 was asked to stop' }]), /The person approved it after all .*: Job 1 was asked to stop\./);

    // One the person said no to can't be brought back.
    chats.restoreJobAction('main', 'x2');
    chats.skipJobAction('main', 'x2');
    assert.throws(() => chats.restoreJobAction('main', 'x2'), /Only a request left when the chat went on/);
    assert.equal(jobActionCard(chats.jobActions('main')[1]).result, 'You said no.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the words under a waiting card and Claude\'s setup say what writing instead does', () => {
  assert.match(WROTE_INSTEAD, /new message instead also leaves it unrun, but you can still run it after all/);
  assert.ok(choiceWords({})[0].endsWith(WROTE_INSTEAD));
  assert.ok(choiceWords({ mismatched: true })[0].endsWith(WROTE_INSTEAD));
  assert.match(chatSystemPrompt({ branch: 'main', defaultBranch: 'main' }), /When the person writes a new message instead of approving a command, it is not run and you are told so; they may\s+still run it later from its card \("Run it after all", approved again\)/);
});

test('a dropped card shows "Run it after all" (or "Do it after all"); one the person skipped doesn\'t', async (t) => {
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return t.skip('needs the development packages (npm install)');
  }
  const server = await vite.createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { RunMessage } = await server.ssrLoadModule('/web/src/ChatRun.jsx');
    const { JobActionMessage } = await server.ssrLoadModule('/web/src/JobAction.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = (m) => renderToStaticMarkup(createElement(RunMessage, { m: { id: 'm1', role: 'run', command: 'npm test', branch: 'main', ...m }, branch: 'main', defaultBranch: 'main', onRun: () => {} }));
    const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

    const dropped = html({ status: 'skipped', dropped: true, note: DROPPED_NOTE, job: true, jobName: 'train' });
    assert.match(text(dropped), /Not run: .*The chat went on without it\./);
    assert.match(dropped, /<button class="msg-build" title="Put it back as it was, waiting for you: nothing runs until you approve it again\.">Run it after all<\/button>/);
    assert.doesNotMatch(dropped, /Start now|Skip</);

    const skipped = html({ status: 'skipped' });
    assert.match(text(skipped), /Not run: .*You chose to skip it\./);
    assert.doesNotMatch(skipped, /after all/);
    assert.doesNotMatch(html({ status: 'skipped', note: 'it left the queue' }), /after all/);
    assert.doesNotMatch(html({ status: 'done', jobId: 'j1', startedAt: 1, endedAt: 2, exitCode: 0 }), /Run it after all/);

    // Waiting: the hint under the buttons says what writing instead does.
    assert.match(text(html({ status: 'asking' })), /“Skip” doesn&#x27;t run it; Claude hears that you skipped it\. Writing a new message instead also leaves it unrun, but you can still run it after all\./);

    const action = (m) => renderToStaticMarkup(createElement(JobActionMessage, { m: { id: 'a1', role: 'job-action', action: 'stop', target: { command: 'sleep 9', status: 'running', branch: 'main' }, ...m }, branch: 'main', onRun: () => {} }));
    const droppedAction = action({ status: 'skipped', dropped: true, note: DROPPED_NOTE });
    assert.match(droppedAction, /The chat went on without it\./);
    assert.match(droppedAction, /title="Put it back as it was, waiting for you: nothing is done until you say yes again\.">Do it after all<\/button>/);
    assert.doesNotMatch(action({ status: 'skipped' }), /after all/);
  } finally {
    await server.close();
  }
});
