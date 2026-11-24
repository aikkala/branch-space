// "Report an issue": run with npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  IssueReports,
  reportRouter,
  reportPrompt,
  parseReply,
  newIssueUrl,
  findIssue,
  issueText,
  cleanMessages,
} from './report.js';

const REPO = 'someone/branch-space';

/** A stand-in for running `gh`: records the calls and answers with `answer(args)`. */
function fakeGh(answer) {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    return answer(args);
  };
  return { run, calls };
}

test('parseReply takes the issue block out of what Claude says', () => {
  const text = 'Thanks, that is clear. Here it is:\n\n```issue\nTitle: Merge button does nothing\n\n## Summary\nPressing **Merge** does nothing.\n```\n\nCheck it below.';
  const { reply, draft } = parseReply(text);
  assert.equal(draft.title, 'Merge button does nothing');
  assert.equal(draft.body, '## Summary\nPressing **Merge** does nothing.');
  assert.match(reply, /^Thanks, that is clear\. Here it is:/);
  assert.match(reply, /Check it below\.$/);
  assert.doesNotMatch(reply, /```/);
});

test('parseReply without a block is just a reply; a bold title and a missing closing fence still work', () => {
  assert.deepEqual(parseReply('What did you press?'), { reply: 'What did you press?', draft: null });
  const { draft } = parseReply('```issue\n**Title:** Dark theme\n\nPlease add one.');
  assert.deepEqual(draft, { title: 'Dark theme', body: 'Please add one.' });
});

test('reportPrompt includes the conversation and asks for the issue now when told to', () => {
  const messages = [{ role: 'user', text: 'The app froze' }, { role: 'claude', text: 'What were you doing?' }];
  const p = reportPrompt(messages, { repo: REPO, version: 'abcdef1234' });
  assert.match(p, /someone\/branch-space/);
  assert.match(p, /version abcdef1/);
  assert.match(p, /Person: The app froze\n\nYou: What were you doing\?/);
  assert.doesNotMatch(p, /asked you to write the issue now/);
  assert.match(reportPrompt(messages, { writeNow: true }), /asked you to write the issue now/);
});

test('cleanMessages drops empty and odd messages and caps their number', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ role: 'user', text: `m${i}` }));
  assert.equal(cleanMessages(many).length, 40);
  assert.deepEqual(cleanMessages([{ role: 'x', text: ' hi ' }, { text: '' }, null, { role: 'claude', text: 'ok' }]), [
    { role: 'user', text: 'hi' },
    { role: 'claude', text: 'ok' },
  ]);
  assert.deepEqual(cleanMessages('nope'), []);
});

test('issueText adds a footer with the version and tidies the title', () => {
  const { title, body } = issueText({ title: '  Two\n lines ', body: 'Details' }, '1234567890');
  assert.equal(title, 'Two lines');
  assert.match(body, /^Details\n\n---\n_Reported from Branch Space \(version 1234567\)\._$/);
  assert.match(issueText({ title: 't', body: 'b' }, null).body, /_Reported from Branch Space\._$/);
});

test('newIssueUrl fills in GitHub’s new issue page, shortening very long text', () => {
  const url = new URL(newIssueUrl(REPO, { title: 'A & B', body: 'x'.repeat(10_000) }));
  assert.equal(url.origin + url.pathname, 'https://github.com/someone/branch-space/issues/new');
  assert.equal(url.searchParams.get('title'), 'A & B');
  assert.ok(url.searchParams.get('body').length < 6100);
  assert.match(url.searchParams.get('body'), /shortened\)$/);
  assert.equal(newIssueUrl(REPO), 'https://github.com/someone/branch-space/issues/new');
});

test('findIssue reads the address gh prints', () => {
  assert.deepEqual(findIssue('Creating issue in a/b\n\nhttps://github.com/a/b/issues/42\n'), { url: 'https://github.com/a/b/issues/42', number: 42 });
  assert.equal(findIssue('https://github.com/a/b/pull/3'), null);
});

test('send creates the issue on the chosen repository with the footer', async () => {
  const gh = fakeGh(() => ({ code: 0, stdout: 'https://github.com/someone/branch-space/issues/7\n', stderr: '' }));
  const reports = new IssueReports({ repo: REPO, version: 'feedbeef00', run: gh.run });
  const issue = await reports.send({ title: 'Broken', body: 'It broke' });
  assert.deepEqual(issue, { url: 'https://github.com/someone/branch-space/issues/7', number: 7 });
  const args = gh.calls[0];
  assert.deepEqual(args.slice(0, 6), ['issue', 'create', '--repo', REPO, '--title', 'Broken']);
  assert.equal(args[6], '--body');
  assert.match(args[7], /^It broke\n\n---\n_Reported from Branch Space \(version feedbee\)\._$/);
});

test('send refuses an empty issue without asking GitHub', async () => {
  const gh = fakeGh(() => ({ code: 0, stdout: '' }));
  const reports = new IssueReports({ repo: REPO, run: gh.run });
  await assert.rejects(reports.send({ title: '', body: 'x' }), /needs a title/);
  await assert.rejects(reports.send({ title: 'x', body: '  ' }), /few words/);
  assert.equal(gh.calls.length, 0);
});

test('send explains a missing GitHub helper or sign-in and offers the website instead', async () => {
  const missing = new IssueReports({ repo: REPO, run: async () => ({ code: 'ENOENT', stdout: '', stderr: '' }) });
  const err = await missing.send({ title: 'T', body: 'B' }).catch((e) => e);
  assert.match(err.message, /To send an issue from here/);
  assert.match(err.webUrl, /^https:\/\/github\.com\/someone\/branch-space\/issues\/new\?title=T&body=B/);
  const signedOut = new IssueReports({ repo: REPO, run: async () => ({ code: 1, stdout: '', stderr: 'To get started with GitHub CLI, please run:  gh auth login' }) });
  await assert.rejects(signedOut.send({ title: 'T', body: 'B' }), /aren't signed in to GitHub/);
});

test('status says whether issues can be sent from here', async () => {
  const ok = new IssueReports({ repo: REPO, run: async () => ({ code: 0, stdout: '', stderr: '' }) });
  assert.deepEqual(await ok.status(), { repo: REPO, newIssueUrl: `https://github.com/${REPO}/issues/new`, github: { ok: true } });
  const missing = new IssueReports({ repo: REPO, run: async () => ({ code: 'ENOENT', stdout: '', stderr: '' }) });
  const s = await missing.status();
  assert.equal(s.github.ok, false);
  assert.equal(s.github.problem, 'missing');
  assert.match(s.github.help, /To send an issue from here/);
});

test('chat runs Claude read-only in the app folder and returns its reply and draft', async () => {
  let seen = null;
  const claude = (opts) => {
    seen = opts;
    return { done: Promise.resolve('Ready:\n```issue\nTitle: T\n\nBody\n```'), stop() {} };
  };
  const reports = new IssueReports({ appDir: '/app', repo: REPO, claude });
  const out = await reports.chat([{ role: 'user', text: 'It broke' }]);
  assert.equal(seen.cwd, '/app');
  assert.match(seen.prompt, /Person: It broke/);
  assert.deepEqual(out, { reply: 'Ready:', draft: { title: 'T', body: 'Body' } });
  await assert.rejects(reports.chat([]), /Say what the problem/);
});

test('the routes answer status, chat and send', async () => {
  const gh = fakeGh((args) =>
    args[0] === 'auth' ? { code: 0, stdout: '', stderr: '' } : { code: 0, stdout: `https://github.com/${REPO}/issues/9`, stderr: '' });
  const claude = () => ({ done: Promise.resolve('What did you click?'), stop() {} });
  const app = express();
  app.use(express.json());
  app.use('/api/report', reportRouter(new IssueReports({ appDir: '/app', repo: REPO, run: gh.run, claude })));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/report`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await (await fetch(`${base}/status`)).json()).github.ok, true);
    assert.deepEqual(await (await post('/chat', { messages: [{ role: 'user', text: 'hi' }] })).json(), { reply: 'What did you click?', draft: null });
    assert.deepEqual(await (await post('/send', { title: 'T', body: 'B' })).json(), { issue: { url: `https://github.com/${REPO}/issues/9`, number: 9 } });
    const bad = await post('/send', { title: '', body: 'B' });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /needs a title/);
  } finally {
    server.close();
  }
});
