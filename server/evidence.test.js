import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Repo } from './repo.js';
import {
  parseManifest, matchCondition, pathMatcher, evidenceView, evidencePrompt, evidenceMarkdown, testCommandFor, testVerdict,
  manifestPath, readManifests, storedFiles, storedFile, storeDir, EvidenceChecks, changedTests, uploadPictures,
} from './evidence.js';
import { systemPrompt } from './jobs.js';

const MANIFEST = `
done:
  - The page shows the chosen theme
  - Old settings still load
tests: { run: "node --test {files}" }
claims:
  - claim: Picking a theme changes the page
    done: [1]
    files: [src/themes/, src/settings.js]
    evidence:
      - { kind: test, what: Theme tests, test: test/theme.test.js }
      - { kind: picture, what: Dark theme, file: dark.png }
      - { what: Speed, command: "echo fast", expect: fast }
  - Just a sentence
`;

test('reads an evidence file, and says plainly when it cannot', () => {
  const m = parseManifest(MANIFEST);
  assert.equal(m.error, null);
  assert.deepEqual(m.done, ['The page shows the chosen theme', 'Old settings still load']);
  assert.deepEqual(m.tests, { run: 'node --test {files}', setup: null });
  assert.equal(m.claims.length, 2);
  const [c] = m.claims;
  assert.deepEqual(c.done, [1]);
  assert.deepEqual(c.evidence.map((e) => e.kind), ['test', 'picture', 'command']);
  assert.deepEqual(c.evidence[0].tests, ['test/theme.test.js']);
  assert.equal(c.evidence[2].expect, 'fast');
  assert.equal(m.claims[1].text, 'Just a sentence');
  assert.match(parseManifest('claims: [').error, /can't be read/);
  assert.match(parseManifest('- a list').error, /done: and claims:/);
  assert.deepEqual(parseManifest('').claims, []);
});

test('an evidence link is only ever a web address: a javascript: one from a PR\'s evidence file stays plain text', () => {
  const m = parseManifest(`
claims:
  - claim: It works
    evidence:
      - { kind: link, what: The page, url: "https://example.com/page?a=1" }
      - { kind: link, what: Click me, url: "javascript:fetch('/api/p/x/console/jobs',{method:'POST'})" }
      - { kind: link, what: Data, url: "data:text/html,<script>alert(1)</script>" }
      - { kind: link, what: Hidden, url: " JavaScript:alert(1)" }
`);
  const [ok, js, data, spaced] = m.claims[0].evidence;
  assert.equal(ok.url, 'https://example.com/page?a=1');
  for (const e of [js, data, spaced]) {
    assert.equal(e.url, null, e.what);
    assert.equal(e.kind, 'link');
    assert.ok(e.text, `${e.what} stays readable`);
  }
});

test('a branch called ".." can\'t reach files outside its own evidence folder', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evidence-dots-'));
  try {
    fs.writeFileSync(path.join(dataDir, 'chat.json'), '{"secret":1}');
    fs.mkdirSync(path.join(dataDir, 'evidence'));
    fs.writeFileSync(path.join(dataDir, 'evidence', 'tasks.json'), '{}');
    for (const branch of ['..', '.', '...']) {
      assert.equal(path.dirname(storeDir(dataDir, branch)), path.join(dataDir, 'evidence'), branch);
      assert.notEqual(path.basename(storeDir(dataDir, branch)).replace(/\./g, ''), '', branch);
    }
    assert.equal(storedFile(dataDir, '..', 'chat.json'), null);
    assert.equal(storedFile(dataDir, '.', 'tasks.json'), null);
    assert.equal(manifestPath('..'), '.branch-space/evidence/branch.yaml');
    // Real branch names are as before.
    assert.equal(manifestPath('feature/dark-theme'), '.branch-space/evidence/feature_dark-theme.yaml');
    assert.equal(manifestPath('v1.2-fix'), '.branch-space/evidence/v1.2-fix.yaml');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('matches done-conditions by their words, and paths by folders and patterns', () => {
  const conds = ['The settings window lists every kind of work', 'Each kind has its own model picker'];
  assert.equal(matchCondition('each kind has its own model picker', conds), 1);
  assert.equal(matchCondition('Settings window lists every kind', conds), 0);
  assert.equal(matchCondition('Something else entirely', conds), -1);
  assert.ok(pathMatcher('src/themes/')('src/themes/dark.css'));
  assert.ok(pathMatcher('src/themes')('src/themes/dark.css'));
  assert.ok(!pathMatcher('src/theme')('src/themes/dark.css'));
  assert.ok(pathMatcher('src/**/*.css')('src/a/b/c.css'));
  assert.ok(pathMatcher('*.md')('docs/x.md'));
  assert.ok(!pathMatcher('src/*.js')('src/a/b.js'));
});

const design = {
  files: [
    { path: 'src/settings.js', change: 'changed', role: 'code' },
    { path: 'src/themes/dark.js', change: 'new', role: 'code' },
    { path: 'src/other.js', change: 'changed', role: 'code' },
    { path: 'test/theme.test.js', change: 'new', role: 'test' },
  ],
  others: [{ path: 'package-lock.json', status: 'modified', role: 'settings' }, { path: 'README.md', status: 'modified', role: 'docs' }],
};

test('the Evidence step: claims linked to done-conditions, gaps and unexplained changes', () => {
  const manifests = [{ path: manifestPath('feature/x'), ...parseManifest(MANIFEST) }];
  const v = evidenceView({ manifests, asked: { done: [] }, design, stored: [{ name: 'dark.png' }, { name: 'extra.gif' }], fileUrl: (n) => `/f/${n}` });
  assert.equal(v.hasManifest, true);
  assert.deepEqual(v.conditions.map((c) => [c.n, c.from, c.gap]), [[1, 'claude', false], [2, 'claude', true]]);
  assert.deepEqual(v.conditions[0].claims, [1]);
  assert.equal(v.claims[0].trust, 'claude');
  assert.deepEqual(v.claims[0].evidence[1].stored, { name: 'dark.png', url: '/f/dark.png', show: 'picture' });
  assert.deepEqual(v.unexplained.map((f) => f.path), ['src/other.js', 'README.md']);
  assert.deepEqual(v.stored.map((s) => s.name), ['extra.gif']);
  assert.deepEqual(v.testFiles, ['test/theme.test.js']);
  assert.equal(v.counts.gaps, 1);
  assert.equal(v.counts.unexplained, 2);

  // The task's own done-conditions win; Claude's numbers are read through its own list.
  const asked = { done: ['Old settings still load', 'The page shows the chosen theme'] };
  const v2 = evidenceView({ manifests, asked, design });
  assert.deepEqual(v2.conditions.map((c) => [c.from, c.gap]), [['task', true], ['task', false]]);
  assert.deepEqual(v2.claims[0].done, [2]);

  // Branch Space's checks turn "Claude says" into "checked", or "failed".
  const check = { status: 'done', tests: [{ path: 'test/theme.test.js', before: 'failed', after: 'passed', verdict: 'proves' }], commands: [{ command: 'echo fast', passed: true }] };
  const v3 = evidenceView({ manifests, asked, design, check });
  assert.equal(v3.claims[0].trust, 'checked');
  assert.equal(v3.counts.proves, 1);
  const v4 = evidenceView({ manifests, asked, design, check: { ...check, commands: [{ command: 'echo fast', passed: false }] } });
  assert.equal(v4.claims[0].trust, 'failed');

  // No evidence file: nothing is called unexplained.
  const none = evidenceView({ manifests: [], asked, design });
  assert.equal(none.hasManifest, false);
  assert.deepEqual(none.unexplained, []);
  assert.equal(none.conditions.every((c) => c.gap), true);
});

test('the evidence as a PR comment', () => {
  const manifests = [{ path: 'x', ...parseManifest(MANIFEST) }];
  const v = evidenceView({ manifests, design, stored: [{ name: 'dark.png' }] });
  const md = evidenceMarkdown(v, { pictures: { 'dark.png': 'https://example.com/dark.png' } });
  assert.match(md, /## Evidence/);
  assert.match(md, /Picking a theme changes the page\*\* — _Claude says_/);
  assert.match(md, /!\[Dark theme\]\(https:\/\/example.com\/dark.png\)/);
  assert.match(md, /rerun with `echo fast`/);
  assert.match(md, /Old settings still load — \*\*no evidence\*\*/);
  assert.match(md, /Changes no claim accounts for/);
  assert.equal(evidenceMarkdown(evidenceView({ manifests: [], design })), null);
});

test('what jobs are told about evidence', () => {
  const lines = evidencePrompt({ branch: 'feature/a b', store: '/data/evidence/feature_a_b', done: ['It works'] }).join('\n');
  assert.match(lines, /\.branch-space\/evidence\/feature_a_b-[0-9a-f]{8}\.yaml/, 'a space is replaced, so the name gets a hash');
  assert.match(lines, /1\. It works/);
  assert.match(lines, /\/data\/evidence\/feature_a_b/);
  assert.match(lines, /Never commit them/);
  const job = { kind: 'task', branch: 'feature/a', base: 'main', prompt: 'Do it\n\nDone when:\n- it is done', worktree: null };
  assert.match(systemPrompt(job, { evidence: '/store' }), /1\. it is done/);
  assert.doesNotMatch(systemPrompt(job), /Evidence:/);
  assert.doesNotMatch(systemPrompt({ ...job, kind: 'resolve', mergeSource: 'main' }, { evidence: '/store' }), /Evidence:/);
});

test('test commands and verdicts', () => {
  assert.equal(testCommandFor('node --test {files}', ['a.test.js']), 'node --test a.test.js');
  assert.equal(testCommandFor('pytest -q', ['t/a b.py']), "pytest -q 't/a b.py'");
  assert.equal(testVerdict('failed', 'passed'), 'proves');
  assert.equal(testVerdict(null, 'passed'), 'proves');
  assert.equal(testVerdict('passed', 'passed'), 'passes');
  assert.equal(testVerdict('passed', 'failed'), 'broke');
  assert.equal(testVerdict('failed', 'failed'), 'fails');
  assert.equal(testVerdict('not run', 'not run'), 'error');
  assert.deepEqual(changedTests(design), ['test/theme.test.js']);
});

test('stored evidence files stay inside the branch\'s storage', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-evidence-store-'));
  try {
    fs.mkdirSync(storeDir(dataDir, 'feature/x'), { recursive: true });
    fs.writeFileSync(path.join(storeDir(dataDir, 'feature/x'), 'shot.png'), 'png');
    assert.deepEqual(storedFiles(dataDir, 'feature/x'), [{ name: 'shot.png', size: 3 }]);
    assert.ok(storedFile(dataDir, 'feature/x', 'shot.png'));
    assert.equal(storedFile(dataDir, 'feature/x', '../x/shot.png'), null);
    assert.equal(storedFile(dataDir, 'feature/x', 'nope.png'), null);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('pictures of a private project are not uploaded', async () => {
  const r = await uploadPictures({ files: [{ name: 'a.png', path: '/nope' }], upstream: 'o/r', gh: async () => 'PRIVATE' });
  assert.deepEqual(r.pictures, {});
  assert.match(r.note, /not public/);
});

function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
}

test('Branch Space runs the new tests on the old code and the new, and reruns evidence commands', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-evidence-repo-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-evidence-data-'));
  try {
    sh(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'add.js'), 'export const add = (a, b) => a - b;\n');
    fs.writeFileSync(path.join(dir, 'keep.test.js'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-qm', 'old');
    const from = sh(dir, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(dir, 'add.js'), 'export const add = (a, b) => a + b;\n');
    fs.writeFileSync(path.join(dir, 'add.test.js'), "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { add } from './add.js';\ntest('adds', () => assert.equal(add(2, 2), 4));\n");
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
    fs.mkdirSync(path.join(dir, '.branch-space/evidence'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.branch-space/evidence/x.yaml'), [
      'done: [It adds]',
      'tests: { run: "node --test {files}" }',
      'claims:',
      '  - claim: Adding works',
      '    done: [1]',
      '    files: [add.js]',
      '    evidence:',
      '      - { kind: test, test: add.test.js }',
      '      - { kind: command, command: "node -e \\"console.log(2+2)\\"", expect: "4" }',
      '      - { kind: command, command: "exit 3" }',
    ].join('\n'));
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-qm', 'new');
    const to = sh(dir, 'rev-parse', 'HEAD');

    const repo = new Repo(dir);
    const manifests = await readManifests(repo, from, to);
    assert.equal(manifests.length, 1);
    assert.equal(manifests[0].claims.length, 1);
    const checks = new EvidenceChecks(repo, dataDir);
    const done = new Promise((resolve) => checks.on('change', (c) => c.status !== 'running' && resolve(c)));
    const first = checks.start({ from, to, tests: ['add.test.js'], manifests });
    // Asking again while it runs gives the same check, rather than refusing or starting another.
    assert.equal(checks.start({ from, to, tests: [], manifests }), first);
    const check = await done;
    assert.equal(check.status, 'done', check.error ?? check.note);
    assert.deepEqual(check.tests.map((t) => [t.path, t.before, t.after, t.verdict]), [['add.test.js', 'failed', 'passed', 'proves']]);
    assert.deepEqual(check.commands.map((c) => c.passed), [true, false]);
    // The fresh copies are cleaned away.
    assert.deepEqual(sh(dir, 'worktree', 'list').split('\n').length, 1);
    // The results are kept for the comparison.
    assert.equal(new EvidenceChecks(repo, dataDir).get(from, to).tests[0].verdict, 'proves');

    const v = evidenceView({ manifests, asked: null, design: { files: [{ path: 'add.js', change: 'changed' }, { path: 'add.test.js', change: 'new', role: 'test' }], others: [] }, check });
    assert.equal(v.claims[0].trust, 'failed'); // one of its commands didn't hold
    assert.equal(v.claims[0].evidence[0].trust, 'checked');
    assert.equal(v.claims[0].evidence[1].trust, 'checked');
    assert.equal(v.claims[0].evidence[2].trust, 'failed');
    assert.deepEqual(v.unexplained, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
