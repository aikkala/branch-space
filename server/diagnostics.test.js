// Background details for "Report an issue": run with npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import {
  cleanDetails,
  buildBundle,
  jobOnBranch,
  listPlaces,
  gatherDetails,
  copyCommitFiles,
  MAX_BUNDLE,
} from './diagnostics.js';
import { chatRequest, detailsRequest, fullIssueBody, needsPlace } from '../web/src/reportShare.js';

const HOME = '/home/alice';

test('cleanDetails turns home folders into ~', () => {
  assert.equal(cleanDetails('at /home/alice/work/app/x.js:3', { home: HOME }), 'at ~/work/app/x.js:3');
  assert.equal(cleanDetails('see /Users/bob/code and /home/carol/x', { home: HOME }), 'see ~/code and ~/x');
  assert.equal(cleanDetails('C:\\Users\\Dave\\proj\\a.js', { home: HOME }), '~\\proj\\a.js');
});

test('cleanDetails removes email addresses', () => {
  assert.equal(cleanDetails('Author: Alice <alice.smith+x@example.co.uk> wrote', { home: HOME }), 'Author: Alice <[email removed]> wrote');
});

test('cleanDetails drops things that look like tokens or keys', () => {
  const cases = [
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz',
    'sk-ant-api03-abcdefghijklmnopQRSTUV0123456789',
    'AKIAIOSFODNN7EXAMPLE',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'Q2hhbmdlIHRoaXMgc2VjcmV0IGtleSBwbGVhc2U9PTEyMzQ1Ng==',
  ];
  for (const secret of cases) {
    const out = cleanDetails(`failed with ${secret} today`, { home: HOME });
    assert.doesNotMatch(out, new RegExp(secret.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), secret);
    assert.match(out, /^failed with .*\[removed\].* today$/);
  }
  assert.equal(cleanDetails('token=abc123 password: "hunter2" api_key=XyZ', { home: HOME }), 'token=[removed] password: "[removed]" api_key=[removed]');
  assert.equal(cleanDetails('Authorization: Bearer abcdefgh12345678', { home: HOME }), 'Authorization: Bearer [removed]');
  assert.equal(cleanDetails('https://bob:s3cret@github.com/a/b.git', { home: HOME }), 'https://[removed]@github.com/a/b.git');
});

test('cleanDetails keeps ordinary text, commit ids and branch names', () => {
  const text = [
    'Merge failed on feature/issue-11-describe-this-project at 4f2c1e9a8b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e',
    'The token expired, please sign in again.',
    'Error: ENOENT: no such file or directory',
  ].join('\n');
  assert.equal(cleanDetails(text, { home: HOME }), text);
});

test('jobOnBranch picks the newest job on the chosen branch, whatever became of it', () => {
  const jobs = {
    a: { branch: 'a', status: 'failed', endedAt: 100 },
    b: { branch: 'b', status: 'done', endedAt: 300 },
  };
  assert.equal(jobOnBranch(jobs, 'a').status, 'failed');
  assert.equal(jobOnBranch(jobs, 'b').status, 'done');
  assert.equal(jobOnBranch(jobs, 'c'), null);
  assert.equal(jobOnBranch(jobs, null), null);
});

const PLACE = {
  branch: 'feature/x',
  history: [
    { sha: 'b'.repeat(40), when: '2 days ago', subject: 'Second step' },
    { sha: 'a'.repeat(40), when: '3 days ago', subject: 'First step' },
  ],
  commit: {
    sha: 'a'.repeat(40), when: '3 days ago', subject: 'First step', body: 'By alice@example.com',
    diffstat: ' app.js | 2 +-', files: ['app.js'], diff: `+const key = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";\n${'+x\n'.repeat(3000)}`,
  },
};

test('buildBundle describes the place chosen, cleaned and short', () => {
  const text = buildBundle({
    version: 'abcdef1234567',
    system: 'Linux 6.1 (linux, x64), Node v22.0.0',
    home: HOME,
    project: { name: 'work' },
    place: PLACE,
    files: ['app.js'],
    job: { branch: 'feature/x', status: 'failed', endedAt: Date.UTC(2026, 0, 2), activity: 'Running the tests', summary: `Tests failed in /home/alice/work: ${'y'.repeat(4000)}` },
  });
  assert.match(text, /^Branch Space version: abcdef1\nComputer: Linux 6\.1/);
  assert.match(text, /Project open: work\nWhere it went wrong: branch feature\/x, commit aaaaaaa \(3 days ago\): First step/);
  assert.match(text, /- aaaaaaa 3 days ago: First step {2}<- the one chosen/);
  assert.match(text, /Files the commit changed:\n app\.js \| 2 \+-/);
  assert.match(text, /The changes \(shortened\):\n\+const key/);
  assert.match(text, /can be opened: app\.js/);
  assert.match(text, /Claude's last task on this branch:\n- failed/);
  assert.match(text, /Tests failed in ~\/work: y+…/);
  assert.doesNotMatch(text, /alice|ghp_/);
  assert.doesNotMatch(text, /Recent errors/);
  assert.ok(text.length <= MAX_BUNDLE + 20, `too long: ${text.length}`);
  assert.equal(buildBundle({ version: null, system: 'S', project: null }), 'Branch Space version: unknown\nComputer: S\nProject open: none (the start screen)');
  assert.equal(buildBundle({ version: null, system: 'S', project: { name: 'p' } }), 'Branch Space version: unknown\nComputer: S\nProject open: p\nWhere it went wrong: not about a particular branch');
});

/** A small project: main with one commit, feature/x with two more (the first changes app.js and adds a picture). */
async function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-diag-'));
  const g = (...args) => git(args, { cwd: dir });
  await g('init', '-q', '-b', 'main');
  await g('config', 'user.email', 't@example.com');
  await g('config', 'user.name', 'T');
  fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1);\n');
  await g('add', '.');
  await g('commit', '-qm', 'Start');
  await g('checkout', '-qb', 'feature/x');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(dir, 'pic.bin'), Buffer.from([0, 1, 2, 0]));
  await g('add', '.');
  await g('commit', '-qm', 'Add a');
  const first = (await g('rev-parse', 'HEAD')).stdout.trim();
  fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(2);\n');
  fs.rmSync(path.join(dir, 'src', 'a.js'));
  await g('commit', '-qam', 'Change app, remove a');
  await g('checkout', '-q', 'main');
  return { dir, first };
}

test('listPlaces offers the branches and the chosen branch’s own commits', async () => {
  const { dir } = await makeProject();
  try {
    const repo = new Repo(dir);
    const out = await listPlaces(repo, { branch: 'feature/x' });
    assert.equal(out.defaultBranch, 'main');
    assert.deepEqual(out.branches.map((b) => b.name).sort(), ['feature/x', 'main']);
    assert.equal(out.branch, 'feature/x');
    assert.deepEqual(out.commits.map((c) => c.subject), ['Change app, remove a', 'Add a']);
    const main = await listPlaces(repo, { branch: 'gone' });
    assert.equal(main.branch, 'main');
    assert.deepEqual(main.commits.map((c) => c.subject), ['Start']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gatherDetails describes the chosen commit and copies the text files it changed', async () => {
  const { dir, first } = await makeProject();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-diag-tmp-'));
  try {
    const repo = new Repo(dir);
    const jobs = { 'feature/x': { branch: 'feature/x', status: 'done', summary: 'All done' } };
    const got = await gatherDetails({ repo, name: 'demo', jobs, branch: 'feature/x', commit: first, version: '1234567890', tmpRoot, system: 'S' });
    assert.match(got.text, /Where it went wrong: branch feature\/x, commit \w{7} \([^)]+\): Add a/);
    assert.match(got.text, /Recent commits on the branch \(newest first\):\n- \w{7} [^\n]*Change app, remove a\n- \w{7} [^\n]*Add a {2}<- the one chosen/);
    assert.match(got.text, /\+export const a = 1;/);
    assert.match(got.text, /Claude's last task on this branch:\n- done\n- Its final message or error:\n {4}All done/);
    assert.deepEqual(got.files, ['src/a.js']); // the picture is left out
    assert.ok(got.dir.startsWith(tmpRoot));
    assert.equal(fs.readFileSync(path.join(got.dir, 'src', 'a.js'), 'utf8'), 'export const a = 1;\n');

    // The latest commit: app.js as it was then; the removed file isn't there to copy.
    const latest = await gatherDetails({ repo, name: 'demo', branch: 'feature/x', tmpRoot, system: 'S' });
    assert.deepEqual(latest.files, ['app.js']);
    assert.equal(fs.readFileSync(path.join(latest.dir, 'app.js'), 'utf8'), 'console.log(2);\n');

    // Not about a branch, or no project: no files at all.
    assert.deepEqual(await gatherDetails({ repo, name: 'demo', tmpRoot, system: 'S', version: null }),
      { text: 'Branch Space version: unknown\nComputer: S\nProject open: demo\nWhere it went wrong: not about a particular branch', dir: null, files: [] });
    assert.equal((await gatherDetails({ system: 'S' })).dir, null);
    await assert.rejects(gatherDetails({ repo, branch: 'gone', tmpRoot }), /no branch called 'gone'/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('copyCommitFiles never writes outside its folder', async () => {
  const writes = [];
  const repo = { run: async (args) => { writes.push(args); return { code: 0, stdout: '1' }; } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-diag-'));
  try {
    assert.deepEqual(await copyCommitFiles(repo, 'abc', ['../escape.js', '/etc/passwd'], dir), []);
    assert.equal(writes.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page only sends what Claude may look at after a yes, and only for a problem', () => {
  const messages = [{ role: 'user', text: 'hi' }];
  assert.equal(needsPlace('problem'), true);
  assert.equal(needsPlace('idea'), false);
  assert.deepEqual(chatRequest({ messages, kind: 'problem', share: null, shared: 'secret' }), { messages, writeNow: false, kind: 'problem' });
  assert.deepEqual(chatRequest({ messages, kind: 'problem', share: 'no', shared: 'secret' }), { messages, writeNow: false, kind: 'problem' });
  assert.deepEqual(chatRequest({ messages, kind: 'problem', share: 'yes', shared: '' }), { messages, writeNow: false, kind: 'problem' });
  assert.deepEqual(chatRequest({ messages, kind: 'idea', share: 'yes', shared: 'info', shareId: 's1' }), { messages, writeNow: false, kind: 'idea' });
  assert.deepEqual(chatRequest({ messages, writeNow: true, kind: 'problem', share: 'yes', shared: 'info', shareId: 's1' }),
    { messages, writeNow: true, kind: 'problem', details: 'info', share: 's1' });
  assert.deepEqual(detailsRequest({ project: 'p', branch: 'b', commit: 'c' }), { consent: true, project: 'p', branch: 'b', commit: 'c' });
  assert.deepEqual(detailsRequest({ project: 'p', branch: '', commit: 'c' }), { consent: true, project: 'p', branch: null, commit: null });
  assert.equal(fullIssueBody('Body', ''), 'Body');
  assert.equal(fullIssueBody('Body', '- x'), 'Body\n\n## Details from Branch Space\n\n- x');
  assert.equal(fullIssueBody('Body', '- x', 'repo.js'), 'Body\n\n## Likely cause\n\nrepo.js\n\n## Details from Branch Space\n\n- x');
  assert.equal(fullIssueBody('Body', '', 'repo.js'), 'Body\n\n## Likely cause\n\nrepo.js');
});
