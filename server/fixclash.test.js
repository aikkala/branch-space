// Fixing a clashing PR whose branch is only on GitHub (or in someone else's copy), end to end with stand-ins for
// GitHub (`gh`) and Claude. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const GITHUB_URL = 'https://github.com/owner/project.git';

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
}

async function commit(cwd, file, text, message) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', '.'], { cwd });
  await git([...ID, 'commit', '-q', '-m', message], { cwd });
  return (await git(['rev-parse', 'HEAD'], { cwd })).stdout.trim();
}

/**
 * A project whose "GitHub" is a bare repository on disk (its address looks like GitHub's, and git is told to use the
 * folder instead). PR #13 changes a.txt on the branch `prBranch`, which is only on GitHub; the main line changed the
 * same line after it, so the two clash. With `fromFork`, the PR's work is only in GitHub's PR refs (it came from
 * someone else's copy), not on a branch there.
 */
async function setup(dir, { prBranch, fromFork = false }) {
  const bare = path.join(dir, 'origin.git');
  await git(['init', '-q', '--bare', '-b', 'main', bare]);
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  await git(['config', `url.${bare}.insteadOf`, GITHUB_URL], { cwd: repoDir });
  await git(['remote', 'add', 'origin', GITHUB_URL], { cwd: repoDir });
  await commit(repoDir, 'a.txt', 'hello\n', 'first');
  await git(['push', '-q', 'origin', 'main'], { cwd: repoDir });
  await git(['checkout', '-q', '-b', 'work'], { cwd: repoDir });
  const prSha = await commit(repoDir, 'a.txt', 'from PR\n', 'PR change');
  await git(['push', '-q', 'origin', `work:refs/pull/13/head`], { cwd: repoDir });
  if (!fromFork) await git(['push', '-q', 'origin', `work:refs/heads/${prBranch}`], { cwd: repoDir });
  await git(['checkout', '-q', 'main'], { cwd: repoDir });
  await git(['branch', '-q', '-D', 'work'], { cwd: repoDir });
  await commit(repoDir, 'a.txt', 'from main\n', 'main change');
  await git(['push', '-q', 'origin', 'main'], { cwd: repoDir });
  await git(['fetch', '-q', 'origin'], { cwd: repoDir });

  // Stand-in for gh: PR #13 as GitHub describes it; everything else is an empty answer.
  const pr = {
    number: 13, title: 'Change the greeting', url: 'https://github.com/owner/project/pull/13', body: '', author: { login: 'someone' },
    state: 'OPEN', headRefName: prBranch, baseRefName: 'main', headRefOid: prSha, mergeable: 'CONFLICTING',
    isCrossRepository: fromFork, reviews: [], comments: [], labels: [],
  };
  fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify(pr));
  const gh = path.join(dir, 'fake-gh.sh');
  fs.writeFileSync(gh, `#!/bin/sh
if [ "$1" = pr ] && [ "$2" = view ]; then cat '${path.join(dir, 'pr.json')}'; exit 0; fi
echo '[]'
`, { mode: 0o755 });

  // Stand-in for Claude: asked to sort out the clash, it keeps both lines and finishes the merge. Asked to fix a
  // review's findings, it writes fixed.txt and commits it. What it was asked is kept in prompts.txt.
  const claude = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(claude, `#!/bin/sh
input=$(cat)
printf '%s\\n' "$input" >> '${path.join(dir, 'prompts.txt')}'
if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
  printf 'from main\\nfrom PR\\n' > a.txt
  git add -A && git commit -q -m "Sort out the clash"
elif printf '%s' "$input" | grep -q 'from a review of pull request'; then
  echo fixed > fixed.txt
  git add -A && git commit -q -m "Fix the review's findings"
fi
echo '{"type":"result","result":"done"}'
`, { mode: 0o755 });
  return { dir, repoDir, bare, prSha, gh, claude };
}

async function withProject(opts, fn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-fixclash-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const setupInfo = await setup(dir, opts);
    Object.assign(process.env, {
      CLAUDE_BIN: setupInfo.claude,
      GH_BIN: setupInfo.gh,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
    });
    project = await openProject(setupInfo.repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, body === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    await fn({ ...setupInfo, project, call });
  } finally {
    server?.close();
    project?.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a clashing PR whose branch is only on GitHub gets a branch here, Claude fixes it, and the fix is sent only when asked', async () => {
  await withProject({ prBranch: 'greeting' }, async ({ repoDir, bare, prSha, project, call }) => {
    const clash = await call('/prs/13/clash?base=main&branch=greeting');
    assert.equal(clash.status, 200, clash.data.error);
    assert.equal(clash.data.status, 'conflict');
    assert.deepEqual(clash.data.files, ['a.txt']);
    assert.equal(clash.data.branchHere, null, 'not followed on a branch here yet');

    const fix = await call('/prs/13/fix-clash', {});
    assert.equal(fix.status, 200, fix.data.error);
    assert.equal(fix.data.branch, 'greeting', "the branch here gets the PR's own branch name");
    assert.equal(fix.data.made, true);
    assert.equal(fix.data.fromFork, false);
    const record = project.prs.get('greeting');
    assert.equal(record.number, 13);
    assert.equal(record.headSha, prSha, 'followed from the version that is on GitHub');
    assert.equal(record.adopted, true);

    await until(() => project.jobs.list().greeting?.status === 'done');
    assert.equal((await git(['show', 'greeting:a.txt'], { cwd: repoDir })).stdout, 'from main\nfrom PR\n');
    // Nothing was sent by itself.
    assert.equal((await git(['rev-parse', 'refs/heads/greeting'], { cwd: bare })).stdout.trim(), prSha);
    // The branch is now followed as the PR, and no longer clashes here.
    assert.equal((await call('/prs/13/clash?base=main&branch=greeting')).data.branchHere, 'greeting');
    const { data: state } = await call('/state');
    assert.equal(state.prVsBase.greeting.status, 'clean');

    const sent = await call('/prs/update', { branch: 'greeting' });
    assert.equal(sent.status, 200, sent.data.error);
    const local = (await git(['rev-parse', 'refs/heads/greeting'], { cwd: repoDir })).stdout.trim();
    assert.equal((await git(['rev-parse', 'refs/heads/greeting'], { cwd: bare })).stdout.trim(), local, 'sent to the PR on asking');
  });
});

test("a clashing PR from someone else's copy is fixed on a branch here, but says the fix can't be sent to it", async () => {
  await withProject({ prBranch: 'main', fromFork: true }, async ({ repoDir, project, call }) => {
    const fix = await call('/prs/13/fix-clash', {});
    assert.equal(fix.status, 200, fix.data.error);
    assert.equal(fix.data.branch, 'pr-13-main', "the main line here keeps its name; the PR's work gets its own branch");
    assert.equal(fix.data.fromFork, true);
    await until(() => project.jobs.list()['pr-13-main']?.status === 'done');
    assert.equal((await git(['show', 'pr-13-main:a.txt'], { cwd: repoDir })).stdout, 'from main\nfrom PR\n');
    assert.equal((await git(['show', 'main:a.txt'], { cwd: repoDir })).stdout, 'from main\n', 'the main line is left alone');

    const sent = await call('/prs/update', { branch: 'pr-13-main' });
    assert.equal(sent.status, 400);
    assert.match(sent.data.error, /someone else's copy.*make a new PR from this branch instead/s);
  });
});

test('fixing a PR that is no longer open says so and makes nothing', async () => {
  await withProject({ prBranch: 'greeting' }, async ({ repoDir, call }) => {
    const file = path.join(path.dirname(repoDir), 'pr.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), state: 'MERGED' }));
    const fix = await call('/prs/13/fix-clash', {});
    assert.notEqual(fix.status, 200);
    assert.match(fix.data.error, /no longer open/);
    assert.equal((await git(['rev-parse', '-q', '--verify', 'refs/heads/greeting'], { cwd: repoDir, allowFail: true })).code, 1);
  });
});

// ---- fixing the findings from Claude's review -----------------------------------------------------------------

const FINDINGS = [
  { level: 'high', title: 'The greeting is never saved', detail: 'It is lost on restart.', files: ['a.txt'] },
  { level: 'low', title: 'A nitpick about wording', detail: 'Say hi instead.', files: [] },
  { level: 'medium', title: 'No test for the greeting', detail: 'Add one.', files: ['a.test.js'] },
];

/** Claude's finished review of PR #13, made at version `headSha`, as the review window has it. */
function reviewed(project, headSha, extra = {}) {
  project.reviews.entries.set(13, {
    number: 13, headSha, status: 'done', startedAt: Date.now(), endedAt: Date.now(), activity: null, error: null,
    review: { summary: 'Changes the greeting', fit: '', parts: [], concerns: FINDINGS, questions: [], verdict: 'changes', verdictWhy: '', comment: '' },
    ...extra,
  });
}

function describePr(dir, patch) {
  const file = path.join(dir, 'pr.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...patch }));
}

test("the ticked findings of Claude's review of a PR that is only on GitHub are fixed on a branch here, and sent only when asked", async () => {
  await withProject({ prBranch: 'greeting' }, async ({ dir, repoDir, bare, prSha, project, call }) => {
    describePr(dir, { body: 'Make the greeting friendlier.' });
    reviewed(project, prSha);
    const fix = await call('/prs/13/fix-review', { findings: [0, 2] });
    assert.equal(fix.status, 200, fix.data.error);
    assert.equal(fix.data.branch, 'greeting', "the branch here gets the PR's own branch name");
    assert.equal(fix.data.made, true);
    assert.equal(fix.data.fromFork, false);
    assert.equal(fix.data.job.purpose, 'review-fix', 'the page can tell this work is fixing the review');
    assert.equal(project.prs.get('greeting').headSha, prSha, 'followed as the PR, from the version on GitHub');

    await until(() => project.jobs.list().greeting?.status === 'done');
    const asked = fs.readFileSync(path.join(dir, 'prompts.txt'), 'utf8');
    assert.match(asked, /pull request #13 "Change the greeting"/, "Claude is told the PR's title");
    assert.match(asked, /Make the greeting friendlier\./, "…and its description");
    assert.match(asked, /\[Serious\] The greeting is never saved/);
    assert.match(asked, /\[Worth a look\] No test for the greeting/);
    assert.doesNotMatch(asked, /nitpick/, 'a finding left unticked is not sent to Claude');
    assert.doesNotMatch(asked, /changed since this review/, 'the review is of the newest version');
    assert.match(asked, /Do not push/);

    assert.equal((await git(['show', 'greeting:fixed.txt'], { cwd: repoDir })).stdout, 'fixed\n', 'the fix is committed on the branch');
    // Nothing was sent by itself.
    assert.equal((await git(['rev-parse', 'refs/heads/greeting'], { cwd: bare })).stdout.trim(), prSha);
    const sent = await call('/prs/update', { branch: 'greeting' });
    assert.equal(sent.status, 200, sent.data.error);
    const local = (await git(['rev-parse', 'refs/heads/greeting'], { cwd: repoDir })).stdout.trim();
    assert.equal((await git(['rev-parse', 'refs/heads/greeting'], { cwd: bare })).stdout.trim(), local, 'sent to the PR on asking');
  });
});

test('a branch here that is behind the PR (newer work made elsewhere) takes the newest first, and Claude is told the review is older', async () => {
  await withProject({ prBranch: 'greeting' }, async ({ dir, repoDir, bare, prSha, project, call }) => {
    // The PR's branch is here already, followed as the PR…
    reviewed(project, prSha);
    await git(['branch', 'greeting', prSha], { cwd: repoDir });
    project.prs.adopt('greeting', { url: 'https://github.com/owner/project/pull/13', number: 13, title: 'Change the greeting', base: 'main', headSha: prSha, headBranch: 'greeting' });
    // …and then more work was sent to the PR from somewhere else (a cloud session, say).
    const other = path.join(dir, 'other');
    await git(['clone', '-q', '-b', 'greeting', bare, other]);
    const newer = await commit(other, 'b.txt', 'more\n', 'More work from elsewhere');
    await git(['push', '-q', 'origin', 'greeting', `greeting:refs/pull/13/head`], { cwd: other });
    describePr(dir, { headRefOid: newer });

    const fix = await call('/prs/13/fix-review', { findings: [1] });
    assert.equal(fix.status, 200, fix.data.error);
    assert.equal(fix.data.branch, 'greeting');
    assert.equal(fix.data.made, false, 'the branch here is used');
    assert.equal(fix.data.job.startSha, newer, 'Claude starts from the newest version of the PR');
    assert.equal(project.prs.get('greeting').headSha, newer, 'nothing waits to be sent before Claude starts');
    await until(() => project.jobs.list().greeting?.status === 'done');
    const asked = fs.readFileSync(path.join(dir, 'prompts.txt'), 'utf8');
    assert.match(asked, /nitpick/);
    assert.match(asked, /changed since this review was made, so some of these may already be handled/);
    assert.equal((await git(['show', 'greeting:b.txt'], { cwd: repoDir })).stdout, 'more\n');
    assert.equal((await git(['show', 'greeting:fixed.txt'], { cwd: repoDir })).stdout, 'fixed\n');
  });
});

test("the findings of a PR from someone else's copy are fixed on a branch here, but can't be sent to it", async () => {
  await withProject({ prBranch: 'main', fromFork: true }, async ({ repoDir, prSha, project, call }) => {
    reviewed(project, prSha);
    const fix = await call('/prs/13/fix-review', { findings: [0] });
    assert.equal(fix.status, 200, fix.data.error);
    assert.equal(fix.data.branch, 'pr-13-main', "the main line here keeps its name; the PR's work gets its own branch");
    assert.equal(fix.data.fromFork, true);
    await until(() => project.jobs.list()['pr-13-main']?.status === 'done');
    assert.equal((await git(['show', 'pr-13-main:fixed.txt'], { cwd: repoDir })).stdout, 'fixed\n');
    assert.equal((await git(['rev-parse', '-q', '--verify', 'main:fixed.txt'], { cwd: repoDir, allowFail: true })).code, 1, 'the main line is left alone');
    const sent = await call('/prs/update', { branch: 'pr-13-main' });
    assert.equal(sent.status, 400);
    assert.match(sent.data.error, /someone else's copy.*make a new PR from this branch instead/s);
  });
});

test('fixing the findings says why it can\'t, and makes nothing, without a finished review, with nothing ticked, or once the PR is closed', async () => {
  await withProject({ prBranch: 'greeting' }, async ({ dir, repoDir, prSha, project, call }) => {
    const noBranch = async () => (await git(['rev-parse', '-q', '--verify', 'refs/heads/greeting'], { cwd: repoDir, allowFail: true })).code === 1;

    let fix = await call('/prs/13/fix-review', { findings: [0] });
    assert.notEqual(fix.status, 200);
    assert.match(fix.data.error, /hasn't reviewed PR #13 yet/);

    reviewed(project, prSha, { status: 'thinking' });
    fix = await call('/prs/13/fix-review', { findings: [0] });
    assert.match(fix.data.error, /still reviewing/);

    reviewed(project, prSha);
    for (const findings of [[], [7], undefined]) {
      fix = await call('/prs/13/fix-review', { findings });
      assert.notEqual(fix.status, 200);
      assert.match(fix.data.error, /Tick at least one finding/);
    }

    describePr(dir, { state: 'CLOSED' });
    fix = await call('/prs/13/fix-review', { findings: [0] });
    assert.match(fix.data.error, /no longer open/);
    assert.ok(await noBranch(), 'no branch was made');
    assert.equal(project.jobs.list().greeting, undefined, 'Claude was not started');
  });
});
