// Run with: npm test
// The review view of a branch that has already been merged into the main line: it is compared with the main line
// just before the branch went in (the first parent of the merge that brought it in), so it shows what it brought.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { Repo } from './repo.js';
import { mergeInto, baseBeforeMerge } from './review.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const write = (dir, files) => {
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  }
};

/**
 * A project whose main line took in:
 * - `autopilot/2026-12-01`, which bundles two task branches (each merged into it), merged with a merge commit after
 *   the main line had moved on;
 * - `feature/twice`, merged, worked on more and merged again;
 * - `feature/ff`, moved straight onto the main line (no merge of its own).
 * `feature/open` is not merged.
 */
async function makeProject(app) {
  fs.mkdirSync(app, { recursive: true });
  const g = (args) => git(args, { cwd: app });
  const commit = async (files, msg) => {
    write(app, files);
    await g(['add', '-A']);
    await g([...ID, 'commit', '-q', '-m', msg]);
  };
  const sha = async (ref) => (await g(['rev-parse', ref])).stdout.trim();
  await g(['init', '-q', '-b', 'main']);
  await commit({ 'src/start.js': 'export const start = 1;\n', 'package.json': '{"type":"module"}\n' }, 'start');

  // Autopilot: two tasks, each on its own branch, merged into the autopilot branch.
  await g(['checkout', '-q', '-b', 'autopilot/2026-12-01']);
  await g(['checkout', '-q', '-b', 'task/one']);
  await commit({ 'src/one.js': 'export function one() {\n  return 1;\n}\n' }, 'task one');
  await g(['checkout', '-q', 'autopilot/2026-12-01']);
  await g([...ID, 'merge', '-q', '--no-ff', '-m', 'Merge task/one', 'task/one']);
  await g(['checkout', '-q', '-b', 'task/two']);
  await commit({ 'src/two.js': 'export function two() {\n  return 2;\n}\n' }, 'task two');
  await g(['checkout', '-q', 'autopilot/2026-12-01']);
  await g([...ID, 'merge', '-q', '--no-ff', '-m', 'Merge task/two', 'task/two']);

  // The main line moves on, then takes the autopilot branch in.
  await g(['checkout', '-q', 'main']);
  await commit({ 'src/other.js': 'export const other = 0;\n' }, 'other work on main');
  const beforeAutopilot = await sha('main');
  await g([...ID, 'merge', '-q', '--no-ff', '-m', 'Merge autopilot', 'autopilot/2026-12-01']);
  const autopilotMerge = await sha('main');

  // A branch merged twice: the second merge brings in its newest work.
  await g(['checkout', '-q', '-b', 'feature/twice']);
  await commit({ 'src/twice.js': 'export const first = 1;\n' }, 'first round');
  await g(['checkout', '-q', 'main']);
  await g([...ID, 'merge', '-q', '--no-ff', '-m', 'Merge twice (1)', 'feature/twice']);
  await commit({ 'src/later.js': 'export const later = 1;\n' }, 'more on main');
  await g(['checkout', '-q', 'feature/twice']);
  await commit({ 'src/twice2.js': 'export function second() {\n  return 2;\n}\n' }, 'second round');
  await g(['checkout', '-q', 'main']);
  const beforeSecond = await sha('main');
  await g([...ID, 'merge', '-q', '--no-ff', '-m', 'Merge twice (2)', 'feature/twice']);
  const secondMerge = await sha('main');

  // A branch moved straight onto the main line (fast-forward).
  await g(['checkout', '-q', '-b', 'feature/ff']);
  await commit({ 'src/ff.js': 'export const ff = 1;\n' }, 'ff work');
  await g(['checkout', '-q', 'main']);
  await g(['merge', '-q', '--ff-only', 'feature/ff']);

  // A branch not merged yet.
  await g(['checkout', '-q', '-b', 'feature/open']);
  await commit({ 'src/open.js': 'export function open() {\n  return 0;\n}\n' }, 'open work');
  await g(['checkout', '-q', 'main']);
  await commit({ 'src/after.js': 'export const after = 1;\n' }, 'after everything');
  return { beforeAutopilot, autopilotMerge, beforeSecond, secondMerge };
}

test('finds the merge on the main line that brought a branch in, and the main line just before it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-merged-'));
  try {
    const app = path.join(dir, 'app');
    const shas = await makeProject(app);
    const repo = new Repo(app);

    // An autopilot branch bundling several tasks.
    assert.deepEqual(await mergeInto(repo, 'main', 'autopilot/2026-12-01'),
      { merged: true, merge: shas.autopilotMerge, before: shas.beforeAutopilot });
    // A task branch merged into the autopilot branch: the main line's merge is the autopilot one.
    assert.deepEqual(await mergeInto(repo, 'main', 'task/one'),
      { merged: true, merge: shas.autopilotMerge, before: shas.beforeAutopilot });
    // Merged twice: the latest merge.
    assert.deepEqual(await mergeInto(repo, 'main', 'feature/twice'),
      { merged: true, merge: shas.secondMerge, before: shas.beforeSecond });
    // Moved straight onto the main line: no merge to compare with.
    assert.deepEqual(await mergeInto(repo, 'main', 'feature/ff'), { merged: true, merge: null, before: null });
    // Pointing at the main line's newest commit: nothing of its own.
    assert.deepEqual(await mergeInto(repo, 'main', 'main'), { merged: true, merge: null, before: null });
    // Not merged.
    assert.deepEqual(await mergeInto(repo, 'main', 'feature/open'), { merged: false });

    // An accepted PR's base (the PR review view) follows the same rule.
    assert.equal(await baseBeforeMerge(repo, 'main', 'autopilot/2026-12-01'), shas.beforeAutopilot);
    assert.equal(await baseBeforeMerge(repo, 'main', 'feature/open'), 'main');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the review view of a merged branch shows what it brought in; one with no merge is greyed out with a reason', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-merged-routes-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const { openProject } = await import('./project.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    await makeProject(app);
    const dataDir = path.join(dir, 'data');
    project = await openProject(app, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0 });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const call = async (url) => {
      const res = await fetch(`${base}${url}`);
      return { status: res.status, data: await res.json() };
    };
    const files = (view) => [...view.design.files.map((f) => f.path), ...view.design.others.map((o) => o.path)].sort();

    // The merged autopilot branch: both tasks' work, none of the main line's own.
    let r = await call('/review-view?branch=autopilot%2F2026-12-01');
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.comparedTo, 'main just before it went in');
    assert.deepEqual(files(r.data), ['src/one.js', 'src/two.js']);
    assert.deepEqual(r.data.asked.commits.slice().sort(), ['Merge task/one', 'Merge task/two', 'task one', 'task two']);

    // A task branch from it, merged through the autopilot branch: its own work.
    r = await call('/review-view?branch=task%2Fone');
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual(files(r.data), ['src/one.js']);

    // Merged twice: what the latest merge brought in.
    r = await call('/review-view?branch=feature%2Ftwice');
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual(files(r.data), ['src/twice2.js']);

    // The side panel's list of changes and Code Space's comparison use the same base.
    r = await call('/details?branch=autopilot%2F2026-12-01');
    assert.equal(r.data.comparedTo, 'main just before it went in');
    assert.equal(r.data.unreviewable, null);
    assert.equal(r.data.commits.length, 4);
    r = await call('/codespace?ref=autopilot%2F2026-12-01&compare=1');
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.compare.base, 'main just before it went in');

    // Moved straight onto the main line: the side panel greys the button out and says why; the view says so too.
    r = await call('/details?branch=feature%2Fff');
    assert.match(r.data.unreviewable, /already in main/);
    r = await call('/review-view?branch=feature%2Fff');
    assert.equal(r.status >= 400, true);
    assert.match(r.data.error, /already in main/);

    // Not merged: compared with the main line as it is now, as before.
    r = await call('/review-view?branch=feature%2Fopen');
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.comparedTo, 'main');
    assert.deepEqual(files(r.data), ['src/open.js']);
    r = await call('/details?branch=feature%2Fopen');
    assert.equal(r.data.comparedTo, 'main');
    assert.equal(r.data.unreviewable, null);
  } finally {
    server?.close();
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
