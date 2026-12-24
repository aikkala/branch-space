import fs from 'node:fs';
import path from 'node:path';

// Settings → Project → "Folders not looked in for files a run made": the names of the folders that are never looked
// in when Branch Space lists what a run made (its pictures, pages and "Other files", see findMadeFiles in consoles.js)
// and the pictures it saved outside its folder (findOutsidePictures). It starts with DEFAULT_SKIP_DIRS (tools' own
// folders, installed packages and caches); the person can take defaults off and add their own names, and reset to the
// defaults. Kept per project in skip-folders.json in the project's own storage, as what differs from the defaults
// ({ removed, added }), so a default added in a later version still applies.
//
// Two names are special: `.git` is always skipped (git's own files are never a run's), and the default `target` is
// Cargo's build folder only when a Cargo.toml sits beside it; any other `target/` is looked in like a normal folder.
// A `target` the person adds themselves is skipped always.

export const SKIP_FOLDERS_FILE = 'skip-folders.json';
/** The defaults: tools' own folders, installed packages and caches. */
export const DEFAULT_SKIP_DIRS = ['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.pixi', '.tox', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.cache', '.next', '.idea', '.gradle', 'target'];
/** Never looked in, and can't be taken off the list. */
export const ALWAYS_SKIPPED = '.git';
/** Skipped by default only when a Cargo.toml sits beside it (Cargo's build folder). */
export const CARGO_TARGET = 'target';
/** The most names of their own a project may add. */
export const MAX_ADDED = 100;

const NAME_HELP = 'Write the name of one folder, such as build or data_cache (just its name, not a path).';

/** `raw` as a folder name (trimmed, without a trailing /), or null when it isn't one plain folder name. */
export function cleanFolderName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().replace(/[/\\]+$/, '');
  if (!name || name.length > 255 || name === '.' || name === '..' || /[/\\\0]/.test(name)) return null;
  return name;
}

/** A saved setting cleaned: { removed: defaults taken off, added: the project's own names }, each once. */
export function cleanSkipFolders(raw) {
  const names = (list) => [...new Set((Array.isArray(list) ? list : []).map(cleanFolderName).filter(Boolean))];
  const removed = names(raw?.removed).filter((n) => DEFAULT_SKIP_DIRS.includes(n) && n !== ALWAYS_SKIPPED);
  const added = names(raw?.added).filter((n) => n !== ALWAYS_SKIPPED).slice(0, MAX_ADDED);
  return { removed, added };
}

/** The project's setting (the defaults, `{ removed: [], added: [] }`, until the person changes it). */
export function readSkipFolders(dataDir) {
  if (!dataDir) return cleanSkipFolders(null);
  try {
    return cleanSkipFolders(JSON.parse(fs.readFileSync(path.join(dataDir, SKIP_FOLDERS_FILE), 'utf8')));
  } catch {
    return cleanSkipFolders(null);
  }
}

/** Save the project's setting; back at the defaults, the file goes. Returns it cleaned. */
export function saveSkipFolders(dataDir, setting) {
  const clean = cleanSkipFolders(setting);
  const file = path.join(dataDir, SKIP_FOLDERS_FILE);
  if (!clean.removed.length && !clean.added.length) fs.rmSync(file, { force: true });
  else {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(clean, null, 2));
  }
  return clean;
}

/**
 * The list as the Settings page shows it, one row per name: the defaults still on it (in their order), then the
 * project's own names: [{ name, own: added by the person, cargo: skipped only beside a Cargo.toml, fixed: can't be
 * taken off }].
 */
export function skipFolderRows(setting) {
  const { removed, added } = cleanSkipFolders(setting);
  const rows = DEFAULT_SKIP_DIRS
    .filter((n) => !removed.includes(n) && !added.includes(n))
    .map((name) => ({ name, own: false, cargo: name === CARGO_TARGET, fixed: name === ALWAYS_SKIPPED }));
  return [...rows, ...added.map((name) => ({ name, own: true, cargo: false, fixed: false }))];
}

/** The defaults taken off the list (and not written again by the person), which "Restore defaults" puts back. */
export function removedDefaults(setting) {
  const { removed, added } = cleanSkipFolders(setting);
  return removed.filter((n) => !added.includes(n));
}

/**
 * `setting` changed by one step: `add` a name, `remove` one, `restore` the defaults taken off (keeping the names the
 * person added), or `reset` to the defaults (dropping those too). Throws (with words for the page) when the name isn't
 * a folder name, is already on the list, or can't be taken off.
 */
export function changeSkipFolders(setting, { add = undefined, remove = undefined, restore = false, reset = false } = {}) {
  if (reset) return { removed: [], added: [] };
  const { removed, added } = cleanSkipFolders(setting);
  // (A `target` the person added stays in `removed`: it is skipped always rather than only beside a Cargo.toml.)
  if (restore) return { removed: removed.filter((n) => added.includes(n)), added };
  if (add !== undefined) {
    const name = cleanFolderName(add);
    if (!name) throw new Error(NAME_HELP);
    // (The default `target`, skipped only beside a Cargo.toml, may be written again to have it skipped always.)
    if (skipFolderRows({ removed, added }).some((r) => r.name === name && !r.cargo)) throw new Error(`${name} is already on the list.`);
    if (added.length >= MAX_ADDED) throw new Error(`At most ${MAX_ADDED} names of your own can be added.`);
    // A default taken off and written again is the default once more; `target` written by the person is skipped always.
    if (DEFAULT_SKIP_DIRS.includes(name) && name !== CARGO_TARGET) return { removed: removed.filter((n) => n !== name), added };
    return { removed: name === CARGO_TARGET && !removed.includes(name) ? [...removed, name] : removed, added: [...added, name] };
  }
  if (remove !== undefined) {
    const name = cleanFolderName(remove);
    if (name === ALWAYS_SKIPPED) throw new Error('Git\'s own folder (.git) is never looked in, so it stays on the list.');
    if (added.includes(name)) return { removed, added: added.filter((n) => n !== name) };
    if (DEFAULT_SKIP_DIRS.includes(name) && !removed.includes(name)) return { removed: [...removed, name], added };
    throw new Error(`${remove} isn't on the list.`);
  }
  return { removed, added };
}

/**
 * Whether a folder named `name`, inside the folder `parent`, is skipped under `setting`: a function (name, parent).
 * The default `target` is skipped only when `parent` has a Cargo.toml.
 */
export function skipRule(setting = null) {
  const rows = skipFolderRows(setting);
  const always = new Set(rows.filter((r) => !r.cargo).map((r) => r.name));
  const cargo = rows.some((r) => r.cargo);
  return (name, parent) => always.has(name) || (cargo && name === CARGO_TARGET && fs.existsSync(path.join(parent, 'Cargo.toml')));
}

/** The rule for a project that kept the defaults. */
export const DEFAULT_SKIP = skipRule();
