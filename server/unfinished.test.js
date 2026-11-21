// Run with: npm test — branches whose Claude job failed or was interrupted are marked unfinished.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unfinishedWork } from '../web/src/unfinished.js';
import { Jobs } from './jobs.js';

test('failed and interrupted jobs count as unfinished work', () => {
  assert.equal(unfinishedWork({ status: 'failed' }).reason, 'failed');
  assert.equal(unfinishedWork({ status: 'interrupted' }).reason, 'interrupted');
  assert.match(unfinishedWork({ status: 'failed' }).text, /Unfinished/);
});

test('finished, running or missing jobs are not unfinished', () => {
  assert.equal(unfinishedWork({ status: 'done' }), null);
  assert.equal(unfinishedWork({ status: 'running' }), null);
  assert.equal(unfinishedWork(undefined), null);
});

test('the server knows which branches are unfinished, including jobs cut off by a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-unfinished-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'jobs.json'),
      JSON.stringify([
        { branch: 'cut-off', status: 'running' }, // the app stopped while Claude worked: becomes interrupted
        { branch: 'broke', status: 'failed' },
        { branch: 'fine', status: 'done' },
      ]),
    );
    const jobs = new Jobs(null, dir);
    assert.equal(jobs.isUnfinished('cut-off'), true);
    assert.equal(jobs.isUnfinished('broke'), true);
    assert.equal(jobs.isUnfinished('fine'), false);
    assert.equal(jobs.isUnfinished('no-job'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
