// "Copy to…" on a job's "Other files" list (web/src/CopyTo.jsx): copies one of the files or folders a job made from its
// folder to a folder the person picks on the computer Branch Space runs on. The page names the file or folder as listed
// and the destination folder; which path is copied is the server's own (madeFile and madeFolder in consoles.js), and
// nothing is overwritten unless the request says replace. Also the subfolders of a folder, for the destination field's
// suggestions, and the last destination used in the project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { madeFile, madeFolder } from './consoles.js';

/** How many subfolders the destination field is offered at most. */
export const MAX_SUBFOLDERS = 500;

/** A problem the page shows in the window as it is (`status`: the HTTP status to answer with). */
export class CopyProblem extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

/** `p` with a leading `~` (alone or followed by /) turned into the home folder: "~/results" → "/home/me/results". */
export function expandHome(p, home = os.homedir()) {
  const s = String(p ?? '').trim();
  if (s === '~') return home;
  if (s.startsWith('~/')) return path.join(home, s.slice(2));
  return s;
}

/** `p` written from the home folder when it is in it: "/home/me/results" → "~/results" (as the page shows it). */
export function tildePath(p, home = os.homedir()) {
  const s = String(p ?? '');
  if (s === home) return '~';
  return home && s.startsWith(`${home}/`) ? `~/${s.slice(home.length + 1)}` : s;
}

/**
 * The subfolders of folder `dir` (absolute after expanding `~`): { path (the folder, resolved), folders (their names,
 * sorted, links to folders included), exists }. A folder that isn't there, or can't be read, has none. Only reads.
 */
export async function listSubfolders(dir, { home = os.homedir(), limit = MAX_SUBFOLDERS } = {}) {
  const raw = expandHome(dir, home);
  if (!raw || raw.includes('\0') || !path.isAbsolute(raw)) throw new CopyProblem('Give a full path, starting with / or ~.');
  const full = path.resolve(raw);
  let entries;
  try {
    entries = await fs.promises.readdir(full, { withFileTypes: true });
  } catch {
    return { path: full, folders: [], exists: false };
  }
  const folders = [];
  for (const e of entries) {
    if (e.isDirectory()) folders.push(e.name);
    else if (e.isSymbolicLink()) {
      try {
        if ((await fs.promises.stat(path.join(full, e.name))).isDirectory()) folders.push(e.name);
      } catch { /* a broken link: not a folder */ }
    }
  }
  folders.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  return { path: full, folders: folders.slice(0, limit), exists: true };
}

/**
 * What of job `c` is to be copied, from the request's `{ file }` or `{ folder }` (as listed on its "Other files" list):
 * { full, folder (whether it is one), name }, or a CopyProblem. Only one of the job's own made files or folders, inside
 * its folder (see madeFile and madeFolder: also not through a link).
 */
export function copySource(c, { file, folder } = {}) {
  if (file != null) {
    const full = c ? madeFile(c, file) : null;
    if (!full) throw new CopyProblem('That file isn\'t there any more.', 404);
    return { full, folder: false, name: path.basename(full) };
  }
  const full = c && folder != null ? madeFolder(c, folder) : null;
  if (!full) throw new CopyProblem('That folder isn\'t there any more.', 404);
  return { full, folder: true, name: path.basename(full) };
}

/** `p` with its links resolved as far as it exists (the rest of it as written), to compare where things really are. */
async function realAsFarAsItGoes(p) {
  let rest = '';
  let at = p;
  for (;;) {
    try {
      const real = await fs.promises.realpath(at);
      return rest ? path.join(real, rest) : real;
    } catch {
      const up = path.dirname(at);
      if (up === at) return p;
      rest = rest ? path.join(path.basename(at), rest) : path.basename(at);
      at = up;
    }
  }
}

const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`);

/**
 * Where source `src` (see copySource) would go in folder `to` (absolute after expanding `~`), without copying: { target
 * (the full path it gets: the folder plus its own name), exists (something is there already), newFolder (`to` isn't
 * there yet and would be made) }, or a CopyProblem when it may not go there: not a full path, a file instead of a
 * folder, the folder itself or inside it (copying a folder into itself), or the very place it is copied from.
 */
export async function copyPlan(src, to, { home = os.homedir() } = {}) {
  const raw = expandHome(to, home);
  if (!raw || raw.includes('\0')) throw new CopyProblem('Say which folder to copy it to.');
  if (!path.isAbsolute(raw)) throw new CopyProblem('Give the folder as a full path, starting with / or ~.');
  const dest = path.resolve(raw);
  const target = path.join(dest, src.name);
  const realSrc = await fs.promises.realpath(src.full);
  const realDest = await realAsFarAsItGoes(dest);
  const realTarget = path.join(realDest, src.name);
  if (realTarget === realSrc) throw new CopyProblem('That is where it is already. Pick another folder.');
  if (src.folder && inside(realDest, realSrc)) throw new CopyProblem('A folder can\'t be copied into itself. Pick a folder outside it.');
  // (Replacing a folder the source is in would throw the source away with it.)
  if (inside(realSrc, realTarget)) throw new CopyProblem(`${target} holds the very ${src.folder ? 'folder' : 'file'} being copied, so it can't be replaced. Pick another folder.`);
  let newFolder = false;
  try {
    if (!(await fs.promises.stat(dest)).isDirectory()) throw new CopyProblem(`${dest} is a file, not a folder.`);
  } catch (err) {
    if (err instanceof CopyProblem) throw err;
    newFolder = true;
  }
  let exists = false;
  try {
    await fs.promises.lstat(target);
    exists = true;
  } catch { /* nothing there: fine */ }
  return { target, exists, newFolder };
}

/**
 * Copies source `src` (see copySource) into folder `to`: the file, or the folder with everything in it, under its own
 * name, making `to` first when it isn't there. Something already there is refused (a CopyProblem with `exists`) unless
 * `replace`: then the copy is made beside it first and only swapped in once whole, so a failed copy leaves it as it was.
 * Async throughout (fs.promises.cp), so a big folder doesn't hold up the server. Resolves with { path, replaced }.
 */
export async function copyMade(src, to, { replace = false, home = os.homedir() } = {}) {
  const plan = await copyPlan(src, to, { home });
  if (plan.exists && !replace) throw new CopyProblem(`${plan.target} is there already.`, 409, { exists: true, path: plan.target });
  const dest = path.dirname(plan.target);
  await fs.promises.mkdir(dest, { recursive: true });
  const opts = { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true };
  if (!plan.exists) {
    await fs.promises.cp(src.full, plan.target, opts);
    return { path: plan.target, replaced: false };
  }
  const temp = path.join(dest, `.${src.name}.branch-space-copy-${process.pid}-${Date.now()}`);
  try {
    await fs.promises.cp(src.full, temp, opts);
    await fs.promises.rm(plan.target, { recursive: true, force: true });
    await fs.promises.rename(temp, plan.target);
  } catch (err) {
    await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
  return { path: plan.target, replaced: true };
}

/** The last folder something was copied to in a project (kept in its data folder), or null. */
export function lastCopyFolder(dataDir) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dataDir, 'copy-to.json'), 'utf8'))?.last;
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

/** Remembers `folder` as the project's last copy destination (as the person wrote it, `~` kept). */
export function rememberCopyFolder(dataDir, folder) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'copy-to.json'), JSON.stringify({ last: String(folder) }));
  } catch { /* not remembered: the field starts empty next time */ }
}
