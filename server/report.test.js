// "Report an issue": run with npm test.
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  splitDetails,
  DETAILS_HEADING,
  CAUSE_HEADING,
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
  assert.deepEqual(draft, { title: 'Dark theme', body: 'Please add one.', cause: '', details: '' });
});

test('parseReply keeps a code block inside the issue (four backticks, a named or a bare inner fence: #37)', () => {
  const tb = 'Traceback (most recent call last):\nZeroDivisionError';
  for (const [open, inner, close] of [['````issue', '```', '````'], ['```issue', '```text', '```'], ['```issue', '```', '```']]) {
    const text = `Here it is:\n\n${open}\nTitle: Crash\n\nIt crashes:\n${inner}\n${tb}\n\`\`\`\nPlease fix.\n${close}\n\nCheck it below.`;
    const { reply, draft } = parseReply(text);
    assert.equal(draft.title, 'Crash');
    assert.equal(draft.body, `It crashes:\n${inner}\n${tb}\n\`\`\`\nPlease fix.`);
    assert.equal(reply, 'Here it is:\n\nCheck it below.');
  }
  assert.match(reportPrompt([]), /four\s+backticks/);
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
  assert.deepEqual(out, { reply: 'Ready:', draft: { title: 'T', body: 'Body', cause: '', details: '' } });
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

// ---- letting Claude look where a problem happened (only with the person's yes) ------------------------------

const SECRET = 'Changes:\n- ENOENT /home/alice/proj/x.js for alice@example.com token=ghp_abcdefghijklmnopqrstuvwxyz0123456789';

/** A Claude stand-in that remembers every prompt (and set of options) it was given. */
function fakeClaude(answer = 'What did you click?') {
  const prompts = [];
  const calls = [];
  const claude = (opts) => {
    prompts.push(opts.prompt);
    calls.push(opts);
    return { done: Promise.resolve(answer), stop() {} };
  };
  return { claude, prompts, calls };
}

test('without a yes nothing is gathered and Claude sees no background details', async () => {
  let gathered = 0;
  const gather = () => { gathered += 1; return SECRET; };
  const { claude, prompts } = fakeClaude();
  const reports = new IssueReports({ appDir: '/app', repo: REPO, claude, gather });
  await reports.chat([{ role: 'user', text: 'It broke' }]);
  await reports.chat([{ role: 'user', text: 'It broke' }], { writeNow: true });
  await assert.rejects(reports.details({ project: 'p1', branch: 'b' }), /only gathered when you agree/);
  await assert.rejects(reports.details({ consent: 'yes', project: 'p1' }), /only gathered when you agree/);
  assert.equal(gathered, 0);
  for (const p of prompts) {
    assert.doesNotMatch(p, /BACKGROUND START/);
    assert.doesNotMatch(p, /ENOENT|alice/);
  }
});

test('the routes gather nothing for a chat or a details request without a yes', async () => {
  let gathered = 0;
  const gather = () => { gathered += 1; return SECRET; };
  const { claude, prompts } = fakeClaude();
  const app = express();
  app.use(express.json());
  app.use('/api/report', reportRouter(new IssueReports({ appDir: '/app', repo: REPO, claude, gather })));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/report`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/chat', { messages: [{ role: 'user', text: 'hi' }], project: 'p1', branch: 'b' })).status, 200);
    assert.equal((await post('/details', { project: 'p1', branch: 'b' })).status, 400);
    assert.equal((await post('/details', { consent: 'true', project: 'p1' })).status, 400);
    assert.equal(gathered, 0);
    assert.doesNotMatch(prompts[0], /BACKGROUND START/);
    // With a yes, the details come back cleaned, and only then.
    const yes = await (await post('/details', { consent: true, project: 'p1', branch: 'feature/x' })).json();
    assert.equal(gathered, 1);
    assert.match(yes.details, /ENOENT ~\/proj\/x\.js/);
    assert.doesNotMatch(yes.details, /alice|ghp_/);
  } finally {
    server.close();
  }
});

test('gather is told the project, branch and commit chosen', async () => {
  let seen = null;
  const reports = new IssueReports({ gather: (where) => { seen = where; return 'Project open: demo'; } });
  assert.deepEqual(await reports.details({ consent: true, project: 'p1', branch: 'feature/x', commit: 'abc' }), { details: 'Project open: demo', share: null, files: [] });
  assert.deepEqual(seen, { project: 'p1', branch: 'feature/x', commit: 'abc' });
});

test('Claude may open the copy of the commit’s files only together with the details, until it is forgotten', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-report-test-'));
  fs.writeFileSync(path.join(dir, 'a.js'), 'x');
  const { claude, prompts, calls } = fakeClaude();
  const reports = new IssueReports({ appDir: '/app', repo: REPO, claude, gather: async () => ({ text: 'Where it went wrong: branch b', dir, files: ['a.js'] }) });
  const got = await reports.details({ consent: true, project: 'p1', branch: 'b' });
  assert.equal(got.details, 'Where it went wrong: branch b');
  assert.deepEqual(got.files, ['a.js']);
  assert.ok(got.share);
  await reports.chat([{ role: 'user', text: 'It broke' }], { details: got.details, share: got.share, kind: 'problem' });
  assert.deepEqual(calls[0].addDirs, [dir]);
  assert.match(prompts[0], new RegExp(`files that commit changed[^\\n]*are in the folder ${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(prompts[0], /This is about a problem|said this is about a problem/);
  // Without the details (e.g. an idea), the folder isn't given, whatever the page says.
  await reports.chat([{ role: 'user', text: 'An idea' }], { share: got.share, kind: 'idea' });
  assert.equal(calls[1].addDirs, undefined);
  assert.match(prompts[1], /an idea or a wish/);
  assert.doesNotMatch(prompts[1], /BACKGROUND START/);
  // Forgetting removes the folder; afterwards Claude isn't pointed at it.
  assert.equal(reports.forget(got.share), true);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(reports.forget(got.share), false);
  await reports.chat([{ role: 'user', text: 'It broke' }], { details: got.details, share: got.share });
  assert.equal(calls[2].addDirs, undefined);
});

test('copies nobody forgot are removed after a few hours', async () => {
  let now = 0;
  const dirs = [];
  const gather = async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-report-test-'));
    dirs.push(dir);
    return { text: 't', dir, files: ['a'] };
  };
  const reports = new IssueReports({ gather, now: () => now });
  await reports.details({ consent: true, project: 'p', branch: 'b' });
  now = 4 * 60 * 60 * 1000;
  await reports.details({ consent: true, project: 'p', branch: 'b' });
  assert.equal(fs.existsSync(dirs[0]), false);
  assert.equal(fs.existsSync(dirs[1]), true);
  fs.rmSync(dirs[1], { recursive: true, force: true });
});

test('places lists where it could have gone wrong, only for an open project', async () => {
  let seen = null;
  const reports = new IssueReports({ places: (where) => { seen = where; return { branches: [{ name: 'main' }], defaultBranch: 'main', branch: 'main', commits: [] }; } });
  assert.deepEqual(await reports.places({}), { branches: [], defaultBranch: null, branch: null, commits: [] });
  assert.equal(seen, null);
  assert.equal((await reports.places({ project: 'p1', branch: 'x' })).branch, 'main');
  assert.deepEqual(seen, { project: 'p1', branch: 'x' });
});

test('shared details reach Claude labelled as background, cleaned again', async () => {
  const { claude, prompts } = fakeClaude();
  const reports = new IssueReports({ appDir: '/app', repo: REPO, claude });
  await reports.chat([{ role: 'user', text: 'It broke' }], { details: SECRET });
  const p = prompts[0];
  assert.match(p, /agreed to let you look there/);
  assert.match(p, /BACKGROUND START\nChanges:\n- ENOENT ~\/proj\/x\.js for \[email removed\] token=\[removed\]\nBACKGROUND END/);
  assert.match(p, new RegExp(DETAILS_HEADING));
  assert.match(p, /Leave out anything private/);
  assert.doesNotMatch(p, /alice|ghp_/);
});

test('the issue’s "Details from Branch Space" section is split out and put back when sending', async () => {
  const { draft } = parseReply('```issue\nTitle: Crash\n\nIt crashed.\n\n## Details from Branch Space\n\n- Error: boom\n```');
  assert.deepEqual(draft, { title: 'Crash', body: 'It crashed.', cause: '', details: '- Error: boom' });
  assert.deepEqual(splitDetails('Just text'), { body: 'Just text', cause: '', details: '' });
  const gh = fakeGh(() => ({ code: 0, stdout: `https://github.com/${REPO}/issues/3`, stderr: '' }));
  const reports = new IssueReports({ repo: REPO, run: gh.run });
  await reports.send({ title: 'Crash', body: 'It crashed.', details: '- Error: boom' });
  assert.match(gh.calls[0][7], /^It crashed\.\n\n## Details from Branch Space\n\n- Error: boom\n\n---/);
  // Removing the details leaves the issue as the person wrote it.
  await reports.send({ title: 'Crash', body: 'It crashed.', details: '' });
  assert.match(gh.calls[1][7], /^It crashed\.\n\n---/);
});

test('for a problem Claude is told to look for the likely cause once, just before writing the issue', () => {
  const messages = [{ role: 'user', text: 'Merging did nothing' }];
  const p = reportPrompt(messages, { repo: REPO, kind: 'problem' });
  assert.match(p, /take one short, focused look for the likely cause in Branch Space's code/);
  assert.match(p, /Do this once, in the reply where you write the issue, not on every message/);
  assert.match(p, /don't look at the code for every message/);
  assert.ok(p.includes(`starts with the line "${CAUSE_HEADING}"`));
  assert.match(p, /This is Claude's guess, not a confirmed diagnosis/);
  assert.match(p, /how sure you are/);
  assert.match(p, /If you found nothing convincing, leave the section out/);
  assert.match(p, /Never name the person's own projects, branches or files/);
  // Without shared details, only Branch Space's own code is mentioned as a place to look.
  assert.doesNotMatch(p, /likely cause in [^.]*background details/);
  // With them, the background and the copy of the commit's files are places to look too.
  const shared = reportPrompt(messages, { kind: 'problem', details: 'Error: boom', filesDir: '/tmp/share' });
  assert.match(shared, /likely cause in Branch Space's code in the folder you are in, the background details below, the copies of the commit's files/);
  assert.ok(shared.indexOf(CAUSE_HEADING) < shared.lastIndexOf(DETAILS_HEADING));
  assert.match(shared, /at the very end \(after any "## Likely cause" section\)/);
});

test('an idea, or a problem not yet said to be one, never asks Claude to look for a cause', () => {
  const messages = [{ role: 'user', text: 'A dark theme please' }];
  const idea = reportPrompt(messages, { kind: 'idea' });
  assert.ok(!idea.includes(CAUSE_HEADING));
  assert.match(idea, /don't need to look at Branch Space's code/);
  assert.ok(!reportPrompt(messages, {}).includes(CAUSE_HEADING));
});

test('the "Likely cause" section is split out whether it comes before or after the details', () => {
  const before = parseReply('Ready:\n```issue\nTitle: Crash\n\nIt crashed.\n\n## Likely cause\n\n_Guess._ server/repo.js merge\n\n## Details from Branch Space\n\n- Error: boom\n```');
  assert.deepEqual(before.draft, { title: 'Crash', body: 'It crashed.', cause: '_Guess._ server/repo.js merge', details: '- Error: boom' });
  const after = splitDetails('It crashed.\n\n### Details from Branch Space:\n\n- Error: boom\n\n**Likely cause** is not a heading\n\n### Likely cause:\n\nmerge in repo.js');
  assert.deepEqual(after, { body: 'It crashed.', cause: 'merge in repo.js', details: '- Error: boom\n\n**Likely cause** is not a heading' });
  assert.deepEqual(splitDetails('It crashed.\n\n## Likely cause\n\nmerge'), { body: 'It crashed.', cause: 'merge', details: '' });
});

test('the guess at the cause is sent between the main part and the details, and can be removed', async () => {
  const gh = fakeGh(() => ({ code: 0, stdout: `https://github.com/${REPO}/issues/4`, stderr: '' }));
  const reports = new IssueReports({ repo: REPO, run: gh.run });
  await reports.send({ title: 'Crash', body: 'It crashed.', cause: 'merge in repo.js', details: '- Error: boom' });
  assert.match(gh.calls[0][7], /^It crashed\.\n\n## Likely cause\n\nmerge in repo\.js\n\n## Details from Branch Space\n\n- Error: boom\n\n---/);
  await reports.send({ title: 'Crash', body: 'It crashed.', cause: '', details: '' });
  assert.match(gh.calls[1][7], /^It crashed\.\n\n---/);
  // A guess alone is enough text to send.
  await reports.send({ title: 'Crash', body: '', cause: 'merge' });
  assert.match(gh.calls[2][7], /^## Likely cause\n\nmerge/);
});

test('the send route passes the guess at the cause on', async () => {
  const gh = fakeGh(() => ({ code: 0, stdout: `https://github.com/${REPO}/issues/5`, stderr: '' }));
  const app = express();
  app.use(express.json());
  app.use('/api/report', reportRouter(new IssueReports({ repo: REPO, run: gh.run })));
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const r = await fetch(`http://127.0.0.1:${port}/api/report/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Crash', body: 'It crashed.', cause: 'merge' }),
    });
    assert.equal(r.status, 200);
    assert.match(gh.calls[0][7], /## Likely cause\n\nmerge/);
  } finally {
    server.close();
  }
});
