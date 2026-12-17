// Run with: npm test — the phone tour's sample of Claude still at work (keepsSampleRunning in server/jobs.js): a job
// saved as running stays running when the app starts only in the tour's sealed-off test copy; anywhere else it is
// marked interrupted, as always.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Jobs, keepsSampleRunning, TOUR_SAMPLE } from './jobs.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tour-sample-'));
const homedir = '/home/someone';
const testCopy = { BRANCH_SPACE_HOME: '/tmp/phone-tour-x/branch-space-home', BRANCH_SPACE_SAMPLE_JOBS: '1' };
const sample = { id: 's', branch: 'feature/b', kind: 'task', status: 'running', sample: TOUR_SAMPLE };

test('only a marked sample, in a test copy started with the switch on, stays running', () => {
  assert.equal(keepsSampleRunning(sample, { env: testCopy, homedir }), true);
  // Not marked as the tour's sample: an ordinary job that was interrupted.
  assert.equal(keepsSampleRunning({ ...sample, sample: undefined }, { env: testCopy, homedir }), false);
  assert.equal(keepsSampleRunning({ ...sample, sample: 'other' }, { env: testCopy, homedir }), false);
  // The switch is off.
  assert.equal(keepsSampleRunning(sample, { env: { BRANCH_SPACE_HOME: testCopy.BRANCH_SPACE_HOME }, homedir }), false);
  assert.equal(keepsSampleRunning(sample, { env: { ...testCopy, BRANCH_SPACE_SAMPLE_JOBS: 'yes' }, homedir }), false);
  // The person's own Branch Space (no --home, or --home pointing at ~/.branch-space): never.
  assert.equal(keepsSampleRunning(sample, { env: { BRANCH_SPACE_SAMPLE_JOBS: '1' }, homedir }), false);
  assert.equal(keepsSampleRunning(sample, { env: { BRANCH_SPACE_SAMPLE_JOBS: '1', BRANCH_SPACE_HOME: `${homedir}/.branch-space` }, homedir }), false);
  // A job that isn't running is left as it is.
  assert.equal(keepsSampleRunning({ ...sample, status: 'done' }, { env: testCopy, homedir }), false);
});

function writeLog(dir) {
  const log = path.join(dir, 'logs', 'b.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const lines = [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Reading the greeting first.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok 1 - greets by name' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'npm test -- --watch' } }] } },
  ];
  fs.writeFileSync(log, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return log;
}

test('in the test copy the sample shows as running, with its steps and the one it is on still going', () => {
  const dir = tmp();
  const log = writeLog(dir);
  fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify([{ ...sample, log }, { id: 'o', branch: 'feature/o', kind: 'task', status: 'running' }]));
  const jobs = new Jobs({ path: dir }, dir, { sampleEnv: { env: testCopy, homedir } });
  assert.equal(jobs.jobs.get('feature/b').status, 'running');
  // An ordinary job saved as running still counts as interrupted, even in the test copy.
  assert.deepEqual(jobs.interruptedAtStart.map((j) => j.branch), ['feature/o']);
  const con = jobs.console('feature/b');
  assert.equal(con.running, true);
  assert.deepEqual(con.steps.map((s) => s.kind), ['said', 'ran', 'ran']);
  assert.equal(con.steps[1].output, 'ok 1 - greets by name');
  assert.equal(con.steps[2].running, true);
  // "Stop" ends it at once (there is no Claude to stop).
  const stopped = jobs.stop('feature/b');
  assert.equal(stopped.status, 'stopped');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'jobs.json'), 'utf8'));
  assert.equal(saved.find((j) => j.branch === 'feature/b').status, 'stopped');
});

test('outside a test copy the same saved sample is marked interrupted, as any job', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify([{ ...sample, log: writeLog(dir) }]));
  const jobs = new Jobs({ path: dir }, dir, { sampleEnv: { env: { BRANCH_SPACE_SAMPLE_JOBS: '1' }, homedir } });
  assert.equal(jobs.jobs.get('feature/b').status, 'interrupted');
  assert.deepEqual(jobs.interruptedAtStart.map((j) => j.branch), ['feature/b']);
});
