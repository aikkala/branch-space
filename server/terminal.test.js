// Run with: npm test
// A terminal in the Console (see server/terminal.js and Chats.openTerminal): the person's own shell, started at once (never
// queued) in the branch's folder with exactly the environment a job there gets, its own command history read back newest
// first for "Pick a command to make a job from", and closing it ending the shell (asking first while something runs in it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { Jobs } from './jobs.js';
import { consoleNote } from './consoleTabs.js';
import { ptyUnavailable } from './pty.js';
import { saveVars } from './projectVars.js';
import { TERMINAL_ENV, bashRc, parseHistory, prepareTerminal, terminalShell, zshRcs } from './terminal.js';

const SECRET = 'sk-terminal-secret-456';
const bash = ['/bin/bash', '/usr/bin/bash'].find((p) => fs.existsSync(p));
const skip = process.platform === 'win32' || ptyUnavailable() || !bash ? 'needs bash and a pseudo-terminal' : false;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-terminal-'));

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  await git(['branch', 'feature'], { cwd: repoDir });
  return repoDir;
}

/** Wait until `check(text)` holds for job `id`'s output so far (as plain text). */
async function until(jobs, id, check, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const text = jobs.tailText(id);
    if (check(text, jobs.get(id))) return text;
    if (Date.now() > end) throw new Error(`timed out; the terminal showed:\n${text.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A project with a conda environment, a variable and a secret one, a home folder with its own .bashrc, and Chats. */
async function setup(dir) {
  const repoDir = await makeRepo(dir);
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const prefix = path.join(dir, 'envs', 'fit');
  fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
  const env = { kind: 'conda', found: true, prefix, name: 'fit' };
  const data = path.join(dir, 'data');
  saveVars(data, { vars: [{ name: 'MY_SETTING', value: 'from-project' }, { name: 'HF_TOKEN', value: SECRET, secret: true }] });
  // The person's own start-up file: an alias (kept), and changes to the environment (put back as the job has it).
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, '.bashrc'), [
    "alias hello='echo hello-from-own-rc'",
    'export PATH="/from-own-rc:$PATH"',
    'export CONDA_PREFIX=/somewhere/else',
    'export FROM_OWN_RC=yes',
    'export PAGER=less',
    'HISTFILE="$HOME/.bash_history"',
    "PS1='bs-test$ '",
    '',
  ].join('\n'));
  const jobs = new Jobs(new Repo(repoDir), data);
  const chats = new Chats(new Repo(repoDir), data, { bin: '/bin/false', runFolder: (b) => (b === 'main' ? repoDir : work), projectEnv: () => env, projectVars: (jobVars) => jobs.varsOf(jobVars) });
  return { repoDir, work, prefix, home, chats };
}

/** Run `fn` with HOME set to `home` (the terminal's shell reads its start-up file from there). */
async function withHome(home, fn) {
  const was = process.env.HOME;
  process.env.HOME = home;
  try {
    return await fn();
  } finally {
    process.env.HOME = was;
  }
}

test('the shell is the person\'s bash or zsh, else bash', () => {
  const all = () => true;
  assert.deepEqual(terminalShell({ env: { SHELL: '/usr/bin/zsh' }, exists: all }), { path: '/usr/bin/zsh', name: 'zsh' });
  assert.deepEqual(terminalShell({ env: { SHELL: '/bin/bash' }, exists: all }), { path: '/bin/bash', name: 'bash' });
  assert.deepEqual(terminalShell({ env: { SHELL: '/usr/bin/fish' }, exists: all }), { path: '/bin/bash', name: 'bash' }, 'another shell: bash');
  assert.deepEqual(terminalShell({ env: {}, exists: all }), { path: '/bin/bash', name: 'bash' });
  assert.deepEqual(terminalShell({ env: { SHELL: '/opt/zsh' }, exists: (p) => p === '/usr/bin/bash' }), { path: '/usr/bin/bash', name: 'bash' }, 'a shell that isn\'t there: bash');
  assert.deepEqual(terminalShell({ env: {}, exists: () => false }), { path: '/bin/sh', name: 'sh' });
});

test('its start-up files give it its own history, pagers off, and never name the person\'s own history', () => {
  const dir = tmp();
  try {
    const hist = path.join(dir, "it's", 'history');
    assert.match(bashRc(hist), /HISTFILE='.*it'\\''s\/history'/);
    assert.match(bashRc(hist), /PROMPT_COMMAND="history -a/);
    assert.match(zshRcs(hist)['.zshrc'], /setopt INC_APPEND_HISTORY/);
    assert.match(zshRcs(hist)['.zshrc'], /fc -p '/);
    for (const text of [bashRc(hist), ...Object.values(zshRcs(hist))]) assert.doesNotMatch(text, /\.(bash|zsh)_history/);
    const b = prepareTerminal(path.join(dir, 'b'), { path: '/bin/bash', name: 'bash' });
    assert.deepEqual(b.argv.slice(1), ['--rcfile', path.join(dir, 'b', 'bashrc'), '-i']);
    assert.equal(b.history, path.join(dir, 'b', 'history'));
    assert.ok(fs.existsSync(b.history));
    for (const [k, v] of Object.entries(TERMINAL_ENV)) assert.equal(b.env[k], v);
    assert.deepEqual(Object.keys(TERMINAL_ENV).sort(), ['GIT_PAGER', 'MANPAGER', 'PAGER']);
    const z = prepareTerminal(path.join(dir, 'z'), { path: '/bin/zsh', name: 'zsh' }, { ZDOTDIR: '/my/zdot' });
    assert.equal(z.env.ZDOTDIR, path.join(dir, 'z', 'zsh'));
    assert.equal(z.env.__BS_ZDOTDIR, '/my/zdot', 'the person\'s own ZDOTDIR, for their .zshrc');
    assert.ok(fs.existsSync(path.join(dir, 'z', 'zsh', '.zshrc')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('its history reads back newest first, each command once, from bash\'s and zsh\'s files', () => {
  assert.deepEqual(parseHistory('ls\n#1700000000\nnpm test\nls\n\n  \npython train.py --epochs 3\n'), ['python train.py --epochs 3', 'ls', 'npm test']);
  assert.deepEqual(parseHistory(': 1700000000:0;make\n: 1700000001:2;for f in *; do\\\necho $f\\\ndone\n: 1700000002:0;make\n'), ['make', 'for f in *; do\necho $f\ndone']);
  assert.deepEqual(parseHistory(''), []);
  assert.equal(parseHistory(Array.from({ length: 300 }, (_, i) => `echo ${i}`).join('\n'), 5).length, 5);
});

test('a terminal starts at once in the branch\'s folder, with the environment a job there gets', { skip, timeout: 30000 }, async () => {
  const dir = tmp();
  try {
    const { work, prefix, home, chats } = await setup(dir);
    const { tab, job } = await withHome(home, () => chats.openTerminal({ branch: 'feature', defaultBranch: 'main', shell: { path: bash, name: 'bash' } }));
    try {
      assert.equal(job.status, 'running', 'started at once');
      assert.equal(job.terminal, 'bash');
      assert.equal(job.folder, work);
      assert.equal(job.branch, 'feature');
      assert.equal(job.pty, true);
      assert.equal(tab.runs[0], job.id);
      await until(chats.jobs, job.id, (t) => t.includes('bs-test$'));
      chats.jobs.keys(job.id, 'hello; echo "PWD=$(pwd) FIRST=${PATH%%:*} CP=$CONDA_PREFIX ENV=$CONDA_DEFAULT_ENV MINE=$MY_SETTING TOK=$HF_TOKEN PAGER=$PAGER GP=$GIT_PAGER RC=${FROM_OWN_RC:-gone}"\r');
      const text = await until(chats.jobs, job.id, (t) => /PWD=.*RC=\w+/.test(t));
      assert.match(text, /hello-from-own-rc/, 'the person\'s own start-up file ran (their aliases work)');
      const line = text.match(/PWD=.*RC=\w+/)[0];
      assert.match(line, new RegExp(`PWD=${work}\\b`), 'in the branch\'s folder');
      assert.match(line, new RegExp(`FIRST=${path.join(prefix, 'bin')}\\b`), 'the project\'s conda environment first on PATH, as for a job');
      assert.match(line, new RegExp(`CP=${prefix}\\b`));
      assert.match(line, /ENV=fit\b/);
      assert.match(line, /MINE=from-project\b/, 'the project\'s own variables');
      assert.match(line, /TOK=•+/, 'the secret one is there, hidden in the output');
      assert.doesNotMatch(chats.jobs.tailText(job.id), new RegExp(SECRET));
      assert.match(line, /PAGER=cat GP=cat/, 'pagers off');
      assert.match(line, /RC=gone/, 'what the start-up file added to the environment is gone again');
    } finally {
      await chats.jobs.endAndWait(job.id);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a terminal stays out of the queue, its slots and what an update waits for, and can\'t be run again', { skip, timeout: 30000 }, async () => {
  const dir = tmp();
  try {
    const { home, chats } = await setup(dir);
    // The one slot is taken by a job from the queue…
    const first = await chats.consoleRun({ command: 'sleep 30', branch: 'main', defaultBranch: 'main', queue: true });
    await until(chats.jobs, first.job.id, (_t, j) => j.status === 'running');
    // …yet a terminal starts at once, beside it, and is no part of the queue.
    const { tab, job } = await withHome(home, () => chats.openTerminal({ branch: 'main', defaultBranch: 'main', shell: { path: bash, name: 'bash' } }));
    try {
      assert.equal(job.status, 'running');
      assert.ok(!job.queue, 'not from the queue');
      assert.equal(job.slot, undefined, 'in no slot');
      assert.ok(!chats.jobs.queued().some((j) => j.id === job.id));
      // A job queued after it waits for the first one only.
      const second = await chats.consoleRun({ command: 'echo second', branch: 'main', defaultBranch: 'main', queue: true });
      assert.equal(chats.jobs.get(second.job.id).status, 'queued');
      chats.jobs.stop(first.job.id);
      await until(chats.jobs, second.job.id, (_t, j) => j.status !== 'queued' && j.status !== 'running', 15000);
      assert.equal(chats.jobs.get(job.id).status, 'running', 'the terminal is still open');
      // An open terminal is no work going on: an update of the app doesn't wait for it.
      assert.equal(chats.jobs.runningCount, 0);
      assert.equal(chats.console.runningCount, 0);
      assert.equal(chats.commandCount, 0);
      await assert.rejects(chats.rerun(tab.id, {}), /still running/);
      // Claude is told it is a terminal the person types in.
      const told = consoleNote([{ ...tab, runs: [chats.jobs.get(job.id)] }]);
      assert.match(told, /a terminal, the person's own interactive bash shell/);
      await chats.jobs.endAndWait(job.id);
      await assert.rejects(chats.rerun(tab.id, {}), /A terminal can't be run again/);
    } finally {
      await chats.jobs.endAndWait(job.id);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the commands typed in a terminal are read back newest first, without touching the person\'s own history', { skip, timeout: 30000 }, async () => {
  const dir = tmp();
  try {
    const { home, chats } = await setup(dir);
    const { job } = await withHome(home, () => chats.openTerminal({ branch: 'main', defaultBranch: 'main', shell: { path: bash, name: 'bash' } }));
    try {
      await until(chats.jobs, job.id, (t) => t.includes('bs-test$'));
      assert.deepEqual(chats.jobs.history(job.id), []);
      for (const [i, cmd] of ['echo one', 'echo two', 'echo one'].entries()) {
        chats.jobs.keys(job.id, `${cmd}\r`);
        // (Written once the next prompt shows.)
        await until(chats.jobs, job.id, (t) => (t.match(/bs-test\$/g) ?? []).length >= i + 2);
      }
      assert.deepEqual(chats.jobs.history(job.id), ['echo one', 'echo two'], 'newest first, each once');
    } finally {
      await chats.jobs.endAndWait(job.id);
    }
    assert.deepEqual(chats.jobs.history(job.id), ['echo one', 'echo two'], 'still there once it ended');
    assert.equal(fs.existsSync(path.join(home, '.bash_history')), false, 'the person\'s own history file isn\'t written');
    // Removed with its job.
    chats.jobs.dropFiles(job.id);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(fs.existsSync(chats.jobs.terminalDir(job.id)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('closing a terminal ends its shell; while something runs in it, only once the person is sure', { skip, timeout: 30000 }, async () => {
  const dir = tmp();
  try {
    const { home, chats } = await setup(dir);
    const { tab, job } = await withHome(home, () => chats.openTerminal({ branch: 'main', defaultBranch: 'main', shell: { path: bash, name: 'bash' } }));
    await until(chats.jobs, job.id, (t) => t.includes('bs-test$'));
    chats.jobs.keys(job.id, 'sleep 60\r');
    const deadline = Date.now() + 5000;
    while (chats.jobs.shellBusy(job.id) !== true && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    const asked = await chats.console.closeTerminal(tab.id);
    assert.match(asked.ask, /still running in this terminal/);
    assert.equal(chats.jobs.get(job.id).status, 'running', 'nothing happened yet');
    const closed = await chats.console.closeTerminal(tab.id, { sure: true });
    assert.equal(closed.tab.closed, true);
    assert.equal(chats.jobs.get(job.id).status, 'stopped');
    assert.equal(chats.jobs.get(job.id).note, 'the terminal was closed');

    // At its prompt, with nothing running: closed straight away.
    const other = await withHome(home, () => chats.openTerminal({ branch: 'main', defaultBranch: 'main', shell: { path: bash, name: 'bash' } }));
    await until(chats.jobs, other.job.id, (t) => t.includes('bs-test$'));
    assert.equal(chats.jobs.shellBusy(other.job.id), false);
    const done = await chats.console.closeTerminal(other.tab.id);
    assert.equal(done.tab.closed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
