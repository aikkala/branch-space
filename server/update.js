import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { git } from './git.js';

/** Exit code that asks scripts/self-host.sh to update to the latest `main` and start again. */
export const RESTART_EXIT_CODE = 75;

/**
 * Is there a newer version of the app's own code than the one running?
 * `appDir` is the checkout the server runs from; `branch` is the branch it should follow (usually main).
 * Resolves to { running, latest, behind, available } (shas shortened), or null when it can't tell.
 * `remote`: compare with that remote's copy of the branch instead (see fetchUpdates).
 */
export async function checkForUpdate(appDir, branch, { remote = null } = {}) {
  const run = async (args) => (await git(args, { cwd: appDir, allowFail: true })).stdout.trim();
  const running = await run(['rev-parse', '--verify', '-q', 'HEAD']);
  // With `remote` (the installed copy): compare with that remote's copy of the branch, e.g. GitHub's main.
  const ref = remote ? `refs/remotes/${remote}/${branch}` : `refs/heads/${branch}`;
  const latest = await run(['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
  if (!running || !latest) return null;
  // "Newer" means main has commits the running version doesn't have.
  const behind = Number(await run(['rev-list', '--count', `${running}..${latest}`])) || 0;
  return { running: running.slice(0, 7), latest: latest.slice(0, 7), behind, available: behind > 0 };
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

/** Tell bin/branch-space.js which projects to open again after the restart. */
export function writeReopenFile(file, targets) {
  fs.writeFileSync(file, JSON.stringify({ projects: targets }));
}

/** The projects written by writeReopenFile (and remove the file), or [] if there is none. */
export function readReopenFile(file) {
  try {
    const { projects } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(projects) ? projects.filter((p) => typeof p === 'string' && p) : [];
  } catch {
    return [];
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
