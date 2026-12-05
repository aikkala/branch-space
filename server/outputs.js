// Results kept from a branch's temporary folders.
//
// Claude works on a branch in a folder of its own (a git worktree) that Branch Space removes once the work is done;
// the chat's commands run in such a copy too. A long run's results (data files, reports, pictures) are often written
// into a folder git ignores, so they would go with the folder. Before such a folder is removed, keepOutputs() moves
// every file in it that git doesn't keep, apart from throwaway caches (node_modules, __pycache__, …), into the
// branch's results folder in Branch Space's own storage (outside the project), at the same relative path. There the
// branch panel lists them, and the person can move them into the project's own folder or delete them. Claude is also
// told to write results worth keeping straight to that folder (outputsPrompt).

import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { branchSlug } from './evidence.js';
import { RUN_FOLDER } from './console.js';
import { releaseBroughtAlong } from './bringAlong.js';

/** A branch's results folder in Branch Space's storage (outside the project). */
export const outputsDir = (dataDir, branch) => path.join(dataDir, 'outputs', branchSlug(branch));

/**
 * Folder names that only hold what tools rebuild by themselves (caches, installed packages, build output such as
 * dist/ and build/): never kept. Branch Space's own console logs (RUN_FOLDER) are kept in the job's log already.
 */
export const THROWAWAY = new Set([
  'node_modules', 'bower_components', '.npm', '.pnpm-store', '.yarn', '.parcel-cache', '.next', '.nuxt', '.svelte-kit',
  '.turbo', '.vite', '.eslintcache', '.cache',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.hypothesis', '.tox', '.nox', '.venv', 'venv', '.pixi',
  '.ipynb_checkpoints', '.eggs',
  '.gradle', '.dart_tool', '.stack-work', 'target', 'dist', 'build', '.output', '.coverage', 'coverage', '.nyc_output', 'htmlcov',
  '.DS_Store', 'Thumbs.db', '.claude', '.git', RUN_FOLDER,
]);
const THROWAWAY_FILE = /\.(pyc|pyo|egg-info)$|^\.coverage\./;

/** Whether `rel` (a path in the folder, `/`-separated) is a throwaway cache or lies inside one. */
export function isThrowaway(rel) {
  return String(rel).split('/').filter(Boolean).some((part) => THROWAWAY.has(part) || THROWAWAY_FILE.test(part));
}

/**
 * The files and folders in git folder `folder` that git doesn't keep (ignored or never added), as paths relative to
 * it (a folder that is ignored as a whole is one entry, ending in `/`), throwaway caches left out.
 */
export async function leftoverFiles(folder) {
  if (!folder || !fs.existsSync(folder)) return [];
  const list = async (extra) => {
    const { code, stdout } = await git(['ls-files', '-z', '--others', '--exclude-standard', '--directory', ...extra], { cwd: folder, allowFail: true });
    return code === 0 ? stdout.split('\0').filter(Boolean) : [];
  };
  const [untracked, ignored] = await Promise.all([list([]), list(['--ignored'])]);
  return [...new Set([...untracked, ...ignored])].filter((rel) => !isThrowaway(rel)).sort();
}

/** Move `from` to `to`, also across disks; an existing file at `to` is replaced, folders are merged. */
function move(from, to, kept) {
  const stat = fs.lstatSync(from);
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(from)) {
      if (THROWAWAY.has(name) || THROWAWAY_FILE.test(name)) continue;
      move(path.join(from, name), path.join(to, name), kept);
    }
    try {
      fs.rmdirSync(from); // emptied (a folder that still holds a cache stays)
    } catch {
      /* not empty */
    }
    return;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (fs.existsSync(to) && fs.lstatSync(to).isDirectory()) fs.rmSync(to, { recursive: true, force: true });
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.cpSync(from, to, { verbatimSymlinks: true });
    fs.rmSync(from, { force: true });
  }
  kept.files += 1;
  kept.bytes += stat.isFile() ? stat.size : 0;
}

/**
 * Before git folder `folder` is removed: move what git doesn't keep there (see leftoverFiles) into `dest`, at the
 * same relative paths (a file kept there earlier at the same path is replaced by the newer one). Items brought along
 * from the project folder (see bringAlong.js) are taken out first: they are not results, only what the run created
 * or changed in them is.
 * Returns { files, bytes, paths: the top-level entries moved }; nothing to keep gives files 0.
 */
export async function keepOutputs(folder, dest) {
  const kept = { files: 0, bytes: 0, paths: [] };
  try {
    releaseBroughtAlong(folder);
  } catch {
    /* (a link left behind is moved as a link: what it points to is never touched) */
  }
  for (const rel of await leftoverFiles(folder)) {
    const from = path.join(folder, rel);
    if (!fs.existsSync(from)) continue;
    const before = kept.files;
    try {
      move(from, path.join(dest, rel), kept);
    } catch {
      /* what couldn't be moved stays; the rest is still kept */
    }
    if (kept.files > before) kept.paths.push(rel.replace(/\/$/, ''));
  }
  return kept;
}

/** Every file under `dir`, as { path (relative, `/`-separated), size }, at most `max` of them (plus the totals). */
function walk(dir, max) {
  const files = [];
  let count = 0;
  let bytes = 0;
  const visit = (abs, rel) => {
    let entries = [];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) visit(path.join(abs, e.name), r);
      else {
        let size = 0;
        try {
          size = fs.statSync(path.join(abs, e.name)).size;
        } catch {
          /* a broken link */
        }
        count += 1;
        bytes += size;
        if (files.length < max) files.push({ path: r, size });
      }
    }
  };
  visit(dir, '');
  return { files, count, bytes };
}

/** Whether `branch` has results kept (a cheap check, for the page's state). */
export function hasOutputs(dataDir, branch) {
  try {
    return fs.readdirSync(outputsDir(dataDir, branch)).length > 0;
  } catch {
    return false;
  }
}

/** The results kept for `branch`: { folder, files: [{ path, size }] (the first `max`), count, bytes }, or null. */
export function keptOutputs(dataDir, branch, { max = 200 } = {}) {
  const folder = outputsDir(dataDir, branch);
  if (!hasOutputs(dataDir, branch)) return null;
  const { files, count, bytes } = walk(folder, max);
  return count ? { folder, files, count, bytes } : null;
}

/**
 * Move `branch`'s kept results into the project's own folder `projectPath`, at the same relative paths. A file that
 * is there already in the project is never replaced: it stays in the results folder and is reported in `left`.
 * Returns { moved, left: [paths] }.
 */
export function moveIntoProject(dataDir, branch, projectPath) {
  const folder = outputsDir(dataDir, branch);
  const { files } = walk(folder, Infinity);
  const result = { moved: 0, left: [] };
  const root = path.resolve(projectPath);
  for (const f of files) {
    const to = path.resolve(root, f.path);
    if (!to.startsWith(root + path.sep) || fs.existsSync(to)) {
      result.left.push(f.path);
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const from = path.join(folder, f.path);
      try {
        fs.renameSync(from, to);
      } catch (err) {
        if (err.code !== 'EXDEV') throw err;
        fs.cpSync(from, to, { verbatimSymlinks: true });
        fs.rmSync(from, { force: true });
      }
      result.moved += 1;
    } catch {
      result.left.push(f.path);
    }
  }
  removeEmptyFolders(folder);
  return result;
}

/** Delete the results kept for `branch`. */
export function dropOutputs(dataDir, branch) {
  fs.rmSync(outputsDir(dataDir, branch), { recursive: true, force: true });
}

function removeEmptyFolders(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) if (e.isDirectory()) removeEmptyFolders(path.join(dir, e.name));
  try {
    if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
  } catch {
    /* not empty, or gone */
  }
}

/** What a job is told about its folder being temporary, and where results worth keeping go (`folder`). */
export function outputsPrompt(folder) {
  if (!folder) return [];
  return [
    '',
    'This folder is temporary: Branch Space removes it once you finish. Results of long runs and other generated data',
    `worth keeping (data files, reports, pictures) should be written to \`${folder}\` (the branch's results folder,`,
    'outside the project, which stays), for example by giving the script that folder as its output place; do not commit',
    'them into the branch unless the request says so. Files left in this folder that git does not keep are moved',
    'there anyway when the folder is removed (apart from caches such as node_modules or __pycache__). In your summary,',
    'say where the results are.',
  ];
}
