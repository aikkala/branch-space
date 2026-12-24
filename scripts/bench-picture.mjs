#!/usr/bin/env node
// Times the branch picture (`GET /api/p/<id>/state`) for a project with many branches, in a sealed-off test copy.
//
//   node scripts/bench-picture.mjs [--branches 2000] [--refreshes 3] [--json out.json] [--max-refresh <s>] [--max-merge <s>] [--restart] [--max-reopen <s>] [--keep]
//
// Makes a test repository in a temporary folder (a main line, N branches each with commits of its own, some of them
// merged, some clashing with the main line, every second one also on a stand-in remote), starts this copy's server on
// it with a temporary home and a spare port (no BRANCH_SPACE_*/CLAUDE_/GH_ settings of the person's own, stand-ins
// for `claude` and `gh`), and reports how long the first request and each refresh take, the most git processes
// running at once, and the most memory used by the server and its git processes together (Linux only). Then shuts it
// all down and removes the folder (unless --keep). With --max-refresh, it ends with exit code 1 when a refresh (with
// nothing changed, or after a commit on one branch) took longer than that many seconds. Refreshes are timed both with nothing changed and right after a
// new commit on one branch (as while Claude works), and once after a merge into the main line (bringing the branch's
// files in, as merging from the picture does); with --max-merge, it ends with exit code 1 when that took longer than
// that many seconds (branches the merge can't affect keep their merge check, see server/mergeCarry.js). With --restart (or
// --max-reopen), the server is then stopped and started again on the same home, and the first picture after that
// restart is timed too (the git answers kept from the first run, see server/gitAnswers.js); with --max-reopen, it ends
// with exit code 1 when that took longer than that many seconds.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const N = Number(arg('branches', 2000));
const REFRESHES = Number(arg('refreshes', 3));
const jsonOut = arg('json', null);
const maxRefresh = arg('max-refresh', null) === null ? null : Number(arg('max-refresh', null));
const keep = process.argv.includes('--keep');
const maxMerge = arg('max-merge', null) === null ? null : Number(arg('max-merge', null));
const maxReopen = arg('max-reopen', null) === null ? null : Number(arg('max-reopen', null));
const restart = process.argv.includes('--restart') || maxReopen !== null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A repository with a main line of 300 commits and `n` branches, written in one go with git fast-import. */
export function makeManyBranchesRepo(dir, n, env) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { env });
  const lines = [];
  const t0 = 1_700_000_000;
  let mark = 0;
  const who = (t) => `committer Demo <demo@example.com> ${t} +0000`;
  const blob = (text) => {
    const data = Buffer.from(text);
    return `data ${data.length}\n${text}`;
  };
  const MAIN = 300;
  const mainMarks = [];
  for (let i = 0; i < MAIN; i++) {
    mark++;
    lines.push('commit refs/heads/main', `mark :${mark}`, who(t0 + i * 60), blob(`main ${i}\n`));
    if (i > 0) lines.push(`from :${mark - 1}`);
    lines.push(`M 644 inline shared.txt`, blob(`line ${i}\n`), '');
    mainMarks.push(mark);
  }
  const branchTips = [];
  for (let b = 0; b < n; b++) {
    const base = mainMarks[(b * 7919) % MAIN];
    const own = 1 + (b % 3);
    let prev = base;
    for (let c = 0; c < own; c++) {
      mark++;
      lines.push(`commit refs/heads/feature/b${b}`, `mark :${mark}`, who(t0 + MAIN * 60 + b * 10 + c), blob(`branch ${b} step ${c}\n`), `from :${prev}`);
      // Every tenth branch changes the main line's file too, so it clashes with it.
      if (b % 10 === 0 && c === 0) lines.push('M 644 inline shared.txt', blob(`branch ${b}\n`));
      lines.push(`M 644 inline work/b${b}.txt`, blob(`work ${b} ${c}\n`), '');
      prev = mark;
    }
    branchTips.push(prev);
  }
  // A quarter of them merged into the main line with merge commits.
  let mainTip = mainMarks[MAIN - 1];
  for (let b = 1; b < n; b += 4) {
    if (b % 10 === 0) continue;
    mark++;
    lines.push('commit refs/heads/main', `mark :${mark}`, who(t0 + MAIN * 60 + n * 10 + b), blob(`Merge feature/b${b}\n`), `from :${mainTip}`, `merge :${branchTips[b]}`, '');
    mainTip = mark;
  }
  execFileSync('git', ['fast-import', '--quiet'], { cwd: dir, env, input: lines.join('\n') + '\n', maxBuffer: 1 << 28 });
  // Every second branch also as last seen on a remote, and a record of each branch's making (as `git branch` keeps).
  const refs = execFileSync('git', ['for-each-ref', '--format=%(refname:lstrip=2) %(objectname)', 'refs/heads'], { cwd: dir, env, encoding: 'utf8' })
    .split('\n').filter(Boolean).map((l) => l.split(' '));
  const updates = refs.filter(([name], i) => name === 'main' || i % 2 === 0).map(([name, sha]) => `update refs/remotes/origin/${name} ${sha}\n`).join('');
  execFileSync('git', ['update-ref', '--stdin'], { cwd: dir, env, input: updates });
  execFileSync('git', ['remote', 'add', 'origin', path.join(dir, 'no-such-remote')], { cwd: dir, env });
  for (const [name, sha] of refs) {
    const log = path.join(dir, '.git', 'logs', 'refs', 'heads', name);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, `${'0'.repeat(40)} ${sha} Demo <demo@example.com> ${t0} +0000\tbranch: Created from main\n`);
  }
  execFileSync('git', ['checkout', '-q', 'main'], { cwd: dir, env });
  execFileSync('git', ['gc', '-q'], { cwd: dir, env });
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.unref();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

/** The server's own memory and that of the processes it started (git), and how many of those run, from /proc. */
function treeUse(rootPid) {
  if (process.platform !== 'linux') return null;
  const page = 4096;
  const kids = new Map();
  let rss = 0;
  let git = 0;
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
      const close = stat.lastIndexOf(')');
      const comm = stat.slice(stat.indexOf('(') + 1, close);
      const fields = stat.slice(close + 2).split(' ');
      kids.set(Number(entry), { ppid: Number(fields[1]), comm, rss: Number(fields[21]) * page });
    } catch { /* gone */ }
  }
  const inTree = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, p] of kids) if (!inTree.has(pid) && inTree.has(p.ppid)) { inTree.add(pid); grew = true; }
  }
  for (const pid of inTree) {
    const p = kids.get(pid);
    if (!p) continue;
    rss += p.rss;
    if (p.comm === 'git') git++;
  }
  return { rss, git };
}

async function main() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-picture-')));
  const home = path.join(root, 'branch-space-home');
  const fakeHome = path.join(root, 'home');
  const binDir = path.join(root, 'bin');
  const repoDir = path.join(root, 'many');
  for (const d of [home, fakeHome, binDir]) fs.mkdirSync(d, { recursive: true });
  for (const tool of ['claude', 'gh']) fs.writeFileSync(path.join(binDir, tool), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRANCH_SPACE_|CLAUDE_|GH_|GITHUB_|ANTHROPIC_)/.test(k) && !['REPO', 'PORT', 'DATA_DIR', 'CLONE_DIR'].includes(k)));
  Object.assign(env, {
    HOME: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config'), BRANCH_SPACE_HOME: home, DATA_DIR: path.join(home, 'data'),
    PATH: `${binDir}${path.delimiter}${process.env.PATH}`, CLAUDE_BIN: path.join(binDir, 'claude'), GH_BIN: path.join(binDir, 'gh'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Demo', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'Demo', GIT_COMMITTER_EMAIL: 'demo@example.com',
  });
  let child = null;
  let ended = null;
  const stopServer = async () => {
    if (!child || ended !== null) return;
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
    for (let i = 0; i < 50 && ended === null; i++) await sleep(100);
    if (ended === null) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    for (let i = 0; i < 20 && ended === null; i++) await sleep(100);
  };
  try {
    let t = Date.now();
    makeManyBranchesRepo(repoDir, N, env);
    console.log(`Made a repository with ${N} branches in ${((Date.now() - t) / 1000).toFixed(1)} s: ${repoDir}`);
    const port = await freePort();
    env.PORT = String(port);
    const logFile = path.join(root, 'server.log');
    const base = `http://127.0.0.1:${port}`;
    let token = null;
    const start = async () => {
      ended = null;
      const out = fs.openSync(logFile, 'a');
      child = spawn(process.execPath, [path.join(appDir, 'server', 'index.js'), repoDir], { cwd: root, env, detached: true, stdio: ['ignore', out, out] });
      child.on('exit', (code, signal) => { ended = signal ?? `exit code ${code}`; });
      let hello = null;
      for (let i = 0; i < 300 && !hello; i++) {
        if (ended !== null) throw new Error(`The test server stopped (${ended}):\n${fs.readFileSync(logFile, 'utf8').slice(-2000)}`);
        token ??= fs.existsSync(path.join(home, 'token')) ? fs.readFileSync(path.join(home, 'token'), 'utf8').trim() : null;
        if (token) hello = await fetch(`${base}/api/hello`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        if (!hello) await sleep(200);
      }
      if (!hello) throw new Error('The test server did not start within 60 s.');
      const id = hello.projects?.[0]?.id;
      if (!id) throw new Error('The test server has no project open.');
      return id;
    };
    let id = await start();
    let peak = { rss: 0, git: 0 };
    const sampler = setInterval(() => {
      const use = treeUse(child.pid);
      if (use) peak = { rss: Math.max(peak.rss, use.rss), git: Math.max(peak.git, use.git) };
    }, 50);
    const timeState = async () => {
      const started = Date.now();
      const res = await fetch(`${base}/api/p/${id}/state`, { headers: { Authorization: `Bearer ${token}` } });
      const body = await res.json();
      if (!res.ok) throw new Error(`/state failed: ${body.error}`);
      return { seconds: (Date.now() - started) / 1000, branches: body.branches.length, vsDefault: Object.keys(body.vsDefault).length };
    };
    const first = await timeState();
    console.log(`First picture: ${first.seconds.toFixed(2)} s (${first.branches} branches, ${first.vsDefault} compared with the main line)`);
    const refreshes = [];
    for (let i = 0; i < REFRESHES; i++) {
      const r = await timeState();
      refreshes.push(r.seconds);
      console.log(`Refresh ${i + 1}: ${r.seconds.toFixed(2)} s`);
    }
    // What happens while Claude works: one branch gets a new commit, and the picture is drawn again.
    const moved = [];
    for (let i = 0; i < REFRESHES; i++) {
      const branch = `feature/b${(i * 37 + 5) % N}`;
      const tip = execFileSync('git', ['rev-parse', branch], { cwd: repoDir, env, encoding: 'utf8' }).trim();
      const tree = execFileSync('git', ['rev-parse', `${tip}^{tree}`], { cwd: repoDir, env, encoding: 'utf8' }).trim();
      const commit = execFileSync('git', ['commit-tree', tree, '-p', tip, '-m', `More work ${i}`], { cwd: repoDir, env, encoding: 'utf8' }).trim();
      execFileSync('git', ['update-ref', `refs/heads/${branch}`, commit], { cwd: repoDir, env });
      const r = await timeState();
      moved.push(r.seconds);
      console.log(`After a commit on ${branch}: ${r.seconds.toFixed(2)} s`);
    }
    // A branch merged into the main line (its files brought in): every branch's comparison with it is new.
    const mergedBranch = `feature/b${(REFRESHES * 37 + 5) % N}`;
    const mainTip = execFileSync('git', ['rev-parse', 'main'], { cwd: repoDir, env, encoding: 'utf8' }).trim();
    const mainTree = execFileSync('git', ['merge-tree', '--write-tree', 'main', mergedBranch], { cwd: repoDir, env, encoding: 'utf8' }).split('\n')[0].trim();
    const mergeCommit = execFileSync('git', ['commit-tree', mainTree, '-p', mainTip, '-p', mergedBranch, '-m', `Merge ${mergedBranch}`], { cwd: repoDir, env, encoding: 'utf8' }).trim();
    execFileSync('git', ['update-ref', 'refs/heads/main', mergeCommit], { cwd: repoDir, env });
    const afterMerge = await timeState();
    console.log(`After merging ${mergedBranch} into main: ${afterMerge.seconds.toFixed(2)} s`);
    clearInterval(sampler);
    // Stopped and started again, as after an update or a restart of the computer: how long the first picture takes now.
    let reopen = null;
    if (restart) {
      await stopServer();
      id = await start();
      reopen = await timeState();
      console.log(`First picture after a restart: ${reopen.seconds.toFixed(2)} s`);
    }
    const result = {
      branches: N,
      firstSeconds: first.seconds,
      refreshSeconds: refreshes,
      afterCommitSeconds: moved,
      afterMergeSeconds: afterMerge.seconds,
      reopenSeconds: reopen?.seconds ?? null,
      peakMemoryMB: peak.rss ? Math.round(peak.rss / 1e6) : null,
      peakGitProcesses: peak.git || null,
    };
    if (peak.rss) console.log(`Most memory (server and its git processes): ${result.peakMemoryMB} MB; most git processes at once: ${peak.git}`);
    if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(result, null, 2) + '\n');
    const slowest = Math.max(...refreshes, ...moved);
    if (maxRefresh !== null) {
      if (slowest > maxRefresh) {
        console.log(`Too slow: a refresh took ${slowest.toFixed(2)} s (at most ${maxRefresh} s wanted)`);
        process.exitCode = 1;
      } else console.log(`Every refresh within ${maxRefresh} s (slowest ${slowest.toFixed(2)} s)`);
    }
    if (maxMerge !== null) {
      if (afterMerge.seconds > maxMerge) {
        console.log(`Too slow: the picture after a merge into main took ${afterMerge.seconds.toFixed(2)} s (at most ${maxMerge} s wanted)`);
        process.exitCode = 1;
      } else console.log(`The picture after a merge into main came within ${maxMerge} s (${afterMerge.seconds.toFixed(2)} s)`);
    }
    if (maxReopen !== null) {
      if (reopen.seconds > maxReopen) {
        console.log(`Too slow: the first picture after a restart took ${reopen.seconds.toFixed(2)} s (at most ${maxReopen} s wanted)`);
        process.exitCode = 1;
      } else console.log(`The first picture after a restart came within ${maxReopen} s (${reopen.seconds.toFixed(2)} s)`);
    }
  } finally {
    await stopServer();
    if (keep) console.log(`Kept ${root}`);
    else fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
