// What kinds of files are programs (never opened with the computer's own program, only shown in their folder) and
// which a browser can show on its own. Plain code with no Node-only imports: the server (openFile.js, the file routes)
// and the page (otherFiles.js) both use it, so they agree.

/** Kinds of files that are programs: opening one would run it, so it is only shown in its folder. */
export const PROGRAMS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.msi', '.msix', '.ps1', '.vbs', '.vbe', '.js', '.jse', '.mjs', '.cjs', '.wsf', '.wsh', '.hta', '.scr', '.cpl', '.lnk', '.url', '.reg',
  '.jar', '.sh', '.bash', '.zsh', '.fish', '.command', '.tool', '.app', '.workflow', '.scpt', '.applescript', '.desktop', '.appimage', '.run', '.bin', '.py', '.pyw',
  '.pyz', '.rb', '.pl', '.php', '.deb', '.rpm', '.pkg', '.dmg', '.inf', '.gadget', '.settingcontent-ms', '.webloc', '.terminal',
]);

/** `file`'s ending in lower case, with its dot ("out/Fig.PNG" → ".png"), or '' (a dot file such as ".bashrc" has none). */
export function extOf(file) {
  const base = String(file ?? '').split(/[\\/]/).pop();
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i).toLowerCase() : '';
}

/**
 * Whether opening `file` would (or might) run it as a program: "Open" is then refused, and "Show in folder" offered. One
 * without an ending counts too: a Mac runs such a file when it may be run.
 */
export function isProgram(file) {
  const ext = extOf(file);
  return !ext || PROGRAMS.has(ext);
}

/**
 * Whether the name must never be opened with the computer's program: it is a program by its name (see isProgram) or the
 * file can be run (`exec`: it has an execute bit). Such a file is only shown in its folder.
 */
export function neverOpened(file, exec = false) {
  return !!exec || isProgram(file);
}

/** Kinds a browser shows on its own, by ending: what a click on a name opens in a new tab on another device. */
const VIEWABLE = {
  image: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.ico', '.svg'],
  html: ['.html', '.htm'],
  media: ['.mp4', '.webm', '.ogv', '.m4v', '.mp3', '.ogg', '.oga', '.opus', '.wav', '.m4a', '.flac'],
  text: ['.txt', '.log', '.md', '.json', '.yaml', '.yml', '.csv', '.tsv'],
  pdf: ['.pdf'],
};

/** How a browser shows `file`: 'image', 'html', 'media', 'text' (plain text) or 'pdf', or null when it can't. */
export function browserKind(file) {
  const ext = extOf(file);
  for (const [kind, list] of Object.entries(VIEWABLE)) if (list.includes(ext)) return kind;
  return null;
}
