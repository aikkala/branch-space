// Background details for "Report an issue": run with npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanDetails,
  recordError,
  recentErrors,
  clearErrors,
  buildBundle,
  lastProblemJob,
  MAX_BUNDLE,
} from './diagnostics.js';
import { chatRequest, detailsRequest, fullIssueBody } from '../web/src/reportShare.js';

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

test('recent errors keep only the newest few', () => {
  clearErrors();
  for (let i = 0; i < 30; i++) recordError(new Error(`boom ${i}`));
  recordError('plain text', { code: 1 });
  const last = recentErrors(3);
  assert.equal(last.length, 3);
  assert.match(last[0].text, /^Error: boom 28/);
  assert.equal(last[2].text, 'plain text {"code":1}');
  clearErrors();
  assert.deepEqual(recentErrors(), []);
});

test('lastProblemJob prefers the branch in view, then the newest that went wrong', () => {
  const jobs = {
    a: { branch: 'a', status: 'failed', endedAt: 100 },
    b: { branch: 'b', status: 'interrupted', endedAt: 300 },
    c: { branch: 'c', status: 'done', endedAt: 500 },
    d: { branch: 'd', status: 'stopped', endedAt: 600 },
  };
  assert.equal(lastProblemJob(jobs, 'a').branch, 'a');
  assert.equal(lastProblemJob(jobs, 'c').branch, 'b');
  assert.equal(lastProblemJob(jobs).branch, 'b');
  assert.equal(lastProblemJob({}), null);
});

test('buildBundle puts together a short, cleaned summary', () => {
  const text = buildBundle({
    version: 'abcdef1234567',
    system: 'Linux 6.1 (linux, x64), Node v22.0.0',
    home: HOME,
    errors: [{ at: Date.UTC(2026, 0, 1), text: `Error: couldn't read /home/alice/work/x for alice@example.com\n${'x'.repeat(5000)}` }],
    project: {
      name: 'work',
      branch: 'feature/x',
      jobs: { 'feature/x': { branch: 'feature/x', status: 'failed', endedAt: Date.UTC(2026, 0, 2), activity: 'Running the tests', summary: `Tests failed: ${'y'.repeat(4000)}` } },
    },
  });
  assert.match(text, /^Branch Space version: abcdef1\nComputer: Linux 6\.1/);
  assert.match(text, /Project open: work\nBranch in view: feature\/x/);
  assert.match(text, /Branch: feature\/x, failed/);
  assert.match(text, /Last thing it was doing: Running the tests/);
  assert.match(text, /Tests failed: y+…/);
  assert.match(text, /couldn't read ~\/work\/x for \[email removed\]/);
  assert.doesNotMatch(text, /alice/);
  assert.ok(text.length <= MAX_BUNDLE + 20, `too long: ${text.length}`);
  const empty = buildBundle({ version: null, system: 'S', errors: [], project: null });
  assert.equal(empty, 'Branch Space version: unknown\nComputer: S\nProject open: none (the start screen)\nLast Claude job that went wrong: none\nRecent errors: none');
});

test('the page only sends shared information after a yes', () => {
  const messages = [{ role: 'user', text: 'hi' }];
  assert.deepEqual(chatRequest({ messages, share: null, shared: 'secret' }), { messages, writeNow: false });
  assert.deepEqual(chatRequest({ messages, share: 'no', shared: 'secret' }), { messages, writeNow: false });
  assert.deepEqual(chatRequest({ messages, share: 'yes', shared: '' }), { messages, writeNow: false });
  assert.deepEqual(chatRequest({ messages, writeNow: true, share: 'yes', shared: 'info' }), { messages, writeNow: true, details: 'info' });
  assert.deepEqual(detailsRequest({ project: 'p', branch: 'b' }), { consent: true, project: 'p', branch: 'b' });
  assert.equal(fullIssueBody('Body', ''), 'Body');
  assert.equal(fullIssueBody('Body', '- x'), 'Body\n\n## Details from Branch Space\n\n- x');
});
