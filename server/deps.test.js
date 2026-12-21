// Run with: npm test — each task's own copy of the projects this one uses (server/deps.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';
import { tagsValue, parseTags, madeForTrailer, markMadeFor, madeForBranches, madeForStatus, madeForInCommits, madeForState, prTagsFor, projectNamed, tagsOn, setTagsOn, taskLine, cleanChoices, choicesFor, openCopies, closeCopies, reopenCopies, depStatus, finishedHere, copiesPrompt, copiesEnv, dropUnused, ownFolder, unsavedFor, withLinks, findLinks, namesOwnFolder } from './deps.js';
import { execFileSync } from 'node:child_process';
import { depText } from '../web/src/linked.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

async function commit(cwd, file, text, message = `edit ${file}`) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', message], { cwd });
}

async function makeRepo(dir, name) {
  const repoDir = path.join(dir, name);
  fs.mkdirSync(repoDir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  await git(['config', 'user.name', 'T'], { cwd: repoDir });
  await git(['config', 'user.email', 't@example.com'], { cwd: repoDir });
  await commit(repoDir, 'README.md', 'hello', 'first');
  return repoDir;
}

const head = async (cwd) => (await git(['symbolic-ref', '-q', '--short', 'HEAD'], { cwd, allowFail: true })).stdout.trim();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-deps-'));

test('the choices sent by the browser are only kept for linked projects, one each', () => {
  const linked = ['/work/lib', '/work/other'];
  assert.deepEqual(
    cleanChoices(
      [
        { path: '/work/lib', branch: 'fix' },
        { path: '/work/lib/', branch: 'again' },
        { path: '/work/nope', branch: 'main' },
        { path: '/work/other', create: true, from: 'main' },
        { path: '/work/other2', create: true },
        null,
      ],
      linked,
    ),
    [{ path: '/work/lib', branch: 'fix' }, { path: '/work/other', create: true, from: 'main' }],
  );
  assert.equal(cleanChoices(undefined, linked), null);
});

test("a task uses its own choice of branch, and the main line of each project it said nothing about", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    const other = await makeRepo(dir, 'other');
    await git(['branch', '-m', 'main', 'master'], { cwd: other });
    const gone = path.join(dir, 'gone');
    assert.deepEqual(await choicesFor([{ path: lib, branch: 'fix' }], [lib, other, gone]), [
      { path: lib, branch: 'fix' },
      { path: other, branch: 'master' },
    ], "the other project's main line, whatever it is called; a folder that is gone is left out");
    // A task added from a chat, an idea or an issue: the main line of every project this one uses.
    assert.deepEqual(await choicesFor(undefined, [lib, other]), [{ path: lib, branch: 'main' }, { path: other, branch: 'master' }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a task can say it doesn't use a linked project: it gets no copy of it", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    const other = await makeRepo(dir, 'other');
    const chosen = cleanChoices([{ path: lib, skip: true }, { path: other, branch: 'main' }], [lib, other]);
    assert.deepEqual(chosen, [{ path: lib, skip: true }, { path: other, branch: 'main' }]);
    assert.deepEqual(await choicesFor(chosen, [lib, other]), [{ path: other, branch: 'main' }]);
    assert.deepEqual(await choicesFor([{ path: lib, skip: true }], [lib]), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("each task gets its own copy; the project's own folder and other tasks' copies are never switched", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    await git(['branch', 'fix-saddle'], { cwd: lib });
    const dataDir = path.join(dir, 'data');

    // Two tasks on the same free branch, and one on main (which lib's own folder has open).
    const a = await openCopies({ choices: [{ path: lib, branch: 'fix-saddle' }], branch: 'feature/a', dataDir });
    const b = await openCopies({ choices: [{ path: lib, branch: 'fix-saddle' }], branch: 'feature/b', dataDir });
    const c = await openCopies({ choices: [{ path: lib, branch: 'main' }], branch: 'feature/c', dataDir });
    assert.equal(a[0].detached, false, 'the first one is on the branch itself');
    assert.equal(await head(a[0].copy), 'fix-saddle');
    assert.equal(b[0].detached, true, 'the branch is already open in the first copy');
    assert.equal(c[0].detached, true, "main is open in lib's own folder");
    assert.equal(await head(lib), 'main', "lib's own folder stays where it was");
    for (const d of [a[0], b[0], c[0]]) {
      assert.ok(fs.existsSync(path.join(d.copy, 'README.md')));
      assert.equal(d.name, 'lib');
    }
    assert.notEqual(a[0].copy, b[0].copy);

    // A new branch for a task that changes lib too: named after the task's branch.
    await git(['branch', 'feature/d'], { cwd: lib }); // (taken already)
    const d = await openCopies({ choices: [{ path: lib, create: true, from: 'fix-saddle' }], branch: 'feature/d', dataDir });
    assert.equal(d[0].branch, 'feature/d-2');
    assert.equal(d[0].created, true);
    assert.equal(d[0].from, 'fix-saddle');
    assert.equal(await head(d[0].copy), 'feature/d-2');

    // Claude changed lib in the copies: on a branch it is saved there; in a detached copy it gets a branch first.
    fs.writeFileSync(path.join(d[0].copy, 'saddle.py'), 'x = 1');
    fs.writeFileSync(path.join(c[0].copy, 'oops.py'), 'y = 2');
    const [dd] = await closeCopies(d, { branch: 'feature/d' });
    const [cc] = await closeCopies(c, { branch: 'feature/c' });
    assert.ok(!fs.existsSync(d[0].copy) && !fs.existsSync(c[0].copy), 'the copies are removed');
    const files = async (ref) => (await git(['ls-tree', '--name-only', ref], { cwd: lib })).stdout.split('\n').filter(Boolean);
    assert.deepEqual(await files('feature/d-2'), ['README.md', 'saddle.py']);
    assert.equal(dd.seenSha, (await git(['rev-parse', 'feature/d-2'], { cwd: lib })).stdout.trim());
    assert.equal(cc.branch, 'feature/c', 'the detached copy got a branch for its changes');
    assert.equal(cc.created, true);
    assert.deepEqual(await files('feature/c'), ['README.md', 'oops.py']);
    assert.deepEqual(await files('main'), ['README.md'], 'main is untouched');
    assert.equal(await head(lib), 'main');

    // Carrying on: the copy is opened again on the branch it ended on.
    const again = await reopenCopies({ deps: [dd], branch: 'feature/d', dataDir });
    assert.equal(await head(again[0].copy), 'feature/d-2');
    await closeCopies(again);
    await closeCopies(a);
    await closeCopies(b);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('if a copy cannot be made, the branches made for it are removed again', async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    await assert.rejects(
      openCopies({ choices: [{ path: lib, create: true, from: 'main' }, { path: lib, branch: 'nope' }], branch: 'feature/x', dataDir: path.join(dir, 'data') }),
      /no branch called 'nope'/,
    );
    assert.equal(await new Repo(lib).branchExists('feature/x'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a branch's other-project branch: moved on, merged, removed", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    const dataDir = path.join(dir, 'data');
    const opened = await openCopies({ choices: [{ path: lib, create: true, from: 'main' }], branch: 'feature/x', dataDir });
    await commit(opened[0].copy, 'a.txt', 'a');
    const [dep] = await closeCopies(opened, { branch: 'feature/x' });
    assert.equal(dep.hadOwn, true);

    let s = await depStatus(dep);
    assert.equal(s.state, 'ok');
    assert.equal(s.unmerged, true, 'its work is not in main yet');
    assert.equal(s.defaultBranch, 'main');
    assert.equal(s.mainLine, false, 'a branch made for this work, not the main line');
    assert.equal(s.finished, false);
    assert.equal((await depStatus(dep, { running: true })).state, 'in-use');

    // Someone adds to it afterwards.
    await git(['switch', '-q', 'feature/x'], { cwd: lib });
    await commit(lib, 'b.txt', 'b');
    await commit(lib, 'c.txt', 'c');
    s = await depStatus(dep);
    assert.equal(s.state, 'moved');
    assert.equal(s.newCommits, 2);
    // The branch here went into this project's main line: its work is finished (the card stays quiet, see depText).
    s = await depStatus(dep, { finished: true });
    assert.deepEqual([s.state, s.finished, s.mainLine], ['moved', true, false]);
    assert.equal((await depStatus(dep, { finished: true, running: true })).finished, false, 'Claude working on it again: not finished');

    // It goes into main.
    await git(['switch', '-q', 'main'], { cwd: lib });
    await git([...ID, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature/x'], { cwd: lib });
    s = await depStatus(dep);
    assert.equal(s.state, 'merged');
    assert.equal(s.unmerged, false);

    await git(['branch', '-D', 'feature/x'], { cwd: lib });
    assert.equal((await depStatus(dep)).state, 'gone');
    assert.equal((await depStatus({ ...dep, path: path.join(dir, 'nothing') })).state, 'missing');

    // Using main itself: never "merged", but new commits on it show.
    const [onMain] = await closeCopies(await openCopies({ choices: [{ path: lib, branch: 'main' }], branch: 'feature/y', dataDir }));
    assert.equal((await depStatus(onMain)).state, 'ok');
    await commit(lib, 'd.txt', 'd');
    assert.deepEqual([(await depStatus(onMain)).state, (await depStatus(onMain)).unmerged], ['moved', false]);
    // ...and it is known to be the other project's main line, so the card says so calmly rather than as a warning.
    s = await depStatus(onMain);
    assert.deepEqual([s.mainLine, s.newCommits, s.finished], [true, 1, false]);
    assert.equal((await depStatus(onMain, { finished: true })).finished, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('which branches here are finished: their work is in the main line already', () => {
  const branches = [
    { name: 'main', sha: 'm' },
    { name: 'feature/merged', sha: 'a' },
    { name: 'feature/open', sha: 'b' },
    { name: 'feature/fresh', sha: 'm' },
    { name: 'feature/squashed', sha: 'c' },
  ];
  const vsDefault = { 'feature/merged': { status: 'merged' }, 'feature/open': { status: 'clean' }, 'feature/fresh': { status: 'merged' }, 'feature/squashed': { status: 'clean' } };
  const merged = { local: [{ name: 'feature/squashed', reason: 'pr-accepted' }] };
  assert.deepEqual([...finishedHere(branches, 'main', vsDefault, merged)].sort(), ['feature/merged', 'feature/squashed']);
  assert.deepEqual([...finishedHere(branches, 'main', vsDefault, null)], ['feature/merged'], 'nothing of its own yet does not count');
  assert.deepEqual([...finishedHere([], 'main')], []);
});

test("the other project's main line is never committed to directly: Claude's changes there go on a new branch", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    // lib's own folder is on another branch, so main is free: the copy is still not on main itself.
    await git(['switch', '-q', '-c', 'elsewhere'], { cwd: lib });
    const dataDir = path.join(dir, 'data');
    const deps = await openCopies({ choices: [{ path: lib, branch: 'main' }], branch: 'feature/x', dataDir });
    assert.equal(deps[0].detached, true);
    assert.equal(deps[0].mainLine, true);
    assert.equal(await head(deps[0].copy), '', 'not on main');
    assert.match(copiesPrompt(deps).join('\n'), /copy of its main line `main`.*git switch -c/);

    // Claude committed there without making a branch first: the work goes on a new branch named after the task's.
    await commit(deps[0].copy, 'saddle.py', 'x = 1', 'saddle');
    const [after] = await closeCopies(deps, { branch: 'feature/x' });
    assert.equal(after.branch, 'feature/x');
    assert.equal(after.created, true);
    assert.equal(after.from, 'main');
    assert.equal(after.mainLine, false);
    const files = async (ref) => (await git(['ls-tree', '--name-only', ref], { cwd: lib })).stdout.split('\n').filter(Boolean);
    assert.deepEqual(await files('feature/x'), ['README.md', 'saddle.py']);
    assert.deepEqual(await files('main'), ['README.md'], 'main is untouched');
    const status = await depStatus(after);
    assert.equal(status.mainLine, false);
    assert.equal(status.unmerged, true, 'to be merged in lib too, so the picture draws its line and merging warns');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a branch made for a task here is marked in the other project, which can then say what it was made for", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    const app = await makeRepo(dir, 'app');
    const dataDir = path.join(dir, 'data');
    const deps = await openCopies({ choices: [{ path: lib, branch: 'main' }], branch: 'fix-saddle', dataDir });
    await commit(deps[0].copy, 'saddle.py', 'x = 1', 'saddle');
    const closed = await closeCopies(deps, { branch: 'fix-saddle' });
    await markMadeFor(closed, { from: app, branch: 'fix-saddle', prompt: '## Fix the saddle height\n\nMore words.' });
    const marks = await madeForBranches(new Repo(lib));
    assert.deepEqual(marks, { 'fix-saddle': { path: path.resolve(app), name: 'app', branch: 'fix-saddle', task: 'Fix the saddle height' } });

    // The branch in app it was made for: not there yet, then waiting, then in app's main line.
    assert.equal((await madeForStatus(marks['fix-saddle'])).state, 'gone');
    await git(['switch', '-q', '-c', 'fix-saddle'], { cwd: app });
    await commit(app, 'use.py', 'import lib');
    let st = await madeForStatus(marks['fix-saddle']);
    assert.equal(st.state, 'ok');
    assert.equal(st.merged, false);
    assert.equal(st.defaultBranch, 'main');
    await git(['switch', '-q', 'main'], { cwd: app });
    await git(['merge', '-q', '--ff-only', 'fix-saddle'], { cwd: app });
    st = await madeForStatus(marks['fix-saddle']);
    assert.equal(st.merged, true);

    // Using a branch without making one marks nothing; removing the branch takes its mark with it.
    await markMadeFor([{ path: lib, branch: 'main', created: false }], { from: app, branch: 'other', prompt: 'x' });
    assert.deepEqual(Object.keys(await madeForBranches(new Repo(lib))), ['fix-saddle']);
    await git(['branch', '-D', 'fix-saddle'], { cwd: lib });
    assert.deepEqual(await madeForBranches(new Repo(lib)), {});
    assert.equal((await madeForStatus({ path: path.join(dir, 'nope'), name: 'nope', branch: 'x' })).state, 'missing');
    assert.equal(taskLine('x'.repeat(300)).length, 160);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Branch Space tags: written and read back; the last \":\" splits a project's name from its branch", () => {
  assert.equal(madeForTrailer('bike-fit', 'fix/saddle'), 'Branch-Space-Tags: made-for=bike-fit:fix/saddle');
  const v = tagsValue([{ kind: 'made-for', name: 'bike-fit', branch: 'fix/saddle' }, { kind: 'uses', name: 'my:lib', branch: 'x' }]);
  assert.equal(v, 'made-for=bike-fit:fix/saddle; uses=my%3Alib:x');
  assert.deepEqual(parseTags(v), [{ kind: 'made-for', name: 'bike-fit', branch: 'fix/saddle' }, { kind: 'uses', name: 'my:lib', branch: 'x' }]);
  assert.deepEqual(parseTags('nonsense; made-for=nobranch:; =x:y'), []);
  // (Written before names were escaped: the last ":" still splits them.)
  assert.deepEqual(parseTags('uses=my:lib:x'), [{ kind: 'uses', name: 'my:lib', branch: 'x' }]);
});

test("a branch pulled from elsewhere is known as made for another project from its commits' Branch Space tags", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    const app = await makeRepo(dir, 'app');
    const dataDir = path.join(dir, 'data');
    const deps = await openCopies({ choices: [{ path: lib, branch: 'main' }], branch: 'fix-saddle', dataDir });
    // Claude was told to end its commits there with the tag; one it forgot, and the one Branch Space makes itself.
    assert.match(copiesPrompt(deps, { project: 'app', branch: 'fix-saddle' }).join('\n'), /every commit you make in these copies.*`Branch-Space-Tags: made-for=app:fix-saddle`/);
    await git(['switch', '-q', '-c', 'fix-saddle'], { cwd: deps[0].copy });
    await commit(deps[0].copy, 'a.py', 'a', 'Saddle maths\n\nBranch-Space-Tags: made-for=app:fix-saddle');
    await commit(deps[0].copy, 'b.py', 'b', 'forgot the tag');
    fs.writeFileSync(path.join(deps[0].copy, 'c.py'), 'c');
    await closeCopies(deps, { branch: 'fix-saddle', project: 'app' });
    const { stdout: last } = await git(['log', '-1', '--format=%B', 'fix-saddle'], { cwd: lib });
    assert.match(last, /WIP: uncommitted changes left by Claude\n\nBranch-Space-Tags: made-for=app:fix-saddle/);

    // Someone else's copy: the branch arrives without the mark in git's settings, only with its commits.
    const other = path.join(dir, 'other');
    await git(['clone', '-q', lib, other]);
    await git(['branch', 'fix-saddle', 'origin/fix-saddle'], { cwd: other });
    const repo = new Repo(other);
    const branches = await repo.branches();
    let marks = await madeForBranches(repo, { branches, main: 'main', find: async (n) => (n === 'app' ? app : null) });
    assert.deepEqual(marks, { 'fix-saddle': { path: app, name: 'app', branch: 'fix-saddle', task: '', fromCommits: true } });
    // Without a project of that name on this computer: known by name only.
    marks = await madeForBranches(repo, { branches, main: 'main' });
    assert.equal(marks['fix-saddle'].path, null);
    assert.equal((await madeForStatus(marks['fix-saddle'])).state, 'unknown');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Claude is told where the copies are, and Python loads them first", () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'lib', 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'flat'), { recursive: true });
    const deps = [
      { name: 'lib', branch: 'fix', copy: path.join(dir, 'lib'), detached: false },
      { name: 'flat', branch: 'main', copy: path.join(dir, 'flat'), detached: true },
    ];
    const text = copiesPrompt(deps).join('\n');
    assert.match(text, new RegExp(`lib: \`${path.join(dir, 'lib')}\`, on its branch \`fix\``));
    assert.match(text, /flat: .*copy of its branch `main`.*git switch -c/);
    assert.match(text, /never switch branches/);
    assert.deepEqual(copiesPrompt([]), []);
    assert.deepEqual(copiesEnv(deps, { PYTHONPATH: '/old' }), {
      PYTHONPATH: [path.join(dir, 'lib', 'src'), path.join(dir, 'flat'), '/old'].join(path.delimiter),
    });
    assert.deepEqual(copiesEnv([], {}), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a new branch that got nothing is removed when the task is dropped', async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    const deps = await closeCopies(await openCopies({ choices: [{ path: lib, create: true, from: 'main' }, { path: lib, branch: 'main' }].slice(0, 1), branch: 'feature/z', dataDir: path.join(dir, 'data') }));
    assert.deepEqual(await dropUnused(deps), []);
    assert.equal(await new Repo(lib).branchExists('feature/z'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Claude's job works in its own copy of the other project, and its changes there are kept", async () => {
  const dir = tmp();
  const before = process.env.CLAUDE_BIN;
  const fake = path.join(dir, 'fake-claude.sh');
  // Writes a file into the first folder on PYTHONPATH (the copy) and notes what it was told.
  fs.writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
{ echo "pythonpath: $PYTHONPATH"; echo "args: $*"; } >> "${dir}/runs.log"
echo work > "${dir}/marker" && echo changed > "\${PYTHONPATH%%:*}/from-claude.txt"
echo '{"type":"result","result":"All done"}'
`,
    { mode: 0o755 },
  );
  process.env.CLAUDE_BIN = fake;
  try {
    const app = await makeRepo(dir, 'app');
    const lib = await makeRepo(dir, 'lib');
    const jobs = new Jobs(new Repo(app), path.join(dir, 'data'));
    const done = new Promise((resolve) => jobs.on('job', (j) => j.status !== 'running' && resolve(j)));
    const job = await jobs.start({ branch: 'feature/bike', base: 'main', prompt: 'Fit the bike', deps: [{ path: lib, create: true, from: 'main' }] });
    assert.equal(job.deps[0].branch, 'feature/bike');
    const copy = job.deps[0].copy;
    const finished = await done;
    assert.equal(finished.status, 'done');
    const log = fs.readFileSync(path.join(dir, 'runs.log'), 'utf8');
    assert.match(log, new RegExp(`pythonpath: ${copy}`));
    assert.match(log, /lib: .*on its branch `feature\/bike`/);
    assert.ok(!fs.existsSync(copy), 'the copy is removed afterwards');
    const files = (await git(['ls-tree', '--name-only', 'feature/bike'], { cwd: lib })).stdout;
    assert.match(files, /from-claude\.txt/, "Claude's change to lib is saved on its branch");
    assert.equal(await head(lib), 'main');
    assert.equal(finished.deps[0].seenSha, (await git(['rev-parse', 'feature/bike'], { cwd: lib })).stdout.trim());
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("changes that can't be saved stay in the copy instead of being removed", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    const opened = await openCopies({ choices: [{ path: lib, create: true, from: 'main' }], branch: 'feature/q', dataDir: path.join(dir, 'data') });
    fs.writeFileSync(path.join(opened[0].copy, 'x.txt'), 'x');
    // Git doesn't know who is committing, so the commit fails.
    await git(['config', '--unset', 'user.name'], { cwd: lib });
    await git(['config', '--unset', 'user.email'], { cwd: lib });
    await git(['config', 'user.useConfigOnly', 'true'], { cwd: lib });
    const saved = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_NOSYSTEM };
    process.env.GIT_CONFIG_GLOBAL = '/dev/null';
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    let dep;
    try {
      [dep] = await closeCopies(opened, { branch: 'feature/q' });
    } finally {
      if (saved.g === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = saved.g;
      if (saved.s === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
      else process.env.GIT_CONFIG_NOSYSTEM = saved.s;
    }
    assert.equal(dep.unsavedIn, opened[0].copy);
    assert.ok(fs.existsSync(path.join(opened[0].copy, 'x.txt')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("unsaved edits in the other project's own folder: tracked edits counted, ignored and untracked files not", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    await git(['branch', 'other'], { cwd: lib });
    assert.deepEqual(await ownFolder(lib), { open: 'main', unsaved: 0 });
    await commit(lib, '.gitignore', 'build/\n');
    fs.mkdirSync(path.join(lib, 'build'));
    fs.writeFileSync(path.join(lib, 'build', 'out.txt'), 'made by a build');
    assert.deepEqual(await ownFolder(lib), { open: 'main', unsaved: 0 }, 'ignored files are not unsaved changes');
    fs.writeFileSync(path.join(lib, 'README.md'), 'changed by hand');
    fs.writeFileSync(path.join(lib, 'new.txt'), 'a new file');
    const own = await ownFolder(lib);
    assert.deepEqual(own, { open: 'main', unsaved: 1 }, 'a new untracked file is not an unsaved edit');

    // Only a task working from the branch open there is warned (a new branch counts as working from its start).
    assert.equal(unsavedFor({ path: lib, branch: 'main' }, own), 1);
    assert.equal(unsavedFor({ path: lib, create: true, from: 'main' }, own), 1);
    assert.equal(unsavedFor({ path: lib, branch: 'other' }, own), 0);
    assert.equal(unsavedFor({ path: lib, create: true, from: 'other' }, own), 0);
    assert.equal(unsavedFor({ path: lib, skip: true }, own), 0);

    // On a bare commit, or not a project at all: nothing to warn about.
    await git(['switch', '-q', '--detach', 'other'], { cwd: lib });
    assert.equal((await ownFolder(lib)).open, null);
    assert.deepEqual(await ownFolder(path.join(dir, 'nowhere')), { open: null, unsaved: 0 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a job started while the other project's own folder had unsaved edits remembers it, and still starts", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    await git(['branch', 'fix'], { cwd: lib });
    const dataDir = path.join(dir, 'data');
    fs.writeFileSync(path.join(lib, 'README.md'), 'edited by hand, not saved');

    const onMain = await openCopies({ choices: [{ path: lib, branch: 'main' }], branch: 'feature/a', dataDir });
    assert.equal(onMain[0].ownUnsaved, 1);
    // The copy is made from the saved history only: it doesn't have the edit (which is why the person is told).
    assert.equal(fs.readFileSync(path.join(onMain[0].copy, 'README.md'), 'utf8'), 'hello');
    const onFix = await openCopies({ choices: [{ path: lib, branch: 'fix' }], branch: 'feature/b', dataDir });
    assert.equal(onFix[0].ownUnsaved, 0, 'another branch of lib: its folder\'s edits are unrelated');

    // The branch's card shows it later on, also after Claude is done.
    assert.equal((await depStatus(onMain[0], { running: true })).ownUnsaved, 1);
    const closed = await closeCopies(onMain, { branch: 'feature/a' });
    assert.equal((await depStatus(closed[0])).ownUnsaved, 1);
    assert.equal((await depStatus((await closeCopies(onFix, { branch: 'feature/b' }))[0])).ownUnsaved, 0);

    // Carrying on later looks again: the edits were saved in the meantime, so no warning this time.
    await git([...ID, 'commit', '-q', '-am', 'saved'], { cwd: lib });
    const again = await reopenCopies({ deps: closed, branch: 'feature/a', dataDir });
    assert.equal(again[0].ownUnsaved, 0);
    await closeCopies(again, { save: false });
    // The folder itself is never touched.
    assert.equal(await head(lib), 'main');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- files and folders git doesn't keep, brought into the other project's copy (see bringAlong.js) -----------------

/** A linked project `lib` whose .gitignore keeps out .env and data/, both present in its own folder. */
async function libWithLocalFiles(dir) {
  const lib = await makeRepo(dir, 'lib');
  await commit(lib, '.gitignore', '.env\ndata/\nnode_modules/\n');
  fs.writeFileSync(path.join(lib, '.env'), 'TOKEN=lib\n');
  fs.mkdirSync(path.join(lib, 'data'));
  fs.writeFileSync(path.join(lib, 'data', 'big.bin'), 'BIG');
  return lib;
}

test("the other project's copy gets its chosen files and folders git doesn't keep, and they are taken out again", async () => {
  const dir = tmp();
  try {
    const lib = await libWithLocalFiles(dir);
    const items = [{ path: '.env', mode: 'copy' }, { path: 'data', mode: 'share' }];
    const asked = [];
    const bringAlongFor = (p) => {
      asked.push(p);
      return items;
    };
    const deps = await openCopies({ choices: [{ path: lib, create: true, from: 'main' }], branch: 'feature/bike', dataDir: path.join(dir, 'data'), bringAlongFor });
    assert.deepEqual(asked, [lib]);
    const copy = deps[0].copy;
    assert.equal(fs.readFileSync(path.join(copy, '.env'), 'utf8'), 'TOKEN=lib\n');
    assert.ok(fs.lstatSync(path.join(copy, 'data')).isSymbolicLink(), 'a shared folder is a link to the real one');
    // Something already there is never replaced: reopening brings nothing over it.
    fs.writeFileSync(path.join(copy, '.env'), 'TOKEN=changed-in-copy\n');
    const again = await reopenCopies({ deps, branch: 'feature/bike', dataDir: path.join(dir, 'data'), bringAlongFor });
    assert.equal(fs.readFileSync(path.join(again[0].copy, '.env'), 'utf8'), 'TOKEN=changed-in-copy\n');

    // Claude is told what was brought into that copy.
    const prompt = copiesPrompt(again).join('\n');
    assert.match(prompt, /brought into this copy of lib from lib's own folder/);
    assert.match(prompt, /Copied .*`\.env`/);
    assert.match(prompt, /Shared .*`data`/);

    // Claude's work there; afterwards nothing brought along is saved into lib's branch, and the real data stays.
    fs.writeFileSync(path.join(copy, 'work.txt'), 'made');
    fs.writeFileSync(path.join(copy, 'data', 'new.csv'), 'written through the shared link');
    const closed = await closeCopies(again, { branch: 'feature/bike' });
    assert.ok(!fs.existsSync(copy), 'the copy is removed');
    const files = (await git(['ls-tree', '-r', '--name-only', closed[0].branch], { cwd: lib })).stdout.split('\n').filter(Boolean);
    assert.ok(files.includes('work.txt'), "Claude's work is saved");
    for (const f of files) assert.ok(!/^(\.env|data)/.test(f), `${f} must not be saved into lib's branch`);
    assert.equal(fs.readFileSync(path.join(lib, '.env'), 'utf8'), 'TOKEN=lib\n');
    assert.equal(fs.readFileSync(path.join(lib, 'data', 'big.bin'), 'utf8'), 'BIG', 'the real shared data is never deleted');
    assert.ok(fs.existsSync(path.join(lib, 'data', 'new.csv')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a copied file that git doesn't ignore is still never saved into the other project's branch", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    fs.writeFileSync(path.join(lib, 'local.cfg'), 'never added');
    const deps = await openCopies({ choices: [{ path: lib, branch: 'main' }], branch: 'feature/x', dataDir: path.join(dir, 'data'), bringAlongFor: () => ['local.cfg'] });
    const copy = deps[0].copy;
    assert.ok(deps[0].detached, "main is open in lib's own folder");
    fs.writeFileSync(path.join(copy, 'local.cfg'), 'changed by Claude');
    const closed = await closeCopies(deps, { branch: 'feature/x' });
    // Nothing else changed, so no branch is made for it at all.
    assert.equal(closed[0].branch, 'main');
    assert.equal((await git(['branch', '--list', 'feature/x'], { cwd: lib })).stdout.trim(), '');
    assert.equal(fs.readFileSync(path.join(lib, 'local.cfg'), 'utf8'), 'never added');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Claude's job: the other project's own Branch Space list is used, else the one set for it in this project", async () => {
  const dir = tmp();
  const before = process.env.CLAUDE_BIN;
  const fake = path.join(dir, 'fake-claude.sh');
  // Notes what the copy of lib (first on PYTHONPATH) holds, and what Claude was told.
  fs.writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
lib="\${PYTHONPATH%%:*}"
{ echo "env: $(cat "$lib/.env" 2>/dev/null)"; echo "data: $(cat "$lib/data/big.bin" 2>/dev/null)"; echo "args: $*"; } >> "${dir}/runs.log"
echo '{"type":"result","result":"All done"}'
`,
    { mode: 0o755 },
  );
  process.env.CLAUDE_BIN = fake;
  try {
    const { saveBringAlong, saveLinkedBringAlong } = await import('./bringAlong.js');
    const app = await makeRepo(dir, 'app');
    const lib = await libWithLocalFiles(dir);
    const appData = path.join(dir, 'app-data');
    const libData = path.join(dir, 'lib-data');
    const jobs = new Jobs(new Repo(app), appData);
    jobs.ownDataDirFor = (p) => (path.resolve(p) === lib ? libData : null);
    const run = async (branch) => {
      const done = new Promise((resolve) => {
        const on = (j) => {
          if (j.branch === branch && j.status !== 'running') {
            jobs.off('job', on);
            resolve(j);
          }
        };
        jobs.on('job', on);
      });
      await jobs.start({ branch, base: 'main', prompt: 'Fit the bike', deps: [{ path: lib, branch: 'main' }] });
      return done;
    };

    // Set here for lib (lib has no list of its own): only .env.
    saveLinkedBringAlong(appData, lib, ['.env']);
    let job = await run('feature/one');
    assert.equal(job.status, 'done', job.summary);
    let log = fs.readFileSync(path.join(dir, 'runs.log'), 'utf8');
    assert.match(log, /env: TOKEN=lib\ndata: \n/);
    assert.match(log, /brought into this copy of lib/);

    // lib's own Settings list wins once it has one.
    fs.rmSync(path.join(dir, 'runs.log'));
    saveBringAlong(libData, ['data'], lib);
    job = await run('feature/two');
    assert.equal(job.status, 'done', job.summary);
    log = fs.readFileSync(path.join(dir, 'runs.log'), 'utf8');
    assert.match(log, /env: \ndata: BIG\n/);
    assert.equal(fs.readFileSync(path.join(lib, 'data', 'big.bin'), 'utf8'), 'BIG');
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- How this project points at another project's own folder (see depLinks.js) ---------------------------------

/** A folder layout: { 'a/b.txt': 'text', 'a/link': { link: '/target' } }. */
function lay(root, files) {
  for (const [rel, v] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (v && typeof v === 'object') fs.symlinkSync(v.link, abs);
    else fs.writeFileSync(abs, v);
  }
}

/** Every file and link under `root`, with contents / targets, to show nothing changed. */
function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const rel = path.relative(root, abs);
      if (e.isSymbolicLink()) out[rel] = `-> ${fs.readlinkSync(abs)}`;
      else if (e.isDirectory()) walk(abs);
      else out[rel] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk(root);
  return out;
}

/** A project `app` that uses `bike-fit`, its own folder, and the task's copy of it. */
function linkedSetup(dir) {
  const own = path.join(dir, 'app');
  const lib = path.join(dir, 'bike-fit');
  const copy = path.join(dir, 'data', 'deps', 'feature_x', 'bike-fit');
  lay(lib, { 'package.json': '{"name":"bike-fit","main":"index.js"}', 'index.js': 'module.exports = "real";', 'src/bike_fit/__init__.py': 'WHERE = "real"' });
  lay(copy, { 'package.json': '{"name":"bike-fit","main":"index.js"}', 'index.js': 'module.exports = "copy";', 'src/bike_fit/__init__.py': 'WHERE = "copy"' });
  const deps = [{ path: lib, name: 'bike-fit', branch: 'main', copy, detached: false }];
  return { own, lib, copy, deps };
}

test('npm link and "file:" dependencies to the real folder are found, and Claude is told to point at the copy', () => {
  const dir = tmp();
  try {
    const { own, lib, copy, deps } = linkedSetup(dir);
    const work = path.join(dir, 'work');
    lay(own, { 'package.json': JSON.stringify({ dependencies: { 'bike-fit': 'file:../bike-fit', other: '^1.0.0' } }) });
    lay(work, {
      'package.json': JSON.stringify({ dependencies: { 'bike-fit': 'file:../bike-fit' }, devDependencies: { '@cy/saddle': 'link:../bike-fit/' } }),
      'node_modules/bike-fit': { link: lib },
      'node_modules/other/index.js': '',
      'node_modules/@cy/wheel': { link: path.join(dir, 'elsewhere') },
      'node_modules/@cy/copylink': { link: copy }, // already the copy: nothing to say
    });
    const before = { own: snapshot(own), lib: snapshot(lib), work: snapshot(work) };
    const links = findLinks({ folders: [work, own], deps, base: [own] });
    assert.deepEqual(
      links.map((l) => [l.kind, l.name, path.relative(dir, l.folder)]).sort(),
      [
        ['node-file', '@cy/saddle', 'work'], // ../bike-fit/ read from the project's own folder (the job's folder is elsewhere)
        ['node-file', 'bike-fit', 'work'],
        ['node-link', 'bike-fit', 'work'],
      ],
    );
    const [dep] = withLinks(deps, { work, own });
    const text = copiesPrompt([dep], { work }).join('\n');
    // The link in the job's folder: what it is, and the exact command (its node_modules is its own).
    assert.match(text, /In this folder, `node_modules\/bike-fit` is a link \(npm link\) to bike-fit's own folder/);
    assert.ok(text.includes(`rm -rf node_modules/bike-fit && ln -s ${copy} node_modules/bike-fit`), text);
    assert.match(text, /mkdir -p node_modules\/@cy && rm -rf node_modules\/@cy\/saddle/);
    // The "file:" line for a package that is a link already isn't repeated.
    assert.equal(text.match(/In this folder, package.json installs `bike-fit`/), null);
    // The same package found again in the project's own folder isn't repeated; one only there is named as there.
    assert.equal(text.match(/In the project's own folder/), null);
    const ownOnly = copiesPrompt(withLinks(deps, { work: path.join(dir, 'none'), own }), { work: path.join(dir, 'none') }).join('\n');
    assert.match(ownOnly, /In the project's own folder .* package.json installs `bike-fit` from `file:..\/bike-fit`.*never `npm link` or install/);
    assert.doesNotMatch(text, /for example `pip install -e`/); // the general hint is replaced
    assert.deepEqual({ own: snapshot(own), lib: snapshot(lib), work: snapshot(work) }, before); // nothing changed
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("with node_modules shared with the project's own folder, Claude's command loads the copy and changes nothing shared", () => {
  const dir = tmp();
  try {
    const { own, lib, copy, deps } = linkedSetup(dir);
    const work = path.join(dir, 'work');
    lay(own, { 'node_modules/bike-fit': { link: lib }, 'node_modules/other/index.js': 'module.exports = "other";', 'node_modules/.bin/tool': '' });
    lay(work, { 'node_modules': { link: path.join(own, 'node_modules') } }); // brought along as shared
    const [dep] = withLinks(deps, { work, own });
    assert.equal(dep.links.find((l) => l.folder === work)?.shared, true);
    const text = copiesPrompt([dep], { work }).join('\n');
    assert.match(text, /node_modules is shared with the project's own folder: change nothing inside it/);
    const command = text.split('\n').find((l) => l.includes('shared with')).match(/`(rm node_modules && [^`]+)`/)[1];
    const before = snapshot(own);
    const load = (m) => execFileSync(process.execPath, ['-e', `console.log(require(${JSON.stringify(m)}))`], { cwd: work, encoding: 'utf8' }).trim();
    assert.equal(load('bike-fit'), 'real');
    execFileSync('sh', ['-c', command], { cwd: work });
    assert.equal(load('bike-fit'), 'copy'); // what Claude runs now loads the copy…
    assert.equal(load('other'), 'other'); // …and the other packages still load
    assert.deepEqual(snapshot(own), before); // the shared installation is untouched
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('editable Python installs of the real folder are found, and Claude is told the copy comes first', () => {
  const dir = tmp();
  try {
    const { own, lib, copy, deps } = linkedSetup(dir);
    const site = path.join(own, '.venv', 'lib', 'python3.12', 'site-packages');
    lay(own, {
      '.venv/pyvenv.cfg': 'home = /usr/bin',
      '.venv/lib/python3.12/site-packages/__editable__.bike_fit-0.1.pth': `${path.join(lib, 'src')}\n`,
      '.venv/lib/python3.12/site-packages/bike_fit-0.1.dist-info/direct_url.json': JSON.stringify({ url: `file://${lib}`, dir_info: { editable: true } }),
      '.venv/lib/python3.12/site-packages/__editable___saddle_0_2_finder.py': `MAPPING = {'saddle': '${path.join(lib, 'src', 'saddle')}'}`,
      '.venv/lib/python3.12/site-packages/other.pth': '/somewhere/else\nimport os\n',
    });
    const [dep] = withLinks(deps, { work: null, own });
    assert.deepEqual(dep.links.map((l) => [l.kind, l.name, path.relative(site, l.where)]).sort(), [
      ['python-editable', 'bike_fit', '__editable__.bike_fit-0.1.pth'],
      ['python-editable', 'bike_fit', path.join('bike_fit-0.1.dist-info', 'direct_url.json')],
      ['python-editable', 'saddle', '__editable___saddle_0_2_finder.py'],
    ].filter((x, i, a) => a.findIndex((y) => y[0] === x[0] && y[1] === x[1]) === i));
    const text = copiesPrompt([dep], { work: path.join(dir, 'work') }).join('\n');
    assert.match(text, /`bike_fit` is installed editable \(`pip install -e`\) from bike-fit's own folder/);
    assert.ok(text.includes(`print(bike_fit.__file__)"\` (it should be under \`${copy}\`)`), text);
    assert.match(text, /Don't run `pip install` for bike-fit/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Cargo path dependencies and go.mod replace lines to the real folder get their own instructions', () => {
  const dir = tmp();
  try {
    const { own, copy, deps } = linkedSetup(dir);
    const work = path.join(dir, 'work');
    lay(work, {
      'Cargo.toml': '[dependencies]\nserde = "1"\nbike-fit = { path = "../bike-fit", version = "0.1" }\n',
      'go.mod': 'module example.com/app\n\nrequire example.com/bikefit v0.1.0\n\nreplace example.com/bikefit => ../bike-fit\n',
    });
    const [dep] = withLinks(deps, { work, own });
    assert.deepEqual(dep.links.map((l) => [l.kind, l.name]), [['cargo-path', 'bike-fit'], ['go-replace', 'example.com/bikefit']]);
    const text = copiesPrompt([dep], { work }).join('\n');
    assert.match(text, /Cargo.toml takes `bike-fit` from `path = "..\/bike-fit"`.*git checkout -- Cargo.toml Cargo.lock/);
    assert.ok(text.includes(`-replace=example.com/bikefit=${copy}`), text);
    assert.match(text, /go test -modfile=.*go.copy.mod \.\/\.\.\./);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with nothing pointing at the real folder, Claude gets the general hint', () => {
  const dir = tmp();
  try {
    const { own, deps } = linkedSetup(dir);
    lay(own, { 'package.json': '{"dependencies":{"left-pad":"^1"}}', 'node_modules/left-pad/index.js': '' });
    const [dep] = withLinks(deps, { work: path.join(dir, 'missing'), own });
    assert.deepEqual(dep.links, []);
    const text = copiesPrompt([dep]).join('\n');
    assert.match(text, /If one of them is installed as a package .*PYTHONPATH already points at the copies/);
    assert.deepEqual(withLinks([], { own }), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("commands that name the real folder are noticed, and the branch's card says so", () => {
  const dep = { path: '/work/bike-fit', name: 'bike-fit', branch: 'main', state: 'ok' };
  assert.equal(namesOwnFolder('cd /work/bike-fit && npm test', dep), true);
  assert.equal(namesOwnFolder('python "/work/bike-fit/src/x.py"', dep), true);
  assert.equal(namesOwnFolder('ls /work/bike-fitter', dep), false);
  assert.equal(namesOwnFolder('cd /data/deps/feature_x/bike-fit && npm test', dep), false);
  assert.equal(depText(dep).notice, null);
  const t = depText({ ...dep, touchedOwn: 2 }, { branch: 'feature/x' });
  assert.match(t.notice, /Claude ran 2 commands in or on bike-fit's own folder rather than its copy/);
  assert.match(t.title, /check nothing there changed/);
});

test("a job counts Claude's commands that use a linked project's own folder", () => {
  const jobs = Object.create(Jobs.prototype);
  const job = { deps: [{ path: '/work/bike-fit', name: 'bike-fit' }] };
  jobs.noteOwnFolder(job, { type: 'tool_use', name: 'Bash', input: { command: 'cd /work/bike-fit && git status' } });
  jobs.noteOwnFolder(job, { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } });
  jobs.noteOwnFolder(job, { type: 'tool_use', name: 'Read', input: { file_path: '/work/bike-fit/x' } });
  assert.equal(job.deps[0].touchedOwn, 1);
});

test('with an editable install of the real folder, Python run with the copies first loads the copy', (t) => {
  try {
    execFileSync('python3', ['--version']);
  } catch {
    t.skip('no python3 here');
    return;
  }
  const dir = tmp();
  try {
    const { own, lib, deps } = linkedSetup(dir);
    const site = path.join(own, 'site');
    lay(own, { 'site/__editable__.bike_fit-0.1.pth': `${path.join(lib, 'src')}\n` });
    const run = (env) =>
      execFileSync('python3', ['-c', `import site; site.addsitedir(${JSON.stringify(site)}); import bike_fit; print(bike_fit.WHERE)`], {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, ...env },
      }).trim();
    assert.equal(run({}), 'real');
    assert.equal(run(copiesEnv(deps, {})), 'copy');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("names with ';', '=', ':' or '%' in them survive a Branch Space tag", () => {
  const odd = [{ kind: 'made-for', name: 'a;b=c:d%e', branch: 'fix;x=y' }, { kind: 'uses', name: 'plain', branch: 'p%3B' }];
  const v = tagsValue(odd);
  assert.equal(v.split('; ').length, 2, 'still two tags');
  assert.deepEqual(parseTags(v), odd);
  assert.deepEqual(parseTags(madeForTrailer('x\ny', 'b').replace(/^Branch-Space-Tags: /, '')), [{ kind: 'made-for', name: 'x\ny', branch: 'b' }]);
});

test("the made-for tags of all branches are found with one search, the newest tag each branch has", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    const repo = new Repo(lib);
    // Many branches with no tags at all: nothing found, and only one search through history.
    for (let i = 0; i < 30; i++) {
      await git(['switch', '-q', '-c', `plain-${i}`, 'main'], { cwd: lib });
      await commit(lib, `p${i}.txt`, 'p');
    }
    await git(['switch', '-q', 'main'], { cwd: lib });
    let calls = 0;
    const counting = { path: repo.path, run: (args, o) => { calls++; return repo.run(args, o); } };
    let branches = await repo.branches();
    const mainTip = branches.find((b) => b.name === 'main').sha;
    assert.deepEqual(await madeForInCommits(counting, branches, mainTip), {});
    assert.equal(calls, 1, 'one git search for 30 branches');
    assert.deepEqual(await madeForInCommits(counting, branches, mainTip), {});
    assert.equal(calls, 1, 'kept while nothing moved');

    // Two tagged branches, one built on the other: each gets its own newest tag; a tag already in main counts for none.
    await commit(lib, 'm.txt', 'm', 'in main\n\nBranch-Space-Tags: made-for=old:done');
    await git(['switch', '-q', '-c', 'first', 'main'], { cwd: lib });
    await commit(lib, 'a.txt', 'a', 'a\n\nBranch-Space-Tags: made-for=app:one');
    await git(['switch', '-q', '-c', 'second'], { cwd: lib });
    await commit(lib, 'b.txt', 'b', 'b\n\nBranch-Space-Tags: made-for=app:two');
    await commit(lib, 'c.txt', 'c', 'no tag');
    await git(['switch', '-q', 'main'], { cwd: lib });
    branches = await repo.branches();
    calls = 0;
    const found = await madeForInCommits(counting, branches, branches.find((b) => b.name === 'main').sha);
    assert.deepEqual(found, { first: { name: 'app', branch: 'one' }, second: { name: 'app', branch: 'two' } });
    assert.ok(calls <= 3, `one search plus one question per tagged commit (${calls})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a project known by name only: one of that name, the one that uses this project, or none when it can't tell", async () => {
  const list = [{ name: 'app', path: '/a/app' }, { name: 'lib', path: '/a/lib' }, { name: 'app', path: '/a/app/' }];
  assert.deepEqual(await projectNamed('app', list), { path: '/a/app', several: false }, 'the same folder twice is one');
  assert.deepEqual(await projectNamed('nope', list), { path: null, several: false });
  const two = [...list, { name: 'app', path: '/b/app' }];
  assert.deepEqual(await projectNamed('app', two), { path: null, several: true });
  assert.deepEqual(await projectNamed('app', two, (p) => p === '/b/app'), { path: '/b/app', several: false });
  assert.deepEqual(await projectNamed('app', two, () => true), { path: null, several: true }, 'both use it: still unsure');
});

test("the page's 'made for' state and a PR's tag line are put together from the marks, tags and the job's copies", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    const app = await makeRepo(dir, 'app');
    const deps = await openCopies({ choices: [{ path: lib, branch: 'main' }], branch: 'fix-saddle', dataDir: path.join(dir, 'data') });
    await commit(deps[0].copy, 'saddle.py', 'x = 1', 'saddle');
    const closed = await closeCopies(deps, { branch: 'fix-saddle', project: 'app' });
    await markMadeFor(closed, { from: app, fromName: 'app', branch: 'fix-saddle', prompt: 'Fix the saddle' });
    await git(['switch', '-q', '-c', 'fix-saddle'], { cwd: app });
    await commit(app, 'use.py', 'import lib');
    await git(['switch', '-q', 'main'], { cwd: app });

    const repo = new Repo(lib);
    const branches = await repo.branches();
    const names = branches.map((b) => b.name);
    let st = await madeForState(repo, { names, branches, main: 'main', openIdFor: (p) => (p === path.resolve(app) ? 'app-id' : null) });
    assert.deepEqual(Object.keys(st), ['fix-saddle']);
    assert.equal(st['fix-saddle'].state, 'ok');
    assert.equal(st['fix-saddle'].openId, 'app-id');
    assert.equal(st['fix-saddle'].finishedHere, false);
    assert.equal(st['fix-saddle'].task, 'Fix the saddle');
    st = await madeForState(repo, { names, branches, main: 'main', finished: new Set(['fix-saddle']) });
    assert.equal(st['fix-saddle'].finishedHere, true);
    assert.deepEqual(await madeForState(repo, { names: ['main'], branches, main: 'main' }), {}, 'only branches still here');

    // lib's PR for fix-saddle says what it was made for; app's PR says which branch of lib its work needs.
    assert.equal(await prTagsFor(repo, { branch: 'fix-saddle', main: 'main' }), 'made-for=app:fix-saddle');
    assert.equal(await prTagsFor(new Repo(app), { branch: 'fix-saddle', main: 'main', deps: closed }), 'uses=lib:fix-saddle');
    assert.equal(await prTagsFor(new Repo(app), { branch: 'fix-saddle', main: 'main', deps: [{ name: 'lib', branch: 'main', mainLine: true }] }), '', 'the main line is not worth a tag');

    // The setting: on unless turned off, kept in the project's git settings.
    assert.equal(await tagsOn(repo), true);
    await setTagsOn(repo, false);
    assert.equal(await tagsOn(repo), false);
    await setTagsOn(repo, true);
    assert.equal(await tagsOn(repo), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Claude switching the main-line copy onto the main line itself: its work goes on a new branch, the main line is put back", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    await git(['switch', '-q', '-c', 'elsewhere'], { cwd: lib }); // main is free, so Claude can switch onto it
    const startMain = (await git(['rev-parse', 'main'], { cwd: lib })).stdout.trim();
    const deps = await openCopies({ choices: [{ path: lib, branch: 'main' }], branch: 'feature/x', dataDir: path.join(dir, 'data') });
    const copy = deps[0].copy;
    await git(['switch', '-q', 'main'], { cwd: copy });
    await commit(copy, 'one.py', '1', 'committed on main');
    fs.writeFileSync(path.join(copy, 'two.py'), '2'); // and left unsaved
    const [after] = await closeCopies(deps, { branch: 'feature/x', project: 'app' });
    assert.equal(after.branch, 'feature/x');
    assert.equal(after.created, true);
    assert.equal(after.mainLine, false);
    assert.equal((await git(['rev-parse', 'main'], { cwd: lib })).stdout.trim(), startMain, 'main is where it was');
    const files = (await git(['ls-tree', '--name-only', 'feature/x'], { cwd: lib })).stdout.split('\n').filter(Boolean);
    assert.deepEqual(files, ['README.md', 'one.py', 'two.py']);
    assert.match((await git(['log', '-1', '--format=%B', 'feature/x'], { cwd: lib })).stdout, /Branch-Space-Tags: made-for=app:feature\/x/);

    // On the main line but nothing changed: nothing is made.
    const again = await openCopies({ choices: [{ path: lib, branch: 'main' }], branch: 'feature/y', dataDir: path.join(dir, 'data') });
    await git(['switch', '-q', 'main'], { cwd: again[0].copy });
    const [same] = await closeCopies(again, { branch: 'feature/y' });
    assert.equal(same.branch, 'main');
    assert.equal(await new Repo(lib).branchExists('feature/y'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a finished job saves Claude's unsaved work in the other project with the tag, unless the project turned tags off", async () => {
  const dir = tmp();
  const before = process.env.CLAUDE_BIN;
  const fake = path.join(dir, 'fake-claude.sh');
  // Leaves an unsaved file in the copy of lib (the first folder on PYTHONPATH) and notes what it was told.
  fs.writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
echo "args: $*" >> "${dir}/runs.log"
echo changed > "\${PYTHONPATH%%:*}/left.txt"
echo '{"type":"result","result":"All done"}'
`,
    { mode: 0o755 },
  );
  process.env.CLAUDE_BIN = fake;
  try {
    const app = await makeRepo(dir, 'app');
    const lib = await makeRepo(dir, 'lib');
    const jobs = new Jobs(new Repo(app), path.join(dir, 'data'));
    jobs.projectName = () => 'bike-fit';
    const run = async (branch) => {
      const done = new Promise((resolve) => {
        const on = (j) => {
          if (j.branch === branch && j.status !== 'running') {
            jobs.off('job', on);
            resolve(j);
          }
        };
        jobs.on('job', on);
      });
      await jobs.start({ branch, base: 'main', prompt: 'Fit the bike', deps: [{ path: lib, create: true, from: 'main' }] });
      return done;
    };
    let job = await run('feature/on');
    assert.equal(job.status, 'done', job.summary);
    assert.match((await git(['log', '-1', '--format=%B', 'feature/on'], { cwd: lib })).stdout, /\n\nBranch-Space-Tags: made-for=bike-fit:feature\/on\s*$/);
    assert.match(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8'), /Branch-Space-Tags: made-for=bike-fit:feature\/on/, 'Claude is told to add it');
    // The mark in lib's own git settings: lib's page shows what the branch was made for.
    assert.equal((await madeForBranches(new Repo(lib)))['feature/on'].name, 'bike-fit');

    fs.rmSync(path.join(dir, 'runs.log'));
    jobs.tagsOn = false;
    job = await run('feature/off');
    assert.equal(job.status, 'done', job.summary);
    assert.doesNotMatch((await git(['log', '-1', '--format=%B', 'feature/off'], { cwd: lib })).stdout, /Branch-Space-Tags/);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8'), /Branch-Space-Tags/);
    assert.equal((await madeForBranches(new Repo(lib)))['feature/off'].name, 'bike-fit', 'the local mark is kept either way');
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a Node project's copy isn't given its node_modules; Claude is told to install from the lock file", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    await commit(lib, '.gitignore', 'node_modules/\n');
    await commit(lib, 'package.json', '{"name":"lib"}\n');
    await commit(lib, 'package-lock.json', '{"lockfileVersion":3}\n');
    fs.mkdirSync(path.join(lib, 'node_modules'));
    fs.writeFileSync(path.join(lib, 'node_modules', 'x.js'), 'x');
    const items = [{ path: 'node_modules', mode: 'share' }];
    const deps = await openCopies({ choices: [{ path: lib, create: true, from: 'main' }], branch: 'feature/n', dataDir: path.join(dir, 'data'), bringAlongFor: () => items });
    assert.ok(!fs.existsSync(path.join(deps[0].copy, 'node_modules')), "lib's node_modules is not shared in");
    assert.match(copiesPrompt(deps).join('\n'), /lib's copy has no node_modules yet.*npm ci.*Never install into lib's own folder/);
    await closeCopies(deps, { branch: 'feature/n' });
    assert.ok(fs.existsSync(path.join(lib, 'node_modules', 'x.js')), "lib's own node_modules is untouched");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("another project's Node, Cargo and Go tools: Claude is told how to build and test in its copy", () => {
  const dir = tmp();
  try {
    const copy = path.join(dir, 'lib copy');
    fs.mkdirSync(path.join(copy, 'web'), { recursive: true });
    fs.writeFileSync(path.join(copy, 'Cargo.toml'), '[package]\nname = "lib"\n');
    fs.writeFileSync(path.join(copy, 'go.mod'), 'module lib\n');
    fs.writeFileSync(path.join(copy, 'web', 'package.json'), '{"scripts":{"test":"x"}}');
    fs.writeFileSync(path.join(copy, 'web', 'package-lock.json'), '{"lockfileVersion":3}');
    const text = copiesPrompt([{ name: 'lib', path: path.join(dir, 'lib'), copy, branch: 'main' }]).join('\n');
    assert.match(text, /lib is a Rust \(Cargo\) project.*`cd '[^']*lib copy' && cargo test`/);
    assert.match(text, /lib is a Go project.*`cd '[^']*lib copy' && go test \.\/\.\.\.`/);
    assert.match(text, /lib is a Node \(npm\) project in `web\/`.*`cd '[^']*lib copy\/web' && npm run test`/);
    assert.match(text, /never install globally \(no `cargo install`/);
    const plain = path.join(dir, 'plain');
    fs.mkdirSync(plain);
    assert.doesNotMatch(copiesPrompt([{ name: 'plain', path: plain, copy: plain, branch: 'main' }]).join('\n'), /plain is a/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
