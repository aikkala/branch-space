// A console's type through the app's own routes: the person sets it by hand, the page's state carries it, and a command
// that opens a window marks its console as a desktop one. Run with: npm test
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
const posix = process.platform !== 'win32';

test('the person sets a console\'s type through the routes, and the state carries it', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-type-routes-')));
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = (u) => `http://127.0.0.1:${server.address().port}/api${u}`;
    const post = async (u, body) => {
      const res = await fetch(url(u), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };
    const terminals = async () => (await (await fetch(url('/state'))).json()).terminals;

    const { data: opened } = await post('/terminals', { branch: 'main', name: 'plots' });
    assert.equal(opened.terminal.type, 'terminal');
    const set = await post('/terminals/type', { id: opened.terminal.id, type: 'desktop' });
    assert.equal(set.status, 200);
    assert.equal(set.data.terminal.type, 'desktop');
    assert.equal(set.data.terminal.typeFixed, 'desktop');
    assert.equal((await terminals()).find((t) => t.id === opened.terminal.id).type, 'desktop');

    const bad = await post('/terminals/type', { id: opened.terminal.id, type: 'spaceship' });
    assert.equal(bad.status >= 400, true);
    assert.match(bad.data.error, /Terminal, Desktop or Container/);

    const back = await post('/terminals/type', { id: opened.terminal.id, type: 'auto' });
    assert.equal(back.data.terminal.typeFixed, null);
    assert.equal(back.data.terminal.type, 'terminal');

    // A command that opens a window marks the console it runs in.
    const consoles = project.chats.consoles;
    const run = await consoles.start({ command: 'xdg-open nothing.html 2>/dev/null; true', folder: repoDir, branch: 'main', terminal: opened.terminal.id });
    assert.equal(run.type, 'desktop');
    assert.equal((await terminals()).find((t) => t.id === opened.terminal.id).type, 'desktop');
  } finally {
    server?.close();
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
