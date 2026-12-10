import fs from 'node:fs';
import path from 'node:path';

// What jobs keep from the old consoles (real terminals per chat, removed when the shared Console of jobs came in): the
// pictures and web pages a command made in its folder (shown on its card or Console tab, and served from there), and
// the note on a command saying where it runs (an ordinary terminal, the computer's screen, or a container).

/** The files a job shows below its output: pictures, and web pages (opened beside the Console). */
export const PICTURE_TYPES = {
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.svg': 'image', '.webp': 'image',
  '.html': 'page', '.htm': 'page',
};
// Folders never looked in for them: tools' own files, installed packages and caches.
export const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.pixi', '.tox', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.cache', '.next', '.idea', '.gradle', 'target']);
export const MAX_PICTURES = 12;
const MAX_PICTURE_BYTES = 50 * 1024 * 1024;
const SCAN_ENTRIES = 20_000;
const SCAN_DEPTH = 8;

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

/**
 * The file `rel` of job `c` to show on the page, as a full path, or null when it may not be shown: it must be
 * inside the job's folder and be one of its pictures or pages, or sit in the folder of one of its pages (what a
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
