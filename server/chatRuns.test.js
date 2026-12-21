// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatSystemPrompt } from './chat.js';
import { AllowedCommands, addOutput, checkCommand, commandWords, madeFilesStoppedNote, mayRunUnasked, runReport, startCommand, takeRuns } from './chatRuns.js';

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

/**
 * A stand-in for the claude CLI: run N replies with the contents of reply-N.txt (or "reply N"), and logs its input.
 * With a file `slow-claude` in `dir`, it takes half a second to reply.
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
if [ -e "${dir}/slow-claude" ]; then sleep 0.5; fi
if [ -e "${dir}/reply-$n.txt" ]; then r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply-$n.txt"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

const runsLog = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);

/** Wait until `check(view)` holds for `branch`'s chat. */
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
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.viewOf(branch)).slice(0, 1500)}`)), ms);
    chats.on('chat', listen);
    listen(branch);
  });
}

/** Wait until `check(job)` holds for the job `id` of `chats` (with `output`: its output so far, as plain text). */
function untilJob(chats, id, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const look = () => {
      const j = chats.jobs.get(id);
      return j && check({ ...j, output: chats.jobs.tailText(id) }) ? j : null;
    };
    const done = (fn, value) => {
      clearTimeout(timer);
      chats.jobs.off('job', listen);
      chats.jobs.off('output', listen);
      fn(value);
    };
    const listen = () => {
      const j = look();
      if (j) done(resolve, j);
    };
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.jobs.get(id)).slice(0, 1500)}`)), ms);
    chats.jobs.on('job', listen);
    chats.jobs.on('output', listen);
    listen();
  });
}

const lastRun = (view) => view.messages.filter((m) => m.role === 'run').at(-1);
const idle = (view) => view.status === 'idle';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatruns-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'position_search.py'), 'print("found 3 positions")\n');
  fs.writeFileSync(path.join(work, 'slow.sh'), 'echo started\nsleep 30\necho never\n');
  return { dir, work };
}

test('a command is a simple run of an existing script, or is asked about every time', () => {
  const { dir, work } = setup();
  try {
    assert.deepEqual(commandWords('python "my script.py" --n 3'), ['python', 'my script.py', '--n', '3']);
    assert.equal(commandWords('python a.py; rm -rf x'), null);
    assert.equal(commandWords('python a.py > out.txt'), null);
    assert.equal(commandWords('echo $(whoami)'), null);

    assert.equal(checkCommand('python position_search.py', work).simple, true);
    assert.equal(checkCommand('python position_search.py', work).script, 'position_search.py');
    assert.equal(checkCommand('python3 -u position_search.py --limit 10', work).simple, true);
    assert.equal(checkCommand('DEBUG=1 python position_search.py', work).simple, true);
    assert.equal(checkCommand('bash slow.sh', work).simple, true);
    assert.equal(checkCommand('./slow.sh', work).simple, true);
    assert.equal(checkCommand('npm test', work).simple, true);
    assert.equal(checkCommand('python -m pytest', work).simple, true);

    // Code written right into the command, missing scripts, several commands and file-changing ones always ask.
    assert.match(checkCommand('python -c "print(1)"', work).why, /code written right into the command/);
    assert.equal(checkCommand('node -e "1"', work).simple, false);
    assert.equal(checkCommand('bash -c "ls"', work).simple, false);
    assert.equal(checkCommand('perl -e 1', work).simple, false);
    assert.equal(checkCommand('python', work).simple, false);
    assert.equal(checkCommand('python -', work).simple, false);
    assert.match(checkCommand('python new_script.py', work).why, /not in the project folder/);
    assert.equal(checkCommand('python ../outside.py', work).simple, false);
    assert.equal(checkCommand('python position_search.py && echo hi', work).simple, false);
    assert.equal(checkCommand('rm -rf data', work).simple, false);
    assert.equal(checkCommand('git push', work).simple, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('run blocks are taken out of a reply; output is cleaned and its end kept', () => {
  const { text, commands } = takeRuns('Sure, I will run it.\n\n```run\npython position_search.py\n```\n\nThen this:\n```run\n$ npm test\n```');
  assert.deepEqual(commands, ['python position_search.py', 'npm test']);
  assert.equal(text, 'Sure, I will run it.\n\nThen this:');
  assert.deepEqual(takeRuns('```run\n\n```').commands, []);

  assert.equal(addOutput('', '\x1b[32mgreen\x1b[0m\n').text, 'green\n');
  assert.equal(addOutput('', '10%\r50%\r100%\ndone\n').text, '100%\ndone\n');
  assert.equal(addOutput('a\r', '\n').text, 'a\n', 'a carriage return split from its newline is not a redraw');
  const long = addOutput('x'.repeat(50), 'y'.repeat(20), 30);
  assert.equal(long.truncated, true);
  assert.equal(long.text, `${'x'.repeat(10)}${'y'.repeat(20)}`);

  const report = runReport([
    { command: 'python a.py', status: 'done', exitCode: 0, output: 'found 3\n' },
    { command: 'npm test', status: 'skipped' },
    { command: 'bash b.sh', status: 'failed', exitCode: 2, output: '' },
  ]);
  assert.match(report, /Ran `python a.py`: it finished with exit code 0\.\n```\nfound 3/);
  assert.match(report, /The person chose not to run `npm test`/);
  assert.match(report, /exit code 2 \(it failed\)\. It printed nothing/);
});

test('the "always allow" list keeps exact commands per project, and only for simple runs', () => {
  const { dir, work } = setup();
  try {
    const data = path.join(dir, 'data');
    const allowed = new AllowedCommands(data);
    allowed.add('python   position_search.py');
    assert.equal(allowed.has('python position_search.py'), true, 'extra spaces do not matter');
    assert.equal(allowed.has('python position_search.py --limit 5'), false, 'a different command is new');
    assert.deepEqual(new AllowedCommands(data).view(), ['python position_search.py'], 'kept across restarts');
    assert.equal(mayRunUnasked(allowed, 'python position_search.py', work), true);
    fs.rmSync(path.join(work, 'position_search.py'));
    assert.equal(mayRunUnasked(allowed, 'python position_search.py', work), false, 'once the script is gone it asks again');
    allowed.add('python -c "print(1)"');
    assert.equal(mayRunUnasked(allowed, 'python -c "print(1)"', work), false, 'inline code always asks');
    allowed.remove('python position_search.py');
    assert.equal(new AllowedCommands(data).has('python position_search.py'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the chat setup tells Claude how to ask to run commands, and only existing ones', () => {
  const prompt = chatSystemPrompt({ branch: 'main', defaultBranch: 'main' });
  assert.match(prompt, /```run\n/);
  assert.match(prompt, /Never write a new script/);
  assert.match(prompt, /never pass code right in the command/);
  assert.match(prompt, /project's own folder/);
  assert.match(chatSystemPrompt({ branch: 'feature/x', defaultBranch: 'main' }), /a copy of the project on branch `feature\/x`/);
});

test('nothing runs without approval; it then runs as a job whose output shows in the chat, and Claude hears of it with the next message', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'I will run the search.\n\n```run\npython3 position_search.py\n```');
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'It found 3 positions.');
    const opts = { bin: fakeClaude(dir), runFolder: () => work };
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), opts);
    await chats.send('run position_search.py', 'main', { defaultBranch: 'main' });

    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    let run = lastRun(view);
    assert.equal(run.status, 'asking', 'it waits for the person');
    assert.equal(run.command, 'python3 position_search.py');
    assert.equal(run.canAlways, true);
    assert.equal(view.messages.find((m) => m.role === 'claude').text, 'I will run the search.');
    assert.equal(runsLog(dir).length, 1, 'Claude was not asked again yet');
    assert.match(runsLog(dir)[0], /--disallowedTools Bash,Edit,Write/, 'Claude itself still can\'t run or change anything');

    await chats.approveRun('main', run.id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    run = lastRun(view);
    assert.equal(run.output, 'found 3 positions\n');
    assert.equal(run.exitCode, 0);
    assert.equal(run.folder, work);
    // It ran as a job of its own, kept with its command, branch, folder, times, exit code and whole output.
    assert.ok(run.jobId, 'it ran as a job');
    const job = chats.jobs.get(run.jobId);
    assert.equal(job.command, 'python3 position_search.py');
    assert.equal(job.status, 'done');
    assert.equal(job.exitCode, 0);
    assert.equal(job.branch, 'main');
    assert.equal(job.folder, work);
    assert.ok(job.startedAt && job.endedAt >= job.startedAt);
    assert.equal(job.chat.id, view.id);
    assert.match(fs.readFileSync(job.logFile, 'utf8'), /found 3 positions/, 'its whole output is saved');

    // Claude isn't woken up the moment the job ends (it waits a moment for others, see chatAutoReply.test.js), and the
    // person's message coming first takes it along instead.
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(runsLog(dir).length, 1, 'Claude was not woken up at once when the job ended');
    assert.equal(chats.viewOf('main').status, 'idle');
    await chats.send('what did it find?', 'main');
    view = await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).role === 'claude' && v.messages.at(-1).text === 'It found 3 positions.');
    const told = runsLog(dir)[1];
    assert.match(told, /Command 1: `python3 position_search.py` \(on branch `[^`]+`[^)]*\), started \d\d:\d\d: finished OK \(exit code 0\)/);
    assert.match(told, /This is new to you/);
    assert.match(told, /found 3 positions/);
    assert.match(told, /Its full output \(1 line\) is in \S+\.txt/);
    assert.match(told, /--add-dir \S*chat-jobs[/\\]text/, 'Claude may read the jobs\' whole output');
    assert.equal(lastRun(view).reported, true);
    await assert.rejects(chats.approveRun('main', run.id), /already dealt with/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Always allow" runs that exact command without asking next time; anything else still asks', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\npython3 position_search.py\n```');
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'Again:\n```run\npython3 position_search.py\n```\nAnd:\n```run\npython3 -c "import os; os.remove(\'x\')"\n```');
    const data = path.join(dir, 'data');
    const chats = new Chats(new Repo(repoDir), data, { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    await chats.approveRun('main', lastRun(view).id, { always: true });
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.deepEqual(new AllowedCommands(data).view(), ['python3 position_search.py']);

    await chats.send('again please', 'main');
    view = await until(chats, 'main', (v) => {
      const runs = v.messages.filter((m) => m.role === 'run');
      return runs.length === 3 && runs[1].status === 'done' && !runs[2].checking;
    });
    const runs = view.messages.filter((m) => m.role === 'run');
    assert.equal(runs[1].auto, true, 'the allowed command ran without asking');
    assert.equal(runs[1].allowed, true);
    assert.equal(runs[2].status, 'asking', 'inline code is asked about');
    assert.equal(runs[2].canAlways, false);
    await assert.rejects(chats.approveRun('main', runs[2].id, { always: true }), /can't be always allowed/);

    // Skipping it: Claude hears that, and how the one that ran went, with the next message.
    await chats.skipRun('main', runs[2].id);
    assert.equal(runsLog(dir).length, 2, 'nobody woke Claude up');
    await chats.send('ok', 'main');
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 3');
    const told = runsLog(dir)[2];
    assert.match(told, /Command 2: `python3 position_search.py` \(always allowed, so it ran without asking\)/);
    assert.match(told, /The person chose not to run `python3 -c/);

    // "Ask next time" takes it off the list.
    chats.forgetAllowed('python3 position_search.py');
    assert.equal(lastRun(chats.viewOf('main')).allowed, false);
    assert.equal(new AllowedCommands(data).has('python3 position_search.py'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a skipped command is only mentioned with the next message; while a job runs the chat stays open, Claude sees its output so far, and it can be stopped', async () => {
  const { dir, work } = setup();
  let chats;
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\npython3 position_search.py\n```');
    fs.writeFileSync(path.join(dir, 'reply-3.txt'), '```run\nbash slow.sh\n```');
    chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    await chats.skipRun('main', lastRun(view).id);
    assert.equal(lastRun(chats.viewOf('main')).status, 'skipped');
    assert.equal(runsLog(dir).length, 1, 'nothing ran, so Claude is not asked about it yet');

    await chats.send('ok, something slower', 'main');
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 2');
    assert.match(runsLog(dir)[1], /The person chose not to run `python3 position_search.py`/);

    await chats.send('run slow', 'main');
    view = await until(chats, 'main', (v) => idle(v) && lastRun(v)?.command === 'bash slow.sh' && !lastRun(v).checking);
    await chats.approveRun('main', lastRun(view).id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'running' && lastRun(v).jobId);
    const jobId = lastRun(view).jobId;
    await untilJob(chats, jobId, (j) => /started/.test(j.output));
    assert.equal(chats.jobs.get(jobId).chat.branch, 'main', 'the job knows which chat started it');
    assert.equal(chats.jobs.get(jobId).chat.id, chats.viewOf('main').id);
    assert.equal(chats.commandCount, 1, 'it counts as something running');

    // The chat doesn't lock: Claude is told the job still runs, with its output so far.
    await chats.send('hello? how is it going?', 'main');
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 4');
    assert.match(runsLog(dir)[3], /Command 1: `bash slow.sh` \(on branch `[^`]+`[^)]*\), started \d\d:\d\d: STILL RUNNING \(for \d+ s\)/);
    assert.match(runsLog(dir)[3], /Its output so far:\n```\nstarted\n```/);

    chats.stopRun('main');
    view = await until(chats, 'main', (v) => lastRun(v).status === 'stopped');
    assert.doesNotMatch(lastRun(view).output, /never/);
    assert.match(lastRun(view).output, /started/, 'the chat keeps how it ended, with its output');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(runsLog(dir).length, 4, 'Claude isn\'t woken up when it ends');
    await chats.send('and now?', 'main');
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 5');
    assert.match(runsLog(dir)[4], /Command 1: `bash slow.sh` \(on branch `[^`]+`[^)]*\), started \d\d:\d\d: was stopped after \d+ s by the person/);
  } finally {
    chats?.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"New chat" while a job runs: it goes on, the new chat doesn\'t show it, and the closed chat hears how it ended', async () => {
  const { dir, work } = setup();
  let chats = null;
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(work, 'wait.sh'), `echo started\nwhile [ ! -e "${dir}/go" ]; do sleep 0.05; done\necho finished\n`);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash wait.sh\n```');
    chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    const id = lastRun(view).id;
    const chatId = view.id;
    await chats.approveRun('main', id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'running' && lastRun(v).jobId);
    const jobId = lastRun(view).jobId;
    await untilJob(chats, jobId, (j) => /started/.test(j.output));

    chats.reset('main');
    view = chats.viewOf('main');
    assert.deepEqual(view.messages, [], 'the new chat doesn\'t show the older chat\'s command');
    assert.notEqual(view.id, chatId, 'it is another chat');
    const closed = chats.archive[0];
    assert.equal(closed.id, chatId, 'the closed chat keeps its id, so the job can find it');
    assert.equal(closed.messages.find((m) => m.role === 'run').status, 'running');
    assert.equal(chats.jobs.get(jobId).status, 'running', 'the job runs on');
    assert.equal(chats.chatBusy(chatId).commands, 1, 'the closed chat counts it as still running');
    assert.equal(chats.chatBusy(view.id).total, 0, 'nothing runs in the new chat');

    // The new chat can be written in; Claude there isn't told about the other chat's job.
    await chats.send('something else', 'main');
    view = await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 2');
    assert.doesNotMatch(runsLog(dir)[1], /bash wait\.sh/);

    // Once it ends, the closed chat says how; nobody is asked to explain it.
    fs.writeFileSync(path.join(dir, 'go'), '');
    await untilJob(chats, jobId, (j) => j.status === 'done');
    await new Promise((r) => setTimeout(r, 300));
    const ran = chats.archive[0].messages.find((m) => m.role === 'run');
    assert.equal(ran.status, 'done');
    assert.match(ran.output, /finished/);
    assert.equal(ran.reported, true);
    assert.equal(runsLog(dir).length, 2, 'Claude was not asked about the closed chat\'s job');
    assert.equal(chats.viewOf('main').status, 'idle');

    // Going back to the closed chat shows it finished.
    chats.reopen(chatId);
    assert.equal(lastRun(chats.viewOf('main')).status, 'done');
    assert.equal(chats.viewOf('main').id, chatId);
  } finally {
    chats?.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a job started from a chat that was closed can still be stopped, and reopening that chat shows it still running', async () => {
  const { dir, work } = setup();
  let chats;
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash slow.sh\n```');
    chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('run slow', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    const chatId = view.id;
    await chats.approveRun('main', lastRun(view).id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'running' && lastRun(v).jobId);
    const jobId = lastRun(view).jobId;
    await untilJob(chats, jobId, (j) => /started/.test(j.output));
    chats.reset('main');
    chats.reopen(chatId);
    assert.equal(lastRun(chats.viewOf('main')).status, 'running', 'still running');
    chats.reset('main');
    chats.jobs.stop(jobId);
    await untilJob(chats, jobId, (j) => j.status === 'stopped');
    assert.equal(chats.jobs.runningCount, 0);
    assert.equal(chats.archive.find((a) => a.id === chatId).messages.find((m) => m.role === 'run').status, 'stopped');
  } finally {
    chats?.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commands and jobs still waiting when their chat is closed keep waiting: reopened, they can still be approved or skipped, and Claude hears only then', async () => {
  const { dir, work } = setup();
  let chats;
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(work, 'wait.sh'), `echo started\nwhile [ ! -e "${dir}/go" ]; do sleep 0.05; done\necho finished\n`);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Three things:\n```run\nbash wait.sh\n```\n```run\npython3 position_search.py\n```\n```job\nbash slow.sh\n```');
    chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('run them', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && v.messages.filter((m) => m.role === 'run').length === 3 && v.messages.every((m) => !m.checking));
    const chatId = view.id;
    const [first, second, job] = view.messages.filter((m) => m.role === 'run');
    assert.equal(job.job, true);
    // The first runs; the second is approved but waits for it; the job still waits for the person.
    await chats.approveRun('main', first.id);
    await until(chats, 'main', (v) => v.messages.find((m) => m.id === first.id).status === 'running');
    await chats.approveRun('main', second.id);
    assert.equal(chats.viewOf('main').messages.find((m) => m.id === second.id).status, 'approved');

    chats.reset('main');
    const closed = chats.archive.find((c) => c.id === chatId);
    assert.equal(closed.messages.find((m) => m.id === job.id).status, 'asking', 'closing the chat doesn\'t skip it');
    // The first one ends while the chat is closed: the second doesn't start by itself.
    fs.writeFileSync(path.join(dir, 'go'), '');
    await untilJob(chats, closed.messages.find((m) => m.id === first.id).jobId, (j) => j.status === 'done');
    await new Promise((r) => setTimeout(r, 200));

    chats.reopen(chatId);
    view = chats.viewOf('main');
    const again = view.messages.find((m) => m.id === second.id);
    const waiting = view.messages.find((m) => m.id === job.id);
    assert.equal(again.status, 'asking', 'one approved that hadn\'t started is asked about again');
    assert.equal(again.earlier, true, 'it says it was asked in an earlier session');
    assert.equal(again.jobId, undefined, 'nothing ran');
    assert.equal(waiting.status, 'asking');
    assert.equal(waiting.earlier, true);
    assert.equal(view.messages.some((m) => m.status === 'skipped'), false, 'nothing was skipped');

    // The person decides now: the job is skipped, the command runs. Claude hears of both only with the next message.
    await chats.skipRun('main', job.id);
    await chats.approveRun('main', second.id);
    await until(chats, 'main', (v) => v.messages.find((m) => m.id === second.id).status === 'done');
    const before = runsLog(dir).length;
    await chats.send('and?', 'main');
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 2');
    const told = runsLog(dir)[before];
    assert.match(told, /The person chose not to run `bash slow\.sh`/);
    assert.match(told, /python3 position_search\.py/);
    assert.doesNotMatch(told, /closed first/);
  } finally {
    chats?.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('jobs from two replies run side by side; each message tells Claude every job of the chat, and what is new', async () => {
  const { dir, work } = setup();
  let chats;
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(work, 'wait.sh'), `echo waiting\nwhile [ ! -e "${dir}/go" ]; do sleep 0.05; done\necho went\n`);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run name="long"\nbash wait.sh\n```');
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'Meanwhile:\n```run\npython3 position_search.py\n```');
    chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('start the long one', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    await chats.approveRun('main', lastRun(view).id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'running' && lastRun(v).jobId);
    const first = lastRun(view);
    assert.equal(first.jobName, 'long', 'the name Claude gave it');

    await chats.send('and a quick one meanwhile', 'main');
    view = await until(chats, 'main', (v) => idle(v) && lastRun(v).id !== first.id && !lastRun(v).checking);
    await chats.approveRun('main', lastRun(view).id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(view.messages.find((m) => m.id === first.id).status, 'running', 'the long one still runs beside it');
    assert.equal(chats.jobs.list().length, 2, 'two jobs from one chat');
    assert.equal(chats.jobs.forChat(view.id).length, 2);

    await chats.send('how are they doing?', 'main');
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 3');
    let told = runsLog(dir)[2];
    assert.match(told, /Command 1 \(named "long"\): `bash wait.sh` \(on branch `[^`]+`[^)]*\), started \d\d:\d\d: STILL RUNNING/);
    assert.match(told, /Command 2: `python3 position_search.py` \(on branch `[^`]+`[^)]*\), started \d\d:\d\d: finished OK \(exit code 0\) after \d+ s\. \(This is new to you\.\)/);

    fs.writeFileSync(path.join(dir, 'go'), '');
    await until(chats, 'main', (v) => v.messages.find((m) => m.id === first.id).status === 'done');
    await chats.send('and now?', 'main');
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 4');
    told = runsLog(dir)[3];
    assert.match(told, /Command 1 \(named "long"\): `bash wait.sh` \(on branch `[^`]+`[^)]*\), started \d\d:\d\d: finished OK \(exit code 0\) after \d+ s\. \(This is new to you\.\)/);
    assert.match(told, /waiting\nwent/);
    assert.equal(told.match(/This is new to you/g).length, 1, 'the quick one was told already');
    assert.equal(runsLog(dir).length, 4);
  } finally {
    chats?.jobs.endAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the main line\'s commands run in the project\'s own folder, another branch\'s in a copy of it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatruns-'));
  try {
    const repoDir = await makeRepo(dir);
    await git(['branch', 'feature/x'], { cwd: repoDir });
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir) });
    chats.get('main').defaultBranch = 'main';
    chats.get('feature/x').defaultBranch = 'main';
    assert.equal(await chats.runFolder('main'), repoDir);
    const copy = await chats.runFolder('feature/x');
    assert.notEqual(copy, repoDir);
    assert.ok(fs.existsSync(path.join(copy, 'README.md')));
    assert.equal(await chats.runFolder('feature/x'), copy, 'kept while the branch stays the same');
    // A paused job's folder (the branch is open there) is used as it is.
    await git(['worktree', 'add', '-q', path.join(dir, 'open'), 'feature/x'], { cwd: repoDir });
    assert.equal(fs.realpathSync(await chats.runFolder('feature/x')), fs.realpathSync(path.join(dir, 'open')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the main chat lets Claude read the project\'s own folder, where its commands run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatruns-'));
  try {
    const repoDir = await makeRepo(dir);
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir) });
    await chats.send('hi', 'main', { defaultBranch: 'main' });
    await until(chats, 'main', (v) => idle(v) && v.messages.length === 2);
    assert.match(runsLog(dir)[0], new RegExp(`--add-dir ${repoDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Stop works like Ctrl+C in a terminal, Force stop ends it at once --------------------------------------------

/** Run `command` in `cwd`; resolves the output and how it ended, with `started` once it printed "started". */
function run(command, cwd) {
  let output = '';
  let markStarted;
  const started = new Promise((resolve) => (markStarted = resolve));
  let control;
  const done = new Promise((resolve) => {
    control = startCommand(command, cwd, {
      onOutput: (chunk) => {
        output += chunk;
        if (/started/.test(output)) markStarted();
      },
      onDone: (how) => resolve({ ...how, output }),
    });
  });
  // (Whatever happens in the test, nothing is left running; the older `stop` was a plain function.)
  const cleanUp = () => {
    try {
      if (typeof control === 'function') control();
      else control.force();
    } catch {
      /* already gone */
    }
  };
  return { control, started, done, cleanUp, output: () => output };
}

const posix = process.platform !== 'win32';
const python = posix && (() => {
  try {
    return fs.statSync('/usr/bin/python3').isFile() || fs.statSync('/bin/python3').isFile();
  } catch {
    return false;
  }
})();

test('Stop lets a script that catches Ctrl+C finish its clean-up, however long it takes', { timeout: 20000, skip: !posix && 'needs POSIX signals' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-stop-'));
  let r;
  try {
    // Like a script that saves its animation when interrupted: the clean-up takes longer than the old 3-second kill.
    fs.writeFileSync(path.join(dir, 'save.sh'),
      "trap 'echo saving; sleep 4; echo saved; exit 0' INT\necho started\nwhile true; do sleep 0.1; done\n");
    r = run('bash save.sh', dir);
    await r.started;
    const at = Date.now();
    r.control.stop();
    const end = await r.done;
    assert.ok(Date.now() - at >= 3500, 'not cut off after a few seconds');
    assert.match(end.output, /saving\nsaved/);
    assert.equal(end.exitCode, 0, 'it ended by itself');
    assert.equal(end.signal, null);
  } finally {
    r?.cleanUp();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Stop reaches a Python script\'s KeyboardInterrupt handling', { timeout: 20000, skip: !python && 'needs python3' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-stop-'));
  let r;
  try {
    fs.writeFileSync(path.join(dir, 'render.py'), [
      'import time',
      'try:',
      '    print("started")',
      '    while True: time.sleep(0.1)',
      'except KeyboardInterrupt:',
      '    print("rendering")',
      '    time.sleep(3.5)',
      '    print("rendered")',
      '',
    ].join('\n'));
    r = run('python3 render.py', dir);
    await r.started;
    r.control.stop();
    const end = await r.done;
    assert.match(end.output, /rendering\nrendered/);
    assert.equal(end.exitCode, 0);
  } finally {
    r?.cleanUp();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Force stop ends a command that ignores Ctrl+C, and what it started', { timeout: 20000, skip: !posix && 'needs POSIX signals' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-stop-'));
  let r;
  try {
    fs.writeFileSync(path.join(dir, 'stubborn.sh'), "trap '' INT\necho started\nwhile true; do sleep 0.1; done\n");
    r = run('bash stubborn.sh', dir);
    let ended = false;
    r.done.then(() => (ended = true));
    await r.started;
    r.control.stop();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(ended, false, 'Stop alone leaves it running');
    r.control.force();
    const end = await r.done;
    assert.equal(end.signal, 'SIGKILL');
  } finally {
    r?.cleanUp();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('in the chat, a stopped job shows as stopping until it ends; Force stop ends it', { timeout: 20000, skip: !posix && 'needs POSIX signals' }, async () => {
  const { dir, work } = setup();
  let chats;
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(work, 'stubborn.sh'), "trap 'echo cleaning up' INT\necho started\nwhile true; do sleep 0.1; done\n");
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash stubborn.sh\n```');
    chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    await chats.approveRun('main', lastRun(view).id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'running' && lastRun(v).jobId);
    const jobId = lastRun(view).jobId;
    await untilJob(chats, jobId, (j) => /started/.test(j.output));
    chats.stopRun('main', lastRun(view).id);
    assert.equal(chats.jobs.get(jobId).stopping, true);
    // Its output still comes in while it is stopping.
    await untilJob(chats, jobId, (j) => /cleaning up/.test(j.output));
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(chats.jobs.get(jobId).status, 'running');
    assert.equal(chats.jobs.get(jobId).stopping, true);
    chats.forceStopRun('main', jobId);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'stopped');
    assert.equal(lastRun(view).stopping, false);
    assert.equal(chats.jobs.get(jobId).stopping, false);
    assert.equal(chats.jobs.get(jobId).status, 'stopped');
    assert.equal(runsLog(dir).length, 1, 'Claude isn\'t woken up');
  } finally {
    chats?.forget('main');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('a run whose file look stopped early tells Claude the file list may be incomplete', () => {
  const base = { command: 'make report', status: 'done', exitCode: 0, output: '', branch: 'main' };
  const plain = runReport([{ ...base, otherFiles: [], madeFilesStopped: null }]);
  assert.doesNotMatch(plain, /stopped early/);
  const stopped = runReport([{ ...base, otherFiles: [{ path: 'a.csv' }], madeFilesStopped: { entries: true, depth: false } }]);
  assert.match(stopped, /stopped early because the folder is too big to go through whole, so the file lists for this run may be incomplete/);
  assert.equal(madeFilesStoppedNote(null), '');
});
