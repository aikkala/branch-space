// Updating the installed copy of Branch Space (the one the `branch-space` command runs from): get the latest
// version from GitHub with `git pull`, then run scripts/install.sh (which installs what it needs and builds the
// page). Used by bin/branch-space.js, both for `branch-space --update` and for the app's "Update app" button.
// The server isn't running while this happens.
//
// "Releases only" (Settings → App updates, the default): instead of the newest change, the copy moves to the newest
// release, the highest version tag (such as v1.4) in the history of the branch it follows.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './projects.js';

const INSTALL = ['bash', [path.join('scripts', 'install.sh')]];

function gitSync(appDir, args) {
  return spawnSync('git', args, {
    cwd: appDir,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' },
  });
}

const CHOICE_FILE = 'updates.json';

/** What updates.json says, or null when there is no (readable) file. */
function savedChoice(stateDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir, CHOICE_FILE), 'utf8'));
  } catch {
    return null;
  }
}

function writeChoice(stateDir, choice) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, CHOICE_FILE), JSON.stringify(choice));
}

/** How the app updates itself: { releasesOnly } (true unless "Every change" was chosen in Settings). */
export function readUpdateChoice(stateDir = STATE_DIR) {
  return { releasesOnly: savedChoice(stateDir)?.releasesOnly !== false };
}

/** Remember what the person chose (in Settings, `branch-space --update --every-change`/`--releases-only`, or `install.sh --every-change`). */
export function saveUpdateChoice(stateDir = STATE_DIR, { releasesOnly }) {
  writeChoice(stateDir, { releasesOnly: !!releasesOnly });
}

/**
 * `branch-space --update --every-change` or `--releases-only`: save the choice as the person's own, as the Settings
 * switch does, and return what to tell them.
 */
export function chooseUpdates(stateDir = STATE_DIR, { releasesOnly }) {
  const already = readUpdateChoice(stateDir).releasesOnly === !!releasesOnly;
  saveUpdateChoice(stateDir, { releasesOnly });
  return `Updates ${already ? 'already' : 'now'} follow ${releasesOnly ? 'releases only' : 'every change'}.`;
}

/** What to say when, with releases only, the copy is already past the newest release (`ahead`, see updateInstalledCopy). */
export function aheadText(release) {
  return `This copy is newer than the latest release (${release}), so it stays where it is: the next release will be installed when it comes out.`;
}

/**
 * When nothing has been chosen, write the default down, marked as not the person's own choice (`byDefault`). Needed
 * because a `branch-space` command started before releases only became the default keeps running its old code after
 * the app updates, and would take a missing choice to mean every change.
 */
export function noteDefaultUpdateChoice(stateDir = STATE_DIR) {
  if (typeof savedChoice(stateDir)?.releasesOnly === 'boolean') return;
  writeChoice(stateDir, { releasesOnly: true, byDefault: true });
}

/**
 * The newest release in the history of `ref`: the tag with the highest version number (v1.10 is newer than v1.9),
 * among tags with a number in them. Resolves to { name, sha } or null when there is none.
 * `run(args)` runs git and gives its output (sync or async), so the server and the `branch-space` command share it.
 */
export function newestReleaseWith(run, ref) {
  const pick = (listed) => {
    const name = String(listed ?? '').split('\n').map((l) => l.trim()).find((l) => /\d/.test(l));
    if (!name) return null;
    const peel = (sha) => (String(sha ?? '').trim() ? { name, sha: String(sha).trim() } : null);
    const sha = run(['rev-parse', '--verify', '-q', `refs/tags/${name}^{commit}`]);
    return sha instanceof Promise ? sha.then(peel) : peel(sha);
  };
  const listed = run(['tag', '--merged', ref, '--sort=-v:refname']);
  return listed instanceof Promise ? listed.then(pick) : pick(listed);
}

/** newestReleaseWith for the `branch-space` command (synchronous). */
export function newestRelease(appDir, ref) {
  return newestReleaseWith((args) => gitSync(appDir, args).stdout, ref);
}

/**
 * The version of this copy for `branch-space --version` and its help: the release it is at ("v0.5"), the newest
 * release in its history and its commit when it has changes since ("v0.5 + later changes (16cb478)"), or `fallback`
 * (package.json's version, which isn't kept up to date with releases) when it isn't a git checkout.
 */
export function versionText(appDir, fallback) {
  if (!fs.existsSync(path.join(appDir, '.git'))) return fallback;
  const head = gitSync(appDir, ['rev-parse', '--verify', '-q', 'HEAD']).stdout.trim();
  if (!head) return fallback;
  const short = head.slice(0, 7);
  const release = newestRelease(appDir, 'HEAD');
  if (!release) return `${fallback} (${short})`;
  return release.sha === head ? release.name : `${release.name} + later changes (${short})`;
}

/** The remote-tracking branch this copy follows ("refs/remotes/origin/main") and its remote, or null. */
export function upstreamOf(appDir) {
  const ref = gitSync(appDir, ['rev-parse', '--symbolic-full-name', '@{u}']).stdout.trim();
  const m = /^refs\/remotes\/([^/]+)\//.exec(ref);
  return m ? { ref, remote: m[1] } : null;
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
 * Resolves to { updated, note, broken, ahead }: `updated` says whether the new version is now installed; `note` says why
 * not, in plain language; `broken` is true when not even the previous version could be installed again. With releases
 * only, `ahead` names the newest release when the copy is already past it (on a newer change, say after "Every change"):
 * it never moves back, and the next release is installed when it comes out.
 * `install` is the command that installs ([cmd, args], run in `appDir`); `stdio` is passed to the commands.
 */
export function updateInstalledCopy(appDir, { install = INSTALL, stdio = 'inherit', log = console.log, releasesOnly = false } = {}) {
  const checked = checkCopy(appDir);
  if (checked.error) return { updated: false, note: checked.error, broken: false };
  const previous = gitSync(appDir, ['rev-parse', 'HEAD']).stdout.trim();
  const run = ([cmd, args]) => spawnSync(cmd, args, { cwd: appDir, stdio, env: process.env }).status === 0;

  if (releasesOnly) {
    const moved = toNewestRelease(appDir, { previous, run, log });
    if (moved) return moved;
  } else {
    log(`branch-space: getting the latest version of Branch Space (${checked.branch})…`);
  }
  if (!releasesOnly && !run(['git', ['pull', '--ff-only', '--quiet']])) {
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

/**
 * "Releases only": move the copy to the newest release of the branch it follows. Resolves to an updateInstalledCopy
 * result when there is nothing to install (or it went wrong), or null once the copy is at the new release.
 */
function toNewestRelease(appDir, { previous, run, log }) {
  const upstream = upstreamOf(appDir);
  log('branch-space: looking for the latest release of Branch Space…');
  if (!upstream || !run(['git', ['fetch', '--quiet', '--tags', upstream.remote]])) {
    return {
      updated: false,
      note: "The latest release of Branch Space couldn't be downloaded from GitHub, so the app is still running the version it had before.",
      broken: false,
    };
  }
  const release = newestRelease(appDir, upstream.ref);
  if (!release) return { updated: false, note: 'Branch Space has no releases yet, so the app stays as it is.', broken: false };
  // Already there, or newer (for example after updating to every change before): never back to an older version.
  if (gitSync(appDir, ['merge-base', '--is-ancestor', release.sha, previous]).status === 0) {
    return { updated: false, note: null, broken: false, ...(release.sha !== previous && { ahead: release.name }) };
  }
  log(`branch-space: moving to release ${release.name}…`);
  if (!run(['git', ['merge', '--ff-only', '--quiet', release.sha]])) {
    gitSync(appDir, ['reset', '--hard', '--quiet', previous]);
    return { updated: false, note: `Couldn't move to release ${release.name}, so the app is still running the version it had before.`, broken: false };
  }
  return null;
}

/**
 * A fresh install starts on the newest release instead of the newest change, so a new person gets only released
 * versions from the first day (scripts/install.sh, through scripts/start-on-release.mjs, before it installs).
 * Only a copy just downloaded is moved: no `node_modules` yet (updates and version switches install into a copy that
 * has them), on a branch that follows GitHub with nothing of its own on it, and only while updates go to releases
 * only. It stays on its branch (set back to the release), so later updates and "Every change" work as usual.
 *
 * With `everyChange` (`install.sh --every-change`) it doesn't move, and saves "Every change" as the person's own choice.
 *
 * Resolves to { moved: name } when it moved to that release, or { skipped: reason } (a short plain-language note).
 */
export function startOnNewestRelease(appDir, { stateDir = STATE_DIR, everyChange = false } = {}) {
  // `install.sh --every-change`: install the version downloaded (the newest change), and have updates follow every change.
  if (everyChange) {
    saveUpdateChoice(stateDir, { releasesOnly: false });
    return { skipped: 'every change chosen' };
  }
  if (fs.existsSync(path.join(appDir, 'node_modules'))) return { skipped: 'already installed' };
  if (!readUpdateChoice(stateDir).releasesOnly) return { skipped: 'updates go to every change' };
  if (!fs.existsSync(path.join(appDir, '.git'))) return { skipped: 'not downloaded with git' };
  const branch = gitSync(appDir, ['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim();
  if (!branch) return { skipped: 'not on a branch' };
  const upstream = upstreamOf(appDir);
  if (!upstream) return { skipped: "doesn't follow GitHub" };
  const head = gitSync(appDir, ['rev-parse', 'HEAD']).stdout.trim();
  const tip = gitSync(appDir, ['rev-parse', '--verify', '-q', `${upstream.ref}^{commit}`]).stdout.trim();
  if (!head || head !== tip) return { skipped: 'has changes of its own' };
  if (gitSync(appDir, ['status', '--porcelain', '--untracked-files=no']).stdout.trim()) return { skipped: 'has changes of its own' };
  const release = newestRelease(appDir, upstream.ref);
  if (!release) return { skipped: 'no releases yet' };
  if (release.sha === head) return { skipped: 'already on the newest release' };
  if (gitSync(appDir, ['reset', '--hard', '--quiet', release.sha]).status !== 0) return { skipped: `couldn't move to release ${release.name}` };
  return { moved: release.name };
}
