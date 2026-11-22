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
// A record in <state dir>/my-version.json says which branch is the official one and where the customisation is. The
// installed copy's current branch is what says whether a customised version is running (so if someone switches it by
// hand, the record is simply ignored). A small script, <state dir>/back-to-official.sh, is written when switching, so
// the person can go back from a terminal even if their version broke the app (and the `branch-space` command) badly.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './projects.js';
import { checkCopy } from './selfupdate.js';

/** The installed copy's branch for the customised version. */
export const MY_BRANCH = 'my-version';
/** Where the installed copy keeps the last version of the customisation it was given (to tell when it is accepted). */
export const MY_SOURCE_REF = 'refs/branch-space/my-version-source';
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

/** The official branch the installed copy follows (or followed before switching to the customised version). */
export function officialBranch(appDir, stateDir = STATE_DIR) {
  const branch = currentBranch(appDir);
  if (branch && branch !== MY_BRANCH) return branch;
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
echo "If it is still running, close it (Ctrl-C where it runs) and start it again with: branch-space"
`,
  );
  fs.chmodSync(file, 0o755);
  return file;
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
 * "Use my version": switch the installed copy to the main line of the customisation in `customPath` (its branch
 * `customBranch`), and install it. If it can't be installed, the installed copy goes back to what it had.
 *
 * Resolves to { switched, note, broken } like updateInstalledCopy (selfupdate.js).
 */
export function useMyVersion(appDir, { customPath, customBranch = 'main', stateDir = STATE_DIR, install = INSTALL, stdio = 'inherit', log = console.log }) {
  const problem = cannotSwitch(appDir);
  if (problem) return { switched: false, note: problem, broken: false };
  if (!customPath || !fs.existsSync(path.join(customPath, '.git'))) {
    return { switched: false, note: "Your customised copy of Branch Space couldn't be found, so the app is still running the version it had.", broken: false };
  }
  const previous = sha(appDir, 'HEAD');
  const previousBranch = currentBranch(appDir);
  const official = officialBranch(appDir, stateDir);

  log('branch-space: getting your customised version…');
  const fetched = gitSync(appDir, ['fetch', '--quiet', '--no-tags', customPath, `+refs/heads/${customBranch}:${MY_SOURCE_REF}`]);
  if (fetched.code !== 0) {
    return { switched: false, note: "Your customised version couldn't be read from its folder, so the app is still running the version it had.", broken: false };
  }
  const mine = sha(appDir, MY_SOURCE_REF);
  // Already running exactly this version: nothing to do.
  if (previousBranch === MY_BRANCH && previous === mine) return { switched: false, note: null, broken: false };

  // When the app already runs a customised version, keep the official changes it brought in since (see updateMyVersion):
  // if the newer customisation includes them anyway this is just the customisation.
  let target = mine;
  if (previousBranch === MY_BRANCH && !isAncestor(appDir, previous, mine)) {
    const merged = mergeInto(appDir, mine, previous, 'Keep the official changes the app already had');
    if (merged) target = merged;
  }
  gitSync(appDir, ['checkout', '--quiet', '--force', '-B', MY_BRANCH, target]);
  const record = { ...readRecord(stateDir), officialBranch: official, customPath, customBranch, since: Date.now(), clash: null };
  writeRecord(stateDir, record);
  writeBackScript(appDir, stateDir, official);

  log('branch-space: installing your version…');
  const { ok, broken } = installOrGoBack(appDir, {
    install,
    stdio,
    log,
    previous,
    previousBranch,
    onFail: () => {
      if (previousBranch !== MY_BRANCH) {
        gitSync(appDir, ['branch', '--quiet', '-D', MY_BRANCH]);
        clearRecord(stateDir);
      }
    },
  });
  if (ok) return { switched: true, note: null, broken: false };
  return {
    switched: false,
    note: "Your customised version couldn't be installed (it may not build), so the app is still running the version it had before. Ask Claude to fix it in your customised copy, then try again.",
    broken,
  };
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

/** "Go back to the official version": switch the installed copy back to its official branch and install it. */
export function useOfficialVersion(appDir, { stateDir = STATE_DIR, install = INSTALL, stdio = 'inherit', log = console.log }) {
  if (!fs.existsSync(path.join(appDir, '.git'))) {
    return { switched: false, note: `This copy of Branch Space (${appDir}) wasn't installed from git, so it can't switch versions.`, broken: false };
  }
  if (!runsMyVersion(appDir)) {
    clearRecord(stateDir);
    return { switched: false, note: null, broken: false };
  }
  const official = officialBranch(appDir, stateDir);
  if (!sha(appDir, `refs/heads/${official}`)) {
    return { switched: false, note: `The official version (${official}) is missing from ${appDir}, so the app couldn't go back to it.`, broken: false };
  }
  const previous = sha(appDir, 'HEAD');
  log('branch-space: going back to the official version of Branch Space…');
  // Changes made by hand in the installed copy belong to the customised version: --force leaves them behind.
  gitSync(appDir, ['checkout', '--quiet', '--force', official]);
  // Bring the official version up to date with what is known of GitHub's (no download here; the app fetches regularly).
  const remote = officialRemote(appDir, official);
  const latest = sha(appDir, `refs/remotes/${remote}/${official}`);
  if (latest && isAncestor(appDir, 'HEAD', latest)) gitSync(appDir, ['merge', '--ff-only', '--quiet', latest]);

  log('branch-space: installing the official version…');
  const { ok, broken } = installOrGoBack(appDir, { install, stdio, log, previous, previousBranch: MY_BRANCH });
  if (!ok) {
    return { switched: false, note: "The official version couldn't be installed, so the app is still running your customised version.", broken };
  }
  gitSync(appDir, ['branch', '--quiet', '-D', MY_BRANCH]);
  clearRecord(stateDir);
  return { switched: true, note: null, broken: false };
}

/**
 * "Update app" while a customised version runs: get the official version's newer changes and combine them with the
 * customised version. If they clash, nothing changes and the clash is remembered (see myVersionState).
 */
export function updateMyVersion(appDir, { stateDir = STATE_DIR, install = INSTALL, stdio = 'inherit', log = console.log }) {
  const problem = cannotSwitch(appDir);
  if (problem) return { updated: false, note: problem, broken: false, clash: false };
  const official = officialBranch(appDir, stateDir);
  const remote = officialRemote(appDir, official);
  const previous = sha(appDir, 'HEAD');

  log('branch-space: getting the latest official version of Branch Space…');
  const fetched = gitSync(appDir, ['fetch', '--quiet', remote, `+refs/heads/${official}:refs/remotes/${remote}/${official}`]);
  if (fetched.code !== 0) {
    return {
      updated: false,
      note: "The latest version of Branch Space couldn't be downloaded from GitHub, so the app is still running the version it had before.",
      broken: false,
      clash: false,
    };
  }
  const latest = sha(appDir, `refs/remotes/${remote}/${official}`);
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
 * What to do when the server asks to restart (see the reopen file in update.js): 'mine', 'official', or an update.
 * Resolves to { changed, note, broken } (`changed`: a different version is now installed).
 */
export function applyRestart(appDir, { action = null, stateDir = STATE_DIR, ...opts }) {
  if (action === 'mine') {
    const r = readRecord(stateDir);
    const custom = opts.customisation ?? {};
    const res = useMyVersion(appDir, {
      stateDir,
      customPath: custom.path ?? r.customPath,
      customBranch: custom.branch ?? r.customBranch ?? 'main',
      ...opts,
    });
    return { changed: res.switched, note: res.note, broken: res.broken };
  }
  if (action === 'official') {
    const res = useOfficialVersion(appDir, { stateDir, ...opts });
    return { changed: res.switched, note: res.note, broken: res.broken };
  }
  return null; // an ordinary update: see updateInstalledCopy (or updateMyVersion when a customised version runs)
}

// ---- what the app shows ------------------------------------------------------------------------------------------

/**
 * How the installed copy stands with the customised version:
 * { running, officialBranch, newer, accepted, clash, customPath }
 * - `running`: the app runs a customised version.
 * - `newer`: the customisation's main line (`customPath`, branch `customBranch`) has changes the app doesn't run yet.
 * - `accepted`: the official version already contains the customisation (so it's safe to go back to it).
 * - `clash`: the last update clashed with the customisation, and the official version hasn't moved on since.
 */
export function myVersionState(appDir, { stateDir = STATE_DIR, customPath = null, customBranch = 'main' } = {}) {
  if (!fs.existsSync(path.join(appDir, '.git'))) return null;
  const running = runsMyVersion(appDir);
  const record = readRecord(stateDir);
  const official = officialBranch(appDir, stateDir);
  const remote = officialRemote(appDir, official);
  const officialTip = sha(appDir, `refs/remotes/${remote}/${official}`) || sha(appDir, `refs/heads/${official}`);
  const head = sha(appDir, 'HEAD');

  // How many changes the customisation has that the app could use: while it runs a customised version, the ones made
  // since; otherwise the customisation's own changes (none: nothing to use yet).
  let newer = 0;
  const customTip = customPath && fs.existsSync(path.join(customPath, '.git')) ? sha(customPath, `refs/heads/${customBranch}`) : null;
  if (customTip && head) {
    const known = (rev) => !!rev && gitSync(customPath, ['cat-file', '-e', `${rev}^{commit}`]).code === 0;
    const base = running ? sha(appDir, MY_SOURCE_REF) : sha(customPath, `refs/remotes/origin/${customBranch}`) || head;
    newer = known(base) ? count(customPath, base, customTip) : base === customTip ? 0 : 1;
  }

  let accepted = false;
  if (running && officialTip && head) {
    const source = sha(appDir, MY_SOURCE_REF);
    if (source && isAncestor(appDir, source, officialTip)) accepted = true;
    else {
      // Accepted as a copy of the changes (for example "squashed" into one): combining the official version with the
      // running one changes nothing.
      const tree = gitSync(appDir, ['merge-tree', '--write-tree', '--no-messages', officialTip, head]);
      accepted = tree.code === 0 && tree.stdout.split('\n')[0] === out(appDir, ['rev-parse', `${officialTip}^{tree}`]);
    }
  }

  const clash = running && record.clash && record.clash.official === officialTip ? true : false;
  return { running, officialBranch: official, newer, accepted, clash, customPath: record.customPath ?? customPath };
}
