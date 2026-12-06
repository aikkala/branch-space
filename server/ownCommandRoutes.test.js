// The person's own commands through the app's own routes: typed into the main line's console they run in the project
// folder, can be typed to while they run, and Claude is told of them only once the person switches it on.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { consolesNote, ownNote } from './chatRuns.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const posix = process.platform !== 'win32';

test('a command typed into the main line\'s console runs in the project folder, takes typing, and Claude sees it only when allowed', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-own-routes-')));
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
    const consoles = project.chats.consoles;
    const ended = (id) => new Promise((resolve) => {
      const check = () => consoles.get(id)?.status !== 'running' && (consoles.off('ended', check), resolve(consoles.get(id)));
      consoles.on('ended', check);
      check();
    });

    // No console made yet: the branch's first one is used.
    const ran = await post('/terminals/run', { branch: 'main', command: 'pwd; cat a.txt' });
    assert.equal(ran.status, 200, JSON.stringify(ran.data));
    assert.equal(ran.data.console.kind, 'own');
    const done = await ended(ran.data.console.id);
    assert.equal(done.output, `${repoDir}\nhello\n`);
    const first = consoles.firstTerminal('main');
    assert.equal(done.terminal, first.id);

    // Typed to while it runs.
    const asks = await post('/terminals/run', { id: first.id, branch: 'main', command: 'read x; echo "got $x"' });
    const typed = await post(`/consoles/${asks.data.console.id}/input`, { text: 'yes' });
    assert.equal(typed.status, 200, JSON.stringify(typed.data));
    assert.match((await ended(asks.data.console.id)).output, /got yes/);

    // Mistakes say so plainly.
    assert.match((await post('/terminals/run', { branch: 'main', command: '' })).data.error, /Type a command/);
    assert.match((await post('/terminals/run', { branch: 'nope', command: 'ls' })).data.error, /no branch called/);

    // What Claude would be told with a message: nothing of it, until the person switches it on.
    assert.equal(ownNote(consoles.ownFor('main')), '');
    const shared = await post('/terminals/share', { id: first.id, on: true });
    assert.equal(shared.data.terminal.share, true);
    assert.equal((await (await fetch(url('/state'))).json()).terminals.find((t) => t.id === first.id).share, true);
    assert.match(ownNote(consoles.ownFor('main')), /got yes/);

    // A long one of theirs running: named to Claude only where it may see.
    const long = await post('/terminals/run', { id: first.id, branch: 'main', command: 'sleep 30' });
    assert.match(consolesNote(project.chats.consolesFor('main')), /running `sleep 30`.*typed it themselves/);
    await post('/terminals/share', { id: first.id, on: false });
    const hidden = consolesNote(project.chats.consolesFor('main'));
    assert.match(hidden, /something of their own/);
    assert.ok(!hidden.includes('sleep 30'));
    consoles.force(long.data.console.id);
    await ended(long.data.console.id);
  } finally {
    server?.close();
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
