import os from 'node:os';
import path from 'node:path';

/**
 * Branch Space's own folder ("home"): where it keeps everything of its own (recent projects, settings, each project's
 * records, Claude's working copies, downloaded projects, the app log). Normally ~/.branch-space; `branch-space --home
 * <folder>` (or BRANCH_SPACE_HOME) keeps all of it in another folder instead, so a test copy of Branch Space never
 * touches the real one's data and never joins a Branch Space that is already running with another home.
 */

/** The usual home: ~/.branch-space. */
export function defaultHome(homedir = os.homedir()) {
  return path.join(homedir, '.branch-space');
}

/** The home in use: BRANCH_SPACE_HOME when set (made absolute; a leading ~ is the person's home), else ~/.branch-space. */
export function homeFrom(env = process.env, homedir = os.homedir()) {
  const chosen = String(env.BRANCH_SPACE_HOME ?? '').trim();
  if (!chosen) return defaultHome(homedir);
  const expanded = chosen === '~' ? homedir : chosen.startsWith('~/') ? path.join(homedir, chosen.slice(2)) : chosen;
  return path.resolve(expanded);
}

/**
 * The folder given with `--home <folder>` or `--home=<folder>` in the command's arguments: { folder } (null when the
 * option isn't there), or { error } when it has no folder.
 */
export function homeOption(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--home') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) return { error: '--home needs a folder' };
      return { folder: next };
    }
    if (a.startsWith('--home=')) {
      const value = a.slice('--home='.length);
      return value ? { folder: value } : { error: '--home needs a folder' };
    }
  }
  return { folder: null };
}

/**
 * Put the `--home` folder from `argv` into `env.BRANCH_SPACE_HOME` (absolute), so the modules that read it, and the
 * server the command starts, use it. Returns the error message for a `--home` without a folder, else null.
 */
export function applyHomeOption(argv, env = process.env, homedir = os.homedir()) {
  if (argv[0] === 'map') return null; // `branch-space map …` works on a project's own files only
  const { folder, error } = homeOption(argv);
  if (error) return error;
  if (folder) env.BRANCH_SPACE_HOME = homeFrom({ BRANCH_SPACE_HOME: folder }, homedir);
  return null;
}

/**
 * Whether the Branch Space that answered on a port (`running`, its /api/hello reply) uses the home `home`, so a
 * project can be opened there. One too old to say which home it uses keeps its things in the usual one.
 */
export function sameHome(running, home, homedir = os.homedir()) {
  const theirs = typeof running?.home === 'string' && running.home ? path.resolve(running.home) : defaultHome(homedir);
  return theirs === path.resolve(home);
}
