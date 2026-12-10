// Run with: npm test
// Removing a closed Console tab with the files its job made, through the app's own routes (see /console/tabs/:id/files and
// /remove in project.js): the list, picking by the names the server gave, a path refused, Claude at work in the folder,
// and the plain removal, which leaves the files. The bin is one of the test's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';

test('a closed tab is removed with the files its job made, or without them', { skip: process.platform !== 'linux' && 'needs Linux', timeout: 60000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-jobfiles-routes-')));
  const savedBin = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = path.join(dir, 'share');
  let project;
  let server;
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    await git(['init', '-q', '-b', 'main'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    await git(['add', '.'], { cwd: repo });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repo });
    project = await openProject(repo, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    // (Plenty of time for the lists, so a busy computer doesn't make them "too slow" here.)
    Object.assign(project.chats.jobs.files, { beforeMs: 20_000, afterMs: 20_000 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (u, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${u}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };
    const runs = async (command) => {
      const { data } = await call('/console/jobs', { command, branch: 'main' });
      for (let i = 0; i < 400; i++) {
        const { data: s } = await call('/state');
        if (s.chatJobs.find((j) => j.id === data.job.id)?.status === 'done') break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await call(`/console/tabs/${data.tab.id}/close`, {});
      return `/console/tabs/${data.tab.id}`;
    };
    // Claude builds in this very folder while the first one runs.
    project.jobs.jobs.set('side', { branch: 'side', status: 'running', worktree: repo });
    const one = await runs('mkdir out; { echo 1; sleep 0.5; } > out/one.txt; echo 2 > out/two.txt');
    const { data: offer } = await call(`${one}/files`);
    assert.deepEqual([...offer.made, ...offer.appeared].map((f) => f.path).sort(), ['out/one.txt', 'out/two.txt']);
    assert.deepEqual(offer.folders, [repo]);
    assert.equal(offer.runs[0].others.claude, true);
    const key = [...offer.made, ...offer.appeared].find((f) => f.path === 'out/one.txt').key;

    let res = await call(`${one}/remove`, { files: [key] });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /Claude is working in the folder/);
    project.jobs.jobs.delete('side');
    res = await call(`${one}/remove`, { files: [path.join(repo, 'a.txt')] });
    assert.equal(res.status, 400, 'a path isn\'t a name the server gave');
    assert.ok(fs.existsSync(path.join(repo, 'a.txt')) && fs.existsSync(path.join(repo, 'out/one.txt')));

    res = await call(`${one}/remove`, { files: [key] });
    assert.deepEqual([res.status, res.data.moved.map((f) => f.path), res.data.kept, res.data.removed.length], [200, ['out/one.txt'], [], 1]);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'share/Trash/files')), ['one.txt']);
    assert.deepEqual(fs.readdirSync(path.join(repo, 'out')), ['two.txt']);

    // Without files named, only the tab goes.
    const two = await runs('echo 3 > three.txt');
    res = await call(`${two}/remove`, {});
    assert.deepEqual([res.status, res.data.removed.length], [200, 1]);
    assert.ok(fs.existsSync(path.join(repo, 'three.txt')));
    assert.equal((await call(`${two}/files`)).status, 400, 'the tab is gone');
  } finally {
    if (savedBin === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = savedBin;
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
