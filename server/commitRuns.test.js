import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as commitRuns from '../web/src/commitRuns.js';
import { runsByCommit, runsBadge, runRow, runActions, runsDeps, runsHeading } from '../web/src/commitRuns.js';

const NOW = 1_000_000_000;
const job = (id, extra = {}) => ({ id, command: `echo ${id}`, branch: 'main', sha: 'aaaaaaa1111', dirty: false, status: 'done', startedAt: NOW - 60_000, endedAt: NOW - 50_000, exitCode: 0, ...extra });

const tabFor = (ids, extra = {}) => ({ id: `t-${ids[0]}`, n: 1, runs: ids, closed: false, ...extra });

test('runs in Console tabs are grouped by the version they ran on, newest first', () => {
  const jobs = [
    job('a', { startedAt: NOW - 3000 }),
    job('b', { sha: 'bbbbbbb2222', startedAt: NOW - 2000 }),
    job('c', { startedAt: NOW - 1000 }),
  ];
  const by = runsByCommit(jobs, [tabFor(['a']), tabFor(['b']), tabFor(['c'])]);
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
  const by = runsByCommit(jobs, [tabFor(['queued', 'taken-out', 'no-sha', 'ran'])]);
  assert.equal(by.size, 1);
  assert.deepEqual(by.get('aaaaaaa1111').map((r) => r.job.id), ['ran']);
});

test('only runs in a Console tab count, open or closed; a job still on a chat card is left out, whatever became of its chat', () => {
  const tabs = [tabFor(['a', 'b']), tabFor(['d'], { id: 't-d', n: 2, closed: true })];
  const jobs = [
    job('a'), job('b', { startedAt: NOW - 1 }), job('d', { sha: 'ddddddd4444' }),
    job('card', { chat: { id: 'chat-1', branch: 'main' } }), // on its card in an open chat
    job('gone', { chat: { id: 'chat-9', branch: 'main' } }), // its chat was closed or removed
    job('free'),
  ];
  const by = runsByCommit(jobs, tabs);
  assert.deepEqual(by.get('aaaaaaa1111').map((r) => r.job.id).sort(), ['a', 'b']);
  assert.equal(by.get('aaaaaaa1111').find((r) => r.job.id === 'a').tab.id, 't-a');
  assert.equal(by.get('ddddddd4444')[0].tab.closed, true);
  assert.equal([...by.values()].flat().length, 3);
  // Once a chat job is moved to the Console (it then belongs to a tab) it shows up.
  assert.equal(runsByCommit(jobs, [...tabs, tabFor(['card'], { id: 't-card', n: 3 })]).get('aaaaaaa1111').length, 3);
  assert.equal(runsByCommit(jobs, []).size, 0);
});

test('files Claude made for the person (tabs of their own) are no runs of a version', () => {
  assert.equal(runsByCommit([job('a')], [tabFor(['a'], { made: 'm-1' })]).size, 0);
});

test('the badge counts the runs and is hollow when one had unsaved changes', () => {
  const clean = runsBadge([{ job: job('a') }, { job: job('b') }, { job: job('c', { status: 'running', endedAt: null }) }]);
  assert.equal(clean.count, 3);
  assert.equal(clean.label, '▶ 3');
  assert.equal(clean.running, 1);
  assert.equal(clean.dirty, false);
  assert.match(clean.title, /3 jobs ran on this version \(1 still running\)/);
  assert.doesNotMatch(clean.title, /saved/);

  const dirty = runsBadge([{ job: job('a') }, { job: job('b', { dirty: true }) }]);
  assert.equal(dirty.dirty, true);
  assert.match(dirty.title, /One of them also had changes that weren't saved yet, so it didn't run exactly this version/);
  assert.match(runsBadge([{ job: job('a', { dirty: true }) }]).title, /^1 job ran on this version\. It also had changes/);
});

test('a run in the list: name, command, when and how it ended, or running', () => {
  const tab = { id: 't-3', n: 3, name: 'tests', runs: ['a'], closed: false };
  const ok = runRow({ job: job('a', { command: 'npm test' }), tab }, NOW);
  assert.equal(ok.name, 'tests');
  assert.equal(ok.command, 'npm test');
  assert.equal(ok.when, '1 min ago');
  assert.equal(ok.state, 'Finished OK in 10 s');
  assert.equal(ok.tone, 'ok');
  assert.equal(ok.place, 'Job 3 in the Console');
  assert.equal(ok.dirty, false);

  const failed = runRow({ job: job('b', { name: 'Build', status: 'failed', exitCode: 2, dirty: true }), tab: { id: 't-4', n: 4, runs: ['b'] } }, NOW);
  assert.equal(failed.name, 'Build');
  assert.match(failed.state, /^Failed \(exit code 2\)/);
  assert.equal(failed.tone, 'failed');
  assert.equal(failed.dirty, true);
  assert.equal(failed.place, 'Job 4 in the Console');

  const running = runRow({ job: job('c', { status: 'running', endedAt: null }), tab: { ...tab, closed: true } }, NOW);
  assert.equal(running.state, 'Running');
  assert.equal(running.place, 'Job 3 in the Console, closed');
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

test('every run in the list has the Console choices, never a chat card\'s "move"', () => {
  const j = job('a');
  const ids = runActions({ job: j, tab: tabFor(['a']) }, { jobs: [j] }).map((a) => a.id);
  assert.deepEqual(ids, ['open', 'close', 'remove']);
  assert.ok(!ids.includes('move'));
  assert.equal(commitRuns.noActionWords, undefined);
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

test('the menu heading says how many jobs ran on which version', () => {
  assert.equal(runsHeading([{ job: job('a') }], 'abcdef0123'), '1 job ran on version abcdef0');
  assert.equal(runsHeading([{ job: job('a') }, { job: job('b') }], 'abcdef0123'), '2 jobs ran on version abcdef0');
});

test('a terminal (the person\'s own shell in the Console) gets no badge on the version it was opened on', () => {
  const jobs = [job('t', { terminal: 'bash', status: 'running' }), job('ran')];
  const by = runsByCommit(jobs, [tabFor(['t']), tabFor(['ran'], { id: 't-ran', n: 2 })]);
  assert.deepEqual(by.get('aaaaaaa1111').map((r) => r.job.id), ['ran']);
});

test('runsTitle names the version by its message and date', async () => {
  const { runsTitle } = await import('../web/src/commitRuns.js');
  const t = runsTitle({ sha: 'fb922cc1', subject: 'Fix the login page', time: 1700000000 }, 'fb922cc1');
  assert.equal(t.title, 'Jobs that ran on this version');
  assert.match(t.version, /^“Fix the login page” · /);
  assert.equal(runsTitle({}, 'fb922cc1234').version, 'version fb922cc');
  assert.ok(runsTitle({ subject: 'x'.repeat(100) }, 'a').version.includes('…'));
});
