import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consoleRemoveRun } from '../web/src/consoleTabs.js';
import * as commitRuns from '../web/src/commitRuns.js';
import { runsByCommit, runsBadge, runRow, runActions, runsDeps, runsHeading, runsByJob, jobRow, jobActions, removeJobWords, removeRunWords } from '../web/src/commitRuns.js';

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

test('the job-level choices (open, close, remove the whole job) belong to its header; remove is the danger action', () => {
  const j = job('a');
  const tab = { id: 't-1', n: 1, runs: ['a'], closed: false };
  const acts = jobActions(tab, { jobs: [j] });
  assert.deepEqual(acts.map((a) => a.id), ['open', 'close', 'remove']);
  assert.deepEqual(acts.map((a) => a.label), ['Open in Console', 'Close job', 'Remove job…']);
  assert.equal(acts.find((a) => a.id === 'remove').danger, true);
  // (What each does is in its tooltip; removing says it takes every run, on every version.)
  assert.match(acts.find((a) => a.id === 'remove').hint, /all its runs, on every version/);
  assert.match(acts.find((a) => a.id === 'close').hint, /can be opened again/);
  assert.deepEqual(jobActions(null), []);
  assert.deepEqual(jobActions({ ...tab, made: 'm-1' }, { jobs: [j] }), []);
});

test('a job that still runs can only be opened; a closed one can be opened again or removed', () => {
  const running = job('a', { status: 'running', endedAt: null });
  assert.deepEqual(jobActions({ id: 't-1', n: 1, runs: ['a'] }, { jobs: [running] }).map((a) => a.id), ['open']);
  // (Another run of the same job still running, or waiting in the queue, counts too: it can't be closed or removed yet.)
  const done = job('b');
  const other = job('c', { status: 'running', endedAt: null });
  assert.deepEqual(jobActions({ id: 't-2', n: 2, runs: ['b', 'c'] }, { jobs: [done, other] }).map((a) => a.id), ['open']);
  const waiting = job('q', { status: 'queued', sha: null, startedAt: null });
  assert.deepEqual(jobActions({ id: 't-2', n: 2, runs: ['b', 'q'] }, { jobs: [done, waiting] }).map((a) => a.id), ['open']);
  const closed = jobActions({ id: 't-3', n: 3, runs: ['b'], closed: true }, { jobs: [done] });
  assert.deepEqual(closed.map((a) => a.id), ['open', 'remove']);
  assert.match(closed[0].hint, /again/);
});

test('each finished run has only "Remove run…"; a running or queued one has nothing; the only run says the job goes too', () => {
  const tab = { id: 't-3', n: 3, runs: ['a', 'b'] };
  const acts = runActions({ job: job('a'), tab }, { total: 2 });
  assert.deepEqual(acts.map((a) => [a.id, a.label, a.danger]), [['remove-run', 'Remove run…', true]]);
  assert.match(acts[0].hint, /other runs stay/);
  assert.match(runActions({ job: job('a'), tab }, { total: 1 })[0].hint, /only run, so Job 3 goes too/);
  assert.deepEqual(runActions({ job: job('r', { status: 'running', endedAt: null }), tab }, { total: 2 }), []);
  assert.deepEqual(runActions({ job: job('q', { status: 'queued' }), tab }, { total: 2 }), []);
  assert.deepEqual(runActions({ job: job('a'), tab: { ...tab, made: 'm-1' } }), []);
  // (Never a chat card's "move": every run in this list is in the Console already.)
  assert.ok(!acts.some((a) => a.id === 'move'));
  assert.equal(commitRuns.noActionWords, undefined);
});

test('a version\'s runs are grouped by job, the job with the newest run here first, with its runs on other versions counted', () => {
  const SHA = 'aaaaaaa1111';
  const jobs = [
    // Job 3: five runs, two on this version (runs 2 and 5), two on another, one taken out of the queue before it ran.
    job('j3-1', { sha: 'bbbbbbb2222', startedAt: NOW - 9000 }),
    job('j3-2', { startedAt: NOW - 8000 }),
    job('j3-3', { sha: 'bbbbbbb2222', startedAt: NOW - 7000 }),
    job('j3-4', { status: 'stopped', sha: null, startedAt: null }),
    job('j3-5', { startedAt: NOW - 3000, status: 'failed', exitCode: 1 }),
    // Job 4: one run, on this version, newer than any of Job 3's.
    job('j4-1', { startedAt: NOW - 1000 }),
    // Job 5: on this version, oldest.
    job('j5-1', { startedAt: NOW - 20000 }),
  ];
  const tabs = [
    { id: 't3', n: 3, name: 'tests', runs: ['j3-1', 'j3-2', 'j3-3', 'j3-4', 'j3-5'], closed: false },
    { id: 't4', n: 4, runs: ['j4-1'], closed: true },
    { id: 't5', n: 5, runs: ['j5-1'], closed: false },
  ];
  const runs = runsByCommit(jobs, tabs).get(SHA);
  const groups = runsByJob(runs, jobs, SHA);
  assert.deepEqual(groups.map((g) => g.key), ['t4', 't3', 't5']);
  const g3 = groups[1];
  assert.deepEqual(g3.runs.map((r) => [r.job.id, r.n]), [['j3-5', 5], ['j3-2', 2]], 'newest first, numbered as in the Console');
  assert.equal(g3.total, 5);
  assert.equal(g3.elsewhere, 2);
  assert.equal(groups[0].total, 1);
  assert.equal(groups[0].elsewhere, 0);

  const head = jobRow(g3);
  assert.equal(head.name, 'tests');
  assert.equal(head.described, true);
  assert.equal(head.command, 'echo j3-5');
  assert.equal(head.place, 'Job 3 in the Console');
  assert.equal(head.others, '+2 runs on other versions');
  const closed = jobRow(groups[0]);
  assert.equal(closed.name, 'echo j4-1');
  assert.equal(closed.described, false);
  assert.equal(closed.place, 'Job 4 in the Console, closed');
  assert.equal(closed.others, '');
  assert.equal(jobRow({ ...g3, elsewhere: 1 }).others, '+1 run on another version');

  // Each run's own row says which run it is.
  assert.equal(runRow(g3.runs[0], NOW).number, 'Run 5');
  assert.match(runRow(g3.runs[0], NOW).state, /^Failed/);
  assert.equal(runRow({ job: job('x'), tab: null }, NOW).number, 'Run');
});

test('removing a job from a version\'s list says how many runs go in all, and how many of them ran on this version', () => {
  assert.equal(removeJobWords({ n: 3, total: 5, here: 2 }), 'Removes Job 3 and its 5 runs (2 on this version), with their saved output.');
  assert.equal(removeJobWords({ n: 3, total: 3, here: 3 }), 'Removes Job 3 and its 3 runs (all on this version), with their saved output.');
  assert.equal(removeJobWords({ n: 7, total: 1, here: 1 }), 'Removes Job 7 and its only run, with its saved output.');
});

test('removing one run asks first, and says when the job goes with it', () => {
  const some = removeRunWords({ number: 'Run 2', name: 'tests', when: '5 min ago', total: 3, n: 4 });
  assert.equal(some.title, 'Remove this run?');
  assert.equal(some.text, "Run 2 of tests (Job 4), started 5 min ago, and its saved output go for good. This can't be undone. Files it made in the project stay.");
  assert.equal(some.last, "The job's other 2 runs stay.");
  assert.equal(some.button, 'Remove run');
  assert.equal(removeRunWords({ number: 'Run 1', name: 'x', total: 2, n: 4 }).last, "The job's other run stays.");
  const only = removeRunWords({ number: 'Run 1', name: 'tests', total: 1, n: 4 });
  assert.equal(only.last, 'It is the job\'s only run, so Job 4 goes from the Console too.');
  assert.equal(only.button, 'Remove run and job');
});

test('the badge and heading count jobs, and runs too when a job ran more than once here', () => {
  const tab = { id: 't-1', n: 1, runs: ['a', 'b'] };
  const runs = [{ job: job('a'), tab }, { job: job('b'), tab }, { job: job('c'), tab: { id: 't-2', n: 2, runs: ['c'] } }];
  assert.match(runsBadge(runs).title, /^2 jobs ran on this version, 3 runs in all\./);
  assert.equal(runsBadge(runs).label, '▶ 3');
  assert.equal(runsHeading(runs, 'abcdef0123'), '2 jobs ran on version abcdef0, 3 runs in all');
  assert.match(runsBadge([{ job: job('a', { dirty: true }), tab }, { job: job('b'), tab }]).title, /One run also had changes/);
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

test('Remove run… on a Console tab: shown for a finished run with others, never for a running, waiting or only run', () => {
  const jobs = [job('a'), job('b'), job('c', { status: 'running' }), job('d', { status: 'queued', sha: null, startedAt: null })];
  const solo = tabFor(['a'], { n: 3 });
  const tab = tabFor(['a', 'b']);
  const got = consoleRemoveRun(tab, jobs[1], jobs);
  assert.equal(got.total, 2);
  assert.equal(got.run.n, 2);
  assert.equal(got.run.job.id, 'b');
  assert.equal(got.run.tab, tab);
  assert.equal(consoleRemoveRun(solo, jobs[0], jobs), null);
  const busy = tabFor(['a', 'c', 'd'], { id: 't-busy' });
  assert.equal(consoleRemoveRun(busy, jobs[2], jobs), null);
  assert.equal(consoleRemoveRun(busy, jobs[3], jobs), null);
  assert.equal(consoleRemoveRun(null, jobs[0], jobs), null);
});

test('the number the Remove run window names is the one on the run\'s pill (its place in the tab)', () => {
  const jobs = [job('a'), job('b'), job('c')];
  const tab = tabFor(['a', 'b', 'c']);
  for (const [i, j] of jobs.entries()) {
    const { run } = consoleRemoveRun(tab, j, jobs);
    assert.equal(runRow(run).number, `Run ${i + 1}`);
  }
});
