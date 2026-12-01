// Files and folders brought along into a branch's copies.
//
// Each branch gets its own copy of the project (a git worktree): Claude's work happens there, and so do the commands
// run from a branch's chat. Such a copy only holds what git keeps, so what is kept out of git on purpose (secrets and
// local settings such as .env, big data or model folders) is missing there, and scripts fail or behave differently.
//
// The person picks such items in the project's Settings ("Bring along into branch copies", kept per project in
// bring-along.json in the project's own storage). Each item is either copied into the copy (the default for single
// files) or shared: a link to the real one in the project folder (the default for folders, so big data takes no
// extra space). Writing into a shared item changes the real one.
//
// bringAlong() brings them into a fresh copy: an item that is missing in the project, is saved in git, or already
// exists in the copy is skipped (nothing is ever overwritten). What was brought, and how, is written down in the
// copy's own git folder (MANIFEST), so releaseBroughtAlong() can take it out again before the copy is cleaned up:
// a shared item only loses its link (the real data is never touched), and a copied file that is unchanged is
// deleted, so only what the run actually created or changed is left for the results folder (see outputs.js).

import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';

export const BRING_ALONG_FILE = 'bring-along.json';
export const MODES = ['copy', 'share'];
const MANIFEST = 'branch-space-brought.json';
const EXCLUDE_MARK = '# Branch Space: items brought along into branch copies (see Settings)';
/** Never offered or brought: git's own folder, Claude's settings, Branch Space's console logs. */
const NEVER = new Set(['.git', '.claude', '.branch-space-run']);

/** `p` as a clean relative path (`/`-separated, no trailing `/`), or null when it isn't one inside the project. */
export function cleanPath(p) {
  if (typeof p !== 'string') return null;
  const parts = p.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
  if (!parts.length || parts.some((s) => s === '..') || /^[a-zA-Z]:$/.test(parts[0]) || p.startsWith('/')) return null;
  if (NEVER.has(parts[0])) return null;
  return parts.join('/');
}

/** Whether `abs` is a folder (following links), false when it isn't there. */
function isFolder(abs) {
  try {
    return fs.statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

/** The usual way to bring an item along: folders are shared, single files copied. */
export const defaultMode = (isDir) => (isDir ? 'share' : 'copy');

/**
 * The list cleaned: each { path, mode } once, paths inside the project only. An item without a valid mode gets the
 * default for what it is in `projectPath` (a folder is shared, a file copied).
 */
export function cleanItems(raw, projectPath = null) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    const p = cleanPath(typeof item === 'string' ? item : item?.path);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    const mode = MODES.includes(item?.mode) ? item.mode : defaultMode(projectPath ? isFolder(path.join(projectPath, p)) : p.endsWith('/'));
    out.push({ path: p, mode });
  }
  return out;
}

/** The project's chosen items (none until the person picks some). */
export function readBringAlong(dataDir) {
  try {
    return cleanItems(JSON.parse(fs.readFileSync(path.join(dataDir, BRING_ALONG_FILE), 'utf8')).items);
  } catch {
    return [];
  }
}

/** Save the project's chosen items; returns them cleaned. */
export function saveBringAlong(dataDir, items, projectPath = null) {
  const clean = cleanItems(items, projectPath);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, BRING_ALONG_FILE), JSON.stringify({ items: clean }, null, 2));
  return clean;
}

// ---- the projects this one uses (see deps.js) -------------------------------------------------------------------
// A task using another project B gets its own copy of B, which, like this project's copy, only holds what git keeps.
// What to bring into B's copy comes from B's own Branch Space settings when B has a list there (B's own
// bring-along.json); otherwise from the list the person set for B in this project's Settings, kept here in
// bring-along-linked.json as { "<B's folder>": [items] }.

export const LINKED_FILE = 'bring-along-linked.json';

/** The lists set in this project (data folder `dataDir`) for the projects it uses: { folder: items }. */
export function readLinkedBringAlong(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, LINKED_FILE), 'utf8'));
    const out = {};
    for (const [folder, items] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      const clean = cleanItems(items);
      if (clean.length) out[path.resolve(folder)] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

/** Save the list set in this project for the project in `depPath` (an empty list forgets it); returns it cleaned. */
export function saveLinkedBringAlong(dataDir, depPath, items) {
  const folder = path.resolve(depPath);
  const all = readLinkedBringAlong(dataDir);
  const clean = cleanItems(items, folder);
  if (clean.length) all[folder] = clean;
  else delete all[folder];
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, LINKED_FILE), JSON.stringify(all, null, 2));
  return clean;
}

/**
 * What to bring into a copy of the project in `depPath`: { items, from }. `from` is 'own' when that project has its
 * own list in its Branch Space settings (`ownDataDir`, its data folder), else 'here' (the list set for it in this
 * project, data folder `dataDir`; may be empty).
 */
export function linkedBringAlong({ ownDataDir = null, dataDir, depPath }) {
  const own = ownDataDir ? readBringAlong(ownDataDir) : [];
  if (own.length) return { items: own, from: 'own' };
  return { items: readLinkedBringAlong(dataDir)[path.resolve(depPath)] ?? [], from: 'here' };
}

/** Whether git keeps anything at `rel` in the git folder `cwd` (a file saved in git, or a folder holding some). */
async function savedInGit(cwd, rel) {
  const { code, stdout } = await git(['ls-files', '-z', '--', `:(literal)${rel}`], { cwd, allowFail: true });
  return code === 0 && stdout.length > 0;
}

/** Whether git ignores `rel` in the git folder `cwd`. */
async function ignored(cwd, rel) {
  const { code } = await git(['check-ignore', '-q', '--', rel], { cwd, allowFail: true });
  return code === 0;
}

/**
 * What the project folder holds that git doesn't keep (ignored or never added), as items to choose from:
 * [{ path, kind: 'file'|'folder', size (files only) }], at most `max`.
 */
export async function bringAlongOptions(projectPath, { max = 400 } = {}) {
  const list = async (extra) => {
    const { code, stdout } = await git(['ls-files', '-z', '--others', '--exclude-standard', '--directory', ...extra], { cwd: projectPath, allowFail: true });
    return code === 0 ? stdout.split('\0').filter(Boolean) : [];
  };
  const [untracked, ign] = await Promise.all([list([]), list(['--ignored'])]);
  const out = [];
  for (const raw of [...new Set([...untracked, ...ign])].sort()) {
    const p = cleanPath(raw);
    if (!p) continue;
    const abs = path.join(projectPath, p);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    out.push(stat.isDirectory() ? { path: p, kind: 'folder' } : { path: p, kind: 'file', size: stat.size });
    if (out.length >= max) break;
  }
  return out;
}

/** The chosen items with how they stand in the project folder now: { path, mode, kind, exists, saved }. */
export async function bringAlongState(projectPath, items) {
  return Promise.all(items.map(async (item) => {
    const abs = path.join(projectPath, item.path);
    const exists = fs.existsSync(abs);
    return { ...item, exists, kind: exists ? (isFolder(abs) ? 'folder' : 'file') : null, saved: exists ? await savedInGit(projectPath, item.path) : false };
  }));
}

/** The git folder of the checkout in `folder` (its own one for a worktree), or null. */
function gitDirOf(folder) {
  if (!folder) return null;
  const dotGit = path.join(folder, '.git');
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) return dotGit;
    const m = /^gitdir:\s*(.+)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'));
    return m ? path.resolve(folder, m[1].trim()) : null;
  } catch {
    return null;
  }
}

/** What was brought into `folder`: [{ path, mode, target (shared), files: { rel: [size, mtimeMs] } (copied) }]. */
export function readManifest(folder) {
  const dir = gitDirOf(folder);
  if (!dir) return [];
  try {
    const items = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8'));
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

function writeManifest(folder, items) {
  const dir = gitDirOf(folder);
  if (!dir) return;
  const file = path.join(dir, MANIFEST);
  if (items.length) fs.writeFileSync(file, JSON.stringify(items, null, 2));
  else fs.rmSync(file, { force: true });
}

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const inside = (p, root) => p === root || p.startsWith(root + path.sep);
/** `p`, or the closest folder above it that exists. */
function nearestExisting(p) {
  let at = path.resolve(p);
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  return at;
}

/** Every file (and link) under `abs` as { rel: [size, mtimeMs] }, `rel` relative to `abs` (`''` for a file). */
function fingerprints(abs) {
  const out = {};
  const visit = (dir, rel) => {
    const stat = fs.lstatSync(dir);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(dir)) visit(path.join(dir, name), rel ? `${rel}/${name}` : name);
    } else out[rel] = [stat.size, stat.mtimeMs];
  };
  visit(abs, '');
  return out;
}

/** Escape a path for a line of git's exclude file, anchored at the top of the project. */
const excludeLine = (rel) => `/${rel.replace(/([\\*?[\]])/g, '\\$1').replace(/^([#!])/, '\\$1')}`;

/**
 * The shared item `rel` is a link in the copy, which a folder pattern such as `data/` in .gitignore doesn't match
 * (git sees a link, not a folder). So that it doesn't show as a new file there (and isn't saved into the branch by
 * mistake), it is added to the repository's own exclude list, anchored: the project folder, where it is a real folder
 * that git ignores already, sees no change.
 */
async function keepIgnored(folder, rel) {
  const { stdout } = await git(['rev-parse', '--git-common-dir'], { cwd: folder, allowFail: true });
  if (!stdout.trim()) return;
  const file = path.join(path.resolve(folder, stdout.trim()), 'info', 'exclude');
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    /* not there yet */
  }
  const line = excludeLine(rel);
  if (text.split('\n').includes(line)) return;
  const add = `${text && !text.endsWith('\n') ? '\n' : ''}${text.includes(EXCLUDE_MARK) ? '' : `${EXCLUDE_MARK}\n`}${line}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, add);
}

/**
 * Bring the project's chosen `items` ([{ path, mode }]) from `projectPath` into the branch copy `folder`. Copied items
 * are copied in; shared ones become links to the real ones. Skipped: items missing in the project, saved in git,
 * or already there in the copy (never overwritten). Never into the project folder itself.
 * Returns { brought: [{ path, mode }], skipped: [{ path, why: 'missing'|'saved'|'there'|'failed' }] }.
 */
export async function bringAlong({ projectPath, folder, items }) {
  const result = { brought: [], skipped: [] };
  if (!items?.length || !projectPath || !folder || !fs.existsSync(folder)) return result;
  const root = real(projectPath);
  const copyRoot = real(folder);
  if (copyRoot === root) return result;
  const manifest = readManifest(folder);
  for (const item of cleanItems(items, projectPath)) {
    const src = path.join(root, item.path);
    const dest = path.join(copyRoot, item.path);
    const skip = (why) => result.skipped.push({ path: item.path, why });
    if (!fs.existsSync(src)) {
      skip('missing');
      continue;
    }
    if (await savedInGit(root, item.path)) {
      skip('saved');
      continue;
    }
    // Already there (also through a link, or as a broken link): never overwritten.
    let there = false;
    try {
      fs.lstatSync(dest);
      there = true;
    } catch {
      there = fs.existsSync(dest);
    }
    // …and never written through a shared folder's link into the real project folder.
    if (there || !inside(real(nearestExisting(path.dirname(dest))), copyRoot)) {
      skip('there');
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const dir = isFolder(src);
      if (item.mode === 'share') {
        fs.symlinkSync(src, dest, dir ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file');
        manifest.push({ path: item.path, mode: 'share', target: src });
        if ((await ignored(root, item.path)) && !(await ignored(copyRoot, item.path))) await keepIgnored(copyRoot, item.path);
      } else {
        fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
        manifest.push({ path: item.path, mode: 'copy', files: fingerprints(dest) });
      }
      result.brought.push({ path: item.path, mode: item.mode });
    } catch {
      skip('failed');
    }
  }
  writeManifest(folder, manifest);
  return result;
}

/** Remove the folders under `abs` (and `abs` itself) left empty, never following links. */
function removeEmptyFolders(abs) {
  let stat;
  try {
    stat = fs.lstatSync(abs);
  } catch {
    return;
  }
  if (!stat.isDirectory()) return;
  for (const name of fs.readdirSync(abs)) removeEmptyFolders(path.join(abs, name));
  try {
    if (!fs.readdirSync(abs).length) fs.rmdirSync(abs);
  } catch {
    /* not empty */
  }
}

/**
 * Before the branch copy `folder` is cleaned up or removed: take out what bringAlong() brought there. A shared item
 * only loses its link (the real one in the project folder is never touched); a copied file still as it was brought
 * is deleted. What the run changed or added inside a copied item stays, for the results folder (see outputs.js).
 * Returns { unlinked: [paths], removed: [paths], left: [paths of items with something changed or new left] }.
 */
export function releaseBroughtAlong(folder) {
  const result = { unlinked: [], removed: [], left: [] };
  const items = folder && fs.existsSync(folder) ? readManifest(folder) : [];
  if (!items.length) return result;
  const copyRoot = real(folder);
  for (const item of items) {
    const rel = cleanPath(item?.path);
    if (!rel) continue;
    const abs = path.join(copyRoot, rel);
    // Only ever inside the copy itself, not through a link into the project folder.
    if (!inside(real(path.dirname(abs)), copyRoot)) continue;
    let stat;
    try {
      stat = fs.lstatSync(abs);
    } catch {
      continue; // gone already
    }
    if (item.mode === 'share') {
      // Just the link (unlink never follows it). Something the run put there in its place is its own.
      try {
        if (!stat.isSymbolicLink()) throw new Error('replaced');
        fs.unlinkSync(abs);
        result.unlinked.push(rel);
      } catch {
        result.left.push(rel);
      }
      continue;
    }
    const files = item.files ?? {};
    let changed = false;
    const visit = (p, r) => {
      const s = fs.lstatSync(p);
      if (s.isDirectory()) {
        for (const name of fs.readdirSync(p)) visit(path.join(p, name), r ? `${r}/${name}` : name);
        return;
      }
      const was = files[r];
      if (was && was[0] === s.size && was[1] === s.mtimeMs) fs.unlinkSync(p);
      else changed = true;
    };
    try {
      visit(abs, '');
      if (stat.isDirectory()) removeEmptyFolders(abs);
    } catch {
      changed = true;
    }
    if (changed) result.left.push(rel);
    else result.removed.push(rel);
  }
  writeManifest(folder, []);
  return result;
}

/**
 * What a job is told about the items brought into the folder `folder` (none: nothing). `name`: for the copy of
 * another project this one uses (see deps.js), that project's name.
 */
export function broughtPrompt(folder, { name = null } = {}) {
  const items = readManifest(folder);
  if (!items.length) return [];
  const shared = items.filter((i) => i.mode === 'share').map((i) => `\`${i.path}\``);
  const copied = items.filter((i) => i.mode !== 'share').map((i) => `\`${i.path}\``);
  const own = name ? `${name}'s own folder` : 'the project folder';
  const lines = name
    ? [`  These files and folders, which git does not keep, were brought into this copy of ${name} from ${own}, so its scripts work there. Never commit them:`]
    : [
      '',
      "These files and folders, which git does not keep, were brought into this folder from the project's own folder,",
      'so scripts that need them work here. Never commit them into the branch.',
    ];
  const dash = name ? '  - ' : '- ';
  if (copied.length) lines.push(`${dash}Copied (changing them here changes only this copy): ${copied.join(', ')}.`);
  if (shared.length) {
    lines.push(`${dash}Shared (links to the real ones in ${own}: writing into them changes the person's own files): ${shared.join(', ')}.`);
  }
  return lines;
}
