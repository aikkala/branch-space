import { githubRepoFromUrl } from './prs.js';
import { scrubCredentials } from './remote.js';
import { runWithGithubSignIn, githubSignInHelp } from './git.js';

/**
 * Sending the main line (the default branch), or another branch on its own, to the shared copy (`origin`, usually on GitHub).
 *
 * Merging branches into main here makes main get ahead of the shared copy. This sends those changes with a normal
 * push, which never overwrites anything on the shared copy: if it has changes that are not here, the push is
 * refused and the user is told, in plain words, what to do instead.
 */

/** What to call the shared copy in messages: "GitHub" when it is on GitHub. */
export function sharedCopyName(originUrl) {
  return githubRepoFromUrl(originUrl) ? 'GitHub' : 'the shared copy';
}

/**
 * How `branch` here compares with its copy on `remote` (as last downloaded):
 * { remote, label, ahead, behind, missing } where `ahead` counts commits only here and `behind` commits only on the
 * remote. `missing` is true when the remote has no copy of the branch yet. Null when there is no such remote.
 */
export async function compareWithRemote(repo, branch, remote = 'origin') {
  const url = await remoteUrl(repo, remote);
  if (!url) return null;
  const label = sharedCopyName(url);
  const local = await revParse(repo, `refs/heads/${branch}`);
  if (!local) return null;
  const theirs = await revParse(repo, `refs/remotes/${remote}/${branch}`);
  if (!theirs) return { remote, label, ahead: 0, behind: 0, missing: true };
  if (theirs === local) return { remote, label, ahead: 0, behind: 0, missing: false };
  const { stdout } = await repo.run(['rev-list', '--left-right', '--count', `${local}...${theirs}`]);
  const [ahead, behind] = stdout.trim().split(/\s+/).map(Number);
  return { remote, label, ahead: ahead || 0, behind: behind || 0, missing: false };
}

// What to do instead, in the customised copy of Branch Space, where PRs aren't offered.
const SUGGEST_INSTEAD = 'To offer your changes to Branch Space, use "Suggest all of my version" at the top, ' +
  'or "Suggest this to Branch Space" on a branch.';

/**
 * Turn git's reason for refusing a push into plain advice. `customisation`: the project is the customised copy of
 * Branch Space, so the advice is to suggest the changes rather than to create a PR. `ownBranch`: a branch other than
 * the main line is being sent on its own ("Send this branch to GitHub"), so the advice isn't to make a branch of it.
 */
export function explainRefusal(text, { branch, label = 'GitHub', remote = 'origin', customisation = false, ownBranch = false }) {
  const t = String(text);
  if (/protected branch|GH006/i.test(t)) {
    if (ownBranch && !customisation) {
      return `${label} doesn't let ${branch} be sent there directly (a rule there protects branches named like it). ` +
        `Ask whoever looks after the project on ${label} to allow it, or start a new branch from this one with another name and send that.`;
    }
    return `${label} only lets ${branch} change through a PR (it is protected there), so it can't be sent directly. ` +
      (customisation ? SUGGEST_INSTEAD : `Make a branch with these changes and create a PR from it instead.`);
  }
  if (/non-fast-forward|fetch first|tip of your current branch is behind|updates were rejected/i.test(t)) {
    return `${label} has newer changes on ${branch} that aren't here yet, so sending now would overwrite them. ` +
      `Get them first: press "${bringInWords(label)}" in ${branch}'s panel (or drag the end-dot of ${remote}/${branch} onto ${branch}), then send again.`;
  }
  if (/could not read username|authentication failed|terminal prompts disabled|publickey|could not read from remote/i.test(t)) {
    return `${label} doesn't know who you are yet, so nothing could be sent. Press "Sign in to GitHub" to sign in, ` +
      `then try again.`;
  }
  if (/permission|denied|403|forbidden|not allowed/i.test(t)) {
    if (ownBranch && !customisation) {
      // "Create a PR…" still works then: it sends the branch to the person's own copy of the project (a fork).
      return `You don't have permission to add branches to this project on ${label}. Ask its owner for access, or use ` +
        `"Create a PR…", which sends the branch to a copy of the project under your own account.`;
    }
    return `You don't have permission to change ${branch} on ${label}. ${customisation ? SUGGEST_INSTEAD : 'Create a PR from a branch instead.'}`;
  }
  return `Couldn't send ${branch} to ${label}: ${scrubCredentials(t.trim() || 'the push failed')}`;
}

/**
 * Send `branch` to `remote` (a normal push: nothing on the remote is overwritten).
 * Resolves to { sent, ...comparison } and throws an Error with plain advice when the push is refused.
 */
export async function sendBranch(repo, branch, remote = 'origin', { customisation = false, ownBranch = false } = {}) {
  const before = await compareWithRemote(repo, branch, remote);
  if (!before) throw new Error(`This project has no shared copy to send ${branch} to (no "${remote}" remote)`);
  const { label } = before;
  if (!before.missing && before.ahead === 0) {
    if (before.behind > 0) {
      // Only the remote has changed: the branch's panel offers to take its newest version (see catchUpFromRemote).
      throw new Error(`${branch} here has nothing new to send; ${label} has newer changes. Press "Get the newest version from ${label}" in ${branch}'s panel to bring them in.`);
    }
    return { sent: 0, ...before };
  }
  const push = ['push', '--quiet', remote, `refs/heads/${branch}:refs/heads/${branch}`];
  const r = await runWithGithubSignIn((a) => repo.run(a, { allowFail: true }), push, remote);
  if (r.signIn) throw new Error(githubSignInHelp(`${branch} wasn't sent`));
  if (r.code !== 0) {
    // Download what the remote has, so the graph shows what got in the way.
    await runWithGithubSignIn((a) => repo.run(a, { allowFail: true }), ['fetch', '--quiet', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], remote);
    throw new Error(explainRefusal(r.stderr || r.stdout, { branch, label, remote, customisation, ownBranch }));
  }
  // Make sure the remote-tracking copy reflects the push (git usually does this itself).
  const sha = await revParse(repo, `refs/heads/${branch}`);
  await repo.run(['update-ref', `refs/remotes/${remote}/${branch}`, sha], { allowFail: true });
  return { sent: before.missing ? null : before.ahead, ...(await compareWithRemote(repo, branch, remote)) };
}

/**
 * Download what `remote` has of `branch` now (only that branch), so its comparison isn't from an older download: it may
 * have been sent there from another computer since, or removed there. Resolves to compareWithRemote's answer plus
 * `checked`: false when the remote couldn't be reached (the comparison is then from the last download).
 */
export async function checkRemoteBranch(repo, branch, remote = 'origin') {
  if (!(await remoteUrl(repo, remote))) return null;
  const r = await repo.run(['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], { allowFail: true });
  let checked = r.code === 0;
  if (!checked && /couldn't find remote ref|could not find remote ref/i.test(`${r.stderr}${r.stdout}`)) {
    // Reached, and it has no such branch (any more): forget the old copy, as a download with pruning would.
    await repo.run(['update-ref', '-d', `refs/remotes/${remote}/${branch}`], { allowFail: true });
    checked = true;
  }
  const cmp = await compareWithRemote(repo, branch, remote);
  return cmp && { ...cmp, checked };
}

/** The words on the button that brings the shared copy's changes in (keep in step with BringInRemote in SidePanel.jsx). */
export function bringInWords(label = 'GitHub') {
  return label === 'GitHub' ? "Bring in GitHub's changes" : "Bring in the shared copy's changes";
}

/**
 * "Bring in GitHub's changes": `branch` here and its copy on `remote` have both changed. Downloads the copy's newest
 * version first, then tries joining the two without changing anything; only when nothing clashes is the copy merged
 * into the branch here, with `repo.merge` as dragging the copy's end-dot onto the branch does (a normal merge that
 * keeps every step: nothing is rewritten, nothing forced). Resolves to { result, ...comparison } where `result` is
 * 'merged' (with `brought`, `before`, `after`), 'clash' (with `source`, `files`, and `unresolved`/`unrelated` when so),
 * 'only-theirs' (nothing here is missing there: take its newest version instead), 'current' (nothing to bring in),
 * 'missing' (the remote has no copy), 'offline', 'dirty' (the branch is open in `folder` with unsaved changes) or
 * 'no-remote'. Only 'merged' changes the branch.
 */
export async function bringInRemote(repo, branch, remote = 'origin') {
  const cmp = await checkRemoteBranch(repo, branch, remote);
  if (!cmp) return { result: 'no-remote' };
  if (!cmp.checked) return { result: 'offline', ...cmp };
  if (cmp.missing) return { result: 'missing', ...cmp };
  if (!cmp.behind) return { result: 'current', ...cmp };
  if (!cmp.ahead) return { result: 'only-theirs', ...cmp };
  const source = `${remote}/${branch}`;
  const check = await repo.mergeCheck(branch, `refs/remotes/${source}`);
  if (check.status === 'conflict') return { result: 'clash', ...cmp, source, files: check.files, unresolved: !!check.unresolved, unrelated: !!check.unrelated };
  if (check.status !== 'clean') return { result: 'current', ...cmp };
  // Open in a folder with unsaved changes: left alone (merge() would refuse too, in less plain words).
  const open = (await repo.worktrees()).find((w) => w.branch === branch);
  if (open) {
    const { stdout } = await repo.run(['-C', open.path, 'status', '--porcelain'], { allowFail: true });
    if (stdout.trim()) return { result: 'dirty', ...cmp, folder: open.path };
  }
  const merged = await repo.merge(source, branch, { method: 'merge' });
  if (merged.status !== 'clean') return { result: 'clash', ...cmp, source, files: merged.files ?? [], unresolved: !!merged.unresolved, unrelated: !!merged.unrelated };
  return { result: 'merged', brought: cmp.behind, before: merged.before, after: merged.after, ...(await compareWithRemote(repo, branch, remote)) };
}

async function remoteUrl(repo, name) {
  const { code, stdout } = await repo.run(['config', '--get', `remote.${name}.url`], { allowFail: true });
  return code === 0 ? stdout.trim() : null;
}

async function revParse(repo, ref) {
  const { code, stdout } = await repo.run(['rev-parse', '--verify', '-q', `${ref}^{commit}`], { allowFail: true });
  return code === 0 ? stdout.trim() : null;
}
