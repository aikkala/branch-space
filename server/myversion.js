// Running the installed Branch Space from the person's customised version ("Use my version"), and going back to the
// official version.
//
// The installed copy (normally ~/.branch-space/app, the folder the `branch-space` command runs from) normally follows
// the official main line (main on GitHub). "Use my version" copies the main line of the customisation (see
// customise.js) into the installed copy as its own branch, MY_BRANCH, and switches the installed copy to it; "Go back
// to the official version" switches back to the official branch. Like updates (selfupdate.js), this happens in
// bin/branch-space.js while the server is stopped, and if the new version can't be installed (scripts/install.sh), the
// installed copy goes back to the version it had.
//
// While the app runs a customised version, "Update app" brings in the official version's newer changes on top of the
// customisation (a merge in the installed copy). If they clash, nothing changes and the clash is remembered, so the app
// can say so until the official version moves on again.
//
// "Try this branch" (in the customised copy's side panel) runs one of the customisation's branches before it is merged
// into its main line: the branch is copied into the installed copy as TRY_BRANCH, the same way. The record remembers
// which branch it is and what the app ran before (the person's version or the official one), so the app can go back to
// that. While a branch is being tried, "Update app" waits: the person goes back first.
//
// None of this may happen in a developer's own checkout: when Branch Space runs from a folder that is also a project
// open in Branch Space (or known in its projects list), or that has uncommitted changes to tracked files, the switching
// actions refuse without touching git (see switchBlocker). Going back to the official version is only refused for
// uncommitted changes, so nobody is left stuck on a tried branch. `branch-space --official` and the back script are
// the emergency paths and don't ask.
//
// A record in <state dir>/my-version.json says which branch is the official one and where the customisation is. The
// installed copy's current branch is what says whether a customised version is running (so if someone switches it by
// hand, the record is simply ignored). A small script, <state dir>/back-to-official.sh, is written when switching, so
// the person can go back from a terminal even if their version broke the app (and the `branch-space` command) badly.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './projects.js';
import { checkCopy, newestRelease, readUpdateChoice } from './selfupdate.js';

/** The installed copy's branch for the customised version. */
export const MY_BRANCH = 'my-version';
/** Where the installed copy keeps the last version of the customisation it was given (to tell when it is accepted). */
export const MY_SOURCE_REF = 'refs/branch-space/my-version-source';
/** The installed copy's branch while one of the customisation's branches is being tried. */
export const TRY_BRANCH = 'trying-a-branch';
/** Where the installed copy keeps the version of the tried branch it was given. */
export const TRY_SOURCE_REF = 'refs/branch-space/try-source';
const RECORD = 'my-version.json';
export const BACK_SCRIPT = 'back-to-official.sh';

const INSTALL = ['bash', [path.join('scripts', 'install.sh')]];

function gitSync(cwd, args, env = {}) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', ...env },
  });
  return { code: r.status ?? 1, stdout: (r.stdout || '').trim(), stderr: (r.stderr || '').trim() };
}
const out = (cwd, args) => gitSync(cwd, args).stdout;
const sha = (cwd, ref) => out(cwd, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) || null;
const isAncestor = (cwd, a, b) => gitSync(cwd, ['merge-base', '--is-ancestor', a, b]).code === 0;
const count = (cwd, from, to) => Number(out(cwd, ['rev-list', '--count', `${from}..${to}`])) || 0;

/** Who the merges made when updating a customised version are by: the person, if git knows them. */
function identity(cwd) {
  const env = {};
  if (!out(cwd, ['config', 'user.name'])) env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = 'Branch Space';
  if (!out(cwd, ['config', 'user.email'])) env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = 'branch-space@localhost';
  return env;
}

// ---- the record ------------------------------------------------------------------------------------------------

export function readRecord(stateDir = STATE_DIR) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(stateDir, RECORD), 'utf8'));
    return r && typeof r === 'object' ? r : {};
  } catch {
    return {};
  }
}

function writeRecord(stateDir, record) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, RECORD), JSON.stringify(record, null, 2));
}

function clearRecord(stateDir) {
  fs.rmSync(path.join(stateDir, RECORD), { force: true });
  fs.rmSync(path.join(stateDir, BACK_SCRIPT), { force: true });
}

/** The branch the installed copy is on, or null. */
export const currentBranch = (appDir) => out(appDir, ['symbolic-ref', '-q', '--short', 'HEAD']) || null;

/** Is the installed copy running a customised version? */
export const runsMyVersion = (appDir) => currentBranch(appDir) === MY_BRANCH;

/** Is the installed copy trying a branch of the customisation? */
export const runsTriedBranch = (appDir) => currentBranch(appDir) === TRY_BRANCH;

/** Is the installed copy running anything but the official version (the customised version, or a tried branch)? */
export const runsCustomised = (appDir) => [MY_BRANCH, TRY_BRANCH].includes(currentBranch(appDir));

/**
 * What the installed copy is doing now, as `installed` (from installedSource) said at startup but with `customised` and
 * `trying` taken from the folder's current branch, so they follow it when someone switches it while the app runs
 * (the same check the top bar's "Back to the official version" uses). A leftover `trying` entry in the record, from
 * when the folder has left the tried branch, is dropped. Returns null when `installed` is null.
 */
export function liveInstalled(appDir, installed, stateDir = STATE_DIR) {
  if (!installed) return null;
  const branch = currentBranch(appDir);
  const trying = branch === TRY_BRANCH;
  const customised = trying || branch === MY_BRANCH;
  if (!trying) {
    const record = readRecord(stateDir);
    if (record.trying) {
      try {
        writeRecord(stateDir, { ...record, trying: null });
      } catch {
        // can't tidy it: it is ignored anyway when the folder isn't on the tried branch
      }
    }
  }
  const { customised: _c, trying: _t, ...rest } = installed;
  return { ...rest, ...(customised ? { customised } : {}), ...(trying ? { trying } : {}) };
}

/** Why "Update app" doesn't happen while a branch is being tried. */
export const TRYING_UPDATE_NOTE =
  'Branch Space is trying a branch right now, so it was not updated. Go back to your version (or the official version) ' +
  'first, then update.';

/** The official branch the installed copy follows (or followed before switching to the customised version). */
export function officialBranch(appDir, stateDir = STATE_DIR) {
  const branch = currentBranch(appDir);
  if (branch && branch !== MY_BRANCH && branch !== TRY_BRANCH) return branch;
  return readRecord(stateDir).officialBranch || 'main';
}

/** The remote the official branch comes from (normally "origin", i.e. GitHub). */
export function officialRemote(appDir, branch) {
  return out(appDir, ['config', '--get', `branch.${branch}.remote`]) || 'origin';
}

// ---- the escape hatch --------------------------------------------------------------------------------------------

const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Write <state dir>/back-to-official.sh: going back to the official version from a terminal. It only uses git and
 * the official version's own install script, so it works however broken the customised version is.
 */
export function writeBackScript(appDir, stateDir, branch) {
  const file = path.join(stateDir, BACK_SCRIPT);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    file,
    `#!/usr/bin/env bash
# Made by Branch Space when it switched to your customised version.
# Running it puts the official version of Branch Space back. Your customised copy is not changed.
set -euo pipefail
cd ${shellQuote(appDir)}
git checkout --quiet --force ${shellQuote(branch)}
rm -f ${shellQuote(path.join(stateDir, RECORD))}
bash scripts/install.sh
rm -f "$0"
echo
echo "Branch Space is back on the official version."
echo "If it is still running, close it (Ctrl-C where it runs, or branch-space --stop) and start it again with: branch-space"
`,
  );
  fs.chmodSync(file, 0o755);
  return file;
}

// ---- the guard ---------------------------------------------------------------------------------------------------

const realFolder = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** The folders of the repository `appDir` is in whose working files a checkout there would change: itself and the main worktree. */
function appFolders(appDir) {
  const folders = [realFolder(appDir)];
  const main = gitSync(appDir, ['worktree', 'list', '--porcelain']).stdout.split('\n').find((l) => l.startsWith('worktree '));
  if (main) folders.push(realFolder(main.slice('worktree '.length)));
  return folders;
}

/** The projects known to Branch Space: the ones in <state dir>/recent.json and `open` (folders of the projects open now). */
function projectFolders(stateDir, open) {
  let recent = [];
  try {
    const list = JSON.parse(fs.readFileSync(path.join(stateDir, 'recent.json'), 'utf8'));
    if (Array.isArray(list)) recent = list.map((e) => e?.path);
  } catch {
    /* none known */
  }
  return [...recent, ...open].filter((p) => typeof p === 'string' && path.isAbsolute(p)).map(realFolder);
}

/**
 * Why the installed copy must not be switched now, or null when it may be: a plain-language reason.
 * - Branch Space runs from a folder (or the main worktree of the repository) that is a project open in Branch Space or
 *   known in its projects list: a checkout there would move the person's own working folder (not with `back`).
 * - The folder has uncommitted changes to tracked files, which switching would throw away. (In the usual installed
 *   copy, a changed package-lock.json, which installing makes, doesn't count: switching puts it back anyway.)
 * `doing` says what was asked ("trying a branch"); `back` is going back to the official version, which is still allowed
 * from a project folder. `openProjects` are folders of projects open now, in addition to the saved list.
 */
export function switchBlocker(appDir, { stateDir = STATE_DIR, openProjects = [], doing = 'switching versions', back = false } = {}) {
  if (!fs.existsSync(path.join(appDir, '.git'))) return null;
  const known = projectFolders(stateDir, openProjects);
  const isProject = appFolders(appDir).find((f) => known.includes(f)) ?? null;
  if (isProject && !back) {
    return `Branch Space is running from your project folder ${isProject}; ${doing} would switch that folder. Run the installed copy instead (see docs/customising.md).`;
  }
  const changed = gitSync(appDir, ['status', '--porcelain', '--untracked-files=no']).stdout.split('\n').filter(Boolean);
  if (changed.some((l) => isProject || !l.endsWith(' package-lock.json'))) {
    return `${appDir} has uncommitted changes that switching would throw away.`;
  }
  return null;
}

// ---- switching ---------------------------------------------------------------------------------------------------

/**
 * Can the installed copy switch versions now? Resolves to null or a plain-language reason why not.
 */
function cannotSwitch(appDir) {
  const checked = checkCopy(appDir);
  return checked.error || null;
}

/**
 * Install what is checked out; if that fails, put back `previousBranch` at `previous` and install that again.
 * Returns { ok, broken }.
 */
function installOrGoBack(appDir, { install, stdio, log, previous, previousBranch, onFail }) {
  const run = ([cmd, args]) => spawnSync(cmd, args, { cwd: appDir, stdio, env: process.env }).status === 0;
  if (run(install)) return { ok: true, broken: false };
  log('branch-space: that version could not be installed; going back to the one from before…');
  gitSync(appDir, ['checkout', '--quiet', '--force', previousBranch]);
  gitSync(appDir, ['reset', '--hard', '--quiet', previous]);
  onFail?.();
  return { ok: false, broken: !run(install) };
}

/**
 * What to put back when switching fails: the record and back script as they were, and the customised version's
 * branch where it was (or gone, if it wasn't there).
 */
function remember(appDir, stateDir) {
  const record = readRecord(stateDir);
  const branch = currentBranch(appDir);
  const mine = sha(appDir, `refs/heads/${MY_BRANCH}`);
  const sources = [MY_SOURCE_REF, TRY_SOURCE_REF].map((ref) => [ref, sha(appDir, ref)]);
  return () => {
    for (const [ref, was] of sources) gitSync(appDir, was ? ['update-ref', ref, was] : ['update-ref', '-d', ref]);
    if (mine) gitSync(appDir, ['branch', '--quiet', '-f', MY_BRANCH, mine]);
    else if (currentBranch(appDir) !== MY_BRANCH) gitSync(appDir, ['branch', '--quiet', '-D', MY_BRANCH]);
    if (branch !== TRY_BRANCH && currentBranch(appDir) !== TRY_BRANCH) gitSync(appDir, ['branch', '--quiet', '-D', TRY_BRANCH]);
    if (branch === MY_BRANCH || branch === TRY_BRANCH) {
      writeRecord(stateDir, record);
      writeBackScript(appDir, stateDir, record.officialBranch || officialBranch(appDir, stateDir));
    } else {
      clearRecord(stateDir);
    }
  };
}

/**
 * "Use my version": switch the installed copy to the main line of the customisation in `customPath` (its branch
 * `customBranch`), and install it. If it can't be installed, the installed copy goes back to what it had.
 *
 * Resolves to { switched, note, broken } like updateInstalledCopy (selfupdate.js).
 */
export function useMyVersion(appDir, { customPath, customBranch = 'main', stateDir = STATE_DIR, install = INSTALL, stdio = 'inherit', log = console.log, openProjects = [], guard = true }) {
  const blocked = guard && switchBlocker(appDir, { stateDir, openProjects, doing: 'using your version' });
  if (blocked) return { switched: false, note: blocked, broken: false };
  const problem = cannotSwitch(appDir);
  if (problem) return { switched: false, note: problem, broken: false };
  if (!customPath || !fs.existsSync(path.join(customPath, '.git'))) {
    return { switched: false, note: "Your customised copy of Branch Space couldn't be found, so the app is still running the version it had.", broken: false };
  }
  const previous = sha(appDir, 'HEAD');
  const previousBranch = currentBranch(appDir);
  const official = officialBranch(appDir, stateDir);
  const before = readRecord(stateDir);
  const putBack = remember(appDir, stateDir);

  log('branch-space: getting your customised version…');
  const fetched = gitSync(appDir, ['fetch', '--quiet', '--no-tags', customPath, `+refs/heads/${customBranch}:${MY_SOURCE_REF}`]);
  if (fetched.code !== 0) {
    return { switched: false, note: "Your customised version couldn't be read from its folder, so the app is still running the version it had.", broken: false };
  }
  const mine = sha(appDir, MY_SOURCE_REF);
  // Already running exactly this version: nothing to do.
  if (previousBranch === MY_BRANCH && previous === mine) return { switched: false, note: null, broken: false };

  // When the app already runs a customised version (or tries a branch, coming from it), keep the official changes it
  // brought in since (see updateMyVersion), and nothing else of the version it ran: the customisation as it is now
  // decides the rest, so a change the person took out of it (by rewriting its history) stays out. If the newer
  // customisation includes the official changes anyway, this is just the customisation.
  let target = mine;
  const had = previousBranch === MY_BRANCH ? previous
    : previousBranch === TRY_BRANCH && before.trying?.from === 'mine' ? sha(appDir, `refs/heads/${MY_BRANCH}`)
    : null;
  const officialHad = had ? officialPart(appDir, had, official) : null;
  if (officialHad && !isAncestor(appDir, officialHad, mine)) {
    const merged = mergeInto(appDir, mine, officialHad, 'Keep the official changes the app already had');
    if (merged) target = merged;
  }
  gitSync(appDir, ['checkout', '--quiet', '--force', '-B', MY_BRANCH, target]);
  const record = { ...before, officialBranch: official, customPath, customBranch, since: Date.now(), clash: null, trying: null };
  writeRecord(stateDir, record);
  writeBackScript(appDir, stateDir, official);

  log('branch-space: installing your version…');
  const { ok, broken } = installOrGoBack(appDir, { install, stdio, log, previous, previousBranch, onFail: putBack });
  if (ok) {
    if (previousBranch === TRY_BRANCH) gitSync(appDir, ['branch', '--quiet', '-D', TRY_BRANCH]);
    return { switched: true, note: null, broken: false };
  }
  return {
    switched: false,
    note: "Your customised version couldn't be installed (it may not build), so the app is still running the version it had before. Ask Claude to fix it in your customised copy, then try again.",
    broken,
  };
}

/**
 * "Try this branch": switch the installed copy to branch `branch` of the customisation in `customPath`, as it is (before
 * it is merged into the customisation's main line), and install it. If it can't be installed, the installed copy goes
 * back to what it had. The record remembers what the app ran before ('mine' or 'official'), to go back to.
 *
 * Resolves to { switched, note, broken } like useMyVersion.
 */
export function tryBranch(appDir, { customPath, branch, stateDir = STATE_DIR, install = INSTALL, stdio = 'inherit', log = console.log, openProjects = [], guard = true }) {
  const blocked = guard && switchBlocker(appDir, { stateDir, openProjects, doing: 'trying a branch' });
  if (blocked) return { switched: false, note: blocked, broken: false };
  const problem = cannotSwitch(appDir);
  if (problem) return { switched: false, note: problem, broken: false };
  if (!customPath || !fs.existsSync(path.join(customPath, '.git'))) {
    return { switched: false, note: "Your customised copy of Branch Space couldn't be found, so the app is still running the version it had.", broken: false };
  }
  if (!branch) return { switched: false, note: 'Which branch? Nothing was tried.', broken: false };
  const previous = sha(appDir, 'HEAD');
  const previousBranch = currentBranch(appDir);
  const official = officialBranch(appDir, stateDir);
  const before = readRecord(stateDir);
  const putBack = remember(appDir, stateDir);
  const from = previousBranch === MY_BRANCH ? 'mine' : previousBranch === TRY_BRANCH ? before.trying?.from ?? 'official' : 'official';

  log(`branch-space: getting ${branch} from your customised copy…`);
  const fetched = gitSync(appDir, ['fetch', '--quiet', '--no-tags', customPath, `+refs/heads/${branch}:${TRY_SOURCE_REF}`]);
  if (fetched.code !== 0) {
    return { switched: false, note: `The branch ${branch} couldn't be read from your customised copy (it may have been removed), so the app is still running the version it had.`, broken: false };
  }
  const tip = sha(appDir, TRY_SOURCE_REF);
  if (previousBranch === TRY_BRANCH && previous === tip && before.trying?.branch === branch) return { switched: false, note: null, broken: false };

  gitSync(appDir, ['checkout', '--quiet', '--force', '-B', TRY_BRANCH, tip]);
  writeRecord(stateDir, { ...before, officialBranch: official, customPath, trying: { branch, from, since: Date.now() } });
  writeBackScript(appDir, stateDir, official);

  log(`branch-space: installing ${branch}…`);
  const { ok, broken } = installOrGoBack(appDir, { install, stdio, log, previous, previousBranch, onFail: putBack });
  if (ok) return { switched: true, note: null, broken: false };
  return {
    switched: false,
    note: `The branch ${branch} couldn't be installed (it may not build), so the app is still running the version it had before. Ask Claude to fix it on that branch, then try again.`,
    broken,
  };
}

/**
 * Stop trying a branch (for example because it stopped right after it started): go back to what the app ran before,
 * the person's version or the official one. Resolves to { switched, note, broken }.
 */
export function stopTrying(appDir, { stateDir = STATE_DIR, ...opts } = {}) {
  const r = readRecord(stateDir);
  if (r.trying?.from === 'mine' && r.customPath) {
    const res = useMyVersion(appDir, { stateDir, customPath: r.customPath, customBranch: r.customBranch ?? 'main', ...opts });
    if (res.switched) return res;
  }
  return useOfficialVersion(appDir, { stateDir, ...opts });
}

/**
 * The newest official version contained in `rev` (a version the app ran): where its history meets the official branch
 * (as last downloaded from GitHub, or the installed copy's own). Only the official part, never the customisation's own
 * changes it was made from. Resolves to a commit, or null if it has nothing of the official version.
 */
export function officialPart(appDir, rev, official) {
  const remote = officialRemote(appDir, official);
  let best = null;
  for (const tip of [sha(appDir, `refs/remotes/${remote}/${official}`), sha(appDir, `refs/heads/${official}`)]) {
    if (!tip) continue;
    const base = out(appDir, ['merge-base', rev, tip]);
    if (base && (!best || (base !== best && isAncestor(appDir, best, base)))) best = base;
  }
  return best;
}

/**
 * Merge `theirs` into `ours` without touching the working folder. Resolves to the new commit, or null when they clash.
 * Needs git 2.38 or newer (merge-tree --write-tree); with an older git, it says they clash.
 */
function mergeInto(appDir, ours, theirs, message) {
  const tree = gitSync(appDir, ['merge-tree', '--write-tree', '--no-messages', ours, theirs]);
  if (tree.code !== 0) return null;
  const treeId = tree.stdout.split('\n')[0];
  const made = gitSync(appDir, ['commit-tree', treeId, '-p', ours, '-p', theirs, '-m', message], identity(appDir));
  return made.code === 0 ? made.stdout : null;
}

/**
 * "Go back to the official version": switch the installed copy back to its official branch and install it. Like
 * updates, it respects the person's update choice (Settings → App updates): with "Releases only" (`releasesOnly`, read
 * from the saved choice unless given) it moves on to the newest official release at most, never to unreleased changes.
 */
export function useOfficialVersion(appDir, { stateDir = STATE_DIR, install = INSTALL, stdio = 'inherit', log = console.log, releasesOnly, openProjects = [], guard = true } = {}) {
  if (releasesOnly === undefined) releasesOnly = readUpdateChoice(stateDir).releasesOnly;
  if (!fs.existsSync(path.join(appDir, '.git'))) {
    return { switched: false, note: `This copy of Branch Space (${appDir}) wasn't installed from git, so it can't switch versions.`, broken: false };
  }
  if (!runsCustomised(appDir)) {
    clearRecord(stateDir);
    return { switched: false, note: null, broken: false };
  }
  // Going back is allowed from a project folder (so nobody is stuck on a tried branch), but not over uncommitted changes.
  const blocked = guard && switchBlocker(appDir, { stateDir, openProjects, doing: 'going back', back: true });
  if (blocked) return { switched: false, note: blocked, broken: false };
  const previousBranch = currentBranch(appDir);
  const official = officialBranch(appDir, stateDir);
  if (!sha(appDir, `refs/heads/${official}`)) {
    return { switched: false, note: `The official version (${official}) is missing from ${appDir}, so the app couldn't go back to it.`, broken: false };
  }
  const previous = sha(appDir, 'HEAD');
  log('branch-space: going back to the official version of Branch Space…');
  // (Without the guard, `branch-space --official`: changes made by hand in the installed copy belong to the customised
  // version, and --force leaves them behind.)
  gitSync(appDir, ['checkout', '--quiet', '--force', official]);
  // Bring the official version up to date with what is known of GitHub's (no download here; the app fetches regularly,
  // with the releases when the person chose releases only): the newest change, or with releases only the newest
  // release. It never goes back to an older version than the official branch already had.
  const remote = officialRemote(appDir, official);
  const known = `refs/remotes/${remote}/${official}`;
  const latest = releasesOnly ? newestRelease(appDir, known)?.sha ?? null : sha(appDir, known);
  if (latest && isAncestor(appDir, 'HEAD', latest)) gitSync(appDir, ['merge', '--ff-only', '--quiet', latest]);

  log('branch-space: installing the official version…');
  const { ok, broken } = installOrGoBack(appDir, { install, stdio, log, previous, previousBranch });
  if (!ok) {
    return {
      switched: false,
      note: `The official version couldn't be installed, so the app is still running ${previousBranch === TRY_BRANCH ? 'the branch it was trying' : 'your customised version'}.`,
      broken,
    };
  }
  gitSync(appDir, ['branch', '--quiet', '-D', MY_BRANCH]);
  gitSync(appDir, ['branch', '--quiet', '-D', TRY_BRANCH]);
  clearRecord(stateDir);
  return { switched: true, note: null, broken: false };
}

/**
 * "Update app" while a customised version runs: get the official version's newer changes and combine them with the
 * customised version. If they clash, nothing changes and the clash is remembered (see myVersionState).
 */
export function updateMyVersion(appDir, { stateDir = STATE_DIR, install = INSTALL, stdio = 'inherit', log = console.log, releasesOnly = false, openProjects = [], guard = true } = {}) {
  if (runsTriedBranch(appDir)) return { updated: false, note: TRYING_UPDATE_NOTE, broken: false, clash: false };
  const blocked = guard && switchBlocker(appDir, { stateDir, openProjects, doing: 'updating your version' });
  if (blocked) return { updated: false, note: blocked, broken: false, clash: false };
  const problem = cannotSwitch(appDir);
  if (problem) return { updated: false, note: problem, broken: false, clash: false };
  const official = officialBranch(appDir, stateDir);
  const remote = officialRemote(appDir, official);
  const previous = sha(appDir, 'HEAD');

  log(releasesOnly ? 'branch-space: getting the latest official release of Branch Space…' : 'branch-space: getting the latest official version of Branch Space…');
  const fetched = gitSync(appDir, ['fetch', '--quiet', ...(releasesOnly ? ['--tags'] : []), remote, `+refs/heads/${official}:refs/remotes/${remote}/${official}`]);
  if (fetched.code !== 0) {
    return {
      updated: false,
      note: "The latest version of Branch Space couldn't be downloaded from GitHub, so the app is still running the version it had before.",
      broken: false,
      clash: false,
    };
  }
  // "Releases only" (Settings → App updates): the newest official release instead of the newest change.
  const latest = releasesOnly
    ? newestRelease(appDir, `refs/remotes/${remote}/${official}`)?.sha ?? null
    : sha(appDir, `refs/remotes/${remote}/${official}`);
  if (!latest || isAncestor(appDir, latest, previous)) return { updated: false, note: null, broken: false, clash: false };

  const merged = mergeInto(appDir, previous, latest, 'Bring in the latest official Branch Space');
  if (!merged) {
    writeRecord(stateDir, { ...readRecord(stateDir), officialBranch: official, clash: { official: latest, at: Date.now() } });
    return {
      updated: false,
      note:
        'The latest official Branch Space changes some of the same things as your customisation, so the two could not be ' +
        'combined by themselves. The app is still running your version as it was. To fix this, open your customised copy ' +
        'and ask Claude to bring in the latest official Branch Space and sort out where it clashes with your changes; then ' +
        'press "Use my latest version" there.',
      broken: false,
      clash: true,
    };
  }
  gitSync(appDir, ['reset', '--hard', '--quiet', merged]);
  log('branch-space: installing the new version…');
  const { ok, broken } = installOrGoBack(appDir, { install, stdio, log, previous, previousBranch: MY_BRANCH });
  if (ok) {
    writeRecord(stateDir, { ...readRecord(stateDir), clash: null });
    return { updated: true, note: null, broken: false, clash: false };
  }
  return {
    updated: false,
    note: 'The latest official Branch Space combined with your customisation could not be installed, so the app is still running the version it had before.',
    broken,
    clash: false,
  };
}

/**
 * What to do when the server asks to restart (see the reopen file in update.js): 'mine', 'official', 'try' (with
 * `tryBranch`), or an update.
 * Resolves to { changed, note, broken } (`changed`: a different version is now installed).
 */
export function applyRestart(appDir, { action = null, stateDir = STATE_DIR, ...opts }) {
  if (action === 'mine') {
    const r = readRecord(stateDir);
    const { customisation, tryBranch: _ignored, ...rest } = opts;
    const custom = customisation ?? {};
    const res = useMyVersion(appDir, {
      stateDir,
      customPath: custom.path ?? r.customPath,
      customBranch: custom.branch ?? r.customBranch ?? 'main',
      ...rest,
    });
    return { changed: res.switched, note: res.note, broken: res.broken };
  }
  if (action === 'official') {
    const res = useOfficialVersion(appDir, { stateDir, ...opts });
    return { changed: res.switched, note: res.note, broken: res.broken };
  }
  if (action === 'try') {
    const { customisation, tryBranch: branch, ...rest } = opts;
    const res = tryBranch(appDir, { stateDir, customPath: customisation?.path ?? readRecord(stateDir).customPath, branch, ...rest });
    return { changed: res.switched, note: res.note, broken: res.broken };
  }
  return null; // an ordinary update: see updateInstalledCopy (or updateMyVersion when a customised version runs)
}

// ---- what the app shows ------------------------------------------------------------------------------------------

/**
 * How the installed copy stands with the customised version:
 * { running, officialBranch, newer, accepted, clash, customPath, trying }
 * - `running`: the app runs a customised version (or tries a branch of it).
 * - `newer`: the customisation's main line (`customPath`, branch `customBranch`) has changes the app doesn't run yet.
 * - `accepted`: the official version already contains the customisation (so it's safe to go back to it). With
 *   releases only (`releasesOnly`, read from the saved update choice unless given), the newest official release must.
 * - `clash`: the last update clashed with the customisation, and the official version hasn't moved on since.
 */
export function myVersionState(appDir, { stateDir = STATE_DIR, customPath = null, customBranch = 'main', releasesOnly } = {}) {
  if (!fs.existsSync(path.join(appDir, '.git'))) return null;
  if (releasesOnly === undefined) releasesOnly = readUpdateChoice(stateDir).releasesOnly;
  const record = readRecord(stateDir);
  const tryingNow = runsTriedBranch(appDir);
  const running = runsMyVersion(appDir) || tryingNow;
  const mineBefore = tryingNow && record.trying?.from === 'mine';
  const official = officialBranch(appDir, stateDir);
  const remote = officialRemote(appDir, official);
  const newestOfficial = sha(appDir, `refs/remotes/${remote}/${official}`) || sha(appDir, `refs/heads/${official}`);
  // What going back (or updating) would give, by the person's update choice: with releases only, the newest release.
  const officialTip = releasesOnly && newestOfficial ? newestRelease(appDir, newestOfficial)?.sha ?? null : newestOfficial;
  const head = sha(appDir, 'HEAD');

  // How many changes the customisation has that the app could use: while it runs a customised version, the ones made
  // since; otherwise the customisation's own changes (none: nothing to use yet).
  let newer = 0;
  const customTip = customPath && fs.existsSync(path.join(customPath, '.git')) ? sha(customPath, `refs/heads/${customBranch}`) : null;
  if (customTip && head) {
    const known = (rev) => !!rev && gitSync(customPath, ['cat-file', '-e', `${rev}^{commit}`]).code === 0;
    const fromSource = (running && !tryingNow) || mineBefore;
    const base = fromSource ? sha(appDir, MY_SOURCE_REF) : sha(customPath, `refs/remotes/origin/${customBranch}`) || head;
    newer = known(base) ? count(customPath, base, customTip) : base === customTip ? 0 : 1;
    // The customisation's history was rewritten so that it only lost changes (say the last one was taken out): that is
    // a change the app doesn't run yet too.
    if (fromSource && !newer && base && base !== customTip && !isAncestor(customPath, base, customTip)) newer = 1;
  }

  let accepted = false;
  if (running && !tryingNow && officialTip && head) {
    const source = sha(appDir, MY_SOURCE_REF);
    if (source && isAncestor(appDir, source, officialTip)) accepted = true;
    else {
      // Accepted as a copy of the changes (for example "squashed" into one): combining the official version with the
      // running one changes nothing.
      const tree = gitSync(appDir, ['merge-tree', '--write-tree', '--no-messages', officialTip, head]);
      accepted = tree.code === 0 && tree.stdout.split('\n')[0] === out(appDir, ['rev-parse', `${officialTip}^{tree}`]);
    }
  }

  const clash = running && !tryingNow && record.clash && record.clash.official === officialTip ? true : false;
  const where = record.customPath ?? customPath;
  return {
    running,
    officialBranch: official,
    newer,
    accepted,
    clash,
    customPath: where,
    trying: tryingNow ? triedState(appDir, { record, customPath: where, customBranch: record.customBranch ?? customBranch }) : null,
  };
}

/**
 * While a branch of the customisation is being tried: { branch, from, merged, gone, newer }.
 * - `from`: what the app ran before ('mine' or 'official'), to go back to.
 * - `merged`: the tried version is in the customisation's main line now, so the person's version has it.
 * - `gone`: the branch was removed from the customised copy (and isn't merged).
 * - `newer`: how many changes the branch has that the app isn't trying yet.
 */
export function triedState(appDir, { record, customPath, customBranch = 'main' }) {
  const branch = record.trying?.branch ?? null;
  const from = record.trying?.from === 'mine' ? 'mine' : 'official';
  const tried = sha(appDir, TRY_SOURCE_REF) || sha(appDir, 'HEAD');
  const state = { branch, from, merged: false, gone: false, newer: 0 };
  if (!branch || !customPath || !fs.existsSync(path.join(customPath, '.git')) || !tried) return state;
  const known = gitSync(customPath, ['cat-file', '-e', `${tried}^{commit}`]).code === 0;
  const main = sha(customPath, `refs/heads/${customBranch}`);
  state.merged = known && !!main && isAncestor(customPath, tried, main);
  const tip = sha(customPath, `refs/heads/${branch}`);
  state.gone = !tip && !state.merged;
  if (tip && tip !== tried) state.newer = known ? count(customPath, tried, tip) || 1 : 1;
  return state;
}
