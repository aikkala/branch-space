import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The computer's bin (trash): where the files a job made go when the person asks to delete them with a Console tab (see
// jobFiles.js), so they can be taken back until the bin is emptied. Nothing here ever deletes a file: it is only
// renamed into the bin, on the disk it is on already, and when that can't be done it stays where it was.
//
// Linux: the bin every desktop shows (the freedesktop.org trash specification): `~/.local/share/Trash`, or, for a file
// on another disk, that disk's own `.Trash/<user>` or `.Trash-<user>` folder. Each file gets a small `.trashinfo` file
// saying where it was and when it went, which is what "Restore" uses. Mac: `~/.Trash` (for files on the same disk).
// Windows: the Recycle Bin of the disk the file is on, `<disk>\$Recycle.Bin\<the person's SID>`, the same folder File
// Explorer uses. The file is renamed to `$R<six letters>.<ext>` there, next to a small `$I<the same>.<ext>` note saying
// where it was, how big it is and when it went (what "Restore" uses). That folder is never made here: Windows makes it,
// with the rights it needs, the first time something on that disk is deleted.

/** The longest name a file gets in the bin, in bytes (its .trashinfo name must fit in 255 too). */
const MAX_NAME_BYTES = 230;

/** Why the bin can't be used, in plain words (thrown by binFor). */
export class BinError extends Error {}

/** The disk the nearest existing folder of `p` is on. */
function diskOf(p) {
  for (let at = path.resolve(p); ; at = path.dirname(at)) {
    try {
      return fs.statSync(at).dev;
    } catch {
      if (path.dirname(at) === at) return null;
    }
  }
}

/** The top folder of the disk `folder` is on (where it is mounted). */
function topOf(folder) {
  let at = path.resolve(folder);
  const dev = fs.statSync(at).dev;
  for (;;) {
    const up = path.dirname(at);
    if (up === at || fs.statSync(up).dev !== dev) return at;
    at = up;
  }
}

/** Make sure `dir` is there and can be written to; without `make` only that it could be made. */
function ready(dir, make) {
  if (make) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let at = dir;
  while (!fs.statSync(at, { throwIfNoEntry: false })) at = path.dirname(at);
  if (!fs.statSync(at).isDirectory()) throw new Error('not a folder');
  fs.accessSync(at, fs.constants.W_OK | fs.constants.X_OK);
  return dir;
}

/** A user's own bin folder on another disk must, once it is there, really be theirs, and not a link to somewhere else. */
function ownFolder(dir, uid) {
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (st && (!st.isDirectory() || st.uid !== uid)) throw new Error('not the person\'s own folder');
}

/**
 * The bin for files in `folder`: { files: the folder they go into, info: where their .trashinfo files go (null on a
 * Mac and Windows), top: the disk's top folder when it isn't the home disk's bin, or null, windows: true for a Windows
 * Recycle Bin }. Makes the bin's folders when they aren't there yet (never on Windows, and not with `make` false: then
 * it is only looked whether it could be used). Throws a BinError in plain words when that bin can't be used. The other
 * options are for tests (`sid` and `top` for Windows: the person's SID and the disk's top folder).
 */
export function binFor(folder, { make = true, platform = process.platform, home = os.homedir(), env = process.env, uid = process.getuid?.() ?? 0, sid, top } = {}) {
  let disk;
  try {
    disk = fs.statSync(folder).dev;
  } catch {
    throw new BinError('The folder isn\'t there any more.');
  }
  if (platform === 'win32') return windowsBin(folder, { sid, top });
  const mac = platform === 'darwin';
  // (A program packed as a snap, such as VS Code, gives what is started from it a data folder of its own: a bin there
  // would never show on the desktop.)
  const set = env.XDG_DATA_HOME;
  const data = set && path.isAbsolute(set) && path.relative(path.join(home, 'snap'), set).startsWith('..') ? set : path.join(home, '.local', 'share');
  const own = mac ? path.join(home, '.Trash') : path.join(data, 'Trash');
  if (diskOf(own) === disk) {
    try {
      return mac ? { files: ready(own, make), info: null, top: null } : { files: ready(path.join(own, 'files'), make), info: ready(path.join(own, 'info'), make), top: null };
    } catch {
      throw new BinError('The computer\'s bin can\'t be used right now (its folder can\'t be opened or written to).');
    }
  }
  if (mac) throw new BinError('These files are on another disk than your bin, and Branch Space can\'t use that disk\'s bin.');
  try {
    const top = topOf(folder);
    let base = path.join(top, `.Trash-${uid}`);
    const shared = path.join(top, '.Trash');
    const st = fs.lstatSync(shared, { throwIfNoEntry: false });
    // (A bin the disk's owner set up for everyone counts only when it is safe: a real folder with the sticky bit.)
    if (st?.isDirectory() && (st.mode & 0o1000)) base = path.join(shared, String(uid));
    if (make) fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    ownFolder(base, uid);
    return { files: ready(path.join(base, 'files'), make), info: ready(path.join(base, 'info'), make), top };
  } catch {
    throw new BinError('The disk these files are on has no bin that can be used.');
  }
}

let mySid;
/** The person's security identifier (SID) on this Windows computer, which names their own folder in each Recycle Bin. */
function windowsSid() {
  if (mySid === undefined) {
    try {
      const out = execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      mySid = /S-1-[0-9-]+/.exec(out)?.[0] ?? null;
    } catch {
      mySid = null;
    }
  }
  return mySid;
}

/**
 * The Recycle Bin for files in `folder` on Windows (see binFor). It must be there already, a real folder of its own (not
 * a link to somewhere else) that can be written to. `sid` and `top` (the disk's top folder) are for tests.
 */
function windowsBin(folder, { sid = windowsSid(), top } = {}) {
  if (!sid) throw new BinError('Branch Space couldn\'t find out who you are on this computer, which the Recycle Bin needs.');
  try {
    const at = top ?? topOf(folder);
    const files = path.join(at, '$Recycle.Bin', sid);
    const st = fs.lstatSync(files);
    // (A link, or a junction, isn't a folder here.)
    if (!st.isDirectory()) throw new Error('not a folder');
    fs.accessSync(files, fs.constants.W_OK);
    return { files, info: null, top: null, windows: true };
  } catch {
    throw new BinError('The disk these files are on has no Recycle Bin Branch Space can use yet. Deleting any file on that disk in File Explorer once sets it up.');
  }
}

/** The six letters naming a file in a Windows Recycle Bin, as Windows makes them. */
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const recycledName = () => Array.from({ length: 6 }, () => ABC[randomInt(ABC.length)]).join('');

/** The seconds between 1601, where Windows starts counting, and 1970. */
const FROM_1601_S = 11644473600n;

/**
 * The `$I` note of a file in a Windows Recycle Bin (the form Windows 10 and later write): where it was (`was`, its full
 * path), how big it was and when it went.
 */
export function recycleNote(was, size, now) {
  const where = Buffer.from(`${was}\0`, 'utf16le');
  const head = Buffer.alloc(28);
  head.writeBigInt64LE(2n, 0);
  head.writeBigInt64LE(BigInt(size), 8);
  head.writeBigInt64LE((BigInt(now.getTime()) + FROM_1601_S * 1000n) * 10000n, 16);
  head.writeInt32LE(where.length / 2, 24);
  return Buffer.concat([head, where]);
}

/** Move `full` into a Windows Recycle Bin (see moveToBin). */
function recycle(full, bin, now) {
  const ext = path.extname(path.basename(full));
  const st = fs.lstatSync(full);
  const note = recycleNote(full, st.size, now);
  for (let n = 0; n < 1000; n++) {
    const name = recycledName();
    const to = path.join(bin.files, `$R${name}${ext}`);
    const info = path.join(bin.files, `$I${name}${ext}`);
    // (Making the note first takes the name, as on Linux.)
    try {
      fs.writeFileSync(info, note, { flag: 'wx' });
    } catch (err) {
      if (err.code === 'EEXIST') continue;
      throw err;
    }
    const undo = () => fs.rmSync(info, { force: true });
    if (fs.lstatSync(to, { throwIfNoEntry: false })) {
      undo();
      continue;
    }
    try {
      fs.renameSync(full, to);
      return to;
    } catch (err) {
      undo();
      throw err;
    }
  }
  throw new Error('no free name in the bin');
}

/** A time as the bin's .trashinfo files write it ("2026-12-10T14:05:09", the computer's own time). */
function stamp(date) {
  const two = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

/** Name number `n` to try for a file called `name` in the bin: the name itself, then "name.2.ext", "name.3.ext", … */
function binName(name, n) {
  const ext = path.extname(name).length <= 20 ? path.extname(name) : '';
  let stem = name.slice(0, name.length - ext.length);
  while (Buffer.byteLength(stem) + Buffer.byteLength(ext) > MAX_NAME_BYTES) stem = stem.slice(0, -1);
  // (After a while a random number, so thousands of files with one name don't each try all the names before it.)
  const tag = n <= 1 ? '' : n < 20 ? `.${n}` : `.${Math.floor(Math.random() * 1e12)}`;
  return `${stem}${tag}${ext}`;
}

/**
 * Move the file `full` into `bin` (see binFor). It is renamed, never copied or deleted: when that fails, an error is
 * thrown and the file is where it was. Returns its new place.
 */
export function moveToBin(full, bin, { now = new Date() } = {}) {
  if (bin.windows) return recycle(full, bin, now);
  const was = bin.top ? path.relative(bin.top, full) : full;
  const note = `[Trash Info]\nPath=${was.split(path.sep).map(encodeURIComponent).join('/')}\nDeletionDate=${stamp(now)}\n`;
  for (let n = 1; n < 1000; n++) {
    const name = binName(path.basename(full), n);
    const to = path.join(bin.files, name);
    const info = bin.info ? path.join(bin.info, `${name}.trashinfo`) : null;
    if (info) {
      // (Making the note first takes the name: no other program that uses the bin takes it meanwhile.)
      try {
        fs.writeFileSync(info, note, { flag: 'wx', mode: 0o600 });
      } catch (err) {
        if (err.code === 'EEXIST') continue;
        throw err;
      }
    }
    const undo = () => info && fs.rmSync(info, { force: true });
    if (fs.lstatSync(to, { throwIfNoEntry: false })) {
      undo();
      continue;
    }
    try {
      fs.renameSync(full, to);
      return to;
    } catch (err) {
      undo();
      throw err;
    }
  }
  throw new Error('no free name in the bin');
}
