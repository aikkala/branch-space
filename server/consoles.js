import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SKIP, DEFAULT_SKIP_DIRS } from './skipFolders.js';

// What jobs keep from the old consoles (real terminals per chat, removed when the shared Console of jobs came in): the
// pictures, web pages and other files a command made in its folder (shown on its card or Console tab, and served from
// there), and the note on a command saying where it runs (an ordinary terminal, the computer's screen, or a container).

/** The files a job shows below its output: pictures, and web pages (opened beside the Console). */
export const PICTURE_TYPES = {
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.svg': 'image', '.webp': 'image',
  '.html': 'page', '.htm': 'page',
};
// Folders never looked in for them: tools' own files, installed packages and caches. Each project can change this list
// (Settings → Project, see skipFolders.js); the scans below take the project's rule as `skip`. SKIP_DIRS is the default
// list as it is, for jobFiles.js, which always skips all of it (also every `target`).
export const SKIP_DIRS = new Set(DEFAULT_SKIP_DIRS);
export const MAX_PICTURES = 12;
const MAX_PICTURE_BYTES = 50 * 1024 * 1024;
/** How many files and folders, and how many folders deep, a run's folder is looked through at most. */
export const SCAN_ENTRIES = 20_000;
export const SCAN_DEPTH = 8;

// Every other file a job made (a CSV, a PDF, a log, a saved model…), listed under its output as "Other files", newest
// first and at most this many (then "and N more"), each to open or download. The page groups them by folder and shows
// the first few of a long list (see web/src/otherFiles.js), so the list itself can be fairly long. Some kinds get a
// quick look on the page: PDFs in the browser, and the start of tables and plain text.
export const MAX_OTHER_FILES = 100;
export const PREVIEW_TYPES = {
  '.pdf': 'pdf', '.csv': 'table', '.tsv': 'table',
  '.txt': 'text', '.log': 'text', '.json': 'text', '.md': 'text', '.yaml': 'text', '.yml': 'text',
};
/** Files bigger than this are only downloaded, never previewed (the page says so). */
export const MAX_PREVIEW_BYTES = 25 * 1024 * 1024;
// How much of a table or text file a preview shows: its start, at most this much.
const PREVIEW_READ = 64 * 1024;
const PREVIEW_LINES = 200;
const PREVIEW_ROWS = 50;
const PREVIEW_COLUMNS = 30;
const PREVIEW_CELL = 200;

/** How a file named `name` can be previewed: 'pdf', 'table', 'text', or null (only downloaded). */
export function previewKind(name) {
  return PREVIEW_TYPES[path.extname(String(name ?? '')).toLowerCase()] ?? null;
}

/**
 * Everything in `folder` made or changed since `since` (a time in ms), in one look: { pictures, others, othersMore,
 * stopped }. `pictures`: the pictures and web pages, newest first, at most `limit`: [{ path (inside the folder, with /),
 * kind ('image' or 'page'), mtime, size }]. `others`: every other file (and pictures too big to show), newest first, at
 * most `otherLimit`: [{ path, preview ('pdf', 'table', 'text' or null), tooBig (too big to preview), mtime, size }];
 * `othersMore`: how many more were left off that list. The folders `skip` (name, parent folder) says (the project's
 * list, see skipFolders.js: tools' folders, installed packages, caches) and links are left out. A very big folder is
 * looked at only partly: then `stopped` is { entries: it had more than `maxEntries` files and folders, depth: it went
 * deeper than `maxDepth`, maxEntries, maxDepth }, otherwise null.
 */
export function findMadeFiles(folder, since, { limit = MAX_PICTURES, otherLimit = MAX_OTHER_FILES, maxEntries = SCAN_ENTRIES, maxDepth = SCAN_DEPTH, skip = DEFAULT_SKIP } = {}) {
  const pictures = [];
  const others = [];
  if (!folder) return { pictures, others, othersMore: 0, stopped: null };
  let seen = 0;
  let tooMany = false;
  let tooDeep = false;
  const walk = (dir, depth) => {
    if (seen > maxEntries) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > maxEntries) {
        tooMany = true;
        return;
      }
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skip(e.name, dir)) continue;
        if (depth >= maxDepth) tooDeep = true;
        else walk(full, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (st.mtimeMs < since) continue;
      const rel = path.relative(folder, full).split(path.sep).join('/');
      const mtime = Math.round(st.mtimeMs);
      const kind = PICTURE_TYPES[path.extname(e.name).toLowerCase()];
      if (kind && st.size <= MAX_PICTURE_BYTES) pictures.push({ path: rel, kind, mtime, size: st.size });
      else {
        const preview = previewKind(e.name);
        // (`exec`: it can be run, so the page never offers to open it, only to show it in its folder.)
        others.push({ path: rel, preview, ...(preview && st.size > MAX_PREVIEW_BYTES ? { tooBig: true } : {}), ...(isExecutable(st) ? { exec: true } : {}), mtime, size: st.size });
      }
    }
  };
  walk(folder, 0);
  const newest = (a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path);
  pictures.sort(newest);
  others.sort(newest);
  return {
    pictures: pictures.slice(0, limit),
    others: others.slice(0, otherLimit),
    othersMore: Math.max(0, others.length - otherLimit),
    stopped: tooMany || tooDeep ? { entries: tooMany, depth: tooDeep, maxEntries, maxDepth } : null,
  };
}

/**
 * The pictures and web pages in `folder` made or changed since `since` (a time in ms), newest first, at most `limit`:
 * [{ path (inside the folder, with /), kind ('image' or 'page'), mtime, size }] (see findMadeFiles).
 */
export function findPictures(folder, since, opts = {}) {
  return findMadeFiles(folder, since, { ...opts, otherLimit: 0 }).pictures;
}

// ---- pictures a command saved outside its folder ------------------------------------------------------------------
// Analysis tools often save their figures next to the data they read, which tends to live in the project's main folder
// (or anywhere on the computer), not in the branch's copy the command ran in. Such pictures are looked for in what the
// command and its output name (a picture itself, a folder, or the folder of a file they name) and in the project's main
// folder, and shown on the command's card apart from its own files.
const NAMED_DIR_DEPTH = 2; // how deep a folder the command or its output names is looked in
const PROJECT_SCAN_ENTRIES = 20_000;
const NAMED_SCAN_ENTRIES = 5_000;
const MAX_NAMED = 400; // paths taken from the command and its output, at most
const MAX_NAMED_DIRS = 30; // folders looked in because they were named, at most

/** The paths `text` (a command or its output) names: absolute ones, `~/…` and `../…`, quoted or not. */
export function namedPaths(text) {
  const out = new Set();
  const s = String(text ?? '');
  const add = (p) => {
    // (What follows a path in a sentence: a full stop, a comma, a closing bracket or quote, a colon and a line number.)
    const clean = p.replace(/^file:\/\//, '').replace(/(:\d+)+$/, '').replace(/[.,;:!?)\]}>'"`]+$/, '');
    if (clean.length > 1 && out.size < MAX_NAMED) out.add(clean);
  };
  for (const m of s.matchAll(/(['"`])((?:file:\/\/)?(?:~|\.\.)?\/[^'"`\n]*?)\1/g)) add(m[2]);
  for (const m of s.matchAll(/(?:^|[\s=('"`[{<,])((?:file:\/\/)?(?:~|\.\.)?\/[^\s'"`<>|*?]+)/g)) add(m[1]);
  return [...out];
}

/** Whether `dir` is too general a folder to look through for one command's pictures (the computer's root, home or /tmp). */
function tooGeneral(dir, home) {
  const d = path.resolve(dir);
  if (d === path.resolve(home) || ['/tmp', '/var/tmp', os.tmpdir()].some((t) => path.resolve(t) === d)) return true;
  return d.split(path.sep).filter(Boolean).length < 2; // (/, /home, /usr, /data…)
}

/** Whether `full` is `dir` itself or inside it. */
function within(full, dir) {
  if (!dir) return false;
  const r = path.relative(path.resolve(dir), path.resolve(full));
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}

/**
 * The pictures a command made or changed since `since` (a time in ms) outside its own `folder`: those it or its output
 * names (`texts`: the command and its output), those in the folders they name (or in the folder of a file they name), and
 * those anywhere in the project's main folder (`projectFolder`, unless that is where the command ran). Newest first, at
 * most `limit`: { pictures: [{ path (full, links resolved), kind 'image', mtime, size }], more: how many were left off }.
 * Never looks in the folders `skip` (name, parent folder) says (the project's list, see skipFolders.js: tools' folders,
 * installed packages, caches), very general folders (the computer's root, the home folder, /tmp) or very big ones.
 */
export function findOutsidePictures({ folder, projectFolder = null, texts = [], since, limit = MAX_PICTURES, home = os.homedir(), skip: skipDir = DEFAULT_SKIP } = {}) {
  const found = new Map(); // real path -> picture
  const skip = (full) => (folder && within(full, folder));
  const consider = (full, st = null) => {
    if (PICTURE_TYPES[path.extname(full).toLowerCase()] !== 'image') return;
    try {
      st ??= fs.statSync(full);
      if (!st.isFile() || st.mtimeMs < since || st.size > MAX_PICTURE_BYTES) return;
      const real = fs.realpathSync(full);
      if (skip(full) || skip(real) || found.has(real)) return;
      found.set(real, { path: real, kind: 'image', mtime: Math.round(st.mtimeMs), size: st.size });
    } catch {
      /* gone, or not to be read */
    }
  };
  // (Only pictures are looked at closely: a folder's other files cost nothing but their names.)
  const walk = (dir, depth, budget) => {
    let seen = 0;
    const step = (d, level) => {
      if (level > depth || seen > budget) return;
      let entries;
      try {
        entries = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (++seen > budget) return;
        const full = path.join(d, e.name);
        if (e.isDirectory()) {
          if (!skipDir(e.name, d) && !skip(full)) step(full, level + 1);
        } else if (e.isFile()) consider(full);
      }
    };
    step(dir, 0);
  };
  const base = folder ? path.resolve(folder) : process.cwd();
  const dirs = new Map(); // folder -> how deep to look in it
  for (const p of texts.flatMap((t) => namedPaths(t))) {
    const full = p.startsWith('~/') ? path.join(home, p.slice(2)) : path.resolve(base, p);
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) dirs.set(full, Math.max(dirs.get(full) ?? 0, NAMED_DIR_DEPTH));
    else if (st.isFile()) {
      consider(full, st);
      const dir = path.dirname(full);
      if (!dirs.has(dir)) dirs.set(dir, 0);
    }
  }
  let looked = 0;
  for (const [dir, depth] of dirs) {
    if (skip(dir) || tooGeneral(dir, home)) continue;
    if (++looked > MAX_NAMED_DIRS) break;
    walk(dir, depth, NAMED_SCAN_ENTRIES);
  }
  if (projectFolder && !(folder && within(projectFolder, folder))) walk(path.resolve(projectFolder), SCAN_DEPTH, PROJECT_SCAN_ENTRIES);
  const all = [...found.values()].sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path));
  return { pictures: all.slice(0, limit), more: Math.max(0, all.length - limit) };
}

/**
 * Picture number `n` of those job `c` saved outside its folder (see findOutsidePictures), as a full path, or null when
 * there is no such picture or the file there is no longer a picture (only what the job's record lists is ever served).
 */
export function outsideFile(c, n) {
  const p = /^\d+$/.test(String(n)) ? (c?.outsidePictures ?? [])[Number(n)] : null;
  if (!p?.path || PICTURE_TYPES[path.extname(p.path).toLowerCase()] !== 'image') return null;
  try {
    const real = fs.realpathSync(p.path);
    if (real !== p.path || !fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

/**
 * The file `rel` of job `c` to show on the page, as a full path, or null when it may not be shown: it must be
 * inside the job's folder and be one of its pictures or pages, one of the other files on its list (`otherFiles`), or
 * sit in the folder of one of its pages (what a page loads next to itself, such as its scripts and pictures).
 */
export function consoleFile(c, rel) {
  const own = ownPath(c, rel);
  if (!own) return null;
  const root = path.resolve(c.folder);
  const full = path.resolve(root, rel);
  const listed = (c.pictures ?? []).some((p) => p.path === own) || (c.otherFiles ?? []).some((p) => p.path === own);
  const nextToPage = (c.pictures ?? []).some((p) => {
    if (p.kind !== 'page') return false;
    const dir = path.posix.dirname(p.path);
    return dir === '.' ? true : own.startsWith(`${dir}/`);
  });
  if (!listed && !nextToPage) return null;
  try {
    const st = fs.statSync(full);
    if (!st.isFile()) return null;
    // (Not through a link to somewhere outside the folder.)
    const real = fs.realpathSync(full);
    const realRoot = fs.realpathSync(root);
    const rr = path.relative(realRoot, real);
    if (rr.startsWith('..') || path.isAbsolute(rr)) return null;
    return real;
  } catch {
    return null;
  }
}

/** `rel` as a path inside job `c`'s folder (with /), or null when it is not inside it. */
function ownPath(c, rel) {
  if (!c?.folder || typeof rel !== 'string' || !rel || rel.includes('\0')) return null;
  const root = path.resolve(c.folder);
  const inside = path.relative(root, path.resolve(root, rel));
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null;
  return inside.split(path.sep).join('/');
}

/**
 * Whether `rel` is one of the other files on job `c`'s "Other files" list (not one of its pictures or pages). Only says
 * which list it is on: consoleFile still decides whether it may be served.
 */
export function isOtherFile(c, rel) {
  const own = ownPath(c, rel);
  return !!own && (c.otherFiles ?? []).some((p) => p.path === own) && !(c.pictures ?? []).some((p) => p.path === own);
}

/**
 * The folders job `c`'s "Other files" files are in (inside its folder, with /), each with the folders above it up to the
 * job's folder (not that folder itself): what "Open folder" may open.
 */
export function madeFolders(c) {
  const out = new Set();
  for (const f of c?.otherFiles ?? []) {
    const own = ownPath(c, f?.path);
    if (!own) continue;
    for (let dir = path.posix.dirname(own); dir !== '.' && dir !== '/'; dir = path.posix.dirname(dir)) out.add(dir);
  }
  return out;
}

/**
 * Folder `rel` of job `c`, to open on the computer ("Open folder" on the "Other files" list), as a full path, or null
 * when it may not be opened: it must be one of the folders its listed files are in (see madeFolders), still a folder,
 * and inside the job's folder (also not through a link). The path returned is the server's own, never `rel` as given.
 */
export function madeFolder(c, rel) {
  if (typeof rel !== 'string' || path.isAbsolute(rel)) return null;
  const own = ownPath(c, rel);
  if (!own) return null;
  const folders = madeFolders(c);
  if (!folders.has(own)) return null;
  try {
    const root = fs.realpathSync(path.resolve(c.folder));
    const real = fs.realpathSync(path.resolve(c.folder, own));
    const rr = path.relative(root, real);
    if (!rr || rr.startsWith('..') || path.isAbsolute(rr)) return null;
    if (!fs.statSync(real).isDirectory()) return null;
    return real;
  } catch {
    return null;
  }
}

/**
 * File `rel` of job `c` ("Open in folder" on its "Other files" list, and on its pictures), as a full path, or null: one of the other files on
 * its list or one of its pictures (a path inside its folder, as listed), still a file there (see consoleFile).
 */
export function madeFile(c, rel) {
  if (typeof rel !== 'string' || path.isAbsolute(rel)) return null;
  const own = ownPath(c, rel);
  if (!own || !((c.otherFiles ?? []).some((p) => p.path === own) || (c.pictures ?? []).some((p) => p.kind === 'image' && p.path === own))) return null;
  return consoleFile(c, rel);
}

// Whether a path is there, remembered for a moment so a chat with many runs, sent again on every change, doesn't look
// at each file every time (see withRemoved).
const THERE_FOR_MS = 2000;
const there = new Map();
function exists(full, now) {
  const seen = there.get(full);
  if (seen && now - seen.at < THERE_FOR_MS) return seen.yes;
  if (there.size > 5000) there.clear();
  const yes = fs.existsSync(full);
  there.set(full, { at: now, yes });
  return yes;
}

/**
 * The lists of files run `r` made, as the page gets them, with each file that is no longer there marked `removed: true`
 * (kept on the list, so the page can say it went; most likely removed with its branch's copy by Tidy up or a deleted
 * branch): `pictures` (pictures and pages) and `otherFiles` inside its folder (`folder`, or the one in `madeIn`), and
 * `outsidePictures` (full paths). Looked at when asked for, never watched. Only the lists `r` has are returned; one
 * without a known folder keeps its own files as they are. `now`: for tests.
 */
export function withRemoved(r, { folder = r?.folder ?? r?.madeIn?.folder ?? null, now = Date.now() } = {}) {
  const out = {};
  if (!r) return out;
  const root = folder ? path.resolve(folder) : null;
  const rootThere = root ? exists(root, now) : false;
  const mark = (list, full) => list.map((p) => {
    const { removed, ...rest } = p ?? {};
    const at = p?.path ? full(p.path) : null;
    return at && !exists(at, now) ? { ...rest, removed: true } : rest;
  });
  const inside = (rel) => (rootThere ? path.resolve(root, rel) : root ? root : null);
  for (const key of ['pictures', 'otherFiles']) {
    if (Array.isArray(r[key])) out[key] = root ? mark(r[key], inside) : r[key];
  }
  if (Array.isArray(r.outsidePictures)) out.outsidePictures = mark(r.outsidePictures, (p) => (path.isAbsolute(p) ? p : null));
  return out;
}

/** Whether a file (its `fs.Stats`) can be run: an execute bit is set (never the case on Windows). */
export function isExecutable(st) {
  return process.platform !== 'win32' && (st.mode & 0o111) !== 0;
}

/** One line of a CSV or TSV file as its cells (quoted cells kept whole; a quote inside one is written twice). */
function splitRow(line, sep) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      cells.push(cell);
      cell = '';
    } else cell += ch;
  }
  cells.push(cell);
  return cells;
}

/**
 * A quick look at file `full` (already checked with consoleFile) for the page: { kind, size, … }. 'table': its first
 * rows as cells (`rows`); 'text': its first lines (`text`); `cut` when there is more than shown. `tooBig` (with
 * `limit`) when it is bigger than previews go, `binary` when it isn't plain text after all, and kind 'pdf' or null
 * for files the browser opens itself or that are only downloaded.
 */
export function previewFile(full, { maxBytes = MAX_PREVIEW_BYTES } = {}) {
  const kind = previewKind(full);
  const size = fs.statSync(full).size;
  if (kind && size > maxBytes) return { kind, size, tooBig: true, limit: maxBytes };
  if (kind !== 'table' && kind !== 'text') return { kind, size };
  const want = Math.min(size, PREVIEW_READ);
  const buf = Buffer.alloc(want);
  const fd = fs.openSync(full, 'r');
  try {
    fs.readSync(fd, buf, 0, want, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (buf.includes(0)) return { kind, size, binary: true };
  let text = buf.toString('utf8');
  let cut = size > want;
  // (A line cut off at the end of what was read is left out, unless it is the only one, and so is a character cut in half.)
  if (cut) {
    const nl = text.lastIndexOf('\n');
    text = nl > 0 ? text.slice(0, nl) : text.replace(/\uFFFD+$/, '');
  }
  let lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (!cut && lines.length && lines.at(-1) === '') lines.pop();
  if (kind === 'table') {
    if (lines.length > PREVIEW_ROWS + 1) {
      lines = lines.slice(0, PREVIEW_ROWS + 1);
      cut = true;
    }
    const sep = path.extname(full).toLowerCase() === '.tsv' ? '\t' : ',';
    const rows = lines.map((l) => {
      const cells = splitRow(l, sep);
      if (cells.length > PREVIEW_COLUMNS) cut = true;
      return cells.slice(0, PREVIEW_COLUMNS).map((c) => (c.length > PREVIEW_CELL ? `${c.slice(0, PREVIEW_CELL)}…` : c));
    });
    return { kind, size, rows, cut };
  }
  if (lines.length > PREVIEW_LINES) {
    lines = lines.slice(0, PREVIEW_LINES);
    cut = true;
  }
  return { kind, size, text: lines.join('\n'), cut };
}

// ---- where a command runs: a note on each command -----------------------------------------------------------------
// Terminal (the default): commands run normally in the branch's folder. Desktop: a command uses the computer's screen
// (it opens a window, a browser or a plot), so the person should look at their screen; the chat's card only says so.
// Container: the command runs inside a container, not directly on the computer. These are hints on a command's card;
// they change nothing about how a command runs.
export const CONSOLE_TYPES = ['terminal', 'desktop', 'container'];

/** `x` as a command's type ('terminal', 'desktop' or 'container'), or null for anything else. */
export function asType(x) {
  const s = String(x ?? '').trim().toLowerCase();
  return CONSOLE_TYPES.includes(s) ? s : null;
}

// Programs that open a window (or a browser) on the person's screen.
const DESKTOP_PROGRAMS = new Set([
  'xdg-open', 'gnome-open', 'firefox', 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'brave-browser', 'microsoft-edge',
  'code', 'gedit', 'kate', 'gnome-terminal', 'xterm', 'konsole', 'nautilus', 'dolphin', 'thunar', 'eog', 'evince', 'okular', 'vlc', 'mpv', 'feh',
  'display', 'gimp', 'inkscape', 'blender', 'libreoffice', 'soffice', 'zenity', 'notify-send', 'scrot', 'flameshot', 'wmctrl', 'xdotool',
  'glxgears', 'xeyes', 'xclock', 'electron',
]);
// Programs that put a command inside a container, and the words after them that do it (`docker compose run` too).
const CONTAINER_PROGRAMS = {
  docker: ['run', 'exec'], podman: ['run', 'exec'], nerdctl: ['run', 'exec'], 'docker-compose': ['run', 'exec'], 'podman-compose': ['run', 'exec'],
  devcontainer: ['exec'], apptainer: ['exec', 'run', 'shell'], singularity: ['exec', 'run', 'shell'], distrobox: ['enter'],
};
// Words in front of the real program that don't change what it does.
const WRAPPERS = new Set(['sudo', 'nohup', 'time', 'env', 'exec', 'command', 'setsid', 'nice', 'stdbuf', 'timeout']);

/** The words of one part of a command (quotes and the lot kept simple: this only guesses). */
function wordsOf(part) {
  return part.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
}

/**
 * Where a command seems to run, judging by the command alone: 'container' (it starts a program inside a container),
 * 'desktop' (it starts a program that opens a window or a browser on the person's screen, or needs a display), or
 * null when it looks like an ordinary command. A guess, never a promise: the person and Claude can say otherwise.
 */
export function consoleTypeOf(command) {
  let desktop = false;
  for (const part of String(command ?? '').split(/&&|\|\||[;|&\n]/)) {
    let words = wordsOf(part.trim());
    let display = false;
    // (Leading `VAR=value` words and wrappers such as sudo or nohup.)
    while (words.length) {
      const w = words[0];
      const set = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(w);
      if (set) {
        if (set[1] === 'DISPLAY' && set[2].replace(/["']/g, '')) display = true;
        words.shift();
      } else if (WRAPPERS.has(w.replace(/^.*\//, ''))) {
        words.shift();
        while (words.length && /^-/.test(words[0])) {
          const option = words.shift();
          if (['-u', '-g'].includes(option)) words.shift(); // (sudo -u someone: the name is not the program)
        }
      } else break;
    }
    if (!words.length) continue;
    const program = words[0].replace(/^["']|["']$/g, '').replace(/^.*\//, '');
    const rest = words.slice(1).map((x) => x.replace(/^["']|["']$/g, ''));
    const verbs = CONTAINER_PROGRAMS[program];
    const args = rest.filter((x) => !x.startsWith('-'));
    if (verbs && (args[0] === 'compose' ? ['run', 'exec'].includes(args[1]) : verbs.includes(args[0]))) return 'container';
    // (`npx electron` and the like: the program after the launcher.)
    const tool = ['npx', 'pnpx', 'bunx', 'yarn', 'pnpm'].includes(program) ? args[0] ?? '' : program;
    const after = ['npx', 'pnpx', 'bunx', 'yarn', 'pnpm'].includes(program) ? args.slice(1) : args;
    if (display || DESKTOP_PROGRAMS.has(tool)) desktop = true;
    else if (rest.some((x) => ['--headed', '--gui', '--no-headless', '--open', '--open=true'].includes(x))) desktop = true;
    else if (/^(cypress|playwright)$/.test(tool) && /^(open|codegen)$/.test(after[0] ?? '')) desktop = true;
    else if (tool === 'jupyter' && /^(notebook|lab|nbclassic)$/.test(after[0] ?? '') && !rest.includes('--no-browser')) desktop = true;
    else if (/^python[\d.]*$/.test(program) && rest[0] === '-m' && rest[1] === 'webbrowser') desktop = true;
  }
  return desktop ? 'desktop' : null;
}
