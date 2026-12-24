// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyCleanup, cleanableItems, evidenceWasCleaned, exactCleanupSizes, freedBytes, removeTestCopies, measureDataDir, pickCleanup, pickJobOutputs, planView, sizeOf, CLOSED_TAB_MS } from './diskUse.js';
import { Jobs } from './jobs.js';
import { ChatJobs } from './chatJobs.js';
import { ConsoleTabs } from './consoleTabs.js';
import { formatBytes, cleanupSentence, cleanupDetail, sharePercent } from '../web/src/diskUse.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-disk-use-'));
const put = (file, bytes) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x'.repeat(bytes));
};
const log = (slug, t = 1700000000000) => ({ kind: 'log', path: `/data/logs/${slug}-${t}.jsonl`, slug, bytes: 100 });
const ev = (slug) => ({ kind: 'evidence', path: `/data/evidence/${slug}`, slug, bytes: 10 });
const picked = (plan) => plan.remove.map((r) => `${r.kind}:${r.slug}:${r.why}`).sort();

test('Clean up picks the logs and evidence of finished and removed branches', () => {
  const plan = pickCleanup({
    items: [log('feature_done'), ev('feature_done'), log('feature_gone'), ev('feature_gone'), log('feature_open'), ev('feature_open')],
    defaultBranch: 'main',
    branches: [{ name: 'main', finished: false }, { name: 'feature/done', finished: true }, { name: 'feature/open', finished: false }],
  });
  assert.deepEqual(picked(plan), [
    'evidence:feature_done:finished', 'evidence:feature_gone:removed', 'log:feature_done:finished', 'log:feature_gone:removed',
  ]);
  assert.equal(plan.bytes, 220);
  assert.deepEqual(plan.branches.map((b) => [b.name, b.why, b.bytes]), [['feature/done', 'finished', 110], ['feature_gone', 'removed', 110]]);
  const view = planView(plan);
  assert.deepEqual([view.logs, view.evidence, view.finished, view.removed], [2, 2, 1, 1]);
});

test('Clean up keeps the main line, open branches, running jobs and branches Claude waits on', () => {
  const plan = pickCleanup({
    items: [log('main'), log('feature_open'), ev('feature_open'), log('feature_running'), ev('feature_running'), log('feature_asking'), log('feature_chat')],
    defaultBranch: 'main',
    branches: [
      { name: 'main', finished: false },
      { name: 'feature/open', finished: false },
      // Just started: its branch has nothing of its own, but Claude works there.
      { name: 'feature/running', finished: true },
      { name: 'feature/asking', finished: true },
      { name: 'feature/chat', finished: true },
    ],
    inProgress: ['feature/chat'], // e.g. a chat about it is replying
    jobs: [
      { branch: 'feature/running', status: 'running', log: '/data/logs/feature_running-1700000000000.jsonl' },
      { branch: 'feature/asking', status: 'question', log: '/data/logs/feature_asking-1700000000000.jsonl' },
    ],
  });
  assert.deepEqual(plan.remove, []);
  assert.equal(plan.bytes, 0);
});

test('a branch finished here but with newer work on the shared copy is kept', () => {
  const plan = pickCleanup({
    items: [log('feature_x')],
    defaultBranch: 'main',
    branches: [{ name: 'feature/x', finished: true }, { name: 'feature/x', finished: false }],
  });
  assert.deepEqual(plan.remove, []);
});

test("a kept branch's job keeps every log it names, even one under another name", () => {
  const older = '/data/logs/feature_old-1600000000000.jsonl';
  const plan = pickCleanup({
    items: [{ kind: 'log', path: older, slug: 'feature_old', bytes: 5 }, log('feature_old', 1700000000001)],
    defaultBranch: 'main',
    branches: [{ name: 'feature/new', finished: false }],
    jobs: [{ branch: 'feature/new', status: 'done', log: '/data/logs/feature_new-1.jsonl', earlier: [{ log: older }] }],
  });
  assert.deepEqual(plan.remove.map((r) => r.path), ['/data/logs/feature_old-1700000000001.jsonl']);
});

test('the data folder is measured in plain groups, without following links', async () => {
  const dir = tmp();
  try {
    put(path.join(dir, 'logs', 'a-1.jsonl'), 1000);
    put(path.join(dir, 'logs', 'b-2.jsonl'), 500);
    put(path.join(dir, 'evidence', 'a', 'shot.png'), 300);
    put(path.join(dir, 'outputs', 'a', 'result.csv'), 200);
    put(path.join(dir, 'worktrees', 'a', 'src', 'x.js'), 100);
    put(path.join(dir, 'dep-copies', 'lib', 'abc', 'x.rs'), 400);
    put(path.join(dir, 'dep-setups', 'cargo', 'k', 'y'), 300);
    put(path.join(dir, 'jobs.json'), 40);
    put(path.join(dir, 'chat-jobs', 'j.log'), 10);
    const big = path.join(tmp(), 'data');
    put(path.join(big, 'huge.bin'), 50000);
    fs.symlinkSync(big, path.join(dir, 'worktrees', 'a', 'data'));
    put(path.join(dir, 'evidence-checks', 'new-abc', 'x.py'), 70);
    put(path.join(dir, 'tasks.json'), 5);
    const use = await measureDataDir(dir);
    assert.deepEqual(use.groups.map((g) => [g.id, g.bytes]), [['logs', 1500], ['evidence', 300], ['checks', 70], ['outputs', 200], ['made', 0], ['consoleOutput', 10], ['worktrees', 100], ['deps', 700], ['other', 45]]);
    assert.deepEqual(use.groups.map((g) => g.label), ["Claude's work logs", 'Evidence from checks', 'Copies for evidence checks', "Untracked files from Claude's copies", 'Files Claude made for you', 'Console output', 'Working copies', "Other projects' copies and setups", 'Other']);
    assert.equal(use.total, 2925);
    // "Other" says what it holds, and which of its entries take the most room.
    const other = use.groups.at(-1);
    assert.match(other.about, /tasks, chats and the files attached to them, jobs/);
    assert.deepEqual(other.biggest, [{ name: 'jobs.json', bytes: 40 }, { name: 'tasks.json', bytes: 5 }]);
    assert.ok(use.groups.every((g) => g.about));
    assert.equal(await sizeOf(path.join(dir, 'nothing-here')), 0);
    fs.rmSync(path.dirname(big), { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a hard-linked file counts once, in a folder and across the groups of the data folder', async () => {
  const dir = tmp();
  try {
    // Two copies of another project whose node_modules share files through hard links (reuseNodeModules).
    const a = path.join(dir, 'dep-copies', 'lib', 'a', 'node_modules', 'pkg', 'index.js');
    const b = path.join(dir, 'dep-copies', 'lib', 'b', 'node_modules', 'pkg', 'index.js');
    put(a, 1000);
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.linkSync(a, b);
    put(path.join(dir, 'dep-copies', 'lib', 'b', 'own.js'), 10);
    assert.equal(await sizeOf(path.join(dir, 'dep-copies')), 1010);
    // Each copy on its own still shows its whole size.
    assert.equal(await sizeOf(path.join(dir, 'dep-copies', 'lib', 'b')), 1010);
    // A link in another group of the data folder counts in the first group only, and once in the total.
    const w = path.join(dir, 'worktrees', 'x', 'node_modules', 'pkg', 'index.js');
    fs.mkdirSync(path.dirname(w), { recursive: true });
    fs.linkSync(a, w);
    const use = await measureDataDir(dir);
    const bytes = Object.fromEntries(use.groups.map((g) => [g.id, g.bytes]));
    assert.equal(bytes.worktrees, 1000);
    assert.equal(bytes.deps, 10);
    assert.equal(use.total, 1010);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Clean up frees a hard-linked file only when every link to it goes too', async () => {
  const dir = tmp();
  try {
    // Copy b reused a's node_modules (hard links): removing b alone frees only its own file.
    const copies = path.join(dir, 'dep-copies', 'lib');
    const a = path.join(copies, 'a', 'node_modules', 'pkg', 'index.js');
    const b = path.join(copies, 'b', 'node_modules', 'pkg', 'index.js');
    put(a, 1000);
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.linkSync(a, b);
    put(path.join(copies, 'b', 'own.js'), 10);
    const onlyB = await freedBytes([path.join(copies, 'b')]);
    assert.equal(onlyB.get(path.join(copies, 'b')), 10);
    // Both going: the shared file is freed once, counted for the first.
    const both = await freedBytes([path.join(copies, 'a'), path.join(copies, 'b')]);
    assert.equal(both.get(path.join(copies, 'a')), 1000);
    assert.equal(both.get(path.join(copies, 'b')), 10);
    // A file linked twice inside what goes (and nowhere else) still frees its size once.
    const twice = path.join(copies, 'b', 'twice.js');
    put(path.join(copies, 'b', 'one.js'), 50);
    fs.linkSync(path.join(copies, 'b', 'one.js'), twice);
    assert.equal((await freedBytes([path.join(copies, 'b')])).get(path.join(copies, 'b')), 60);
    assert.equal((await freedBytes([path.join(dir, 'missing')])).get(path.join(dir, 'missing')), 0);

    // The plan the page is shown: the idle copy b (a stays, in use) frees 60, not its full 1060.
    const depParts = [{ kind: 'copy', path: path.join(copies, 'b'), bytes: await sizeOf(path.join(copies, 'b')) }];
    assert.equal(depParts[0].bytes, 1060);
    const plan = pickCleanup({ items: [{ kind: 'log', path: path.join(dir, 'logs', 'feature_x-1.jsonl'), slug: 'feature_x', bytes: 999 }], branches: [] });
    put(path.join(dir, 'logs', 'feature_x-1.jsonl'), 30);
    await exactCleanupSizes({ plan, depParts });
    assert.equal(depParts[0].bytes, 60);
    assert.equal(plan.bytes, 30);
    assert.deepEqual(plan.branches.map((x) => [x.name, x.bytes]), [['feature_x', 30]]);
    const view = planView(plan, [], [], depParts);
    assert.equal(view.bytes, 90);
    assert.equal(view.deps.bytes, 60);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Clean up reports what was freed from the sizes worked out together', async () => {
  const home = tmp();
  try {
    const old = path.join(home, 'test-copies', 'old');
    put(path.join(old, 'big.bin'), 500);
    const keep = path.join(home, 'elsewhere.bin');
    fs.linkSync(path.join(old, 'big.bin'), keep);
    put(path.join(old, 'own.txt'), 7);
    const testCopies = [{ path: old, name: 'old', bytes: await sizeOf(old) }];
    await exactCleanupSizes({ testCopies });
    assert.equal(testCopies[0].bytes, 7);
    const done = await removeTestCopies(home, new Map([[old, testCopies[0].bytes]]));
    assert.deepEqual(done, { removed: 1, bytes: 7 });
    assert.ok(fs.existsSync(keep));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('cleaning removes only what was picked, inside the logs and evidence folders, and remembers cleaned evidence', async () => {
  const dir = tmp();
  try {
    put(path.join(dir, 'logs', 'feature_done-1.jsonl'), 30);
    put(path.join(dir, 'logs', 'feature_open-1.jsonl'), 30);
    put(path.join(dir, 'logs', 'notes.txt'), 30); // not a job log: never picked
    put(path.join(dir, 'evidence', 'feature_done', 'shot.png'), 20);
    put(path.join(dir, 'evidence', 'feature_late', 'shot.png'), 20);
    const items = await cleanableItems(dir);
    assert.deepEqual(items.map((i) => `${i.kind}:${i.slug}:${i.bytes}`).sort(),
      ['evidence:feature_done:20', 'evidence:feature_late:20', 'log:feature_done:30', 'log:feature_open:30']);
    const plan = pickCleanup({ items, defaultBranch: 'main', branches: [{ name: 'feature/open', finished: false }] });
    // Something outside the two folders never goes, even if a plan names it.
    plan.remove.push({ kind: 'log', path: path.join(dir, 'jobs.json'), slug: 'x', bytes: 1 });
    put(path.join(dir, 'jobs.json'), 2);
    // Claude started on feature/late meanwhile: left alone.
    const done = await applyCleanup(dir, plan, { stillFree: (slug) => slug !== 'feature_late' });
    assert.equal(done.bytes, 50);
    assert.equal(fs.existsSync(path.join(dir, 'logs', 'feature_done-1.jsonl')), false);
    assert.equal(fs.existsSync(path.join(dir, 'evidence', 'feature_done')), false);
    assert.equal(fs.existsSync(path.join(dir, 'evidence', 'feature_late')), true);
    assert.equal(fs.existsSync(path.join(dir, 'logs', 'feature_open-1.jsonl')), true);
    assert.equal(fs.existsSync(path.join(dir, 'logs', 'notes.txt')), true);
    assert.equal(fs.existsSync(path.join(dir, 'jobs.json')), true);
    assert.equal(evidenceWasCleaned(dir, 'feature/done'), true);
    assert.equal(evidenceWasCleaned(dir, 'feature/late'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Clean up also removes the logs of commands Claude handed over (RUN-AFTER), with their branch's other logs", async () => {
  const dir = tmp();
  try {
    // (Jobs.handOver keeps each handed-over command's full log as logs/<branch>-run-after-<n>-<time>.log.)
    put(path.join(dir, 'logs', 'feature_gone-1.jsonl'), 30);
    put(path.join(dir, 'logs', 'feature_gone-run-after-1-1700000000000.log'), 500);
    put(path.join(dir, 'logs', 'feature_open-run-after-2-1700000000000.log'), 70);
    put(path.join(dir, 'logs', 'feature_kept-run-after-1-1700000000000.log'), 40);
    const items = await cleanableItems(dir);
    assert.deepEqual(items.map((i) => `${i.kind}:${i.slug}:${i.bytes}`).sort(), [
      'log:feature_gone:30', 'log:feature_gone:500', 'log:feature_kept:40', 'log:feature_open:70',
    ]);
    const kept = path.join(dir, 'logs', 'feature_kept-run-after-1-1700000000000.log');
    // (A branch in progress keeps a handed-over command's log its job names, even under another name.)
    const jobs = [{ branch: 'feature/other', status: 'running', log: path.join(dir, 'logs', 'feature_other-1.jsonl'), handOvers: [{ n: 1, kept }] }];
    const plan = pickCleanup({ items, defaultBranch: 'main', branches: [{ name: 'feature/open', finished: false }, { name: 'feature/other', finished: false }], jobs });
    assert.deepEqual(picked(plan), ['log:feature_gone:removed', 'log:feature_gone:removed']);
    assert.equal(plan.bytes, 530, 'what Disk use says Clean up frees includes them');
    await applyCleanup(dir, plan);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'logs')).sort(), ['feature_kept-run-after-1-1700000000000.log', 'feature_open-run-after-2-1700000000000.log']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a past job whose log was cleaned up says so instead of failing', () => {
  const dir = tmp();
  try {
    const gone = path.join(dir, 'logs', 'feature_done-1.jsonl');
    const kept = path.join(dir, 'logs', 'feature_open-1.jsonl');
    put(kept, 0);
    fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify([
      { id: 'a', branch: 'feature/done', status: 'done', log: gone, attempts: [{ log: gone }] },
      { id: 'b', branch: 'feature/open', status: 'done', log: kept },
    ]));
    const jobs = new Jobs({ path: dir }, dir);
    assert.equal(jobs.markLogsCleaned([gone]), 2);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'jobs.json'), 'utf8'));
    assert.equal(saved[0].logCleaned, true);
    assert.equal(saved[0].attempts[0].logCleaned, true);
    assert.equal(saved[1].logCleaned, undefined);
    assert.equal(jobs.console('feature/done').cleaned, true);
    assert.deepEqual(jobs.console('feature/done').steps, []);
    assert.equal(jobs.console('feature/open').cleaned, undefined);
    assert.equal(jobs.buildSession('feature/done').sessionId, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page says sizes and what Clean up frees in plain words', () => {
  assert.equal(formatBytes(0), '0 bytes');
  assert.equal(formatBytes(1), '1 byte');
  assert.equal(formatBytes(1500), '1.5 KB');
  assert.equal(formatBytes(420_000_000), '420 MB');
  assert.equal(formatBytes(1_400_000_000), '1.4 GB');
  const plan = { bytes: 380_000_000, logs: 50, evidence: 30, finished: 30, removed: 12, branches: Array.from({ length: 42 }, (_, i) => ({ name: `b${i}` })) };
  assert.equal(cleanupSentence(plan), 'Free 380 MB: logs and evidence of 42 branches', 'some were removed: not all "finished" (the detail says which)');
  assert.equal(cleanupDetail(plan), '30 already in the main line, 12 removed');
  assert.equal(cleanupSentence({ bytes: 0, branches: [] }), null);
  assert.equal(cleanupSentence({ bytes: 2000, logs: 1, evidence: 0, branches: [{ name: 'x' }] }), 'Free 2 KB: logs of 1 finished branch');
  assert.equal(sharePercent(50, 200), 25);
  assert.equal(sharePercent(5, 0), 0);
});

test('Clean up offers the output of Console jobs whose tab was closed long ago, and only that', async () => {
  const dir = tmp();
  try {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const job = (id, tab) => ({ id, command: 'npm test', status: 'done', startedAt: 1, endedAt: 2, tab });
    fs.writeFileSync(path.join(dir, 'chat-jobs.json'), JSON.stringify({ jobs: [job('old1', 't-old'), job('old2', 't-old'), job('recent', 't-recent'), job('open', 't-open'), { ...job('busy', 't-busy'), status: 'running' }] }));
    const tab = (id, runs, closed, closedAt) => ({ id, n: 1, runs, closed, closedAt, openedAt: 1 });
    fs.writeFileSync(path.join(dir, 'console-tabs.json'), JSON.stringify({ lastN: 5, tabs: [
      tab('t-old', ['old1', 'old2'], true, now - 20 * day), tab('t-recent', ['recent'], true, now - 2 * day),
      tab('t-open', ['open'], false, null), tab('t-busy', ['busy'], true, now - 30 * day),
    ] }));
    for (const id of ['old1', 'old2', 'recent', 'open', 'busy']) put(path.join(dir, 'chat-jobs', `${id}.log`), 100);
    put(path.join(dir, 'chat-jobs', 'text', 'old1.txt'), 40);
    const chatJobs = new ChatJobs(dir);
    const tabs = new ConsoleTabs(dir, chatJobs);
    chatJobs.items.get('busy').status = 'running'; // (a job that ran at load was marked stopped)
    const pick = () => pickJobOutputs({
      tabs: tabs.list(), isRunning: (id) => chatJobs.items.get(id)?.status === 'running',
      filesOf: (id) => [chatJobs.logFile(id), chatJobs.textFile(id)], now,
    });
    const outputs = await pick();
    assert.deepEqual(outputs.map((o) => [o.tab, o.runs, o.bytes]), [['t-old', ['old1', 'old2'], 240]]);
    assert.equal(CLOSED_TAB_MS, 14 * day);
    const view = planView({ bytes: 10, remove: [], branches: [] }, outputs);
    assert.equal(view.bytes, 250);
    assert.deepEqual(view.jobOutputs, { tabs: 1, runs: 2, bytes: 240 });
    assert.equal(cleanupSentence(view), 'Free 250 bytes: the saved output of 2 jobs from 1 Console tab closed long ago');
    // Nothing is removed until the person presses the button (i.e. until the tab is dropped).
    assert.equal(fs.existsSync(path.join(dir, 'chat-jobs', 'old1.log')), true);
    tabs.drop('t-old');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.existsSync(path.join(dir, 'chat-jobs', 'old1.log')), false);
    assert.equal(fs.existsSync(path.join(dir, 'chat-jobs', 'text', 'old1.txt')), false);
    for (const id of ['recent', 'open', 'busy']) assert.equal(fs.existsSync(path.join(dir, 'chat-jobs', `${id}.log`)), true, id);
    assert.deepEqual(await pick(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Clean up offers the results kept from a removed branch\'s runs, never a finished or open branch\'s, shows their size and deletes them', async () => {
  const dir = tmp();
  try {
    put(path.join(dir, 'outputs', 'feature_gone', 'out', 'model.bin'), 400);
    put(path.join(dir, 'outputs', 'feature_gone', 'table.csv'), 100);
    put(path.join(dir, 'outputs', 'feature_done', 'report.pdf'), 70);
    put(path.join(dir, 'outputs', 'feature_open', 'run.log'), 50);
    put(path.join(dir, 'outputs', 'main', 'x.txt'), 5);
    put(path.join(dir, 'logs', 'feature_gone-1.jsonl'), 30);
    const items = await cleanableItems(dir);
    assert.deepEqual(items.filter((i) => i.kind === 'outputs').map((i) => `${i.slug}:${i.bytes}`).sort(),
      ['feature_done:70', 'feature_gone:500', 'feature_open:50', 'main:5']);
    const plan = pickCleanup({
      items,
      defaultBranch: 'main',
      branches: [{ name: 'main', finished: false }, { name: 'feature/done', finished: true }, { name: 'feature/open', finished: false }],
    });
    assert.deepEqual(picked(plan), ['log:feature_gone:removed', 'outputs:feature_gone:removed'],
      'only the removed branch\'s results; a finished branch\'s may still be moved into the project');
    const view = planView(plan);
    assert.deepEqual(view.results, { branches: 1, bytes: 500 });
    assert.equal(view.recordBranches, 1);
    assert.deepEqual(view.branches.map((b) => [b.name, b.bytes, b.results]), [['feature_gone', 530, 500]]);
    assert.equal(cleanupSentence(view), "Free 530 bytes: logs of 1 branch, and the untracked files from Claude's copies of 1 removed branch (500 bytes)");

    // Only results: the sentence names nothing else.
    const onlyResults = planView(pickCleanup({ items: items.filter((i) => i.kind === 'outputs'), defaultBranch: 'main', branches: [{ name: 'feature/done', finished: true }, { name: 'feature/open', finished: false }] }));
    assert.equal(cleanupSentence(onlyResults), "Free 500 bytes: the untracked files from Claude's copies of 1 removed branch (500 bytes)");

    const done = await applyCleanup(dir, plan);
    assert.equal(done.bytes, 530);
    assert.equal(fs.existsSync(path.join(dir, 'outputs', 'feature_gone')), false, 'deleted');
    for (const kept of ['feature_done', 'feature_open', 'main']) assert.equal(fs.existsSync(path.join(dir, 'outputs', kept)), true, kept);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('idle copies and setups of other projects count in the plan and in the sentence', () => {
  const plan = planView({ remove: [], bytes: 0, branches: [] }, [], [], [{ kind: 'copy', bytes: 300 }, { kind: 'setup', bytes: 200 }]);
  assert.deepEqual(plan.deps, { copies: 1, setups: 1, bytes: 500 });
  assert.equal(plan.bytes, 500);
  assert.match(cleanupSentence(plan), /1 copy and 1 setup of other projects nothing runs with now/);
});

test('check copies: listed with sizes and removed by Clean up, but not while a check runs', async () => {
  const { leftoverCheckCopies, removeCheckCopies } = await import('./diskUse.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-du-checks-'));
  fs.mkdirSync(path.join(root, 'new-1'));
  fs.writeFileSync(path.join(root, 'new-1', 'f'), 'x'.repeat(5000));
  let busy = false;
  const checks = {
    leftoverCopies: () => (busy ? [] : fs.readdirSync(root).map((n) => ({ path: path.join(root, n), name: n }))),
    sweep: async () => { let n = 0; for (const c of checks.leftoverCopies()) { fs.rmSync(c.path, { recursive: true }); n += 1; } return n; },
  };
  try {
    busy = true;
    assert.deepEqual(await leftoverCheckCopies(checks), []);
    assert.deepEqual(await removeCheckCopies(checks), { removed: 0, bytes: 0 });
    busy = false;
    const list = await leftoverCheckCopies(checks);
    assert.equal(list.length, 1);
    assert.ok(list[0].bytes >= 5000);
    const r = await removeCheckCopies(checks);
    assert.equal(r.removed, 1);
    assert.ok(r.bytes >= 5000);
    assert.equal(fs.readdirSync(root).length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the Clean up sentence names leftover evidence-check copies', () => {
  const plan = { bytes: 545e6, checkCopies: { count: 12, bytes: 545e6 }, branches: [], logs: 0, evidence: 0 };
  assert.match(cleanupSentence(plan), /12 copies that evidence checks left behind/);
});
