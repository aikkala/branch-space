// Run with: npm test
// Branch Space's own evidence checks never quietly do nothing: they run and say what they ran, or say plainly why
// they couldn't (see EvidenceChecks in evidence.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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
