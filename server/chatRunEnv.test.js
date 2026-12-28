// Run with: npm test
// Environment variables Claude sets for one command or job (```run env="CUDA_VISIBLE_DEVICES="```, see envAsked in
// chatRuns.js): read apart from the command, kept with it (so running it again uses them again), asked about every
// time, and shown as an "Environment" line on the card and the Console job, saying when one replaces the project's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { Jobs } from './jobs.js';
import { ENV_WHY, envAsked, jobBlock, runBlock, runHowTo, takeRuns } from './chatRuns.js';
import { mergeVars, ownVarsWords, ranWith, saveVars } from './projectVars.js';
import { ownEnvList, ownEnvWords, previewRanWith, ranWithList, replacedWords } from '../web/src/runVars.js';

const F = '```';

test('a block\'s env="NAME=value" parts are read as variables for that run, apart from the command', () => {
  assert.deepEqual(envAsked('env="CUDA_VISIBLE_DEVICES="'), [{ name: 'CUDA_VISIBLE_DEVICES', value: '', secret: false }], 'an empty value still sets it');
  assert.deepEqual(envAsked('name="cpu" env="CUDA_VISIBLE_DEVICES=" env=\'WANDB_MODE=offline\' env=SEED=3').map((v) => [v.name, v.value]), [
    ['CUDA_VISIBLE_DEVICES', ''], ['WANDB_MODE', 'offline'], ['SEED', '3'],
  ]);
  // Several in one, and a value with spaces (and with '=' in it) kept whole.
  assert.deepEqual(envAsked('env="A=1 B=2"').map((v) => [v.name, v.value]), [['A', '1'], ['B', '2']]);
  assert.deepEqual(envAsked('env="XLA_FLAGS=--xla_a --xla_b=3"').map((v) => [v.name, v.value]), [['XLA_FLAGS', '--xla_a --xla_b=3']]);
  // A name given twice keeps its last value; names that can't be one are left out.
  assert.deepEqual(envAsked('env="A=1" env="A=2"').map((v) => [v.name, v.value]), [['A', '2']]);
  assert.deepEqual(envAsked('env="9X=1" env="BRANCH_SPACE_HOME=/x" env="HOME=/tmp" env="=1" env="OK=yes"').map((v) => v.name), ['OK']);
  assert.deepEqual(envAsked(''), []);
  assert.deepEqual(envAsked('name="environment"'), [], 'only env= counts');
});

test('run and job blocks carry their variables; a value never counts as the block\'s name, branch, type or slot', () => {
  assert.deepEqual(runBlock({ info: 'env="CUDA_VISIBLE_DEVICES="', body: 'python train.py\n' }), {
    command: 'python train.py', name: null, type: null, env: [{ name: 'CUDA_VISIBLE_DEVICES', value: '', secret: false }],
  });
  assert.equal(runBlock({ info: '', body: 'npm test' }).env, undefined, 'none set: none kept');
  const tricky = runBlock({ info: 'env="X=a name=b branch=c type=desktop"', body: 'npm test' });
  assert.equal(tricky.name, null);
  assert.equal(tricky.branch, undefined);
  assert.equal(tricky.type, null);
  const job = jobBlock({ info: 'name="cpu-run" env="CUDA_VISIBLE_DEVICES=" env="Q=slot=2"', body: 'python train.py' });
  assert.equal(job.name, 'cpu-run');
  assert.equal(job.job, true);
  assert.equal(job.slot, undefined, 'slot=2 inside a value is not a slot');
  assert.deepEqual(job.env.map((v) => v.name), ['CUDA_VISIBLE_DEVICES', 'Q']);
  // From a whole reply.
  const { runs, text } = takeRuns(`On the CPU:\n\n${F}job name="cpu" env="CUDA_VISIBLE_DEVICES="\npython train.py\n${F}\n`);
  assert.equal(text.trim(), 'On the CPU:');
  assert.deepEqual(runs[0].env, [{ name: 'CUDA_VISIBLE_DEVICES', value: '', secret: false }]);
});

test('Claude is told to set variables on the block, not in front of the command, and that they win over the project\'s', () => {
  const how = runHowTo();
  assert.match(how, /env="CUDA_VISIBLE_DEVICES="/);
  assert.match(how, /Never write NAME=value in front of the command/);
  assert.match(how, /"Environment" line/);
  assert.match(how, /win over the project's own variable of the same name/);
  assert.match(how, /running it again uses them again/);
});

test('a run\'s own value that takes the place of the project\'s says so, for the page and for Claude', () => {
  const merged = mergeVars([{ name: 'CUDA_VISIBLE_DEVICES', value: '0', from: 'project' }, { name: 'DATA', value: 'd', from: '.env' }], [
    { name: 'CUDA_VISIBLE_DEVICES', value: '' }, { name: 'DATA', value: 'e' }, { name: 'NEW', value: '1' },
  ]);
  assert.deepEqual(merged.map((v) => [v.name, v.from, v.replaced]), [['CUDA_VISIBLE_DEVICES', 'job', 'project'], ['DATA', 'job', '.env'], ['NEW', 'job', undefined]]);
  const ran = ranWith(null, merged);
  assert.equal(ownVarsWords(ran), 'CUDA_VISIBLE_DEVICES= (instead of the project\'s value), DATA=e (instead of the .env file\'s value), NEW=1');
  // The page: the Environment line and the list under "Ran with 3 variables".
  assert.deepEqual(ownEnvList(ran), [
    { name: 'CUDA_VISIBLE_DEVICES', text: 'CUDA_VISIBLE_DEVICES=', empty: true, secret: false, note: 'instead of the project’s “0”' },
    { name: 'DATA', text: 'DATA=e', empty: false, secret: false, note: 'instead of the .env file’s “d”' },
    { name: 'NEW', text: 'NEW=1', empty: false, secret: false, note: '' },
  ]);
  assert.equal(ownEnvWords(ran), 'CUDA_VISIBLE_DEVICES= (empty) (instead of the project’s “0”), DATA=e (instead of the .env file’s “d”), NEW=1');
  assert.equal(ranWithList(ran)[0].note, 'for this one only', 'the list shows the replaced value itself, struck through');
  assert.deepEqual(ranWithList(ran)[0].replaces, { value: '0' });
  assert.equal(replacedWords(undefined), '');
  // With the value it replaced, the note names it (each note is in its own variable's chip, see EnvLine).
  assert.equal(replacedWords('project', '0'), 'instead of the project’s “0”');
  assert.equal(replacedWords('project', ''), 'instead of the project’s (empty) value');
  assert.equal(replacedWords('.env', 'x'), 'instead of the .env file’s “x”');
  assert.equal(ownEnvList({ vars: [{ name: 'WANDB_MODE', value: 'offline', from: 'job', replaced: 'project', replacedValue: 'online' }] })[0].note, 'instead of the project’s “online”');
  assert.equal(ownEnvList({ vars: [{ name: 'T', value: 'a', secret: true, from: 'job', replaced: 'project', replacedSecret: true }] })[0].note, 'instead of the project’s value', 'a secret one is never named');
  // Before it runs, from the project's settings as the page has them.
  const before = previewRanWith(null, { vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '0', secret: false }] }, [{ name: 'CUDA_VISIBLE_DEVICES', value: '' }, { name: 'MODE', value: 'x' }]);
  assert.deepEqual(before.vars, [{ name: 'CUDA_VISIBLE_DEVICES', value: '', from: 'job', replaced: 'project', replacedValue: '0' }, { name: 'MODE', value: 'x', from: 'job' }]);
  // Only the run's own go on the Environment line; a secret as dots.
  assert.deepEqual(ownEnvList({ vars: [{ name: 'P', value: '1', from: 'project' }, { name: 'HF_TOKEN', secret: true, from: 'job' }] }).map((v) => v.text), ['HF_TOKEN=••••••']);
  assert.equal(ownEnvWords({ vars: [] }), '');
});

// ---- in a chat, with a stand-in for Claude --------------------------------------------------------------------

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'show.sh'), 'echo "DEVICE=[$CUDA_VISIBLE_DEVICES] MODE=$MODE"\n');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  return repoDir;
}

/** A stand-in for the claude CLI that answers with reply-<n>.txt, and logs what it was given. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/reply-$n.txt" ]; then r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply-$n.txt"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

const lastRun = (view) => view.messages.filter((m) => m.role === 'run').at(-1);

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

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-runenv-'));

test('a command Claude set variables for: kept with it, asked about every time, run with them over the project\'s', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const data = path.join(dir, 'data');
    saveVars(data, { vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '0' }, { name: 'MODE', value: 'fast' }] });
    const jobs = new Jobs(new Repo(repoDir), data);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), `On the CPU:\n\n${F}run env="CUDA_VISIBLE_DEVICES="\nbash show.sh\n${F}`);
    const chats = new Chats(new Repo(repoDir), data, { bin: fakeClaude(dir), runFolder: () => repoDir, projectVars: (jobVars) => jobs.varsOf(jobVars) });
    // (Even a command the person chose to always allow asks again when Claude set variables for it.)
    chats.allowed.add('bash show.sh');
    await chats.send('run show.sh on the cpu', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    let m = lastRun(view);
    assert.equal(m.command, 'bash show.sh', 'the command stays as it is, without the variable in front');
    assert.deepEqual(m.jobVars, [{ name: 'CUDA_VISIBLE_DEVICES', value: '', secret: false }], 'the card has them as its own');
    assert.equal(m.status, 'asking', 'not run without asking');
    assert.equal(m.canAlways, false);
    assert.equal(m.why, ENV_WHY);

    // Approved as it is (the page sends nothing else): it runs with the empty value instead of the project's 0.
    await chats.approveRun('main', m.id, {});
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    m = lastRun(view);
    assert.match(m.output, /DEVICE=\[\] MODE=fast/);
    const job = chats.jobs.get(m.jobId);
    assert.deepEqual(job.ranWith.vars.find((v) => v.name === 'CUDA_VISIBLE_DEVICES'), { name: 'CUDA_VISIBLE_DEVICES', value: '', from: 'job', replaced: 'project', replacedValue: '0' });

    // Kept as a job in the Console and run again: the same variables.
    const kept = await chats.keepAsJob('main', m.id);
    const tabId = kept?.tab?.id ?? chats.jobs.get(m.jobId).tab;
    assert.ok(tabId, 'kept as a Console job');
    const again = await chats.rerun(tabId, {});
    const ended = await jobEnded(chats, again.job.id);
    assert.match(chats.jobs.tailText(ended.id), /DEVICE=\[\] MODE=fast/);
    assert.match(ownVarsWords(ended.ranWith), /CUDA_VISIBLE_DEVICES= \(instead of the project's value\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the person can change Claude\'s variables on the card before approving', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const data = path.join(dir, 'data');
    const jobs = new Jobs(new Repo(repoDir), data);
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), `${F}run env="CUDA_VISIBLE_DEVICES=" env="MODE=slow"\nbash show.sh\n${F}`);
    const chats = new Chats(new Repo(repoDir), data, { bin: fakeClaude(dir), runFolder: () => repoDir, projectVars: (jobVars) => jobs.varsOf(jobVars) });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    await chats.approveRun('main', lastRun(view).id, { vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '1' }] });
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.match(lastRun(view).output, /DEVICE=\[1\] MODE=$/m, 'what the person left on the card, not what Claude wrote');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the Variables line shows on the card once, apart from the command, before and after it runs', async (t) => {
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
    const { EnvLine } = await server.ssrLoadModule('/web/src/RunVars.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = (m, props = {}) => renderToStaticMarkup(createElement(RunMessage, { m: { id: 'm1', role: 'run', command: 'python train.py', branch: 'main', ...m }, branch: 'main', defaultBranch: 'main', onRun: () => {}, onKeep: () => {}, ...props }));

    // Waiting for the person: the line, with the variable, under the command, ending in "Change"; said once, under
    // one name (no "Runs with 1 variable", no "Change the variables for this command only (1)").
    const asking = html({ status: 'asking', canAlways: false, why: ENV_WHY, envAsked: true, jobVars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '', secret: false }] });
    assert.match(asking, /<code class="msg-run-command">python train\.py<\/code><\/div><div class="card-vars small"><div class="run-env small"[^>]*><span class="run-env-label">Variables<\/span><span class="run-env-var"><code>CUDA_VISIBLE_DEVICES=<\/code><span class="run-env-note muted">\(empty\)<\/span><\/span>/);
    assert.match(asking, /<button type="button" class="link small"[^>]*>Change<\/button><\/div>/);
    assert.doesNotMatch(asking, /Runs with|Change the variables|Environment</);
    assert.equal((asking.match(/CUDA_VISIBLE_DEVICES=/g) ?? []).length, 1, 'the variable once');
    assert.doesNotMatch(asking, />Always allow</);
    // None set: no line, only the way to add one.
    const none = html({ status: 'asking', canAlways: true });
    assert.doesNotMatch(none, /run-env/);
    assert.match(none, />\+ Variables for this command only</);
    // Once it ran: its "Ran with" block right under the command, its own variable saying it replaced the project's value…
    const ran = { env: null, vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '', from: 'job', replaced: 'project' }, { name: 'MODE', value: 'fast', from: 'project' }] };
    const done = html({ status: 'done', jobId: 'j1', ranWith: ran });
    assert.match(done, /python train\.py<\/code><\/div><details class="ran-with-block small"><summary class="ran-with-line"[^>]*><span class="ran-with-head">Ran with<\/span><span class="run-env-var"><code>CUDA_VISIBLE_DEVICES=<\/code><span class="run-env-note muted">\(empty, instead of the project’s value\)<\/span><\/span>/);
    // …and the project's own only counted on the summary line (listed in its fold), without the run's own again.
    assert.match(done, /<span class="ran-with-rest muted">\+ 1 project variable<\/span>/);
    assert.doesNotMatch(done, /MODE=fast/, 'only the run\'s own are on the summary line');
    assert.equal((done.match(/CUDA_VISIBLE_DEVICES/g) ?? []).length, 1, 'the variable once');
    assert.doesNotMatch(done, /run-env-label|Ran in:|ran-with small/, 'no "Variables" line nor "Ran with N variables" line beside it');
    // The amber line still says what a waiting card's own variables do.
    assert.match(renderToStaticMarkup(createElement(EnvLine, { ran })), /It ran with them on top of the project&#x27;s own/);
  } finally {
    await server.close();
  }
});
