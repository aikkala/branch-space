// Merging work made from a GitHub issue into the main line closes the issue; Undo reopens it. End to end with
// stand-ins for Claude and for the GitHub command-line tool. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
}

test('merging an issue\'s task into main closes the issue on GitHub, and Undo opens it again', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-issueclose-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    await git(['remote', 'add', 'origin', 'https://github.com/o/p.git'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });

    const fakeClaude = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(fakeClaude, `#!/bin/sh
prompt=$(cat)
echo fixed > b.txt
git add -A && git commit -q -m "Fix"
echo '{"type":"result","result":"done"}'
`, { mode: 0o755 });
    // Stand-in for gh: remembers each issue's state in a file and logs what it was asked.
    const ghLog = path.join(dir, 'gh.log');
    const ghState = path.join(dir, 'gh-state');
    const fakeGh = path.join(dir, 'fake-gh.sh');
    fs.writeFileSync(fakeGh, `#!/bin/sh
echo "$*" >> "${ghLog}"
if [ "$1 $2" = "issue view" ]; then
  if grep -qx "closed $3" "${ghState}" 2>/dev/null; then echo '{"state":"CLOSED"}'; else echo '{"state":"OPEN"}'; fi
elif [ "$1 $2" = "issue close" ]; then
  echo "closed $3" >> "${ghState}"
elif [ "$1 $2" = "issue reopen" ]; then
  grep -vx "closed $3" "${ghState}" > "${ghState}.new"; mv "${ghState}.new" "${ghState}"
fi
`, { mode: 0o755 });
    Object.assign(process.env, {
      CLAUDE_BIN: fakeClaude,
      GH_BIN: fakeGh,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
    });

    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.equal(res.status, 200, data.error);
      return data;
    };

    const { task } = await call('/tasks', { prompt: 'Fix the crash', base: 'main', issue: { number: 7, url: 'https://github.com/o/p/issues/7' } });
    await call('/tasks/start', { id: task.id });
    await until(() => project.tasks.tasks[0].status === 'done');
    const branch = project.tasks.tasks[0].branch;

    const merged = await call('/merge', { source: branch, target: 'main' });
    assert.equal(merged.status, 'clean');
    assert.deepEqual(merged.closedIssues, [7]);
    assert.deepEqual(merged.issuesNotClosed, []);
    assert.deepEqual(merged.issuesOnceSent, []);
    // The merge's own message says "Fixes #7" too, so GitHub would close it when main is sent there.
    assert.match((await git(['log', '-1', '--format=%B', 'main'], { cwd: repoDir })).stdout, /^Fixes #7$/m);
    const log = () => fs.readFileSync(ghLog, 'utf8');
    assert.match(log(), /^issue close 7 --repo o\/p --comment Closed by Branch Space/m);

    const undone = await call('/merge/undo', { target: 'main', before: merged.before, after: merged.after });
    assert.deepEqual(undone.reopenedIssues, [7]);
    assert.match(log(), /^issue reopen 7 --repo o\/p --comment Reopened by Branch Space/m);

    // Merging into a branch other than the main line leaves the issue alone.
    await git(['branch', 'other', 'main'], { cwd: repoDir });
    const before = log();
    const elsewhere = await call('/merge', { source: branch, target: 'other' });
    assert.equal(elsewhere.status, 'clean');
    assert.equal(elsewhere.closedIssues, undefined);
    assert.equal(log(), before);
  } finally {
    server?.close();
    project?.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when GitHub won\'t let Branch Space close the issue, the merge says it closes once main is sent there', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-issueclose-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    await git(['remote', 'add', 'origin', 'https://github.com/o/p.git'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    const fakeClaude = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(fakeClaude, `#!/bin/sh
prompt=$(cat)
echo fixed > b.txt
git add -A && git commit -q -m "Fix"
echo '{"type":"result","result":"done"}'
`, { mode: 0o755 });
    // A GitHub sign-in that may read issues but not close them.
    const fakeGh = path.join(dir, 'fake-gh.sh');
    fs.writeFileSync(fakeGh, `#!/bin/sh
if [ "$1 $2" = "issue view" ]; then echo '{"state":"OPEN"}'; exit 0; fi
echo "HTTP 403: Resource not accessible by integration" >&2
exit 1
`, { mode: 0o755 });
    Object.assign(process.env, {
      CLAUDE_BIN: fakeClaude,
      GH_BIN: fakeGh,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
    });
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.equal(res.status, 200, data.error);
      return data;
    };

    const { task } = await call('/tasks', { prompt: 'Fix the crash', base: 'main', issue: { number: 20, url: 'https://github.com/o/p/issues/20', title: 'Crash' } });
    await call('/tasks/start', { id: task.id });
    await until(() => project.tasks.tasks[0].status === 'done');
    // Claude was told which issue the task fixes.
    assert.deepEqual(project.jobs.list()[project.tasks.tasks[0].branch].issues.map((i) => i.number), [20]);
    const merged = await call('/merge', { source: project.tasks.tasks[0].branch, target: 'main' });
    assert.equal(merged.status, 'clean');
    assert.deepEqual(merged.closedIssues, []);
    assert.deepEqual(merged.issuesNotClosed, [20]);
    assert.deepEqual(merged.issuesOnceSent, [20], 'main is not on GitHub yet, so the issue closes once it is sent there');
    assert.match((await git(['log', '-1', '--format=%B', 'main'], { cwd: repoDir })).stdout, /^Fixes #20$/m);
  } finally {
    server?.close();
    project?.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
