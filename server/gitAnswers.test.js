// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { ANSWERS_FILE, GitAnswers } from './gitAnswers.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

/**
 * main with: `clean` (own work that merges cleanly), `clash` (changes main's file differently), `marked` (a file with
 * leftover conflict marks), `gather` (took in `feature` with a merge commit), `feature` and `fresh` (exactly at main).
 */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-answers-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  await git(['init', '-q', '-b', 'main'], { cwd: work });
  await commit(work, 'a.txt', '1');
  await git(['branch', 'fresh'], { cwd: work });
  await git(['checkout', '-q', '-b', 'clean'], { cwd: work });
  await commit(work, 'c.txt', '1');
  await commit(work, 'c.txt', '2');
  await git(['checkout', '-q', '-b', 'clash', 'main'], { cwd: work });
  await commit(work, 'a.txt', 'clash');
  await git(['checkout', '-q', '-b', 'marked', 'main'], { cwd: work });
  await commit(work, 'm.txt', '<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n');
  await git(['checkout', '-q', '-b', 'gather', 'main'], { cwd: work });
  await commit(work, 'g.txt', '1');
  await git(['checkout', '-q', '-b', 'feature', 'main'], { cwd: work });
  await commit(work, 'f.txt', '1');
  await git(['checkout', '-q', 'gather'], { cwd: work });
  await git([...ID, 'merge', '-q', '--no-ff', '-m', 'take in feature', 'feature'], { cwd: work });
  await git(['checkout', '-q', 'main'], { cwd: work });
  await commit(work, 'a.txt', '2');
  return { dir, work, data: path.join(dir, 'data') };
}

/** What the picture asks the repo about every branch (as the /state route does), with the git calls that took. */
async function picture(repo) {
  const branches = await repo.branches();
  await repo.remoteBranches();
  const main = branches.find((b) => b.name === 'main').sha;
  const calls = [];
  const run = repo.run.bind(repo);
  repo.run = (args, opts) => {
    calls.push(args.join(' '));
    return run(args, opts);
  };
  try {
    const vsDefault = {};
    for (const b of branches) if (b.name !== 'main') vsDefault[b.name] = await repo.mergeCheck(main, b.sha);
    const mergedInto = await repo.mergedInto(branches);
    const counts = await repo.commitCounts(branches, 'main');
    return { answers: { vsDefault, mergedInto, counts }, calls };
  } finally {
    repo.run = run;
  }
}

// The git calls that work something out about commits (rather than reading settings or the branches themselves).
const WORK = /^(merge-tree|merge-base|rev-list|grep|diff|log -g|for-each-ref --(contains|merged))\b/;

test('answers kept from the last run are used after a restart: same answers, no git asked again', async () => {
  const { dir, work, data } = await setup();
  try {
    const first = new Repo(work);
    const before = await picture(first);
    assert.equal(before.answers.vsDefault.clean.status, 'clean');
    assert.equal(before.answers.vsDefault.clash.status, 'conflict');
    assert.equal(before.answers.vsDefault.marked.unresolved, true);
    assert.equal(before.answers.vsDefault.fresh.status, 'merged');
    assert.deepEqual(before.answers.mergedInto.feature, ['gather']);
    assert.equal(before.answers.counts.clean, 2);
    assert.ok(before.calls.some((c) => WORK.test(c)), 'the first run asks git');

    assert.equal(new GitAnswers(first, data).save(), true);
    assert.ok(fs.existsSync(path.join(data, ANSWERS_FILE)));
    assert.deepEqual(fs.readdirSync(data), [ANSWERS_FILE], 'no half-written file is left beside it');

    // The app starts again: a new Repo, reading what was kept.
    const again = new Repo(work);
    assert.equal(new GitAnswers(again, data).load(), true);
    const after = await picture(again);
    assert.deepEqual(after.answers, before.answers);
    assert.deepEqual(after.calls.filter((c) => WORK.test(c)), [], 'nothing is worked out again');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('branches that moved while the app was stopped are worked out afresh', async () => {
  const { dir, work, data } = await setup();
  try {
    const first = new Repo(work);
    await picture(first);
    new GitAnswers(first, data).save();

    // Meanwhile (say, in a terminal): clean is merged into main, clash gets one more commit, and a new branch is made.
    await git([...ID, 'merge', '-q', '--no-ff', '-m', 'take in clean', 'clean'], { cwd: work });
    await git(['checkout', '-q', 'clash'], { cwd: work });
    await commit(work, 'a.txt', '2');
    await git(['checkout', '-q', 'main'], { cwd: work });
    await git(['branch', 'later', 'clean'], { cwd: work });

    const kept = new Repo(work);
    new GitAnswers(kept, data).load();
    const withKept = await picture(kept);
    const fresh = await picture(new Repo(work));
    assert.deepEqual(withKept.answers, fresh.answers);
    assert.equal(withKept.answers.vsDefault.clean.status, 'merged');
    assert.equal(withKept.answers.counts.clean, 0);
    assert.ok(withKept.calls.filter((c) => WORK.test(c)).length < fresh.calls.filter((c) => WORK.test(c)).length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing, broken or older file is ignored, and so are entries that do not look right', async () => {
  const { dir, work, data } = await setup();
  try {
    const repo = new Repo(work);
    assert.equal(new GitAnswers(repo, data).load(), false, 'no file yet');
    fs.mkdirSync(data, { recursive: true });
    const file = path.join(data, ANSWERS_FILE);
    fs.writeFileSync(file, '{ not json');
    assert.equal(new GitAnswers(repo, data).load(), false);
    fs.writeFileSync(file, JSON.stringify({ version: 0, merge: [] }));
    assert.equal(new GitAnswers(repo, data).load(), false);

    const a = 'a'.repeat(40);
    const b = 'b'.repeat(40);
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      merge: [[`${a}:${b}`, { status: 'clean', files: [] }], ['main:feature', { status: 'clean', files: [] }], [`${b}:${a}`, { status: 'odd', files: [] }]],
      ancestor: [[`${a}:${b}`, true], [`${b}:${a}`, 'yes']],
      count: [[`:${a}`, 3], [`${a}:${b}`, -1], ['HEAD', 2]],
      marked: [[a, ['x.txt']], [b, 'x.txt']],
      mergedInto: [[`feature:${a}|false|${b}`, ['gather']], ['feature', ['gather']]],
      holders: { tips: [['main', a], ['bad', 'HEAD']], holders: [['main', []], ['bad', 'x']] },
      compare: 'not a list',
    }));
    assert.equal(new GitAnswers(repo, data).load(), true);
    assert.deepEqual([...repo.mergeCache.keys()], [`${a}:${b}`]);
    assert.deepEqual([...repo.ancestorCache], [[`${a}:${b}`, true]]);
    assert.deepEqual([...repo.countCache], [[`:${a}`, 3]]);
    assert.deepEqual([...repo.markedCache], [[a, ['x.txt']]]);
    assert.deepEqual([...repo.mergedIntoCache.keys()], [`feature:${a}|false|${b}`]);
    assert.deepEqual([...repo.holdersMemo.tips], [['main', a]]);
    assert.deepEqual([...repo.holdersMemo.holders], [['main', []]]);
    assert.equal(repo.compareCache, undefined);

    // And the picture still comes out right.
    const { answers } = await picture(repo);
    assert.equal(answers.vsDefault.clean.status, 'clean');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writes only when there is something new, a little after a picture, and when stopped', async () => {
  const { dir, work, data } = await setup();
  try {
    const repo = new Repo(work);
    const answers = new GitAnswers(repo, data, { delayMs: 20 });
    await picture(repo);
    answers.saveSoon();
    answers.saveSoon();
    await new Promise((r) => setTimeout(r, 80));
    const file = path.join(data, ANSWERS_FILE);
    assert.ok(fs.existsSync(file), 'written after the delay');
    assert.equal(answers.save(), false, 'nothing new: not written again');

    const loaded = new GitAnswers(new Repo(work), data);
    loaded.load();
    assert.equal(loaded.save(), false, 'just read: nothing new to write');

    await git(['checkout', '-q', 'clean'], { cwd: work });
    await commit(work, 'c.txt', '3');
    await picture(repo);
    assert.equal(answers.stop(), true, 'new answers are written when stopped');
    assert.equal(answers.timer, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the project keeps the picture\'s answers in its data folder', async () => {
  const { dir, work, data } = await setup();
  const { openProject } = await import('./project.js');
  const express = (await import('express')).default;
  const open = async () => {
    const project = await openProject(work, { dataDir: data, syncSeconds: 0, prCheckSeconds: 0, log: { log() {}, error() {} } });
    const app = express();
    app.use('/', project.router);
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const state = async () => (await fetch(`http://127.0.0.1:${server.address().port}/state`)).json();
    return { project, server, state };
  };
  let first = null;
  let second = null;
  try {
    first = await open();
    const before = await first.state();
    assert.equal(before.vsDefault.clash.status, 'conflict');
    first.server.close();
    first.project.close();
    first = null;
    const kept = JSON.parse(fs.readFileSync(path.join(data, ANSWERS_FILE), 'utf8'));
    assert.ok(kept.merge.length >= 5, 'the merge checks were written when the project closed');

    second = await open();
    assert.ok(second.project.repo.mergeCache.size >= 5, 'and read back when it opened again');
    const after = await second.state();
    assert.deepEqual(after.vsDefault, before.vsDefault);
    assert.deepEqual(after.mergedInto, before.mergedInto);
    assert.deepEqual(after.commitCounts, before.commitCounts);
  } finally {
    for (const p of [first, second]) {
      p?.server.close();
      p?.project.close();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
