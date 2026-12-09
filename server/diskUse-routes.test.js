// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const write = (dir, files) => {
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  }
};
const commit = async (app, files, message) => {
  write(app, files);
  await git(['add', '-A'], { cwd: app });
  await git([...ID, 'commit', '-q', '-m', message], { cwd: app });
};

test('Settings measures the data folder, and Clean up removes only finished and removed branches\' logs and evidence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-disk-use-routes-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const { openProject } = await import('./project.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    fs.mkdirSync(app, { recursive: true });
    await git(['init', '-q', '-b', 'main'], { cwd: app });
    await commit(app, { 'a.txt': 'a\n' }, 'start');
    // feature/done and feature/asking are in the main line; feature/open is not.
    await git(['checkout', '-q', '-b', 'feature/done'], { cwd: app });
    await commit(app, {
      'done.txt': 'done\n',
      '.branch-space/evidence/feature_done.yaml': 'done: [It is done]\nclaims:\n  - claim: Done\n    done: [1]\n    files: [done.txt]\n    evidence:\n      - { kind: picture, what: It, file: shot.png }\n',
    }, 'done');
    await git(['checkout', '-q', '-b', 'feature/asking', 'main'], { cwd: app });
    await commit(app, { 'asking.txt': 'asking\n' }, 'asking');
    await git(['checkout', '-q', '-b', 'feature/open', 'main'], { cwd: app });
    await commit(app, { 'open.txt': 'open\n' }, 'open');
    await git(['checkout', '-q', 'main'], { cwd: app });
    await git([...ID, 'merge', '-q', '--no-ff', '-m', 'take done', 'feature/done'], { cwd: app });
    await git([...ID, 'merge', '-q', '--no-ff', '-m', 'take asking', 'feature/asking'], { cwd: app });

    const dataDir = path.join(dir, 'data');
    const logs = path.join(dataDir, 'logs');
    const logOf = (slug) => path.join(logs, `${slug}-1700000000000.jsonl`);
    write(dataDir, {
      [`logs/${path.basename(logOf('feature_done'))}`]: `${JSON.stringify({ type: 'system', session_id: 's1' })}\n`.repeat(200),
      [`logs/${path.basename(logOf('feature_gone'))}`]: 'x'.repeat(5000),
      [`logs/${path.basename(logOf('feature_open'))}`]: 'x'.repeat(300),
      [`logs/${path.basename(logOf('feature_asking'))}`]: 'x'.repeat(300),
      [`logs/${path.basename(logOf('main'))}`]: 'x'.repeat(300),
      'evidence/feature_done/shot.png': 'p'.repeat(2000),
      'evidence/feature_gone/shot.png': 'p'.repeat(1000),
      'evidence/feature_open/shot.png': 'p'.repeat(1000),
      'outputs/feature_open/result.csv': 'r'.repeat(700),
    });
    fs.writeFileSync(path.join(dataDir, 'jobs.json'), JSON.stringify([
      { id: 'j1', branch: 'feature/done', status: 'done', prompt: 'Do it', log: logOf('feature_done'), startedAt: 1, endedAt: 2 },
      { id: 'j2', branch: 'feature/open', status: 'done', prompt: 'Open', log: logOf('feature_open'), startedAt: 1, endedAt: 2 },
      { id: 'j3', branch: 'feature/asking', status: 'question', prompt: 'Ask', log: logOf('feature_asking'), startedAt: 1, endedAt: 2 },
    ]));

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

    let r = await call('/disk-use');
    assert.equal(r.status, 200, r.data.error);
    const group = (d, id) => d.groups.find((g) => g.id === id).bytes;
    const logsBefore = group(r.data, 'logs');
    assert.ok(logsBefore >= 5000 + 300 * 3, `logs measured: ${logsBefore}`);
    assert.equal(group(r.data, 'evidence'), 4000);
    assert.equal(group(r.data, 'outputs'), 700);
    assert.equal(r.data.total, r.data.groups.reduce((s, g) => s + g.bytes, 0));
    const plan = r.data.cleanup;
    assert.deepEqual(plan.branches.map((b) => [b.name, b.why]).sort(), [['feature/done', 'finished'], ['feature_gone', 'removed']]);
    assert.equal(plan.finished, 1);
    assert.equal(plan.removed, 1);
    assert.equal(plan.bytes, fs.statSync(logOf('feature_done')).size + 5000 + 2000 + 1000);

    // Before: the finished branch's evidence picture shows in its review.
    r = await call('/review-view?branch=feature%2Fdone');
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.evidence.claims[0].evidence[0].stored?.name, 'shot.png');

    r = await call('/disk-use/clean', {});
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.freed, plan.bytes);
    assert.equal(r.data.removed, 4);
    assert.deepEqual(r.data.cleanup.branches, []);
    assert.equal(group(r.data, 'evidence'), 1000);
    // Removed: finished and removed branches. Kept: the open branch, the one Claude waits on, the main line, results.
    assert.equal(fs.existsSync(logOf('feature_done')), false);
    assert.equal(fs.existsSync(logOf('feature_gone')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'evidence', 'feature_done')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'evidence', 'feature_gone')), false);
    for (const slug of ['feature_open', 'feature_asking', 'main']) assert.equal(fs.existsSync(logOf(slug)), true, slug);
    assert.equal(fs.existsSync(path.join(dataDir, 'evidence', 'feature_open', 'shot.png')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'outputs', 'feature_open', 'result.csv')), true);

    // The finished branch's past job says its log was cleaned up; the others still show theirs.
    r = await call('/console?branch=feature%2Fdone');
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.cleaned, true);
    assert.deepEqual(r.data.steps, []);
    r = await call('/console?branch=feature%2Fopen');
    assert.equal(r.data.cleaned, undefined);
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'jobs.json'), 'utf8'));
    assert.equal(saved.find((j) => j.branch === 'feature/done').logCleaned, true);
    // Its review still works, and says the picture was cleaned up.
    r = await call('/review-view?branch=feature%2Fdone');
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.evidence.claims[0].evidence[0].stored, null);
    assert.equal(r.data.evidence.claims[0].evidence[0].cleaned, true);
    // The state of the whole project still loads.
    r = await call('/state');
    assert.equal(r.status, 200, r.data.error);
  } finally {
    server?.close();
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
