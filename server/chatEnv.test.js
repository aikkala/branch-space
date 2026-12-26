// Run with: npm test
// The branch chat uses the project's environment (uv, pixi, poetry, a conda environment or a venv) as tasks do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatStandingSections, chatSystemPrompt, turnPrompt } from './chat.js';
import { runHowTo } from './chatRuns.js';
import { saveBringAlong } from './bringAlong.js';
import { chatEnvNote, envProcess } from './projectEnv.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  fs.writeFileSync(path.join(repoDir, '.gitignore'), '.venv/\ndata/\n');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  return repoDir;
}

/** A stand-in for the claude CLI that logs its arguments and the environment it was started with. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "args: $*"; echo "VIRTUAL_ENV=$VIRTUAL_ENV"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/reply-$n.txt" ]; then r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply-$n.txt"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

const runsLog = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);
const lastRun = (view) => view.messages.filter((m) => m.role === 'run').at(-1);
const idle = (view) => view.status === 'idle';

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

/** A pretend venv the person uses: its `python` only says it is the venv's. */
function fakeVenv(dir) {
  const prefix = path.join(dir, 'myvenv');
  fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
  const python = path.join(prefix, 'bin', 'python');
  fs.writeFileSync(python, '#!/bin/sh\necho "the venv python"\n', { mode: 0o755 });
  return { kind: 'venv', folder: prefix, prefix, python, found: true };
}

test('the chat is told how the project runs, for each kind of environment', () => {
  assert.equal(chatEnvNote(null), '');
  assert.match(chatEnvNote({ kind: 'uv' }), /uv run python script\.py/);
  assert.match(chatEnvNote({ kind: 'pixi' }), /pixi run python script\.py/);
  assert.match(chatEnvNote({ kind: 'poetry' }), /poetry run python script\.py/);
  assert.match(chatEnvNote({ kind: 'conda', name: 'fit', prefix: '/c/envs/fit', found: true }), /conda environment `fit`.*plain `python script\.py` uses it/);
  assert.match(chatEnvNote({ kind: 'conda', name: 'fit', found: false }), /conda run -n fit --no-capture-output/);
  assert.match(chatEnvNote({ kind: 'venv', prefix: '/v', found: true }), /virtual environment `\/v`/);
  assert.match(chatEnvNote({ kind: 'uv', guessed: true, why: 'uv.lock' }), /guessed this from the project's `uv\.lock`/);
  for (const kind of ['uv', 'pixi', 'poetry']) assert.match(chatEnvNote({ kind }), /Never ask to install packages into an environment the person uses/);
});

test('the run instructions, the chat setup and a continued build session all carry it', () => {
  const env = { kind: 'uv' };
  assert.doesNotMatch(runHowTo(), /uv run/);
  assert.match(runHowTo({ env }), /uv run python script\.py/);
  // (With each message, not in the system prompt, which stays the same: see chatStandingSections.)
  const told = chatStandingSections({ branch: 'main', env }).map((s) => s.text).join('');
  assert.match(told, /uv run python script\.py/);
  assert.doesNotMatch(chatSystemPrompt({ branch: 'main', defaultBranch: 'main', env }), /uv run/);
  assert.match(turnPrompt({ text: 'hi', branch: 'x', continuesBuild: true, standing: told }), /uv run python script\.py/);
});

test('in the project\'s own folder poetry keeps using the person\'s environment; in a copy it makes its own', () => {
  const env = { kind: 'poetry' };
  assert.equal(envProcess(env).POETRY_VIRTUALENVS_IN_PROJECT, 'true');
  assert.equal(envProcess(env, process.env, { ownFolder: true }).POETRY_VIRTUALENVS_IN_PROJECT, undefined);
  assert.ok('VIRTUAL_ENV' in envProcess(env, process.env, { ownFolder: true }), 'a leftover active environment is still left out');
});

test('a command approved in the chat, and Claude itself, run in the project\'s environment', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatenv-'));
  try {
    const repoDir = await makeRepo(dir);
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, 'show.sh'), 'echo "VIRTUAL_ENV=$VIRTUAL_ENV"\npython\n');
    const env = fakeVenv(dir);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash show.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, projectEnv: () => env });
    await chats.send('run show.sh', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);

    const first = runsLog(dir)[0];
    assert.match(first, /This project's code runs in the person's virtual environment/, 'Claude is told how the project runs');
    assert.match(first, new RegExp(`VIRTUAL_ENV=${env.prefix}\\n`), 'Claude runs with the environment active');

    await chats.approveRun('main', lastRun(view).id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, `VIRTUAL_ENV=${env.prefix}\nthe venv python\n`, 'the command found the venv\'s python first');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without a setting, commands run as before', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatenv-'));
  try {
    const repoDir = await makeRepo(dir);
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir) });
    assert.deepEqual(chats.envFor(repoDir), {});
    const broken = new Chats(new Repo(repoDir), path.join(dir, 'data2'), { bin: fakeClaude(dir), projectEnv: () => { throw new Error('unreadable'); } });
    assert.deepEqual(broken.envFor(repoDir), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch\'s copy for chat commands doesn\'t bring along the folder uv builds its environment in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatenv-'));
  try {
    const repoDir = await makeRepo(dir);
    await git(['branch', 'feature/x'], { cwd: repoDir });
    fs.mkdirSync(path.join(repoDir, '.venv'));
    fs.writeFileSync(path.join(repoDir, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n');
    fs.mkdirSync(path.join(repoDir, 'data'));
    fs.writeFileSync(path.join(repoDir, 'data', 'points.csv'), '1,2\n');
    const data = path.join(dir, 'data-dir');
    saveBringAlong(data, ['.venv', 'data'], repoDir);
    const chats = new Chats(new Repo(repoDir), data, { bin: fakeClaude(dir), projectEnv: () => ({ kind: 'uv' }) });
    const folder = await chats.runFolder('feature/x');
    assert.ok(fs.existsSync(path.join(folder, 'data', 'points.csv')), 'the data came along');
    assert.ok(!fs.existsSync(path.join(folder, '.venv')), 'uv makes the copy its own environment instead');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a command on a branch with its own packages gets the branch\'s overlay ready first, says so in its output, and runs with it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatenv-'));
  try {
    const repoDir = await makeRepo(dir);
    await git(['branch', 'feature/x'], { cwd: repoDir });
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, 'show.sh'), 'echo "VIRTUAL_ENV=$VIRTUAL_ENV"\npython\n');
    const env = fakeVenv(dir);
    // The branch's overlay (see branchEnvs.js), with a `python` that says it is the overlay's.
    const overlay = path.join(dir, 'data', 'envs', 'feature_x-0');
    fs.mkdirSync(path.join(overlay, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(overlay, 'bin', 'python'), '#!/bin/sh\necho "the overlay python"\n', { mode: 0o755 });
    const asked = [];
    const branchEnvs = {
      ensure: async (branch, { say }) => {
        asked.push(branch);
        say('Branch Space: making this branch\'s own environment for its extra packages (rich)…');
        return { overlay, packages: [{ spec: 'rich' }], untried: [], error: null };
      },
    };
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash show.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, projectEnv: () => env, branchEnvs });
    await chats.send('run show.sh', 'feature/x', { defaultBranch: 'main' });
    let view = await until(chats, 'feature/x', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);
    await chats.approveRun('feature/x', lastRun(view).id);
    view = await until(chats, 'feature/x', (v) => lastRun(v).status === 'done');
    assert.deepEqual(asked, ['feature/x']);
    const out = lastRun(view).output;
    assert.match(out, /^Branch Space: making this branch's own environment for its extra packages \(rich\)…\n/, 'the build is a visible step of the run');
    assert.match(out, /Branch Space: using this branch's own environment, with rich\.\n/);
    assert.ok(out.endsWith(`VIRTUAL_ENV=${overlay}\nthe overlay python\n`), 'the overlay\'s python comes first, and it is the active environment');

    // The main line, and the project's own folder, are left as they were.
    assert.equal(chats.branchEnvPrep('main', work), null);
    assert.equal(chats.branchEnvPrep('feature/x', repoDir), null);
    assert.equal(new Chats(new Repo(repoDir), path.join(dir, 'data2'), { bin: fakeClaude(dir), projectEnv: () => env }).branchEnvPrep('feature/x', work), null, 'without branch overlays, nothing to get ready');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('if the branch\'s overlay can\'t be got ready, the command runs with the person\'s environment', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatenv-'));
  try {
    const repoDir = await makeRepo(dir);
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    const env = fakeVenv(dir);
    const branchEnvs = {
      ensure: async (_b, { say }) => {
        say('Branch Space: Couldn\'t get this branch\'s own packages ready: pip couldn\'t install rich. This run goes on with the virtual environment alone.');
        return { overlay: null, packages: [], untried: [], error: 'x' };
      },
    };
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fakeClaude(dir), runFolder: () => work, projectEnv: () => env, branchEnvs });
    const prep = chats.branchEnvPrep('feature/x', work);
    const written = [];
    assert.equal(await prep((t) => written.push(t), { PATH: '/usr/bin' }), null, 'nothing changes in its environment');
    assert.match(written.join(''), /This run goes on with the virtual environment alone/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
