import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Branch Space's own folder ("home"): where it keeps everything it saves (recent projects, Settings, each project's
 * tasks and records, Claude's working copies, downloaded projects, the customisation and "my version" records, the
 * app log). Normally ~/.branch-space. `branch-space --home <folder>` (or BRANCH_SPACE_HOME) keeps all of it in another
 * folder instead: a test copy of Branch Space, which runs apart from the usual one and never touches its data.
 *
 * The folder in use is projects.js's STATE_DIR, worked out once as that module loads, so `--home` must be in
 * BRANCH_SPACE_HOME before anything imports it (bin/useHome.js, imported first by the `branch-space` command).
 */

/** The usual home: ~/.branch-space. */
export function defaultHome(homedir = os.homedir()) {
  return path.join(homedir, '.branch-space');
}

/** `folder` made absolute, with a leading ~ meaning the person's home folder. */
function absolute(folder, homedir) {
  const expanded = folder === '~' ? homedir : folder.startsWith('~/') ? path.join(homedir, folder.slice(2)) : folder;
  return path.resolve(expanded);
}

/** The home in use: BRANCH_SPACE_HOME when set (made absolute), else ~/.branch-space. */
export function homeFrom(env = process.env, homedir = os.homedir()) {
  const chosen = String(env.BRANCH_SPACE_HOME ?? '').trim();
  return chosen ? absolute(chosen, homedir) : defaultHome(homedir);
}

/**
 * Safety net for tests: when the code runs under Node's test runner (it sets NODE_TEST_CONTEXT, and the process runs a *.test.js file) and no home was chosen, a fresh temporary folder becomes BRANCH_SPACE_HOME, so a test can never write to
 * the person's real ~/.branch-space (recent projects, Settings, accounts...). We do it here, where STATE_DIR is worked
 * out, and not only in `npm test`, because the harm came from a test setting BRANCH_SPACE_HOME after projects.js had
 * already loaded through its imports; this holds however a test file is run (`node --test file`, an editor...) and
 * it leaves the environment alone, so programs a test starts behave as that test arranged (they get their own HOME). Pointing a test at the real home on purpose fails loudly.
 * Returns the home to use.
 */
export function guardTestHome(env = process.env, homedir = os.homedir(), makeTemp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-test-home-')), script = process.argv[1]) {
  // Programs a test starts inherit NODE_TEST_CONTEXT too, so only a process that runs a *.test.js file itself counts.
  if (env.NODE_TEST_CONTEXT && /\.test\.[cm]?js$/.test(String(script ?? ''))) {
    const chosen = homeFrom(env, homedir);
    if (String(env.BRANCH_SPACE_HOME ?? '').trim()) {
      if (chosen === defaultHome(homedir)) {
        throw new Error(`A test would use the real Branch Space folder (${defaultHome(homedir)}). Give it a temporary BRANCH_SPACE_HOME.`);
      }
      return chosen;
    }
    return makeTemp();
  }
  return homeFrom(env, homedir);
}

/**
 * The folder given with `--home <folder>` or `--home=<folder>` among the command's arguments: { folder } (null when
 * the option isn't there), or { error } when it has no folder.
 */
export function homeOption(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--home') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) return { error: '--home needs a folder, for example: branch-space --home ~/branch-space-test' };
      return { folder: next };
    }
    if (a.startsWith('--home=')) {
      const value = a.slice('--home='.length);
      return value ? { folder: value } : { error: '--home needs a folder, for example: branch-space --home ~/branch-space-test' };
    }
  }
  return { folder: null };
}

/**
 * Put the `--home` folder from `argv` into `env.BRANCH_SPACE_HOME` (made absolute), so the modules that read it, and
 * the server the command starts, use it. Returns the error for a `--home` without a folder, else null.
 */
export function applyHomeOption(argv, env = process.env, homedir = os.homedir()) {
  if (argv[0] === 'map') return null; // `branch-space map …` only works on a project's own files
  const { folder, error } = homeOption(argv);
  if (error) return error;
  if (folder) env.BRANCH_SPACE_HOME = absolute(folder, homedir);
  return null;
}

/**
 * `folder` as it really is on the disk: absolute, with links (symlinks) followed. For a folder that isn't there yet,
 * the links in the part that is there are followed.
 */
export function realFolder(folder) {
  let rest = '';
  let at = path.resolve(folder);
  for (;;) {
    try {
      return rest ? path.join(fs.realpathSync(at), rest) : fs.realpathSync(at);
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.resolve(folder);
      rest = rest ? path.join(path.basename(at), rest) : path.basename(at);
      at = up;
    }
  }
}

/**
 * Make Branch Space's own folder `home` reachable by the person alone (0700): it holds chats, the commands of jobs with
 * the variables given to them, logs, and Claude's copies of projects with the files brought along (such as .env). Made
 * so when it is missing; one there already that others may enter is tightened, unless it is the person's home folder
 * itself or a folder above it (a `--home` given by mistake) or belongs to someone else. Returns 'made', 'tightened' or
 * null (nothing to do; always on Windows, whose folders are private to their owner already).
 */
export function keepPrivate(home, { homedir = os.homedir(), platform = process.platform, uid = process.getuid?.() } = {}) {
  if (platform === 'win32') return null;
  const dir = path.resolve(home);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return 'made';
  }
  const rel = path.relative(dir, path.resolve(homedir));
  if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) return null;
  const st = fs.statSync(dir);
  if (!st.isDirectory() || (uid != null && st.uid !== uid) || (st.mode & 0o077) === 0) return null;
  fs.chmodSync(dir, 0o700);
  return 'tightened';
}

/** Whether two homes are the same folder (also when one is reached through a link). */
export function sameFolder(a, b) {
  return realFolder(a) === realFolder(b);
}

/**
 * The home a running Branch Space uses, from its /api/hello answer. One too old to say keeps its things in the usual
 * folder, ~/.branch-space.
 */
export function runningHome(hello, homedir = os.homedir()) {
  return typeof hello?.home === 'string' && hello.home ? hello.home : defaultHome(homedir);
}

/** Whether the Branch Space that answered `hello` on a port uses the home `home`, so a project can be opened there. */
export function sameHome(hello, home, homedir = os.homedir()) {
  return sameFolder(runningHome(hello, homedir), home);
}

/**
 * Whether Branch Space keeping its things in `home` is a test copy: any folder but the usual ~/.branch-space. A test
 * copy still runs from the shared installed app, so it never changes that (see TEST_COPY_NOTE).
 */
export function isTestCopy(home, homedir = os.homedir()) {
  return !sameFolder(home, defaultHome(homedir));
}

/** Why a test copy refuses to update the app or switch its version. */
export const TEST_COPY_NOTE =
  'Only available in your main Branch Space. This is a test copy (started with --home), which shares the installed app ' +
  'with your main Branch Space, so it never updates the app or switches its version.';

/** Why a test copy refuses to start customising Branch Space: the copy for that would be made inside its own folder. */
export const TEST_COPY_NO_CUSTOMISE =
  'Only available in your main Branch Space. This is a test copy (started with --home), so it doesn\'t make a ' +
  'customised copy of its own.';
