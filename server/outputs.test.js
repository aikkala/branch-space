// Run with: npm test — results kept from a branch's temporary folders (issue #15): what counts as worth keeping,
// moving it out before the folder goes, listing it, moving it into the project or deleting it, and what Claude is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { RUN_FOLDER } from './console.js';
import { dropOutputs, hasOutputs, isThrowaway, keepOutputs, keptOutputs, leftoverFiles, moveIntoProject, outputsDir, outputsPrompt } from './outputs.js';
import { systemPrompt } from './jobs.js';
import { chatSystemPrompt } from './chat.js';
import { keptLine, movedLine } from '../web/src/keptOutputs.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

const write = (file, text = 'x') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A project ignoring runs/ and node_modules/, with a branch `work` checked out in a worktree of its own. */
async function project() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-outputs-'));
  const dir = path.join(tmp, 'project');
  const wt = path.join(tmp, 'worktrees', 'work');
  await git(['init', '-q', '-b', 'main', dir]);
  write(path.join(dir, '.gitignore'), 'runs/\nnode_modules/\n__pycache__/\n*.log\n');
  write(path.join(dir, 'script.py'), 'print(1)\n');
  await git(['add', '-A'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: dir });
  await git(['worktree', 'add', '-q', '-b', 'work', wt], { cwd: dir });
  // What a long run left behind, next to throwaway caches.
  write(path.join(wt, 'runs', 'long', 'report.html'), '<h1>report</h1>');
  write(path.join(wt, 'runs', 'long', 'data.csv'), 'a,b\n1,2\n');
  write(path.join(wt, 'runs', 'long', 'images', 'plot.png'), 'PNG');
  write(path.join(wt, 'runs', '__pycache__', 'x.pyc'), 'cache');
  write(path.join(wt, 'node_modules', 'pkg', 'index.js'), 'cache');
  write(path.join(wt, '__pycache__', 'script.cpython-312.pyc'), 'cache');
  write(path.join(wt, RUN_FOLDER, 'tests.log'), 'console');
  write(path.join(wt, 'console.log'), 'kept: an ignored log');
  write(path.join(wt, 'notes.txt'), 'never added to git');
  return { tmp, dir, wt, data: path.join(tmp, 'data') };
}

test('caches and build output are throwaway; results are not', () => {
  for (const p of ['node_modules/', 'a/node_modules/x.js', '__pycache__/', 'x/__pycache__/y.pyc', '.pytest_cache/', 'm.pyc', 'dist/', `${RUN_FOLDER}/`, '.venv/']) {
    assert.equal(isThrowaway(p), true, p);
  }
  for (const p of ['runs/', 'runs/long/report.html', 'output/data.csv', 'results.json']) assert.equal(isThrowaway(p), false, p);
});

test('leftoverFiles lists what git does not keep, without caches', async () => {
  const { tmp, wt } = await project();
  try {
    assert.deepEqual(await leftoverFiles(wt), ['console.log', 'notes.txt', 'runs/']);
    assert.deepEqual(await leftoverFiles(path.join(tmp, 'missing')), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('keepOutputs moves results to the results folder at the same places, and leaves caches', async () => {
  const { tmp, wt, data } = await project();
  try {
    const dest = outputsDir(data, 'work');
    assert.equal(dest, path.join(data, 'outputs', 'work'));
    const kept = await keepOutputs(wt, dest);
    assert.equal(kept.files, 5);
    assert.deepEqual(kept.paths, ['console.log', 'notes.txt', 'runs']);
    assert.equal(fs.readFileSync(path.join(dest, 'runs', 'long', 'report.html'), 'utf8'), '<h1>report</h1>');
    assert.ok(fs.existsSync(path.join(dest, 'runs', 'long', 'images', 'plot.png')));
    assert.equal(fs.existsSync(path.join(dest, 'runs', '__pycache__')), false, 'a cache inside a kept folder is left out');
    assert.equal(fs.existsSync(path.join(dest, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(dest, RUN_FOLDER)), false);
    assert.equal(fs.existsSync(path.join(wt, 'runs', 'long')), false, 'moved, not copied');
    assert.ok(fs.existsSync(path.join(wt, 'runs', '__pycache__', 'x.pyc')), 'the cache stays behind');

    // A second run writing the same file: the newer one replaces it, the rest stays.
    write(path.join(wt, 'runs', 'long', 'data.csv'), 'newer');
    assert.equal((await keepOutputs(wt, dest)).files, 1);
    assert.equal(fs.readFileSync(path.join(dest, 'runs', 'long', 'data.csv'), 'utf8'), 'newer');
    assert.ok(fs.existsSync(path.join(dest, 'runs', 'long', 'report.html')));

    // Nothing left to keep.
    assert.equal((await keepOutputs(wt, dest)).files, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('kept results are listed, can be moved into the project without replacing files, or deleted', async () => {
  const { tmp, dir, wt, data } = await project();
  try {
    assert.equal(hasOutputs(data, 'work'), false);
    assert.equal(keptOutputs(data, 'work'), null);
    await keepOutputs(wt, outputsDir(data, 'work'));
    assert.equal(hasOutputs(data, 'work'), true);
    const listed = keptOutputs(data, 'work');
    assert.equal(listed.count, 5);
    assert.equal(listed.folder, outputsDir(data, 'work'));
    assert.ok(listed.files.some((f) => f.path === 'runs/long/data.csv' && f.size === 8));
    assert.equal(keptOutputs(data, 'work', { max: 2 }).files.length, 2);
    assert.equal(keptOutputs(data, 'work', { max: 2 }).count, 5);

    // The project's folder has a notes.txt of its own already: that one isn't replaced.
    write(path.join(dir, 'notes.txt'), 'mine');
    const moved = moveIntoProject(data, 'work', dir);
    assert.equal(moved.moved, 4);
    assert.deepEqual(moved.left, ['notes.txt']);
    assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'mine');
    assert.equal(fs.readFileSync(path.join(dir, 'runs', 'long', 'report.html'), 'utf8'), '<h1>report</h1>');
    assert.equal(keptOutputs(data, 'work').count, 1);

    dropOutputs(data, 'work');
    assert.equal(hasOutputs(data, 'work'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("removing a branch open in one of the app's folders keeps its results first", async () => {
  const { tmp, dir, wt, data } = await project();
  try {
    const repo = new Repo(dir);
    await repo.removeBranch('work', { ownWorktrees: path.dirname(wt), beforeRemove: (folder) => keepOutputs(folder, outputsDir(data, 'work')) });
    assert.equal(fs.existsSync(wt), false);
    assert.ok(fs.existsSync(path.join(outputsDir(data, 'work'), 'runs', 'long', 'data.csv')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Claude is told its folder is temporary and where results worth keeping go', () => {
  assert.deepEqual(outputsPrompt(null), []);
  const text = systemPrompt({ branch: 'feature/x', base: 'main', kind: 'task', prompt: 'do it' }, { outputs: '/data/outputs/feature_x' });
  assert.match(text, /This folder is temporary/);
  assert.match(text, /`\/data\/outputs\/feature_x`/);
  assert.doesNotMatch(systemPrompt({ branch: 'feature/x', base: 'main', kind: 'task', prompt: 'do it' }), /This folder is temporary/);
  // The chat's commands on a branch run in a temporary copy too.
  assert.match(chatSystemPrompt({ branch: 'feature/x', defaultBranch: 'main' }), /temporary copy.*results folder/);
});

test("the panel's words for kept results", () => {
  assert.equal(keptLine(null), '');
  assert.equal(keptLine({ count: 1, bytes: 10 }).startsWith('1 file, '), true);
  assert.equal(keptLine({ count: 3, bytes: 2048 }).startsWith('3 files, '), true);
  assert.equal(movedLine({ moved: 2, left: [] }), "Moved 2 files into the project's folder.");
  assert.match(movedLine({ moved: 0, left: ['a'] }), /^1 file stays here/);
  assert.equal(movedLine({}), 'Nothing was moved.');
});

test("when Claude's work finishes, results left in its folder are kept before the folder is removed", async () => {
  const { tmp, dir, wt, data } = await project();
  try {
    const { Jobs } = await import('./jobs.js');
    fs.mkdirSync(data, { recursive: true });
    const repo = new Repo(dir);
    const jobs = new Jobs(repo, data);
    const sha = await repo.resolve('work');
    const job = { id: 'j1', branch: 'work', base: 'main', baseSha: sha, startSha: sha, kind: 'task', prompt: 'Run the long script', worktree: wt, status: 'running', startedAt: Date.now() };
    jobs.jobs.set('work', job);
    await jobs.finish(job, 0, '');
    assert.equal(fs.existsSync(wt), false, 'the folder is gone');
    const kept = keptOutputs(data, 'work');
    assert.ok(kept.files.some((f) => f.path === 'runs/long/report.html'));
    assert.ok(kept.files.some((f) => f.path === 'console.log'));
    assert.equal(job.keptOutputs.files, 4, 'notes.txt was saved on the branch instead (not ignored)');
    assert.deepEqual(job.keptOutputs.paths, ['console.log', 'runs']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the results of a branch called ".." are never the project\'s whole data folder', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outputs-dots-'));
  try {
    fs.writeFileSync(path.join(dataDir, 'tasks.json'), '{}');
    fs.mkdirSync(path.join(dataDir, 'outputs', 'feature_x'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'outputs', 'feature_x', 'result.csv'), 'a,b\n');
    for (const branch of ['..', '.']) {
      assert.equal(path.dirname(outputsDir(dataDir, branch)), path.join(dataDir, 'outputs'), branch);
      assert.equal(hasOutputs(dataDir, branch), false, branch);
      assert.equal(keptOutputs(dataDir, branch), null, branch);
      dropOutputs(dataDir, branch);
    }
    // "Delete" with such a name removed nothing that belongs to anything else.
    assert.ok(fs.existsSync(path.join(dataDir, 'tasks.json')));
    assert.ok(fs.existsSync(path.join(dataDir, 'outputs', 'feature_x', 'result.csv')));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
