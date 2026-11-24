// Run with: npm test — stopping Claude part-way, and starting the task over from another branch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

/** A stand-in for the claude CLI: leaves a file; if the file `slow` exists, it then keeps working until stopped. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
echo work > "work.txt"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/slow" ]; then
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Half way"}]}}'
  sleep 30
fi
echo '{"type":"result","result":"All done"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

test('a task started from the wrong branch is stopped, then started over from the main line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-stop-restart-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(dir);
  const { openProject } = await import('./project.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    fs.mkdirSync(app);
    await git(['init', '-q', '-b', 'main'], { cwd: app });
    fs.writeFileSync(path.join(app, 'a.txt'), 'a');
    await git(['add', '.'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: app });
    await git(['checkout', '-q', '-b', 'feature/wrong'], { cwd: app });
    fs.writeFileSync(path.join(app, 'wrong.txt'), 'not wanted');
    await git(['add', '.'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'unrelated work'], { cwd: app });
    await git(['checkout', '-q', 'main'], { cwd: app });

    project = await openProject(app, {
      dataDir: path.join(dir, 'data'),
      log: { log() {}, error() {} },
      syncSeconds: 0,
      prCheckSeconds: 0,
      linkCheckSeconds: 0,
    });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    const jobOf = (branch) => project.jobs.list()[branch];
    const until = async (check) => {
      for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
      assert.ok(check());
    };
    const files = async (branch) => (await git(['ls-tree', '--name-only', branch], { cwd: app })).stdout.split('\n').filter(Boolean);

    fs.writeFileSync(path.join(dir, 'slow'), '');
    let r = await call('/branches', { from: 'feature/wrong', name: 'feature/dark', prompt: 'Add a dark mode' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => jobOf('feature/dark')?.activity === 'Half way');

    r = await call('/branches/restart', { branch: 'feature/dark', from: 'main' });
    assert.notEqual(r.status, 200, 'not while Claude is still working');

    r = await call('/branches/stop', { branch: 'feature/dark' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => jobOf('feature/dark')?.status === 'stopped');
    assert.deepEqual(await files('feature/dark'), ['a.txt', 'work.txt', 'wrong.txt']);

    r = await call('/branches/restart', { branch: 'feature/dark', from: 'nope' });
    assert.notEqual(r.status, 200);
    assert.equal(jobOf('feature/dark').status, 'stopped', 'a failed start over leaves the work alone');

    fs.rmSync(path.join(dir, 'slow'));
    r = await call('/branches/restart', { branch: 'feature/dark', from: 'main' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.job.base, 'main');
    assert.equal(r.data.job.prompt, 'Add a dark mode');
    await until(() => jobOf('feature/dark')?.status === 'done');
    assert.deepEqual(await files('feature/dark'), ['a.txt', 'work.txt'], 'the work from the wrong branch is gone');

    r = await call('/branches/stop', { branch: 'feature/dark' });
    assert.notEqual(r.status, 200, 'nothing to stop');
  } finally {
    server?.close();
    project?.close();
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
