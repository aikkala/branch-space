import { spawn } from 'node:child_process';
import path from 'node:path';

// "Open" and "Show in folder" for a file Claude made (see deliverables.js), and "Open folder" and "Open in folder" on a
// command's "Other files" list, on the computer Branch Space runs on, with the program that computer uses for that kind of
// file. Only ever given a file or folder the server itself found on a job's record.

/** Kinds of files that are programs: opening one would run it, so it is only shown in its folder. */
const PROGRAMS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.msi', '.msix', '.ps1', '.vbs', '.vbe', '.js', '.jse', '.mjs', '.cjs', '.wsf', '.wsh', '.hta', '.scr', '.cpl', '.lnk', '.url', '.reg',
  '.jar', '.sh', '.bash', '.zsh', '.fish', '.command', '.tool', '.app', '.workflow', '.scpt', '.applescript', '.desktop', '.appimage', '.run', '.bin', '.py', '.pyw',
  '.pyz', '.rb', '.pl', '.php', '.deb', '.rpm', '.pkg', '.dmg', '.inf', '.gadget', '.settingcontent-ms', '.webloc', '.terminal',
]);

/**
 * Whether opening `file` would (or might) run it as a program: "Open" is then refused, and "Show in folder" offered. One
 * without an ending counts too: a Mac runs such a file when it may be run.
 */
export function isProgram(file) {
  const ext = path.extname(String(file)).toLowerCase();
  return !ext || PROGRAMS.has(ext);
}

const fileUrl = (file) => `file://${file.split('/').map(encodeURIComponent).join('/')}`;

/** The commands that open `file` on `platform`, best first: [{ cmd, args, options?, lax? }] (`lax`: its exit code says nothing). */
export function openCommands(file, platform = process.platform) {
  if (platform === 'darwin') return [{ cmd: 'open', args: [file] }];
  // (Explorer opens a file as a double-click does. A name can't hold a double quote on Windows.)
  if (platform === 'win32') return [{ cmd: 'explorer.exe', args: [`"${file}"`], options: { windowsVerbatimArguments: true }, lax: true }];
  return [{ cmd: 'xdg-open', args: [file] }, { cmd: 'gio', args: ['open', file] }];
}

/** The commands that show `file` in its folder on `platform`, best first (as openCommands): selected there where that can be done. */
export function showCommands(file, platform = process.platform) {
  if (platform === 'darwin') return [{ cmd: 'open', args: ['-R', file] }];
  if (platform === 'win32') return [{ cmd: 'explorer.exe', args: [`/select,"${file}"`], options: { windowsVerbatimArguments: true }, lax: true }];
  const folder = path.posix.dirname(file);
  return [
    {
      cmd: 'dbus-send',
      args: ['--session', '--print-reply', '--reply-timeout=4000', '--dest=org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
        // (A comma would split the list dbus-send takes; encodeURIComponent has made it %2C.)
        'org.freedesktop.FileManager1.ShowItems', `array:string:${fileUrl(file)}`, 'string:'],
    },
    ...openCommands(folder, platform),
  ];
}

/** Run one command; resolves once it has ended well, or still runs after `waitMs` (a viewer some desktops keep attached). */
function start({ cmd, args, options = {}, lax = false }, { spawnIt, env, waitMs }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnIt(cmd, args, { stdio: 'ignore', detached: true, env, ...options });
    } catch (err) {
      reject(err);
      return;
    }
    const timer = setTimeout(resolve, waitMs);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0 || lax) resolve();
      else reject(new Error(`${cmd} ended with ${code}`));
    });
    child.unref?.();
  });
}

/** Try `commands` in turn until one works; throws, saying where the file is, when none does. */
async function firstThatWorks(commands, file, { spawnIt = spawn, env = process.env, waitMs = 3000 } = {}) {
  for (const c of commands) {
    try {
      await start(c, { spawnIt, env, waitMs });
      return;
    } catch {
      /* the next one */
    }
  }
  throw new Error(`This computer couldn't do that from here. The file is ${file}`);
}

/** Open `file` (an existing file, its full path) with the computer's own program for it. A program is never run. */
export async function openFile(file, { platform = process.platform, ...opts } = {}) {
  if (isProgram(file)) throw new Error('This kind of file runs as a program when opened, so Branch Space doesn\'t open it. Use "Show in folder" instead.');
  await firstThatWorks(openCommands(file, platform), file, opts);
}

/** Open `folder` (an existing folder, its full path) in the computer's file manager. Nothing in it is run. */
export async function openFolder(folder, { platform = process.platform, ...opts } = {}) {
  await firstThatWorks(openCommands(folder, platform), folder, opts);
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost', '[::1]']);

/**
 * Whether request `req` comes from the computer Branch Space runs on (a browser there, at a loopback address), so
 * opening a folder there makes sense: not through a proxy (which says whom it forwards for), and with a loopback
 * address both as where it came from and as the address the page was opened at. A phone reaching Branch Space through
 * a proxy or tunnel on this computer fails the last two.
 */
export function fromThisComputer(req) {
  const h = req?.headers ?? {};
  if (h['x-forwarded-for'] || h['x-forwarded-host'] || h.forwarded || h['x-real-ip']) return false;
  if (!LOOPBACK.has(String(req?.socket?.remoteAddress ?? ''))) return false;
  let host;
  try {
    host = new URL(`http://${h.host}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  return LOOPBACK.has(host);
}

/** Show `file` in the computer's file manager. */
export async function showInFolder(file, { platform = process.platform, ...opts } = {}) {
  await firstThatWorks(showCommands(file, platform), file, opts);
}
