// Run with: npm test
// Commands and tasks of one project use a chosen branch of another open project installed in its environment
// (see runDeps.js): picked per branch or per command, run from a copy (never switching that project's own folder),
// shown on the card before running and recorded with the run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { Jobs } from './jobs.js';
import { RunDeps, installedFrom, sameDeps, usedNote, runDepsPrompt, withoutDep, COPY_DAYS } from './runDeps.js';
import { jobsNote } from './chatJobs.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });
const hasPython = (() => {
  try {
    execFileSync('python3', ['-c', 'print(1)'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/**
 * A temporary world: the library `lib` (a src-layout Python package whose VERSION says which branch it is on, with
 * the branch feature/rescale), the analysis project `app`, and a venv that has the library installed editable from
 * the library's own folder.
 */
async function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-rundeps-'));
  const lib = path.join(dir, 'lib');
  fs.mkdirSync(path.join(lib, 'src', 'libpkg'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: lib });
  fs.writeFileSync(path.join(lib, 'src', 'libpkg', '__init__.py'), "VERSION = 'main'\n");
  await git(['add', '.'], { cwd: lib });
  await commit(lib, 'library');
  await git(['switch', '-q', '-c', 'feature/rescale'], { cwd: lib });
  fs.writeFileSync(path.join(lib, 'src', 'libpkg', '__init__.py'), "VERSION = 'rescale'\n");
  await git(['add', '.'], { cwd: lib });
  await commit(lib, 'rescaled');
  await git(['switch', '-q', 'main'], { cwd: lib });

  const app = path.join(dir, 'app');
  fs.mkdirSync(app);
  await git(['init', '-q', '-b', 'main'], { cwd: app });
  fs.writeFileSync(path.join(app, 'README.md'), 'analysis');
  await git(['add', '.'], { cwd: app });
  await commit(app, 'first');

  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  await git(['init', '-q', '-b', 'main'], { cwd: other });

  // The person's venv, with the library installed editable (as pip does: a .pth line naming its src folder).
  const prefix = path.join(dir, 'venv');
  const site = path.join(prefix, 'lib', 'python3.11', 'site-packages');
  fs.mkdirSync(site, { recursive: true });
  fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(site, '__editable__.libpkg-0.1.pth'), `${path.join(lib, 'src')}\n`);
  const env = { kind: 'venv', folder: prefix, prefix, python: path.join(prefix, 'bin', 'python'), found: true };
  const candidates = () => [{ path: lib, name: 'lib', linked: true }, { path: other, name: 'other' }];
  const data = path.join(dir, 'data');
  const runDeps = (opts = {}) => new RunDeps(data, { candidates, projectEnv: () => env, projectPath: app, ...opts });
  return { dir, lib, app, other, env, site, data, candidates, runDeps, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const head = async (cwd) => (await git(['rev-parse', 'HEAD'], { cwd })).stdout.trim();
const onBranch = async (cwd) => (await git(['symbolic-ref', '--short', 'HEAD'], { cwd })).stdout.trim();

test('other open projects installed straight from their folder into the environment count as dependencies', async () => {
  const w = await world();
  try {
    assert.deepEqual(installedFrom({ env: w.env, candidates: [w.lib, w.other] }), [w.lib]);
    assert.deepEqual(installedFrom({ env: null, candidates: [w.lib] }), [], 'no environment, nothing to look in');
    const rd = w.runDeps();
    assert.deepEqual(rd.list('main').map((d) => d.name), ['lib'], 'the project not installed there is no dependency');
    // A project chosen for a branch counts too, even if it isn't installed there.
    rd.set('main', w.other, 'main');
    assert.deepEqual(rd.list('main').map((d) => d.name).sort(), ['lib', 'other']);
  } finally {
    w.cleanup();
  }
});

test('each branch has its own choice, kept across restarts; new branches start with the choice of the one they come from', async () => {
  const w = await world();
  try {
    const rd = w.runDeps();
    assert.deepEqual(rd.plan('feature/a').map((d) => [d.name, d.use, d.chosen]), [['lib', null, null]], 'the default: its own folder as it is');
    rd.set('feature/a', w.lib, 'feature/rescale');
    assert.deepEqual(rd.plan('feature/a').map((d) => [d.use, d.chosen]), [['feature/rescale', 'branch']]);
    assert.deepEqual(rd.plan('main').map((d) => d.use), [null], 'main keeps the library\'s folder as it is');
    // For one command only, on top of the branch's choice.
    assert.deepEqual(rd.plan('feature/a', { [w.lib]: null }).map((d) => [d.use, d.chosen]), [[null, 'command']]);
    const again = w.runDeps();
    assert.equal(again.settingFor('feature/a')[w.lib], 'feature/rescale', 'kept across restarts');
    again.inherit('feature/a', 'feature/b');
    assert.equal(again.settingFor('feature/b')[w.lib], 'feature/rescale');
    again.set('feature/a', w.lib, null);
    assert.deepEqual(again.settingFor('feature/a'), {});
    // What the page sends is cleaned: only known projects.
    assert.deepEqual(again.clean({ [w.lib]: 'x', '/nowhere': 'y' }), { [w.lib]: 'x' });
    assert.equal(again.clean('nonsense'), null);
  } finally {
    w.cleanup();
  }
});

test('a removed branch\'s choice is forgotten (a new branch of that name starts clean) and comes back on undo', async () => {
  const w = await world();
  try {
    const rd = w.runDeps();
    rd.set('feature/a', w.lib, 'feature/rescale');
    const saved = rd.forget('feature/a');
    assert.deepEqual(w.runDeps().settingFor('feature/a'), {}, 'gone, also after a restart');
    rd.restore('feature/a', saved);
    assert.equal(w.runDeps().settingFor('feature/a')[w.lib], 'feature/rescale', 'undo puts it back');
    rd.forget('feature/a');
    rd.set('feature/a', w.lib, 'other');
    rd.restore('feature/a', saved);
    assert.equal(rd.settingFor('feature/a')[w.lib], 'other', 'a newer choice is not overwritten');
  } finally {
    w.cleanup();
  }
});

test('an ignored project drops out of list, plan, view and prepare for every branch, its saved choices go, and un-ignoring brings it back', async () => {
  const w = await world();
  try {
    const rd = w.runDeps();
    rd.set('main', w.lib, 'feature/rescale');
    rd.set('feature/a', w.lib, 'feature/rescale');
    rd.set('feature/a', w.other, 'main');
    rd.noteRan('feature/b', (await rd.prepare('feature/b')).used);
    assert.ok(rd.data.last['feature/b'][w.lib], 'what its folder had open is remembered');

    assert.deepEqual(rd.ignore(w.lib).sort(), ['feature/a', 'main'], 'the branches whose saved choice went');
    assert.equal(rd.isIgnored(w.lib), true);
    for (const b of ['main', 'feature/a', 'feature/b', 'feature/new']) {
      assert.ok(!rd.list(b).some((d) => d.path === w.lib), `left out of ${b}`);
      // Ignoring wins over a choice for one command only.
      assert.ok(!rd.plan(b, { [w.lib]: 'feature/rescale' }).some((d) => d.path === w.lib), `and a command's own choice on ${b}`);
      assert.deepEqual((await rd.view(b)).filter((d) => d.path === w.lib), [], 'no line on the card, so no warning either');
      // (`other`, chosen on feature/a, has no commits to run from: only lib's part is looked at there.)
      const ready = await rd.prepare(b, { [w.lib]: 'feature/rescale', ...(b === 'feature/a' ? { [w.other]: null } : {}) });
      assert.deepEqual(ready.used.filter((d) => d.path === w.lib), [], 'nothing recorded in `used`');
      assert.deepEqual(ready.roots, [], 'nothing put on PYTHONPATH');
      assert.doesNotMatch(runDepsPrompt(ready.used.filter((d) => d.path !== w.other), ready.warning).join('\n'), /\blib\b/, 'nothing told to Claude');
      assert.equal(usedNote(ready.used.filter((d) => d.name === 'lib')), '');
    }
    assert.deepEqual(rd.settingFor('main'), {}, 'the branch\'s choice for it is cleared');
    assert.deepEqual(rd.settingFor('feature/a'), { [w.other]: 'main' }, 'choices for other projects stay');
    assert.equal(rd.data.last['feature/b'], undefined, 'and so is what its folder had open at the last command');
    assert.equal(rd.clean({ [w.lib]: 'x' }), null, 'a choice for it from the page is dropped');
    rd.set('main', w.lib, 'feature/rescale');
    assert.deepEqual(rd.settingFor('main'), {}, 'and no new branch choice is saved for it');
    assert.deepEqual(rd.ignoredList(), [{ path: w.lib, name: 'lib', eco: ['python'] }], 'shown as ignored (still installed), so it can be undone');

    // Kept across restarts.
    const again = w.runDeps();
    assert.equal(again.isIgnored(w.lib), true);
    assert.deepEqual(again.list('main'), []);
    // A removed branch's choices put back on undo leave the ignored project out.
    const saved = again.forget('feature/a');
    again.restore('feature/a', { ...saved, choice: { ...saved.choice, [w.lib]: 'feature/rescale' } });
    assert.deepEqual(again.settingFor('feature/a'), { [w.other]: 'main' });

    // Stop ignoring: it counts again as installed, on its own folder (nothing chosen comes back).
    again.unignore(w.lib);
    assert.equal(again.isIgnored(w.lib), false);
    assert.deepEqual(again.plan('main').map((d) => [d.name, d.use, d.chosen]), [['lib', null, null]]);
    assert.deepEqual(again.ignoredList(), []);
    assert.equal(w.runDeps().isIgnored(w.lib), false, 'also after a restart');
  } finally {
    w.cleanup();
  }
});

test('earlier "Not now" answers to linking a project make it ignored once, unless a branch chose a version of it', async () => {
  const w = await world();
  try {
    const rd = w.runDeps();
    rd.set('main', w.other, 'main');
    rd.takeDismissed([w.lib, w.other]);
    assert.equal(rd.isIgnored(w.lib), true);
    assert.equal(rd.isIgnored(w.other), false, 'a project with a branch\'s choice is in use');
    rd.unignore(w.lib);
    const again = w.runDeps();
    again.takeDismissed([w.lib]);
    assert.equal(again.isIgnored(w.lib), false, 'only once: stopping ignoring sticks');
    assert.deepEqual(withoutDep({ [w.lib]: 'x', [w.other]: null }, w.lib), { [w.other]: null });
    assert.equal(withoutDep({ [w.lib]: 'x' }, w.lib), undefined);
    const same = { [w.other]: 'y' };
    assert.equal(withoutDep(same, w.lib), same);
  } finally {
    w.cleanup();
  }
});

test('a chosen branch runs from a copy at its latest commit, after the project\'s own code, without touching the library\'s folder', async () => {
  const w = await world();
  try {
    const rd = w.runDeps();
    rd.set('main', w.lib, 'feature/rescale');
    const tip = (await git(['rev-parse', 'feature/rescale'], { cwd: w.lib })).stdout.trim();
    const before = await head(w.lib);
    const ready = await rd.prepare('main');
    assert.equal(ready.used.length, 1);
    const [u] = ready.used;
    assert.equal(u.use, 'feature/rescale');
    assert.equal(u.sha, tip, 'recorded with the commit it ran on');
    assert.equal(ready.roots.length, 1);
    assert.equal(ready.roots[0], path.join(u.copy, 'src'), 'the copy\'s source folder (src layout) goes on PYTHONPATH');
    assert.match(fs.readFileSync(path.join(ready.roots[0], 'libpkg', '__init__.py'), 'utf8'), /rescale/);
    assert.equal(ready.warning, null);
    // The library's own folder is left exactly as it was.
    assert.equal(await onBranch(w.lib), 'main');
    assert.equal(await head(w.lib), before);
    assert.match(fs.readFileSync(path.join(w.lib, 'src', 'libpkg', '__init__.py'), 'utf8'), /main/);
    // The same commit uses the same copy again.
    const second = await rd.prepare('main');
    assert.equal(second.used[0].copy, u.copy);
    // "Its own folder as it is": nothing on PYTHONPATH, and what that folder had open is recorded.
    const own = await rd.prepare('main', { [w.lib]: null });
    assert.deepEqual(own.roots, []);
    assert.deepEqual([own.used[0].use, own.used[0].on, own.used[0].sha, own.used[0].unsaved], [null, 'main', before, 0]);
    // Words for Claude.
    assert.match(usedNote(ready.used), /lib on its branch `feature\/rescale` at commit [0-9a-f]{7}/);
    assert.match(usedNote(own.used), /lib from its own folder as it is \(on branch `main` at commit/);
    assert.match(runDepsPrompt(ready.used).join('\n'), /branch `feature\/rescale`.*PYTHONPATH after this project's own code/);
  } finally {
    w.cleanup();
  }
});

test('the card warns when the library\'s folder is on another branch than when the last command here ran, and when a chosen branch is gone', async () => {
  const w = await world();
  try {
    const rd = w.runDeps();
    const first = await rd.view('main');
    assert.equal(first[0].warning, null, 'nothing to compare with yet');
    rd.noteRan('main', (await rd.prepare('main')).used);
    assert.equal((await rd.view('main'))[0].warning, null, 'still on the same branch');
    await git(['switch', '-q', 'feature/rescale'], { cwd: w.lib });
    const moved = await rd.view('main');
    assert.match(moved[0].warning, /lib's own folder is on branch feature\/rescale now, but the last command here ran with it on branch main/);
    assert.equal(sameDeps(first, moved), false, 'the card shown before then no longer matches');
    assert.equal(sameDeps(first, await rd.view('main', null)), false);
    assert.equal(sameDeps(moved, await rd.view('main')), true);
    await git(['switch', '-q', 'main'], { cwd: w.lib });
    // A chosen branch that is gone: the card says so and it doesn't run.
    rd.set('feature/x', w.lib, 'feature/gone');
    const gone = await rd.view('feature/x');
    assert.equal(gone[0].missing, true);
    assert.match(gone[0].warning, /no branch called feature\/gone/);
    await assert.rejects(rd.prepare('feature/x'), /lib has no branch called feature\/gone/);
  } finally {
    w.cleanup();
  }
});

test('copies nothing used for days are removed, but never one a command still runs with', async () => {
  const w = await world();
  try {
    let now = Date.now();
    let busy = [];
    const rd = w.runDeps({ now: () => now, inUse: () => busy });
    rd.set('main', w.lib, 'feature/rescale');
    const old = (await rd.prepare('main')).used[0].copy;
    rd.set('main', w.lib, 'main');
    now += (COPY_DAYS + 1) * 24 * 3600 * 1000;
    busy = [old];
    await rd.prepare('main');
    assert.ok(fs.existsSync(old), 'kept while a command runs with it');
    busy = [];
    await rd.prepare('main');
    assert.ok(!fs.existsSync(old), 'removed once nothing uses it');
    assert.doesNotMatch((await git(['worktree', 'list'], { cwd: w.lib })).stdout, new RegExp(old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'and git forgets it');
  } finally {
    w.cleanup();
  }
});

test('Clean up removes every idle copy and setup of other projects, whatever its age, but not one a command runs with', async () => {
  const w = await world();
  try {
    let busy = [];
    const rd = w.runDeps({ inUse: () => busy });
    rd.set('main', w.lib, 'feature/rescale');
    const copy = (await rd.prepare('main')).used[0].copy;
    const setup = path.join(rd.setupsDir, 'node', 'abc');
    fs.mkdirSync(setup, { recursive: true });
    fs.writeFileSync(path.join(setup, 'f.txt'), 'x'.repeat(500));
    busy = [copy, setup];
    assert.deepEqual(await rd.idleParts(), [], 'nothing idle while in use');
    assert.deepEqual(await rd.removeIdle(), { removed: 0, bytes: 0 });
    assert.ok(fs.existsSync(copy) && fs.existsSync(setup));
    busy = [];
    const parts = await rd.idleParts();
    assert.deepEqual(parts.map((p) => p.kind).sort(), ['copy', 'setup']);
    const r = await rd.removeIdle();
    assert.equal(r.removed, 2);
    assert.ok(r.bytes >= 500);
    assert.ok(!fs.existsSync(copy) && !fs.existsSync(setup));
    assert.doesNotMatch((await git(['worktree', 'list'], { cwd: w.lib })).stdout, new RegExp(copy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'git forgets the copy');
  } finally {
    w.cleanup();
  }
});

test('files git doesn\'t keep (a data folder, .env, a compiled part) are brought into a chosen branch\'s copy, and taken out before it is removed', async () => {
  const w = await world();
  try {
    // The library keeps a data folder and a .env out of git, and a built part next to its code.
    fs.writeFileSync(path.join(w.lib, '.gitignore'), 'data/\n.env\n*.so\n');
    await git(['add', '.gitignore'], { cwd: w.lib });
    await commit(w.lib, 'ignore');
    fs.mkdirSync(path.join(w.lib, 'data'));
    fs.writeFileSync(path.join(w.lib, 'data', 'big.csv'), 'a,b\n');
    fs.writeFileSync(path.join(w.lib, '.env'), 'KEY=1\n');
    const asked = [];
    let now = Date.now();
    const rd = w.runDeps({
      now: () => now,
      bringAlongFor: (p) => {
        asked.push(p);
        return [{ path: 'data', mode: 'share' }, { path: '.env', mode: 'copy' }, { path: 'nothing-here', mode: 'copy' }];
      },
    });
    rd.set('main', w.lib, 'main');
    const { used } = await rd.prepare('main');
    const copy = used[0].copy;
    assert.deepEqual(asked, [w.lib]);
    assert.equal(fs.readFileSync(path.join(copy, 'data', 'big.csv'), 'utf8'), 'a,b\n', 'the data folder is there');
    assert.ok(fs.lstatSync(path.join(copy, 'data')).isSymbolicLink(), 'shared, not copied');
    assert.equal(fs.readFileSync(path.join(copy, '.env'), 'utf8'), 'KEY=1\n', 'the .env file is copied');
    assert.ok(!fs.existsSync(path.join(copy, 'nothing-here')), 'what the project doesn\'t have is skipped');
    assert.match((await git(['status', '--porcelain'], { cwd: copy })).stdout, /^$/, 'nothing shows up as new in the copy');
    // Used again: nothing is overwritten, and a change made inside a copied item stays.
    fs.writeFileSync(path.join(copy, '.env'), 'KEY=changed\n');
    await rd.prepare('main');
    assert.equal(fs.readFileSync(path.join(copy, '.env'), 'utf8'), 'KEY=changed\n');
    // Unused for days, the copy goes - and the real data folder is untouched.
    rd.set('main', w.lib, null);
    now += (COPY_DAYS + 1) * 24 * 3600 * 1000;
    rd.set('other', w.lib, 'feature/rescale');
    await rd.prepare('other');
    assert.ok(!fs.existsSync(copy), 'the old copy is removed');
    assert.equal(fs.readFileSync(path.join(w.lib, 'data', 'big.csv'), 'utf8'), 'a,b\n', 'the real data is still there');
    assert.equal(fs.readFileSync(path.join(w.lib, '.env'), 'utf8'), 'KEY=1\n');
  } finally {
    w.cleanup();
  }
});

test('a compiled part git doesn\'t keep, brought along, makes the copy loadable instead of falling back with a warning', async () => {
  const w = await world();
  try {
    fs.writeFileSync(path.join(w.lib, '.gitignore'), '*.so\n');
    await git(['add', '.gitignore'], { cwd: w.lib });
    await commit(w.lib, 'ignore');
    fs.writeFileSync(path.join(w.lib, 'src', 'libpkg', '_core.so'), 'binary');
    const without = w.runDeps();
    without.set('main', w.lib, 'main');
    const before = await without.prepare('main');
    assert.match(before.warning ?? '', /couldn't point Python at the copy/, 'without bringing it along, the copy falls back');
    const rd = w.runDeps({ bringAlongFor: () => [{ path: 'src/libpkg/_core.so', mode: 'copy' }] });
    rd.set('main', w.lib, 'feature/rescale');
    const ready = await rd.prepare('main');
    assert.equal(ready.warning, null);
    assert.equal(ready.roots[0], path.join(ready.used[0].copy, 'src'));
    assert.ok(fs.existsSync(path.join(ready.used[0].copy, 'src', 'libpkg', '_core.so')));
  } finally {
    w.cleanup();
  }
});

test('a copy still works when the items can\'t be brought along', async () => {
  const w = await world();
  try {
    const rd = w.runDeps({ bringAlongFor: () => { throw new Error('settings unreadable'); } });
    rd.set('main', w.lib, 'feature/rescale');
    const ready = await rd.prepare('main');
    assert.ok(fs.existsSync(path.join(ready.used[0].copy, 'src', 'libpkg', '__init__.py')));
    assert.equal(ready.warning, null);
  } finally {
    w.cleanup();
  }
});

/** A stand-in for the claude CLI that proposes `reply`'s command and logs the environment it was started with. */
function fakeClaude(dir, reply) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(path.join(dir, 'reply.txt'), reply);
  fs.writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
{ echo "=== run"; echo "PYTHONPATH=$PYTHONPATH"; echo "args: $*"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply.txt")
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

const lastRun = (view) => view.messages.filter((m) => m.role === 'run').at(-1);
function until(chats, branch, check, ms = 15000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      chats.off('chat', listen);
      fn(value);
    };
    const listen = (b) => {
      if (b === branch && check(chats.viewOf(branch))) done(resolve, chats.viewOf(branch));
    };
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.viewOf(branch)).slice(0, 1500)}`)), ms);
    chats.on('chat', listen);
    listen(branch);
  });
}

test('a command card shows which branch of the library it uses, the person changes it there, and the run records it', async () => {
  const w = await world();
  try {
    const work = path.join(w.dir, 'work');
    fs.mkdirSync(work);
    const command = hasPython ? 'python3 -c "import libpkg; print(\'lib is\', libpkg.VERSION)"' : 'echo "PP=$PYTHONPATH"';
    const rd = w.runDeps();
    const chats = new Chats(new Repo(w.app), path.join(w.dir, 'chatdata'), { bin: fakeClaude(w.dir, '```run\n' + command + '\n```'), runFolder: () => work, projectEnv: () => w.env, runDeps: rd });
    await chats.send('run the analysis', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    const card = lastRun(view);
    assert.equal(card.status, 'asking');
    assert.deepEqual(card.deps.map((d) => [d.name, d.use, d.on]), [['lib', null, 'main']], 'before running, the card shows the library\'s own folder as it is');

    // "For this command only": the library's re-scaling branch.
    view = await chats.chooseRunDep('main', card.id, { depPath: w.lib, use: 'feature/rescale' });
    assert.deepEqual(lastRun(view).deps.map((d) => [d.use, d.chosen]), [['feature/rescale', 'command']]);
    assert.deepEqual(rd.settingFor('main'), {}, 'the branch\'s choice is unchanged');
    await assert.rejects(chats.chooseRunDep('main', card.id, { depPath: w.lib, use: 'nope' }), /no branch called 'nope'/);

    await chats.approveRun('main', card.id);
    view = await until(chats, 'main', (v) => ['done', 'failed'].includes(lastRun(v).status));
    const ran = lastRun(view);
    assert.equal(ran.status, 'done', ran.output);
    if (hasPython) assert.match(ran.output, /lib is rescale/, 'Python loaded the chosen branch of the library');
    else assert.match(ran.output, /dep-copies/);
    assert.deepEqual(ran.deps.map((d) => [d.name, d.use]), [['lib', 'feature/rescale']], 'the finished card says what it ran with');
    assert.match(ran.deps[0].sha, /^[0-9a-f]{40}$/);
    assert.equal(await onBranch(w.lib), 'main', 'the library\'s own folder was never switched');
    // Claude is told it too.
    const job = chats.jobs.get(ran.jobId);
    assert.deepEqual(job.deps.map((d) => d.use), ['feature/rescale']);
    assert.match(jobsNote([{ ...job, text: ran.output }]), /it ran with lib on its branch `feature\/rescale` at commit/);

    // Kept as a job and run again from the Console: the same branch of the library, not its own folder.
    assert.deepEqual(job.depChoice, { [w.lib]: 'feature/rescale' }, 'the job records the choice it ran with');
    const tab = chats.keepAsJob('main', ran.id);
    const again = await chats.rerun(tab.id, { defaultBranch: 'main' });
    assert.deepEqual(again.job.deps.map((d) => [d.name, d.use]), [['lib', 'feature/rescale']]);
    await new Promise((resolve) => {
      const check = () => (chats.jobs.get(again.job.id).status === 'running' ? setTimeout(check, 30) : resolve());
      check();
    });
  } finally {
    w.cleanup();
  }
});

test('"for every command on this branch" changes the waiting cards, and a changed library folder makes the person look again', async () => {
  const w = await world();
  try {
    const work = path.join(w.dir, 'work');
    fs.mkdirSync(work);
    const rd = w.runDeps();
    const chats = new Chats(new Repo(w.app), path.join(w.dir, 'chatdata'), { bin: fakeClaude(w.dir, '```run\necho "PP=$PYTHONPATH"\n```'), runFolder: () => work, projectEnv: () => w.env, runDeps: rd });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    const card = lastRun(view);
    view = await chats.chooseRunDep('main', card.id, { depPath: w.lib, use: 'feature/rescale', remember: true });
    assert.equal(rd.settingFor('main')[w.lib], 'feature/rescale', 'saved for the branch');
    assert.deepEqual(lastRun(view).deps.map((d) => [d.use, d.chosen]), [['feature/rescale', 'branch']]);
    // Back to the library's own folder, then that folder moves to another branch after the card was shown.
    view = await chats.chooseRunDep('main', card.id, { depPath: w.lib, use: null, remember: true });
    assert.deepEqual(rd.settingFor('main'), {});
    rd.noteRan('main', (await rd.prepare('main')).used);
    view = await chats.chooseRunDep('main', card.id, { depPath: w.lib, use: null });
    await git(['switch', '-q', 'feature/rescale'], { cwd: w.lib });
    await assert.rejects(chats.approveRun('main', card.id), /has just changed/);
    assert.match(lastRun(chats.viewOf('main')).deps[0].warning, /now, but the last command here ran with it on branch main/);
    // Seen now: it runs, and with nothing chosen nothing is added to PYTHONPATH for the library.
    await chats.approveRun('main', card.id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.doesNotMatch(lastRun(view).output, /dep-copies/);
    assert.deepEqual(lastRun(view).deps.map((d) => [d.use, d.on]), [[null, 'feature/rescale']]);
  } finally {
    w.cleanup();
  }
});

test('ignoring a project takes it off the waiting cards, with the choice made for that command only', async () => {
  const w = await world();
  try {
    const work = path.join(w.dir, 'work');
    fs.mkdirSync(work);
    const rd = w.runDeps();
    const chats = new Chats(new Repo(w.app), path.join(w.dir, 'chatdata'), { bin: fakeClaude(w.dir, '```run\necho "PP=$PYTHONPATH"\n```'), runFolder: () => work, projectEnv: () => w.env, runDeps: rd });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    const card = lastRun(view);
    view = await chats.chooseRunDep('main', card.id, { depPath: w.lib, use: 'feature/rescale' });
    assert.deepEqual(lastRun(view).depChoice, { [w.lib]: 'feature/rescale' });

    rd.ignore(w.lib);
    await chats.refreshAllDeps({ ignored: w.lib });
    view = chats.viewOf('main');
    assert.deepEqual(lastRun(view).deps, [], 'no line for it on the card');
    assert.equal(lastRun(view).depChoice, undefined, 'the choice for this command only is cleared');
    await assert.rejects(chats.chooseRunDep('main', card.id, { depPath: w.lib, use: 'feature/rescale' }), /ignores lib/);
    await chats.approveRun('main', card.id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.doesNotMatch(lastRun(view).output, /dep-copies/, 'it ran with the environment as installed');
    assert.deepEqual(lastRun(view).deps ?? [], [], 'nothing recorded about it');

    // Stopping ignoring shows it on the next card again.
    rd.unignore(w.lib);
    await chats.refreshAllDeps();
    assert.deepEqual((await chats.depsView('main')).map((d) => [d.name, d.use]), [['lib', null]]);
  } finally {
    w.cleanup();
  }
});

test('a Console run uses the branch picked in its form and records it', async () => {
  const w = await world();
  try {
    const rd = w.runDeps();
    const chats = new Chats(new Repo(w.app), path.join(w.dir, 'chatdata'), { bin: fakeClaude(w.dir, 'ok'), projectEnv: () => w.env, runDeps: rd });
    const { job } = await chats.consoleRun({ command: 'echo "PP=$PYTHONPATH"', branch: 'main', defaultBranch: 'main', depChoice: { [w.lib]: 'feature/rescale' } });
    assert.deepEqual(job.deps.map((d) => [d.name, d.use, d.chosen]), [['lib', 'feature/rescale', 'command']]);
    const done = await new Promise((resolve) => {
      const check = () => {
        const j = chats.jobs.get(job.id);
        if (j.status !== 'running') resolve(j);
        else setTimeout(check, 50);
      };
      check();
    });
    assert.match(chats.jobs.tailText(done.id, 10000), /dep-copies/);
  } finally {
    w.cleanup();
  }
});

test('Claude building a task gets the same setup: its commands use the branch chosen for the branch it starts from', async () => {
  const w = await world();
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(w.dir, 'All done');
  try {
    const jobs = new Jobs(new Repo(w.app), path.join(w.dir, 'jobdata'));
    const rd = w.runDeps();
    jobs.runDeps = rd;
    rd.set('main', w.lib, 'feature/rescale');
    const ended = new Promise((resolve) => {
      const on = (job) => {
        if (job.branch === 'feature/plot' && job.status !== 'running') {
          jobs.off('job', on);
          resolve(job);
        }
      };
      jobs.on('job', on);
    });
    await jobs.start({ branch: 'feature/plot', base: 'main', prompt: 'Plot the rider' });
    const job = await ended;
    assert.deepEqual(job.runDeps.map((d) => [d.name, d.use]), [['lib', 'feature/rescale']], 'shown on the branch\'s work');
    assert.equal(rd.settingFor('feature/plot')[w.lib], 'feature/rescale', 'the new branch starts with the choice of the one it came from');
    const log = fs.readFileSync(path.join(w.dir, 'runs.log'), 'utf8');
    assert.match(log, new RegExp(`PYTHONPATH=[^\\n]*${path.join(job.runDeps[0].copy, 'src').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'Claude\'s own commands load the chosen branch');
    assert.match(log, /the person chose its branch `feature\/rescale`/, 'and Claude is told');
    assert.equal(await onBranch(w.lib), 'main');
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    w.cleanup();
  }
});
