import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addOutput, startCommand } from './chatRuns.js';

// Consoles: a live window for each command the person approved in a chat (and each one set up there to run by itself
// later). A console belongs to no chat: closing a chat, or starting a new one, leaves its consoles running. Each
// remembers the chat and branch that started it, so the page can go back there. A console keeps the command's
// output, the pictures and web pages the command made or changed in its folder while it ran, and, when sudo asks for
// the person's password, shows a password box (see askpass.js): the password goes only to sudo and is never kept.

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

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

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
 * 'ended' with it when its command starts and ends, 'password' when sudo asks for the password, and 'gone' with its id when it was closed.
 *
 * Options: `scanMs` (how often a running command's folder is looked at for new pictures), `askpass` (whether sudo can
 * ask for a password through Branch Space; not on Windows), `now` (for tests).
 */
export class Consoles extends EventEmitter {
  constructor(dataDir, { scanMs = 1500, askpass = process.platform !== 'win32', now = () => Date.now() } = {}) {
    super();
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
    for (const c of Array.isArray(saved) ? saved : []) {
      if (!c?.id || typeof c.command !== 'string') continue;
      // A command that ran when the app stopped was stopped with it.
      const fixed = c.status === 'running'
        ? { ...c, status: 'stopped', stopping: false, note: 'the app stopped while it ran', endedAt: c.endedAt ?? this.now(), password: null }
        : { ...c, password: null };
      this.items.set(c.id, fixed);
    }
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify([...this.items.values()], null, 1));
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

  /** The consoles running for `branch` (started from its chat). */
  runningFor(branch) {
    return [...this.items.values()].filter((c) => c.status === 'running' && c.branch === branch);
  }

  /** Whether a command runs in `folder` right now. */
  runningIn(folder) {
    if (!folder) return false;
    const want = path.resolve(folder);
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
   * `where`, `mismatch`: where it runs, as the chat's card says. Resolves with the console.
   */
  async start({ command, folder, env = process.env, branch = null, chat = null, kind = 'run', runId = null, laterId = null, where = null, mismatch = null }) {
    const id = newId();
    const startedAt = this.now();
    const c = {
      id, kind, command, branch, chat, runId, laterId, folder, where, mismatch,
      status: 'running', startedAt, endedAt: null, exitCode: null, error: null, note: null, stopping: false,
      output: '', truncated: false, pictures: [], password: null, passwordAsks: 0, passwordCancelled: false,
    };
    this.items.set(id, c);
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
    const run = startCommand(command, folder, {
      env: { ...env, ...extra },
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
    });
    this.tidy();
    this.save();
    this.emit('console', this.view(c));
    this.emit('started', this.view(c));
    return this.view(c);
  }

  /** Tell the page about new output, at most every 200 ms. */
  changed(id) {
    if (this.timers.has(id)) return;
    this.timers.set(id, setTimeout(() => {
      this.timers.delete(id);
      const c = this.items.get(id);
      if (c) this.emit('console', this.view(c));
    }, 200));
  }

  /** Look in a running console's folder for new pictures and pages (and save its output now and then). */
  look(id) {
    const c = this.items.get(id);
    if (!c) return;
    const found = findPictures(c.folder, (c.startedAt ?? 0) - 1000);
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
  endFor(branch) {
    for (const c of this.runningFor(branch)) this.handles.get(c.id)?.end();
  }

  /** End every running command (the project is closed). */
  endAll() {
    for (const h of this.handles.values()) h.end();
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
    if (gone.length) {
      this.save();
      for (const id of gone) this.emit('gone', id);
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
    const finished = [...this.items.values()].filter((c) => c.status !== 'running').sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    finished.forEach((c, i) => {
      if (i >= MAX_KEPT || now - (c.endedAt ?? now) > KEEP_MS) {
        this.items.delete(c.id);
        this.emit('gone', c.id);
      }
    });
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
    if (!this.answerHelper(id, password)) throw new Error('The command isn\'t asking for a password any more');
    c.password = null;
    this.emit('console', this.view(c));
    return this.view(c);
  }

  /** The person doesn't want to give the password: sudo gets none, and the command fails as it would without it. */
  cancelPassword(id) {
    const c = this.mustGet(id);
    this.answerHelper(id, null);
    c.password = null;
    c.passwordCancelled = true;
    this.emit('console', this.view(c));
    return this.view(c);
  }
}
