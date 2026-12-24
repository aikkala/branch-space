// Merge checks carried over to a main line that moved on (mergeCarry.js, Repo.carryMergeChecks): only branches whose
// answer can't change are carried, every answer is the same as asking git afresh, and merging still uses git's own
// merged files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { carryVerdict, foldersOf, forkPoints, latestPoints, parseNameStatus, rawMergeOutcome } from './mergeCarry.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);

test('an earlier check stands for what merge-tree answered; merged or unrelated ones are not carried', () => {
  assert.deepEqual(rawMergeOutcome({ status: 'clean', tree: 'x', files: [] }), { status: 'clean', files: [] });
  assert.deepEqual(rawMergeOutcome({ status: 'clean', fastForward: true, files: [] }), { status: 'clean', files: [] });
  assert.deepEqual(rawMergeOutcome({ status: 'conflict', files: ['a', 'b'] }), { status: 'conflict', files: ['a', 'b'] });
  assert.deepEqual(rawMergeOutcome({ status: 'conflict', unresolved: true, files: ['m'] }), { status: 'clean', files: [] });
  assert.equal(rawMergeOutcome({ status: 'conflict', unrelated: true, files: [] }), null);
  assert.equal(rawMergeOutcome({ status: 'merged', files: [] }), null);
  assert.equal(rawMergeOutcome(undefined), null);
});

test('diff-tree output is read per commit, also for file names that look like a status or a commit id', () => {
  assert.deepEqual(parseNameStatus('M\0a.txt\0A\0d/b c.txt\0'), [{ status: 'M', path: 'a.txt' }, { status: 'A', path: 'd/b c.txt' }]);
  const map = parseNameStatus(`${A}\0A\0M\0D\0${B}\0${B}\0T\0x\0`, { byCommit: true });
  assert.deepEqual(map.get(A), [{ status: 'A', path: 'M' }, { status: 'D', path: B }]);
  assert.deepEqual(map.get(B), [{ status: 'T', path: 'x' }]);
  assert.deepEqual(foldersOf('a/b/c.txt'), ['a', 'a/b']);
  assert.deepEqual(foldersOf('top.txt'), []);
});

test('where each branch split from the main line, and whether it holds commits the main line gained', () => {
  // A and B on top of the old main line (at X); C merges a second old commit (Y) in: two places, sorted out by
  // latestPoints; D sits on A, which the main line gained.
  const lines = [`${A} X`, `${B} ${A}`, `${C} X Y`, `${D} ${A}`];
  const forks = forkPoints(lines, [B, C, D, 'e'.repeat(40)], new Set([D]));
  assert.deepEqual(forks.get(B), { base: 'X', points: ['X'], gained: false });
  assert.deepEqual(forks.get(C), { base: null, points: ['X', 'Y'], gained: false });
  assert.deepEqual(forks.get(D), { base: 'X', points: ['X'], gained: true });
  assert.equal(forks.has('e'.repeat(40)), false, 'a tip not among them (already in the main line) is left out');
  assert.equal(forkPoints(lines, [B, D], new Set(), 1).size, 0, 'nothing answered beyond the budget');
});

test('a branch that merged the main line in splits from it at the newest of the places it meets it', () => {
  // The main line's history (oldest F, the floor): F <- P <- Q <- R, and S on F; T merges Q and S.
  const [F, P, Q, R, S, T] = ['f', 'p', 'q', 'r', 's', 't'].map((c) => c.repeat(40));
  const lines = [`${R} ${Q}`, `${Q} ${P}`, `${P} ${F}`, `${S} ${F}`, `${T} ${Q} ${S}`];
  const sets = new Map([
    ['got-newest', [F, Q]], // split at F, merged Q in since: Q
    ['twice', [P, R, Q]], // merged the main line in twice: R, whichever order
    ['crossed', [Q, S]], // neither leads to the other (criss-cross): left for git
    ['all-in', [S, T]], // T merged S in: T
    ['unknown', [R, 'u'.repeat(40)]], // a commit the walk didn't cover: left for git
  ]);
  const out = latestPoints(lines, F, sets);
  assert.deepEqual(Object.fromEntries(out), { 'got-newest': Q, twice: R, 'all-in': T });
  assert.equal(latestPoints(lines, F, new Map([['twice', [P, R]]]), 1).size, 0, 'nothing answered beyond the budget');
});

test('a branch whose files could meet the main line\'s new changes is not carried', () => {
  const main = [{ status: 'M', path: 'lib/a.js' }, { status: 'A', path: 'docs/new.md' }];
  assert.equal(carryVerdict(main, [{ status: 'M', path: 'lib/a.js' }]).ok, false, 'same file');
  assert.equal(carryVerdict(main, [{ status: 'D', path: 'docs/old.md' }]).ok, false, 'took a file away next to the new ones');
  assert.equal(carryVerdict([{ status: 'D', path: 'lib/gone.js' }], [{ status: 'A', path: 'lib/b.js' }]).ok, false, 'main line took one away there');
  assert.equal(carryVerdict(main, [{ status: 'M', path: 'odd\nname' }]).ok, false);
  const ok = carryVerdict(main, [{ status: 'M', path: 'src/x.js' }, { status: 'A', path: 'src/new/y.js' }, { status: 'D', path: 'top.txt' }]);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.lookups, [
    { at: 'target', path: 'src/x.js', want: true },
    { at: 'target', path: 'src/new/y.js', want: false },
    { at: 'target', path: 'top.txt', want: true },
    { at: 'base', path: 'src', want: 'tree-if-base' },
    { at: 'base', path: 'src/new', want: 'tree-if-base' },
  ]);
});

test('the main line kept for after a restart', () => {
  const repo = new Repo('/nowhere');
  repo.mergeLine = { target: A, from: B };
  assert.equal(repo.answersToKeep().mainLine, A);
  const again = new Repo('/nowhere');
  again.takeAnswers({ mainLine: A });
  assert.deepEqual(again.mergeLine, { target: A, from: null });
  const bad = new Repo('/nowhere');
  bad.takeAnswers({ mainLine: 'HEAD' });
  assert.equal(bad.mergeLine, undefined);
});

// ---- with a real repository ----------------------------------------------------------------------------------------

function write(dir, files) {
  for (const [file, text] of Object.entries(files)) {
    const p = path.join(dir, file);
    if (text === null) fs.rmSync(p, { force: true });
    else {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
    }
  }
}

async function commit(dir, files, message = 'step') {
  write(dir, files);
  await git(['add', '-A'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', message], { cwd: dir });
  return (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
}

async function branch(dir, name, from, files) {
  await git(['checkout', '-q', '-b', name, from], { cwd: dir });
  await commit(dir, files, name);
  await git(['checkout', '-q', 'main'], { cwd: dir });
}

const tips = async (dir) =>
  (await git(['for-each-ref', '--format=%(refname:lstrip=2) %(objectname)', 'refs/heads'], { cwd: dir })).stdout
    .split('\n').filter(Boolean).map((l) => l.split(' ')).filter(([name]) => name !== 'main');

const lines = (n, word) => Array.from({ length: n }, (_, i) => `${word} line ${i}`).join('\n') + '\n';
const brief = (r) => ({ status: r.status, files: [...r.files].sort(), unresolved: Boolean(r.unresolved) });

/**
 * A main line and branches of every kind the carrying has to tell apart; then a branch (`landing`) merged into the
 * main line that changes lib/a.txt, rewrites new/w.txt (which the main line had moved there from old/x.txt) and adds
 * docs/added.txt.
 */
async function project(dir) {
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  const base = await commit(dir, {
    'shared.txt': 'one\n',
    'lib/a.txt': lines(5, 'a'),
    'old/x.txt': lines(40, 'x'),
    'docs/r.txt': lines(5, 'r'),
    'docs/s.txt': lines(5, 's'),
  });
  for (let i = 0; i < 8; i++) await branch(dir, `safe${i}`, base, { [`feat/s${i}.txt`]: `safe ${i}\n` });
  await branch(dir, 'clash', base, { 'shared.txt': 'branch\n' });
  await branch(dir, 'touches', base, { 'lib/a.txt': lines(5, 'a').replace('a line 2', 'branch line 2') });
  const x = lines(40, 'x').replace('x line 39', 'branch line 39');
  await branch(dir, 'renamed', base, { 'old/x.txt': x });
  await git(['checkout', '-q', '-b', 'moves', base], { cwd: dir });
  await git(['mv', 'docs', 'manual'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'moves'], { cwd: dir });
  await git(['checkout', '-q', 'main'], { cwd: dir });
  await branch(dir, 'marks', base, { 'feat/m.txt': '<<<<<<< ours\nmine\n=======\ntheirs\n>>>>>>> theirs\n' });
  // The main line before the merge: its own change to shared.txt, and old/x.txt moved to new/w.txt.
  await git(['mv', 'old/x.txt', 'w.tmp'], { cwd: dir });
  fs.mkdirSync(path.join(dir, 'new'));
  await git(['mv', 'w.tmp', 'new/w.txt'], { cwd: dir });
  const from = await commit(dir, { 'shared.txt': 'main\n' }, 'main moves on');
  await branch(dir, 'landing', from, { 'lib/a.txt': lines(5, 'a').replace('a line 2', 'landed line 2'), 'new/w.txt': lines(40, 'w'), 'docs/added.txt': 'new\n' });
  await branch(dir, 'stacked', 'landing', { 'feat/st.txt': 'on top\n' });
  return { from };
}

async function picture(repo, mainSha, dir) {
  const all = await tips(dir);
  await repo.compareAllWith(mainSha, all.map(([, sha]) => sha));
  const carried = await repo.carryMergeChecks(mainSha, all.map(([, sha]) => sha));
  const names = new Set(all.filter(([, sha]) => repo.carriedMerges?.has(`${mainSha}:${sha}`)).map(([name]) => name));
  const out = {};
  for (const [name, sha] of all) out[name] = await repo.mergeCheck(mainSha, sha);
  return { carried, names, out };
}

test('after a merge into the main line only branches it can\'t affect are carried over, with the answers git gives', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-carry-'));
  try {
    const { from } = await project(dir);
    const repo = new Repo(dir);
    const before = await picture(repo, from, dir);
    assert.equal(before.carried, 0, 'nothing to carry over at first');
    assert.equal(before.out.renamed.status, 'clean', 'the move of old/x.txt is followed');
    assert.equal(before.out.touches.status, 'clean');
    assert.equal(before.out.moves.status, 'clean');
    await git([...ID, 'merge', '-q', '--no-ff', '--no-edit', 'landing'], { cwd: dir });
    const target = (await git(['rev-parse', 'main'], { cwd: dir })).stdout.trim();

    const calls = [];
    const run = repo.run.bind(repo);
    repo.run = (args, opts) => {
      calls.push(args[0]);
      return run(args, opts);
    };
    const after = await picture(repo, target, dir);
    repo.run = run;
    assert.deepEqual([...after.names].sort(), ['clash', 'marks', ...Array.from({ length: 8 }, (_, i) => `safe${i}`)].sort());
    assert.equal(after.carried, 10);
    // Asked of git again: the one changing the same file, the one whose file the main line had moved (and now
    // rewrote), the one moving a folder the main line added to, and the one built on the merged branch.
    assert.equal(calls.filter((c) => c === 'merge-tree').length, 4, calls.join(' '));

    // Every answer as a fresh look with nothing remembered gives.
    const fresh = new Repo(dir);
    for (const [name, sha] of await tips(dir)) {
      assert.deepEqual(brief(after.out[name]), brief(await fresh.mergeCheck(target, sha)), name);
    }
    assert.equal(after.out.touches.status, 'conflict', 'now clashes with the merged change');
    assert.equal(after.out.renamed.status, 'conflict', 'the moved file was rewritten: no longer followed');
    assert.deepEqual(brief(after.out.clash), { status: 'conflict', files: ['shared.txt'], unresolved: false });
    assert.equal(after.out.marks.unresolved, true, 'left-over clash marks still found');
    assert.equal(after.out.safe0.tree, undefined, 'a carried answer has no merged files of its own');

    // Merging a carried branch still commits git's own merged files: the merged branch's and its own.
    await git(['checkout', '-q', '--detach'], { cwd: dir });
    const merged = await repo.merge('safe0', 'main');
    assert.ok(merged.after && merged.after !== target);
    const files = (await git(['ls-tree', '-r', '--name-only', 'main'], { cwd: dir })).stdout.split('\n');
    for (const f of ['feat/s0.txt', 'docs/added.txt', 'new/w.txt']) assert.ok(files.includes(f), f);
    const squashed = await repo.merge('safe1', 'main', { method: 'squash', message: 'squash' });
    const after2 = (await git(['ls-tree', '-r', '--name-only', squashed.after], { cwd: dir })).stdout.split('\n');
    for (const f of ['feat/s0.txt', 'feat/s1.txt', 'docs/added.txt']) assert.ok(after2.includes(f), f);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nothing is carried when the main line went back; after a restart it is carried from where it was', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-carry-'));
  try {
    const { from } = await project(dir);
    const repo = new Repo(dir);
    await picture(repo, from, dir);
    const kept = JSON.parse(JSON.stringify(repo.answersToKeep()));
    await git([...ID, 'merge', '-q', '--no-ff', '--no-edit', 'landing'], { cwd: dir });
    const target = (await git(['rev-parse', 'main'], { cwd: dir })).stdout.trim();

    // A merge made while the app was closed: the kept answers and the main line's place carry them over.
    const restarted = new Repo(dir);
    restarted.takeAnswers(kept);
    const again = await picture(restarted, target, dir);
    assert.equal(again.carried, 10);

    // Back to where it was (an undone merge), with nothing known there yet: no carrying from a later commit.
    const other = new Repo(dir);
    await picture(other, target, dir);
    const back = await picture(other, from, dir);
    assert.equal(back.carried, 0);
    const fresh = new Repo(dir);
    for (const [name, sha] of await tips(dir)) assert.deepEqual(brief(back.out[name]), brief(await fresh.mergeCheck(from, sha)), name);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('branches that merged the main line in ("get newest") keep their check too, from the newest place they meet it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-carry-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    const start = await commit(dir, { 'lib/a.txt': lines(5, 'a'), 'docs/r.txt': lines(9, 'r') });
    const getNewest = async (name) => {
      await git(['checkout', '-q', name], { cwd: dir });
      await git([...ID, 'merge', '-q', '--no-ff', '--no-edit', 'main'], { cwd: dir });
      await git(['checkout', '-q', 'main'], { cwd: dir });
    };
    const names = [...Array.from({ length: 8 }, (_, i) => `newest${i}`), 'twice', 'touches', 'edits-r'];
    for (let i = 0; i < 8; i++) await branch(dir, `newest${i}`, start, { [`feat/n${i}.txt`]: `newest ${i}\n` });
    await branch(dir, 'twice', start, { 'feat/t.txt': 'twice\n' });
    await branch(dir, 'touches', start, { 'lib/a.txt': lines(5, 'a').replace('a line 2', 'branch line 2') });
    await branch(dir, 'edits-r', start, { 'docs/r.txt': lines(9, 'r').replace('r line 8', 'branch line 8') });
    // The main line changes docs/r.txt, and every branch gets the newest main line.
    await commit(dir, { 'docs/r.txt': lines(9, 'r').replace('r line 0', 'main line 0') }, 'main changes r');
    for (const name of names) await getNewest(name);
    // Once more, for one of them.
    const from = await commit(dir, { 'docs/more.txt': 'more\n' }, 'main adds more');
    await getNewest('twice');
    // Then a branch lands that changes lib/a.txt and docs/r.txt (where the branches' "get newest" brought main's
    // change in: that alone must not stop them from being carried over).
    await branch(dir, 'landing', from, { 'lib/a.txt': lines(5, 'a').replace('a line 2', 'landed line 2'), 'docs/r.txt': lines(9, 'r').replace('r line 4', 'landed line 4') });

    const repo = new Repo(dir);
    const before = await picture(repo, from, dir);
    assert.equal(before.out.touches.status, 'clean');
    assert.equal(before.out['edits-r'].status, 'clean');
    await git([...ID, 'merge', '-q', '--no-ff', '--no-edit', 'landing'], { cwd: dir });
    const target = (await git(['rev-parse', 'main'], { cwd: dir })).stdout.trim();

    const calls = [];
    const run = repo.run.bind(repo);
    repo.run = (args, opts) => {
      calls.push(args[0]);
      return run(args, opts);
    };
    const after = await picture(repo, target, dir);
    repo.run = run;
    assert.deepEqual([...after.names].sort(), [...Array.from({ length: 8 }, (_, i) => `newest${i}`), 'twice'].sort());
    // Asked of git again: only the two changing a file the landed branch changed too.
    assert.equal(calls.filter((c) => c === 'merge-tree').length, 2, calls.join(' '));
    assert.equal(after.out.touches.status, 'conflict');
    const fresh = new Repo(dir);
    for (const [name, sha] of await tips(dir)) {
      assert.deepEqual(brief(after.out[name]), brief(await fresh.mergeCheck(target, sha)), name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
