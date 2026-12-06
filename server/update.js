import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { git } from './git.js';
import { MY_BRANCH, TRY_BRANCH, officialBranch } from './myversion.js';
import { newestReleaseWith } from './selfupdate.js';

/** Exit code that asks scripts/self-host.sh to update to the latest `main` and start again. */
export const RESTART_EXIT_CODE = 75;

/**
 * Is there a newer version of the app's own code than the one running?
 * `appDir` is the checkout the server runs from; `branch` is the branch it should follow (usually main).
 * `remote`: compare with that remote's copy of the branch instead (see fetchUpdates).
 * `running`: the version the server started with (see startedVersion). Without it, the copy on disk is taken to be
 * the one running. With it, a newer copy on disk (installed with `branch-space --update` while the app ran) counts
 * as an update too: restarting is enough to use it.
 *
 * Resolves to { running, latest, behind, available, installed, restartOnly } (shas shortened), or null when it
 * can't tell. `installed` is the version on disk; `restartOnly` says the version on disk is already the latest, so
 * restarting needs nothing downloaded. With `releasesOnly`, the latest version is the newest release (version tag)
 * in the branch's history, named in `release` (null, and nothing available, when there are no releases yet).
 */
export async function checkForUpdate(appDir, branch, { remote = null, running = null, releasesOnly = false } = {}) {
  const run = async (args) => (await git(args, { cwd: appDir, allowFail: true })).stdout.trim();
  const onDisk = await run(['rev-parse', '--verify', '-q', 'HEAD']);
  running = running || onDisk;
  // With `remote` (the installed copy): compare with that remote's copy of the branch, e.g. GitHub's main.
  const ref = remote ? `refs/remotes/${remote}/${branch}` : branchRef(branch);
  // "Releases only" (Settings → App updates): the newest release in that branch's history is the latest version.
  const release = releasesOnly ? await newestReleaseWith(run, ref) : null;
  if (releasesOnly && !release && running) {
    return { running: running.slice(0, 7), latest: null, installed: null, behind: 0, available: false, restartOnly: false, releasesOnly, release: null };
  }
  const latest = release ? release.sha : await run(['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
  if (!running || !latest) return null;
  const count = async (from, to) => Number(await run(['rev-list', '--count', `${from}..${to}`])) || 0;
  // "Newer" means main has commits the running version doesn't have.
  const behind = await count(running, latest);
  // A newer version already on disk than the one running (only for the installed copy, which isn't pinned).
  const diskNewer = !!onDisk && onDisk !== running && (await count(running, onDisk)) > 0;
  const restartOnly = diskNewer && (await count(onDisk, latest)) === 0;
  return {
    running: running.slice(0, 7),
    latest: latest.slice(0, 7),
    installed: onDisk ? onDisk.slice(0, 7) : null,
    behind: Math.max(behind, diskNewer ? await count(running, onDisk) : 0),
    available: behind > 0 || diskNewer,
    restartOnly,
    releasesOnly,
    release: release?.name ?? null,
  };
}

/** The version (full sha) the copy in `appDir` is at now, or null. Call it when the server starts. */
export async function startedVersion(appDir) {
  const r = await git(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: appDir, allowFail: true });
  return r.stdout.trim() || null;
}

/**
 * The installed copy (started with the `branch-space` command): which branch it follows and from which remote.
 * Resolves to { branch, remote } or null when it isn't a git checkout on a branch with a remote.
 */
export async function installedSource(appDir, { stateDir = null } = {}) {
  const run = async (args) => (await git(args, { cwd: appDir, allowFail: true })).stdout.trim();
  let branch = await run(['symbolic-ref', '-q', '--short', 'HEAD']);
  if (!branch) return null;
  // Running a customised version, or trying a branch of it (see myversion.js): it follows the official branch it
  // came from.
  const trying = branch === TRY_BRANCH;
  const customised = branch === MY_BRANCH || trying;
  if (customised) branch = officialBranch(appDir, stateDir ?? undefined);
  const remote = (await run(['config', '--get', `branch.${branch}.remote`])) || 'origin';
  if (!(await run(['remote', 'get-url', remote]))) return null;
  if (trying) return { branch, remote, customised, trying };
  return customised ? { branch, remote, customised } : { branch, remote };
}

/** Ask the remote (GitHub) for its latest version of `branch` (with `tags`, its releases too). Resolves true if that worked. */
export async function fetchUpdates(appDir, { branch, remote }, { tags = false } = {}) {
  const r = await git(['fetch', '--quiet', ...(tags ? ['--tags'] : []), remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], {
    cwd: appDir,
    allowFail: true,
  });
  return r.code === 0;
}

/**
 * Tell bin/branch-space.js which projects to open again after the restart. `download: false` says the newest
 * version is installed already, so the command only restarts (nothing is downloaded or installed again).
 */
export function writeReopenFile(file, targets, { download = true, action = null, customisation = null, tryBranch = null } = {}) {
  fs.writeFileSync(file, JSON.stringify({ projects: targets, download, action, customisation, tryBranch }));
}

const ACTIONS = ['mine', 'official', 'try'];

/**
 * What writeReopenFile wrote (and remove the file): { projects, download, action, customisation, tryBranch }. With no
 * file: no projects, and download. `action` is 'mine' (switch to the customised version, found in `customisation`:
 * { path, branch }), 'official' (go back to the official version), 'try' (try the customisation's branch `tryBranch`),
 * or null for an ordinary update (see myversion.js).
 */
export function readReopenFile(file) {
  try {
    const { projects, download, action, customisation, tryBranch } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const tried = typeof tryBranch === 'string' && tryBranch ? tryBranch : null;
    return {
      projects: Array.isArray(projects) ? projects.filter((p) => typeof p === 'string' && p) : [],
      download: download !== false,
      action: ACTIONS.includes(action) && (action !== 'try' || tried) ? action : null,
      customisation: customisation && typeof customisation.path === 'string' ? customisation : null,
      tryBranch: tried,
    };
  } catch {
    return { projects: [], download: true, action: null, customisation: null, tryBranch: null };
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/**
 * Can the app be switched back from `branch` once it runs from it? Branches made before switching existed
 * have a server that doesn't know how. `repoDir` is the repository the branch lives in (`branch` may also be a full
 * ref, see branchRef). `marker` is text that only a server able to do it has (by default: knowing where to write the
 * branch to switch to).
 */
export async function canSwitchFrom(repoDir, branch, marker = 'BRANCH_SPACE_BRANCH_FILE') {
  const r = await git(['grep', '-q', '-F', marker, branchRef(branch), '--', 'server/index.js'], {
    cwd: repoDir,
    allowFail: true,
  });
  return r.code === 0;
}

// ---- trying a branch or a PR ---------------------------------------------------------------------------------------
// With scripts/self-host.sh, the app can run from ("try") one of its own branches, a branch that is only on GitHub
// (downloaded first, kept as refs/remotes/<remote>/<branch>) or an open PR (its downloaded code, kept under
// refs/branch-space/pr/<n> like reviews do, see review.js). The branch file then holds the branch's name, or the full
// ref for the other two.

/** The full ref for what the app runs from: a branch name, or a full ref (refs/…) as it is. */
export const branchRef = (name) => (String(name).startsWith('refs/') ? String(name) : `refs/heads/${name}`);

/** The ref a remote branch shown as "origin/feature-x" is kept in. */
export const remoteRef = (remoteName) => `refs/remotes/${remoteName}`;

/**
 * What the app runs from, in words the page can show: { kind, ref, label, branch, number }.
 * - kind 'branch': a branch here (`branch` is its name); 'remote': a branch from GitHub (`branch` is e.g.
 *   "origin/feature-x"); 'pr': PR `number`'s code (`label` "PR #12").
 */
export function describeTried(name) {
  if (!name) return null;
  const ref = branchRef(name);
  let m = ref.match(/^refs\/branch-space\/pr\/(\d+)$/);
  if (m) return { kind: 'pr', ref, label: `PR #${m[1]}`, branch: null, number: Number(m[1]) };
  m = ref.match(/^refs\/remotes\/(.+)$/);
  if (m) return { kind: 'remote', ref, label: m[1], branch: m[1], number: null };
  const branch = ref.replace(/^refs\/heads\//, '');
  return { kind: 'branch', ref, label: branch, branch, number: null };
}

/**
 * Download the newest version of a branch from GitHub ("origin/feature-x"), into refs/remotes/origin/feature-x.
 * Resolves to the full ref, or throws with a plain-language reason.
 */
export async function fetchRemoteBranch(repoDir, remoteName) {
  const slash = remoteName.indexOf('/');
  if (slash <= 0) throw new Error(`'${remoteName}' isn't a branch on GitHub`);
  const remote = remoteName.slice(0, slash);
  const branch = remoteName.slice(slash + 1);
  const ref = remoteRef(remoteName);
  const r = await git(['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${branch}:${ref}`], { cwd: repoDir, allowFail: true });
  const there = await git(['rev-parse', '--verify', '-q', `${ref}^{commit}`], { cwd: repoDir, allowFail: true });
  if (there.code !== 0) {
    const why = /couldn't find remote ref|not our ref/i.test(r.stderr || '') ? 'it is no longer there' : 'GitHub could not be reached, or the branch is no longer there';
    throw new Error(`Couldn't download ${remoteName}: ${why}.`);
  }
  return ref;
}

/**
 * Is branch `remoteName` (like "origin/feature-x") the person's own work? Yes when a branch of the same name is here,
 * or its newest change was made by the person (the same email as git's user.email).
 */
export async function isOwnRemoteBranch(repoDir, remoteName) {
  const run = async (args) => (await git(args, { cwd: repoDir, allowFail: true })).stdout.trim();
  const branch = remoteName.slice(remoteName.indexOf('/') + 1);
  if (await run(['rev-parse', '--verify', '-q', `refs/heads/${branch}`])) return true;
  const me = (await run(['config', 'user.email'])).toLowerCase();
  const author = (await run(['log', '-1', '--format=%ae', remoteRef(remoteName)])).toLowerCase();
  return !!me && me === author;
}

/** The plain warning shown before trying someone else's code. `pr`: the PR's number, if it is a PR. */
export function othersCodeWarning({ label, author = null, pr = null }) {
  return (
    `${label} is ${author ? `${author}'s` : "someone else's"} code. Trying it runs it on this computer as Branch Space, ` +
    'with access to your files and to what you are signed in to (such as GitHub and Claude). Only try code from people ' +
    `you trust. ${pr ? 'You can have Claude review it first (press "Review").' : 'You can ask Claude about it first (in the chat).'}`
  );
}

/** Tell scripts/self-host.sh which branch to run the app from after the next restart. */
export function writeBranchFile(file, branch) {
  fs.writeFileSync(file, `${branch}\n`);
}

/**
 * What a restart for an update waits for, in the open `projects`: { claude } things Claude is doing, and in the
 * consoles { commands } the person typed that still run and { terminals } full terminals left open (vim, ssh). A
 * restart would end them all, so the app waits until each is done. (A project's busyCount counts the person's
 * commands too: they are taken out of `claude`.)
 */
export function restartWaitsFor(projects) {
  const out = { claude: 0, commands: 0, terminals: 0 };
  for (const p of projects) {
    const use = p.consolesInUse?.() ?? { commands: 0, terminals: 0 };
    out.claude += Math.max(0, p.busyCount() - use.commands);
    out.commands += use.commands;
    out.terminals += use.terminals;
  }
  return out;
}

/**
 * Restart the app once nothing is busy. `isBusy()` says whether anything a restart would end is going on (Claude's
 * work, and commands or full terminals the person uses in the consoles); call `check()` whenever that may have
 * changed. `waitingFor()` (optional) describes what is still going on; while a restart waits, a change in it emits
 * 'status', so the page can say what the app waits for. `restart(target, action)` is called at most once; `target` is the
 * branch to run from afterwards (null: the same branch, updated); `action` is 'mine' or 'official' to switch between
 * the customised and the official version, or 'try' to try the customisation's branch `target` (see myversion.js), or
 * null.
 */
export class Updater extends EventEmitter {
  constructor({ isBusy, restart, waitingFor = null }) {
    super();
    this.isBusy = isBusy;
    this.restart = restart;
    this.waitingFor = waitingFor;
    this.lastWaiting = null; // what waitingFor() said when the page was last told
    this.pending = false;
    this.restarting = false;
    this.target = null;
    this.action = null;
  }

  status() {
    return { pending: this.pending, restarting: this.restarting, target: this.target, action: this.action };
  }

  request(target = null, action = null) {
    if (!this.restarting) {
      this.pending = true;
      this.target = target;
      this.action = action;
      this.lastWaiting = this.waitingFor ? JSON.stringify(this.waitingFor() ?? null) : null;
      this.emit('status', this.status());
      this.check();
    }
    return this.status();
  }

  cancel() {
    if (!this.restarting) {
      this.pending = false;
      this.target = null;
      this.action = null;
      this.lastWaiting = null;
      this.emit('status', this.status());
    }
    return this.status();
  }

  check() {
    if (!this.pending || this.restarting) return false;
    if (this.isBusy()) {
      const waiting = this.waitingFor ? JSON.stringify(this.waitingFor() ?? null) : null;
      if (waiting !== this.lastWaiting) {
        this.lastWaiting = waiting;
        this.emit('status', this.status());
      }
      return false;
    }
    this.lastWaiting = null;
    this.restarting = true;
    this.emit('status', this.status());
    this.restart(this.target, this.action);
    return true;
  }
}
