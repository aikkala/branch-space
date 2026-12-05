// Run with: npm test — the project menu's "How the code runs…": what it shows and saves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

async function repoWith(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  await git(['add', '.'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: dir });
}

test('the environment window: the guess, saving a conda environment, refusing an incomplete one, and the used projects\' own', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-env-routes-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const { openProject } = await import('./project.js');
  const { rememberProject } = await import('./projects.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    const lib = path.join(dir, 'lib');
    await repoWith(app, { 'environment.yml': 'name: app-env\ndependencies: [python]\n' });
    await repoWith(lib, { 'uv.lock': '' });
    rememberProject(lib);
    rememberProject(app);
    project = await openProject(app, {
      dataDir: path.join(dir, 'data'),
      log: { log() {}, error() {} },
      syncSeconds: 0,
      prCheckSeconds: 0,
      linkCheckSeconds: 0,
      openProjectAt: () => null,
    });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, body === undefined ? undefined : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };

    await call('/links', { paths: [lib] });
    let { data } = await call('/environment');
    assert.equal(data.saved, null);
    assert.deepEqual(data.guess, { kind: 'conda', name: 'app-env', why: 'environment.yml' });
    assert.equal(data.effective.kind, 'conda');
    assert.equal(data.effective.guessed, true);
    assert.deepEqual(data.linked.map((l) => [l.name, l.effective?.kind, l.effective?.guessed]), [['lib', 'uv', true]]);

    const bad = await call('/environment', { kind: 'venv', folder: ' ' });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /folder of the virtual environment/);

    ({ data } = await call('/environment', { kind: 'conda', name: 'ml' }));
    assert.deepEqual(data.saved, { kind: 'conda', name: 'ml' });
    assert.equal(data.effective.name, 'ml');
    assert.equal(data.effective.guessed, undefined);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'data', 'environment.json'), 'utf8')), { kind: 'conda', name: 'ml' });

    ({ data } = await call('/environment', { kind: 'guess' }));
    assert.equal(data.saved, null, 'forgotten: back to the guess');
  } finally {
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
