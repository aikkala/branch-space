// The branch picture with many branches: git processes limited, commit ids reused, answers worked out from the last
// ones where they can't have changed (see Repo.holdersOf), and the same answers as reading everything afresh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitCommand, gitLoad, setGitAtOnce } from './git.js';
import { Repo, remember } from './repo.js';
import { findMerged } from './cleanup.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

async function withRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-many-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '0');
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Count the git calls a Repo makes (by command), from now on. */
function counting(repo) {
  const calls = [];
  const run = repo.run.bind(repo);
  repo.run = (args, opts) => {
    calls.push(args);
    return run(args, opts);
  };
  return calls;
}

/** A project with `n` branches off main: some merged, some with work of their own, some just started. */
async function manyBranches(dir, n) {
  for (let i = 0; i < n; i++) {
    await git(['checkout', '-q', '-b', `f${i}`, 'main'], { cwd: dir });
    if (i % 3 !== 2) await commit(dir, `f${i}.txt`, String(i));
    if (i % 4 === 0) await commit(dir, 'a.txt', `clash ${i}`);
    await git(['checkout', '-q', 'main'], { cwd: dir });
    if (i % 5 === 1) await git([...ID, 'merge', '-q', '--no-ff', '--no-edit', `f${i}`], { cwd: dir });
  }
}

test('no more than the set number of git processes run at once, and every call still gets its answer', async () => {
  await withRepo(async (dir) => {
    setGitAtOnce(3);
    try {
      gitLoad({ reset: true });
      const results = await Promise.all(Array.from({ length: 40 }, () => git(['rev-parse', 'HEAD'], { cwd: dir })));
      assert.equal(new Set(results.map((r) => r.stdout)).size, 1);
      assert.ok(gitLoad().most <= 3, `at most 3 ran at once (${gitLoad().most})`);
      assert.ok(gitLoad().most >= 2, 'they still run side by side');
      // A failing one gives its place back too.
      await Promise.all(Array.from({ length: 10 }, () => git(['rev-parse', '--verify', 'no-such-thing'], { cwd: dir, allowFail: true })));
      await assert.rejects(git(['rev-parse', '--verify', 'no-such-thing'], { cwd: dir }));
      assert.deepEqual({ running: gitLoad().running, waiting: gitLoad().waiting }, { running: 0, waiting: 0 });
    } finally {
      setGitAtOnce();
    }
  });
});

test("git's own command is found past its options, so downloads aren't held up by the limit", () => {
  assert.equal(gitCommand(['log', '-1']), 'log');
  assert.equal(gitCommand(['-c', 'credential.helper=x', '-c', 'a=b', 'fetch', 'origin']), 'fetch');
  assert.equal(gitCommand(['-C', '/tmp', 'push']), 'push');
  assert.equal(gitCommand(['--no-pager', 'status']), 'status');
  assert.equal(gitCommand([]), null);
});

test('remember keeps the newest entries up to its cap; a project with many branches keeps more', () => {
  const m = new Map();
  for (let i = 0; i < 10; i++) remember(m, i, i * 2, 4);
  assert.deepEqual([...m.keys()], [6, 7, 8, 9]);
  const repo = new Repo('/nowhere');
  assert.equal(repo.cacheCap, 5000);
  repo.refCount = 3000;
  assert.equal(repo.cacheCap, 12000);
});

test("a branch's commit id already read is not looked up again, and a second picture asks git almost nothing", async () => {
  await withRepo(async (dir) => {
    await manyBranches(dir, 24);
    const repo = new Repo(dir);
    const picture = async () => {
      const branches = await repo.branches();
      const main = branches.find((b) => b.name === 'main');
      const vsDefault = {};
      await Promise.all(branches.filter((b) => b !== main).map(async (b) => (vsDefault[b.name] = await repo.mergeCheck(main.sha, b.sha))));
      const mergedInto = await repo.mergedInto(branches, Object.keys(vsDefault).filter((n) => vsDefault[n].status !== 'merged'));
      const counts = await repo.commitCounts(branches, 'main');
      const starts = await repo.branchStarts(branches);
      const merged = await findMerged(repo, { defaultBranch: 'main' });
      return { vsDefault, mergedInto, counts, starts, merged };
    };
    const first = await picture();
    const calls = counting(repo);
    const again = await picture();
    assert.deepEqual(again, first);
    // Reading the branches (twice: once more in findMerged), the main line's setting, the worktrees: nothing per branch.
    assert.ok(calls.length <= 8, `few git calls for a picture with nothing changed (${calls.length}: ${calls.map((c) => c[0]).join(', ')})`);
    assert.ok(!calls.some((c) => c[0] === 'rev-parse'), 'no commit id is looked up again');

    // Asked by commit id, resolve() answers from what was read.
    calls.length = 0;
    const tip = (await repo.branches()).find((b) => b.name === 'f0').sha;
    calls.length = 0;
    assert.equal(await repo.resolve(tip), tip);
    assert.equal(calls.length, 0);
  });
});

test('one merge-base call tells how two commits relate, the same as asking both ways', async () => {
  await withRepo(async (dir) => {
    await commit(dir, 'a.txt', '1');
    await git(['checkout', '-q', '-b', 'side'], { cwd: dir });
    await commit(dir, 'b.txt', '1');
    await git(['checkout', '-q', '--orphan', 'alone'], { cwd: dir });
    await commit(dir, 'c.txt', '1');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '2');
    const sha = async (ref) => (await git(['rev-parse', ref], { cwd: dir })).stdout.trim();
    const [main, side, alone, base] = await Promise.all(['main', 'side', 'alone', 'main~1'].map(sha));
    const plain = new Repo(dir);
    for (const [a, b] of [[base, main], [main, base], [main, side], [side, alone], [main, main], [base, side]]) {
      const repo = new Repo(dir);
      const how = await repo.relation(a, b);
      const expect = a === b ? 'same' : (await plain.isAncestor(a, b)) ? 'behind' : (await plain.isAncestor(b, a)) ? 'ahead' : 'apart';
      assert.equal(how, expect, `${a.slice(0, 7)} vs ${b.slice(0, 7)}`);
      // Both directions are now known without git.
      const calls = counting(repo);
      if (a !== b) {
        assert.equal(await repo.isAncestor(a, b), expect === 'behind');
        assert.equal(await repo.isAncestor(b, a), expect === 'ahead');
        assert.equal(calls.length, 0);
      }
    }
    // Unrelated histories still read as a clash git won't merge.
    assert.equal((await plain.mergeCheck(main, alone)).unrelated, true);
  });
});

test("every branch's record of moves is read in one call, with the same answers as one call per branch", async () => {
  await withRepo(async (dir) => {
    await git(['branch', 'x'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await git(['branch', 'y', 'x'], { cwd: dir });
    await git(['branch', '-f', 'x', 'main'], { cwd: dir });
    await git(['-c', 'core.logAllRefUpdates=false', 'branch', 'unrecorded'], { cwd: dir });
    fs.rmSync(path.join(dir, '.git', 'logs', 'refs', 'heads', 'unrecorded'), { force: true });
    const repo = new Repo(dir);
    const branches = await repo.branches();
    const calls = counting(repo);
    const starts = await repo.branchStarts(branches);
    assert.equal(calls.length, 1);
    assert.equal(starts.unrecorded, undefined);
    assert.equal(starts.y.from, 'x');
    // The same as reading each on its own (what happens when the one call fails).
    const each = new Repo(dir);
    const one = await Promise.all(branches.map((b) => each.oldestReflogLines([b.name])));
    const fromEach = new Map(one.flatMap((m) => [...m]));
    assert.deepEqual(await repo.oldestReflogLines(branches.map((b) => b.name)), fromEach);
    // A branch gone meanwhile: the others are still read.
    const gone = await new Repo(dir).oldestReflogLines(['x', 'no-such-branch', 'y']);
    assert.deepEqual([...gone.keys()].sort(), ['x', 'y']);
  });
});

test('what was merged where stays right as branches move, worked out from the last answer', async () => {
  await withRepo(async (dir) => {
    await manyBranches(dir, 12);
    const repo = new Repo(dir);
    const check = async (what) => {
      const branches = await repo.branches();
      const kept = await repo.mergedInto(branches);
      const afresh = await new Repo(dir).mergedInto(branches);
      assert.deepEqual(kept, afresh, what);
      return kept;
    };
    await check('at first');
    // A branch gets new work: only it is asked about.
    await git(['checkout', '-q', 'f3'], { cwd: dir });
    await commit(dir, 'more.txt', '1');
    const calls = counting(repo);
    await check('after a commit on f3');
    const asked = calls.filter((c) => c[0] === 'for-each-ref' && (c[1] === '--contains' || c[1] === '--merged'));
    assert.ok(asked.length <= 2, `only the moved branch is asked about (${asked.length})`);
    // A branch merged into another one, then into main; one started; one removed; one fast-forwarded.
    await git(['checkout', '-q', 'f6'], { cwd: dir });
    await git([...ID, 'merge', '-q', '--no-ff', '--no-edit', 'f7'], { cwd: dir });
    assert.deepEqual((await check('f7 merged into f6')).f7, ['f6']);
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await git([...ID, 'merge', '-q', '--no-ff', '--no-edit', 'f6'], { cwd: dir });
    await check('f6 merged into main');
    await git(['branch', 'newcomer', 'f8'], { cwd: dir });
    await check('a new branch on f8');
    await git(['branch', '-D', 'f6'], { cwd: dir });
    await check('f6 removed');
    await git(['checkout', '-q', 'f9'], { cwd: dir });
    await git(['merge', '-q', '--ff-only', 'f10'], { cwd: dir }).catch(() => {});
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await check('f9 moved');
    await git(['branch', '-f', 'f0', 'main'], { cwd: dir });
    await check('f0 moved back onto main');
  });
});

test('every branch compared with the main line in one call gives the same answers as asking for each, also on an older git', async () => {
  await withRepo(async (dir) => {
    await manyBranches(dir, 16);
    await git(['checkout', '-q', '--orphan', 'alone'], { cwd: dir });
    await commit(dir, 'c.txt', '1');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    const answers = async (repo) => {
      const branches = await repo.branches();
      const main = branches.find((b) => b.name === 'main').sha;
      const compared = await repo.compareAllWith(main, branches.map((b) => b.sha));
      const out = {};
      for (const b of branches.filter((x) => x.name !== 'main')) out[b.name] = await repo.mergeCheck(main, b.sha);
      return { compared, checks: out, counts: await repo.commitCounts(branches, 'main') };
    };
    const repo = new Repo(dir);
    const oneCall = await answers(repo);
    assert.equal(oneCall.compared, true);
    const older = new Repo(dir);
    older.aheadBehind = false; // as on a git without ahead-behind
    const each = await answers(older);
    assert.equal(each.compared, false);
    assert.deepEqual(oneCall.checks, each.checks);
    assert.deepEqual(oneCall.counts, each.counts);
    assert.equal(oneCall.checks.alone.unrelated, true);

    // The main line moves on: the next picture compares them all again in one call, not one per branch.
    await git([...ID, 'merge', '-q', '--no-ff', '--no-edit', 'f3'], { cwd: dir });
    const calls = counting(repo);
    const after = await answers(repo);
    // (The main line's own count of all its commits is the one count still asked of git.)
    const perBranch = calls.filter((c) => c[0] === 'merge-base' || (c[0] === 'rev-list' && c[1] === '--count' && String(c[2]).includes('..')));
    assert.equal(perBranch.length, 0, `no merge-base or count per branch (${perBranch.length})`);
    const fresh = new Repo(dir);
    fresh.aheadBehind = false;
    assert.deepEqual(after.checks, (await answers(fresh)).checks);
    assert.equal(after.checks.f3.status, 'merged');
  });
});
