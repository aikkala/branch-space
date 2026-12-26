// A Claude account's sign-in running out: noticing it, waiting instead of failing, and signing in again from the page.
// With stand-ins for `claude` (shell scripts) and temporary folders; never a real sign-in. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { Tasks } from './tasks.js';
import { AccountWatch, SOON_MS, CHECK_MS, CHECK_OUT_MS } from './accountWatch.js';
import { ClaudeLogin, claudeLoginFailure, claudeLoginRouter, readLoginUrl } from './claudeLogin.js';
import { looksSignedOut, signedInNow, signedOutOf } from './signedOut.js';
import { signInStatus } from './accounts.js';
import { plainClaudeError, setAccountLookup, setSignInListener, SIGNED_OUT_TEXT } from './claude.js';
import { SOON_MS as PAGE_SOON_MS, signInNotice, untilWords } from '../web/src/signInNotice.js';
import { continueMain } from '../web/src/usageStop.js';
import { canContinue } from '../web/src/unfinished.js';

const ENDED = 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs';
const HOUR = 3600_000;
const work = { id: 'work', name: 'Work', dir: '/nowhere/.claude-work' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-sign-in-'));

async function until(ok, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("Claude's words for a sign-in that ended are recognised, but not work that talks about signing in", () => {
  assert.equal(looksSignedOut(ENDED), true);
  assert.equal(looksSignedOut('Not logged in · Please run /login'), true);
  assert.equal(looksSignedOut('The login form failed to authenticate users; fixed.'), false);
  assert.equal(looksSignedOut(null), false);
  assert.equal(signedOutOf({ type: 'result', is_error: true, result: ENDED }), true);
  assert.equal(signedOutOf({ type: 'result', is_error: false, result: ENDED }), false);
  assert.equal(plainClaudeError(ENDED), SIGNED_OUT_TEXT);
});

test('a sign-in past its end counts as signed out, though Claude Code still says "loggedIn"', async () => {
  assert.equal(signedInNow({ loggedIn: true, loginExpiresAt: new Date(Date.now() - 1).toISOString() }), false);
  assert.equal(signedInNow({ loggedIn: true, loginExpiresAt: new Date(Date.now() + HOUR).toISOString() }), true);
  assert.equal(signedInNow({ loggedIn: true }), true, 'an older Claude Code that does not say when');
  const dir = tmp();
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, '#!/bin/sh\necho \'{"loggedIn":true,"loginExpiresAt":"2020-01-01T00:00:00Z","subscriptionType":"pro"}\'\n', { mode: 0o755 });
  assert.deepEqual(await signInStatus({ id: 'default', dir: null }, { bin }), { signedIn: false, plan: null, expiresAt: Date.parse('2020-01-01T00:00:00Z') });
  fs.rmSync(dir, { recursive: true, force: true });
});

function watching(first) {
  const w = { now: 1_800_000_000_000, res: first, asked: 0, told: [], events: [] };
  w.watch = new AccountWatch({
    accounts: () => [work], status: async () => { w.asked++; return w.res; }, now: () => w.now,
    notify: (e) => w.told.push(e.what), describe: () => ({ projects: [{ id: 'p', name: 'P' }] }),
  });
  for (const e of ['in', 'out']) w.watch.on(e, () => w.events.push(e));
  return w;
}

test('the watch tells once before a sign-in ends, once when it has, and hears when it is signed in again', async () => {
  const w = watching(null);
  const ends = w.now + SOON_MS + CHECK_MS;
  w.res = { signedIn: true, expiresAt: ends };
  await w.watch.tick();
  assert.deepEqual([w.events, w.told], [['in'], []]);
  await w.watch.tick();
  assert.equal(w.asked, 1, 'not asked again before it is due');
  for (let i = 0; i < 3; i++) { w.now += CHECK_MS; await w.watch.tick(); }
  assert.equal(w.told.length, 1);
  assert.match(w.told[0], /sign-in for the account “Work” ends at/);
  // Past its end: noticed at the next look, without waiting for the hourly check.
  w.now = ends + 1;
  assert.equal(w.watch.view('work').signedIn, false);
  w.res = { signedIn: false, expiresAt: ends };
  await w.watch.tick();
  assert.deepEqual(w.events, ['in', 'out']);
  assert.match(w.told[1], /signed out of the account “Work”/);
  // Signed in again in a terminal: found within a minute.
  w.now += CHECK_OUT_MS;
  w.res = { signedIn: true, expiresAt: w.now + 30 * 24 * HOUR };
  await w.watch.tick();
  assert.deepEqual(w.events, ['in', 'out', 'in']);
  assert.equal(w.told.length, 2);
});

test('after a refused run the account counts as signed out until it has another sign-in; old runs change nothing', async () => {
  const w = watching(null);
  const expiresAt = w.now + 20 * 24 * HOUR;
  w.res = { signedIn: true, expiresAt };
  await w.watch.tick();
  const begun = w.now;
  w.now += 1000;
  w.watch.refused(work, begun);
  assert.equal(w.watch.view('work').signedIn, false);
  w.now += CHECK_OUT_MS;
  await w.watch.tick();
  assert.equal(w.watch.view('work').signedIn, false, 'Claude Code still says it is signed in, with the same sign-in');
  w.watch.worked(work, begun);
  assert.equal(w.watch.view('work').signedIn, false, 'a run from before the refusal proves nothing');
  w.watch.worked(work, w.now);
  assert.equal(w.watch.view('work').signedIn, true);
  w.watch.refused(work, w.now);
  w.now += 1000;
  await w.watch.check(work, { fresh: true });
  assert.equal(w.watch.view('work').signedIn, true, 'just signed in by the person');
  w.watch.refused(work, begun);
  assert.equal(w.watch.view('work').signedIn, true, 'a run still on the old sign-in');
  // Claude Code can't say: what was known stays.
  w.res = { signedIn: null };
  w.now += CHECK_MS;
  await w.watch.tick();
  assert.equal(w.watch.view('work').signedIn, true);
});

/** A stand-in claude whose `auth login` prints its address and ends when given a code, or once the file `browser` is there. */
function fakeLogin(dir) {
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, `#!/bin/bash
d="$(dirname "$0")"
echo "$* dir=$CLAUDE_CONFIG_DIR key=$ANTHROPIC_API_KEY" >> "$d/calls"
echo "Opening browser to sign in…"
echo "If the browser didn't open, visit:"
echo "https://claude.ai/oauth/authorize?x=1"
printf "Paste code here if prompted > "
for i in $(seq 1 400); do
  [ -f "$d/browser" ] && exit 0
  if read -t 0.02 code; then
    [ "$code" = good#1 ] && exit 0
    echo "Couldn't log in: That code wasn't accepted."
    exit 1
  fi
done
`, { mode: 0o755 });
  return bin;
}

test("signing in from the page uses the account's own folder, and finishes in the browser or with a pasted code", async () => {
  const dir = tmp();
  const bin = fakeLogin(dir);
  const calls = () => fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n');
  const done = [];
  const people = ['me/personal', 'me/work'];
  const keyBefore = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'not-for-this';
  const login = new ClaudeLogin({ bin: () => bin, check: async () => ({ signedIn: true, plan: 'Team plan' }), who: () => people.shift() ?? 'me/work', onDone: (a) => done.push(a.id) });
  const app = express();
  app.use('/api/claude-login', claudeLoginRouter(login, { find: (id) => [work, { id: 'default', name: 'Default', dir: null }].find((a) => a.id === id) }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const call = async (url, body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/claude-login${url}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
  try {
    let s = await call('/start', { account: 'work' });
    assert.deepEqual([s.state, s.account, s.url], ['waiting', 'work', 'https://claude.ai/oauth/authorize?x=1']);
    assert.equal(calls()[0], `auth login dir=${work.dir} key=`);
    await call('/start', { account: 'work' });
    assert.equal(calls().length, 1, 'asked again: the same sign-in');
    fs.writeFileSync(path.join(dir, 'browser'), '');
    await until(async () => (s = await call('')).state === 'done');
    assert.deepEqual([s.plan, s.changed, done], ['Team plan', true, ['work']], 'and says it is someone else than before');
    fs.rmSync(path.join(dir, 'browser'));

    await call('/start', { account: 'work' });
    assert.match((await call('/code', { code: 'two words' })).error, /doesn’t look like the code/);
    await call('/code', { code: 'wrong' });
    await until(async () => (s = await call('')).state === 'failed');
    assert.equal(s.error, "The sign-in didn’t finish: That code wasn't accepted.");
    assert.match((await call('/code', { code: 'good#1' })).error, /No sign-in is waiting/);
    await call('/start', { account: 'work' });
    await call('/code', { code: ' good#1 ' });
    await until(async () => (s = await call('')).state === 'done');
    assert.equal(s.changed, false);

    // Another account's sign-in takes over the one waiting; cancelling stops it.
    await call('/start', { account: 'work' });
    s = await call('/start', { account: 'default' });
    assert.deepEqual([s.state, s.account], ['waiting', 'default']);
    assert.equal((await call('/cancel', {})).state, 'idle');
    assert.match((await call('/start', { account: 'nobody' })).error, /no such account/);
  } finally {
    if (keyBefore === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = keyBefore;
    login.cancel();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a sign-in that did not work is said plainly', async () => {
  assert.equal(readLoginUrl('visit:\nhttps://claude.ai/x?a=1'), null, 'not before the whole line is there');
  assert.match(claudeLoginFailure({ code: 'ENOENT' }), /isn’t installed/);
  assert.match(claudeLoginFailure({ timedOut: true }), /in time/);
  assert.equal(claudeLoginFailure({ output: "Couldn't log in: getaddrinfo EAI_AGAIN platform.claude.com" }),
    'Branch Space’s computer couldn’t reach Claude to finish the sign-in. Check its internet connection, then try again. (getaddrinfo EAI_AGAIN platform.claude.com)');
  assert.equal(claudeLoginFailure({ output: 'Opening browser to sign in…\nPaste code here if prompted > ' }), 'The sign-in didn’t finish.');
  const missing = new ClaudeLogin({ bin: () => '/nowhere/claude', who: () => null });
  assert.match((await missing.start(work)).error, /isn’t installed/);
});

test('autopilot waits while its account is signed out, and its task picks up from its branch', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const one = list.add({ prompt: 'One', base: 'main' });
    list.setAutopilot({ on: true });
    Object.assign(one, { status: 'building', branch: 'feature/one' });
    const task = list.jobEnded({ branch: 'feature/one', status: 'signedout', signedOut: { account: { id: 'work', name: 'Work' } } });
    assert.deepEqual([task.status, task.resumeFrom], ['waiting', 'feature/one']);
    assert.equal(task.resumeWhy, 'signedout', 'so Claude is not told it hit the usage limit');
    assert.deepEqual(new Tasks(null, dir).autopilot.signedOut, { id: 'work', name: 'Work' }, 'still so after a restart');
    assert.match(list.autopilot.note, /signed out of the account Work/);
    // Out of usage as well: signing in ends only the wait for the sign-in.
    list.limitReached(Date.now() + HOUR);
    assert.equal(list.accountSignedIn(), true);
    assert.equal(list.autopilot.signedOut, null);
    assert.ok(list.autopilot.pausedUntil);
    assert.match(list.autopilot.note, /usage limit/);
    assert.equal(list.accountSignedIn(), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('work stopped by a sign-in that ended keeps its conversation and carries on in it afterwards', async () => {
  const dir = tmp();
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  await git(['config', 'user.name', 'T'], { cwd: repoDir });
  await git(['config', 'user.email', 't@example.com'], { cwd: repoDir });
  await git(['commit', '-q', '--allow-empty', '-m', 'first'], { cwd: repoDir });
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, `#!/bin/sh
cat > /dev/null
echo "RUN $*" | tr '\\n' ' ' >> "${dir}/runs"; echo >> "${dir}/runs"
if [ -f "${dir}/in" ]; then
  echo hi > hello.txt
  echo '{"type":"system","subtype":"init","session_id":"s1"}'
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Done"}]}}'
  echo '{"type":"result","is_error":false,"result":"Added it.","session_id":"s1"}'
  exit 0
fi
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '${JSON.stringify({ type: 'result', is_error: true, result: ENDED, session_id: 's1' })}'
exit 1
`, { mode: 0o755 });
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = bin;
  const news = [];
  setAccountLookup(() => ({ id: 'work', name: 'Work', dir: null }));
  setSignInListener({ refused: (a) => news.push(`refused ${a.id}`), worked: (a) => news.push(`worked ${a.id}`) });
  let project;
  let server;
  try {
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, checkEvidenceAfterJobs: false });
    const app = express();
    app.use(express.json());
    app.use('/api/p', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/p${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    const added = await call('/tasks', { prompt: 'Add hello', base: 'main' });
    const branch = (await call('/tasks/start', { id: added.task.id })).task.branch;
    const job = () => project.jobs.list()[branch];
    const runs = () => fs.readFileSync(path.join(dir, 'runs'), 'utf8').trim().split('\n').filter((l) => l.includes('--permission-mode acceptEdits'));
    await until(() => job()?.status === 'signedout');
    assert.equal(job().signedOut.account.name, 'Work');
    assert.ok(news.includes('refused work'));
    assert.equal(project.tasks.tasks[0].status, 'waiting', 'not failed');

    // Tried again while still signed out: it stops the same way, without starting a fresh conversation over it.
    const count = runs().length;
    await call('/branches/continue', { branch });
    await until(() => job()?.status === 'signedout' && job().attempts?.length === 1);
    assert.equal(runs().length, count + 1);
    assert.equal(job().sessionId, 's1');

    // What the page offers: signing in while it is out, then carrying on.
    const out = { id: 'work', name: 'Work', signedIn: false };
    const signedIn = { ...out, signedIn: true, expiresAt: null };
    assert.equal(canContinue(job()), true);
    assert.equal(continueMain(job(), out).kind, 'signin');
    assert.equal(continueMain(job(), signedIn).kind, 'now');
    assert.deepEqual(signInNotice({ account: signedIn, jobs: project.jobs.list() }).branches, [branch]);

    fs.writeFileSync(path.join(dir, 'in'), '');
    assert.deepEqual(await call('/branches/continue-stopped', { branches: [branch] }), { continued: [branch], problems: [] });
    await until(() => job()?.status === 'done');
    assert.match(runs().find((l, i) => i > count), /--resume s1/);
    assert.equal(project.tasks.tasks[0].status, 'done');
    assert.ok(news.includes('worked work'));
  } finally {
    setSignInListener(null);
    setAccountLookup(() => ({ id: 'default', name: 'Default', dir: null }));
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the page's notice: signed out, ending soon (until put away), work to continue, or nothing", () => {
  const now = 1_800_000_000_000;
  const at = (ms) => ({ id: 'work', name: 'Work', signedIn: true, expiresAt: now + ms });
  assert.equal(PAGE_SOON_MS, SOON_MS);
  assert.equal(signInNotice({ account: { id: 'x', signedIn: null }, now }), null, 'not known: nothing');
  assert.equal(signInNotice({ account: at(SOON_MS + 1), now }), null);
  assert.equal(signInNotice({ account: { ...at(HOUR), signedIn: false }, now }).kind, 'out');
  const soon = signInNotice({ account: at(50 * HOUR), now });
  assert.deepEqual([soon.kind, soon.when], ['soon', 'in 2 days']);
  assert.equal(signInNotice({ account: at(50 * HOUR), now, hidden: soon.key }), null);
  assert.equal(signInNotice({ account: at(50 * HOUR), now: now + 25 * HOUR, hidden: soon.key }).kind, 'soon', 'again the next day');
  assert.deepEqual([untilWords(now + 1000, now), untilWords(now + HOUR, now)], ['in less than an hour', 'in 1 hour']);
  // Autopilot carries its own task on by itself: nothing to offer for that one.
  const jobs = { a: { branch: 'a', status: 'signedout' }, b: { branch: 'b', status: 'signedout' } };
  const tasks = { autopilot: { on: true }, tasks: [{ id: 1, status: 'waiting', resumeFrom: 'a' }] };
  assert.deepEqual(signInNotice({ account: at(SOON_MS * 5), jobs, tasks, now }).branches, ['b']);
});
