// Run with: npm test — right after a PR is accepted here, the main line here is brought up to date with GitHub's
// (POST /prs/:number/accept, then runCatchUp in project.js), and the note the picture shows when it can't be.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { catchUpState, unreachedWords } from './prCatchUp.js';
import { goingInList, catchUpNote } from '../web/src/prCatchUp.js';
import { openPrList } from '../web/src/layout.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const sha = async (cwd, ref) => (await git(['rev-parse', ref], { cwd })).stdout.trim();
async function commit(cwd, file, text, message) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', message], { cwd });
}

/**
 * "GitHub" (a bare repository) with PR #25's branch `feature/dark`, the place where GitHub does its merges (`web`), and
 * the person's folder (`work`), cloned from it, whose address is GitHub's (git is sent to the bare repository). A
 * stand-in for GitHub's command-line tool answers from files; accepting PR #25 merges it on "GitHub" (and, with
 * `cut-off`, then makes GitHub unreachable, as with no network; with `slow-after`, its other answers then take a second,
 * so the rest of the catch-up after the main line here moved takes a while).
 */
async function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-catchup-')));
  const [bare, web, work] = ['hub.git', 'web', 'work'].map((n) => path.join(dir, n));
  await git(['init', '-q', '--bare', '-b', 'main', bare]);
  await git(['init', '-q', '-b', 'main', web]);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.com']]) await git(['config', k, v], { cwd: web });
  await commit(web, 'a.txt', '1', 'start');
  await git(['checkout', '-q', '-b', 'feature/dark'], { cwd: web });
  await commit(web, 'dark.txt', 'dark', 'Dark look');
  await git(['checkout', '-q', 'main'], { cwd: web });
  await git(['push', '-q', bare, 'main', 'feature/dark'], { cwd: web });
  await git(['clone', '-q', bare, work]);
  await git(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: work });
  await git(['config', `url.file://${bare}.insteadOf`, 'https://github.com/o/r.git'], { cwd: work });
  const write = (name, data) => fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data));
  write('pr.json', { title: 'Dark look', body: '', headRefName: 'feature/dark', headRefOid: await sha(web, 'feature/dark'), baseRefName: 'main', isCrossRepository: false });
  write('merged.json', []);
  write('merged-after.json', [{ number: 25, baseRefName: 'main', headRefName: 'feature/dark', mergedAt: new Date().toISOString() }]);
  const gh = path.join(dir, 'gh');
  fs.writeFileSync(gh, `#!/bin/sh
case "$*" in
  "pr merge 25 "*)
    cd "${web}" && git merge -q --no-ff -m "Merge pull request #25" feature/dark && git push -q "${bare}" main || exit 1
    cp "${dir}/merged-after.json" "${dir}/merged.json"
    if [ -f "${dir}/slow-after" ]; then touch "${dir}/slow"; fi
    if [ -f "${dir}/cut-off" ]; then mv "${bare}" "${bare}.away"; fi ;;
  *"--state merged"*) cat "${dir}/merged.json" ;;
  *"pr view 25 "*) cat "${dir}/pr.json" ;;
  *) if [ -f "${dir}/slow" ]; then sleep 1; fi; echo '[]' ;;
esac
`, { mode: 0o755 });
  return { dir, bare, web, work, gh };
}

/** Open `work` as a project with a little web server in front of it; `api(url, method, body)` calls its routes. */
async function serve({ dir, work, gh }) {
  const saved = process.env.GH_BIN;
  process.env.GH_BIN = gh;
  const errors = [];
  const project = await openProject(work, { dataDir: path.join(dir, 'data'), syncSeconds: 0, prCheckSeconds: 0, downloadSeconds: 0, log: { log() {}, error: (e) => errors.push(e) } });
  const messages = [];
  project.addClient({ readyState: 1, send: (d) => messages.push(JSON.parse(d)), on() {}, close() {} });
  const app = express();
  app.use(express.json());
  app.use('/api', project.router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const api = async (url, method = 'GET', body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : method === 'POST' ? '{}' : undefined,
    });
    return res.json();
  };
  // Wait until no PR is being brought in any more; resolves to the notes left.
  const settled = async () => {
    for (let i = 0; i < 200; i++) {
      const notes = (await api('/state')).prCatchUps;
      if (!notes.some((c) => c.state === 'going')) return notes;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('the catch-up never finished');
  };
  const close = () => {
    server.close();
    project.close();
    if (saved === undefined) delete process.env.GH_BIN;
    else process.env.GH_BIN = saved;
  };
  return { api, settled, messages, errors, close };
}

test('right after a PR is accepted, the main line here simply moves ahead to GitHub\'s, and the PR stops being "going in"', async () => {
  const setupDone = await setup();
  const { dir, bare, work } = setupDone;
  let s;
  try {
    s = await serve(setupDone);
    const before = await sha(work, 'main');
    const res = await s.api('/prs/25/accept', 'POST');
    assert.equal(res.action, 'accept');
    // The page hears at once that the PR is being brought in; the rest happens after the answer.
    assert.deepEqual([res.catchUp.number, res.catchUp.base, res.catchUp.branch, res.catchUp.state], [25, 'main', 'feature/dark', 'going']);

    const notes = await s.settled();
    assert.deepEqual(notes, [], 'no note is left: the main line here caught up');
    const github = await sha(bare, 'main');
    assert.notEqual(github, before);
    // Moved straight ahead to GitHub's main line: no merge of its own, nothing forced.
    assert.equal(await sha(work, 'main'), github);
    assert.equal((await git(['merge-base', '--is-ancestor', before, 'main'], { cwd: work, allowFail: true })).code, 0);
    assert.equal(fs.readFileSync(path.join(work, 'dark.txt'), 'utf8'), 'dark', "the project folder has the PR's work");
    const state = await s.api('/state');
    assert.deepEqual(state.defaultVsShared && [state.defaultVsShared.ahead, state.defaultVsShared.behind], [0, 0]);
    assert.ok(s.messages.some((m) => m.type === 'graph'), 'the picture is told to redraw');
    assert.deepEqual(s.errors, []);
  } finally {
    s?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no picture has the main line\'s new commits while the PR is still "going in" (its line would slide to them)', async () => {
  const setupDone = await setup();
  const { dir, bare, work } = setupDone;
  let s;
  try {
    // GitHub answers slowly once the PR is in, so the catch-up's last steps (after the main line here moved) take a while.
    fs.writeFileSync(path.join(dir, 'slow-after'), '');
    const before = await sha(work, 'main');
    s = await serve(setupDone);
    const res = await s.api('/prs/25/accept', 'POST');
    assert.equal(res.catchUp.state, 'going');
    const seen = [];
    for (let i = 0; i < 400; i++) {
      const state = await s.api('/state');
      const main = state.branches.find((b) => b.name === 'main')?.sha;
      const going = state.prCatchUps.some((c) => c.number === 25 && c.state === 'going');
      seen.push({ moved: main !== before, going });
      if (main !== before && !going && !state.prCatchUps.length && seen.filter((x) => x.moved).length > 5) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(seen.some((x) => x.moved), 'the main line here moved on to GitHub\'s');
    assert.equal(await sha(work, 'main'), await sha(bare, 'main'));
    assert.deepEqual(seen.filter((x) => x.moved && x.going), [], 'never the new commits together with "going in"');
    await s.settled();
    assert.deepEqual(s.errors, []);
  } finally {
    s?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when the main line here has work not sent to GitHub yet, it is left alone and a note says so until it is sorted out', async () => {
  const setupDone = await setup();
  const { dir, bare, work } = setupDone;
  let s;
  try {
    // A change of the person's own on the main line here, not sent to GitHub.
    await commit(work, 'mine.txt', 'mine', 'My own change');
    const mine = await sha(work, 'main');
    s = await serve(setupDone);
    await s.api('/prs/25/accept', 'POST');
    const notes = await s.settled();
    assert.deepEqual(notes.map((c) => [c.number, c.state, c.ahead, c.base]), [[25, 'diverged', 1, 'main']]);
    // Nothing done by itself: no merge, nothing sent, the main line here is as it was.
    assert.equal(await sha(work, 'main'), mine);
    assert.notEqual(await sha(bare, 'main'), mine);
    assert.equal((await git(['merge-base', '--is-ancestor', mine, 'refs/remotes/origin/main'], { cwd: work, allowFail: true })).code, 1);
    // GitHub's main line was downloaded, so the picture shows where it is.
    assert.equal(await sha(work, 'refs/remotes/origin/main'), await sha(bare, 'main'));
    // The note says it plainly.
    assert.match(catchUpNote(notes[0], { defaultBranch: 'main' }).text, /PR #25 is in GitHub's main line\. Yours has 1 commit not sent yet/);

    // Putting the note away keeps it away.
    await s.api('/prs/25/catch-up/dismiss', 'POST');
    assert.deepEqual((await s.api('/state')).prCatchUps, []);

    // Accepted again later (say from "Try again"): once the person brings GitHub's changes in, the note goes by itself.
    await s.api('/prs/25/catch-up', 'POST', { base: 'main', branch: 'feature/dark' });
    assert.equal((await s.settled())[0].state, 'diverged');
    await git([...ID, 'merge', '-q', '--no-edit', 'origin/main'], { cwd: work });
    assert.deepEqual((await s.api('/state')).prCatchUps, []);
    assert.deepEqual(s.errors, []);
  } finally {
    s?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when GitHub can\'t be reached after the accept, the note says so, and "Try again" runs the same catch-up', async () => {
  const setupDone = await setup();
  const { dir, bare, work } = setupDone;
  let s;
  try {
    fs.writeFileSync(path.join(dir, 'cut-off'), '');
    const before = await sha(work, 'main');
    s = await serve(setupDone);
    await s.api('/prs/25/accept', 'POST');
    const [note] = await s.settled();
    assert.equal(note.state, 'failed');
    assert.match(note.error, /couldn't be reached/);
    assert.equal(await sha(work, 'main'), before);
    assert.match(catchUpNote(note, { defaultBranch: 'main' }).text, /PR #25 was accepted, but your main line couldn't be brought up to date/);

    // The network is back: "Try again" brings the main line up to date.
    fs.renameSync(`${bare}.away`, bare);
    const again = await s.api('/prs/25/catch-up', 'POST');
    assert.equal(again.catchUp.state, 'going');
    assert.deepEqual(await s.settled(), []);
    assert.equal(await sha(work, 'main'), await sha(bare, 'main'));
  } finally {
    s?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a "couldn\'t reach GitHub" note goes by itself once a later check reaches GitHub and the main line catches up', async () => {
  const setupDone = await setup();
  const { dir, bare, work } = setupDone;
  let s;
  try {
    fs.writeFileSync(path.join(dir, 'cut-off'), '');
    s = await serve(setupDone);
    await s.api('/prs/25/accept', 'POST');
    assert.equal((await s.settled())[0].state, 'failed');
    fs.renameSync(`${bare}.away`, bare);
    await s.api('/github/check', 'POST');
    assert.deepEqual((await s.api('/state')).prCatchUps, []);
    assert.equal(await sha(work, 'main'), await sha(bare, 'main'));
  } finally {
    s?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Try again" for a PR with nothing to bring in is refused plainly', async () => {
  const setupDone = await setup();
  let s;
  try {
    s = await serve(setupDone);
    const res = await s.api('/prs/7/catch-up', 'POST');
    assert.match(res.error, /nothing to bring in for PR #7/);
  } finally {
    s?.close();
    fs.rmSync(setupDone.dir, { recursive: true, force: true });
  }
});

test('how a catch-up went, from the main line\'s comparison with GitHub\'s', () => {
  assert.deepEqual(catchUpState(null), { state: 'done' });
  assert.deepEqual(catchUpState({ ahead: 2, behind: 0 }), { state: 'done' });
  assert.deepEqual(catchUpState({ ahead: 0, behind: 0, missing: true }), { state: 'done' });
  assert.deepEqual(catchUpState({ ahead: 2, behind: 1 }), { state: 'diverged', ahead: 2, reason: null, error: null });
  assert.equal(catchUpState({ ahead: 0, behind: 1 }, 'dirty').reason, 'dirty');
  assert.equal(catchUpState({ ahead: 0, behind: 1 }, 'busy').reason, 'busy');
  assert.equal(catchUpState({ ahead: 0, behind: 1 }, null, { busy: true }).reason, 'busy');
  assert.equal(catchUpState({ ahead: 0, behind: 1 }, 'failed').reason, 'failed');
  assert.match(unreachedWords('fatal: unable to access https://github.com/o/r.git/: Could not resolve host: github.com'), /couldn't be reached/);
  assert.match(unreachedWords(''), /couldn't be reached/);
  assert.match(unreachedWords('remote: Permission to o/r.git denied'), /signed in/);
});

test('the PR being brought in keeps its line, faded, until the main line here has caught up', () => {
  const accepting = [{ number: 25, branch: 'feature/dark', base: 'main', title: 'Dark look' }];
  const catchUps = [
    { number: 25, branch: 'feature/dark', base: 'main', state: 'going' },
    { number: 30, branch: 'feature/x', base: 'main', state: 'diverged', ahead: 2 },
  ];
  // Pressing Accept, and the server's "going" entry, are the same PR once.
  assert.deepEqual(goingInList({ catchUps, accepting }).map((g) => g.number), [25]);
  assert.deepEqual(goingInList({ catchUps: [], accepting: [] }), []);

  // Marked accepted here already: the line stays while it goes in, marked as going in; the others are as before.
  const prs = { 'feature/dark': { number: 25, base: 'main', state: 'merged', title: 'Dark look' }, 'feature/y': { number: 31, base: 'main', state: 'open' } };
  assert.deepEqual(openPrList({ prs }).map((p) => p.number), [31]);
  const open = openPrList({ prs, goingIn: goingInList({ catchUps, accepting }) });
  assert.deepEqual(open.map((p) => [p.number, p.branch, !!p.goingIn]), [[31, 'feature/y', false], [25, 'feature/dark', true]]);
  // Still open on GitHub's list a moment longer: the same one line, marked.
  const listed = openPrList({ githubPrs: [{ number: 25, branch: 'feature/dark', base: 'main' }], goingIn: [{ number: 25, branch: 'feature/dark', base: 'main' }] });
  assert.deepEqual(listed.map((p) => [p.number, !!p.goingIn]), [[25, true]]);
});

test('the notes say plainly what is going on, with no git words', () => {
  const going = catchUpNote({ number: 25, base: 'main', state: 'going' }, { defaultBranch: 'main' });
  assert.equal(going.text, 'Bringing PR #25 into your main line…');
  assert.equal(going.kind, 'going');
  assert.equal(catchUpNote({ number: 25, base: 'release', state: 'going' }, { defaultBranch: 'main' }).text, 'Bringing PR #25 into your “release”…');
  const diverged = catchUpNote({ number: 25, base: 'main', state: 'diverged', ahead: 2 }, { defaultBranch: 'main' });
  assert.equal(diverged.text, "PR #25 is in GitHub's main line. Yours has 2 commits not sent yet.");
  assert.ok(diverged.bringIn && diverged.dismiss && !diverged.retry);
  assert.match(catchUpNote({ number: 25, base: 'main', state: 'held', reason: 'busy' }, { defaultBranch: 'main' }).text, /once Claude has finished/);
  assert.match(catchUpNote({ number: 25, base: 'main', state: 'held', reason: 'dirty' }, { defaultBranch: 'main' }).text, /uncommitted changes in your project folder/);
  const failed = catchUpNote({ number: 25, base: 'main', state: 'failed', error: "GitHub couldn't be reached." }, { defaultBranch: 'main' });
  assert.ok(failed.retry);
  for (const note of [going, diverged, failed]) assert.doesNotMatch(note.text, /\b(fetch|push|pull|merge|commit|rebase|origin|fast-forward)\b/i);
});
