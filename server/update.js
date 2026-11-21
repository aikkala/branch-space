import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { git } from './git.js';

/** Exit code that asks scripts/self-host.sh to update to the latest `main` and start again. */
export const RESTART_EXIT_CODE = 75;

/**
 * Is there a newer version of the app's own code than the one running?
 * `appDir` is the checkout the server runs from; `branch` is the branch it should follow (usually main).
 * Resolves to { running, latest, behind, available } (shas shortened), or null when it can't tell.
 */
export async function checkForUpdate(appDir, branch) {
  const run = async (args) => (await git(args, { cwd: appDir, allowFail: true })).stdout.trim();
  const running = await run(['rev-parse', '--verify', '-q', 'HEAD']);
  const latest = await run(['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`]);
  if (!running || !latest) return null;
  // "Newer" means main has commits the running version doesn't have.
  const behind = Number(await run(['rev-list', '--count', `${running}..${latest}`])) || 0;
  return { running: running.slice(0, 7), latest: latest.slice(0, 7), behind, available: behind > 0 };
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
