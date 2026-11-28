// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { storeDir } from './evidence.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const write = (dir, files) => {
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  }
};

test('the review view shows a branch\'s evidence, Branch Space checks it, and its pictures can be seen', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-evidence-routes-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const { openProject } = await import('./project.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    fs.mkdirSync(app, { recursive: true });
    await git(['init', '-q', '-b', 'main'], { cwd: app });
    write(app, { 'src/add.js': 'export const add = (a, b) => a - b;\n', 'package.json': '{"type":"module"}\n' });
    await git(['add', '-A'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: app });
    await git(['checkout', '-q', '-b', 'feature/add'], { cwd: app });
    write(app, {
      'src/add.js': 'export const add = (a, b) => a + b;\n',
      'src/extra.js': 'export const extra = 1;\n',
      'src/add.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { add } from './add.js';\ntest('adds', () => assert.equal(add(1, 2), 3));\n",
      '.branch-space/evidence/feature_add.yaml': [
        'done: [Adding gives the sum]',
        'tests: { run: "node --test {files}" }',
        'claims:',
        '  - claim: add() adds',
        '    done: [1]',
        '    files: [src/add.js]',
        '    evidence:',
        '      - { kind: test, test: src/add.test.js }',
        '      - { kind: picture, what: The sum, file: sum.png }',
      ].join('\n'),
    });
    await git(['add', '-A'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'add'], { cwd: app });
    await git(['checkout', '-q', 'main'], { cwd: app });

    const dataDir = path.join(dir, 'data');
    fs.mkdirSync(storeDir(dataDir, 'feature/add'), { recursive: true });
    fs.writeFileSync(path.join(storeDir(dataDir, 'feature/add'), 'sum.png'), 'not really a png');
    project = await openProject(app, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0 });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const call = async (url, body) => {
      const res = await fetch(`${base}${url}`, body === undefined ? undefined : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };

    let r = await call('/review-view?branch=feature%2Fadd');
    assert.equal(r.status, 200, r.data.error);
    let ev = r.data.evidence;
    assert.equal(ev.hasManifest, true);
    assert.deepEqual(ev.claims.map((c) => [c.text, c.trust]), [['add() adds', 'claude']]);
    assert.deepEqual(ev.unexplained.map((f) => f.path), ['src/extra.js']);
    assert.deepEqual(ev.testFiles, ['src/add.test.js']);
    const pic = ev.claims[0].evidence[1].stored;
    assert.equal(pic.show, 'picture');
    const img = await fetch(`http://127.0.0.1:${server.address().port}${pic.url}`);
    assert.equal(img.status, 200);
    assert.equal(await img.text(), 'not really a png');

    const { from, to } = r.data.compared;
    r = await call('/evidence/check', { from, to });
    assert.equal(r.status, 200, r.data.error);
    for (let i = 0; i < 100 && r.data.check?.status === 'running'; i++) {
      await new Promise((res) => setTimeout(res, 100));
      r = await call(`/evidence/check?from=${from}&to=${to}`);
    }
    assert.equal(r.data.check.status, 'done', r.data.check.error ?? r.data.check.note);
    ev = (await call('/review-view?branch=feature%2Fadd')).data.evidence;
    assert.deepEqual(ev.tests.map((t) => [t.path, t.verdict]), [['src/add.test.js', 'proves']]);
    assert.equal(ev.claims[0].trust, 'checked');
  } finally {
    server?.close();
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("when Claude finishes a branch, Branch Space checks its evidence by itself, and the review shows the result", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-evidence-auto-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const { openProject } = await import('./project.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    fs.mkdirSync(app, { recursive: true });
    await git(['init', '-q', '-b', 'main'], { cwd: app });
    write(app, { 'src/add.js': 'export const add = (a, b) => a - b;\n', 'package.json': '{"type":"module"}\n' });
    await git(['add', '-A'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: app });
    const baseSha = (await git(['rev-parse', 'HEAD'], { cwd: app })).stdout.trim();
    await git(['checkout', '-q', '-b', 'feature/add'], { cwd: app });
    write(app, {
      'src/add.js': 'export const add = (a, b) => a + b;\n',
      'src/add.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { add } from './add.js';\ntest('adds', () => assert.equal(add(1, 2), 3));\n",
      '.branch-space/evidence/feature_add.yaml': 'done: [Adding gives the sum]\ntests: { run: "node --test {files}" }\nclaims:\n  - claim: add() adds\n    done: [1]\n    files: [src/add.js]\n    evidence:\n      - { kind: test, test: src/add.test.js }\n',
    });
    await git(['add', '-A'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'add'], { cwd: app });
    await git(['checkout', '-q', 'main'], { cwd: app });

    project = await openProject(app, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {}, warn() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0 });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api`;

    // Before Claude finishes, nothing has been checked.
    let ev = (await (await fetch(`${base}/review-view?branch=feature%2Fadd`)).json()).evidence;
    assert.equal(ev.check, null);

    // Claude finishes its work on the branch.
    const job = { branch: 'feature/add', base: 'main', baseSha, status: 'running', prompt: 'Make add() add', startedAt: Date.now() };
    project.jobs.jobs.set(job.branch, job);
    project.jobs.update(job, { status: 'done', endedAt: Date.now() });
    for (let i = 0; i < 100 && !project.evidenceChecks.current && !project.evidenceChecks.queue.length && !Object.keys(project.evidenceChecks.checks).length; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    await project.evidenceChecks.idle();

    ev = (await (await fetch(`${base}/review-view?branch=feature%2Fadd`)).json()).evidence;
    assert.equal(ev.check?.status, 'done', ev.check?.error ?? ev.check?.note);
    assert.equal(ev.check.auto, true);
    assert.match(ev.check.summary, /ran 1 test file on the old code and the new/);
    assert.deepEqual(ev.tests.map((t) => [t.path, t.verdict]), [['src/add.test.js', 'proves']]);
    assert.equal(ev.claims[0].trust, 'checked');
  } finally {
    server?.close();
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
