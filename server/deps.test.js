// Run with: npm test — each task's own copy of the projects this one uses (server/deps.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';
import { cleanChoices, choicesFor, openCopies, closeCopies, reopenCopies, depStatus, copiesPrompt, copiesEnv, dropUnused, ownFolder, unsavedFor } from './deps.js';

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

test("every linked project gets a choice: the task's own, else its main line", async () => {
  const dir = tmp();
  try {
    const lib = await makeRepo(dir, 'lib');
    const other = await makeRepo(dir, 'other');
    await git(['branch', '-m', 'main', 'master'], { cwd: other });
    const gone = path.join(dir, 'gone');
    assert.deepEqual(await choicesFor([{ path: lib, branch: 'fix' }], [lib, other, gone]), [
      { path: lib, branch: 'fix' },
      { path: other, branch: 'master' },
    ]);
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
    assert.equal((await depStatus(dep, { running: true })).state, 'in-use');

    // Someone adds to it afterwards.
    await git(['switch', '-q', 'feature/x'], { cwd: lib });
    await commit(lib, 'b.txt', 'b');
    await commit(lib, 'c.txt', 'c');
    s = await depStatus(dep);
    assert.equal(s.state, 'moved');
    assert.equal(s.newCommits, 2);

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

test("unsaved edits in the other project's own folder: counted, ignoring files git ignores", async () => {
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
    assert.deepEqual(own, { open: 'main', unsaved: 2 });

    // Only a task working from the branch open there is warned (a new branch counts as working from its start).
    assert.equal(unsavedFor({ path: lib, branch: 'main' }, own), 2);
    assert.equal(unsavedFor({ path: lib, create: true, from: 'main' }, own), 2);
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
