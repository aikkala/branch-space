import fs from 'node:fs';
import path from 'node:path';

/**
 * Absolute paths that make a run in a branch's copy use some other copy's code.
 *
 * A command run in a branch's copy of the project (from its chat, the Console, the queue, set up to run later) runs in
 * that copy, but a variable such as `PYTHONPATH=/home/me/proj/src` (the person's own for the project, or the job's,
 * see projectVars.js) or a command such as `python /home/me/proj/train.py` still names the person's project folder by
 * its absolute path: the run then quietly uses main's code while its card says it runs on the branch. The same goes
 * for a path into another branch's copy (another worktree of the project).
 *
 * mainPaths() finds them: the absolute paths in the variables' values and in the command's text that, with symlinks
 * resolved, lie inside the project folder but not inside the run's own folder, or inside another of the project's
 * worktrees. Fine, and never reported: paths outside the project (data files elsewhere), into Branch Space's data
 * folder for the project, into a Python environment (a conda or venv prefix, a folder with pyvenv.cfg or conda-meta,
 * site-packages), and things only the project folder has (an untracked data folder) unless they are on PATH or
 * PYTHONPATH, which load code. Nothing is reported for a run in the project folder itself, nor for secret values.
 * mainPathsWarning() is the card's warning (next to ownImports.js's), mainPathsNote() what Claude is told.
 */

/** Variables whose folders load code: what they name counts even when this copy has no such folder. */
const CODE_VARS = new Set(['PATH', 'PYTHONPATH']);
/** At most this many paths named in a warning. */
const MAX_NAMED = 3;

/** The real (link-free) form of `p`: its nearest existing folder resolved, with the rest put back on. */
function real(p) {
  let rest = '';
  let at = path.resolve(p);
  for (;;) {
    try {
      return path.join(fs.realpathSync(at), rest);
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.resolve(p);
      rest = rest ? path.join(path.basename(at), rest) : path.basename(at);
      at = up;
    }
  }
}

const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function lstat(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

/** The git folder a `.git` file (a worktree's, a submodule's) points at, or null. */
function gitdirOf(file) {
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(file) ?? '');
  return m ? real(path.resolve(path.dirname(file), m[1])) : null;
}

/** The project's own git folder (shared by all its worktrees), or null. */
function commonGitDir(project) {
  const dotGit = path.join(project, '.git');
  const st = lstat(dotGit);
  if (st?.isDirectory()) return real(dotGit);
  const gd = st?.isFile() ? gitdirOf(dotGit) : null;
  if (!gd) return null;
  const common = readText(path.join(gd, 'commondir'))?.trim();
  return common ? real(path.resolve(gd, common)) : gd;
}

/** The branch a worktree's git folder `gd` has checked out, or null (a detached one). */
function branchOf(gd) {
  const m = /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(readText(path.join(gd, 'HEAD')) ?? '');
  return m ? m[1] : null;
}

/**
 * Which copy of the project the real path `r` lies in, from the nearest folder above it with a `.git`:
 * { root, main: true } for the project folder, { root, main: false, branch } for another of its worktrees, or null.
 */
function copyOf(r, project, gitDir) {
  for (let d = r; ; ) {
    const g = path.join(d, '.git');
    const st = lstat(g);
    if (st?.isDirectory()) return real(d) === project ? { root: d, main: true } : null;
    if (st?.isFile()) {
      const gd = gitdirOf(g);
      if (gd && gitDir && inside(gd, path.join(gitDir, 'worktrees'))) return { root: d, main: false, branch: branchOf(gd) };
      // (A submodule's git folder is in the project's: it belongs to the copy around it. Another repository's isn't.)
      if (!gd || !gitDir || !inside(gd, gitDir)) return null;
    }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** Whether a folder between `r` and `root` (both included) is a Python environment's own. */
function inEnvFolder(r, root) {
  if (r.split(path.sep).includes('site-packages')) return true;
  for (let d = r; inside(d, root); d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'pyvenv.cfg')) || fs.existsSync(path.join(d, 'conda-meta'))) return true;
    if (d === root) break;
  }
  return false;
}

// (Windows paths have a ':' of their own, and lists there are split by ';'.)
const SPLIT = process.platform === 'win32' ? /[\s"'`=;,|&()<>]+/ : /[\s"'`=:;,|&()<>]+/;

/** The absolute paths written in `text` (a variable's value, a command): not URLs (`//host/…`), not `~` or `$HOME`. */
export function absolutePaths(text) {
  const out = [];
  for (const t of String(text ?? '').split(SPLIT)) {
    if (t && path.isAbsolute(t) && !t.startsWith('//') && !t.startsWith('\\\\') && !out.includes(t)) out.push(t);
  }
  return out;
}

/** The `NAME=value` settings written in a command (`PYTHONPATH=/abs/src python …`, `export PATH=…`). */
function inlineVars(command) {
  return [...String(command ?? '').matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)=("[^"]*"|'[^']*'|[^\s;&|()]*)/g)].map((m) => ({ name: m[1], value: m[2].replace(/^["']|["']$/g, '') }));
}

/**
 * The absolute paths that make a run in `folder` use another copy's code: [{ name, path, main, branch, rel }].
 * `name`: the variable (null for the command's text); `path`: as written; `main`: it is in the project folder
 * `projectPath` (else in another worktree, `branch` its branch, or null when detached); `rel`: the same place relative
 * to that copy's top, to suggest instead. `vars`: [{ name, value, secret }] as the run gets them (see varsFor);
 * `command`: its text; `dataDir`: Branch Space's data folder for the project; `envPrefixes`: the folders of the
 * Python environment it uses (see personEnvs). [] for a run in the project folder itself. Never throws.
 */
export function mainPaths({ command = null, vars = [], folder, projectPath, dataDir = null, envPrefixes = [] }) {
  try {
    if (!folder || !projectPath) return [];
    const project = real(projectPath);
    const own = real(folder);
    if (own === project) return [];
    const gitDir = commonGitDir(project);
    const data = dataDir ? real(dataDir) : null;
    const envs = (envPrefixes ?? []).filter(Boolean).map(real);
    const candidates = [];
    for (const v of vars ?? []) if (!v.secret && v.name) for (const p of absolutePaths(v.value)) candidates.push({ name: v.name, path: p });
    const inline = inlineVars(command);
    for (const v of inline) for (const p of absolutePaths(v.value)) candidates.push({ name: v.name, path: p, inline: true });
    for (const p of absolutePaths(command)) if (!candidates.some((c) => c.inline && c.path === p)) candidates.push({ name: null, path: p });
    const out = [];
    for (const c of candidates) {
      if (out.some((o) => o.name === c.name && o.path === c.path)) continue;
      const r = real(c.path);
      if (inside(r, own) || envs.some((e) => inside(r, e))) continue;
      const copy = copyOf(r, project, gitDir);
      if (!copy) continue;
      if (copy.main && data && inside(r, data)) continue;
      if (inEnvFolder(r, copy.root)) continue;
      const rel = path.relative(copy.root, r);
      // Something only that copy has (an untracked data folder, say) isn't this copy's code, unless it loads code.
      if (!CODE_VARS.has(c.name) && !fs.existsSync(path.join(own, rel))) continue;
      out.push({ name: c.name, path: c.path, main: copy.main, branch: copy.main ? null : copy.branch, rel: (rel || '.').split(path.sep).join('/') });
    }
    return out;
  } catch {
    return [];
  }
}

const whereWords = (f) => (f.main ? 'the project folder (main)' : f.branch ? `branch ${f.branch}'s copy` : 'another branch\'s copy');
const whoWords = (f, code) => (f.name ? code(f.name) : 'the command');

/** The warning's text, with `code` wrapping names and paths (plain for the card, backticks for Claude). */
function words(found, code) {
  const shown = found.slice(0, MAX_NAMED);
  const parts = shown.map((f) => `${whoWords(f, code)} points into ${whereWords(f)} at ${code(f.path)}`);
  if (found.length > shown.length) parts.push(`and ${found.length - shown.length} more`);
  const first = shown[0];
  const example = first.name ? code(`${first.name}=${first.rel}`) : `${code(first.rel)} rather than ${code(first.path)}`;
  const whose = found.every((f) => f.main) ? 'main\'s' : 'that copy\'s';
  const many = found.length > 1;
  const what = many ? `${parts.join('; ')}. None of these is in this branch's copy` : `${parts[0]}, not into this branch's copy`;
  return (
    `${what}, so this run may use ${whose} code. ` +
    `Use ${many ? 'relative paths' : 'a relative path'} instead (such as ${example}), which ${many ? 'resolve' : 'resolves'} inside this branch's copy.`
  );
}

/** The warning for the run's card (`found` from mainPaths()), or null. */
export function mainPathsWarning(found) {
  if (!found?.length) return null;
  return words(found, (s) => s);
}

/**
 * What Claude is told about it (`found` from mainPaths()), on one line, or ''. `who`: whose commands ("your
 * commands here", "the commands run from this chat").
 */
export function mainPathsNote(found, { who = 'commands run in this branch\'s copy' } = {}) {
  if (!found?.length) return '';
  return (
    `Careful, for ${who}: ${words(found, (s) => `\`${s}\``)} ` +
    'Prefer relative paths in what you run, and tell the person plainly when a result may come from the project folder\'s (main\'s) or another branch\'s code instead of this branch\'s.'
  );
}
