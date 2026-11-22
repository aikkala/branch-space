import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { git } from './git.js';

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
 * restarting needs nothing downloaded.
 */
export async function checkForUpdate(appDir, branch, { remote = null, running = null } = {}) {
  const run = async (args) => (await git(args, { cwd: appDir, allowFail: true })).stdout.trim();
  const onDisk = await run(['rev-parse', '--verify', '-q', 'HEAD']);
  running = running || onDisk;
  // With `remote` (the installed copy): compare with that remote's copy of the branch, e.g. GitHub's main.
  const ref = remote ? `refs/remotes/${remote}/${branch}` : `refs/heads/${branch}`;
  const latest = await run(['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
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
export async function installedSource(appDir) {
  const run = async (args) => (await git(args, { cwd: appDir, allowFail: true })).stdout.trim();
  const branch = await run(['symbolic-ref', '-q', '--short', 'HEAD']);
  if (!branch) return null;
  const remote = (await run(['config', '--get', `branch.${branch}.remote`])) || 'origin';
  if (!(await run(['remote', 'get-url', remote]))) return null;
  return { branch, remote };
}

/** Ask the remote (GitHub) for its latest version of `branch`. Resolves true if that worked. */
export async function fetchUpdates(appDir, { branch, remote }) {
  const r = await git(['fetch', '--quiet', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], {
    cwd: appDir,
    allowFail: true,
  });
  return r.code === 0;
}

/**
 * Tell bin/branch-space.js which projects to open again after the restart. `download: false` says the newest
 * version is installed already, so the command only restarts (nothing is downloaded or installed again).
 */
export function writeReopenFile(file, targets, { download = true } = {}) {
  fs.writeFileSync(file, JSON.stringify({ projects: targets, download }));
}

/**
 * What writeReopenFile wrote (and remove the file): { projects, download }. With no file: no projects, and download.
 */
export function readReopenFile(file) {
  try {
    const { projects, download } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      projects: Array.isArray(projects) ? projects.filter((p) => typeof p === 'string' && p) : [],
      download: download !== false,
    };
  } catch {
    return { projects: [], download: true };
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/**
 * Can the app be switched back from `branch` once it runs from it? Branches made before switching existed
 * have a server that doesn't know how. `repoDir` is the repository the branch lives in. `marker` is text that only
 * a server able to do it has (by default: knowing where to write the branch to switch to).
 */
export async function canSwitchFrom(repoDir, branch, marker = 'BRANCH_SPACE_BRANCH_FILE') {
  const r = await git(['grep', '-q', '-F', marker, `refs/heads/${branch}`, '--', 'server/index.js'], {
    cwd: repoDir,
    allowFail: true,
  });
  return r.code === 0;
}

/** Tell scripts/self-host.sh which branch to run the app from after the next restart. */
export function writeBranchFile(file, branch) {
  fs.writeFileSync(file, `${branch}\n`);
}

/**
 * Restart the app once nothing is busy. `isBusy()` says whether any Claude work is running;
 * call `check()` whenever that may have changed. `restart(target)` is called at most once; `target` is the branch
 * to run from afterwards (null: the same branch, updated).
 */
export class Updater extends EventEmitter {
  constructor({ isBusy, restart }) {
    super();
    this.isBusy = isBusy;
    this.restart = restart;
    this.pending = false;
    this.restarting = false;
    this.target = null;
  }

  status() {
    return { pending: this.pending, restarting: this.restarting, target: this.target };
  }

  request(target = null) {
    if (!this.restarting) {
      this.pending = true;
      this.target = target;
      this.emit('status', this.status());
      this.check();
    }
    return this.status();
  }

  cancel() {
    if (!this.restarting) {
      this.pending = false;
      this.target = null;
      this.emit('status', this.status());
    }
    return this.status();
  }

  check() {
    if (!this.pending || this.restarting || this.isBusy()) return false;
    this.restarting = true;
    this.emit('status', this.status());
    this.restart(this.target);
    return true;
  }
}
