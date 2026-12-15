// Run with: npm test
// Hiding the person's secret values in what the commands Claude runs itself print back to it (see hideOutput.js): the
// filter, the environment that points Claude Code at it, and real commands run through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs, systemPrompt } from './jobs.js';
import { Deliverables } from './deliverables.js';
import { saveVars, varsNote } from './projectVars.js';
import {
  HIDE_NAMES, HIDE_PREFIX, HIDE_SHELL, exitCodeOf, hideSecretsEnv, hiddenMark, makeHider, pickShell, runHidden, secretsFromEnv, secretsToHide, withOwnPrefix,
} from './hideOutput.js';

const SECRET = 'sk-very-secret-value-123';
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'hide-output.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bs-hide-'));
const posix = process.platform !== 'win32';
const SH = posix ? pickShell({ PATH: process.env.PATH }) ?? '/bin/sh' : null;

/** All a hider passes on for `chunks`, flushed at the end, as text. */
function through(secrets, chunks) {
  const h = makeHider(secrets);
  const parts = chunks.map((c) => h.push(Buffer.from(c, 'utf8')));
  parts.push(h.flush());
  return Buffer.concat(parts).toString('utf8');
}

test('only secrets long enough, and not Claude\'s own settings, are hidden', () => {
  const list = [
    { name: 'WANDB_API_KEY', value: SECRET, secret: true },
    { name: 'SHORT_TOKEN', value: 'abc', secret: true },
    { name: 'SEED', value: '1234567', secret: false },
    { name: 'ANTHROPIC_API_KEY', value: 'sk-not-for-claude', secret: true },
  ];
  assert.deepEqual(secretsToHide(list), [{ name: 'WANDB_API_KEY', value: SECRET }]);
  assert.deepEqual(secretsFromEnv({ [HIDE_NAMES]: '["WANDB_API_KEY","MISSING_TOKEN"]', WANDB_API_KEY: SECRET }), [{ name: 'WANDB_API_KEY', value: SECRET }]);
  assert.deepEqual(secretsFromEnv({ [HIDE_NAMES]: 'not json' }), []);
});

test('a secret value is replaced by its name, also when it comes in pieces', () => {
  const s = [{ name: 'WANDB_API_KEY', value: SECRET }];
  assert.equal(through(s, [`key=${SECRET}\n`]), `key=${hiddenMark('WANDB_API_KEY')}\n`);
  assert.equal(through(s, ['key=sk-very-', 'secret-val', 'ue-123 and again ', SECRET]), `key=[hidden: WANDB_API_KEY] and again [hidden: WANDB_API_KEY]`);
  // (The start of a secret that turns out not to be one is passed on as it is.)
  assert.equal(through(s, ['it ends with sk-very', '-nice\n']), 'it ends with sk-very-nice\n');
  assert.equal(through(s, ['ends with sk-very']), 'ends with sk-very');
});

test('a secret inside a longer one doesn\'t break it up, and output that isn\'t text passes unchanged', () => {
  const s = [{ name: 'SHORT_KEY', value: 'abcdef' }, { name: 'LONG_KEY', value: 'xxabcdefyy' }];
  assert.equal(through(s, ['1 xxabcdefyy 2 abcdef']), '1 [hidden: LONG_KEY] 2 [hidden: SHORT_KEY]');
  const bytes = Buffer.from([0, 255, 254, 0x61, 0xc3]);
  const h = makeHider([{ name: 'A_TOKEN', value: 'päss-wörd' }]);
  assert.deepEqual(Buffer.concat([h.push(bytes), h.flush()]), bytes);
  assert.equal(through([{ name: 'A_TOKEN', value: 'päss-wörd' }], ['x päss-w', 'örd ✓']), 'x [hidden: A_TOKEN] ✓');
});

test('Claude\'s environment points Claude Code at the filter only when there is a secret to hide, never with its value', () => {
  const dir = tmp();
  try {
    const list = [{ name: 'WANDB_API_KEY', value: SECRET, secret: true }];
    assert.deepEqual(hideSecretsEnv({ A: '1' }, [{ name: 'SEED', value: '1234567', secret: false }], { dataDir: dir, shell: '/bin/bash' }), { A: '1' });
    assert.deepEqual(hideSecretsEnv({ A: '1' }, list, { dataDir: dir, shell: '/bin/bash', platform: 'win32' }), { A: '1' });
    assert.deepEqual(hideSecretsEnv({ A: '1' }, list, { dataDir: dir, shell: null }), { A: '1' }, 'no bash or zsh: left as it was');
    const env = hideSecretsEnv({ A: '1', WANDB_API_KEY: SECRET }, list, { dataDir: dir, shell: '/bin/bash', base: {}, platform: 'linux' });
    assert.equal(env.CLAUDE_CODE_SHELL, '/bin/bash', 'Claude Code and the filter use the same shell');
    assert.equal(env[HIDE_SHELL], '/bin/bash');
    assert.equal(env[HIDE_NAMES], '["WANDB_API_KEY"]');
    assert.equal(env.CLAUDE_CODE_SHELL_PREFIX, path.join(dir, 'bin', 'hide-output'));
    assert.equal(env[HIDE_PREFIX], undefined);
    const launcher = fs.readFileSync(env.CLAUDE_CODE_SHELL_PREFIX, 'utf8');
    assert.match(launcher, /^#!\/bin\/sh\nexec '.+' '.+hide-output\.js' "\$@"\n$/);
    assert.ok(!launcher.includes(SECRET));
    // (The person's own prefix still runs, inside the filter.)
    const chained = hideSecretsEnv({}, list, { dataDir: dir, shell: '/bin/bash', base: { CLAUDE_CODE_SHELL_PREFIX: '/usr/bin/audit -q' }, platform: 'linux' });
    assert.equal(chained[HIDE_PREFIX], '/usr/bin/audit -q');
    assert.equal(withOwnPrefix('/usr/bin/audit -q', "echo 'hi'"), `'/usr/bin/audit' -q 'echo '\\''hi'\\'''`);
    assert.equal(withOwnPrefix('/usr/bin/audit', 'ls'), "'/usr/bin/audit' 'ls'");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the shell is picked as Claude Code picks it', () => {
  const have = new Set(['/usr/bin/bash', '/usr/bin/zsh', '/opt/zsh']);
  const exists = (f) => have.has(f);
  assert.equal(pickShell({ SHELL: '/opt/zsh', PATH: '/usr/bin' }, exists), '/opt/zsh');
  assert.equal(pickShell({ CLAUDE_CODE_SHELL: '/usr/bin/zsh', SHELL: '/bin/fish', PATH: '/usr/bin' }, exists), '/usr/bin/zsh');
  assert.equal(pickShell({ SHELL: '/bin/fish', PATH: '/usr/bin' }, exists), '/usr/bin/bash');
  assert.equal(pickShell({ SHELL: '/usr/local/bin/zsh', PATH: '/usr/bin' }, exists), '/usr/bin/zsh', 'zsh first for a zsh person, as Claude Code does');
  assert.equal(pickShell({ PATH: '/nowhere' }, () => false), null);
  assert.equal(exitCodeOf(3, null), 3);
  assert.equal(exitCodeOf(null, 'SIGTERM'), 143);
});

test('a command run through the filter prints its secrets hidden, keeps its exit code and its error output', { skip: !posix }, async () => {
  const out = new PassThrough();
  const err = new PassThrough();
  const got = { out: '', err: '' };
  out.on('data', (c) => (got.out += c));
  err.on('data', (c) => (got.err += c));
  const env = { ...process.env, WANDB_API_KEY: SECRET, [HIDE_NAMES]: '["WANDB_API_KEY"]', [HIDE_SHELL]: SH };
  const code = await runHidden(['echo "key: $WANDB_API_KEY"; env | grep ^WANDB_API_KEY; echo "oops $WANDB_API_KEY" >&2; exit 7'], { env, stdout: out, stderr: err });
  assert.equal(code, 7);
  assert.equal(got.out, 'key: [hidden: WANDB_API_KEY]\nWANDB_API_KEY=[hidden: WANDB_API_KEY]\n');
  assert.equal(got.err, 'oops [hidden: WANDB_API_KEY]\n');
});

test('the person\'s own shell prefix still wraps the command', { skip: !posix }, async () => {
  const dir = tmp();
  try {
    const own = path.join(dir, 'own-prefix');
    fs.writeFileSync(own, '#!/bin/sh\necho "audited"\nexec /bin/sh -c "$1"\n', { mode: 0o755 });
    const out = new PassThrough();
    let text = '';
    out.on('data', (c) => (text += c));
    const env = { ...process.env, MY_TOKEN: SECRET, [HIDE_NAMES]: '["MY_TOKEN"]', [HIDE_SHELL]: SH, [HIDE_PREFIX]: own };
    const code = await runHidden(['echo "$MY_TOKEN"'], { env, stdout: out, stderr: new PassThrough() });
    assert.equal(code, 0);
    assert.equal(text, 'audited\n[hidden: MY_TOKEN]\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a command that leaves a program running in the background returns at once, and what it prints later is still hidden', { skip: !posix }, async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'out.txt');
    const fd = fs.openSync(file, 'w');
    // (Error output goes to a file too: a pipe would stay open as long as the background program runs, filter or not.)
    const fe = fs.openSync(path.join(dir, 'err.txt'), 'w');
    const env = { ...process.env, MY_TOKEN: SECRET, [HIDE_NAMES]: '["MY_TOKEN"]', [HIDE_SHELL]: SH };
    const started = Date.now();
    const r = spawnSync(process.execPath, [SCRIPT, '(sleep 1; echo "later $MY_TOKEN") & echo "now $MY_TOKEN"; exit 4'], { env, stdio: ['ignore', fd, fe] });
    fs.closeSync(fd);
    fs.closeSync(fe);
    const took = Date.now() - started;
    assert.equal(r.status, 4);
    assert.ok(took < 900, `it didn't wait for the background program (took ${took} ms)`);
    for (let i = 0; i < 40 && !fs.readFileSync(file, 'utf8').includes('later'); i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(fs.readFileSync(file, 'utf8'), 'now [hidden: MY_TOKEN]\nlater [hidden: MY_TOKEN]\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude Code\'s own way of calling the prefix works: the launcher gets the whole command line as one argument', { skip: !posix }, () => {
  const dir = tmp();
  try {
    const env = hideSecretsEnv({ MY_TOKEN: SECRET }, [{ name: 'MY_TOKEN', value: SECRET, secret: true }], { dataDir: dir, shell: SH, platform: 'linux' });
    // (As Claude Code does: its shell runs "'<prefix>' '<command>'", the command keeping the folder it ends in.)
    const cwdFile = path.join(dir, 'cwd');
    const inner = `cd ${dir} && echo "x=$MY_TOKEN" && pwd -P >| ${cwdFile}`;
    const r = spawnSync(SH, ['-c', `'${env.CLAUDE_CODE_SHELL_PREFIX}' '${inner}'`], { env: { ...process.env, ...env }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'x=[hidden: MY_TOKEN]\n');
    assert.equal(fs.readFileSync(cwdFile, 'utf8').trim(), fs.realpathSync(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  return repoDir;
}

test('a task\'s Claude and files Claude makes get the filter when the project has a secret, and Claude is told what it sees', { skip: !posix }, async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const data = path.join(dir, 'data');
    saveVars(data, { vars: [{ name: 'WANDB_API_KEY', value: SECRET }, { name: 'SEED', value: '7' }] });
    const jobs = new Jobs(new Repo(repoDir), data);
    const env = jobs.jobEnv({ env: null, deps: [], worktree: repoDir });
    assert.equal(env.WANDB_API_KEY, SECRET, 'the scripts Claude runs need the real value');
    assert.equal(env[HIDE_NAMES], '["WANDB_API_KEY"]');
    assert.equal(env.CLAUDE_CODE_SHELL_PREFIX, path.join(data, 'bin', 'hide-output'));
    const prompt = systemPrompt({ kind: 'task', branch: 'x', base: 'main', worktree: repoDir }, { vars: jobs.varsOf() });
    assert.match(prompt, /\[hidden: NAME\]/);
    assert.ok(!prompt.includes(SECRET));

    const made = new Deliverables(new Repo(repoDir), path.join(dir, 'made-data'), { projectVars: () => [{ name: 'DB_PASSWORD', value: SECRET, secret: true }] });
    const claudeEnv = made.claudeEnv(null, null, path.join(dir, 'scratch', 'one'));
    assert.equal(claudeEnv[HIDE_NAMES], '["DB_PASSWORD"]');
    assert.ok(claudeEnv.CLAUDE_CODE_SHELL_PREFIX);

    // (Without secrets nothing changes.)
    const plain = new Jobs(new Repo(repoDir), path.join(dir, 'plain'));
    assert.equal(plain.jobEnv({ env: null, deps: [], worktree: repoDir }).CLAUDE_CODE_SHELL_PREFIX, process.env.CLAUDE_CODE_SHELL_PREFIX);
    assert.ok(!varsNote([{ name: 'SEED', value: '7', secret: false }], { hidden: true }).includes('[hidden'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
