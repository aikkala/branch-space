// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askedWhy, duration, earlierNote, outputLines, runCard, runWhere } from '../web/src/chatRun.js';

test('a command card says in plain words where it runs and how it went', () => {
  assert.equal(runWhere({}, 'main', 'main'), 'Runs in your project folder.');
  assert.equal(runWhere({}, 'feature/x', 'main'), "Runs in this branch's own copy.");
  // (What the server found wins: a branch open in the project folder runs there.)
  assert.equal(runWhere({ where: 'project' }, 'feature/x', 'main'), 'Runs in your project folder.');
  assert.equal(runWhere({ where: 'copy' }, 'main', 'main'), "Runs in this branch's own copy.");
  assert.equal(runCard({ status: 'asking' }).label, 'Claude wants to run:');
  assert.equal(runCard({ status: 'asking', checking: true }).state, 'Getting ready…');
  assert.equal(runCard({ status: 'running', startedAt: 0 }, 12_000).state, 'Still running… 12 s');
  const stopping = runCard({ status: 'running', stopping: true, startedAt: 0 }, 12_000);
  assert.equal(stopping.label, 'Stopping:');
  assert.equal(stopping.state, 'Asked to stop; the command is finishing up (12 s).');
  assert.equal(runCard({ status: 'done', startedAt: 0, endedAt: 65_000 }).state, 'Finished in 1 min 5 s.');
  assert.equal(runCard({ status: 'failed', exitCode: 2, startedAt: 0, endedAt: 1000 }).state, 'Ended with a problem (error code 2) after 1 s.');
  assert.equal(runCard({ status: 'failed', exitCode: null, error: 'no such folder' }).state, 'no such folder');
  assert.equal(runCard({ status: 'skipped' }).state, 'You chose to skip it.');
  assert.equal(runCard({ status: 'stopped', startedAt: 0, endedAt: 3000 }).tone, 'off');
  assert.equal(duration(2 * 3600_000 + 60_000), '2 h 1 min');
  assert.equal(outputLines(''), 'no output');
  assert.equal(outputLines('a\nb\n'), '2 lines');
});

test('a branch chat says where its commands run; the main line chat says nothing extra', async () => {
  const { chatRunsWhere } = await import('../web/src/chatRun.js');
  assert.equal(chatRunsWhere('main', 'main', { branch: 'main' }), '');
  assert.equal(chatRunsWhere('feature/x', 'main', { branch: 'main' }), "Commands run in this branch's own copy");
  assert.equal(chatRunsWhere('feature/x', 'main', null), "Commands run in this branch's own copy");
  assert.equal(chatRunsWhere('feature/x', 'main', { branch: 'feature/x' }), 'Commands run in your project folder');
});

test('a waiting card from before its chat was closed says so, and why a command is asked every time goes in the run button\'s hover text', () => {
  assert.equal(earlierNote({ status: 'asking', earlier: true }), 'Asked in an earlier session');
  assert.equal(earlierNote({ status: 'asking' }), '');
  assert.equal(earlierNote({ status: 'done', earlier: true }), '', 'once decided, nothing to say');
  assert.equal(earlierNote({ role: 'job-action', status: 'asking', earlier: true }), 'Asked in an earlier session');
  assert.equal(askedWhy({ canAlways: false, why: 'It runs code written right into the command.' }), '\n\nAsked about every time: It runs code written right into the command.');
  assert.equal(askedWhy({ canAlways: true, why: null }), '');
  assert.equal(askedWhy({ canAlways: false, why: null }), '');
});
