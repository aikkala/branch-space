// Run with: npm test
// Branch Space's own evidence checks never quietly do nothing: they run and say what they ran, or say plainly why
// they couldn't (see EvidenceChecks in evidence.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { Repo } from './repo.js';
import { EvidenceChecks, readManifests, checkSummary, missingThing, checkInView } from './evidence.js';

function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
}

/** A project with two commits: `files` (path → text) are added in the second. Returns { dir, from, to }. */
function project(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-checks-repo-'));
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'old');
  const from = sh(dir, 'rev-parse', 'HEAD');
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  }
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'new');
  return { dir, from, to: sh(dir, 'rev-parse', 'HEAD') };
}

/** Run a check to its end with a pretend command runner; returns { check, calls }. */
async function runCheck({ dir, from, to }, { tests = [], deps = [], at = to, run = async () => ({ code: 0, output: 'ok' }) } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-checks-data-'));
  const calls = [];
  const repo = new Repo(dir);
  const checks = new EvidenceChecks(repo, dataDir, {
    run: async (command, opts) => {
      calls.push({ command, cwd: opts.cwd, env: opts.env ?? {} });
      return { timedOut: false, ...(await run(command, opts)) };
    },
  });
  const manifests = await readManifests(repo, from, to);
  const check = checks.start({ from, to: at, tests, manifests, deps });
  await checks.idle();
  return { check, calls, checks, dataDir };
}

const evidence = (lines) => ['done: [It works]', ...lines].join('\n');

test('with nothing to run, the check says so instead of doing nothing', async () => {
  const p = project({ 'src/a.js': 'export const a = 1;\n' });
  try {
    const { check, calls } = await runCheck(p);
    assert.equal(check.status, 'done');
    assert.equal(calls.length, 0);
    assert.match(check.note, /nothing Branch Space could run/);
    assert.ok(checkInView(check).note);
  } finally {
    fs.rmSync(p.dir, { recursive: true, force: true });
  }
});

test("when it can't work out how to run the tests, it says so", async () => {
  const p = project({ 'src/a.rb': 'x = 1\n', 'test/a_test.rb': 'x\n' });
  try {
    const { check, calls } = await runCheck(p, { tests: ['test/a_test.rb'] });
    assert.equal(check.status, 'done');
    assert.equal(calls.length, 0);
    assert.match(check.note, /couldn't work out how to run this project's tests/);
  } finally {
    fs.rmSync(p.dir, { recursive: true, force: true });
  }
});

test('a fresh copy that cannot be made stops the check with a plain message', async () => {
  const p = project({ '.branch-space/evidence/x.yaml': evidence(['claims:', '  - claim: It runs', '    evidence:', '      - { kind: command, command: "true" }']) });
  try {
    const { check, calls } = await runCheck(p, { at: 'f'.repeat(40) }); // a commit that isn't there
    assert.equal(check.status, 'failed');
    assert.match(check.error, /couldn't make a fresh copy of the project/);
    assert.equal(calls.length, 0);
  } finally {
    fs.rmSync(p.dir, { recursive: true, force: true });
  }
});

test('a check runs and says what it ran; a second one waits its turn instead of being refused', async () => {
  const p = project({
    'add.test.js': 'x\n',
    'package.json': '{"scripts":{"test":"node --test"}}\n',
    '.branch-space/evidence/x.yaml': evidence(['claims:', '  - claim: It runs', '    evidence:', '      - { kind: command, command: "echo hi", expect: hi }']),
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-checks-data-'));
  try {
    const repo = new Repo(p.dir);
    let release;
    const gate = new Promise((r) => (release = r));
    const checks = new EvidenceChecks(repo, dataDir, {
      run: async (command, { cwd }) => {
        await gate;
        // The test fails on the old code (no add.js change there) and passes on the new.
        if (command.includes('add.test.js')) return { code: cwd.includes(`${path.sep}old-`) ? 1 : 0, output: 'ran', timedOut: false };
        return { code: 0, output: 'hi\n', timedOut: false };
      },
    });
    const manifests = await readManifests(repo, p.from, p.to);
    const one = checks.start({ from: p.from, to: p.to, tests: ['add.test.js'], manifests });
    const two = checks.start({ from: p.from, to: p.from, tests: [], manifests: [] });
    assert.equal(one.status, 'running');
    assert.equal(two.status, 'waiting');
    assert.match(two.step, /Waiting/);
    release();
    await checks.idle();
    assert.equal(one.status, 'done');
    assert.deepEqual(one.tests.map((t) => [t.path, t.verdict]), [['add.test.js', 'proves']]);
    assert.equal(one.summary, 'Branch Space ran 1 test file on the old code and the new (1 failed before and passes now), and reran Claude’s command (it held).');
    assert.equal(two.status, 'done'); // it ran after the first one (and found nothing to run)
    assert.match(two.note, /nothing Branch Space could run/);
  } finally {
    fs.rmSync(p.dir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('tests that cannot start because something is missing say why', async () => {
  const p = project({
    'tests/test_a.py': 'import foo\n',
    '.branch-space/evidence/x.yaml': evidence(['tests: { run: "python -m pytest {files}" }', 'claims: []']),
  });
  try {
    const { check } = await runCheck(p, { tests: ['tests/test_a.py'], run: async () => ({ code: 2, output: "E   ModuleNotFoundError: No module named 'foo'\n1 error" }) });
    assert.equal(check.status, 'done');
    assert.equal(check.tests[0].verdict, 'fails');
    assert.equal(check.tests[0].why, "No module named 'foo'");
    assert.match(check.note, /couldn't start in the fresh copy.*No module named 'foo'/);
  } finally {
    fs.rmSync(p.dir, { recursive: true, force: true });
  }
});

test('the other projects the work used get fresh copies too, on PYTHONPATH as for Claude', async () => {
  const p = project({
    'tests/test_a.py': 'import lib\n',
    '.branch-space/evidence/x.yaml': evidence(['tests: { run: "python -m pytest {files}" }', 'claims: []']),
  });
  const lib = project({ 'src/lib/__init__.py': 'x = 1\n' });
  try {
    const { check, calls } = await runCheck(p, { tests: ['tests/test_a.py'], deps: [{ path: lib.dir, name: 'lib', branch: 'main', seenSha: lib.to }] });
    assert.equal(check.status, 'done', check.error ?? check.note);
    assert.equal(calls.length, 2);
    for (const c of calls) assert.match(c.env.PYTHONPATH, /linked-lib-[^/]*\/src/);
    // Its copy is cleaned away afterwards.
    assert.equal(sh(lib.dir, 'worktree', 'list').split('\n').length, 1);
  } finally {
    fs.rmSync(p.dir, { recursive: true, force: true });
    fs.rmSync(lib.dir, { recursive: true, force: true });
  }
});

test('plain words for what a check ran and why something failed', () => {
  assert.equal(checkSummary({ tests: [], commands: [] }), null);
  assert.equal(checkSummary({ tests: [], commands: [{ passed: true }, { passed: false }] }), 'Branch Space reran 2 of Claude’s commands (1 held, 1 didn’t).');
  assert.equal(missingThing("a\nError: Cannot find module 'x'\nmore"), "Cannot find module 'x'");
  assert.equal(missingThing("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'pad' imported from /tmp/x/a.js\n  code: 'ERR_MODULE_NOT_FOUND'"), "Cannot find package 'pad'");
  assert.equal(missingThing('sh: 1: pytest: not found'), 'pytest: not found');
  assert.equal(missingThing('assert failed'), null);
});

// --- The project's own Python environment, and the work's own code ----------------------------------------------

const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);

/**
 * A real venv (without pip, made in a moment) with the project `mypkg` installed editable from `project/src`, the way
 * setuptools does it (`pip install -e .`), so it points at the person's own project folder. Null when it can't be made.
 */
function editableVenv(dir, project) {
  const prefix = path.join(dir, 'venv');
  if (spawnSync(python, ['-m', 'venv', '--without-pip', prefix]).status !== 0) return null;
  const site = spawnSync(path.join(prefix, 'bin', 'python'), ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(site, '__editable__.mypkg-0.1.pth'), `${path.join(project, 'src')}\n`);
  return { kind: 'venv', folder: prefix, prefix, python: path.join(prefix, 'bin', 'python'), found: true };
}

test('reruns use the project\'s Python environment and load the work\'s own code, not the project folder\'s', { skip: (!python || process.platform === 'win32') && 'needs Python' }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bs-checks-env-')));
  const dataDir = path.join(dir, 'data');
  try {
    // The person's project folder stays on the main line; the work (a branch) adds a module and its evidence.
    const project = path.join(dir, 'project');
    fs.mkdirSync(path.join(project, 'src', 'mypkg'), { recursive: true });
    fs.writeFileSync(path.join(project, 'src', 'mypkg', '__init__.py'), 'import os\nWHERE = os.path.dirname(os.path.dirname(os.path.dirname(__file__)))\n');
    sh(project, 'init', '-q', '-b', 'main');
    sh(project, 'add', '-A');
    sh(project, 'commit', '-qm', 'old');
    const from = sh(project, 'rev-parse', 'HEAD');
    sh(project, 'checkout', '-qb', 'work');
    fs.writeFileSync(path.join(project, 'src', 'mypkg', 'only_here.py'), 'print("branch code")\n');
    fs.mkdirSync(path.join(project, 'tests'));
    // The test passes only when mypkg is the copy's own (the folder it runs in), wherever that is.
    fs.writeFileSync(path.join(project, 'tests', 'check_where.py'), 'import os, sys, mypkg\nsys.exit(0 if os.path.realpath(mypkg.WHERE) == os.path.realpath(os.getcwd()) else 1)\n');
    fs.mkdirSync(path.join(project, '.branch-space', 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(project, '.branch-space', 'evidence', 'work.yaml'), evidence([
      'tests: { run: "python {files}" }',
      'claims:',
      '  - claim: The new module runs',
      '    evidence:',
      '      - { kind: command, command: "python -m mypkg.only_here", expect: branch code }',
    ]));
    sh(project, 'add', '-A');
    sh(project, 'commit', '-qm', 'new');
    const to = sh(project, 'rev-parse', 'HEAD');
    sh(project, 'checkout', '-q', 'main');
    const env = editableVenv(dir, project);
    assert.ok(env, 'a venv could be made');

    const repo = new Repo(project);
    const manifests = await readManifests(repo, from, to);
    const checks = new EvidenceChecks(repo, dataDir, { projectEnv: () => env });
    const check = checks.start({ from, to, tests: ['tests/check_where.py'], manifests });
    await checks.idle();
    assert.equal(check.status, 'done', check.error ?? check.note);
    assert.equal(check.note, null);
    assert.deepEqual(check.commands.map((c) => [c.command, c.passed, c.output.trim()]), [['python -m mypkg.only_here', true, 'branch code']]);
    // On the old code and the new, each copy loaded its own package.
    assert.deepEqual(check.tests.map((t) => [t.before, t.after]), [['passed', 'passed']]);
    assert.equal(check.ranWith, "in the project's Python environment, loading the work's own Python code");
    assert.equal(checkInView(check).ranWith, check.ranWith);

    // Without the project's environment (as before), the command can't even find the package that way.
    const plain = new EvidenceChecks(repo, path.join(dir, 'data2'), { projectEnv: () => null, imports: () => ({ roots: [], warning: null, names: [] }) });
    const calls = [];
    plain.run = async (command, opts) => {
      calls.push(opts.env);
      return { code: 0, output: 'branch code', timedOut: false };
    };
    plain.start({ from, to, tests: [], manifests });
    await plain.idle();
    assert.equal(calls[0].PATH, undefined);
    assert.equal(calls[0].PYTHONPATH, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when the work\'s own code can\'t be loaded, the check says its results may be the project folder\'s', async () => {
  const p = project({ '.branch-space/evidence/x.yaml': evidence(['claims:', '  - claim: It runs', '    evidence:', '      - { kind: command, command: "true" }']) });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-checks-data-'));
  try {
    const env = { kind: 'conda', name: 'ml', prefix: '/opt/conda/envs/ml', python: '/opt/conda/envs/ml/bin/python', found: true };
    const seen = [];
    const checks = new EvidenceChecks(new Repo(p.dir), dataDir, {
      projectEnv: () => env,
      imports: ({ folder }) => ({ roots: [], warning: `Commands may use the code from your project folder (${path.basename(folder).split('-')[0]}).`, names: ['mypkg'] }),
      run: async (command, opts) => {
        seen.push(opts.env);
        return { code: 0, output: '', timedOut: false };
      },
    });
    const check = checks.start({ from: p.from, to: p.to, manifests: await readManifests(new Repo(p.dir), p.from, p.to) });
    await checks.idle();
    assert.equal(check.status, 'done');
    assert.match(check.note, /may use the code from your project folder \(new\)\. So Branch Space's checks may have tested the project folder's code/);
    // The conda environment comes first on PATH, and pip may not install into it.
    assert.equal(seen[0].PATH.split(path.delimiter)[0], '/opt/conda/envs/ml/bin');
    assert.equal(seen[0].CONDA_PREFIX, env.prefix);
    assert.equal(seen[0].PIP_REQUIRE_VIRTUALENV, '1');
    assert.equal(check.ranWith, "in the project's conda environment ml");
  } finally {
    fs.rmSync(p.dir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a branch\'s new code is checked with its own extra packages (its overlay environment); the old code without them', async () => {
  const p = project({
    'tests/test_a.py': 'x\n',
    '.branch-space/evidence/x.yaml': evidence(['tests: { run: "python -m pytest {files}" }', 'claims:', '  - claim: It runs', '    evidence:', '      - { kind: command, command: "python -m app" }']),
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-checks-data-'));
  try {
    const env = { kind: 'conda', name: 'ml', prefix: '/opt/conda/envs/ml', python: '/opt/conda/envs/ml/bin/python', found: true };
    const overlay = path.join(dataDir, 'envs', 'feature_x-0');
    const asked = [];
    const seen = [];
    const checks = new EvidenceChecks(new Repo(p.dir), dataDir, {
      projectEnv: () => env,
      imports: () => ({ roots: [], warning: null, names: [] }),
      branchEnvs: { ensure: async (branch) => (asked.push(branch), { overlay, packages: [{ spec: 'rich' }], untried: [], error: null }) },
      run: async (command, opts) => {
        seen.push({ command, cwd: opts.cwd, env: opts.env });
        return { code: 0, output: '', timedOut: false };
      },
    });
    const check = checks.start({ from: p.from, to: p.to, tests: ['tests/test_a.py'], manifests: await readManifests(new Repo(p.dir), p.from, p.to), branch: 'feature/x' });
    await checks.idle();
    assert.equal(check.status, 'done', check.error ?? check.note);
    assert.deepEqual(asked, ['feature/x']);
    const onNew = seen.filter((s) => /-new-|new/.test(path.basename(s.cwd)));
    const onOld = seen.filter((s) => !onNew.includes(s));
    assert.ok(onNew.length >= 2 && onOld.length >= 1);
    for (const s of onNew) {
      assert.ok(s.env.PATH.startsWith(`${overlay}/bin${path.delimiter}/opt/conda/envs/ml/bin`), 'the overlay first, then the person\'s environment');
      assert.equal(s.env.VIRTUAL_ENV, overlay);
    }
    for (const s of onOld) assert.ok(s.env.PATH.startsWith('/opt/conda/envs/ml/bin'), 'the old code runs as the main line does');
    assert.match(check.ranWith, /with the branch's own packages \(rich\)/);

    // Without a branch (a PR from elsewhere) nothing is got ready.
    asked.length = 0;
    checks.start({ from: p.from, to: p.to, tests: [], manifests: await readManifests(new Repo(p.dir), p.from, p.to) });
    await checks.idle();
    assert.deepEqual(asked, []);
  } finally {
    fs.rmSync(p.dir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('copies a check left behind are removed when the next check ends, and at start', async () => {
  const p = project({ 'src/a.js': 'export const a = 1;\n' });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-checks-data-'));
  const leftover = path.join(dataDir, 'evidence-checks', 'new-abc123');
  fs.mkdirSync(path.join(leftover, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(leftover, 'node_modules', 'x.js'), 'x');
  try {
    const checks = new EvidenceChecks(new Repo(p.dir), dataDir, { run: async () => ({ code: 0, output: 'ok', timedOut: false }) });
    await new Promise((r) => setTimeout(r, 200)); // the sweep at start
    assert.equal(fs.existsSync(leftover), false);
    // one made while nothing runs is removed when a check ends
    fs.mkdirSync(leftover, { recursive: true });
    checks.start({ from: p.from, to: p.to, manifests: [] });
    await checks.idle();
    assert.equal(fs.existsSync(leftover), false);
  } finally {
    fs.rmSync(p.dir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('leftover copies are never listed or removed while a check runs', async () => {
  const p = project({ 'src/a.js': 'export const a = 1;\n' });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-checks-data-'));
  try {
    const checks = new EvidenceChecks(new Repo(p.dir), dataDir, {});
    await new Promise((r) => setTimeout(r, 100));
    fs.mkdirSync(path.join(dataDir, 'evidence-checks', 'old-1'), { recursive: true });
    assert.equal(checks.leftoverCopies().length, 1);
    checks.current = {};
    assert.equal(checks.leftoverCopies().length, 0);
    assert.equal(await checks.sweep(), 0);
    assert.equal(fs.existsSync(path.join(dataDir, 'evidence-checks', 'old-1')), true);
    checks.current = null;
    assert.equal(await checks.sweep(), 1);
  } finally {
    fs.rmSync(p.dir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
