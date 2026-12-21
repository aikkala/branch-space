// Run with: npm test
// Branch Space's evidence checks run tests and commands in fresh copies of the project, away from the project folder.
// They get ready like a real run in a branch's copy (see EvidenceChecks in evidence.js): the other projects on the
// branches chosen for the branch, relative path dependencies (`../lib`) pointed where they lead from the project folder
// (see RunDeps.prepare), Node packages installed with the package manager the lock file is for, also when only
// commands are rerun, and a guess at `go test` and `cargo test` when the evidence file doesn't say how to run tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { RunDeps } from './runDeps.js';
import { EvidenceChecks, readManifests, testCommandFor, guessTestCommand } from './evidence.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const write = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A git repository in `dir` with one commit per entry of `commits` ([{ file: text }, …]); returns their shas. */
async function gitRepo(dir, commits, { branches = {} } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  const shas = [];
  for (const files of commits) {
    for (const [rel, text] of Object.entries(files)) write(path.join(dir, rel), text);
    await git(['add', '-A'], { cwd: dir });
    await git([...ID, 'commit', '-q', '--allow-empty', '-m', `c${shas.length}`], { cwd: dir });
    shas.push((await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim());
  }
  for (const [branch, files] of Object.entries(branches)) {
    await git(['switch', '-q', '-c', branch], { cwd: dir });
    for (const [rel, text] of Object.entries(files)) write(path.join(dir, rel), text);
    await git(['add', '-A'], { cwd: dir });
    await git([...ID, 'commit', '-q', '-m', branch], { cwd: dir });
    await git(['switch', '-q', 'main'], { cwd: dir });
  }
  return shas;
}

const evidence = (commands) => ['done: [It works]', 'claims:', '  - claim: It runs', '    evidence:', ...commands.map((c) => `      - { kind: command, command: ${JSON.stringify(c)} }`)].join('\n');

/** Check `from..to` of the project in `dir` to its end, with a stand-in for running commands; { check, calls }. */
async function check(dir, from, to, { tests = [], branch = null, runDeps = null, which = () => '/usr/bin/tool', data = null } = {}) {
  const dataDir = data ?? fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ev-deps-data-'));
  const calls = [];
  const repo = new Repo(dir);
  const checks = new EvidenceChecks(repo, dataDir, {
    runDeps,
    which,
    run: async (command, opts) => {
      const env = opts.env ?? {};
      // (What the private go.mod says while the command runs: the setups are only kept while a check uses them.)
      const modfile = /-modfile=(\S+)/.exec(env.GOFLAGS ?? '')?.[1];
      calls.push({ command, cwd: opts.cwd, env, modfile: modfile && fs.existsSync(modfile) ? fs.readFileSync(modfile, 'utf8') : null, held: checks.inUse() });
      return { code: 0, output: 'ok', timedOut: false };
    },
  });
  const manifests = await readManifests(repo, from, to);
  const c = checks.start({ from, to, tests, manifests, branch });
  await checks.idle();
  return { check: c, calls, checks, dataDir };
}

test('a relative path dependency (../lib in go.mod) leads where it leads from the project folder in the fresh copy, or to the copy of the branch chosen for the branch', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ev-deps-')));
  try {
    const app = path.join(dir, 'work', 'app');
    const lib = path.join(dir, 'work', 'lib');
    await gitRepo(lib, [{ 'go.mod': 'module example.com/lib\n\ngo 1.21\n', 'lib.go': 'package lib\n\nfunc Who() string { return "main" }\n' }], {
      branches: { 'feature/x': { 'lib.go': 'package lib\n\nfunc Who() string { return "x" }\n' } },
    });
    const [from, to] = await gitRepo(app, [
      { 'go.mod': 'module example.com/app\n\ngo 1.21\n\nrequire example.com/lib v0.0.0\n\nreplace example.com/lib => ../lib\n' },
      { 'main.go': 'package main\n\nfunc main() {}\n', '.branch-space/evidence/feature.yaml': evidence(['go run .']) },
    ]);
    await git(['branch', 'feature', to], { cwd: app });
    const data = path.join(dir, 'data');
    const rd = new RunDeps(data, { candidates: () => [{ path: lib, name: 'lib', linked: true }], projectPath: app, baseEnv: { ...process.env, GOFLAGS: '', GOWORK: '' } });

    // Without a choice: ../lib from the fresh copy isn't there, so it is pointed at the project folder's neighbour.
    const own = await check(app, from, to, { runDeps: rd, branch: 'feature', data });
    assert.equal(own.check.status, 'done', own.check.error);
    const ran = own.calls.find((c) => c.command === 'go run .');
    assert.ok(ran, JSON.stringify(own.calls.map((c) => c.command)));
    assert.ok(!ran.cwd.startsWith(app), 'it ran in a fresh copy, away from the project folder');
    assert.match(ran.env.GOFLAGS, /-modfile=/);
    assert.ok(ran.modfile.includes(`replace example.com/lib => ${lib}\n`), ran.modfile);
    assert.ok(ran.held.length > 0, 'the setup it runs with is kept while it runs');
    assert.deepEqual(own.checks.inUse(), [], 'and let go afterwards');
    assert.match(own.check.ranWith, /with \.\.\/lib pointed where it leads from the project folder/);
    assert.equal(own.check.commands[0].passed, true);

    // lib's branch feature/x chosen for the branch: its copy, as a command in the branch's own copy gets.
    rd.set('feature', lib, 'feature/x');
    const picked = await check(app, from, to, { runDeps: rd, branch: 'feature', data });
    const ranX = picked.calls.find((c) => c.command === 'go run .');
    const copy = /replace example\.com\/lib => (\S+)/.exec(ranX.modfile)?.[1];
    assert.ok(copy && copy !== lib, ranX.modfile);
    assert.match(fs.readFileSync(path.join(copy, 'lib.go'), 'utf8'), /"x"/);
    assert.match(picked.check.ranWith, /with lib's branch feature\/x/);

    // A chosen branch that is gone doesn't stop the check: the other project's own folder, and the note says why.
    rd.set('feature', lib, 'feature/gone');
    const gone = await check(app, from, to, { runDeps: rd, branch: 'feature', data });
    assert.equal(gone.check.status, 'done', gone.check.error);
    assert.match(gone.check.note, /no branch called feature\/gone.*own folders were used as they are instead/);
    assert.ok(gone.calls.find((c) => c.command === 'go run .').modfile.includes(`replace example.com/lib => ${lib}\n`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Node packages are installed with the package manager the lock file is for, also when only commands are rerun', async () => {
  const cases = [
    ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile'],
    ['yarn.lock', 'yarn install --frozen-lockfile'],
    ['package-lock.json', 'npm ci'],
    [null, 'npm install --no-audit --no-fund'],
  ];
  for (const [lock, install] of cases) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ev-node-'));
    try {
      const [from, to] = await gitRepo(dir, [
        { 'package.json': '{"name":"app","dependencies":{"left-pad":"1.3.0"}}\n', ...(lock ? { [lock]: 'lock\n' } : {}) },
        { 'index.js': 'x\n', '.branch-space/evidence/x.yaml': evidence(['node index.js']) },
      ]);
      const { check: c, calls } = await check(dir, from, to);
      assert.deepEqual(calls.map((x) => x.command), [install, 'node index.js'], lock ?? 'no lock file');
      assert.match(c.ranWith, new RegExp(`with packages installed by ${install}`));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('a package manager that isn\'t on PATH is said plainly; a setup command in the evidence file wins; no packages, no install', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ev-node-'));
  try {
    const [from, to] = await gitRepo(dir, [
      { 'package.json': '{"name":"app","dependencies":{"x":"1"}}\n', 'pnpm-lock.yaml': 'lock\n' },
      { '.branch-space/evidence/x.yaml': evidence(['node -e 1']) },
    ]);
    const missing = await check(dir, from, to, { which: () => null });
    assert.deepEqual(missing.calls.map((x) => x.command), ['node -e 1']);
    assert.match(missing.check.note, /pnpm-lock\.yaml says this project installs its packages with pnpm, which isn't on PATH/);

    write(path.join(dir, '.branch-space/evidence/x.yaml'), `${evidence(['node -e 1'])}\ntests: { run: "node --test {files}", setup: "make deps" }\n`);
    await git(['add', '-A'], { cwd: dir });
    await git([...ID, 'commit', '-q', '-m', 'setup'], { cwd: dir });
    const to2 = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    const given = await check(dir, from, to2);
    assert.deepEqual(given.calls.map((x) => x.command), ['make deps', 'node -e 1']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ev-node-'));
  try {
    const [from, to] = await gitRepo(plain, [{ 'package.json': '{"name":"app"}\n' }, { '.branch-space/evidence/x.yaml': evidence(['node -e 1']) }]);
    assert.deepEqual((await check(plain, from, to)).calls.map((x) => x.command), ['node -e 1']);
  } finally {
    fs.rmSync(plain, { recursive: true, force: true });
  }
});

test('Go and Rust projects: `go test` on the test files\' packages and `cargo test` on their test targets, on the old code and the new', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ev-go-'));
  try {
    const [from, to] = await gitRepo(dir, [{ 'go.mod': 'module example.com/app\n\ngo 1.21\n' }, { 'pkg/api/api_test.go': 'package api\n', 'top_test.go': 'package main\n' }]);
    const { check: c, calls } = await check(dir, from, to, { tests: ['pkg/api/api_test.go', 'top_test.go'] });
    assert.deepEqual(c.testCommand, { run: 'go test {packages}', setup: null });
    assert.deepEqual([...new Set(calls.map((x) => x.command))], ['go test ./pkg/api', 'go test .']);
    assert.equal(calls.length, 4, 'each on the new code and the old');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const crate = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ev-rust-'));
  try {
    const [from, to] = await gitRepo(crate, [{ 'Cargo.toml': '[package]\nname = "app"\nversion = "0.1.0"\n' }, { 'tests/api.rs': '#[test] fn t() {}\n' }]);
    const { check: c, calls } = await check(crate, from, to, { tests: ['tests/api.rs'] });
    assert.deepEqual(c.testCommand, { run: 'cargo test {targets}', setup: null });
    assert.deepEqual([...new Set(calls.map((x) => x.command))], ['cargo test --test api']);
  } finally {
    fs.rmSync(crate, { recursive: true, force: true });
  }
  // Without go.mod or Cargo.toml at the top, no guess.
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ev-bare-'));
  try {
    const [, to] = await gitRepo(bare, [{ 'a_test.go': 'x\n', 'tests/b.rs': 'x\n' }]);
    const repo = new Repo(bare);
    assert.equal(await guessTestCommand(repo, to, ['a_test.go']), null);
    assert.equal(await guessTestCommand(repo, to, ['tests/b.rs']), null);
  } finally {
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

test('test command templates: files, Go packages and Cargo targets', () => {
  assert.equal(testCommandFor('node --test {files}', ['a b.test.js']), "node --test 'a b.test.js'");
  assert.equal(testCommandFor('pytest -q', ['t/test_a.py']), 'pytest -q t/test_a.py');
  assert.equal(testCommandFor('go test {packages}', ['a/b/x_test.go', 'a/b/y_test.go', 'c_test.go']), 'go test ./a/b .');
  assert.equal(testCommandFor('cargo test {targets}', ['tests/api.rs']), 'cargo test --test api');
  assert.equal(testCommandFor('cargo test {targets}', ['crates/core/tests/one.rs', 'crates/core/tests/two.rs']), 'cargo test --manifest-path crates/core/Cargo.toml --test one --test two');
  // Unit tests inside src/, or test files of several crates: the whole workspace.
  assert.equal(testCommandFor('cargo test {targets}', ['src/tests.rs']), 'cargo test --workspace');
  assert.equal(testCommandFor('cargo test {targets}', ['a/tests/x.rs', 'tests/y.rs']), 'cargo test --workspace');
});
