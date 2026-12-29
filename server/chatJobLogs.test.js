// Run with: npm test
// Chats may read the project's job logs (read-only) by default (issue #46): the logs folder is one more --add-dir and
// the guard allows reads there but not elsewhere in the project's data; what Claude is told says so; a message that
// names a branch gets that branch's latest job log and run-after logs named; Settings → Project turns it off, leaving
// only the logs of the job on the chat's own branch, as single files (see chatJobLogs.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatSystemPrompt, duringBuildSystemPrompt } from './chat.js';
import { guardDecision, jobLogsRule, readFetchRule } from './chatGuard.js';
import { JOB_LOGS_FILE, branchLogsNote, jobLogFiles, jobLogsDir, namedBranches, readChatJobLogs, runAfterLogs, saveChatJobLogs } from './chatJobLogs.js';
import { jobLogNote } from './jobLogNote.js';
import { openProject } from './project.js';

const posix = process.platform !== 'win32';
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-joblogs-')));

test('on by default; turning it off is saved per project, and on again removes the file', () => {
  const dir = tmp();
  try {
    assert.equal(readChatJobLogs(dir), true);
    assert.equal(saveChatJobLogs(dir, false), false);
    assert.equal(readChatJobLogs(dir), false);
    assert.ok(fs.existsSync(path.join(dir, JOB_LOGS_FILE)));
    assert.equal(saveChatJobLogs(dir, true), true);
    assert.equal(readChatJobLogs(dir), true);
    assert.equal(fs.existsSync(path.join(dir, JOB_LOGS_FILE)), false);
    fs.writeFileSync(path.join(dir, JOB_LOGS_FILE), 'not json');
    assert.equal(readChatJobLogs(dir), true, 'an unreadable file counts as the default');
    assert.equal(jobLogsDir('/d/p'), path.join('/d/p', 'logs'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the branches a message names: by full name or a distinctive last part, standing on their own', () => {
  const branches = ['main', 'feature/login-page', 'feature/login-page-2', 'fix/typo', 'a/shared-name-x', 'b/shared-name-x'];
  assert.deepEqual(namedBranches('did feature/login-page open my browser?', branches), ['feature/login-page']);
  assert.deepEqual(namedBranches('Was it feature/login-page.', branches), ['feature/login-page'], 'a full stop after it is fine');
  assert.deepEqual(namedBranches('see feature/login-page-2 and fix/typo', branches), ['feature/login-page-2', 'fix/typo'], 'not the shorter name inside a longer one');
  assert.deepEqual(namedBranches('the login-page job', branches), ['feature/login-page'], 'the part after the last / when it is long enough');
  assert.deepEqual(namedBranches('the typo job', branches), [], 'a short last part is too common a word');
  assert.deepEqual(namedBranches('shared-name-x did it', branches), [], 'a last part two branches share names neither');
  assert.deepEqual(namedBranches('feature/login-page.js changed', branches), [], 'part of a file name is not the branch');
  assert.deepEqual(namedBranches('merge into main', branches, { skip: ['main'] }), []);
  assert.deepEqual(namedBranches('main fix/typo feature/login-page feature/login-page-2', branches, { max: 3 }).length, 3);
  assert.deepEqual(namedBranches('', branches), []);
  assert.deepEqual(namedBranches(null, branches), []);
});

/** A job log and its run-after logs: one kept in the logs folder, one still in the job's run folder, one gone. */
function sampleJob(dir) {
  const logs = path.join(dir, 'logs');
  const run = path.join(dir, 'run');
  fs.mkdirSync(logs, { recursive: true });
  fs.mkdirSync(run, { recursive: true });
  const log = path.join(logs, 'feature_login-page-1000.jsonl');
  fs.writeFileSync(log, `${JSON.stringify({ type: 'system', subtype: 'init', timestamp: '2026-12-01T10:00:00.000Z' })}\n${JSON.stringify({ type: 'result', subtype: 'success' })}\n`);
  const kept = path.join(logs, 'feature_login-page-run-after-1-2000.log');
  fs.writeFileSync(kept, 'tour ok\n');
  const live = path.join(run, 'run-after-2.log');
  fs.writeFileSync(live, 'still going\n');
  const job = {
    status: 'done',
    startedAt: Date.parse('2026-12-01T10:00:00.000Z'),
    log,
    handOvers: [
      { n: 1, command: 'npm run phone-tour -- --out /tmp/x', log: path.join(run, 'run-after-1.log'), kept, exitCode: 0, endedAt: 3000 },
      { n: 2, command: 'npm test', log: live },
      { n: 3, command: 'gone', log: path.join(run, 'nope.log'), endedAt: 4000 },
    ],
  };
  return { logs, log, kept, live, job };
}

test("a job's run-after logs: the kept copy, else the one in its run folder; and the note naming a branch's logs", () => {
  const dir = tmp();
  try {
    const { log, kept, live, job } = sampleJob(dir);
    assert.deepEqual(runAfterLogs(job).map((r) => [r.n, r.log, r.running]), [[1, kept, false], [2, live, true]]);
    assert.deepEqual(jobLogFiles(job), [log, kept, live]);
    assert.deepEqual(jobLogFiles(null), []);
    const note = branchLogsNote([{ branch: 'feature/login-page', job }, { branch: 'fix/typo', job: null }]);
    assert.ok(note.includes(`\`feature/login-page\`: its latest Claude job (finished, started 2026-12-01T10:00:00Z): ${log}`), note);
    assert.ok(note.includes(`(1, exit code 0) \`npm run phone-tour -- --out /tmp/x\`: ${kept}`));
    assert.ok(note.includes(`(2, still running) \`npm test\`: ${live}`));
    assert.ok(note.includes('`fix/typo`: no Claude job log kept.'));
    assert.equal(branchLogsNote([]), '');
    // The branch's own chat hears of its run-after logs with the job's note.
    const own = jobLogNote(job);
    assert.ok(own.includes(`command run after its turn (1, exit code 0) \`npm run phone-tour -- --out /tmp/x\`: ${kept}`), own);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('what Claude is told names the logs folder while it may read it, and says it may not once turned off', () => {
  const on = readFetchRule([], [], { jobLogs: '/data/p/logs' });
  assert.ok(on.includes("You may also read this project's Claude job logs, read-only, in /data/p/logs"));
  assert.doesNotMatch(on, /job output and logs/, 'no longer claims logs it may not read');
  assert.equal(readFetchRule([], [], { jobLogs: '/data/p/logs' }), on, 'the same text while the setting is the same');
  const off = readFetchRule([]);
  assert.ok(off.includes(jobLogsRule(null)));
  assert.match(off, /turned off reading this project's job logs/);
  assert.ok(chatSystemPrompt({ branch: 'main', defaultBranch: 'main', jobLogs: '/data/p/logs' }).includes('/data/p/logs'));
  assert.ok(duringBuildSystemPrompt({ branch: 'b', folder: '/w', jobLogs: '/data/p/logs' }).includes('/data/p/logs'));
});

/** A stand-in for the claude CLI: records each run (args, stdin) in runs.log. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"c1"}'
printf '%s\\n' '{"type":"result","result":"reply","session_id":"c1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

async function settle(chats, branch) {
  let b, view;
  do [b, view] = await once(chats, 'chat');
  while (b !== branch || view.status === 'thinking');
  return view;
}

const lastRun = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run').filter(Boolean).at(-1);
/** What the guard hook was given to allow (the --settings JSON, in base64). */
const allowOf = (run) => JSON.parse(Buffer.from(run.match(/chat-guard\.js ([A-Za-z0-9_-]+)/)[1], 'base64url').toString());

test("a chat on main may read the project's job logs and is pointed at the logs of a branch it is asked about; off in Settings, it may not", { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const dir = tmp();
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    await git(['branch', 'feature/login-page'], { cwd: repoDir });
    const dataDir = path.join(dir, 'data');
    const { logs, log, kept, job } = sampleJob(dataDir);
    fs.writeFileSync(path.join(dataDir, 'chats.json'), '{}');
    const chats = new Chats(new Repo(repoDir), dataDir, { bin: fakeClaude(dir), buildJob: (b) => (b === 'feature/login-page' ? job : null) });

    await chats.send('Did the job on feature/login-page open a test page in my browser?', 'main', { defaultBranch: 'main' });
    await settle(chats, 'main');
    let run = lastRun(dir);
    let [args, said] = run.split('stdin:');
    assert.ok(args.includes(`--add-dir ${logs} `), 'the logs folder is one more --add-dir');
    assert.ok(args.includes(`read-only, in ${logs}`), 'and named in what Claude is told');
    assert.ok(said.includes(`\`feature/login-page\`: its latest Claude job (finished`), said);
    assert.ok(said.includes(log) && said.includes(kept), 'its stream log and its run-after log are named');
    // The guard lets it read in the logs folder, and nowhere else in the project's data.
    const allow = allowOf(run);
    assert.ok(allow.folders.includes(logs));
    assert.equal(guardDecision({ tool_name: 'Read', tool_input: { file_path: log } }, allow), null);
    assert.equal(guardDecision({ tool_name: 'Grep', tool_input: { path: logs, pattern: 'xdg-open' } }, allow), null);
    assert.ok(guardDecision({ tool_name: 'Read', tool_input: { file_path: path.join(dataDir, 'chats.json') } }, allow)?.block, 'not other chats');
    assert.ok(guardDecision({ tool_name: 'Glob', tool_input: { path: logs, pattern: '../*.json' } }, allow)?.block, 'nor by climbing out of it');

    // A message naming no branch: the folder, but no logs named.
    await chats.send('Hi', 'main', { defaultBranch: 'main' });
    await settle(chats, 'main');
    [args, said] = lastRun(dir).split('stdin:');
    assert.ok(args.includes(`--add-dir ${logs} `));
    assert.ok(!said.includes('job logs of the branches'));

    // Turned off in Settings → Project: no folder, no logs named, and Claude is told so.
    saveChatJobLogs(dataDir, false);
    await chats.send('Did feature/login-page do it?', 'main', { defaultBranch: 'main' });
    await settle(chats, 'main');
    run = lastRun(dir);
    [args, said] = run.split('stdin:');
    assert.ok(!args.includes(`--add-dir ${logs}`), args);
    assert.ok(!said.includes(log));
    assert.match(args, /turned off reading this project's job logs/);
    assert.ok(guardDecision({ tool_name: 'Read', tool_input: { file_path: log } }, allowOf(run))?.block, 'the guard refuses a log now');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("turned off, a branch's chat still reads its own job's logs, each file on its own, but not the folder", { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const dir = tmp();
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    await git(['branch', 'feature/login-page'], { cwd: repoDir });
    const dataDir = path.join(dir, 'data');
    const { logs, log, kept, job } = sampleJob(dataDir);
    const other = path.join(logs, 'feature_other-5.jsonl');
    fs.writeFileSync(other, '{}\n');
    saveChatJobLogs(dataDir, false);
    const chats = new Chats(new Repo(repoDir), dataDir, { bin: fakeClaude(dir), buildJob: (b) => (b === 'feature/login-page' ? job : null) });
    await chats.send('What did the job do?', 'feature/login-page', { defaultBranch: 'main' });
    await settle(chats, 'feature/login-page');
    const run = lastRun(dir);
    const [args, said] = run.split('stdin:');
    assert.ok(!args.includes(`--add-dir ${logs}`), 'not the folder');
    assert.ok(args.includes(`Read(/${log})`) && args.includes(`Read(/${kept})`), 'its own logs as single files');
    assert.ok(said.includes(log) && said.includes(kept));
    const allow = allowOf(run);
    assert.equal(guardDecision({ tool_name: 'Read', tool_input: { file_path: log } }, allow), null);
    assert.equal(guardDecision({ tool_name: 'Read', tool_input: { file_path: kept } }, allow), null);
    assert.ok(guardDecision({ tool_name: 'Read', tool_input: { file_path: other } }, allow)?.block, "another branch's log is refused");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Settings → Project reads and changes whether chats may read the job logs', { timeout: 20000 }, async () => {
  const dir = tmp();
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hi\n');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    const dataDir = path.join(dir, 'data');
    project = await openProject(repoDir, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}/api/chat-read-folders`;
    const post = (body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const first = await (await fetch(url)).json();
    assert.equal(first.jobLogs, true, 'on by default');
    assert.ok(first.jobLogsFolder.endsWith('logs'));
    assert.equal((await (await post({ jobLogs: false })).json()).jobLogs, false);
    assert.equal(readChatJobLogs(dataDir), false);
    assert.equal((await (await post({ jobLogs: true })).json()).jobLogs, true);
    assert.equal(fs.existsSync(path.join(dataDir, JOB_LOGS_FILE)), false);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
