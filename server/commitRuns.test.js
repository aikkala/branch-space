import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runsByCommit, runsBadge, runRow, runActions, noActionWords, runsDeps, runsHeading } from '../web/src/commitRuns.js';

const NOW = 1_000_000_000;
const job = (id, extra = {}) => ({ id, command: `echo ${id}`, branch: 'main', sha: 'aaaaaaa1111', dirty: false, status: 'done', startedAt: NOW - 60_000, endedAt: NOW - 50_000, exitCode: 0, ...extra });

test('runs are grouped by the version they ran on, newest first', () => {
  const jobs = [
    job('a', { startedAt: NOW - 3000 }),
    job('b', { sha: 'bbbbbbb2222', startedAt: NOW - 2000 }),
    job('c', { startedAt: NOW - 1000 }),
  ];
  const by = runsByCommit(jobs, []);
  assert.deepEqual([...by.keys()].sort(), ['aaaaaaa1111', 'bbbbbbb2222']);
  assert.deepEqual(by.get('aaaaaaa1111').map((r) => r.job.id), ['c', 'a']);
  assert.deepEqual(by.get('bbbbbbb2222').map((r) => r.job.id), ['b']);
});

test('jobs that never started, or have no version, get no badge', () => {
  const jobs = [
    job('queued', { status: 'queued', sha: null, startedAt: null }),
    job('taken-out', { status: 'stopped', sha: null, startedAt: null }),
    job('no-sha', { sha: null }),
    job('ran'),
  ];
  const by = runsByCommit(jobs, []);
  assert.equal(by.size, 1);
  assert.deepEqual(by.get('aaaaaaa1111').map((r) => r.job.id), ['ran']);
});

test('each run knows its Console tab, or none while it is on its chat card', () => {
  const tabs = [{ id: 't-1', n: 1, runs: ['a', 'b'], closed: false }];
  const by = runsByCommit([job('a'), job('b', { startedAt: NOW - 1 }), job('c')], tabs);
  const runs = by.get('aaaaaaa1111');
  assert.equal(runs.find((r) => r.job.id === 'a').tab.id, 't-1');
  assert.equal(runs.find((r) => r.job.id === 'b').tab.id, 't-1');
  assert.equal(runs.find((r) => r.job.id === 'c').tab, null);
});

test('the badge counts the runs and is hollow when one had unsaved changes', () => {
  const clean = runsBadge([{ job: job('a') }, { job: job('b') }, { job: job('c', { status: 'running', endedAt: null }) }]);
  assert.equal(clean.count, 3);
  assert.equal(clean.label, '▶ 3');
  assert.equal(clean.running, 1);
  assert.equal(clean.dirty, false);
  assert.match(clean.title, /3 commands ran on this version \(1 still running\)/);
  assert.doesNotMatch(clean.title, /saved/);

  const dirty = runsBadge([{ job: job('a') }, { job: job('b', { dirty: true }) }]);
  assert.equal(dirty.dirty, true);
  assert.match(dirty.title, /One of them also had changes that weren't saved yet, so it didn't run exactly this version/);
  assert.match(runsBadge([{ job: job('a', { dirty: true }) }]).title, /^1 command ran on this version\. It also had changes/);
});

test('a run in the list: name, command, when and how it ended, or running', () => {
  const tab = { id: 't-3', n: 3, name: 'tests', runs: ['a'], closed: false };
  const ok = runRow({ job: job('a', { command: 'npm test' }), tab }, NOW);
  assert.equal(ok.name, 'tests');
  assert.equal(ok.command, 'npm test');
  assert.equal(ok.when, '1 min ago');
  assert.equal(ok.state, 'Finished OK in 10 s');
  assert.equal(ok.tone, 'ok');
  assert.equal(ok.place, 'Console tab 3');
  assert.equal(ok.dirty, false);

  const failed = runRow({ job: job('b', { name: 'Build', status: 'failed', exitCode: 2, dirty: true, chat: { id: 'c1', branch: 'main' } }), tab: null }, NOW);
  assert.equal(failed.name, 'Build');
  assert.match(failed.state, /^Failed \(exit code 2\)/);
  assert.equal(failed.tone, 'failed');
  assert.equal(failed.dirty, true);
  assert.equal(failed.place, 'its card in the chat');

  const running = runRow({ job: job('c', { status: 'running', endedAt: null }), tab: { ...tab, closed: true } }, NOW);
  assert.equal(running.state, 'Running');
  assert.equal(running.place, 'Console tab 3, closed');
});

test('a finished run in an open tab can be opened, closed or removed (remove is the danger action)', () => {
  const j = job('a');
  const tab = { id: 't-1', n: 1, runs: ['a'], closed: false };
  const acts = runActions({ job: j, tab }, { jobs: [j] });
  assert.deepEqual(acts.map((a) => a.id), ['open', 'close', 'remove']);
  assert.equal(acts.find((a) => a.id === 'remove').danger, true);
  assert.equal(acts.find((a) => a.id === 'remove').label, 'Remove…');
});

test('a tab that still runs can only be opened; a closed one can be opened again or removed', () => {
  const running = job('a', { status: 'running', endedAt: null });
  assert.deepEqual(runActions({ job: running, tab: { id: 't-1', n: 1, runs: ['a'] } }, { jobs: [running] }).map((a) => a.id), ['open']);
  // (Another run of the same tab still running counts too: the tab can't be closed or removed yet.)
  const done = job('b');
  const other = job('c', { status: 'running', endedAt: null });
  assert.deepEqual(runActions({ job: done, tab: { id: 't-2', n: 2, runs: ['b', 'c'] } }, { jobs: [done, other] }).map((a) => a.id), ['open']);
  const closed = runActions({ job: done, tab: { id: 't-3', n: 3, runs: ['b'], closed: true } }, { jobs: [done] });
  assert.deepEqual(closed.map((a) => a.id), ['open', 'remove']);
  assert.match(closed[0].hint, /again/);
});

test('a chat job can only be moved to the Console, while its chat is open', () => {
  const j = job('a', { runId: 'm-1', chat: { id: 'chat-1', branch: 'feature/x' } });
  const chats = { 'feature/x': { id: 'chat-1', messages: [{ role: 'run', id: 'm-1' }] } };
  const acts = runActions({ job: j, tab: null }, { chats });
  assert.deepEqual(acts.map((a) => a.id), ['move']);
  assert.equal(acts[0].label, 'Open in Console');
  assert.equal(acts[0].chatBranch, 'feature/x');
  assert.equal(acts[0].messageId, 'm-1');
  assert.equal(noActionWords({ job: j, tab: null }, { chats }), null);

  // Its chat was closed with "New chat", or removed: nothing to do from here, and the menu says why.
  assert.deepEqual(runActions({ job: j, tab: null }, { chats: {}, archive: [{ id: 'chat-1', branch: 'feature/x' }] }), []);
  assert.match(noActionWords({ job: j, tab: null }, { chats: {}, archive: [{ id: 'chat-1', branch: 'feature/x' }] }), /Earlier chats/);
  assert.match(noActionWords({ job: j, tab: null }, { chats: {} }), /removed/);
});

test('the other projects the runs used, once each, with the branch they ran with', () => {
  const runs = [
    { job: job('a', { deps: [{ path: '/p/bike-fit', name: 'bike-fit', use: 'feature/saddle', sha: '123' }] }) },
    { job: job('b', { deps: [{ path: '/p/bike-fit', name: 'bike-fit', use: 'feature/saddle', sha: '123' }, { path: '/p/sam-video', name: null, use: null, on: 'main', unsaved: 2 }] }) },
    { job: job('c') },
  ];
  assert.deepEqual(runsDeps(runs).map(({ path, name, branch }) => ({ path, name, branch })), [
    { path: '/p/bike-fit', name: 'bike-fit', branch: 'feature/saddle' },
    { path: '/p/sam-video', name: 'sam-video', branch: 'main' },
  ]);
  assert.deepEqual(runsDeps([{ job: job('d') }]), []);
});

test('the menu heading says how many commands ran on which version', () => {
  assert.equal(runsHeading([{ job: job('a') }], 'abcdef0123'), '1 command ran on version abcdef0');
  assert.equal(runsHeading([{ job: job('a') }, { job: job('b') }], 'abcdef0123'), '2 commands ran on version abcdef0');
});
