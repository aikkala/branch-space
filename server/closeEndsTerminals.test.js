// Closing a project (the × in the project switcher, see close() in index.js) while a terminal is open in its Console:
// a terminal doesn't count as work going on, so closing is allowed, and its shell must end with it rather than keep
// running with nothing left to show or stop it. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { ptyUnavailable } from './pty.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const skip = process.platform === 'win32' || ptyUnavailable() ? 'needs a pseudo-terminal' : false;

test('closing a project ends the terminals still open in its Console', { skip, timeout: 60000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-close-terminals-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    // A plain shell, without the person's own start-up files.
    Object.assign(process.env, { HOME: path.join(dir, 'home'), SHELL: '/bin/sh' });
    fs.mkdirSync(process.env.HOME);
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, downloadSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', (req, res, next) => project.router(req, res, next));
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/console/terminals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ branch: 'main' }),
    });
    const data = await res.json();
    assert.equal(res.status, 200, data.error);
    const terminal = () => project.chats.jobs.list().find((j) => j.terminal);
    assert.equal(terminal()?.status, 'running');
    assert.equal(project.busyCount(), 0, 'an open terminal is no work going on, so the project may be closed');

    project.close();
    const end = Date.now() + 10000;
    while (terminal()?.status === 'running' && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    assert.notEqual(terminal()?.status, 'running', 'the shell ended with the project');
    assert.equal(terminal()?.note, 'the project was closed');
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    server?.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
