// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatSystemPrompt } from './chat.js';
import { AllowedCommands, addOutput, checkCommand, commandWords, mayRunUnasked, runReport, startCommand, takeRuns } from './chatRuns.js';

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

test('nothing runs without approval; the output streams into the chat and goes back to Claude', async () => {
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
    view = await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).role === 'claude' && v.messages.at(-1).text === 'It found 3 positions.');
    const followUp = runsLog(dir)[1];
    assert.match(followUp, /Ran `python3 position_search.py`: it finished with exit code 0/);
    assert.match(followUp, /found 3 positions/);
    assert.equal(view.messages.filter((m) => m.role === 'user').length, 1, 'the output is not shown as the person\'s message');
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
    fs.writeFileSync(path.join(dir, 'reply-3.txt'), 'Again:\n```run\npython3 position_search.py\n```\nAnd:\n```run\npython3 -c "import os; os.remove(\'x\')"\n```');
    const data = path.join(dir, 'data');
    const chats = new Chats(new Repo(repoDir), data, { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    await chats.approveRun('main', lastRun(view).id, { always: true });
    view = await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 2');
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
    assert.equal(runsLog(dir).length, 3, 'Claude waits until the last command is dealt with');

    // Skipping it gives Claude the results of the one that ran (and that this one was not run).
    await chats.skipRun('main', runs[2].id);
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 4');
    const told = runsLog(dir)[3];
    assert.match(told, /always allowed, so it ran without asking/);
    assert.match(told, /The person chose not to run `python3 -c/);

    // "Ask next time" takes it off the list.
    chats.forgetAllowed('python3 position_search.py');
    assert.equal(lastRun(chats.viewOf('main')).allowed, false);
    assert.equal(new AllowedCommands(data).has('python3 position_search.py'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a skipped command is only mentioned with the next message; a running one can be stopped', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\npython3 position_search.py\n```');
    fs.writeFileSync(path.join(dir, 'reply-3.txt'), '```run\nbash slow.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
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
    await until(chats, 'main', (v) => lastRun(v).status === 'running' && /started/.test(lastRun(v).output));
    await assert.rejects(chats.send('hello?', 'main'), /still running/);
    chats.stopRun('main');
    view = await until(chats, 'main', (v) => lastRun(v).status === 'stopped');
    assert.doesNotMatch(lastRun(view).output, /never/);
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).role === 'claude' && v.messages.at(-1).text === 'reply 4');
    assert.match(runsLog(dir)[3], /`bash slow.sh`: it was stopped by the person/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"New chat" while a command runs: it keeps running in the new chat, which can be written in meanwhile', async () => {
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
    await chats.approveRun('main', id);
    await until(chats, 'main', (v) => lastRun(v).status === 'running' && /started/.test(lastRun(v).output));

    chats.reset('main');
    view = chats.viewOf('main');
    assert.deepEqual(view.messages.map((m) => m.role), ['run'], 'the new chat holds only the running command');
    assert.equal(lastRun(view).id, id);
    assert.equal(lastRun(view).status, 'running');
    assert.equal(lastRun(view).carried, true);
    const closed = chats.archive[0];
    assert.equal(closed.messages[0].text, 'run it', 'the closed chat keeps the conversation');
    assert.equal(closed.messages.some((m) => m.role === 'run'), false, 'but not the running command');

    // The new chat can be written in while it runs; Claude there sees what is running.
    await chats.send('something else', 'main');
    view = await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 2');
    assert.equal(lastRun(view).status, 'running', 'it still runs');
    assert.match(runsLog(dir)[1], /Asked to run `bash wait.sh`: it running/);

    // Stop still reaches it; once it ends nobody is asked to explain it, and the chat goes on as usual.
    fs.writeFileSync(path.join(dir, 'go'), '');
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.match(lastRun(view).output, /finished/);
    assert.equal(lastRun(view).reported, true);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(runsLog(dir).length, 2, 'Claude was not asked about the carried command');
    assert.equal(chats.viewOf('main').status, 'idle');
    await chats.send('and now?', 'main');
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).text === 'reply 3');
    assert.doesNotMatch(runsLog(dir)[2], /The app ran the commands you asked for/);
  } finally {
    chats?.commands.get('main')?.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a command carried into a new chat can still be stopped there', async () => {
  const { dir, work } = setup();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash slow.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work });
    await chats.send('run slow', 'main', { defaultBranch: 'main' });
    const view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    await chats.approveRun('main', lastRun(view).id);
    await until(chats, 'main', (v) => lastRun(v).status === 'running' && /started/.test(lastRun(v).output));
    chats.reset('main');
    chats.stopRun('main');
    await until(chats, 'main', (v) => lastRun(v).status === 'stopped');
    assert.equal(chats.commands.has('main'), false);
  } finally {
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

test('in the chat, a stopped command shows as stopping until it ends; Force stop ends it', { timeout: 20000, skip: !posix && 'needs POSIX signals' }, async () => {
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
    await until(chats, 'main', (v) => lastRun(v).status === 'running' && /started/.test(lastRun(v).output));
    chats.stopRun('main');
    assert.equal(lastRun(chats.viewOf('main')).stopping, true);
    // Its output still comes in while it is stopping.
    view = await until(chats, 'main', (v) => /cleaning up/.test(lastRun(v).output));
    await new Promise((resolve) => setTimeout(resolve, 500));
    view = chats.viewOf('main');
    assert.equal(lastRun(view).status, 'running');
    assert.equal(lastRun(view).stopping, true);
    chats.forceStopRun('main');
    view = await until(chats, 'main', (v) => lastRun(v).status === 'stopped');
    assert.equal(lastRun(view).stopping, false);
    await until(chats, 'main', (v) => idle(v) && v.messages.at(-1).role === 'claude');
    assert.match(runsLog(dir).at(-1), /`bash stubborn.sh`: it was stopped by the person/);
  } finally {
    chats?.forget('main');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
