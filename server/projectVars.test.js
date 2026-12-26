// Run with: npm test
// The person's own environment variables for a project (see projectVars.js): kept in Branch Space's data folder, given
// to everything the project runs after the environment's own settings, per-job values on top, secrets never told to Claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatStandingSections, turnPrompt } from './chat.js';
import { Jobs, systemPrompt } from './jobs.js';
import { jobsNote } from './chatJobs.js';
import { consoleNote } from './consoleTabs.js';
import { Deliverables } from './deliverables.js';
import { EvidenceChecks } from './evidence.js';
import { envProcess } from './projectEnv.js';
import {
  VARS_FILE, cleanVars, looksSecret, mergeVars, nameProblem, ownVarsWords, parseDotEnv, publicVars, ranWith, readVars, saveVars, secretValues, varsFor, varsNote, withVars,
} from './projectVars.js';

const SECRET = 'sk-very-secret-value-123';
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

/** A stand-in for the claude CLI that logs its arguments, what it was given to read and some of its environment. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "args: $*"; echo "DEVICE=$CUDA_VISIBLE_DEVICES"; echo "ANTHROPIC=$ANTHROPIC_BASE_URL"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/reply-$n.txt" ]; then r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply-$n.txt"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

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

/** Wait for job `id` to end; resolves with its view. */
function jobEnded(chats, id, ms = 10000) {
  return new Promise((resolve, reject) => {
    const check = () => {
      const j = chats.jobs.get(id);
      if (j && j.status !== 'running' && j.status !== 'queued') {
        clearInterval(timer);
        clearTimeout(stop);
        resolve(j);
      }
    };
    const timer = setInterval(check, 20);
    const stop = setTimeout(() => {
      clearInterval(timer);
      reject(new Error(`job ${id} didn't end: ${JSON.stringify(chats.jobs.get(id))}`));
    }, ms);
    check();
  });
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-vars-'));

test('names that look like keys, tokens or passwords are secret unless said otherwise', () => {
  for (const n of ['WANDB_API_KEY', 'OPENAI_API_KEY', 'GITHUB_TOKEN', 'DB_PASSWORD', 'AWS_SECRET_ACCESS_KEY', 'HF_TOKEN', 'MY_SECRET', 'DB_PASS', 'APIKEY']) assert.ok(looksSecret(n), n);
  for (const n of ['CUDA_VISIBLE_DEVICES', 'DATA_DIR', 'PATH', 'DEBUG', 'BATCH_SIZE', 'KEYBOARD_LAYOUT']) assert.ok(!looksSecret(n), n);
  assert.deepEqual(cleanVars([{ name: 'HF_TOKEN', value: 'x' }, { name: 'MODE', value: 'y' }, { name: 'PLAIN_KEY', value: 'z', secret: false }]).map((v) => v.secret), [true, false, false]);
});

test('bad, repeated and reserved names are refused in plain words; empty rows are left out', () => {
  assert.throws(() => cleanVars([{ name: '1ABC', value: 'x' }]), /letters, digits and _/);
  assert.throws(() => cleanVars([{ name: 'A', value: 'x' }, { name: 'A', value: 'y' }]), /A is there twice/);
  assert.throws(() => cleanVars([{ name: 'BRANCH_SPACE_HOME', value: 'x' }]), /Branch Space's own/);
  assert.throws(() => cleanVars([{ name: 'HOME', value: 'x' }]), /can't be changed here/);
  assert.equal(nameProblem('GOOD_NAME_2'), null);
  assert.deepEqual(cleanVars([{ name: '', value: '' }, { name: ' A ', value: '1' }]), [{ name: 'A', value: '1', secret: false }]);
});

test('saved in the project\'s data folder only, readable by the person alone; a kept secret keeps its value', () => {
  const dir = tmp();
  try {
    const data = path.join(dir, 'data');
    saveVars(data, { vars: [{ name: 'WANDB_API_KEY', value: SECRET }, { name: 'MODE', value: 'fast' }], useDotEnv: true });
    const file = path.join(data, VARS_FILE);
    assert.ok(fs.existsSync(file));
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(readVars(data), { vars: [{ name: 'WANDB_API_KEY', value: SECRET, secret: true }, { name: 'MODE', value: 'fast', secret: false }], useDotEnv: true });
    // (The page never got the secret: it sends `keep`, here with the row renamed.)
    const pub = publicVars(readVars(data).vars);
    assert.deepEqual(pub[0], { name: 'WANDB_API_KEY', value: '', secret: true, hasValue: true });
    assert.ok(!JSON.stringify(pub).includes(SECRET));
    saveVars(data, { vars: [{ name: 'WANDB_KEY', was: 'WANDB_API_KEY', keep: true, secret: true }, { name: 'MODE', value: 'slow' }] });
    assert.deepEqual(readVars(data).vars, [{ name: 'WANDB_KEY', value: SECRET, secret: true }, { name: 'MODE', value: 'slow', secret: false }]);
    assert.equal(readVars(data).useDotEnv, false);
    assert.throws(() => saveVars(data, { vars: [{ name: 'GONE', keep: true }] }), /Type the value of GONE again/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the .env file is read only when ticked, and the person\'s own values win over it', () => {
  assert.deepEqual(parseDotEnv('# c\nexport A=1\nB = "two words" \nC=\'x # y\'\nD=plain # note\nnot a line\nHF_TOKEN=abc\n'), [
    { name: 'A', value: '1', secret: false },
    { name: 'B', value: 'two words', secret: false },
    { name: 'C', value: 'x # y', secret: false },
    { name: 'D', value: 'plain', secret: false },
    { name: 'HF_TOKEN', value: 'abc', secret: true },
  ]);
  const dir = tmp();
  try {
    const project = path.join(dir, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, '.env'), 'A=from-env\nB=from-env\n');
    const data = path.join(dir, 'data');
    saveVars(data, { vars: [{ name: 'B', value: 'mine' }] });
    assert.deepEqual(varsFor({ dataDir: data, projectPath: project }).map((v) => [v.name, v.value]), [['B', 'mine']]);
    saveVars(data, { vars: [{ name: 'B', value: 'mine' }], useDotEnv: true });
    assert.deepEqual(varsFor({ dataDir: data, projectPath: project }).map((v) => [v.name, v.value, v.from]), [['A', 'from-env', '.env'], ['B', 'mine', 'project']]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a job\'s own values win over the project\'s; a secret stays secret', () => {
  const merged = mergeVars([{ name: 'DEVICE', value: '0', from: 'project' }, { name: 'TOKEN', value: 'a', secret: true }], [{ name: 'DEVICE', value: '1' }, { name: 'TOKEN', value: 'b' }]);
  assert.deepEqual(merged, [
    { name: 'DEVICE', value: '1', secret: false, from: 'job', replaced: 'project', wasValue: '0', wasSecret: false },
    { name: 'TOKEN', value: 'b', secret: true, from: 'job', replaced: 'project', wasValue: 'a', wasSecret: true },
  ]);
  // What is kept with the run: the project's value it overrode, unless that was secret (then only that it was).
  assert.deepEqual(ranWith(null, merged).vars, [
    { name: 'DEVICE', value: '1', from: 'job', replaced: 'project', replacedValue: '0' },
    { name: 'TOKEN', secret: true, from: 'job', replaced: 'project', replacedSecret: true },
  ]);
  assert.deepEqual(withVars({}, merged), { DEVICE: '1', TOKEN: 'b' }, 'the job itself gets only its own values');
});

test('added after the environment\'s settings: values win, but PATH keeps the environment\'s programs first', () => {
  const base = { PATH: '/usr/bin:/bin', PYTHONPATH: '/base/py' };
  const conda = { kind: 'conda', name: 'fit', prefix: '/envs/fit', found: true };
  const env = envProcess(conda, base);
  const out = withVars(env, [
    { name: 'CONDA_DEFAULT_ENV', value: 'mine' },
    { name: 'PATH', value: '/my/tools:$PATH' },
    { name: 'PYTHONPATH', value: '/my/lib' },
    { name: 'ANTHROPIC_BASE_URL', value: 'http://x' },
  ], { base });
  assert.equal(out.CONDA_DEFAULT_ENV, 'mine', 'the person\'s value wins over the environment\'s');
  assert.equal(out.PATH, ['/envs/fit/bin', '/my/tools', '/usr/bin:/bin'].join(path.delimiter), 'the environment\'s programs still come first');
  assert.equal(out.PYTHONPATH, ['/my/lib', '/base/py'].join(path.delimiter));
  assert.equal(out.ANTHROPIC_BASE_URL, 'http://x', 'the person\'s commands get everything');
  // Claude's own process doesn't get what Claude itself reads (which account it uses).
  assert.equal(withVars(env, [{ name: 'ANTHROPIC_BASE_URL', value: 'http://x' }, { name: 'A', value: '1' }], { base, claude: true }).ANTHROPIC_BASE_URL, undefined);
  // Without an environment, the person's folders simply come first.
  assert.equal(withVars({}, [{ name: 'PATH', value: '/my/tools' }], { base }).PATH, ['/my/tools', '/usr/bin:/bin'].join(path.delimiter));
});

test('what a job ran with keeps names, and values only of the variables that aren\'t secret', () => {
  const list = [{ name: 'DEVICE', value: '1', from: 'job' }, { name: 'WANDB_API_KEY', value: SECRET, secret: true, from: 'project' }];
  const ran = ranWith({ kind: 'conda', name: 'fit' }, list);
  assert.deepEqual(ran, { env: 'conda environment “fit”', vars: [{ name: 'DEVICE', value: '1', from: 'job' }, { name: 'WANDB_API_KEY', secret: true, from: 'project' }] });
  assert.ok(!JSON.stringify(ran).includes(SECRET));
  assert.deepEqual(secretValues([...list, { name: 'SHORT_KEY', value: 'abc', secret: true }]), [SECRET], 'too short to hide safely');
  assert.equal(ownVarsWords(ran), 'DEVICE=1');
});

test('secret values never appear in what Claude is told: tasks, chats, files it makes, job lists', () => {
  const vars = [{ name: 'WANDB_API_KEY', value: SECRET, secret: true }, { name: 'CUDA_VISIBLE_DEVICES', value: '1', secret: false }];
  const note = varsNote(vars);
  assert.match(note, /WANDB_API_KEY/);
  assert.match(note, /CUDA_VISIBLE_DEVICES=1/);
  assert.ok(!note.includes(SECRET));
  const task = systemPrompt({ kind: 'task', branch: 'feature/x', base: 'main', worktree: '/nowhere' }, { vars });
  assert.match(task, /WANDB_API_KEY` \(secret/);
  assert.ok(!task.includes(SECRET));
  const chat = chatStandingSections({ branch: 'main', vars: note }).map((s) => s.text).join('');
  const turn = turnPrompt({ text: 'hi', branch: 'main', fromBuild: true, standing: chat });
  for (const p of [chat, turn]) {
    assert.match(p, /WANDB_API_KEY/);
    assert.ok(!p.includes(SECRET));
  }
  const ran = ranWith(null, mergeVars(vars, [{ name: 'HF_TOKEN', value: SECRET, secret: true }, { name: 'SEED', value: '7' }]));
  const jobs = jobsNote([{ command: 'python train.py', status: 'done', exitCode: 0, startedAt: 1, endedAt: 2, text: '', ranWith: ran }]);
  assert.match(jobs, /HF_TOKEN \(secret, value not shown\), SEED=7/);
  const con = consoleNote([{ n: 1, runs: [{ command: 'python train.py', status: 'done', exitCode: 0, startedAt: 1, endedAt: 2, text: '', ranWith: ran }] }]);
  assert.match(con, /HF_TOKEN \(secret, value not shown\)/);
  for (const p of [jobs, con]) assert.ok(!p.includes(SECRET));
});

test('a task\'s Claude and everything it runs get the variables (not Claude\'s own account settings), and its prompt names them only', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const data = path.join(dir, 'data');
    saveVars(data, { vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '1' }, { name: 'WANDB_API_KEY', value: SECRET }, { name: 'ANTHROPIC_API_KEY', value: 'not-for-claude' }] });
    const jobs = new Jobs(new Repo(repoDir), data);
    const env = jobs.jobEnv({ env: null, deps: [], worktree: repoDir });
    assert.equal(env.CUDA_VISIBLE_DEVICES, '1');
    assert.equal(env.WANDB_API_KEY, SECRET, 'the scripts Claude runs need the real value');
    assert.equal(env.ANTHROPIC_API_KEY, undefined, 'it never changes which account Claude uses');
    const prompt = systemPrompt({ kind: 'task', branch: 'x', base: 'main', worktree: repoDir }, { vars: jobs.varsOf() });
    assert.match(prompt, /CUDA_VISIBLE_DEVICES=1/);
    assert.ok(!prompt.includes(SECRET));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('files Claude makes and evidence checks run with the variables too', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const vars = [{ name: 'CUDA_VISIBLE_DEVICES', value: '1' }, { name: 'ANTHROPIC_BASE_URL', value: 'http://x' }];
    const made = new Deliverables(new Repo(repoDir), path.join(dir, 'data'), { projectVars: () => vars });
    const claudeEnv = made.claudeEnv(null, null, path.join(dir, 'scratch', 'one'));
    assert.equal(claudeEnv.CUDA_VISIBLE_DEVICES, '1');
    assert.equal(claudeEnv.ANTHROPIC_BASE_URL, undefined);
    const checks = new EvidenceChecks(new Repo(repoDir), path.join(dir, 'data'), { projectVars: () => vars, imports: () => null });
    const env = checks.envIn({}, repoDir, null, {});
    assert.equal(env.CUDA_VISIBLE_DEVICES, '1');
    assert.equal(env.ANTHROPIC_BASE_URL, 'http://x', 'the project\'s own commands get everything');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a chat command gets the project\'s variables, its own values win, and Claude never sees a secret', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, 'show.sh'), 'echo "DEVICE=$CUDA_VISIBLE_DEVICES MODE=$MODE"\necho "key: $WANDB_API_KEY"\n');
    const data = path.join(dir, 'data');
    saveVars(data, { vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '0' }, { name: 'MODE', value: 'fast' }, { name: 'WANDB_API_KEY', value: SECRET }, { name: 'ANTHROPIC_BASE_URL', value: 'http://not-for-claude' }] });
    const jobs = new Jobs(new Repo(repoDir), data);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash show.sh\n```');
    const chats = new Chats(new Repo(repoDir), data, { bin: fakeClaude(dir), runFolder: () => work, projectVars: (jobVars) => jobs.varsOf(jobVars) });
    await chats.send('run show.sh', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && lastRun(v) && !lastRun(v).checking);

    // The chat's Claude: told the names, never the secret's value; it runs with the variables, but not its account's.
    const log = fs.readFileSync(path.join(dir, 'runs.log'), 'utf8');
    assert.match(log, /WANDB_API_KEY/);
    assert.match(log, /CUDA_VISIBLE_DEVICES=0/);
    assert.ok(!log.includes(SECRET), 'the secret value is never in what Claude is given');
    assert.match(log, /DEVICE=0\n/);
    assert.match(log, /ANTHROPIC=\n/);

    // "For this command only" on the approval card: CUDA_VISIBLE_DEVICES=1 wins over the project's 0.
    await chats.approveRun('main', lastRun(view).id, { vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '1' }] });
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    const out = lastRun(view).output;
    assert.match(out, /DEVICE=1 MODE=fast/);
    assert.ok(!out.includes(SECRET), 'a secret printed by the command shows as dots');
    assert.match(out, /key: ••••••/);
    const job = chats.jobs.get(lastRun(view).jobId);
    assert.equal(job.ranWith.vars.length, 4);
    assert.deepEqual(job.ranWith.vars.find((v) => v.name === 'CUDA_VISIBLE_DEVICES'), { name: 'CUDA_VISIBLE_DEVICES', value: '1', from: 'job', replaced: 'project', replacedValue: '0' });
    assert.ok(!JSON.stringify(chats.viewOf('main')).includes(SECRET), 'the page never gets it either');
    assert.ok(!JSON.stringify(chats.jobs.list()).includes(SECRET));
    assert.ok(!fs.readFileSync(chats.jobs.logFile(job.id), 'utf8').includes(SECRET), 'nor its saved output');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a Console job keeps its own variables, and running it again uses them again (or the changed ones)', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(repoDir, 'show.sh'), 'echo "DEVICE=$CUDA_VISIBLE_DEVICES TOKEN=${#HF_TOKEN}"\n');
    const data = path.join(dir, 'data');
    saveVars(data, { vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '0' }] });
    const jobs = new Jobs(new Repo(repoDir), data);
    const chats = new Chats(new Repo(repoDir), data, { bin: '/bin/false', runFolder: () => repoDir, projectVars: (jobVars) => jobs.varsOf(jobVars) });
    const own = chats.jobVarsFrom([{ name: 'CUDA_VISIBLE_DEVICES', value: '1' }, { name: 'HF_TOKEN', value: SECRET }]);
    const { tab, job } = await chats.consoleRun({ command: 'bash show.sh', branch: 'main', defaultBranch: 'main', jobVars: own });
    let ended = await jobEnded(chats, job.id);
    assert.match(chats.jobs.tailText(ended.id), new RegExp(`DEVICE=1 TOKEN=${SECRET.length}`));
    assert.deepEqual(ended.jobVars, [{ name: 'CUDA_VISIBLE_DEVICES', value: '1', secret: false }, { name: 'HF_TOKEN', value: '', secret: true, hasValue: true }], 'the page sees the secret only as set');

    // Run again: the same variables, the secret too.
    const again = await chats.rerun(tab.id, {});
    ended = await jobEnded(chats, again.job.id);
    assert.match(chats.jobs.tailText(ended.id), new RegExp(`DEVICE=1 TOKEN=${SECRET.length}`));

    // Changed before running again: the secret kept as it was (the page sends `keep`), the device changed.
    const changed = await chats.rerun(tab.id, { vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '2' }, { name: 'HF_TOKEN', keep: true, secret: true }] });
    ended = await jobEnded(chats, changed.job.id);
    assert.match(chats.jobs.tailText(ended.id), new RegExp(`DEVICE=2 TOKEN=${SECRET.length}`));

    // Without its own any more: the project's value.
    const plain = await chats.rerun(tab.id, { vars: [] });
    ended = await jobEnded(chats, plain.job.id);
    assert.match(chats.jobs.tailText(ended.id), /DEVICE=0 TOKEN=0/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
