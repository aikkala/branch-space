import { EventEmitter } from 'node:events';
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
 * Restart the app once nothing is busy. `isBusy()` says whether any Claude work is running;
 * call `check()` whenever that may have changed. `restart()` is called at most once.
 */
export class Updater extends EventEmitter {
  constructor({ isBusy, restart }) {
    super();
    this.isBusy = isBusy;
    this.restart = restart;
    this.pending = false;
    this.restarting = false;
  }

  status() {
    return { pending: this.pending, restarting: this.restarting };
  }

  request() {
    if (!this.restarting) {
      this.pending = true;
      this.emit('status', this.status());
      this.check();
    }
    return this.status();
  }

  cancel() {
    if (!this.restarting) {
      this.pending = false;
      this.emit('status', this.status());
    }
    return this.status();
  }

  check() {
    if (!this.pending || this.restarting || this.isBusy()) return false;
    this.restarting = true;
    this.emit('status', this.status());
    this.restart();
    return true;
  }
}
