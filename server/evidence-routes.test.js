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
