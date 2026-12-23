// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { findMerged } from './cleanup.js';
import { Tasks } from './tasks.js';
import {
  Squashes, combinedLanded, combinedMarks, fallbackSquashMessage, isRemoteCopyOf, matchingRecords, mergeMethodFor, plainBranchTitle,
  roundBranches, squashPrompt, writeSquashMessage,
} from './squash.js';

async function commit(cwd, file, text, message = `edit ${file}`) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git(['commit', '-q', '-m', message], { cwd });
}
const sha = async (cwd, ref) => (await git(['rev-parse', ref], { cwd })).stdout.trim();
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `branch-space-${name}-`));

/** main with one commit, and `feature` with three steps of its own (the last with a release note). */
async function setup() {
  const dir = tmp('squash');
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await git(['config', 'user.name', 'Test'], { cwd: dir });
  await git(['config', 'user.email', 'test@example.com'], { cwd: dir });
  await commit(dir, 'a.txt', '1');
  await git(['checkout', '-q', '-b', 'feature'], { cwd: dir });
  await commit(dir, 'f1.txt', '1', 'Add the toggle');
  await commit(dir, 'f2.txt', '1', 'Style the toggle');
  await commit(dir, 'f3.txt', '1', 'Remember the choice\n\nRelease-note: You can switch to a dark look.');
  await git(['checkout', '-q', '--detach'], { cwd: dir }); // nobody has main open: merges build commits directly
  return dir;
}

// ---- the choice of how a branch joins -------------------------------------------------------------------------

test('how a branch joins: the setting for the main line, the per-merge choice over it, never for rounds', () => {
  const base = { defaultBranch: 'main', rounds: new Set(['autopilot/2026-12-09']) };
  // The project's setting decides when nothing was picked for this merge; the default keeps all steps.
  assert.equal(mergeMethodFor({ ...base, source: 'feature/x', target: 'main' }), 'merge');
  assert.equal(mergeMethodFor({ ...base, source: 'feature/x', target: 'main', setting: 'squash' }), 'squash');
  // A choice for this one merge wins over the setting, both ways.
  assert.equal(mergeMethodFor({ ...base, source: 'feature/x', target: 'main', setting: 'squash', choice: 'merge' }), 'merge');
  assert.equal(mergeMethodFor({ ...base, source: 'feature/x', target: 'main', setting: 'merge', choice: 'squash' }), 'squash');
  // Anything unknown means the usual merge.
  assert.equal(mergeMethodFor({ ...base, source: 'feature/x', target: 'main', setting: 'rebase' }), 'merge');
  // A feature joining an autopilot round is combined when the project combines.
  assert.equal(mergeMethodFor({ ...base, source: 'feature/x', target: 'autopilot/2026-12-09', setting: 'squash' }), 'squash');
  // The round itself always lands on the main line with a normal merge, even when asked to combine.
  assert.equal(mergeMethodFor({ ...base, source: 'autopilot/2026-12-09', target: 'main', setting: 'squash', choice: 'squash' }), 'merge');
  // Merges between other branches (trying two together) always keep all steps.
  assert.equal(mergeMethodFor({ ...base, source: 'feature/x', target: 'feature/y', setting: 'squash', choice: 'squash' }), 'merge');
  // The main line going into a branch is catching up, never combined.
  assert.equal(mergeMethodFor({ ...base, source: 'main', target: 'autopilot/2026-12-09', setting: 'squash' }), 'merge');
  assert.equal(mergeMethodFor({ ...base, source: 'origin/autopilot/2026-12-09', target: 'main', setting: 'squash' }), 'merge');
  // Lists work as well as sets.
  assert.equal(mergeMethodFor({ source: 'r', target: 'main', defaultBranch: 'main', rounds: ['r'], setting: 'squash' }), 'merge');
});

test("GitHub's own copy of a line always joins it keeping every step, even when the project combines", () => {
  const base = { defaultBranch: 'main', rounds: new Set(['autopilot/2026-12-09']), setting: 'squash' };
  assert.equal(mergeMethodFor({ ...base, source: 'origin/main', target: 'main' }), 'merge');
  assert.equal(mergeMethodFor({ ...base, source: 'origin/main', target: 'main', choice: 'squash' }), 'merge');
  assert.equal(mergeMethodFor({ ...base, source: 'origin/autopilot/2026-12-09', target: 'autopilot/2026-12-09' }), 'merge');
  assert.equal(mergeMethodFor({ ...base, source: 'upstream/main', target: 'main', remotes: new Set(['origin', 'upstream']) }), 'merge');
  // Only a remote's copy of that same branch: other branches from GitHub, or local names ending in "/main", still combine.
  assert.equal(mergeMethodFor({ ...base, source: 'origin/feature/x', target: 'main' }), 'squash');
  assert.equal(mergeMethodFor({ ...base, source: 'feature/main', target: 'main' }), 'squash');
  assert.equal(mergeMethodFor({ ...base, source: 'upstream/main', target: 'main', remotes: ['origin'] }), 'squash');
  assert.equal(isRemoteCopyOf('origin/main', 'main'), true);
  assert.equal(isRemoteCopyOf('origin/main', 'dev'), false);
});

test('autopilot rounds come from the task list', () => {
  const rounds = roundBranches({ autopilot: { gatherBranch: 'autopilot/b' }, tasks: [{ gatherInto: 'autopilot/a' }, { gatherInto: null }] });
  assert.deepEqual([...rounds].sort(), ['autopilot/a', 'autopilot/b']);
  assert.equal(roundBranches(null).size, 0);
});

test('the project setting is kept in the project and defaults to keeping all steps', async () => {
  const dir = await setup();
  try {
    const repo = new Repo(dir);
    assert.equal(await repo.mergeMethod(), 'merge');
    await repo.setMergeMethod('squash');
    assert.equal(await new Repo(dir).mergeMethod(), 'squash'); // read back afresh
    await repo.setMergeMethod('merge');
    assert.equal(await new Repo(dir).mergeMethod(), 'merge');
    await assert.rejects(repo.setMergeMethod('rebase'), /Keep all commits/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the combined step's message ------------------------------------------------------------------------------

test('the fallback message is one summary: a title from the task or branch, and the steps in short', () => {
  assert.equal(plainBranchTitle('feature/dark-mode_toggle'), 'Dark mode toggle');
  assert.equal(plainBranchTitle('autopilot/2026-12-09'), 'Autopilot 2026 12 09');
  const text = fallbackSquashMessage({ branch: 'feature/dark-mode', subjects: ['Add the toggle\n\nlong body here', 'Style it', 'Style it'] });
  assert.equal(text, 'Dark mode\n\nWhat it did:\n- Add the toggle\n- Style it');
  assert.doesNotMatch(text, /long body/); // not a pile of the old messages
  assert.equal(fallbackSquashMessage({ branch: 'x', title: 'Dark mode for everyone', subjects: ['Only step'] }), 'Dark mode for everyone\n\nOnly step');
  const many = fallbackSquashMessage({ branch: 'x', subjects: Array.from({ length: 12 }, (_, i) => `step ${i}`) });
  assert.match(many, /…and 4 more/);
  assert.match(squashPrompt({ branch: 'b', target: 'main', commits: ['one'] }), /ONE combined commit/);
});

test("Claude's summary is used when it answers; otherwise the fallback, always naming the branch and keeping release notes", async () => {
  const dir = await setup();
  try {
    const repo = new Repo(dir);
    const before = await sha(dir, 'main');
    let asked = null;
    const written = await writeSquashMessage(repo, {
      source: 'feature', target: 'main', before,
      ask: async (prompt) => ((asked = prompt), '{"title": "Dark look you can switch on", "body": "Adds a switch for a dark look and remembers it."}'),
    });
    assert.match(asked, /Add the toggle/);
    assert.equal(written.steps, 3);
    assert.equal(written.message, "Dark look you can switch on\n\nAdds a switch for a dark look and remembers it.\n\nSquashed from branch 'feature' (3 commits).\n\nRelease-note: You can switch to a dark look.");

    const fallback = await writeSquashMessage(repo, { source: 'feature', target: 'main', before, ask: async () => { throw new Error('limit'); } });
    assert.match(fallback.message, /^Feature\n\nWhat it did:\n- Add the toggle\n- Style the toggle\n- Remember the choice\n\nSquashed from branch 'feature' \(3 commits\)\./);
    assert.match(fallback.message, /Release-note: You can switch to a dark look\.$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- combining, and the record of it ---------------------------------------------------------------------------

test('combining makes one new step on the main line, and the record makes the branch count as landed', async () => {
  const dir = await setup();
  const data = tmp('squash-data');
  try {
    const repo = new Repo(dir);
    repo.squashes = new Squashes(data);
    const head = await sha(dir, 'feature');
    const before = await sha(dir, 'main');
    assert.equal(await repo.landedIn('feature', 'refs/heads/main'), false);

    const result = await repo.merge('feature', 'main', { method: 'squash', message: async ({ before: b }) => `One summary (from ${b.slice(0, 7)})` });
    assert.equal(result.status, 'clean');
    assert.equal(result.method, 'squash');
    assert.equal(result.before, before);
    assert.equal(result.head, head);
    // One new step whose only parent is where main was, holding all of the branch's files, with the one message.
    const { stdout: parents } = await git(['log', '-1', '--format=%P', 'main'], { cwd: dir });
    assert.equal(parents.trim(), before);
    const { stdout: msg } = await git(['log', '-1', '--format=%B', 'main'], { cwd: dir });
    assert.equal(msg.trim(), `One summary (from ${before.slice(0, 7)})`);
    const { stdout: files } = await git(['ls-tree', '--name-only', 'main'], { cwd: dir });
    assert.deepEqual(files.trim().split('\n'), ['a.txt', 'f1.txt', 'f2.txt', 'f3.txt']);
    const { stdout: count } = await git(['rev-list', '--count', `${before}..main`], { cwd: dir });
    assert.equal(count.trim(), '1');

    // Git alone doesn't see it as merged ...
    assert.equal(await repo.isAncestor(head, 'main'), false);
    assert.equal((await repo.mergeCheck('main', 'feature')).status, 'clean');
    // ... until the record says which branch went in as which step.
    assert.equal(await repo.landedIn('feature', 'refs/heads/main'), false);
    repo.squashes.add({ branch: 'feature', head, commit: result.after, into: 'main', base: before, steps: 3 });
    assert.equal(await repo.landedIn('feature', 'refs/heads/main'), true);
    // The record is kept in the project's data and read back.
    assert.equal(new Squashes(data).find(result.after).branch, 'feature');

    // New work on the branch since: unfinished again.
    await git(['checkout', '-q', 'feature'], { cwd: dir });
    await commit(dir, 'f4.txt', '1');
    await git(['checkout', '-q', '--detach'], { cwd: dir });
    assert.equal(await repo.landedIn('feature', 'refs/heads/main'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('combining into a branch someone has open moves their folder along', async () => {
  const dir = await setup();
  try {
    await git(['checkout', '-q', 'main'], { cwd: dir });
    const repo = new Repo(dir);
    const result = await repo.merge('feature', 'main', { method: 'squash', message: 'Summary' });
    assert.equal(result.method, 'squash');
    assert.equal(await sha(dir, 'HEAD'), result.after);
    assert.ok(fs.existsSync(path.join(dir, 'f3.txt')));
    const { stdout: status } = await git(['status', '--porcelain'], { cwd: dir });
    assert.equal(status.trim(), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a normal merge still keeps all steps', async () => {
  const dir = await setup();
  try {
    const repo = new Repo(dir);
    const result = await repo.merge('feature', 'main');
    assert.equal(result.method, 'merge');
    assert.equal(await repo.isAncestor(await sha(dir, 'feature'), 'main'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('which branches landed as a combined step: only while unmoved, and only while the step is on the line', async () => {
  const records = [
    { branch: 'a', head: 'a1', commit: 'c1' },
    { branch: 'b', head: 'b1', commit: 'c2' },
    { branch: 'r', head: 'r1', commit: 'c3', also: [{ branch: 'carried', head: 'k1' }] },
  ];
  const onLine = new Set(['c1', 'c3']); // c2 was taken back out
  const contains = async (commit) => onLine.has(commit);
  const branches = [
    { name: 'a', sha: 'a1' }, // unmoved, step on the line
    { name: 'b', sha: 'b1' }, // step not on the line any more
    { name: 'carried', sha: 'k1' }, // carried by a "Resolve with Claude" branch
    { name: 'origin/a', branch: 'a', sha: 'a1' }, // GitHub's copy of it
    { name: 'r', sha: 'r2' }, // moved on since
  ];
  const landed = await combinedLanded(records, branches, 'main-sha', contains);
  assert.deepEqual(Object.keys(landed).sort(), ['a', 'carried', 'origin/a']);
  assert.equal(landed.a.commit, 'c1');
  assert.deepEqual(await combinedLanded(records, branches, null, contains), {});
  assert.deepEqual(matchingRecords(records, 'a', 'zz'), []);
  // The picture marks only the steps it draws.
  assert.deepEqual(combinedMarks(records, [{ sha: 'c1' }, { sha: 'x' }]).map((m) => [m.commit, m.branch]), [['c1', 'a']]);
});

test('the record keeps one entry per step, and forgets a step that was taken back', () => {
  const data = tmp('squash-record');
  try {
    const log = new Squashes(data, { now: () => 5 });
    log.add({ branch: 'a', head: 'h', commit: 'c', into: 'main' });
    log.add({ branch: 'a', head: 'h', commit: 'c', into: 'main', steps: 2 });
    assert.equal(log.list().length, 1);
    assert.equal(log.list()[0].steps, 2);
    assert.equal(log.list()[0].time, 5);
    assert.throws(() => log.add({ branch: 'a', commit: 'c' }), /needs its branch/);
    log.forget('c');
    assert.equal(new Squashes(data).list().length, 0);
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
});

// ---- "is this branch landed" elsewhere --------------------------------------------------------------------------

test('"Clear merged branches" and task starting points count a combined branch as finished', async () => {
  const dir = await setup();
  const data = tmp('squash-data');
  try {
    const repo = new Repo(dir);
    repo.squashes = new Squashes(data);
    const head = await sha(dir, 'feature');
    const result = await repo.merge('feature', 'main', { method: 'squash', message: 'Summary' });

    // Without the record it isn't offered; with it, it is, saying why.
    const repoWithout = new Repo(dir);
    assert.deepEqual((await findMerged(repoWithout, { defaultBranch: 'main' })).local, []);
    repo.squashes.add({ branch: 'feature', head, commit: result.after, into: 'main' });
    assert.deepEqual((await findMerged(repo, { defaultBranch: 'main' })).local, [{ name: 'feature', sha: head, reason: 'combined' }]);

    // A task added on top of the finished branch starts from the main line instead (see Tasks.baseFor).
    const tasks = new Tasks(repo, tmp('squash-tasks'));
    assert.equal(await tasks.containedIn('feature', 'main'), true);
    assert.equal(await new Tasks(repoWithout, tmp('squash-tasks')).containedIn('feature', 'main'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('the project routes: setting, combining on merge, finished in the state, marked in the picture, undone', async () => {
  const dir = await setup();
  const data = tmp('squash-project');
  const savedBin = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = path.join(data, 'no-claude-here'); // Claude can't answer: the plain message is used
  const { openProject } = await import('./project.js');
  const express = (await import('express')).default;
  const project = await openProject(dir, { dataDir: data, syncSeconds: 0, prCheckSeconds: 0, log: { log() {}, error() {} } });
  const app = express();
  app.use(express.json());
  app.use('/', project.router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (url, body) => {
    const res = await fetch(`${base}${url}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return res.json();
  };
  try {
    let state = await call('/state');
    assert.equal(state.mergeMethod, 'merge');
    assert.equal(state.vsDefault.feature.status, 'clean');
    assert.equal((await call('/merge-method', { method: 'squash' })).mergeMethod, 'squash');
    assert.equal((await call('/merge-preview?source=feature&target=main')).method, 'squash');

    const head = await sha(dir, 'feature');
    const merged = await call('/merge', { source: 'feature', target: 'main' });
    assert.equal(merged.status, 'clean');
    assert.equal(merged.method, 'squash');
    const { stdout: msg } = await git(['log', '-1', '--format=%B', 'main'], { cwd: dir });
    assert.match(msg, /^Feature\n\nWhat it did:/);
    assert.match(msg, /Squashed from branch 'feature' \(3 commits\)\./);

    state = await call('/state');
    // Finished everywhere the page asks: the comparison with the main line, and "Clear merged branches".
    assert.deepEqual(state.vsDefault.feature, { status: 'merged', files: [], combined: merged.after });
    assert.deepEqual(state.merged.local.map((b) => [b.name, b.reason]), [['feature', 'combined']]);
    // The step is marked in the picture with the branch's name.
    assert.deepEqual(state.combined.map((m) => [m.commit, m.branch, m.head, m.steps]), [[merged.after, 'feature', head, 3]]);
    // Merging again: nothing would change.
    assert.equal((await call('/merge-preview?source=feature&target=main')).status, 'merged');
    assert.equal((await call('/merge', { source: 'feature', target: 'main' })).status, 'merged');
    // The commit's panel can show the branch's original steps.
    const info = await call(`/combined?sha=${merged.after}`);
    assert.equal(info.branchHere, 'same');
    assert.deepEqual(info.steps.map((s) => s.subject), ['Remember the choice', 'Style the toggle', 'Add the toggle']);

    // Undo takes the step back out and forgets it: unfinished again.
    await call('/merge/undo', { target: 'main', before: merged.before, after: merged.after });
    state = await call('/state');
    assert.equal(state.vsDefault.feature.status, 'clean');
    assert.deepEqual(state.combined, []);

    // Picked "Keep all commits" just for this merge, over the setting.
    const kept = await call('/merge', { source: 'feature', target: 'main', method: 'merge' });
    assert.equal(kept.method, 'merge');
    assert.equal(await project.repo.isAncestor(head, 'main'), true);
  } finally {
    if (savedBin === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = savedBin;
    server.close();
    await project.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});
