import { githubRepoFromUrl } from './prs.js';
import { scrubCredentials } from './remote.js';

/**
 * Sending the main line (the default branch) itself to the shared copy (`origin`, usually on GitHub).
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
 * Branch Space, so the advice is to suggest the changes rather than to create a PR.
 */
export function explainRefusal(text, { branch, label = 'GitHub', remote = 'origin', customisation = false }) {
  const t = String(text);
  if (/protected branch|GH006/i.test(t)) {
    return `${label} only lets ${branch} change through a PR (it is protected there), so it can't be sent directly. ` +
      (customisation ? SUGGEST_INSTEAD : `Make a branch with these changes and create a PR from it instead.`);
  }
  if (/non-fast-forward|fetch first|tip of your current branch is behind|updates were rejected/i.test(t)) {
    return `${label} has newer changes on ${branch} that aren't here yet, so sending now would overwrite them. ` +
      `Get them first: drag the end-dot of ${remote}/${branch} onto ${branch} to bring them in, then send again.`;
  }
  if (/could not read username|authentication failed|terminal prompts disabled|publickey|could not read from remote/i.test(t)) {
    return `${label} doesn't know who you are yet, so nothing could be sent. Sign in (for example by running ` +
      `"gh auth login" and then "gh auth setup-git" in a terminal), then try again.`;
  }
  if (/permission|denied|403|forbidden|not allowed/i.test(t)) {
    return `You don't have permission to change ${branch} on ${label}. ${customisation ? SUGGEST_INSTEAD : 'Create a PR from a branch instead.'}`;
  }
  return `Couldn't send ${branch} to ${label}: ${scrubCredentials(t.trim() || 'the push failed')}`;
}

/**
 * Send `branch` to `remote` (a normal push: nothing on the remote is overwritten).
 * Resolves to { sent, ...comparison } and throws an Error with plain advice when the push is refused.
 */
export async function sendBranch(repo, branch, remote = 'origin', { customisation = false } = {}) {
  const before = await compareWithRemote(repo, branch, remote);
  if (!before) throw new Error(`This project has no shared copy to send ${branch} to (no "${remote}" remote)`);
  const { label } = before;
  if (!before.missing && before.ahead === 0) {
    if (before.behind > 0) {
      throw new Error(`${branch} here has nothing new to send; ${label} has newer changes. Drag the end-dot of ${remote}/${branch} onto ${branch} to bring them in.`);
    }
    return { sent: 0, ...before };
  }
  const r = await repo.run(['push', '--quiet', remote, `refs/heads/${branch}:refs/heads/${branch}`], { allowFail: true });
  if (r.code !== 0) {
    // Download what the remote has, so the graph shows what got in the way.
    await repo.run(['fetch', '--quiet', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], { allowFail: true });
    throw new Error(explainRefusal(r.stderr || r.stdout, { branch, label, remote, customisation }));
  }
  // Make sure the remote-tracking copy reflects the push (git usually does this itself).
  const sha = await revParse(repo, `refs/heads/${branch}`);
  await repo.run(['update-ref', `refs/remotes/${remote}/${branch}`, sha], { allowFail: true });
  return { sent: before.missing ? null : before.ahead, ...(await compareWithRemote(repo, branch, remote)) };
}

async function remoteUrl(repo, name) {
  const { code, stdout } = await repo.run(['config', '--get', `remote.${name}.url`], { allowFail: true });
  return code === 0 ? stdout.trim() : null;
}

async function revParse(repo, ref) {
  const { code, stdout } = await repo.run(['rev-parse', '--verify', '-q', `${ref}^{commit}`], { allowFail: true });
  return code === 0 ? stdout.trim() : null;
}
