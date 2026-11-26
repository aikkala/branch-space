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

  // Stand-in for Claude: asked to sort out the clash, it keeps both lines and finishes the merge.
  const claude = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(claude, `#!/bin/sh
cat >/dev/null
if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
  printf 'from main\\nfrom PR\\n' > a.txt
  git add -A && git commit -q -m "Sort out the clash"
fi
echo '{"type":"result","result":"done"}'
`, { mode: 0o755 });
  return { repoDir, bare, prSha, gh, claude };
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
