import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STATE_DIR } from './projects.js';
import { inside, realPath } from './chatGuard.js';

// Settings → Project → "Folders chat Claude may read": folders outside the project that the project's chats may read
// (read-only), such as a dataset, a library's checkout or notes kept elsewhere. Each one is one more --add-dir for the
// chat's Claude run (the normal chat, the side chat while Claude builds, and "Ask Claude" about a Console run, which is
// the normal chat), so chatGuard.js's hook allows reads in it with no special case. Build jobs and make-files don't
// use it.
//
// The guard is there so text in an issue, a PR or a page can't have Claude read a secret and send it out with WebFetch,
// so a broad entry must not undo that: a folder must exist and be a folder (symbolic links followed), and it may not be
// `/`, the home folder, a parent of it, or anything that is, holds or sits in a folder where keys and passwords live
// (~/.ssh, ~/.config, …) or Branch Space's own data. Each folder is checked again before each chat message, so one
// that was removed, or swapped for a link to somewhere refused, is left out. Kept per project in chat-read-folders.json
// in the project's own storage; changes count from the next chat message.
//
// Chat Claude can also ask for a folder with a ```read-folder block (see readFolderAsk and Chats.readFolderMessage):
// the chat shows a card, and "Allow for this project" adds it to this same list through the same checks.

export const READ_FOLDERS_FILE = 'chat-read-folders.json';
/** At most this many folders per project. */
export const MAX_READ_FOLDERS = 20;
/**
 * Folders under the home folder where keys, passwords, tokens and Claude's own settings live: none may be added,
 * nor anything inside one or holding one.
 */
export const SENSITIVE_IN_HOME = Object.freeze([
  '.ssh', '.gnupg', '.config', '.aws', '.azure', '.kube', '.docker', '.claude', '.password-store', '.local/share/keyrings',
  '.mozilla', 'Library/Keychains', 'Library/Application Support', '.branch-space',
]);

/** `~` or `~/…` with the home folder put in. */
const expandHome = (p, home) => (p === '~' ? home : p.startsWith('~/') || p.startsWith(`~${path.sep}`) ? path.join(home, p.slice(2)) : p);

/** `p` written with ~ for the home folder, for what the person reads. */
export function tildePath(p, home = os.homedir()) {
  return home && inside(p, home) ? (p === home ? '~' : `~/${path.relative(home, p)}`) : p;
}

/** The folders no entry may be, hold or sit in (links followed): see SENSITIVE_IN_HOME, Branch Space's folder and the project's data. */
export function sensitiveFolders({ home = os.homedir(), stateDir = STATE_DIR, dataDir = null } = {}) {
  const raw = [...SENSITIVE_IN_HOME.map((s) => path.join(home, s)), stateDir, dataDir].filter(Boolean);
  return [...new Set(raw.flatMap((p) => [path.resolve(p), realPath(p)]))];
}

/**
 * One folder as the list keeps it (its full path with links followed), or `problem`: why it can't be added, in words
 * for the person. `home`, `stateDir`, `dataDir`: see sensitiveFolders; `project`: the project folder, which chats read
 * anyway.
 */
export function checkReadFolder(raw, { home = os.homedir(), stateDir = STATE_DIR, dataDir = null, project = null } = {}) {
  const typed = typeof raw === 'string' ? raw.trim() : '';
  if (!typed) return { problem: 'Give the full path of a folder.' };
  if (typed.includes('\0')) return { problem: 'That is not a path.' };
  if (/^~[^/\\]/.test(typed)) return { problem: 'Write the path in full: ~ works only for your own home folder (~/…).' };
  const given = expandHome(typed, home);
  if (!path.isAbsolute(given)) return { problem: `Give the full path of the folder, starting with / or ~/ (not ${typed}).` };
  let real;
  try {
    real = fs.realpathSync(given);
  } catch (err) {
    return { problem: err?.code === 'EACCES' ? `${typed} can't be opened (no permission).` : `There is no folder at ${typed}.` };
  }
  let stat;
  try {
    stat = fs.statSync(real);
  } catch {
    return { problem: `${typed} can't be opened.` };
  }
  if (!stat.isDirectory()) return { problem: `${typed} is a file, not a folder.` };
  const shown = real === path.resolve(given) ? typed : `${typed} (a link to ${real})`;
  if (path.parse(real).root === real) return { problem: 'Not the whole computer (/): pick the folder Claude needs.' };
  const homeReal = realPath(home);
  if (real === homeReal) return { problem: 'Not your whole home folder: it holds keys and passwords. Pick the folder Claude needs inside it.' };
  if (inside(homeReal, real)) return { problem: `Not ${shown}: it holds your home folder, with its keys and passwords. Pick the folder Claude needs.` };
  for (const s of sensitiveFolders({ home, stateDir, dataDir })) {
    if (!inside(real, s) && !inside(s, real)) continue;
    const name = tildePath(s, inside(s, homeReal) ? homeReal : home);
    const how = real === s ? 'is' : inside(real, s) ? 'is inside' : 'holds';
    return { problem: `Not ${shown}: it ${how} ${name}, which may hold keys, passwords or Branch Space's own data.` };
  }
  if (project && inside(real, realPath(project))) return { problem: 'Chats read the project folder already.' };
  return { folder: real };
}

/** The saved list as it is in the file (full paths), each once, at most MAX_READ_FOLDERS. */
export function readReadFolders(dataDir) {
  if (!dataDir) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, READ_FOLDERS_FILE), 'utf8'));
    const list = Array.isArray(raw?.folders) ? raw.folders : [];
    return [...new Set(list.filter((f) => typeof f === 'string' && path.isAbsolute(f)))].slice(0, MAX_READ_FOLDERS);
  } catch {
    return [];
  }
}

/** Save the list; an empty one removes the file. Returns it as saved. */
export function saveReadFolders(dataDir, folders) {
  const list = [...new Set((folders ?? []).filter((f) => typeof f === 'string' && path.isAbsolute(f)))].slice(0, MAX_READ_FOLDERS);
  const file = path.join(dataDir, READ_FOLDERS_FILE);
  if (!list.length) fs.rmSync(file, { force: true });
  else {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ folders: list }, null, 2));
  }
  return list;
}

/** The saved list as Settings shows it: each folder with `problem` when it is no longer usable (and so left out of chats). */
export function readFolderRows(dataDir, opts = {}) {
  return readReadFolders(dataDir).map((folder) => {
    const { problem } = checkReadFolder(folder, { dataDir, ...opts });
    return problem ? { folder, problem } : { folder };
  });
}

/**
 * The folders the project's chats may read now: the saved ones that still pass the checks, with links followed again
 * (each becomes a --add-dir, see Chats.send). In the saved order, so the chat's instructions stay the same while the
 * list does.
 */
export function usableReadFolders(dataDir, opts = {}) {
  const out = [];
  for (const saved of readReadFolders(dataDir)) {
    const { folder } = checkReadFolder(saved, { dataDir, ...opts });
    if (folder && !out.includes(folder)) out.push(folder);
  }
  return out;
}

/**
 * Where a path as Claude or the person wrote it really is, for showing it: ~ expanded, made normal, and links followed
 * when it exists. A relative path or nonsense is given back as written (trimmed), since it names no one folder.
 */
export function resolvedFolder(raw, { home = os.homedir() } = {}) {
  const typed = typeof raw === 'string' ? raw.trim() : '';
  if (!typed || typed.includes('\0')) return typed;
  const given = expandHome(typed, home);
  if (!path.isAbsolute(given)) return typed;
  try {
    return fs.realpathSync(given);
  } catch {
    return path.resolve(given);
  }
}

/**
 * A folder Claude asked to read (a ```read-folder block in a chat reply, see Chats.readFolderMessage), checked against
 * the project's `list` as Settings checks one being added (checkReadFolder; `opts` as there): { folder: its full path
 * (resolvedFolder), status: 'asking' (it may be allowed), 'already' (chats may read it already: on the list or inside
 * a folder on it) or 'refused', with `problem`: why, in words for the person }.
 */
export function readFolderAsk(raw, list = [], opts = {}) {
  const folder = resolvedFolder(raw, opts);
  const { folder: real, problem } = checkReadFolder(raw, opts);
  if (problem) return { folder, status: 'refused', problem };
  const holder = list.find((f) => f === real || inside(real, f));
  if (holder) return { folder: real, status: 'already', ...(holder !== real ? { holder } : {}) };
  if (list.length >= MAX_READ_FOLDERS) return { folder: real, status: 'refused', problem: `The list is full (at most ${MAX_READ_FOLDERS} folders): remove one in Settings → Project first.` };
  return { folder: real, status: 'asking' };
}

/**
 * The list changed by one step: { add: a path as typed } or { remove: a saved path }. Throws an error in words for the
 * person when the folder can't be added (see checkReadFolder), is on the list already or inside a folder on it, or the
 * list is full.
 */
export function changeReadFolders(list, { add = null, remove = null } = {}, opts = {}) {
  if (typeof remove === 'string') return list.filter((f) => f !== remove);
  if (add == null) throw new Error('Nothing to change.');
  const { folder, problem } = checkReadFolder(add, opts);
  if (problem) throw new Error(problem);
  if (list.includes(folder)) throw new Error(`${tildePath(folder, opts.home)} is on the list already.`);
  const holder = list.find((f) => inside(folder, f));
  if (holder) throw new Error(`Chats can read it already: it is inside ${tildePath(holder, opts.home)}.`);
  if (list.length >= MAX_READ_FOLDERS) throw new Error(`At most ${MAX_READ_FOLDERS} folders: remove one first.`);
  return [...list, folder];
}
