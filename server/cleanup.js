import fs from 'node:fs';
import path from 'node:path';
import { sharedCopyName } from './publish.js';
import { scrubCredentials } from './remote.js';
import { runWithGithubSignIn, githubSignInHelp } from './git.js';
import { remember } from './repo.js';

/**
 * Clearing away branches whose work is already in the main line (the default branch), both the ones here and the
 * ones on the remote (for example `origin/feature` on GitHub).
 *
 * A branch counts as merged when its latest commit is part of the main line here or of the remote's copy of it
 * (for example after a PR was accepted on GitHub), or when its PR was accepted and nothing was added to the branch
 * since (that also covers PRs that GitHub squashed into one commit), or when Branch Space combined it into one step on
 * the main line and it hasn't moved since (see squash.js). A branch that is exactly where the main line is has
 * nothing of its own yet (Claude may be about to start on it), so it is not offered.
 */

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/**
 * Which branches could be cleared away. Options:
 * - `defaultBranch`: the main line;
 * - `prs`: the app's PR records ({ [branch]: { state, headSha, remote } });
 * - `busy(branch)`: a reason the branch can't be removed right now (Claude is working on it), or null;
 * - `ownWorktrees`: the folder holding the app's own working folders (a branch open in one of those can be removed).
 * Resolves to { defaultBranch, local: [{ name, sha, reason }], remote: [{ name, remote, branch, sha, reason }],
 * skipped: [{ name, why }] } where `reason` is 'in-main', 'pr-accepted' or 'combined' (it went into the main line as one
 * combined step, from the record repo.squashes keeps).
 */
export async function findMerged(repo, { defaultBranch, prs = {}, busy = () => null, ownWorktrees } = {}) {
  const [branches, remoteBranches, worktrees] = await Promise.all([repo.branches(), repo.remoteBranches(), repo.worktrees()]);
  const mainSha = branches.find((b) => b.name === defaultBranch)?.sha ?? null;
  const out = { defaultBranch, local: [], remote: [], skipped: [] };
  if (!mainSha) return out;

  // The main line here, and each remote's copy of it.
  const mainTips = new Map(); // remote ('' for here) -> sha
  mainTips.set('', mainSha);
  for (const r of remoteBranches) if (r.branch === defaultBranch) mainTips.set(r.remote, r.sha);
  const fresh = new Set(mainTips.values()); // exactly where a main line is: nothing of its own yet

  // Whether one commit is part of another's history never changes, so it is remembered (this runs with every state).
  const cache = (repo.cleanupAncestorCache ??= new Map());
  const inMain = async (sha) => {
    for (const main of new Set(mainTips.values())) {
      const key = `${sha}:${main}`;
      if (!cache.has(key)) remember(cache, key, await repo.isAncestor(sha, main), repo.cacheCap ?? undefined);
      if (cache.get(key)) return true;
    }
    return false;
  };
  const why = async (branch, sha) => {
    if (fresh.has(sha)) return null;
    if (await inMain(sha)) return 'in-main';
    const pr = prs[branch];
    if (pr?.state === 'merged' && pr.headSha && pr.headSha === sha) return 'pr-accepted';
    if (repo.squashes) {
      for (const main of new Set(mainTips.values())) if (await repo.combinedInto(branch, sha, main)) return 'combined';
    }
    return null;
  };
  const openPr = (branch) => prs[branch]?.state === 'open';

  // Each main line compared with every branch in one go, where git can (see Repo.compareAllWith).
  const tips = [...branches, ...remoteBranches].map((b) => b.sha);
  for (const main of new Set(mainTips.values())) await repo.compareAllWith?.(main, tips).catch(() => false);
  const own = ownWorktrees ? real(ownWorktrees) + path.sep : null;
  // Asked of every branch at once (git itself limits how many run at a time), then gone through in order.
  const reasons = await Promise.all(branches.map((b) => (b.name === defaultBranch ? null : why(b.name, b.sha))));
  const remoteReasons = await Promise.all(
    remoteBranches.map((r) => (r.branch === defaultBranch || r.branch === 'HEAD' ? null : why(r.branch, r.sha))),
  );
  for (const [i, b] of branches.entries()) {
    const reason = reasons[i];
    if (!reason) continue;
    const elsewhere = worktrees.find((w) => w.branch === b.name && !(own && real(w.path).startsWith(own)));
    const blocked =
      busy(b.name) ||
      (openPr(b.name) ? `its PR is still open` : null) ||
      (elsewhere ? `it is open in the folder ${elsewhere.path}` : null);
    if (blocked) out.skipped.push({ name: b.name, why: blocked });
    else out.local.push({ name: b.name, sha: b.sha, reason });
  }

  for (const [i, r] of remoteBranches.entries()) {
    const reason = remoteReasons[i];
    if (!reason) continue;
    // Removing the branch on GitHub would close its PR.
    if (openPr(r.branch)) out.skipped.push({ name: r.name, why: 'its PR is still open' });
    else out.remote.push({ name: r.name, remote: r.remote, branch: r.branch, sha: r.sha, reason });
  }
  return out;
}

async function remoteLabel(repo, remote) {
  const { code, stdout } = await repo.run(['config', '--get', `remote.${remote}.url`], { allowFail: true });
  return code === 0 ? sharedCopyName(stdout.trim()) : remote;
}

/** Turn git's reason for refusing to remove (or put back) a branch on the remote into plain words. */
export function explainRemoteRefusal(text, { name, label = 'GitHub', putBack = false }) {
  const t = String(text);
  const doing = putBack ? 'put back' : 'removed';
  if (/protected branch|GH006|cannot delete/i.test(t)) return `${label} protects ${name}, so it can't be ${doing} from here.`;
  if (/stale info|fetch first|non-fast-forward|rejected/i.test(t)) {
    return putBack
      ? `${name} is on ${label} again (someone sent it there), so it wasn't put back.`
      : `${name} has newer changes on ${label} that aren't here, so it was left alone. Press Get latest and look again.`;
  }
  if (/could not read username|authentication failed|terminal prompts disabled|publickey|could not read from remote/i.test(t)) {
    return `${label} doesn't know who you are yet, so ${name} wasn't ${doing}. Press "Sign in to GitHub" to sign in, then try again.`;
  }
  if (/permission|denied|403|forbidden|not allowed/i.test(t)) return `You don't have permission to change ${name} on ${label}.`;
  return `Couldn't ${putBack ? 'put back' : 'remove'} ${name} on ${label}: ${scrubCredentials(t.trim() || 'git refused')}`;
}

/**
 * Remove `branch` from `remote`, but only if it is still at `sha` there (if someone added to it meanwhile, it is
 * left alone). Throws an Error in plain words when the remote refuses.
 */
export async function removeRemoteBranch(repo, { remote, branch, sha }) {
  const r = await runWithGithubSignIn(
    (a) => repo.run(a, { allowFail: true }),
    ['push', '--quiet', `--force-with-lease=refs/heads/${branch}:${sha}`, remote, `:refs/heads/${branch}`],
    remote,
  );
  if (r.signIn) throw new Error(githubSignInHelp(`${remote}/${branch} wasn't removed`));
  if (r.code !== 0) {
    if (/remote ref does not exist|unable to delete .*: remote ref does not exist/i.test(r.stderr)) {
      // Already gone there: just forget our copy.
      await repo.run(['update-ref', '-d', `refs/remotes/${remote}/${branch}`], { allowFail: true });
      return;
    }
    throw new Error(explainRemoteRefusal(r.stderr || r.stdout, { name: `${remote}/${branch}`, label: await remoteLabel(repo, remote) }));
  }
  await repo.run(['update-ref', '-d', `refs/remotes/${remote}/${branch}`], { allowFail: true });
}

/** Put back a branch removed with removeRemoteBranch() (refused if a branch of that name is there again). */
export async function restoreRemoteBranch(repo, { remote, branch, sha }) {
  // The empty lease means "only if there is no such branch there".
  const r = await runWithGithubSignIn(
    (a) => repo.run(a, { allowFail: true }),
    ['push', '--quiet', `--force-with-lease=refs/heads/${branch}:`, remote, `${sha}:refs/heads/${branch}`],
    remote,
  );
  if (r.signIn) throw new Error(githubSignInHelp(`${remote}/${branch} wasn't put back`));
  if (r.code !== 0) {
    throw new Error(explainRemoteRefusal(r.stderr || r.stdout, { name: `${remote}/${branch}`, label: await remoteLabel(repo, remote), putBack: true }));
  }
  await repo.run(['update-ref', `refs/remotes/${remote}/${branch}`, sha], { allowFail: true });
}
