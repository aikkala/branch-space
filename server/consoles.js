import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_OUTPUT, addOutput, commandEnv, startCommand } from './chatRuns.js';
import { MAX_PTYS, PtySession, keepEnd, ptyEnv, ptyUnavailable, userShell } from './pty.js';
import { RAW_MAX, TerminalShell, plainText } from './shell.js';
import { blankSecrets } from './secrets.js';

// Consoles: each chat has its own (shown in a panel inside the chat window), showing everything run from that chat in
// order: the commands the person approved there (and those set up there to run by itself later), with their live
// output, the commands the person typed into them, and notes such as "work from another branch was added here". A chat
// may have several consoles ("+ New console"), each with a name the person can change (for example "server" or
// "tests"). Claude's own steps while building a branch belong to no chat: the branch panel shows them (see
// server/console.js). The safety checks (merging while something runs, a branch's folder in use, the app's update
// waiting, `wait: command`) look at every chat's consoles on a branch, not only the one on show.
//
// Two layers are kept here:
// - Runs (`items`): one approved command each, which belongs to no chat: closing a chat, or starting a new one, leaves
//   it running. Each remembers the chat and branch that started it, so the page can go back there. A run keeps the
//   command's output, the pictures and web pages it made or changed in its folder while it ran, and, when sudo asks
//   for the person's password, shows a password box (see askpass.js): the password goes only to sudo and is never kept.
// - Consoles (`terms`): the views the runs show in, each belonging to a branch and a chat (`chat`: the chat's id; null
//   for one no chat has taken yet, such as those from before consoles were per chat, which the branch's chat then
//   adopts). A command goes to the chat's console the person is looking at (or the one Claude named), unless something
//   still runs there: then to a free console of the same chat, or a new one (see pickTerminal). A console whose branch
//   was merged and closed says so and stays until it is tidied away.
//
// The person can also type commands of their own into a console, as in a terminal (runOwn): each runs in the
// branch's folder like the approved ones, but as the person's own, in a shell of theirs that remembers between their
// commands which folder they moved to and the settings they made (cd, export, activating an environment). Claude's
// commands never go into it. Claude is told about the person's commands in the consoles where "Let Claude see what I
// run here" is on (`share`: on by default for a new console, and the person can switch it off; see ownFor), and
// only of those started while it was on (see setShare), with obvious secrets blanked out of its copy (see secrets.js).
//
// Real terminals (`terminals` on, where the computer has them: see pty.js and shell.js): each console is then the
// person's own shell in a real terminal, shown on the page with xterm.js, shared by the person and Claude. The person
// types straight into it (interactive programs, Ctrl+C, Tab, history, vim, sudo's password); Claude's approved commands
// are typed into it by Branch Space, but only while nothing runs there and the person hasn't started a command line of
// their own (pickTerminal then picks a free console of the chat, or opens one). The shell's markers (shell.js) say where
// each command starts and ends and how it went, so each one still becomes a run here: Claude's get their output and
// exit code, the person's own are told to Claude where they let it see (ownFor), and a busy console is known. Pictures
// a command makes go to the chat; web pages it makes show as links in the terminal. The terminal goes on while the
// page is closed, until the person types exit (the next command opens a new one there).
//
// Without real terminals (Windows, no Python 3, or `terminals` off), a console shows the runs as before: commands typed
// into its input line run one by one in the person's own shell (runOwn), and a full terminal can be opened beside it
// for programs that need one (openFull), which Claude never sees.

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'askpass.js');

/** The files a console shows below its output: pictures, and web pages (shown inside the console). */
export const PICTURE_TYPES = {
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.svg': 'image', '.webp': 'image',
  '.html': 'page', '.htm': 'page',
};
// Folders never looked in for them: tools' own files, installed packages and caches.
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.pixi', '.tox', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.cache', '.next', '.idea', '.gradle', 'target']);
export const MAX_PICTURES = 12;
const MAX_PICTURE_BYTES = 50 * 1024 * 1024;
const SCAN_ENTRIES = 20_000;
const SCAN_DEPTH = 8;
// How many finished consoles are kept, and for how long.
export const MAX_KEPT = 40;
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
// How much of the output the list of consoles (and the page's first look) gets; a console's own view has it all.
export const TAIL = 2000;
/** The name of a branch's first console, and the longest name a console may have. */
export const FIRST_NAME = 'Console';
export const MAX_NAME = 40;
/** Notes kept per console (the oldest go first), consoles a chat may have, and consoles of closed branches kept. */
export const MAX_NOTES = 30;
export const MAX_PER_CHAT = 8;
/** (The same, under its older name: consoles were per branch before they were per chat.) */
export const MAX_PER_BRANCH = MAX_PER_CHAT;
export const MAX_GONE = 30;
/** The longest command the person may type, and the most typed at once to a running program. */
export const MAX_OWN_COMMAND = 8000;
export const MAX_TYPED = 10_000;
/** How many of the person's latest commands in a console Claude is told about (when they let it), and how much of each output. */
export const SHARED_RUNS = 5;
export const SHARED_OUTPUT = 2500;
/** What is shown in a command's output for something typed to it hidden (a password): never what was typed, nor how long it was. */
export const HIDDEN_TYPED = '••••••';

// The shell the person's own commands run in (see runOwn): it runs the command as typed, then, however it ended,
// notes the folder it ended in and its settings (exported variables), so the next command starts from there as in a
// terminal. The command comes in a variable rather than inside this text, so nothing typed can change the wrapper.
export const OWN_SHELL = `__bs_state=$BRANCH_SPACE_STATE
__bs_cmd=$BRANCH_SPACE_COMMAND
unset BRANCH_SPACE_STATE BRANCH_SPACE_COMMAND
trap '{ builtin printf "%s\\0" "$PWD"; env -0; } > "$__bs_state.part" 2>/dev/null && command mv -f "$__bs_state.part" "$__bs_state" 2>/dev/null' EXIT
eval "$__bs_cmd"
`;
// Settings the shell sets by itself, or that Branch Space gives every command afresh: never remembered.
const SHELL_OWN_VARS = new Set(['PWD', 'OLDPWD', 'SHLVL', '_', 'SUDO_ASKPASS', 'PYTHONUNBUFFERED', 'FORCE_COLOR', 'NO_COLOR', 'TERM']);
const MAX_SHELL_VARS = 300;
const MAX_SHELL_VALUE = 32 * 1024;

// The `sudo` a console's command finds first: it runs the real one (the next `sudo` on the PATH) with -A, so that sudo
// asks Branch Space's helper for the password (SUDO_ASKPASS) instead of failing for want of a terminal.
const SUDO_SCRIPT = `#!/bin/sh
own=$(dirname "$0")
IFS=:
for d in $PATH; do
  [ "$d" = "$own" ] && continue
  [ -n "$d" ] && [ -x "$d/sudo" ] && { unset IFS; exec "$d/sudo" -A "$@"; }
done
echo "sudo: command not found" >&2
exit 127
`;

/** The console types shown as a real terminal where real terminals are on (every type for now; see usesShell). */
export const SHELL_TYPES = new Set(['terminal', 'desktop', 'container']);
/** The size a console's terminal starts at when a command opens it before any page shows it. */
const SHELL_COLS = 120;
const SHELL_ROWS = 32;
/** The last line of a command's output when it asks for a password in the terminal (sudo, ssh, su). */
const ASKS_PASSWORD = /(\[sudo\][^\n]*|[Pp]assword[^\n]{0,60}|[Pp]assphrase[^\n]{0,60}):\s*$/;
/** How many of the person's own commands typed into a real terminal are kept per console (Claude gets the latest few). */
export const MAX_OWN_KEPT = 12;

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
/** The key of the consoles of one chat on one branch (null: those no chat has taken yet). */
const groupKey = (branch, chat) => `${branch}\n${chat ?? ''}`;
const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** A folder's inode (to tell a folder made afresh at the same place), or null. */
function inodeOf(folder) {
  try {
    return fs.statSync(folder).ino;
  } catch {
    return null;
  }
}

/**
 * What is typed into a console's real terminal for Claude's command `command`: a command of several lines grouped in
 * braces (so the shell runs it as one), after `cd` into `cdTo` when the terminal's shell is elsewhere (the person moved,
 * or the branch's copy was made afresh), so it runs in the branch's folder as an approved command always has.
 */
export function commandToType(command, cdTo = null) {
  let text = String(command ?? '').replace(/\r\n?/g, '\n').trim();
  if (text.includes('\n')) text = `{\n${text}\n}`;
  return cdTo ? `cd -- ${shellQuote(cdTo)} && ${text}` : text;
}

/** Whether Claude's command must move a real terminal's shell into `folder` first (see commandToType). */
function needsCd(shell, folder) {
  if (!folder) return false;
  if (realOr(shell.cwd ?? '') !== realOr(folder)) return true;
  const ino = inodeOf(folder);
  return ino != null && shell.cwdIno != null && ino !== shell.cwdIno;
}

/** Resolves once a real terminal's shell is back at its prompt (at most `ms`), or at once when it's busy or typed in. */
function waitFree(shell, ms) {
  if (shell.free || shell.exited || shell.current || shell.typing) return Promise.resolve(shell.free);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      shell.off('free', done);
      shell.off('exit', done);
      resolve(shell.free);
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    shell.on('free', done);
    shell.on('exit', done);
  });
}

/**
 * The lines a real terminal shows under a command that made pictures or web pages (`c.pictures`), after its output
 * (`raw`): each a link (OSC 8, `bs-file:<run id>/<path>`) the page opens beside the console (a web page) or that is
 * shown in the chat (a picture).
 */
export function madeLines(c, raw = '') {
  const made = c?.pictures ?? [];
  if (!made.length) return '';
  const safe = (s) => String(s).replace(/[\x00-\x1f\x7f]/g, '');
  const lines = made.slice(0, 6).map((p) => {
    const uri = `bs-file:${encodeURIComponent(c.id)}/${p.path.split('/').map(encodeURIComponent).join('/')}`;
    const what = p.kind === 'page' ? 'web page' : 'picture';
    const where = p.kind === 'page' ? 'click to open it' : 'shown in the chat';
    return `\x1b[2m↳ made a ${what}: \x1b[22m\x1b]8;;${uri}\x07\x1b[4m${safe(p.path)}\x1b[24m\x1b]8;;\x07\x1b[2m (${where})\x1b[0m`;
  });
  if (made.length > 6) lines.push(`\x1b[2m↳ and ${made.length - 6} more\x1b[0m`);
  return `${raw && !/\n$/.test(raw) ? '\r\n' : ''}${lines.join('\r\n')}\r\n`;
}

/**
 * The pictures and web pages in `folder` made or changed since `since` (a time in ms), newest first, at most `limit`:
 * [{ path (inside the folder, with /), kind ('image' or 'page'), mtime, size }]. Tools' folders (.git, node_modules,
 * virtual environments, caches) and links are left out; very big folders are looked at only partly.
 */
export function findPictures(folder, since, { limit = MAX_PICTURES, maxEntries = SCAN_ENTRIES, maxDepth = SCAN_DEPTH } = {}) {
  const found = [];
  if (!folder) return found;
  let seen = 0;
  const walk = (dir, depth) => {
    if (depth > maxDepth || seen > maxEntries) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > maxEntries) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(full, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      const kind = PICTURE_TYPES[path.extname(e.name).toLowerCase()];
      if (!kind) continue;
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (st.mtimeMs < since || st.size > MAX_PICTURE_BYTES) continue;
      found.push({ path: path.relative(folder, full).split(path.sep).join('/'), kind, mtime: Math.round(st.mtimeMs), size: st.size });
    }
  };
  walk(folder, 0);
  return found.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path)).slice(0, limit);
}

/** The same pictures (path, time and size) both times? */
const samePictures = (a = [], b = []) => a.length === b.length && a.every((p, i) => p.path === b[i].path && p.mtime === b[i].mtime && p.size === b[i].size);

/**
 * The file `rel` of console `c` to show on the page, as a full path, or null when it may not be shown: it must be
 * inside the console's folder and be one of its pictures or pages, or sit in the folder of one of its pages (what a
 * page loads next to itself, such as its scripts and pictures).
 */
export function consoleFile(c, rel) {
  if (!c?.folder || typeof rel !== 'string' || !rel || rel.includes('\0')) return null;
  const root = path.resolve(c.folder);
  const full = path.resolve(root, rel);
  const inside = path.relative(root, full);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null;
  const own = inside.split(path.sep).join('/');
  const listed = (c.pictures ?? []).some((p) => p.path === own);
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

// ---- the type of a console: where its commands run -------------------------------------------------------------
// Terminal (the default): commands run normally in the branch's folder. Desktop: a command uses the computer's screen
// (it opens a window, a browser or a plot), so the person should look at their screen; the console doesn't show the
// picture, it only says so. Container: the commands run inside a container, not directly on the computer. These are
// labels and hints; they change nothing about how a command runs.
export const CONSOLE_TYPES = ['terminal', 'desktop', 'container'];

/** `x` as a console type ('terminal', 'desktop' or 'container'), or null for anything else. */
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

// ---- the person's own shell: what it remembers between their commands --------------------------------------------

/** `value` (a PATH-like list) with the helper's folder taken out (it is put back first for every command anyway). */
function withoutDir(value, dir) {
  if (!dir || typeof value !== 'string') return value;
  return value.split(path.delimiter).filter((d) => d !== dir).join(path.delimiter);
}

/**
 * What the person's shell changed, given the settings it started with (`before`) and those it ended with (`after`,
 * both { NAME: value }): { set: { NAME: value }, unset: [NAME] }. The shell's own settings and Branch Space's are left
 * out, and so is the folder of sudo's helper in PATH (`helperBin`); far too many or too long settings are not kept.
 */
export function shellChanges(before = {}, after = {}, { helperBin = null } = {}) {
  const keep = (k) => !SHELL_OWN_VARS.has(k) && !k.startsWith('BRANCH_SPACE_');
  const set = {};
  const unset = [];
  let n = 0;
  for (const [k, v] of Object.entries(after)) {
    if (!keep(k) || typeof v !== 'string' || v.length > MAX_SHELL_VALUE) continue;
    const was = k === 'PATH' ? withoutDir(before[k], helperBin) : before[k];
    const now = k === 'PATH' ? withoutDir(v, helperBin) : v;
    if (was === now) continue;
    if (++n > MAX_SHELL_VARS) break;
    set[k] = now;
  }
  for (const k of Object.keys(before)) if (keep(k) && !(k in after)) unset.push(k);
  return { set, unset };
}

/** What the person's shell wrote as it ended (see OWN_SHELL): { cwd, env }, or null when it couldn't be read. */
export function readShellState(text) {
  const parts = String(text ?? '').split('\0');
  const cwd = parts.shift();
  if (!cwd || !path.isAbsolute(cwd) || !parts.length) return null;
  const env = {};
  for (const p of parts) {
    const eq = p.indexOf('=');
    if (eq > 0) env[p.slice(0, eq)] = p.slice(eq + 1);
  }
  return { cwd, env };
}

const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/**
 * Where the person's shell is, remembered so it holds when the branch's folder moves: { rel } inside `folder` (''
 * for the folder itself), else { abs }.
 */
export function shellPlace(folder, cwd) {
  if (!cwd) return { rel: '' };
  if (folder) {
    const rel = path.relative(realOr(folder), realOr(cwd));
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return { rel: rel.split(path.sep).join('/') };
  }
  return { abs: cwd };
}

/** The folder the person's next command starts in: where their shell was (`place`), else the branch's folder. */
export function shellFolder(folder, place) {
  const there = place?.abs ?? (place?.rel ? path.join(folder ?? '', place.rel) : null);
  if (there) {
    try {
      if (fs.statSync(there).isDirectory()) return there;
    } catch {
      /* gone since: start in the branch's folder */
    }
  }
  return folder;
}

/** Where the person's shell is, as their input line shows it: '' in the branch's folder, a folder inside it, or a full path. */
export function shellWhere(place) {
  if (!place) return '';
  if (place.abs) {
    const home = os.homedir();
    return home && (place.abs === home || place.abs.startsWith(`${home}/`)) ? `~${place.abs.slice(home.length)}` : place.abs;
  }
  return place.rel ?? '';
}

/** A console's name as the person (or Claude) wrote it, made safe: one short line, or '' when nothing is left. */
export function cleanName(name) {
  return String(name ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
}

/** Two console names that are the same to the person (case and spaces aside). */
export const sameName = (a, b) => cleanName(a).toLowerCase() === cleanName(b).toLowerCase();

/** sudo's question, made safe to show: one short line of plain text. */
export function cleanPrompt(prompt) {
  const text = String(prompt ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.slice(0, 200);
}

// The helpers' folders, removed when the app ends.
const helperDirs = new Set();
let exitHook = false;
function removeOnExit(dir) {
  helperDirs.add(dir);
  if (exitHook) return;
  exitHook = true;
  process.once('exit', () => {
    for (const d of helperDirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        /* gone already */
      }
    }
  });
}

/**
 * The consoles of one project, kept in its data folder (`consoles.json`): the running ones and the finished ones,
 * until the person closes them (or there are too many, or they are a week old).
 *
 * Emits 'console' with a console's full view whenever it changes (its output at most every 200 ms), 'started' and
 * 'ended' with it when its command starts and ends, 'password' when sudo asks for the password, 'gone' with its id when
 * it was closed, and 'fullStarted' / 'fullEnded' with a console's id when its full terminal opens and ends.
 *
 * Options: `scanMs` (how often a running command's folder is looked at for new pictures), `askpass` (whether sudo can
 * ask for a password through Branch Space; not on Windows), `terminals` (each console is a real terminal, where the
 * computer has them; the app turns it on), `now` (for tests), `pty` (makes a terminal's session, as PtySession does;
 * for tests).
 */
export class Consoles extends EventEmitter {
  constructor(dataDir, { scanMs = 1500, askpass = process.platform !== 'win32', terminals = false, now = () => Date.now(), pty = null } = {}) {
    super();
    this.live = !!terminals;
    this.liveOk = undefined; // whether this computer has real terminals (looked at once, when first needed)
    this.liveShells = new Map(); // console id -> its real terminal (TerminalShell), while it is open
    this.endedShells = new Map(); // console id -> what its real terminal showed last, once it ended (kept in memory)
    this.raws = new Map(); // run id -> what its command showed in a real terminal (for the plain text Claude gets)
    this.makePty = pty ? Object.assign((opts) => pty(opts), { custom: true }) : (opts) => new PtySession(opts);
    this.ptys = new Map(); // console id -> its full terminal (see openFull), while it is open
    this.file = dataDir ? path.join(dataDir, 'consoles.json') : null;
    this.scanMs = scanMs;
    this.askpassOn = askpass;
    this.now = now;
    this.items = new Map(); // id -> console
    this.handles = new Map(); // id -> { stop, force, end, timer } while it runs
    this.keys = new Map(); // the secret a running console's sudo helper names it by -> console id
    this.asks = new Map(); // console id -> the helper's connection, while sudo waits for the password
    this.timers = new Map(); // console id -> pending update while output streams in
    this.helper = null; // the sudo helper's socket and script, once made
    this.terms = new Map(); // id -> a console of a chat: { id, branch, chat, name, first, createdAt, notes, gone, type, typeFixed, share }
    this.looking = new Map(); // a chat (see groupKey) -> the console the person looks at in it (where commands go first)
    // console id -> what the person's own shell there remembers between their commands: { place, set, unset }. Kept in
    // memory only (settings may hold secrets): when the app restarts, each starts afresh, like a new terminal.
    this.shells = new Map();
    this.shellDir = null; // the private folder the person's shells note their state in
    this.load();
  }

  load() {
    if (!this.file) return;
    let saved = [];
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return;
    }
    // (Saved before consoles were per branch: a plain list of runs.)
    const runs = Array.isArray(saved) ? saved : Array.isArray(saved?.runs) ? saved.runs : [];
    for (const t of Array.isArray(saved?.terminals) ? saved.terminals : []) {
      if (!t?.id || typeof t.branch !== 'string') continue;
      // (A console saved before consoles were per chat has none: its branch's chat adopts it, see adopt. What the person
      // chose for "Let Claude see" stays as it was.)
      this.terms.set(t.id, { notes: [], gone: null, ...t, chat: t.chat ?? null, name: cleanName(t.name) || FIRST_NAME, type: asType(t.type) ?? 'terminal', typeFixed: asType(t.typeFixed), share: t.share === true });
    }
    for (const c of runs) {
      if (!c?.id || typeof c.command !== 'string') continue;
      // A command that ran when the app stopped was stopped with it.
      const fixed = c.status === 'running'
        ? { ...c, status: 'stopped', stopping: false, note: 'the app stopped while it ran', endedAt: c.endedAt ?? this.now(), password: null }
        : { ...c, password: null };
      // (The person's own command saved before each noted whether Claude may see it: to be safe, it may not.)
      if (fixed.kind === 'own') fixed.shared = c.shared === true;
      this.items.set(c.id, fixed);
    }
    // Each run shows in a console of its branch: older ones, from before, in the branch's first.
    for (const c of this.items.values()) {
      if (c.terminal && this.terms.has(c.terminal)) continue;
      const branch = c.branch ?? c.chat?.branch ?? null;
      if (branch) c.terminal = this.firstTerminal(branch, { quiet: true, chat: null }).id;
    }
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ runs: [...this.items.values()], terminals: [...this.terms.values()] }, null, 1));
    } catch {
      /* kept in memory; saved next time */
    }
  }

  /** A console as the page sees it (`full`: with all its output, else only its end as `tail`). */
  view(c, { full = true } = {}) {
    if (!c) return null;
    if (full) return { ...c };
    const { output, ...rest } = c;
    const text = String(output ?? '');
    return { ...rest, tail: text.length > TAIL ? text.slice(-TAIL) : text, outputSize: text.length };
  }

  /** Every console, newest first, without their full output (see view). */
  list() {
    return [...this.items.values()].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)).map((c) => this.view(c, { full: false }));
  }

  get(id) {
    return this.view(this.items.get(id));
  }

  /** How many commands run in consoles right now. */
  get runningCount() {
    let n = 0;
    for (const c of this.items.values()) if (c.status === 'running') n++;
    return n;
  }

  /**
   * What the person uses in the consoles right now, for the app's update to wait for: { commands } of their own typed
   * into a console that still run, and { terminals } full terminals open (an editor or ssh session may be in one).
   */
  get inUse() {
    let commands = 0;
    for (const c of this.items.values()) if (c.status === 'running' && c.kind === 'own') commands++;
    let terminals = 0;
    for (const s of this.ptys.values()) if (!s.exited) terminals++;
    return { commands, terminals };
  }

  /** The consoles running for `branch` (started from its chat). */
  runningFor(branch) {
    return [...this.items.values()].filter((c) => c.status === 'running' && c.branch === branch);
  }

  /** Whether a command runs in `folder` right now (or a full terminal is open there). */
  runningIn(folder) {
    if (!folder) return false;
    const want = path.resolve(folder);
    if ([...this.ptys.values()].some((p) => p.folder && path.resolve(p.folder) === want)) return true;
    return [...this.items.values()].some((c) => c.status === 'running' && c.folder && path.resolve(c.folder) === want);
  }

  /** The console of the chat's command `runId` (or of the command set up to run later `laterId`), or null. */
  byRun(runId) {
    if (!runId) return null;
    return [...this.items.values()].find((c) => c.runId === runId) ?? null;
  }

  byLater(laterId) {
    if (!laterId) return null;
    return [...this.items.values()].find((c) => c.laterId === laterId) ?? null;
  }

  /**
   * Start `command` in `folder` in a new console. `chat`: { id, branch } of the chat that started it; `kind`: 'run' (the
   * person approved it in the chat) or 'later' (set up to run by itself); `runId` / `laterId`: its message in that chat;
   * `where`, `mismatch`: where it runs, as the chat's card says; `terminal`: the id of the console of `branch` it shows
   * in (by default one of the chat's, picked as pickTerminal does); `type`: where Claude says it runs ('desktop', 'container' or
   * 'terminal'), else it is guessed from the command (see consoleTypeOf). Resolves with the run.
   * For the person's own commands (kind 'own', see runOwn): `run` is what the shell really runs (the wrapper), `cwd`
   * where it starts, `input` lets the person type to it, and `state` is the file its shell notes its state in.
   */
  async start({ command, folder, env = process.env, branch = null, chat = null, kind = 'run', runId = null, laterId = null, where = null, mismatch = null, terminal = null, type = null, run: runText = null, cwd = null, input = false, state = null }) {
    const id = newId();
    const startedAt = this.now();
    const given = this.terms.get(terminal);
    // (A real terminal that is busy, or that the person is typing in, never gets Claude's command: see pickTerminal.)
    const usable = given?.branch === branch && !given.gone && (kind === 'own' || !this.usesShell(given) || this.freeFor(given));
    const home = branch ? (usable ? given : this.pickTerminal(branch, { chat: given?.branch === branch ? given.chat ?? null : chat?.id ?? null }).terminal) : null;
    // Where it runs: what the person set the console to, else what Claude said, else a guess from the command.
    const runType = home?.typeFixed ?? asType(type) ?? consoleTypeOf(command) ?? 'terminal';
    const c = {
      id, kind, command, branch, chat, runId, laterId, folder, where, mismatch, terminal: home?.id ?? null, type: runType,
      status: 'running', startedAt, endedAt: null, exitCode: null, error: null, note: null, stopping: false,
      output: '', truncated: false, pictures: [], password: null, passwordAsks: 0, passwordCancelled: false,
      // (The person's own: whether Claude may see it, as their console was set the moment it started; see setShare.)
      ...(kind === 'own' ? { here: shellWhere(shellPlace(folder, cwd ?? folder)), input: !!input, shared: !!home?.share } : {}),
    };
    this.items.set(id, c);
    if (home && home.type !== runType) {
      home.type = runType;
      this.emit('terminal', this.terminalView(home));
    }
    // (In a real terminal, Claude's command is typed into the console's shell; see startInShell.)
    if (home && kind !== 'own' && this.usesShell(home)) return this.startInShell(c, { folder, env });
    const key = crypto.randomBytes(18).toString('hex');
    const helper = await this.helperReady();
    const extra = {};
    if (helper) {
      // sudo asks this helper for the password (see askpass.js). The `sudo` found first on the PATH adds -A, which
      // tells the real sudo to use it: also for sudo called by a script the command runs.
      Object.assign(extra, {
        SUDO_ASKPASS: helper.script,
        BRANCH_SPACE_ASKPASS: helper.socket,
        BRANCH_SPACE_ASKPASS_KEY: key,
        PATH: [helper.bin, env.PATH ?? process.env.PATH ?? ''].filter(Boolean).join(path.delimiter),
      });
      this.keys.set(key, id);
    }
    let stopped = false;
    const runEnv = { ...env, ...extra };
    const run = startCommand(runText ?? command, cwd ?? folder, {
      env: runEnv,
      input,
      onOutput: (chunk) => {
        const now = this.items.get(id);
        if (!now) return;
        const next = addOutput(now.output, chunk);
        now.output = next.text;
        now.truncated = now.truncated || next.truncated;
        this.changed(id);
      },
      onDone: ({ exitCode, signal, error }) => {
        this.keys.delete(key);
        if (state) this.noteShell(home?.id, folder, state, runEnv, helper?.bin ?? null);
        this.finish(id, { exitCode, signal, error, stopped });
      },
    });
    const timer = setInterval(() => this.look(id), this.scanMs);
    timer.unref?.();
    this.handles.set(id, {
      timer,
      stop: () => {
        stopped = true;
        run.stop();
      },
      force: () => {
        stopped = true;
        run.force();
      },
      end: () => {
        stopped = true;
        run.end();
      },
      write: (text) => run.write?.(text) ?? false,
      endInput: () => run.endInput?.() ?? false,
    });
    this.tidy();
    this.save();
    this.emit('console', this.view(c));
    this.emit('started', this.view(c));
    return this.view(c);
  }

  // ---- the person's own commands ---------------------------------------------------------------------------------

  /**
   * The person typed `command` into console `terminal`: run it there, in `folder` (the branch's folder), with `env`,
   * as their own: in their own shell, which starts where their last command there left off (the folder it moved to,
   * the settings it made), and which they can type to while it runs. Claude's commands never go into it, and it may
   * run beside one of Claude's in the same console. Resolves with the run.
   */
  async runOwn({ terminal, command, folder, env = process.env }) {
    const t = this.mustTerminal(terminal);
    if (t.gone) throw new Error('This console\'s branch was closed, so nothing more can run here.');
    const text = String(command ?? '').replace(/\r\n?/g, '\n').trim();
    if (!text) throw new Error('Type a command first');
    if (text.length > MAX_OWN_COMMAND) throw new Error('That command is too long');
    const shell = this.shells.get(t.id) ?? null;
    const runEnv = { ...env };
    for (const [k, v] of Object.entries(shell?.set ?? {})) runEnv[k] = v;
    for (const k of shell?.unset ?? []) delete runEnv[k];
    const cwd = shellFolder(folder, shell?.place);
    let state = null;
    let wrapped = null;
    const dir = process.platform !== 'win32' && fs.existsSync('/bin/bash') ? this.privateDir() : null;
    if (dir) {
      state = path.join(dir, `${t.id}-${newId()}`);
      Object.assign(runEnv, { BRANCH_SPACE_COMMAND: text, BRANCH_SPACE_STATE: state });
      wrapped = OWN_SHELL;
    }
    return this.start({ command: text, run: wrapped, folder, cwd, env: runEnv, branch: t.branch, kind: 'own', terminal: t.id, input: true, state });
  }

  /** A folder only this user can open, for the person's shells to note their state in; removed when the app ends. */
  privateDir() {
    if (this.shellDir && fs.existsSync(this.shellDir)) return this.shellDir;
    try {
      this.shellDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-shell-'));
      fs.chmodSync(this.shellDir, 0o700);
      removeOnExit(this.shellDir);
    } catch {
      this.shellDir = null;
    }
    return this.shellDir;
  }

  /** The person's command in console `terminalId` ended: remember where its shell is and what it set, for the next one. */
  noteShell(terminalId, folder, file, startEnv, helperBin) {
    let text = null;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      /* it ended without noting it (killed): the shell stays as it was */
    }
    for (const f of [file, `${file}.part`]) fs.rm(f, { force: true }, () => {});
    const after = text ? readShellState(text) : null;
    const t = terminalId ? this.terms.get(terminalId) : null;
    if (!after || !t) return;
    const before = commandEnv(startEnv);
    delete before.BRANCH_SPACE_COMMAND;
    delete before.BRANCH_SPACE_STATE;
    const was = this.shells.get(t.id) ?? { set: {}, unset: [] };
    const changes = shellChanges(before, after.env, { helperBin });
    // (What earlier commands set stays unless this one changed it again.)
    const set = { ...was.set };
    for (const k of changes.unset) delete set[k];
    Object.assign(set, changes.set);
    const unset = [...new Set([...(was.unset ?? []).filter((k) => !(k in changes.set)), ...changes.unset])];
    const place = shellPlace(folder, after.cwd);
    const moved = shellWhere(place) !== shellWhere(was.place);
    this.shells.set(t.id, { place, set, unset });
    if (moved) this.emit('terminal', this.terminalView(t));
  }

  /**
   * The person typed `text` to their command `id` while it runs (answering a program's question): it goes to the
   * command as if typed in a terminal, and shows in its output, unless `hidden` (a password): then only dots show,
   * and what was typed is never kept, shown or given to Claude.
   */
  send(id, text, { hidden = false } = {}) {
    const c = this.mustGet(id);
    if (c.kind !== 'own') throw new Error('Only the commands you typed here can be typed to.');
    if (c.status !== 'running') throw new Error('That command has finished.');
    const line = String(text ?? '').replace(/\r\n?/g, '\n');
    if (line.length > MAX_TYPED) throw new Error('That is too much to type at once');
    if (!this.handles.get(id)?.write?.(`${line}\n`)) throw new Error('That command isn\'t taking any more typing.');
    const next = addOutput(c.output, `${hidden ? HIDDEN_TYPED : line}\n`);
    c.output = next.text;
    c.truncated = c.truncated || next.truncated;
    this.changed(id);
    return this.view(c, { full: false });
  }

  /** The person has nothing more to type to their command `id` (Ctrl+D in a terminal). */
  endInput(id) {
    const c = this.mustGet(id);
    if (c.kind !== 'own' || c.status !== 'running') throw new Error('That command isn\'t taking any typing.');
    this.handles.get(id)?.endInput?.();
    c.input = false;
    this.emit('console', this.view(c));
    return this.view(c, { full: false });
  }

  /**
   * "Let Claude see what I run here" for console `id` (on by default for a new console): while on, Claude is told the
   * person's latest commands there and their output, secrets blanked (see ownFor), but only those started since it
   * was switched on: each of their commands notes as it starts whether it was on (`shared`). Switching it off hides
   * every command of theirs there from then on, one still running too, and switching it back on reveals none of them.
   * The console notes each change, so it is plain when Claude can see.
   */
  setShare(id, on) {
    const t = this.mustTerminal(id);
    const want = on === true;
    if (!!t.share === want) return this.terminalView(t);
    t.share = want;
    if (!want) {
      for (const c of this.terminalRuns(t.id)) if (c.kind === 'own' && c.shared) c.shared = false;
    }
    this.addNote(t, want ? 'Claude can now see what you run here (from now on).' : 'Claude no longer sees what you run here.', 'share');
    this.save();
    return this.terminalView(t);
  }

  /**
   * What Claude may know of the person's own commands in the consoles of `chat` on `branch`: for each console where
   * Claude may see (see setShare), its name and the latest few of their commands since it was last cleared that
   * started while it could see and haven't been hidden since (`shared`), oldest first, each with how it is doing and the end of its output, with obvious secrets (a password after -p,
   * `token=…`, an Authorization header) blanked out (see blankSecrets). Nothing from consoles where it may not.
   */
  ownFor(branch, { chat = null } = {}) {
    return this.terminalsOf(branch, { chat })
      .filter((t) => t.share)
      .map((t) => ({
        name: t.name,
        runs: this.terminalRuns(t.id)
          .filter((c) => c.kind === 'own' && c.shared === true && (c.startedAt ?? 0) >= (t.clearedAt ?? 0))
          .slice(-SHARED_RUNS)
          .map((c) => {
            const out = String(c.output ?? '');
            return {
              command: blankSecrets(c.command), here: c.here ?? '', status: c.status, exitCode: c.exitCode, error: c.error, note: c.note,
              startedAt: c.startedAt, endedAt: c.endedAt, waitsForPassword: !!c.password,
              output: blankSecrets(out.length > SHARED_OUTPUT ? out.slice(-SHARED_OUTPUT) : out), cut: out.length > SHARED_OUTPUT || !!c.truncated,
            };
          }),
      }));
  }

  /** Tell the page about new output, at most every 200 ms. */
  changed(id) {
    if (this.timers.has(id)) return;
    this.timers.set(id, setTimeout(() => {
      this.timers.delete(id);
      this.syncRaw(id);
      const c = this.items.get(id);
      if (c) this.emit('console', this.view(c));
    }, 200));
  }

  /** A command in a real terminal: its plain output (for the chat and Claude) made from what the terminal showed. */
  syncRaw(id) {
    const raw = this.raws.get(id);
    const c = this.items.get(id);
    if (raw == null || !c) return;
    const text = plainText(raw).replace(/^\n+/, '');
    c.output = text.length > MAX_OUTPUT ? text.slice(-MAX_OUTPUT) : text;
    c.truncated = c.truncated || text.length > MAX_OUTPUT || raw.length >= RAW_MAX;
  }

  /** Look in a running console's folder for new pictures and pages (and save its output now and then). */
  look(id) {
    const c = this.items.get(id);
    if (!c) return;
    // (A command in a real terminal: what it made is looked for once it ended, see finish.)
    const found = c.inTerminal ? c.pictures : findPictures(c.folder, (c.startedAt ?? 0) - 1000);
    if (!samePictures(found, c.pictures)) {
      c.pictures = found;
      this.emit('console', this.view(c));
    }
    if (c.status === 'running' && this.now() - (c.savedAt ?? c.startedAt) > 10_000) {
      c.savedAt = this.now();
      this.save();
    }
  }

  finish(id, { exitCode, signal, error, stopped }) {
    const handle = this.handles.get(id);
    if (handle) clearInterval(handle.timer);
    this.handles.delete(id);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    // (sudo may still wait for a password: nobody needs to answer it any more.)
    this.answerHelper(id, null);
    const c = this.items.get(id);
    if (!c) return;
    const status = stopped ? 'stopped' : error ? 'failed' : signal ? 'stopped' : exitCode === 0 ? 'done' : 'failed';
    Object.assign(c, {
      status,
      stopping: false,
      exitCode: exitCode ?? null,
      error: error ?? null,
      note: signal && !stopped ? `it was ended from outside (${signal})` : c.note,
      endedAt: this.now(),
      password: null,
      pictures: findPictures(c.folder, (c.startedAt ?? 0) - 1000),
    });
    delete c.savedAt;
    this.save();
    this.emit('console', this.view(c));
    this.emit('ended', this.view(c));
    // (A console of a chat removed meanwhile goes once nothing runs in it any more, see endChat.)
    const t = c.terminal ? this.terms.get(c.terminal) : null;
    if (t?.dropping && !this.busyTerminal(t.id)) {
      this.dropTerminal(t.id);
      this.save();
    }
  }

  /** Stop a running console's command as Ctrl+C would (it may take a while to finish up); force ends it at once. */
  stop(id) {
    const c = this.mustGet(id);
    if (c.status !== 'running') return this.view(c);
    this.handles.get(id)?.stop();
    c.stopping = true;
    this.emit('console', this.view(c));
    return this.view(c);
  }

  force(id) {
    const c = this.mustGet(id);
    if (c.status !== 'running') return this.view(c);
    this.handles.get(id)?.force();
    c.stopping = true;
    this.emit('console', this.view(c));
    return this.view(c);
  }

  /** End every command running for `branch` (its branch was removed): SIGTERM, then at once after a moment. */
  endFor(branch, note = 'its branch was removed') {
    for (const c of this.runningFor(branch)) {
      if (note) c.note = note;
      this.handles.get(c.id)?.end();
    }
    for (const t of this.terminalsOf(branch)) this.endFull(t.id);
  }

  /** End every running command and full terminal (the project is closed). */
  endAll() {
    for (const h of this.handles.values()) h.end();
    this.endAllFull();
  }

  /** Take a finished console off the list. A running one must be stopped first. */
  close(id) {
    const c = this.mustGet(id);
    if (c.status === 'running') throw new Error('This console is still running. Stop it first.');
    this.items.delete(id);
    this.save();
    this.emit('gone', id);
  }

  /** Take every finished console off the list; returns how many went. */
  closeFinished() {
    const gone = [...this.items.values()].filter((c) => c.status !== 'running').map((c) => c.id);
    for (const id of gone) this.items.delete(id);
    // (And the consoles of closed branches, now that nothing runs in them.)
    const closed = [...this.terms.values()].filter((t) => t.gone && !this.busyTerminal(t.id)).map((t) => t.id);
    for (const id of closed) this.terms.delete(id);
    if (gone.length || closed.length) {
      this.save();
      for (const id of gone) this.emit('gone', id);
      for (const id of closed) this.emit('terminalGone', id);
    }
    return gone.length;
  }

  mustGet(id) {
    const c = this.items.get(id);
    if (!c) throw new Error('That console isn\'t there any more');
    return c;
  }

  /** Forget finished consoles over the limits: older than a week, or beyond the newest MAX_KEPT. */
  tidy() {
    const now = this.now();
    // (The person's own commands in a real terminal that made nothing: only the latest few of each console, as the
    // terminal itself shows them; they don't push out the others.)
    const plain = (c) => c.kind === 'own' && c.inTerminal && !c.pictures?.length;
    const perConsole = new Map();
    for (const c of [...this.items.values()].filter((x) => x.status !== 'running' && plain(x)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))) {
      const n = (perConsole.get(c.terminal) ?? 0) + 1;
      perConsole.set(c.terminal, n);
      if (n > MAX_OWN_KEPT || now - (c.endedAt ?? now) > KEEP_MS) {
        this.items.delete(c.id);
        this.emit('gone', c.id);
      }
    }
    const finished = [...this.items.values()].filter((c) => c.status !== 'running' && !plain(c)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    finished.forEach((c, i) => {
      if (i >= MAX_KEPT || now - (c.endedAt ?? now) > KEEP_MS) {
        this.items.delete(c.id);
        this.emit('gone', c.id);
      }
    });
    // Consoles of closed branches: kept while something runs in them, else for a week, and only the newest MAX_GONE.
    const gone = [...this.terms.values()].filter((t) => t.gone && !this.busyTerminal(t.id)).sort((a, b) => (b.gone.at ?? 0) - (a.gone.at ?? 0));
    gone.forEach((t, i) => {
      if (i >= MAX_GONE || now - (t.gone.at ?? now) > KEEP_MS) this.dropTerminal(t.id);
    });
  }

  // ---- the consoles of each chat --------------------------------------------------------------------------------

  /** A console as the page sees it. */
  terminalView(t) {
    if (!t) return null;
    const full = this.ptys.get(t.id);
    const live = this.usesShell(t);
    const shell = live ? this.shellOf(t.id) : null;
    return {
      ...t, notes: [...(t.notes ?? [])], share: !!t.share, here: shellWhere(this.shells.get(t.id)?.place), full: full && !full.exited ? { since: full.startedAt } : null,
      // (A real terminal: whether its shell is open, and whether the person has a command line of their own started.)
      live, shell: shell ? { since: shell.startedAt, typing: shell.typing, running: !!shell.current } : null,
    };
  }

  /** Every console of every branch (also those of closed branches), oldest first. */
  terminalList() {
    return [...this.terms.values()].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)).map((t) => this.terminalView(t));
  }

  /**
   * The consoles of `branch` still open, the first ones first (`gone`: those of a closed branch of that name instead).
   * `chat`: only the consoles of that chat (its id; null for those no chat has taken yet); left out, those of every
   * chat on the branch, as the safety checks need (merging, a branch closed, `wait: command`).
   */
  terminalsOf(branch, { gone = false, chat } = {}) {
    return [...this.terms.values()]
      .filter((t) => t.branch === branch && !!t.gone === gone && (chat === undefined || (t.chat ?? null) === (chat ?? null)))
      .sort((a, b) => Number(b.first) - Number(a.first) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
  }

  /** The consoles of chat `chat` (its id), on whichever branch, also those of a closed branch. */
  chatTerminals(chat) {
    if (!chat) return [];
    return [...this.terms.values()].filter((t) => t.chat === chat);
  }

  /**
   * What still runs in the consoles of chat `chat`: { commands: commands running, terminals: full terminals open,
   * total }. A chat with something running is asked about before it is removed (see endChat).
   */
  chatBusy(chat) {
    let commands = 0;
    let terminals = 0;
    for (const t of this.chatTerminals(chat)) {
      if (this.busyTerminal(t.id)) commands += this.terminalRuns(t.id).filter((c) => c.status === 'running').length;
      if (this.fullOf(t.id)) terminals++;
    }
    return { commands, terminals, total: commands + terminals };
  }

  /**
   * Chat `chat` was removed for good: what still runs in its consoles is ended (Ctrl+C, then at once after a moment),
   * their full terminals too, and the consoles go, those still finishing up once they have. Returns how many went now.
   */
  endChat(chat) {
    let dropped = 0;
    for (const t of this.chatTerminals(chat)) {
      t.dropping = true;
      for (const c of this.terminalRuns(t.id)) {
        if (c.status !== 'running') continue;
        c.note = 'its chat was removed';
        this.handles.get(c.id)?.end();
      }
      this.endFull(t.id);
      if (!this.busyTerminal(t.id)) {
        this.dropTerminal(t.id);
        dropped++;
      }
    }
    this.save();
    return dropped;
  }

  /**
   * Consoles of a chat no longer known (`known`: the ids of the chats there are, open and closed): those where nothing
   * runs go (their chat was deleted or trimmed off the closed ones). `adopt`: they lose their chat instead, so the
   * branch's chat adopts them (when the app starts: a chat that never had a message isn't saved). Consoles of closed
   * branches are left to tidy, as undoing a removal brings them back.
   */
  forgetChats(known, { adopt = false } = {}) {
    let changed = 0;
    for (const t of [...this.terms.values()]) {
      if (!t.chat || t.gone || known.has(t.chat)) continue;
      if (adopt) {
        t.chat = null;
        changed++;
      } else if (!this.busyTerminal(t.id) && !this.fullOf(t.id)) {
        this.dropTerminal(t.id);
        changed++;
      }
    }
    if (changed) this.save();
    return changed;
  }

  /**
   * Chat `chat` (its id) is the chat of `branch` now: the branch's consoles that no chat has taken yet (from before
   * consoles were per chat, or from a chat that never had a message) become its own. Returns how many it took.
   */
  adopt(branch, chat) {
    if (!branch || !chat) return 0;
    const loose = this.terminalsOf(branch, { chat: null });
    if (!loose.length) return 0;
    const hasFirst = this.terminalsOf(branch, { chat }).some((t) => t.first);
    loose.forEach((t, i) => {
      t.chat = chat;
      if (hasFirst || i > 0) t.first = false;
      t.name = this.freeName(branch, t.name, { except: t.id, chat });
    });
    this.save();
    for (const t of loose) this.emit('terminal', this.terminalView(t));
    return loose.length;
  }

  terminal(id) {
    return this.terms.get(id) ?? null;
  }

  mustTerminal(id) {
    const t = this.terms.get(id);
    if (!t) throw new Error('That console isn\'t there any more');
    return t;
  }

  /** The runs shown in console `id`, oldest first. */
  terminalRuns(id) {
    return [...this.items.values()].filter((c) => c.terminal === id).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  }

  /** The run still going on in console `id`, or null when it is free. */
  busyTerminal(id) {
    return [...this.items.values()].find((c) => c.terminal === id && c.status === 'running') ?? null;
  }

  /** The first console of `chat` on `branch`, made when it has none yet (it opens with the chat). */
  firstTerminal(branch, { quiet = false, chat = null } = {}) {
    const open = this.terminalsOf(branch, { chat });
    const first = open.find((t) => t.first) ?? open[0];
    if (first) return first;
    return this.addTerminal(branch, FIRST_NAME, { first: true, quiet, chat });
  }

  addTerminal(branch, name, { first = false, quiet = false, chat = null } = {}) {
    // (Claude may see what is run in a new console, as it may see the chat; the person can switch that off.)
    const t = { id: `t-${newId()}`, branch, chat: chat ?? null, name: this.freeName(branch, name, { chat }), first, createdAt: this.now(), notes: [], gone: null, type: 'terminal', typeFixed: null, share: true };
    this.terms.set(t.id, t);
    if (!quiet) {
      this.save();
      this.emit('terminal', this.terminalView(t));
    }
    return t;
  }

  /** `name` (or "Console 2", "Console 3", … when left out), made different from the names of the chat's other consoles. */
  freeName(branch, name, { except = null, chat = null } = {}) {
    const taken = this.terminalsOf(branch, { chat }).filter((t) => t.id !== except).map((t) => t.name);
    const has = (n) => taken.some((x) => sameName(x, n));
    let base = cleanName(name);
    if (!base) {
      let n = taken.length + 1;
      while (has(`${FIRST_NAME} ${n}`)) n++;
      return `${FIRST_NAME} ${n}`;
    }
    if (!has(base)) return base;
    let n = 2;
    while (has(`${base} ${n}`)) n++;
    return `${base.slice(0, MAX_NAME - 3)} ${n}`;
  }

  /** "+ New console": another console for `chat` on `branch` (named `name`, or "Console 2", …). */
  openTerminal(branch, name = '', { chat = null } = {}) {
    if (!branch) throw new Error('Which branch is the console for?');
    this.firstTerminal(branch, { chat });
    if (this.terminalsOf(branch, { chat }).length >= MAX_PER_CHAT) throw new Error(`A chat can have at most ${MAX_PER_CHAT} consoles. Close one first.`);
    return this.terminalView(this.addTerminal(branch, name, { chat }));
  }

  /** Give console `id` (or, when null, the first of `chat` on `branch`) a new name. */
  renameTerminal(id, name, branch = null, { chat = null } = {}) {
    const t = id ? this.mustTerminal(id) : this.firstTerminal(branch, { chat });
    if (!cleanName(name)) throw new Error('Give the console a name');
    t.name = this.freeName(t.branch, name, { except: t.id, chat: t.chat });
    this.save();
    this.emit('terminal', this.terminalView(t));
    return this.terminalView(t);
  }

  /**
   * Say where console `id`'s commands run, by hand: 'terminal', 'desktop' or 'container' (it then stays so), or 'auto'
   * to let it follow its latest command again (a guess from the command, or what Claude said).
   */
  setTerminalType(id, type) {
    const t = this.mustTerminal(id);
    if (['auto', '', null, undefined].includes(type)) {
      const last = this.terminalRuns(id).at(-1);
      t.typeFixed = null;
      t.type = asType(last?.type) ?? 'terminal';
    } else {
      const picked = asType(type);
      if (!picked) throw new Error('Pick Terminal, Desktop or Container');
      t.typeFixed = picked;
      t.type = picked;
    }
    this.save();
    this.emit('terminal', this.terminalView(t));
    return this.terminalView(t);
  }

  /**
   * Close console `id` with the finished runs in it. One where something still runs must be stopped first; a chat's
   * first console stays as long as the chat does.
   */
  closeTerminal(id) {
    const t = this.mustTerminal(id);
    if (this.busyTerminal(id)) throw new Error('Something is still running in this console. Stop it first.');
    if (t.first && !t.gone) throw new Error('The first console stays with its chat. You can clear it instead.');
    if (this.fullOf(id)) throw new Error('This console\'s full terminal is still open. End it first (or type exit in it).');
    this.dropTerminal(id);
    this.save();
  }

  dropTerminal(id) {
    for (const c of this.terminalRuns(id)) {
      if (c.status === 'running') continue;
      this.items.delete(c.id);
      this.emit('gone', c.id);
    }
    this.endFull(id);
    this.terms.delete(id);
    this.shells.delete(id);
    for (const [key, looked] of this.looking) if (looked === id) this.looking.delete(key);
    this.emit('terminalGone', id);
  }

  /** Take the finished runs and the notes out of console `id` (or the first of `chat` on `branch`), as `clear` would. */
  clearTerminal(id, branch = null, { chat = null } = {}) {
    const t = id ? this.mustTerminal(id) : this.firstTerminal(branch, { chat });
    for (const c of this.terminalRuns(t.id)) {
      if (c.status === 'running') continue;
      this.items.delete(c.id);
      this.emit('gone', c.id);
    }
    t.notes = [];
    t.clearedAt = this.now();
    // (A real terminal forgets what it showed before its current prompt.)
    this.shellOf(t.id)?.clearHistory();
    this.endedShells.delete(t.id);
    this.save();
    this.emit('terminal', this.terminalView(t));
    return this.terminalView(t);
  }

  /**
   * The person looks at console `id` (of `branch`) on the page: commands from its chat go there first. With no `id`,
   * none in particular of `chat` on `branch`.
   */
  lookAt(branch, id, { chat = null } = {}) {
    if (!branch) return;
    const t = id ? this.terms.get(id) : null;
    if (t && t.branch === branch) this.looking.set(groupKey(branch, t.chat), id);
    else this.looking.delete(groupKey(branch, chat));
  }

  lookingAt(branch, chat = null) {
    const id = this.looking.get(groupKey(branch, chat));
    const t = id ? this.terms.get(id) : null;
    return t && !t.gone && (t.chat ?? null) === (chat ?? null) ? t : null;
  }

  /**
   * The console of `chat` on `branch` a new command goes to: the one Claude named (`named`; a name the chat has no
   * console for opens a new console with it), else the one the person is looking at, else the chat's first. If
   * something still runs there (a server, say), or the person has started typing a command line in its terminal, it
   * goes to a free console of the same chat instead, or a new one is opened there, so it neither waits nor interrupts. Returns { terminal, wanted, moved } (`moved`: the wanted one was
   * busy).
   */
  pickTerminal(branch, { named = null, chat = null } = {}) {
    const open = this.terminalsOf(branch, { chat });
    let wanted = null;
    if (cleanName(named)) {
      wanted = open.find((t) => sameName(t.name, named)) ?? null;
      if (!wanted) {
        if (open.length < MAX_PER_CHAT) {
          this.firstTerminal(branch, { chat });
          return { terminal: this.addTerminal(branch, named, { chat }), wanted: null, moved: false };
        }
      }
    }
    wanted ??= this.lookingAt(branch, chat) ?? this.firstTerminal(branch, { chat });
    if (this.freeFor(wanted)) return { terminal: wanted, wanted, moved: false };
    const free = this.terminalsOf(branch, { chat }).find((t) => this.freeFor(t));
    if (free) return { terminal: free, wanted, moved: true };
    if (this.terminalsOf(branch, { chat }).length >= MAX_PER_CHAT) return { terminal: wanted, wanted, moved: false };
    return { terminal: this.addTerminal(branch, '', { chat }), wanted, moved: true };
  }

  /** Add a note line to console `t` (the oldest go once there are too many). */
  addNote(t, text, kind = 'note') {
    t.notes = [...(t.notes ?? []), { id: newId(), at: this.now(), kind, text }].slice(-MAX_NOTES);
    this.emit('terminal', this.terminalView(t));
  }

  /**
   * Work from `source` was merged into `target`: each of `target`'s consoles, in every chat, says so, and those where
   * something still runs say that it may need a restart to use it.
   */
  noteMerged(target, source) {
    if (!target) return;
    for (const t of this.terminalsOf(target)) {
      const running = this.busyTerminal(t.id);
      this.addNote(t, `Work from ${source} was added here.${running ? ' Running programs may need a restart to use it.' : ''}`, 'merge');
    }
    this.save();
  }

  /**
   * `branch` was closed (`merged`: its work is in another branch): its consoles say so and move among the earlier
   * ones, rather than vanishing mid-run.
   */
  branchGone(branch, { merged = false } = {}) {
    const at = this.now();
    for (const t of this.terminalsOf(branch)) {
      // (Its folder goes with it: the full terminal is ended, as a closed window would.)
      this.endFull(t.id);
      t.gone = { at, merged };
      this.addNote(t, merged ? `${branch} was merged and closed. This console stays here until you close it.` : `${branch} was removed. This console stays here until you close it.`, 'gone');
    }
    for (const [key] of this.looking) if (key.startsWith(`${branch}\n`)) this.looking.delete(key);
    this.save();
  }

  /** `branch` was brought back (undo): its consoles closed with it open again. */
  branchBack(branch) {
    const gone = this.terminalsOf(branch, { gone: true });
    const latest = Math.max(0, ...gone.map((t) => t.gone.at ?? 0));
    for (const t of gone) {
      if ((t.gone.at ?? 0) !== latest) continue;
      t.gone = null;
      this.addNote(t, `${branch} was brought back.`, 'note');
    }
    this.save();
  }

  // ---- real terminals: each console the person's own shell, shared with Claude (see shell.js) ---------------------

  /** Whether console `t` is a real terminal (where the `terminals` option is on and the computer has them). */
  usesShell(t) {
    if (!this.live || !t) return false;
    if (this.liveOk === undefined) this.liveOk = this.makePty.custom || !ptyUnavailable();
    return this.liveOk && SHELL_TYPES.has(t.type ?? 'terminal');
  }

  /** Console `id`'s real terminal while it is open, else null. */
  shellOf(id) {
    const s = id ? this.liveShells.get(id) : null;
    return s && !s.exited ? s : null;
  }

  /**
   * Whether a command of Claude's may go to console `t` now: nothing runs there (nor waits to be typed in), and, in a
   * real terminal, the person hasn't started a command line of their own at its prompt.
   */
  freeFor(t) {
    if (!t || this.busyTerminal(t.id)) return false;
    const s = this.shellOf(t.id);
    return !s || s.phase === 'starting' || (!s.typing && !s.current && !s.pending);
  }

  /**
   * Open console `terminal`'s real terminal, or find the one open already: the person's shell, with the markers (see
   * shell.js), in `folder` (the branch's folder) with `env`, of `cols` × `rows`. Returns { session, fresh }. It stays
   * open while the page is closed, until its shell ends (the person typed exit) or the console goes.
   */
  openShell({ terminal, folder, env = process.env, cols = SHELL_COLS, rows = SHELL_ROWS }) {
    const t = this.mustTerminal(terminal);
    const open = this.shellOf(t.id);
    if (open) return { session: open, fresh: false };
    if (t.gone) throw new Error('This console\'s branch was closed, so nothing more can run here.');
    let n = 0;
    for (const s of this.liveShells.values()) if (!s.exited) n++;
    if (n >= MAX_PTYS) throw new Error(`At most ${MAX_PTYS} consoles can have their terminal open at once. Close a console first (or type exit in one).`);
    const shell = new TerminalShell({ cwd: folder, env, cols, rows, pty: (opts) => this.makePty(opts), hooks: this.shellHooks(t.id) });
    shell.folder = folder;
    shell.cwdIno = inodeOf(folder);
    this.liveShells.set(t.id, shell);
    this.endedShells.delete(t.id);
    shell.on('exit', () => {
      if (this.liveShells.get(t.id) !== shell) return;
      this.liveShells.delete(t.id);
      this.endedShells.set(t.id, { replay: shell.replay, code: shell.exited?.code ?? null, at: this.now() });
      const now = this.terms.get(t.id);
      if (now) this.emit('terminal', this.terminalView(now));
      this.emit('shellEnded', t.id);
    });
    this.emit('terminal', this.terminalView(t));
    return { session: shell, fresh: true };
  }

  /** What console `id`'s real terminal showed before it ended ({ replay, code, at }), while it is remembered. */
  endedShell(id) {
    return this.endedShells.get(id) ?? null;
  }

  /** How console `tid`'s real terminal tells this list about its commands (see TerminalShell's hooks). */
  shellHooks(tid) {
    const shellNow = () => this.liveShells.get(tid);
    return {
      started: ({ who, command, id }) => {
        const mine = id ? this.items.get(id) : null;
        if (who === 'claude' && mine) return id;
        // The person's own command, typed into the terminal: a run of theirs, as runOwn's.
        const t = this.terms.get(tid);
        const shell = shellNow();
        const folder = shell?.folder ?? null;
        const own = {
          id: newId(), kind: 'own', command: String(command ?? '').slice(0, MAX_OWN_COMMAND), branch: t?.branch ?? null, chat: null, runId: null, laterId: null,
          folder, where: null, mismatch: null, terminal: tid, type: t?.typeFixed ?? consoleTypeOf(command) ?? 'terminal',
          status: 'running', startedAt: this.now(), endedAt: null, exitCode: null, error: null, note: null, stopping: false,
          output: '', truncated: false, pictures: [], password: null, passwordAsks: 0, passwordCancelled: false,
          here: shellWhere(shellPlace(folder, shell?.cwd ?? folder)), inTerminal: true, shared: !!t?.share,
        };
        this.items.set(own.id, own);
        this.raws.set(own.id, '');
        this.handles.set(own.id, this.shellHandle(own.id));
        this.tidy();
        this.save();
        this.emit('console', this.view(own));
        this.emit('started', this.view(own));
        return own.id;
      },
      output: (id, text) => {
        const c = this.items.get(id);
        if (!c) return;
        this.raws.set(id, keepEnd((this.raws.get(id) ?? '') + text, RAW_MAX));
        this.notePasswordAsk(c);
        this.changed(id);
      },
      ended: (id, { code = null, ran = true, gone = false } = {}) => {
        const c = this.items.get(id);
        if (!c || c.status !== 'running') return '';
        this.syncRaw(id);
        const raw = this.raws.get(id) ?? '';
        this.raws.delete(id);
        if (gone) c.note = 'its console\'s terminal ended while it ran';
        // (Ctrl+C, or Stop: it was stopped rather than failed.)
        const stopped = ran && (c.stopping || code === 130);
        this.finish(id, { exitCode: code, error: ran ? null : gone ? null : 'The console\'s shell didn\'t run it (see the console).', stopped: stopped || (gone && !ran) });
        return madeLines(this.items.get(id), raw);
      },
      cwd: (folder) => {
        const shell = shellNow();
        if (shell) shell.cwdIno = inodeOf(folder);
        const t = this.terms.get(tid);
        if (!t || !shell) return;
        const was = this.shells.get(tid) ?? { set: {}, unset: [] };
        this.shells.set(tid, { ...was, place: shellPlace(shell.folder, folder) });
        this.emit('terminal', this.terminalView(t));
      },
      changed: () => {
        const t = this.terms.get(tid);
        const s = shellNow();
        const key = s ? `${s.typing}:${!!s.current}` : '';
        if (!t || key === (t.shellKey ?? '')) return;
        Object.defineProperty(t, 'shellKey', { value: key, writable: true, enumerable: false, configurable: true });
        this.emit('terminal', this.terminalView(t));
      },
    };
  }

  /** How a command in a real terminal is stopped (Stop: Ctrl+C; Force stop: at once; ended: both, a moment apart). */
  shellHandle(id) {
    const shellNow = () => {
      const c = this.items.get(id);
      return c ? this.shellOf(c.terminal) : null;
    };
    const timer = setInterval(() => this.look(id), Math.max(this.scanMs, 10_000));
    timer.unref?.();
    return {
      timer,
      stop: () => {
        const s = shellNow();
        if (s?.current?.id === id) s.interrupt();
        else if (s?.pending?.id === id) s.interrupt();
        else this.notTyped(id);
      },
      force: () => {
        const s = shellNow();
        if (s?.current?.id === id) {
          s.signal('KILL');
          s.interrupt();
        } else this.notTyped(id);
      },
      end: () => {
        const s = shellNow();
        if (s?.current?.id !== id) return this.notTyped(id);
        s.interrupt();
        const later = setTimeout(() => {
          if (shellNow()?.current?.id === id) shellNow().signal('KILL');
        }, 3000);
        later.unref?.();
      },
    };
  }

  /** Claude's command `id` stopped before it was typed into its terminal. */
  notTyped(id) {
    const c = this.items.get(id);
    if (!c || c.status !== 'running' || this.shellOf(c.terminal)?.current?.id === id) return;
    if (this.shellOf(c.terminal)?.pending?.id === id) return;
    c.typeCancelled = true;
    this.finish(id, { stopped: true });
  }

  /**
   * A command in a real terminal whose output now ends in a password question (sudo, ssh, su): the console and the
   * chat say so (and a notification is sent) until something more is shown. The person types it into the terminal.
   */
  notePasswordAsk(c) {
    const raw = this.raws.get(c.id) ?? '';
    const last = plainText(raw.slice(-400)).split('\n').at(-1) ?? '';
    const m = ASKS_PASSWORD.exec(last);
    if (m && !c.password) {
      c.passwordAsks = (c.passwordAsks ?? 0) + 1;
      c.password = { prompt: cleanPrompt(m[1]), attempt: c.passwordAsks, since: this.now(), inTerminal: true };
      this.emit('console', this.view(c));
      this.emit('password', this.view(c));
    } else if (!m && c.password && last.trim()) {
      c.password = null;
      this.emit('console', this.view(c));
    } else if (!m && c.password && /\n\s*$/.test(plainText(raw.slice(-40)))) {
      c.password = null;
      this.emit('console', this.view(c));
    }
  }

  /**
   * Claude's command `c` (a run just made by start) in its console's real terminal: it is typed in there once the
   * terminal is ready, nothing runs there and the person hasn't started a command line of their own; otherwise it goes
   * to another free console of the chat, or a new one (see pickTerminal). Resolves with its view.
   */
  startInShell(c, { folder, env }) {
    c.inTerminal = true;
    this.raws.set(c.id, '');
    this.handles.set(c.id, this.shellHandle(c.id));
    this.tidy();
    this.save();
    this.emit('console', this.view(c));
    this.emit('started', this.view(c));
    this.typeRun(c.id, { folder, env }).catch((err) => {
      const now = this.items.get(c.id);
      if (now?.status === 'running' && this.shellOf(now.terminal)?.current?.id !== c.id) this.finish(c.id, { error: err.message });
    });
    return Promise.resolve(this.view(c));
  }

  async typeRun(id, { folder, env }) {
    for (let tries = 0; tries < MAX_PER_CHAT + 1; tries++) {
      const c = this.items.get(id);
      if (!c || c.status !== 'running') return;
      const t = this.terms.get(c.terminal);
      if (!t || t.gone) throw new Error('Its console was closed before it could start.');
      const { session: shell } = this.openShell({ terminal: t.id, folder, env });
      await shell.ready();
      await waitFree(shell, 1500);
      if (this.items.get(id)?.status !== 'running') return;
      if (shell.free) {
        const cd = needsCd(shell, folder);
        if (shell.type(commandToType(c.command, cd ? folder : null), id)) {
          if (cd) {
            shell.cwdIno = inodeOf(folder);
          }
          return;
        }
      }
      // (Something runs there, or the person started typing meanwhile: another free console, or a new one.)
      const { terminal: next } = this.pickTerminal(t.branch, { chat: t.chat });
      if (!next || next.id === t.id) throw new Error('Every console of this chat is busy, so it couldn\'t start. Close one, or try again once one is free.');
      c.terminal = next.id;
      this.save();
      this.emit('console', this.view(c));
    }
    throw new Error('No console of this chat was free for it.');
  }

  // ---- the full terminal: a real terminal for programs that need one ----------------------------------------------

  /**
   * Open console `terminal`'s full terminal (see pty.js), or find the one already open: the person's own shell in a
   * real terminal of `cols` × `rows`, in `folder` (the branch's folder) with `env`, starting where their input line's
   * shell is (its folder and settings). Returns { session, fresh } (`fresh`: it was opened just now). It stays open
   * until the person ends it or its shell ends; what happens in it is never given to Claude.
   */
  openFull({ terminal, folder, env = process.env, cols = 80, rows = 24 }) {
    const t = this.mustTerminal(terminal);
    const open = this.fullOf(t.id);
    if (open) return { session: open, fresh: false };
    if (t.gone) throw new Error('This console\'s branch was closed, so nothing more can run here.');
    if (this.ptys.size >= MAX_PTYS) throw new Error(`At most ${MAX_PTYS} full terminals can be open at once. End one first (type exit in it).`);
    const shell = this.shells.get(t.id) ?? null;
    const startEnv = { ...env };
    for (const [k, v] of Object.entries(shell?.set ?? {})) startEnv[k] = v;
    for (const k of shell?.unset ?? []) delete startEnv[k];
    const cwd = shellFolder(folder, shell?.place);
    const session = this.makePty({ argv: [userShell(startEnv)], cwd, env: ptyEnv(startEnv), cols, rows });
    session.folder = folder;
    this.ptys.set(t.id, session);
    session.on('exit', () => {
      if (this.ptys.get(t.id) !== session) return;
      this.ptys.delete(t.id);
      const now = this.terms.get(t.id);
      if (now) this.emit('terminal', this.terminalView(now));
      this.emit('fullEnded', t.id);
    });
    this.emit('terminal', this.terminalView(t));
    this.emit('fullStarted', t.id);
    return { session, fresh: true };
  }

  /** Console `id`'s full terminal while it is open, else null. */
  fullOf(id) {
    const s = id ? this.ptys.get(id) : null;
    return s && !s.exited ? s : null;
  }

  /**
   * End console `id`'s full terminal (and its real terminal, where consoles are real terminals), as closing a terminal
   * window would (what runs in it is hung up).
   */
  endFull(id) {
    const live = this.liveShells.get(id);
    if (live) live.end();
    const s = this.ptys.get(id);
    if (!s) return !!live;
    s.end();
    return true;
  }

  /** End every full terminal (the project is closed). */
  endAllFull() {
    for (const id of new Set([...this.ptys.keys(), ...this.liveShells.keys()])) this.endFull(id);
  }

  /** Why a full terminal can't open on this computer, in plain words, or null when it can. */
  fullUnavailable() {
    return this.makePty.custom ? null : ptyUnavailable();
  }

  // ---- the password sudo asks for ------------------------------------------------------------------------------

  /** The helper sudo runs for the password, set up once: { socket, script }, or null where it can't be used. */
  helperReady() {
    if (!this.askpassOn) return Promise.resolve(null);
    this.helper ??= (async () => {
      // (A folder only this user can open: the socket and script inside it are private.)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-askpass-'));
      fs.chmodSync(dir, 0o700);
      removeOnExit(dir);
      const socket = path.join(dir, 's');
      const script = path.join(dir, 'askpass');
      fs.writeFileSync(script, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(HELPER)} "$@"\n`, { mode: 0o700 });
      const bin = path.join(dir, 'bin');
      fs.mkdirSync(bin, { mode: 0o700 });
      fs.writeFileSync(path.join(bin, 'sudo'), SUDO_SCRIPT, { mode: 0o700 });
      const server = net.createServer((conn) => this.onAsk(conn));
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(socket, resolve);
      });
      server.unref();
      return { socket, script, bin, server, dir };
    })().catch(() => null);
    return this.helper;
  }

  /** sudo's helper asks for the password of one console's command: the console shows the password box. */
  onAsk(conn) {
    let buf = '';
    let handled = false;
    conn.setEncoding('utf8');
    conn.on('error', () => {});
    conn.on('data', (d) => {
      if (handled) return;
      buf += d;
      if (buf.length > 4096) return conn.destroy();
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      handled = true;
      let ask = null;
      try {
        ask = JSON.parse(buf.slice(0, nl));
      } catch {
        return conn.destroy();
      }
      const id = this.keys.get(String(ask?.key ?? ''));
      const c = id ? this.items.get(id) : null;
      if (!c || c.status !== 'running') return conn.end('{"cancel":true}\n');
      // (A question still open from before is dropped: sudo only waits for the newest.)
      this.answerHelper(id, null);
      c.passwordAsks = (c.passwordAsks ?? 0) + 1;
      c.password = { prompt: cleanPrompt(ask.prompt), attempt: c.passwordAsks, since: this.now() };
      this.asks.set(id, conn);
      conn.on('close', () => {
        if (this.asks.get(id) !== conn) return;
        this.asks.delete(id);
        const now = this.items.get(id);
        if (now?.password) {
          now.password = null;
          this.emit('console', this.view(now));
        }
      });
      this.emit('console', this.view(c));
      this.emit('password', this.view(c));
    });
  }

  /** Give sudo's helper its answer (`password`, or null for none) and forget the question. */
  answerHelper(id, password) {
    const conn = this.asks.get(id);
    if (!conn) return false;
    this.asks.delete(id);
    try {
      conn.end(`${JSON.stringify(password == null ? { cancel: true } : { password: String(password) })}\n`);
    } catch {
      /* the helper went away */
    }
    return true;
  }

  /**
   * The person typed the password sudo asked for in console `id`: it goes to sudo and nowhere else (it is not kept,
   * logged or shown).
   */
  answerPassword(id, password) {
    const c = this.mustGet(id);
    if (typeof password !== 'string' || !password) throw new Error('Type the password first');
    if (c.inTerminal) {
      // (Asked in a real terminal: typed into it, as the person would. The program doesn't show it.)
      const shell = this.shellOf(c.terminal);
      if (!c.password || shell?.current?.id !== id) throw new Error('The command isn\'t asking for a password any more');
      shell.session.write(`${password.replace(/[\r\n]+/g, '')}\r`);
    } else if (!this.answerHelper(id, password)) throw new Error('The command isn\'t asking for a password any more');
    c.password = null;
    this.emit('console', this.view(c));
    return this.view(c);
  }

  /** The person doesn't want to give the password: sudo gets none, and the command fails as it would without it. */
  cancelPassword(id) {
    const c = this.mustGet(id);
    // (In a real terminal: Ctrl+C, so the program stops asking.)
    if (c.inTerminal && c.password && this.shellOf(c.terminal)?.current?.id === id) this.shellOf(c.terminal).interrupt();
    this.answerHelper(id, null);
    c.password = null;
    c.passwordCancelled = true;
    this.emit('console', this.view(c));
    return this.view(c);
  }
}

/**
 * A console's real terminal that has ended, as connectTerminal (pty.js) takes a terminal: it shows what the terminal
 * showed last (`last`, see Consoles.endedShell) and says it ended; typing into it does nothing.
 */
export function endedSession(last = null) {
  const s = new EventEmitter();
  return Object.assign(s, {
    replay: last?.replay ?? '', exited: { code: last?.code ?? null }, cols: SHELL_COLS, rows: SHELL_ROWS,
    write: () => false, resize: () => {}, end: () => {},
  });
}
