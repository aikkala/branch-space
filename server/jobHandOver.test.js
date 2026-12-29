// Run with: npm test — a job hands a long command over to Branch Space (RUN-AFTER), which runs it after Claude's turn
// and resumes Claude with the result; and the hook that turns down detaching and wait loops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs, systemPrompt } from './jobs.js';
import { runAfterCommand, outputTail, handOverMessage, RUN_AFTER_MARK, MAX_HAND_OVERS } from './handOver.js';
import { BLOCK_MESSAGES_NO_HAND_OVER, blockedKind, blockedCommand, hookDecision, jobSettings, shellSkeleton } from './jobHook.js';
import { stepsFromLog } from './console.js';
import { readLog } from './appLog.js';

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'job-hook.js');

/**
 * A stand-in for the claude CLI (a Node script). Each run appends { args, stdin, cwd } to runs.jsonl, commits a file
 * and says something. A fresh run hands over the command in the file `command` (a RUN-AFTER line). Resumed with a
 * command's result, it finishes ("All checked"), unless the file `mode` says `always` (hands it over again),
 * `limit` (Claude's usage limit stops it) or `crash` (it fails without a result, saying why on stderr).
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.cjs');
  fs.writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require('fs');
const { execSync } = require('child_process');
const dir = ${JSON.stringify(dir)};
let stdin = '';
process.stdin.on('data', (c) => (stdin += c));
process.stdin.on('end', () => {
  const args = process.argv.slice(2);
  fs.appendFileSync(dir + '/runs.jsonl', JSON.stringify({ args, stdin, cwd: process.cwd() }) + '\\n');
  const n = fs.readFileSync(dir + '/runs.jsonl', 'utf8').trim().split('\\n').length;
  const say = (ev) => process.stdout.write(JSON.stringify(ev) + '\\n');
  const read = (f) => { try { return fs.readFileSync(dir + '/' + f, 'utf8').trim(); } catch { return ''; } };
  say({ type: 'system', subtype: 'init', session_id: 's1' });
  say({ type: 'assistant', message: { content: [{ type: 'text', text: 'Working ' + n }] } });
  fs.writeFileSync('work-' + n + '.txt', 'work');
  execSync('git add -A && git -c user.name=T -c user.email=t@example.com commit -q -m "work ' + n + '"');
  const resumed = stdin.includes('Branch Space ran the command you handed over');
  const mode = read('mode');
  if (resumed && mode === 'limit') return say({ type: 'result', is_error: true, result: 'Claude AI usage limit reached' });
  if (resumed && mode === 'crash') { process.stderr.write('API Error: Connection error.\\n'); process.exitCode = 1; return; }
  if (resumed && mode !== 'always') return say({ type: 'result', result: 'All checked' });
  say({ type: 'result', result: 'Committed my work.\\n\\n**RUN-AFTER:** \`' + read('command') + '\`' });
});
`,
    { mode: 0o755 },
  );
  return fake;
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-hand-over-'));
  const saved = { bin: process.env.CLAUDE_BIN, home: process.env.BRANCH_SPACE_HOME, log: process.env.BRANCH_SPACE_LOG_FILE };
  process.env.CLAUDE_BIN = fakeClaude(dir);
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  process.env.BRANCH_SPACE_LOG_FILE = path.join(dir, 'app.log');
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  const jobs = new Jobs(new Repo(repoDir), path.join(dir, 'data'));
  const runs = () => fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const cleanup = () => {
    for (const [k, v] of [['CLAUDE_BIN', saved.bin], ['BRANCH_SPACE_HOME', saved.home], ['BRANCH_SPACE_LOG_FILE', saved.log]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, repoDir, jobs, runs, cleanup, logFile: process.env.BRANCH_SPACE_LOG_FILE };
}

/** Wait until Claude's work on `branch` has ended (not running any more). */
const ended = (jobs, branch) =>
  new Promise((resolve) => {
    const on = (job) => {
      if (job.branch === branch && job.status !== 'running') {
        jobs.off('job', on);
        resolve(job);
      }
    };
    jobs.on('job', on);
  });

const until = async (check, what, ms = 8000) => {
  for (let i = 0; i < ms / 25 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(check(), what);
};

test('a handed-over command runs after Claude ends, and Claude is resumed with its exit code and output tail', async () => {
  const { dir, repoDir, jobs, runs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'command'), 'echo "in=$PWD"; command -v branch-space; seq 1 80; exit 3');
    const done = ended(jobs, 'feature/check');
    await jobs.start({ branch: 'feature/check', base: 'main', prompt: 'Add a thing and run the long tests' });
    const job = await done;
    assert.equal(job.status, 'done', `${job.status}: ${job.unfinishedReason ?? job.summary}`);
    assert.equal(job.summary, 'All checked', 'the resumed turn had the last word');

    const [first, second] = runs();
    assert.equal(runs().length, 2);
    assert.ok(!first.args.includes('--resume'));
    assert.equal(second.args[second.args.indexOf('--resume') + 1], 's1', 'the same session is resumed');
    assert.equal(second.cwd, first.cwd, 'in the same folder');
    // What Claude is told: the command, its exit code, the last 50 lines and where the full log is.
    assert.match(second.stdin, /Branch Space ran the command you handed over, after your turn \(1 of 2\)/);
    assert.ok(second.stdin.includes('seq 1 80; exit 3'));
    assert.match(second.stdin, /Exit code: 3\./);
    assert.match(second.stdin, /Its last 50 lines of output \(the full log is .*\.branch-space-run\/run-after-1\.log\)/);
    assert.match(second.stdin, /\n31\n[\s\S]*\n80\n```/);
    assert.doesNotMatch(second.stdin, /\n30\n/, 'only the last 50 lines');
    assert.match(second.stdin, /1 left/);

    // The record on the job, and the full log kept after the folder is gone.
    assert.equal(job.handOvers.length, 1);
    const [h] = job.handOvers;
    assert.equal(h.command, 'echo "in=$PWD"; command -v branch-space; seq 1 80; exit 3');
    assert.equal(h.exitCode, 3);
    const log = fs.readFileSync(h.kept, 'utf8');
    // Run in the job's folder, with the environment its commands get (the branch-space command first on PATH).
    assert.match(log, new RegExp(`in=${first.cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(log, /branch-space\n1\n2\n/);
    assert.match(log, /\n80\n$/);

    // A step of the job in the branch panel's console (also once rebuilt from the job's log).
    for (const steps of [jobs.console('feature/check').steps, stepsFromLog(job.log).steps]) {
      const step = steps.find((s) => s.title?.startsWith("Run after Claude's turn"));
      assert.ok(step, 'the console has the step');
      assert.equal(step.command, h.command);
      assert.equal(step.error, true, 'it failed (exit code 3)');
      assert.match(step.output, /80\n\(Exit code: 3\. It took/);
    }
    const files = (await git(['ls-tree', '--name-only', 'feature/check'], { cwd: repoDir })).stdout;
    assert.match(files, /work-1\.txt[\s\S]*work-2\.txt/, 'both turns\' work is on the branch');
  } finally {
    cleanup();
  }
});

test('at most two commands are handed over in one job; a third is not run and the job ends unfinished', async () => {
  const { dir, jobs, runs, cleanup, logFile } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'command'), 'echo ran >> "$HOME_RUNS"');
    fs.writeFileSync(path.join(dir, 'mode'), 'always');
    process.env.HOME_RUNS = path.join(dir, 'commands.txt');
    const done = ended(jobs, 'feature/loop');
    await jobs.start({ branch: 'feature/loop', base: 'main', prompt: 'Keep checking' });
    const job = await done;
    assert.equal(runs().length, 3, 'Claude ran three times: the first turn and two resumed ones');
    assert.equal(fs.readFileSync(path.join(dir, 'commands.txt'), 'utf8'), 'ran\nran\n', 'the command ran twice, not three times');
    assert.equal(job.handOvers.length, MAX_HAND_OVERS);
    assert.match(runs()[2].stdin, /\(2 of 2\)[\s\S]*That was the last hand-over/);
    assert.equal(job.status, 'failed');
    assert.equal(job.activity, 'Not finished');
    assert.match(job.unfinishedReason, /at most 2 such commands, so it was not run/);
    assert.ok(readLog({ file: logFile }).some((e) => e.level === 'warn' && /feature\/loop.*3rd time/.test(e.text)));
  } finally {
    delete process.env.HOME_RUNS;
    cleanup();
  }
});

test('"Stop Claude" while a handed-over command runs ends the command and the job, without resuming Claude', async () => {
  const { dir, jobs, runs, cleanup } = await setup();
  try {
    const pidFile = path.join(dir, 'pid');
    fs.writeFileSync(path.join(dir, 'command'), `echo started; sleep 30 & echo $! > "${pidFile}"; wait`);
    const done = ended(jobs, 'feature/stop');
    await jobs.start({ branch: 'feature/stop', base: 'main', prompt: 'Run the benchmark' });
    const job = jobs.jobs.get('feature/stop');
    await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim(), 'the command started');
    assert.equal(job.status, 'running', 'the job still runs while the command does');
    assert.match(job.activity, /^Running `echo started.*after Claude's turn \(1 of 2\)/);
    assert.equal(jobs.console('feature/stop').steps.at(-1).running, true, 'the console shows it running');
    const started = Date.now();
    jobs.stop('feature/stop');
    const end = await done;
    assert.ok(Date.now() - started < 8000, 'stopped promptly');
    assert.equal(end.status, 'stopped');
    assert.equal(runs().length, 1, 'Claude was not resumed');
    assert.equal(end.handOvers[0].stopped, true);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    await until(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 'what the command started was ended too');
  } finally {
    cleanup();
  }
});

test('a usage limit in the turn resumed after a hand-over ends the job as out of usage', async () => {
  const { dir, jobs, runs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'command'), 'echo checked');
    fs.writeFileSync(path.join(dir, 'mode'), 'limit');
    const done = ended(jobs, 'feature/limit');
    await jobs.start({ branch: 'feature/limit', base: 'main', prompt: 'Do it and check' });
    const job = await done;
    assert.equal(runs().length, 2);
    assert.equal(job.status, 'limit', 'like any other usage limit');
    assert.ok(job.usageLimit);
    assert.equal(job.handOvers[0].exitCode, 0);
    assert.equal(jobs.stoppedByLimit().includes('feature/limit'), true, 'it can be carried on later');
  } finally {
    cleanup();
  }
});

test('a turn resumed after a hand-over that fails says why, not the earlier turn\'s message with its RUN-AFTER line', async () => {
  const { dir, jobs, runs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'command'), 'echo checked');
    fs.writeFileSync(path.join(dir, 'mode'), 'crash');
    const done = ended(jobs, 'feature/crash');
    await jobs.start({ branch: 'feature/crash', base: 'main', prompt: 'Do it and check' });
    const job = await done;
    assert.equal(runs().length, 2, 'the command was handed over once, and Claude resumed');
    assert.equal(job.status, 'failed');
    assert.equal(job.handOvers.length, 1);
    assert.doesNotMatch(job.summary ?? '', /RUN-AFTER/, "the earlier turn's hand-over isn't shown as how it ended");
    assert.match(job.summary ?? '', /API Error: Connection error/, 'what went wrong is');
  } finally {
    cleanup();
  }
});

test('runAfterCommand reads the last RUN-AFTER line, with markdown or backquotes', () => {
  assert.equal(RUN_AFTER_MARK, 'RUN-AFTER:');
  assert.equal(runAfterCommand('Done.\n\nRUN-AFTER: npm run e2e'), 'npm run e2e');
  assert.equal(runAfterCommand('Done.\n\n**RUN-AFTER:** `npm run phone-tour -- --out /tmp/x`'), 'npm run phone-tour -- --out /tmp/x');
  assert.equal(runAfterCommand('- RUN-AFTER: `a` \nRUN-AFTER: ``echo `date` ``'), 'echo `date`');
  assert.equal(runAfterCommand('All done, nothing to run.'), null);
  assert.equal(runAfterCommand('RUN-AFTER:   '), null);
  assert.equal(runAfterCommand(null), null);
});

test('the output tail drops colour codes, keeps a rewritten line as it was last and cuts long lines', () => {
  const t = outputTail('a\n\x1b[32mgreen\x1b[0m\n10%\r50%\r100%\n' + 'x'.repeat(600) + '\n\n', { lines: 3 });
  assert.equal(t.text, `green\n100%\n${'x'.repeat(500)}…`);
  assert.equal(t.cut, true);
  const msg = handOverMessage({ command: 'make bench', n: 2, max: 2, ran: { code: null, signal: null, timedOut: true, ms: 3 * 3600_000, timeoutMs: 3 * 3600_000 }, output: '', log: '/w/.branch-space-run/run-after-2.log' });
  assert.match(msg, /still running after 3 h, so Branch Space stopped it/);
  assert.match(msg, /It printed nothing \(its log is \/w\/\.branch-space-run\/run-after-2\.log\)/);
});

test('the hook lets ordinary commands through', () => {
  for (const c of [
    'npm test',
    'npm test 2>&1 | tee .branch-space-run/tests.log',
    'a && b || c',
    'cmd &>out.log',
    'cmd >&2',
    'a &&\n  b',
    'a |&\n  b',
    'echo "nohup sleep 1 &"',
    "git commit -m 'run it with nohup … & later'",
    'cat nohup.out',
    'grep -rn nohup server/',
    'for i in $(seq 30); do curl -sf http://127.0.0.1:4000/ && break; sleep 1; done',
    'while read f; do echo "$f"; done < list.txt',
    'x & y',
    'cat <<EOF\nTom &\nwhile true; do sleep 1; done\nEOF',
    'echo hi # nohup x &',
    'sleep 2',
    'echo $(( 6 & 3 ))',
  ]) {
    assert.equal(blockedKind(c), null, c);
  }
});

test('the hook turns down detaching and wait loops, pointing to RUN-AFTER', () => {
  for (const c of [
    'nohup npm run phone-tour -- --out /tmp/t > t.log 2>&1 &',
    'npm run bench > b.log 2>&1 &',
    'node server/index.js &\nsleep 2',
    '(npm run e2e &)',
    'setsid ./long.sh',
    'cd app && nohup ./run.sh',
    'FOO=1 nohup ./run.sh',
    'sudo nohup x',
    './long.sh & disown',
  ]) {
    assert.equal(blockedKind(c), 'detach', c);
  }
  for (const c of [
    'until ! pgrep -f phone-tour; do sleep 30; done',
    'while kill -0 1234; do sleep 5; done; echo done',
    'while true; do\n  pgrep x || break\n  sleep 10\ndone',
  ]) {
    assert.equal(blockedKind(c), 'wait', c);
  }
  assert.match(blockedCommand('nohup x &'), /RUN-AFTER: <command>/);
  assert.match(blockedCommand('until false; do sleep 1; done'), /RUN-AFTER: <command>/);
  assert.equal(hookDecision({ tool_name: 'Read', tool_input: { command: 'nohup x &' } }), null, 'only Bash');
  assert.ok(hookDecision({ tool_name: 'Bash', tool_input: { command: 'nohup x &' } }).block);
  assert.equal(shellSkeleton(`echo 'a & b' "c \\" &" d`), `echo '' "" d`);
});

test('the hook script blocks with exit code 2 and its reason on stderr, and lets the rest through', () => {
  const run = (input) => spawnSync(process.execPath, [HOOK], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8' });
  const blocked = run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'nohup npm run tour &' } });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /Branch Space blocked this command[\s\S]*RUN-AFTER/);
  assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'npm test 2>&1 | tee x.log' } }).status, 0);
  assert.equal(run('not json').status, 0, 'what it cannot read goes through');
  // The settings a job gets point at this script.
  const settings = JSON.parse(jobSettings());
  assert.equal(settings.hooks.PreToolUse[0].matcher, 'Bash');
  assert.ok(settings.hooks.PreToolUse[0].hooks[0].command.includes(HOOK));
});

test('the setup prompt names the hand-over line, and the suggestion rules keep it last', () => {
  const text = systemPrompt({ branch: 'feature/x', base: 'main', kind: 'task', prompt: 'x' });
  assert.match(text, /`RUN-AFTER: <command>`/);
  assert.match(text, /SKIPPED, UNFINISHED, QUESTION or RUN-AFTER line/);
});

test('make-files runs get the hook without the hand-over advice', () => {
  const msg = blockedCommand('nohup x &', { handOver: false });
  assert.equal(msg, BLOCK_MESSAGES_NO_HAND_OVER.detach);
  assert.doesNotMatch(msg, /RUN-AFTER/);
  assert.equal(blockedCommand('npm test', { handOver: false }), null);
  const cmd = JSON.parse(jobSettings({ handOver: false })).hooks.PreToolUse[0].hooks[0].command;
  assert.ok(cmd.endsWith(' --no-hand-over'));
  const run = spawnSync(process.execPath, [HOOK, '--no-hand-over'], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'until false; do sleep 1; done' } }), encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.doesNotMatch(run.stderr, /RUN-AFTER/);
});

test('the hook turns down starting Branch Space without --no-open, and lets the rest through', () => {
  for (const c of [
    'node bin/branch-space.js --home /tmp/h --port 4100 /tmp/repo',
    'node /w/bin/branch-space.js /tmp/repo',
    'branch-space',
    'branch-space --background',
    'cd x && BRANCH_SPACE_HOME=/tmp/h node bin/branch-space.js --port 4100 repo',
    'node bin/branch-space.js --port 4100 repo &\nsleep 2',
  ]) {
    assert.ok(['open', 'detach'].includes(blockedKind(c)), c);
  }
  assert.equal(blockedKind('node bin/branch-space.js --home /tmp/h repo'), 'open');
  assert.equal(blockedKind('branch-space --background'), 'open');
  const msg = blockedCommand('node bin/branch-space.js --home /tmp/h repo');
  assert.match(msg, /--no-open/);
  assert.match(msg, /node bin\/branch-space\.js --home <tmp> --port <spare port> --no-open <repo>/);
  assert.match(blockedCommand('branch-space repo', { handOver: false }), /--no-open/);
  for (const c of [
    'node bin/branch-space.js --home /tmp/h --port 4100 --no-open /tmp/repo',
    'node bin/branch-space.js --no-open --home /tmp/h repo',
    'BRANCH_SPACE_NO_OPEN=1 node bin/branch-space.js --home /tmp/h repo',
    'export BRANCH_SPACE_NO_OPEN=1; node bin/branch-space.js repo',
    'branch-space --no-open repo',
    'node bin/branch-space.js map status',
    'branch-space map confirm web/src/App.jsx#App',
    'node bin/branch-space.js --stop',
    'node bin/branch-space.js --home /tmp/h --port 4100 --stop',
    'branch-space --approve K7QF-2MX',
    'branch-space --uninstall',
    'node bin/branch-space.js --help',
    'branch-space --version',
    'node server/index.js /tmp/repo',
    'echo "run branch-space to start it"',
    'git commit -m "branch-space repo"',
    'cat bin/branch-space.js',
    'grep -n open bin/branch-space.js',
    'npm run phone-tour -- --out /tmp/t',
  ]) {
    assert.equal(blockedKind(c), null, c);
  }
  assert.ok(hookDecision({ tool_name: 'Bash', tool_input: { command: 'branch-space repo' } }).block);
  const run = (command) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });
  const blocked = run('node bin/branch-space.js --port 4100 repo');
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /--no-open/);
  assert.equal(run('node bin/branch-space.js --port 4100 --no-open repo').status, 0);
});
