// Run with: npm test
// Autopilot started for only some of the tasks: it builds those (and what they build on) and leaves the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Tasks, startable, autopilotScope } from './tasks.js';
import { autopilotScope as pageScope } from '../web/src/autopilotScope.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-pick-'));
const quiet = { error() {}, log() {} };

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  return repoDir;
}

/**
 * A stand-in for `claude` that keeps the planning request in `stdin.txt` (and counts its runs in `calls.txt`), then
 * answers with `reply`, whatever it was asked.
 */
function fakeClaude(dir, reply) {
  const fake = path.join(dir, 'fake-claude.js');
  fs.writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require('fs');
fs.writeFileSync(${JSON.stringify(path.join(dir, 'stdin.txt'))}, fs.readFileSync(0, 'utf8'));
fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls.txt'))}, 'x\\n');
console.log(JSON.stringify({ type: 'result', result: ${JSON.stringify(JSON.stringify(reply))} }));
`,
    { mode: 0o755 },
  );
  return fake;
}

function setup(dir) {
  const list = new Tasks(null, dir);
  const started = [];
  const opts = {
    startJob: async (job) => started.push(job),
    taken: async () => ['main', ...started.map((j) => j.branch)],
    log: quiet,
  };
  return { list, started, opts };
}

test('the picked tasks and everything they build on are in scope; no pick means all', () => {
  const tasks = [{ id: '1' }, { id: '2', dependsOn: '1' }, { id: '3', dependsOn: '2' }, { id: '4' }];
  assert.equal(autopilotScope(tasks, null), null);
  assert.deepEqual([...autopilotScope(tasks, ['3'])].sort(), ['1', '2', '3']);
  assert.deepEqual([...autopilotScope(tasks, ['4'])], ['4']);
  // The page's copy shows the same.
  assert.deepEqual([...pageScope(tasks, ['3'])].sort(), ['1', '2', '3']);
  assert.equal(pageScope(tasks, undefined), null);
});

test('startable leaves out tasks autopilot was not given', () => {
  const tasks = [
    { id: '1', status: 'waiting', touches: ['a.js'] },
    { id: '2', status: 'waiting', touches: ['b.js'] },
    { id: '3', status: 'waiting', touches: ['c.js'] },
  ];
  assert.deepEqual(startable(tasks, 3).map((t) => t.id), ['1', '2', '3']);
  assert.deepEqual(startable(tasks, 3, ['2']).map((t) => t.id), ['2']);
});

test('autopilot builds only the picked tasks, then stops and says so', async () => {
  const dir = tmp();
  try {
    const { list, started, opts } = setup(dir);
    list.add({ prompt: 'Add login', base: 'main' });
    const b = list.add({ prompt: 'Add search', base: 'main' });
    list.add({ prompt: 'Add export', base: 'main' });

    list.setAutopilot({ on: true, maxParallel: 3, only: [b.id] });
    assert.deepEqual(list.autopilot.only, [b.id]);
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.branch), ['feature/add-search'], 'only the picked task starts');

    list.jobEnded({ branch: 'feature/add-search', status: 'done' });
    await list.tick(opts);
    assert.equal(started.length, 1, 'the other tasks are left waiting');
    assert.equal(list.autopilot.on, false);
    assert.match(list.autopilot.note, /The tasks you picked for autopilot are done/);
    assert.equal(list.autopilot.only, null);
    assert.equal(list.tasks.filter((t) => t.status === 'waiting').length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a picked task that builds on another one brings that one along', async () => {
  const dir = tmp();
  try {
    const { list, started, opts } = setup(dir);
    const a = list.add({ prompt: 'Add login', base: 'main' });
    const b = list.add({ prompt: 'Add logout', base: 'main' });
    list.add({ prompt: 'Add export', base: 'main' });
    b.dependsOn = a.id;

    list.setAutopilot({ on: true, maxParallel: 3, only: [b.id] });
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.branch), ['feature/add-login']);
    list.jobEnded({ branch: 'feature/add-login', status: 'done' });
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.branch), ['feature/add-login', 'feature/add-logout']);
    list.jobEnded({ branch: 'feature/add-logout', status: 'done' });
    await list.tick(opts);
    assert.equal(started.length, 2, 'export was not picked');
    assert.equal(list.autopilot.on, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tasks added while autopilot builds picked tasks are left alone; with "all" they are built', async () => {
  const dir = tmp();
  try {
    const { list, started, opts } = setup(dir);
    const a = list.add({ prompt: 'Add login', base: 'main' });
    list.setAutopilot({ on: true, maxParallel: 3, only: [a.id] });
    // Each changes files of its own, so autopilot may run them side by side.
    a.touches = ['login.js'];
    list.add({ prompt: 'Add export', base: 'main' }).touches = ['export.js'];
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.branch), ['feature/add-login']);

    // Switched on for all tasks: picking is forgotten and new tasks are built too.
    list.setAutopilot({ on: false });
    list.setAutopilot({ on: true, maxParallel: 3 });
    assert.equal(list.autopilot.only, null);
    list.add({ prompt: 'Add import', base: 'main' }).touches = ['import.js'];
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.branch).sort(), ['feature/add-export', 'feature/add-import', 'feature/add-login']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('picking nothing (or only unknown tasks) is refused', () => {
  const dir = tmp();
  try {
    const { list } = setup(dir);
    list.add({ prompt: 'Add login', base: 'main' });
    assert.throws(() => list.setAutopilot({ on: true, only: [] }), /Pick at least one task/);
    assert.throws(() => list.setAutopilot({ on: true, only: ['99'] }), /Pick at least one task/);
    assert.equal(list.autopilot.on, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a removed picked task drops out of the pick, and combining keeps the pick', () => {
  const dir = tmp();
  try {
    const { list } = setup(dir);
    const a = list.add({ prompt: 'Add login', base: 'main' });
    const b = list.add({ prompt: 'Add logout', base: 'main' });
    const c = list.add({ prompt: 'Add export', base: 'main' });
    list.setAutopilot({ on: true, only: [b.id, c.id] });
    list.remove(c.id);
    assert.deepEqual(list.autopilot.only, [b.id]);

    // Claude suggests doing login and logout as one; the combined task takes login's place and stays picked.
    list.plan.merges = [{ key: 'm1', ids: [a.id, b.id], title: 'Login and logout', prompt: 'Add login and logout' }];
    for (const t of [a, b]) t.mergeProposal = 'm1';
    const keep = list.acceptMerge('m1');
    assert.equal(keep.id, a.id);
    assert.deepEqual(list.autopilot.only, [a.id]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Planning while autopilot works on picked tasks: only those are planned; the rest of the list is left alone.
const PLAN_CONTEXT = async () => ({ defaultBranch: 'main', branches: ['main'] });

test('autopilot on picked tasks plans only those: the prompt, the order, the models and the merges', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    // Claude names every task, even the ones it was told are not part of this run.
    const fake = fakeClaude(dir, {
      summary: 'Logout first.',
      order: [
        { id: '3', why: 'Not mine', model: 'fable', effort: 'max' },
        { id: '2', why: 'Small', model: 'haiku', effort: 'low' },
        { id: '1', why: 'Then login', after: '2', model: 'opus', effort: 'high' },
        { id: '4', why: 'Not mine either', model: 'fable' },
      ],
      merge: [
        { ids: ['1', '3'], title: 'Login and export', prompt: 'Both' },
        { ids: ['1', '2'], title: 'Login and logout', prompt: 'Add login and logout', why: 'Same screen' },
      ],
    });
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'), { bin: fake, askModel: async () => { throw new Error('not asked'); } });
    const a = list.add({ prompt: 'Add login', base: 'main' });
    const b = list.add({ prompt: 'Add logout', base: 'main' });
    const c = list.add({ prompt: 'Add export\nas CSV for the reports page', base: 'main' });
    const d = list.add({ prompt: 'Add import', base: 'main' });
    c.model = { model: 'sonnet', effort: '', by: 'plan', why: 'earlier plan' };
    // An earlier suggestion to combine two unpicked tasks stays.
    list.plan.merges = [{ key: 'old', ids: [c.id, d.id], title: 'Export and import', prompt: 'Both', why: null }];
    c.mergeProposal = 'old';
    d.mergeProposal = 'old';

    const started = [];
    const opts = { startJob: async (job) => started.push(job), taken: async () => ['main'], planContext: PLAN_CONTEXT, log: quiet };
    list.setAutopilot({ on: true, gather: false, only: [a.id, b.id] });
    assert.equal(list.needsPlan(), true);
    const planned = new Promise((resolve) => list.once('planned', resolve));
    await list.tick(opts);
    assert.equal(list.plan.status, 'thinking');
    assert.deepEqual(list.plan.plannedIds, [a.id, b.id], 'only the picked tasks are planned');
    await planned;
    assert.equal(list.plan.status, 'done', list.plan.error);

    // The prompt: the picked tasks to plan, the others only by title (and a line), not to be ordered.
    const asked = fs.readFileSync(path.join(dir, 'stdin.txt'), 'utf8');
    assert.match(asked, /^\[1\] Add login$/m);
    assert.match(asked, /^\[2\] Add logout$/m);
    assert.doesNotMatch(asked, /^\[3\]/m);
    assert.doesNotMatch(asked, /^\[4\]/m);
    assert.match(asked, /Other waiting tasks, not part of this run: don't order, merge or pick models for these/);
    assert.match(asked, /^- Add export: as CSV for the reports page$/m);
    assert.match(asked, /^- Add import$/m);

    // Ids outside the scope in Claude's answer are ignored.
    assert.deepEqual(list.plan.plannedIds, [a.id, b.id]);
    assert.equal(list.plan.picked, 2);
    assert.deepEqual(list.tasks.map((t) => t.id), [b.id, a.id, c.id, d.id], 'picked tasks in the planned order, the others after in their old order');
    assert.equal(a.dependsOn, b.id);
    assert.equal(b.model.model, 'haiku');
    assert.equal(a.model.model, 'opus');
    assert.deepEqual(c.model, { model: 'sonnet', effort: '', by: 'plan', why: 'earlier plan' }, 'an unpicked task keeps its model');
    assert.equal(d.model, undefined, 'an unpicked task gets no model');
    assert.equal(c.why, null);
    assert.equal(d.why, null);
    assert.deepEqual(list.plan.merges.map((m) => m.ids), [[c.id, d.id], [b.id, a.id]], 'the earlier suggestion stays; none mixes in an unpicked task');
    assert.equal(c.mergeProposal, 'old');

    // Planned already: no new plan, and nothing starts while the person decides on combining login and logout.
    assert.equal(list.needsPlan(), false);
    await list.tick(opts);
    assert.equal(started.length, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'calls.txt'), 'utf8').trim().split('\n').length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('applying a plan of picked tasks ignores any other task it names', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'A', base: 'main' });
    const b = list.add({ prompt: 'B', base: 'main' });
    const c = list.add({ prompt: 'C', base: 'main' });
    list.applyPlan({
      summary: 'x',
      order: [{ id: c.id, why: 'no', model: { model: 'fable', effort: '', by: 'plan' } }, { id: b.id, why: 'yes' }, { id: a.id, why: 'yes' }],
      merges: [{ ids: [a.id, c.id], title: 'AC', prompt: 'AC' }, { ids: [a.id, b.id], title: 'AB', prompt: 'AB' }],
    }, { ids: [a.id, b.id] });
    assert.deepEqual(list.tasks.map((t) => t.id), [b.id, a.id, c.id]);
    assert.equal(c.model, undefined);
    assert.equal(c.why ?? null, null);
    assert.deepEqual(list.plan.merges.map((m) => m.ids), [[b.id, a.id]]);
    assert.equal(c.mergeProposal, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one picked task gets its model picked before autopilot starts it', async () => {
  const dir = tmp();
  try {
    let answer;
    const asked = [];
    // No `claude` to run: a full plan would fail.
    const list = new Tasks(null, dir, { bin: path.join(dir, 'no-claude'), askModel: (prompt) => { asked.push(prompt); return new Promise((r) => { answer = r; }); } });
    const a = list.add({ prompt: 'Fix a typo on the start page', base: 'main' });
    const b = list.add({ prompt: 'Add export', base: 'main' });
    const started = [];
    const errors = [];
    const opts = { startJob: async (job) => started.push(job), taken: async () => ['main'], planContext: PLAN_CONTEXT, log: { error: (m) => errors.push(m), log() {} } };
    list.setAutopilot({ on: true, gather: false, only: [a.id] });
    assert.equal(list.needsPlan(), true);
    const ticking = list.tick(opts);
    await new Promise((r) => setImmediate(r));
    assert.equal(list.get(a.id).modelAsk.status, 'thinking');
    assert.equal(started.length, 0, 'not started before Claude picked its model');
    assert.equal(asked.length, 1);
    assert.match(asked[0], /Fix a typo on the start page/);
    assert.doesNotMatch(asked[0], /Add export/);
    answer('{"model":"haiku","effort":"low","modelWhy":"small text fix"}');
    await ticking;
    assert.deepEqual(started.map((j) => j.prompt), ['Fix a typo on the start page']);
    assert.equal(list.get(a.id).model.model, 'haiku');
    assert.equal(list.get(b.id).model, undefined, 'the unpicked task gets no model');
    assert.deepEqual(list.plan.plannedIds, [a.id]);
    assert.equal(list.plan.status, 'idle', 'no full plan');
    assert.deepEqual(errors, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one picked task starts without a model when Claude may not choose models, or it has its own', async () => {
  for (const variant of ['off', 'own']) {
    const dir = tmp();
    try {
      const list = new Tasks(null, dir, {
        bin: path.join(dir, 'no-claude'),
        planModels: () => ({ suggest: variant !== 'off' }),
        askModel: async () => { throw new Error('should not ask'); },
      });
      const a = list.add({ prompt: 'Fix a typo', base: 'main', ...(variant === 'own' ? { model: { model: 'opus', effort: 'high', by: 'person' } } : {}) });
      list.add({ prompt: 'Add export', base: 'main' });
      const started = [];
      const errors = [];
      list.setAutopilot({ on: true, gather: false, only: [a.id] });
      assert.equal(list.needsPlan(), false, variant);
      await list.tick({ startJob: async (job) => started.push(job), taken: async () => ['main'], planContext: PLAN_CONTEXT, log: { error: (m) => errors.push(m), log() {} } });
      assert.equal(started.length, 1, variant);
      assert.equal(list.get(a.id).modelAsk, undefined, variant);
      assert.equal(list.plan.status, 'idle', variant);
      assert.deepEqual(errors, [], variant);
      // Called directly with the scope, it doesn't throw either.
      const b = list.add({ prompt: 'Another', base: 'main' });
      await list.startPlan({ defaultBranch: 'main' }, { scope: new Set([b.id]) });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('planning by hand still plans the whole list, even while autopilot works on picked tasks', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const fake = fakeClaude(dir, { summary: 'All.', order: [{ id: '3' }, { id: '2' }, { id: '1', model: 'haiku' }] });
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    const a = list.add({ prompt: 'A', base: 'main' });
    list.add({ prompt: 'B', base: 'main' });
    list.add({ prompt: 'C', base: 'main' });
    list.setAutopilot({ on: true, gather: false, only: [a.id] });
    const planned = new Promise((resolve) => list.once('planned', resolve));
    await list.startPlan({ defaultBranch: 'main', branches: ['main'] });
    await planned;
    assert.equal(list.plan.status, 'done', list.plan.error);
    const asked = fs.readFileSync(path.join(dir, 'stdin.txt'), 'utf8');
    for (const id of ['1', '2', '3']) assert.match(asked, new RegExp(`^\\[${id}\\]`, 'm'));
    assert.doesNotMatch(asked, /Other waiting tasks/);
    assert.deepEqual(list.plan.plannedIds, ['1', '2', '3']);
    assert.equal(list.plan.picked, null);
    assert.deepEqual(list.tasks.map((t) => t.id), ['3', '2', '1']);
    assert.equal(a.model.model, 'haiku');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
