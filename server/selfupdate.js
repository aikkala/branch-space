// Updating the installed copy of Branch Space (the one the `branch-space` command runs from): get the latest
// version from GitHub with `git pull`, then run scripts/install.sh (which installs what it needs and builds the
// page). Used by bin/branch-space.js, both for `branch-space --update` and for the app's "Update app" button.
// The server isn't running while this happens.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const INSTALL = ['bash', [path.join('scripts', 'install.sh')]];

function gitSync(appDir, args) {
  return spawnSync('git', args, {
    cwd: appDir,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' },
  });
}

/**
 * Can this copy be updated? Resolves to { branch } or { error } (a plain-language reason).
 * npm may rewrite package-lock.json when installing; that's not a change of the person's own, so it is undone.
 */
export function checkCopy(appDir) {
  if (!fs.existsSync(path.join(appDir, '.git'))) {
    return { error: `This copy of Branch Space (${appDir}) wasn't installed from git, so it can't update itself.` };
  }
  const branch = gitSync(appDir, ['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim();
  if (!branch) return { error: `${appDir} isn't on a branch, so there is nothing to update to.` };
  const changed = gitSync(appDir, ['status', '--porcelain', '--untracked-files=no']).stdout.split('\n').filter(Boolean);
  if (changed.some((l) => !l.endsWith(' package-lock.json'))) {
    return { error: `${appDir} has changes of its own, so Branch Space was not updated over them.` };
  }
  if (changed.length) gitSync(appDir, ['checkout', '--', 'package-lock.json']);
  return { branch };
}

/**
 * Pull the latest version and install it. If it can't be installed (for example the page doesn't build), go back
 * to the version from before and install that again.
 *
 * Resolves to { updated, note, broken }: `updated` says whether the new version is now installed; `note` says why
 * not, in plain language; `broken` is true when not even the previous version could be installed again.
 * `install` is the command that installs ([cmd, args], run in `appDir`); `stdio` is passed to the commands.
 */
export function updateInstalledCopy(appDir, { install = INSTALL, stdio = 'inherit', log = console.log } = {}) {
  const checked = checkCopy(appDir);
  if (checked.error) return { updated: false, note: checked.error, broken: false };
  const previous = gitSync(appDir, ['rev-parse', 'HEAD']).stdout.trim();
  const run = ([cmd, args]) => spawnSync(cmd, args, { cwd: appDir, stdio, env: process.env }).status === 0;

  log(`branch-space: getting the latest version of Branch Space (${checked.branch})…`);
  if (!run(['git', ['pull', '--ff-only', '--quiet']])) {
    // Pull may have stopped half way; make sure the copy is as it was.
    gitSync(appDir, ['reset', '--hard', '--quiet', previous]);
    return {
      updated: false,
      note: "The latest version of Branch Space couldn't be downloaded from GitHub, so the app is still running the version it had before.",
      broken: false,
    };
  }
  const now = gitSync(appDir, ['rev-parse', 'HEAD']).stdout.trim();
  if (now === previous) return { updated: false, note: null, broken: false };

  log('branch-space: installing the new version…');
  if (run(install)) return { updated: true, note: null, broken: false };

  log('branch-space: the new version could not be installed; going back to the previous one…');
  gitSync(appDir, ['reset', '--hard', '--quiet', previous]);
  const broken = !run(install);
  return {
    updated: false,
    note: 'The latest version of Branch Space could not be installed, so the app is still running the version it had before.',
    broken,
  };
}
