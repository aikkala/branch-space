import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { STATE_DIR } from './projects.js';

/**
 * "Customise Branch Space": a separate copy of Branch Space's own code that the person can change with Branch Space,
 * like any other project.
 *
 * The copy is never the installed copy the app runs from (normally ~/.branch-space/app): the running app's code must
 * not change under it (the same reason scripts/self-host.sh runs from a pinned copy). It is made by cloning the
 * installed copy, so it starts from exactly the version that is running, and then pointed at the official repository
 * (the installed copy's own remote, usually GitHub), so it can later be suggested there.
 *
 * Only one customisation is remembered at a time, in <state dir>/customisation.json. Pressing the button again opens
 * that one instead of making another copy.
 */

/** Where Branch Space's code lives when the installed copy has no remote to tell (see scripts/install.sh). */
export const OFFICIAL_REPO = 'https://github.com/aikkala/branch-space.git';
const RECORD = 'customisation.json';
const FOLDER = 'my-branch-space';

const recordFile = (stateDir) => path.join(stateDir, RECORD);

const isInside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** The customisation in progress, as { path, name, startedAt, fromVersion, branch }, or null if there is none. */
export function currentCustomisation({ stateDir = STATE_DIR } = {}) {
  let record;
  try {
    record = JSON.parse(fs.readFileSync(recordFile(stateDir), 'utf8'));
  } catch {
    return null;
  }
  if (typeof record?.path !== 'string') return null;
  // The folder was removed (or isn't a git project any more): there is nothing to continue.
  if (!fs.existsSync(path.join(record.path, '.git'))) return null;
  return { ...record, name: path.basename(record.path) };
}

/**
 * Stop treating the customisation in progress as the current one, so the button starts a new one. With `remove`,
 * its folder is deleted too (only ever a folder Branch Space made for customising: one inside `stateDir`).
 * Resolves with { path, removed } (path null when there was none).
 */
export function forgetCustomisation({ stateDir = STATE_DIR, remove = false } = {}) {
  const current = currentCustomisation({ stateDir });
  fs.rmSync(recordFile(stateDir), { force: true });
  if (!current) return { path: null, removed: false };
  const ours = isInside(current.path, path.resolve(stateDir)) && path.resolve(current.path) !== path.resolve(stateDir);
  if (remove && ours) {
    fs.rmSync(current.path, { recursive: true, force: true });
    return { path: current.path, removed: true };
  }
  return { path: current.path, removed: false };
}

function remember(stateDir, record) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(recordFile(stateDir), JSON.stringify(record, null, 2));
}

/** A folder for the copy under `stateDir` that doesn't exist yet (or is empty). */
function freeFolder(stateDir) {
  for (let i = 1; ; i++) {
    const dest = path.join(stateDir, i === 1 ? FOLDER : `${FOLDER}-${i}`);
    if (!fs.existsSync(dest) || fs.readdirSync(dest).length === 0) return dest;
  }
}

const out = async (cwd, args) => (await git(args, { cwd, allowFail: true })).stdout.trim();

/** What the installed copy is: its version, the branch it is on and the address of the official repository. */
export async function describeApp(appDir) {
  const isRepo = fs.existsSync(path.join(appDir, '.git'));
  if (!isRepo) return { isRepo: false, version: null, branch: null, remote: null, remoteUrl: null };
  const version = (await out(appDir, ['rev-parse', '--verify', '-q', 'HEAD'])) || null;
  const branch = (await out(appDir, ['symbolic-ref', '-q', '--short', 'HEAD'])) || null;
  const remote = (branch && (await out(appDir, ['config', '--get', `branch.${branch}.remote`]))) || 'origin';
  const remoteUrl = (await out(appDir, ['remote', 'get-url', remote])) || null;
  return { isRepo, version, branch, remote: remoteUrl ? remote : null, remoteUrl };
}

/**
 * Make the copy in `dest`, starting from the version the app runs (`version`, defaulting to the installed copy's).
 * `fallbackBranch` names the main branch when the installed copy isn't on one (self-host runs from a pinned commit).
 */
export async function makeCopy(appDir, dest, { version = null, fallbackBranch = 'main', officialUrl = OFFICIAL_REPO } = {}) {
  const app = await describeApp(appDir);
  const from = app.isRepo ? appDir : officialUrl;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const cloned = await git(['clone', '--quiet', '--no-checkout', from, dest], { allowFail: true });
  if (cloned.code !== 0) {
    fs.rmSync(dest, { recursive: true, force: true });
    throw new Error(`Couldn't make a copy of Branch Space's code: ${cloned.stderr.trim().split('\n').pop() || 'unknown problem'}`);
  }

  // While the app runs a customised version (myversion.js), its branch isn't the official one.
  const branch = (app.branch !== 'my-version' && app.branch) || fallbackBranch || 'main';
  const start = version || app.version;
  const startOk = start && (await git(['cat-file', '-e', `${start}^{commit}`], { cwd: dest, allowFail: true })).code === 0;
  await git(['checkout', '--quiet', '-B', branch, ...(startOk ? [start] : [])], { cwd: dest });

  if (app.isRepo) {
    // The copy was cloned from the installed copy, so "origin" points at that folder. Point it at the official
    // repository instead, so nothing is ever sent into the installed copy, and bring along what the installed copy
    // last saw of the official repository (so the copy knows how it compares, even before it can go online).
    const official = app.remoteUrl || officialUrl;
    for (const ref of (await out(dest, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin'])).split('\n').filter(Boolean)) {
      await git(['update-ref', '--no-deref', '-d', ref], { cwd: dest, allowFail: true });
    }
    await git(['remote', 'set-url', 'origin', official], { cwd: dest });
    if (app.remote) {
      await git(['fetch', '--quiet', '--no-tags', appDir, `+refs/remotes/${app.remote}/*:refs/remotes/origin/*`], { cwd: dest, allowFail: true });
      await git(['update-ref', '--no-deref', '-d', 'refs/remotes/origin/HEAD'], { cwd: dest, allowFail: true });
    }
    if (await out(dest, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`])) {
      await git(['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${branch}`], { cwd: dest, allowFail: true });
      await git(['branch', '--quiet', `--set-upstream-to=origin/${branch}`, branch], { cwd: dest, allowFail: true });
    } else {
      await git(['config', '--unset', `branch.${branch}.remote`], { cwd: dest, allowFail: true });
      await git(['config', '--unset', `branch.${branch}.merge`], { cwd: dest, allowFail: true });
    }
  }
  return { path: dest, branch, fromVersion: startOk ? start : (await out(dest, ['rev-parse', 'HEAD'])) || null };
}

/**
 * Start a customisation, or return the one in progress. Resolves with { customisation, created }.
 */
let making = null;
export async function startCustomisation(appDir, { stateDir = STATE_DIR, version = null, fallbackBranch = 'main', officialUrl } = {}) {
  const existing = currentCustomisation({ stateDir });
  if (existing) return { customisation: existing, created: false };
  if (making) return making;
  making = (async () => {
    const app = path.resolve(appDir);
    const dest = freeFolder(stateDir);
    if (isInside(dest, app) || isInside(app, dest)) {
      throw new Error("The copy for customising can't go in the folder Branch Space runs from.");
    }
    const made = await makeCopy(app, dest, { version, fallbackBranch, officialUrl });
    remember(stateDir, { path: made.path, startedAt: Date.now(), fromVersion: made.fromVersion, branch: made.branch });
    return { customisation: currentCustomisation({ stateDir }), created: true };
  })().finally(() => {
    making = null;
  });
  return making;
}
