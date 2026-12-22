// Run with: npm test
// "Download this run's log" (server/runLog.js): the saved output of a Console tab's run as plain text, sent as a file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { plainLogStream, runLogName, runLogRoute } from './runLog.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-runlog-'));

function setup() {
  const dir = tmp();
  const items = new Map();
  const tabs = new Map();
  const add = (id, raw, command = 'npm test') => {
    if (raw != null) fs.writeFileSync(path.join(dir, `${id}.log`), raw);
    items.set(id, { id, command });
  };
  add('j1', 'start\n\x1b[32mgreen\x1b[0m\n10%\r50%\r100%\ndone\n');
  add('j2', null);
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'SECRET');
  tabs.set('t1', { id: 't1', name: '', runs: ['j1', 'j2'] });
  tabs.set('t2', { id: 't2', name: 'my/server: x', runs: ['j1'] });
  const app = express();
  app.get('/console/tabs/:id/runs/:n/log', runLogRoute({ tabs }, { items, logFile: (id) => path.join(dir, `${id}.log`) }));
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ dir, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
  });
}

test('the log comes back cleaned, as an attachment named after the job and run', async () => {
  const s = await setup();
  try {
    const r = await fetch(`${s.base}/console/tabs/t1/runs/1/log`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/plain/);
    assert.match(r.headers.get('content-disposition'), /^attachment; filename="npm-test-run-1\.log"/);
    assert.equal(await r.text(), 'start\ngreen\n100%\ndone\n');
    const named = await fetch(`${s.base}/console/tabs/t2/runs/1/log`);
    assert.match(named.headers.get('content-disposition'), /filename="my-server-x-run-1\.log"/);
  } finally {
    s.close();
  }
});

test('a log far bigger than one chunk comes through whole and cleaned', async () => {
  const s = await setup();
  try {
    const line = '\x1b[1mline of output\x1b[0m\n';
    fs.writeFileSync(path.join(s.dir, 'j1.log'), line.repeat(20000));
    const text = await (await fetch(`${s.base}/console/tabs/t1/runs/1/log`)).text();
    assert.equal(text, 'line of output\n'.repeat(20000));
  } finally {
    s.close();
  }
});

test('unknown tabs and runs, a run without its file and path-like input are refused', async () => {
  const s = await setup();
  try {
    const status = async (u) => (await fetch(`${s.base}${u}`)).status;
    assert.equal(await status('/console/tabs/nope/runs/1/log'), 404);
    assert.equal(await status('/console/tabs/t1/runs/3/log'), 404);
    assert.equal(await status('/console/tabs/t1/runs/0/log'), 404);
    assert.equal(await status('/console/tabs/t1/runs/2/log'), 404, 'its output file is gone');
    assert.equal(await status('/console/tabs/t1/runs/j1/log'), 404, 'a job id is no run number');
    assert.equal(await status(`/console/tabs/t1/runs/${encodeURIComponent('../secret.txt')}/log`), 404);
    assert.equal(await status(`/console/tabs/${encodeURIComponent('../../etc/passwd')}/runs/1/log`), 404);
    assert.equal(await status(`/console/tabs/${encodeURIComponent(path.join(s.dir, 'j1.log'))}/runs/1/log`), 404);
  } finally {
    s.close();
  }
});

test('plainLogStream drops full-screen programs even across pieces, and runLogName is file-system safe', async () => {
  const out = plainLogStream();
  const got = [];
  out.on('data', (d) => got.push(d.toString()));
  out.write('before\n\x1b[?1049h');
  out.write('screen stuff\nmore\n');
  out.write('\x1b[?1049lafter\n');
  out.end();
  await new Promise((r) => out.on('end', r));
  assert.equal(got.join(''), 'before\n\n(a full-screen program ran here)\nafter\n');
  assert.equal(runLogName('', 'a/b\\c:d*?"<>|', 2), 'a-b-c-d-run-2.log');
  assert.equal(runLogName('', '', 1), 'job-run-1.log');
  assert.equal(runLogName('..', 'x', 1), 'job-run-1.log');
  assert.ok(runLogName('x'.repeat(500), '', 1).length < 60);
});
