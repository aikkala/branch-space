import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { git, GH_CREDENTIALS, needsSignIn } from './git.js';

/**
 * Support for running Branch Space on a repository given by its git remote URL
 * (e.g. https://github.com/you/project.git or git@github.com:you/project.git).
 *
 * The server keeps its own local clone of the remote and works on that clone's local branches, exactly as it does
 * for a local repository. It fetches from the remote on start, every few minutes, and on demand, and brings local
 * branches up to date when that is safe (new remote branches appear, branches that are only behind are
 * fast-forwarded). It never pushes and never throws away local work: branches that have their own commits are left
 * as they are.
 */

// git@github.com:owner/repo.git (never starting with a dash: `git clone -u@host:x` would read it as --upload-pack).
const SCP_LIKE = /^\w[\w.-]*@[\w.-]+:(?!\/\/)/;

/** Does this look like a git remote URL rather than a path on this machine? */
export function isRemoteUrl(value) {
  if (!value) return false;
  return /^(https?|ssh|git|file):\/\//i.test(value) || SCP_LIKE.test(value);
}

/** The URL without any user name or token in it, safe to show and log. */
export function displayUrl(url) {
  if (SCP_LIKE.test(url)) return url;
  try {
    const u = new URL(url);
    if (u.username || u.password) {
      u.username = '';
      u.password = '';
    }
    return u.toString();
  } catch {
    return url;
  }
}

/** Remove user names and tokens from any URLs inside a message (git errors often quote the URL). */
export function scrubCredentials(text) {
  return String(text).replace(/([a-z]+:\/\/)[^/@\s]+@/gi, '$1');
}

/** A readable repository name from its URL: ".../owner/project.git" -> "project". */
export function repoNameFromUrl(url) {
  const trimmed = url.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  const name = trimmed.split(/[/:]/).pop();
  return name || 'repo';
}

/** Where the clone of `url` lives under `baseDir`. Stable for a given URL. */
export function cloneDirFor(url, baseDir) {
  const hash = createHash('sha1').update(url).digest('hex').slice(0, 8);
  return path.join(baseDir, `${repoNameFromUrl(url).replace(/[^\w.-]+/g, '_')}-${hash}`);
}

/**
 * Make sure `dir` holds a clone of `url` (cloning it the first time) and return its path.
 * Refuses to reuse a folder that is something else.
 */
export async function ensureClone(url, dir) {
  if (fs.existsSync(path.join(dir, '.git'))) {
    const { stdout } = await git(['remote', 'get-url', 'origin'], { cwd: dir, allowFail: true });
    if (stdout.trim() !== url) {
      throw new Error(`${dir} already holds a different repository (its origin is '${displayUrl(stdout.trim())}')`);
    }
    return dir;
  }
  if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) {
    throw new Error(`${dir} exists and is not empty; set CLONE_DIR to another folder`);
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  console.log(`branch-space: cloning ${displayUrl(url)} into ${dir}`);
  try {
    await git(['clone', '--origin', 'origin', '--', url, dir]);
  } catch (err) {
    throw new Error(`Could not download ${displayUrl(url)}: ${scrubCredentials(err.message)}`);
  }
  return dir;
}

async function worktreeBranches(repoPath) {
  const { stdout } = await git(['worktree', 'list', '--porcelain'], { cwd: repoPath });
  const map = new Map(); // branch -> worktree path
  let cur = null;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('worktree ')) cur = line.slice(9);
    else if (line.startsWith('branch ') && cur) map.set(line.slice(7).replace(/^refs\/heads\//, ''), cur);
  }
  return map;
}

async function refs(repoPath, prefix, strip) {
  const { stdout } = await git(
    ['for-each-ref', prefix, `--format=%(refname:strip=${strip}) %(objectname)`],
    { cwd: repoPath },
  );
  const map = new Map();
  for (const line of stdout.split('\n').filter(Boolean)) {
    const [name, sha] = line.split(' ');
    map.set(name, sha);
  }
  return map;
}

/**
 * Fetch from `origin` and update local branches where that cannot lose anything:
 * - branches that exist only on the remote are created locally,
 * - local branches that are simply behind the remote are fast-forwarded,
 * - local branches with their own commits are left alone (reported in `kept`).
 * `skip(branch)` can protect branches that must not move right now (e.g. Claude is working on them).
 */
export async function syncFromRemote(repoPath, { skip = () => false } = {}) {
  const run = (args, opts = {}) => git(args, { cwd: repoPath, ...opts });
  await run(['fetch', '--prune', '--quiet', 'origin']);

  const remote = await refs(repoPath, 'refs/remotes/origin', 3);
  remote.delete('HEAD');
  const local = await refs(repoPath, 'refs/heads', 2);
  const checkedOut = await worktreeBranches(repoPath);
  const summary = { created: [], updated: [], kept: [], skipped: [] };

  for (const [name, remoteSha] of remote) {
    const localSha = local.get(name);
    if (localSha === remoteSha) continue;
    if (skip(name)) {
      summary.skipped.push(name);
      continue;
    }
    if (!localSha) {
      // A name git won't make a branch of (one starting with a dash, which `git branch` would read as an option) stays
      // only on the remote, rather than stopping every other branch from coming in.
      if ((await run(['check-ref-format', '--branch', name], { allowFail: true })).code !== 0) {
        summary.skipped.push(name);
        continue;
      }
      await run(['branch', '--track', name, `refs/remotes/origin/${name}`]);
      summary.created.push(name);
      continue;
    }
    const { code } = await run(['merge-base', '--is-ancestor', localSha, remoteSha], { allowFail: true });
    if (code !== 0) {
      summary.kept.push(name); // local has its own commits (ahead or diverged)
      continue;
    }
    const worktree = checkedOut.get(name);
    if (worktree) {
      // Checked out somewhere: move the files too, but only if nobody has unsaved changes there.
      const { stdout: dirty } = await git(['status', '--porcelain', '--untracked-files=no'], { cwd: worktree });
      if (dirty.trim()) {
        summary.skipped.push(name);
        continue;
      }
      await git(['merge', '--ff-only', '--quiet', remoteSha], { cwd: worktree });
    } else {
      await run(['update-ref', `refs/heads/${name}`, remoteSha, localSha]);
    }
    summary.updated.push(name);
  }
  return summary;
}

/** Does the project in `repoPath` have an `origin` to download from? */
export async function hasOrigin(repoPath) {
  const { code, stdout } = await git(['remote', 'get-url', 'origin'], { cwd: repoPath, allowFail: true });
  return code === 0 && !!stdout.trim();
}

/**
 * Download the branches of `origin` (for example GitHub) into `refs/remotes/origin/*`, like
 * `git fetch --prune origin`, so branches made there show up as `origin/…` lines. Only those refs change: the
 * person's own branches and their working folder are never touched (unlike syncFromRemote). When a plain download
 * is refused for want of a sign-in, tries again with the GitHub CLI's sign-in (private projects over https).
 * Resolves to { changed: [names], added: [names], removed: [names] }; rejects with a message without passwords.
 */
export async function fetchRemoteBranches(repoPath, { run = (args) => git(args, { cwd: repoPath, allowFail: true }) } = {}) {
  const before = await refs(repoPath, 'refs/remotes/origin', 3);
  // An explicit refspec, so only refs/remotes/origin/* is written (and pruned), whatever the project's settings.
  const args = ['fetch', '--prune', '--quiet', '--no-tags', '--no-recurse-submodules', 'origin', '+refs/heads/*:refs/remotes/origin/*'];
  let got = await run(args);
  if (got.code !== 0 && needsSignIn(got.stderr)) got = await run([...GH_CREDENTIALS, ...args]);
  if (got.code !== 0) throw new Error(scrubCredentials((got.stderr || '').trim() || 'the download failed'));
  const after = await refs(repoPath, 'refs/remotes/origin', 3);
  before.delete('HEAD');
  after.delete('HEAD');
  const added = [...after.keys()].filter((n) => !before.has(n));
  const removed = [...before.keys()].filter((n) => !after.has(n));
  const moved = [...after.keys()].filter((n) => before.has(n) && before.get(n) !== after.get(n));
  return { changed: [...added, ...removed, ...moved].sort(), added, removed };
}
