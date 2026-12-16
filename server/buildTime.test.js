// Run with: npm test — where the time goes while Claude builds a task (server/buildTime.js, Jobs in jobs.js, the
// page's web/src/buildTime.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';
import { BuildTimer, buildTimeOverview, commandKey, commandKind, mergeTimes, toolCategory, CATEGORIES } from './buildTime.js';
import { TIME_CATEGORIES, formatTime, formatShare, jobTimeChoices, slowCommandText, timeParts, partsByTime, addTimes } from '../web/src/buildTime.js';

test('commands are grouped by their text: tests, building, installing, the phone tour, clashes, other', () => {
  const cases = {
    'npm test 2>&1 | tee .branch-space-run/tests.log': 'tests',
    'node --test server/buildTime.test.js': 'tests',
    'cd /x && python -m pytest -q': 'tests',
    'cargo test': 'tests',
    'npm install': 'install',
    'npm ci': 'install',
    'pip install -r requirements.txt': 'install',
    'uv sync': 'install',
    'npx vite build': 'build',
    'npm run lint': 'build',
    'node --check server/index.js server/repo.js': 'build',
    'npm run phone-tour -- --out /tmp/x': 'screens',
    'node scripts/screenshot.mjs http://127.0.0.1:4000/ out.png': 'screens',
    'git merge origin/main': 'clashes',
    'git rebase main': 'clashes',
    'git status': 'commands',
    'ls -la': 'commands',
  };
  for (const [command, kind] of Object.entries(cases)) assert.equal(commandKind(command), kind, command);
  assert.equal(toolCategory('Bash', { command: 'npm test' }), 'tests');
  assert.equal(toolCategory('Read', { file_path: 'a.js' }), 'reading');
  assert.equal(toolCategory('Grep', {}), 'reading');
  assert.equal(toolCategory('Edit', {}), 'editing');
  assert.equal(toolCategory('Write', {}), 'editing');
  assert.equal(toolCategory('TodoWrite', {}), null, "Claude's own to-do list counts as thinking");
  assert.equal(toolCategory('Task', {}), null, 'a helper agent: its own tools are counted instead');
});

test('the same command is recognised across tasks, without where it runs or where its output goes', () => {
  assert.equal(commandKey('npm test 2>&1 | tee .branch-space-run/tests.log'), 'npm test');
  assert.equal(commandKey('cd /home/me/work && npx vite build 2>&1 | tail -5'), 'npx vite build');
  assert.equal(commandKey('timeout 600 npm install > /tmp/install.log 2>&1'), 'npm install');
  assert.equal(commandKey('  npm   run lint  '), 'npm run lint');
  assert.equal(commandKey(`node -e "${'x'.repeat(200)}"`).length, 80);
});

/** Feed a BuildTimer a list of [ms since start, event]. */
function run(events, { start = 0, end } = {}) {
  const timer = new BuildTimer(null, start);
  for (const [at, ev] of events) timer.event(ev, at);
  return timer.stop(end ?? events.at(-1)[0]);
}
const use = (id, name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const result = (...ids) => ({ type: 'user', message: { content: ids.map((id) => ({ type: 'tool_result', tool_use_id: id, content: 'ok' })) } });
const said = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

test('a job\'s time goes to what was going on, and adds up to the time it took', () => {
  const time = run([
    [5000, { type: 'system', subtype: 'init' }], // 5 s getting ready
    [8000, said('Looking around')], // 3 s Claude thinking
    [8000, use('r1', 'Read', { file_path: 'a.js' })],
    [9000, result('r1')], // 1 s reading
    [12000, use('e1', 'Edit', { file_path: 'a.js' })], // 3 s thinking
    [12500, result('e1')], // 0.5 s editing
    [13000, use('b1', 'Bash', { command: 'npm install' })],
    [53000, result('b1')], // 40 s installing
    [54000, use('b2', 'Bash', { command: 'npm test 2>&1 | tee .branch-space-run/tests.log' })],
    [74000, result('b2')], // 20 s tests
    [75000, { type: 'system', subtype: 'api_retry', attempt: 1 }], // 1 s thinking, then…
    [85000, said('Back')], // …10 s retrying
    [86000, { type: 'result', result: 'Done' }], // 1 s thinking
  ], { end: 90000 }); // 4 s wrapping up
  assert.deepEqual(time.totals, { setup: 9000, thinking: 9500, reading: 1000, editing: 500, install: 40000, tests: 20000, retry: 10000 });
  assert.equal(time.ms, 90000);
  assert.equal(Object.values(time.totals).reduce((a, b) => a + b, 0), time.ms);
  assert.deepEqual(time.slowest.map((c) => [c.key, c.kind, c.ms]), [['npm install', 'install', 40000], ['npm test', 'tests', 20000]]);
  assert.deepEqual(time.commands, { 'npm install': { n: 1, ms: 40000, kind: 'install' }, 'npm test': { n: 1, ms: 20000, kind: 'tests' } });
  for (const cat of Object.keys(time.totals)) assert.ok(CATEGORIES.includes(cat), cat);
});

test('tools running at the same time share it; only the five slowest commands are kept', () => {
  const both = run([
    [0, { type: 'system', subtype: 'init' }],
    [0, use('a', 'Read', {})],
    [0, use('b', 'Bash', { command: 'npm test' })],
    [10000, result('a', 'b')],
  ]);
  assert.deepEqual(both.totals, { reading: 5000, tests: 5000 });
  assert.equal(both.slowest[0].ms, 10000, 'the command itself still took 10 s');

  const events = [[0, { type: 'system', subtype: 'init' }]];
  let at = 0;
  for (let i = 1; i <= 7; i++) {
    events.push([at, use(`c${i}`, 'Bash', { command: `step ${i}` })]);
    at += i * 1000;
    events.push([at, result(`c${i}`)]);
  }
  const many = run(events);
  assert.deepEqual(many.slowest.map((c) => c.command), ['step 7', 'step 6', 'step 5', 'step 4', 'step 3']);
  assert.equal(Object.keys(many.commands).length, 7);
});

test('carrying on after an answer adds to the same record; attempts together add up', () => {
  const first = run([[1000, { type: 'system', subtype: 'init' }], [3000, said('Q?')]]);
  const timer = new BuildTimer(JSON.parse(JSON.stringify(first)), 100000);
  timer.event({ type: 'system', subtype: 'init' }, 102000);
  const again = timer.stop(104000);
  assert.deepEqual(again.totals, { setup: 3000, thinking: 4000 }, 'the wait for the answer is not counted');
  assert.equal(again.ms, 7000);
  const merged = mergeTimes([first, null, again]);
  assert.equal(merged.ms, 10000);
  assert.deepEqual(merged.totals, { setup: 4000, thinking: 6000 });
});

/** A finished task's history entry with `ms` split as `totals`. */
const entry = (n, totals, commands = {}) => ({
  id: `j${n}`, branch: `feature/t${n}`, title: `Task ${n}`, endedAt: n,
  time: { ms: Object.values(totals).reduce((a, b) => a + b, 0), totals, slowest: [], commands },
});

test('the overview averages the latest tasks, names the longest and finds the commands that are often slow', () => {
  const entries = [
    entry(1, { tests: 60000, thinking: 60000 }, { 'npm install': { n: 1, ms: 40000, kind: 'install' }, 'npm test': { n: 2, ms: 60000, kind: 'tests' } }),
    entry(2, { tests: 30000, thinking: 30000, install: 60000 }, { 'npm install': { n: 1, ms: 60000, kind: 'install' }, 'git status': { n: 9, ms: 900, kind: 'commands' } }),
    entry(3, { thinking: 240000 }, { 'npm install': { n: 2, ms: 20000, kind: 'install' } }),
    { id: 'old', branch: 'feature/old', endedAt: 4 }, // an older task without times: left out
  ];
  const o = buildTimeOverview(entries);
  assert.equal(o.tasks, 3);
  assert.deepEqual(o.totals, { tests: 30000, install: 20000, thinking: 110000 }, 'per category, the average per task');
  assert.equal(o.avgMs, 160000);
  assert.equal(o.medianMs, 120000);
  assert.deepEqual(o.longest.map((t) => [t.title, t.ms]), [['Task 3', 240000], ['Task 2', 120000], ['Task 1', 120000]], 'longest first; the newer of two as long');
  assert.deepEqual(o.slowCommands, [
    { command: 'npm install', kind: 'install', tasks: 3, runs: 4, avgMs: 30000 },
    { command: 'npm test', kind: 'tests', tasks: 1, runs: 2, avgMs: 30000 },
  ], 'quick commands are left out; the most often slow first');
  assert.equal(slowCommandText(o.slowCommands[0], o.tasks), '30 s on average, in 3 of 3 tasks (4 runs)');

  // Only the latest `limit` count; even numbers of tasks take the middle two for the median.
  const twenty = Array.from({ length: 25 }, (_, i) => entry(i + 1, { thinking: (i + 1) * 1000 }));
  const latest = buildTimeOverview(twenty);
  assert.equal(latest.tasks, 20);
  assert.equal(latest.medianMs, 15500, 'tasks 6…25');
  assert.equal(latest.longest[0].title, 'Task 25');
  assert.deepEqual(buildTimeOverview([]), { tasks: 0 });
  assert.deepEqual(buildTimeOverview([{ id: 'old' }]), { tasks: 0 });
});

test('the page names each category plainly, and shows shares that add up', () => {
  assert.deepEqual(TIME_CATEGORIES.map((c) => c.id), CATEGORIES, 'the page knows every category the server counts, in the same order');
  const labels = Object.fromEntries(TIME_CATEGORIES.map((c) => [c.id, c.label]));
  assert.equal(labels.tests, 'Running tests');
  assert.equal(labels.install, 'Installing packages');
  assert.equal(labels.thinking, 'Claude thinking');
  assert.equal(labels.retry, 'Waiting/retrying');
  assert.deepEqual(TIME_CATEGORIES.filter((c) => c.approx).map((c) => c.id), ['thinking'], 'only Claude thinking is marked approximate');
  const parts = timeParts({ thinking: 70000, tests: 20000, setup: 10000, unknown: 0 });
  assert.deepEqual(parts.map((p) => p.id), ['tests', 'thinking', 'setup'], 'in the bar\'s order');
  assert.deepEqual(partsByTime(parts).map((p) => p.id), ['thinking', 'tests', 'setup'], 'the list: biggest first');
  assert.equal(parts.reduce((s, p) => s + p.pct, 0), 100);
  assert.equal(formatTime(40000), '40 s');
  assert.equal(formatTime(200000), '3 min 20 s');
  assert.equal(formatTime(25 * 60000), '25 min');
  assert.equal(formatTime(65 * 60000), '1 h 5 min');
  assert.equal(formatShare(0.4), '<1%');
  assert.equal(formatShare(42.4), '42%');
  assert.deepEqual(timeParts({}), []);
});

test('the branch panel shows nothing while Claude works or for older jobs, and each attempt or all of them', () => {
  const t = (ms) => ({ ms, totals: { thinking: ms }, slowest: [{ command: `c${ms}`, key: `c${ms}`, ms }] });
  assert.deepEqual(jobTimeChoices({ status: 'running', time: t(1000) }), []);
  assert.deepEqual(jobTimeChoices({ status: 'done' }), [], 'an older job without times');
  assert.deepEqual(jobTimeChoices({ status: 'done', time: { ms: 0, totals: {} } }), []);
  assert.deepEqual(jobTimeChoices({ status: 'done', time: t(1000) }).map((c) => [c.id, c.label]), [['all', null]]);
  const job = { status: 'done', attempt: 3, attempts: [{ n: 1, time: t(1000) }, { n: 2 }], time: t(4000) };
  const choices = jobTimeChoices(job);
  assert.deepEqual(choices.map((c) => [c.id, c.label]), [['all', 'All attempts'], ['a1', 'Attempt 1'], ['a3', 'Attempt 3']]);
  assert.equal(choices[0].time.ms, 5000);
  assert.deepEqual(choices[0].time.slowest.map((c) => c.ms), [4000, 1000]);
  assert.equal(addTimes([null]), null);
});

/** A stand-in for the claude CLI that reads a file, runs the tests and finishes, with a pause in each. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  const line = (o) => `printf '%s\\n' '${JSON.stringify(o)}'`;
  fs.writeFileSync(fake, `#!/bin/sh
cat > /dev/null
echo work > work.txt
${line({ type: 'system', subtype: 'init', session_id: 's1' })}
${line(use('r1', 'Read', { file_path: 'README.md' }))}
sleep 0.2
${line(result('r1'))}
${line(use('b1', 'Bash', { command: 'npm test 2>&1 | tee .branch-space-run/tests.log' }))}
sleep 0.6
${line(result('b1'))}
${line({ type: 'result', result: 'All done' })}
`, { mode: 0o755 });
  return fake;
}

test('a job keeps where its time went, and a finished task goes into the project\'s history', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-build-time-'));
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(dir);
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    const dataDir = path.join(dir, 'data');
    const jobs = new Jobs(new Repo(repoDir), dataDir);
    jobs.titleOf = (job) => `Title of ${job.branch}`;
    const done = new Promise((resolve) => {
      jobs.on('job', (job) => job.status !== 'running' && resolve(job));
    });
    await jobs.start({ branch: 'feature/page', base: 'main', prompt: 'Add a page' });
    const job = await done;
    assert.equal(job.status, 'done');
    assert.ok(job.time.totals.tests >= 500, `tests: ${job.time.totals.tests}`);
    assert.ok(job.time.totals.reading >= 150, `reading: ${job.time.totals.reading}`);
    assert.ok(job.time.totals.setup > 0, 'getting ready and wrapping up');
    assert.equal(Object.values(job.time.totals).reduce((a, b) => a + b, 0), job.time.ms);
    assert.ok(Math.abs(job.time.ms - (job.endedAt - job.startedAt)) < 50, 'the categories add up to how long it took');
    assert.equal(job.time.slowest[0].key, 'npm test');
    assert.equal(job.timer, undefined, 'the timer only lives while Claude works');

    // Saved with the job (without the timer), and in the history the overview reads.
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'jobs.json'), 'utf8'))[0];
    assert.deepEqual(saved.time, job.time);
    assert.equal('timer' in saved, false);
    const history = new Jobs(new Repo(repoDir), dataDir).timeHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0].title, 'Title of feature/page');
    assert.equal(history[0].branch, 'feature/page');
    assert.equal(history[0].time.ms, job.time.ms);
    const o = buildTimeOverview(history);
    assert.equal(o.tasks, 1);
    assert.equal(o.longest[0].title, 'Title of feature/page');
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the project route works the overview out on the server, from the saved history', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-build-time-route-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const { openProject } = await import('./project.js');
  const { default: express } = await import('express');
  const http = await import('node:http');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    fs.mkdirSync(app, { recursive: true });
    await git(['init', '-q', '-b', 'main'], { cwd: app });
    fs.writeFileSync(path.join(app, 'a.txt'), 'a\n');
    await git(['add', '-A'], { cwd: app });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'start'], { cwd: app });
    const dataDir = path.join(dir, 'data');
    project = await openProject(app, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0 });
    const web = express();
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const get = async () => (await fetch(`http://127.0.0.1:${server.address().port}/api/build-time`)).json();

    assert.deepEqual(await get(), { tasks: 0 }, 'nothing yet');
    fs.writeFileSync(path.join(dataDir, 'build-times.json'), JSON.stringify([
      entry(1, { tests: 60000, thinking: 60000 }, { 'npm test': { n: 1, ms: 60000, kind: 'tests' } }),
      entry(2, { thinking: 30000 }),
    ]));
    const o = await get();
    assert.equal(o.tasks, 2);
    assert.deepEqual(o.totals, { tests: 30000, thinking: 45000 });
    assert.equal(o.medianMs, 75000);
    assert.deepEqual(o.slowCommands.map((c) => [c.command, c.tasks]), [['npm test', 1]]);
    assert.equal(o.longest[0].title, 'Task 1');
  } finally {
    server?.close();
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
