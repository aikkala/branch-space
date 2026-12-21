import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { childPids } from './pty.js';
import { git } from './git.js';
import { SKIP_DIRS } from './consoles.js';
import { binFor, moveToBin } from './recycleBin.js';

// Which files each job made in its folder, so that removing its Console tab for good can offer to delete them too.
//
// Two things are looked at. The folder's files are listed just before and just after the run: what is there only
// afterwards, and was made while it ran, is new (a file moved there is older than the run, so it isn't). That alone
// doesn't say who made them: another job, Claude or the person may have been at work in the same folder. So while the
// job runs, the files its own processes (and the ones they start) have open for writing are looked at too, on Linux
// through /proc. Only new files seen that way are "made by this job" (`seen`); every other new file only "appeared
// while it ran". Quick writes, programs in containers and computers without /proc are missed, and end up in that
// second group, never in the first. (A file is known by its number on the disk and when it was made, not by its name:
// one written as "out.tmp" and then renamed is still found, and a name a container reports can't be mistaken for one
// here.)
//
// What was found is saved with the run (`chat-jobs/<id>.files.json`), each file with its size, times and number on the
// disk, so later changes are noticed. When the folder is too big to compare, or anything is missing from the record, it
// holds no files at all, only why.
//
// Before a file is offered, and again right before it is moved to the computer's bin (recycleBin.js), it is looked at
// afresh: on the record, still in the job's own folder (through no link), unchanged since the run (or since a later
// run of the same tab that was seen writing it) and not one git keeps. The page only ever names files by their place
// on the record. This list is never made from a job's pictures (findPictures), which only go by the time of change.

/** The most files and folders compared, how long listing them may hold the job up, and how long it may take afterwards. */
export const MAX_ENTRIES = 100_000;
export const BEFORE_MS = 500;
export const AFTER_MS = 10_000;
/** The most new files of one run that are kept on its record. */
export const MAX_NEW = 5000;
/** How often a running job's open files are looked at: closely in its first moments, then at a calmer pace. */
export const WATCH_FIRST_MS = 40;
export const WATCH_MS = 200;
const FIRST_LOOKS = 25;
/** At most this share of the time goes to looking (1/25th), so a job with very many processes isn't a burden. */
const REST = 25;
const MAX_PROCS = 500;
/** The computer stamps files with a clock that may be a few milliseconds behind. */
const CLOCK_SLACK_MS = 10;
/**
 * More tools' folders never looked in, beside those of SKIP_DIRS. (SKIP_DIRS as it is, every `target` too: the project's
 * own list for the files shown on a run's card, Settings → Project, see skipFolders.js, is not followed here on purpose.
 * These files may be offered for deleting, so taking a default off that list must never put installed packages or
 * caches in front of the person to delete; a name added there is about what the card shows, not what may be deleted.)
 */
const SKIP_MORE = new Set([
  '.hg', '.svn', '.jj', '.direnv', '.nox', '.eggs', '.terraform', '.yarn', '.pnpm-store', '.turbo', '.parcel-cache', '.nuxt', '.svelte-kit',
  '.ipynb_checkpoints', '.conda', '.bundle', 'bower_components', 'site-packages', '.hypothesis', '.nyc_output',
]);
/** What a folder holds when it is a virtual environment, a conda environment or a cache, whatever its name. */
const SKIP_HOLDING = new Set(['pyvenv.cfg', 'conda-meta', 'CACHEDIR.TAG']);

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** Whether two folders are the same one, or one is inside the other. */
export function overlaps(a, b) {
  if (!a || !b) return false;
  const inside = (x, y) => {
    const rel = path.relative(x, y);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  const [x, y] = [real(a), real(b)];
  return inside(x, y) || inside(y, x);
}

/**
 * Everything in `folder` that isn't a folder, as { names: their paths inside it (a Set), skipped: the folders not
 * looked in (tools' own, and ones that may not be read; a Set), why: null, or why the list isn't complete: 'big', 'slow',
 * 'gone' or 'error' }. Links are listed but never followed. `skip`: folders not to look in either. Never holds the
 * server up, and never takes longer than `maxMs`.
 */
export function listFolder(folder, { maxEntries = MAX_ENTRIES, maxMs = BEFORE_MS, skip = new Set() } = {}) {
  return new Promise((resolve) => {
    const names = new Set();
    const skipped = new Set(skip);
    const queue = [''];
    let busy = 0;
    let seen = 0;
    let over = false;
    const end = (why = null) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      resolve({ names, skipped, why });
    };
    const until = Date.now() + maxMs;
    const timer = setTimeout(() => end('slow'), Math.max(0, maxMs));
    const next = () => {
      if (over) return;
      if (!queue.length && !busy) return end();
      while (queue.length && busy < 32) {
        const dir = queue.pop();
        busy++;
        fs.readdir(dir ? path.join(folder, dir) : folder, { withFileTypes: true }, (err, entries) => {
          busy--;
          if (over) return;
          if (Date.now() > until) return end('slow');
          if (err) {
            if (!dir) return end(err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 'gone' : 'error');
            if (err.code === 'EACCES' || err.code === 'EPERM') skipped.add(dir);
            else if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') return end('error');
            return next();
          }
          seen += entries.length;
          if (seen > maxEntries) return end('big');
          if (dir && entries.some((e) => SKIP_HOLDING.has(e.name))) {
            skipped.add(dir);
            return next();
          }
          for (const e of entries) {
            const rel = dir ? `${dir}/${e.name}` : e.name;
            if (!e.isDirectory()) names.add(rel);
            else if (SKIP_DIRS.has(e.name) || SKIP_MORE.has(e.name)) skipped.add(rel);
            else if (!skipped.has(rel)) queue.push(rel);
          }
          next();
        });
      }
    };
    next();
  });
}

let birthKnown;
/** Whether this computer says when the files in `folder` were made (without that, a file moved there would look new). */
function knowsBirth(folder, platform) {
  if (platform === 'linux' && birthKnown === undefined) {
    // (Where Linux can't say, the time of the last change is given instead: then the two are the same everywhere.)
    birthKnown = [process.execPath, os.homedir(), '/usr', '/etc', '/'].some((p) => {
      const st = fs.statSync(p, { throwIfNoEntry: false });
      return !!st && st.birthtimeMs > 0 && st.birthtimeMs !== st.ctimeMs;
    });
  }
  return (platform !== 'linux' || birthKnown) && fs.statSync(folder).birthtimeMs > 0;
}

/** Which file this is, whatever its name. */
const idOf = (st) => `${st.dev}:${st.ino}:${st.birthtimeMs}`;
/** How a file is, to notice later changes. */
const stateOf = (st) => ({ size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, birth: st.birthtimeMs, ino: st.ino });
/** When a file was last changed. (On a Mac only looking at a file moves its `ctime`, so its contents' time counts there.) */
const changedAt = (st, platform) => (platform === 'darwin' ? st.mtimeMs : st.ctimeMs);

const unchanged = (was, st, platform) => st.isFile() && st.size === was.size && st.mtimeMs === was.mtime && st.birthtimeMs === was.birth && st.ino === was.ino
  && (platform === 'darwin' || st.ctimeMs === was.ctime);

/** A path inside a job's folder as the record has it: plain names only, so it can't lead out of the folder. */
const plainPath = (rel) => typeof rel === 'string' && !!rel && !rel.includes('\0') && !path.isAbsolute(rel)
  && rel.split('/').every((s) => s && s !== '.' && s !== '..' && s !== '.git');

/**
 * How a file on the record (`f`: { root: its job's folder, path, state }) is now: 'ok', 'gone', 'changed' since, or
 * 'link' when it is only reached through a link now, or would lie outside the folder.
 */
export function lookAt(f, platform = process.platform) {
  if (!plainPath(f.path) || !path.isAbsolute(f.root)) return 'link';
  const full = path.join(f.root, ...f.path.split('/'));
  try {
    const st = fs.lstatSync(full);
    const dir = path.dirname(full);
    if (fs.realpathSync(f.root) !== f.root || fs.realpathSync(dir) !== dir) return 'link';
    return unchanged(f.state, st, platform) ? 'ok' : 'changed';
  } catch (err) {
    return err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 'gone' : 'changed';
  }
}

/**
 * Which of `paths` (inside `root`) git keeps: { tracked, unsure } (Sets; `unsure`: git couldn't say). A project of its
 * own inside the folder (a `.git` of its own) is asked for what is in it.
 */
export async function trackedFiles(root, paths) {
  const tracked = new Set();
  const unsure = new Set();
  const has = new Map(); // folder inside root -> whether it is a project of its own
  const isRepo = (dir) => {
    if (!has.has(dir)) has.set(dir, fs.existsSync(path.join(root, dir, '.git')));
    return has.get(dir);
  };
  const groups = new Map(); // project folder inside root ('' for root itself) -> paths
  for (const p of paths) {
    let dir = path.posix.dirname(p);
    while (dir !== '.' && !isRepo(dir)) dir = path.posix.dirname(dir);
    const repo = dir === '.' ? '' : dir;
    if (!groups.has(repo)) groups.set(repo, []);
    groups.get(repo).push(p);
  }
  // (Is there any project at all here? Without one git keeps nothing.)
  const anyRepo = (folder) => {
    for (let at = folder; ; at = path.dirname(at)) {
      if (fs.existsSync(path.join(at, '.git'))) return true;
      if (path.dirname(at) === at) return false;
    }
  };
  for (const [repo, list] of groups) {
    const cwd = path.join(root, repo);
    if (!anyRepo(cwd)) continue;
    for (let i = 0; i < list.length; i += 200) {
      const part = list.slice(i, i + 200);
      const own = part.map((p) => (repo ? p.slice(repo.length + 1) : p));
      const { code, stdout } = await git(['--no-optional-locks', '--literal-pathspecs', 'ls-files', '-z', '--cached', '--', ...own], { cwd, allowFail: true });
      if (code !== 0) {
        for (const p of part) unsure.add(p);
        continue;
      }
      for (const name of stdout.split('\0')) if (name) tracked.add(repo ? `${repo}/${name}` : name);
    }
  }
  return { tracked, unsure };
}

/** Let the server do something else for a moment. */
const breathe = () => new Promise((r) => setImmediate(r));

/** The files the jobs of one project made: see the top of this file. Records are kept in `dir` (none without it). */
export class JobFiles {
  /**
   * `claudeIn(folder)`: whether Claude is at work in that folder right now. The rest is for tests: `proc`, `platform`, the
   * limits above, and `bin`: the options of binFor.
   */
  constructor(dir, { claudeIn = () => false, proc = '/proc', platform = process.platform, maxEntries = MAX_ENTRIES, beforeMs = BEFORE_MS, afterMs = AFTER_MS, maxNew = MAX_NEW, watchMs = WATCH_MS, bin = {} } = {}) {
    Object.assign(this, { dir, claudeIn, proc, platform, maxEntries, beforeMs, afterMs, maxNew, watchMs, bin });
    this.runs = new Map(); // id -> a run going on, or whose record is being made
  }

  file(id) {
    return this.dir ? path.join(this.dir, `${id}.files.json`) : null;
  }

  /** The saved record of run `id`, or null when there is none (or it can't be read). */
  read(id) {
    try {
      const r = JSON.parse(fs.readFileSync(this.file(id), 'utf8'));
      if (r?.v !== 1 || typeof r.root !== 'string' || !Array.isArray(r.files) || !Array.isArray(r.rewrote)) return null;
      return r;
    } catch {
      return null;
    }
  }

  /**
   * Run `id` is about to start in `folder`: its files are listed first. `earlier`: the ids of the same tab's earlier
   * runs, oldest first (so this run changing a file of theirs can be told from someone else changing it). Never fails,
   * and takes `beforeMs` at most.
   */
  async before(id, { folder, earlier = [] }) {
    const run = {
      id, folder, root: null, why: null, before: null, intact: new Map(), startedAt: null, endedAt: null,
      watched: false, procs: new Map(), seen: new Set(), looks: 0, timer: null, others: { jobs: [], claude: false }, done: null, dropped: false,
    };
    this.runs.set(id, run);
    const until = Date.now() + this.beforeMs;
    try {
      run.root = fs.realpathSync(folder);
      if (!knowsBirth(run.root, this.platform)) run.why = 'birth';
      else {
        const list = await listFolder(run.root, { maxEntries: this.maxEntries, maxMs: this.beforeMs });
        run.why = list.why;
        if (!list.why) {
          run.before = list;
          run.intact = await this.leftBy(earlier, run.root, until);
        }
      }
    } catch {
      run.why ??= fs.existsSync(folder) ? 'error' : 'gone';
    }
    run.startedAt = Date.now();
  }

  /** The files earlier runs (`ids`) left in `root` that are still as they left them: path -> state. Stops at time `until`. */
  async leftBy(ids, root, until) {
    const out = new Map();
    if (!ids.length) return out;
    // (A run that ended just now may still be writing its record.)
    let timer;
    const ready = await Promise.race([
      Promise.all(ids.map((id) => this.runs.get(id)?.done)).then(() => true),
      new Promise((r) => { timer = setTimeout(() => r(false), Math.max(0, until - Date.now())); }),
    ]);
    clearTimeout(timer);
    if (!ready) return out;
    for (const f of this.merge(ids.map((id) => ({ id }))).values()) {
      if (Date.now() > until) break;
      if (f.root === root && lookAt(f, this.platform) === 'ok') out.set(f.path, f.state);
    }
    return out;
  }

  /** The program of run `id` has started as process `pid`: its open files are looked at from now on. */
  started(id, pid) {
    const run = this.runs.get(id);
    if (!run) return;
    run.watched = this.platform === 'linux' && !!pid && !run.why && fs.existsSync(`${this.proc}/${pid}/task/${pid}/children`);
    if (run.watched) run.procs.set(pid, this.startOf(pid));
    this.look(run);
  }

  /** Another job (`command`) runs in the folder of run `id` at the same time. */
  alongside(id, command) {
    const jobs = this.runs.get(id)?.others.jobs;
    const name = String(command ?? '').split('\n')[0].slice(0, 120);
    if (jobs && !jobs.includes(name) && jobs.length < 10) jobs.push(name);
  }

  /** One look at a running job, and the next one planned. */
  look(run) {
    const from = performance.now();
    this.lookOnce(run);
    const pause = ++run.looks < FIRST_LOOKS ? Math.min(WATCH_FIRST_MS, this.watchMs) : this.watchMs;
    clearTimeout(run.timer);
    run.timer = setTimeout(() => this.look(run), Math.max(pause, (performance.now() - from) * REST));
    run.timer.unref?.();
  }

  lookOnce(run) {
    try {
      run.others.claude ||= !!this.claudeIn(run.folder);
      if (run.watched) this.lookAtWrites(run);
    } catch {
      /* looked at again in a moment */
    }
  }

  /** When process `pid` started (as Linux counts it), so a number used again by another program isn't taken for it. */
  startOf(pid) {
    try {
      const st = fs.readFileSync(`${this.proc}/${pid}/stat`, 'utf8');
      return st.slice(st.lastIndexOf(')') + 2).split(' ')[19] ?? null;
    } catch {
      return null;
    }
  }

  /** Note which files in its folder the run's processes have open for writing right now. */
  lookAtWrites(run) {
    // (A process once found is followed until it ends, also when the one that started it has ended.)
    for (const [pid, start] of run.procs) if (start == null || this.startOf(pid) !== start) run.procs.delete(pid);
    const queue = [...run.procs.keys()];
    while (queue.length && run.procs.size < MAX_PROCS) {
      for (const kid of childPids(queue.shift(), { proc: this.proc })) {
        if (run.procs.has(kid)) continue;
        run.procs.set(kid, this.startOf(kid));
        queue.push(kid);
      }
    }
    const inside = `${run.root}/`;
    for (const pid of run.procs.keys()) {
      let fds;
      try {
        fds = fs.readdirSync(`${this.proc}/${pid}/fd`);
      } catch {
        continue; // (ended, or another user's: sudo)
      }
      for (const fd of fds) {
        const id = this.writing(`${this.proc}/${pid}`, fd, inside);
        if (id) run.seen.add(id);
      }
    }
  }

  /** Which file open file `fd` of a process is, when it is one under `inside` open for writing; else null. */
  writing(proc, fd, inside) {
    // (What an open file is comes in three parts; read again afterwards, so one closed meanwhile isn't mixed up with the
    // next file opened in its place.)
    const read = () => {
      const target = fs.readlinkSync(`${proc}/fd/${fd}`);
      if (!target.startsWith(inside)) return null;
      const info = fs.readFileSync(`${proc}/fdinfo/${fd}`, 'utf8');
      const flags = parseInt(/^flags:\s*([0-7]+)/m.exec(info)?.[1] ?? '0', 8);
      // (The last two bits: 0 only reads, 1 writes, 2 both. With 0o10000000, O_PATH, it can do neither.)
      if (![1, 2].includes(flags & 3) || flags & 0o10000000) return null;
      return `${target}\n${flags}\n${/^ino:\s*(\d+)/m.exec(info)?.[1] ?? ''}`;
    };
    try {
      const first = read();
      if (!first) return null;
      const st = fs.statSync(`${proc}/fd/${fd}`);
      return st.isFile() && read() === first ? idOf(st) : null;
    } catch {
      return null;
    }
  }

  /** Run `id` has ended: its folder is compared and its record saved, without holding anything up (see settled). */
  finish(id) {
    const run = this.runs.get(id);
    if (!run || run.done) return;
    // (Rounded up: files are stamped with fractions of a millisecond, and its last one was written just now.)
    run.endedAt = Date.now() + 1;
    clearTimeout(run.timer);
    // (What it left running in the background may be writing still.)
    this.lookOnce(run);
    run.done = this.compare(run)
      .catch(() => ({ why: 'error' }))
      .then((found) => this.save(run, found))
      .catch(() => {})
      .finally(() => {
        if (this.runs.get(id) === run) this.runs.delete(id);
      });
  }

  /** Wait until the records of runs `ids` that ended are saved. */
  async settled(ids) {
    await Promise.all(ids.map((id) => this.runs.get(id)?.done));
  }

  /** What run `run` made: { files, rewrote, late } or { why }. */
  async compare(run) {
    if (run.why) return { why: run.why };
    if (!run.startedAt || !run.before) return { files: [] }; // (stopped before its program started)
    // (Twice the room, as the run may have added to a folder only just small enough.)
    const list = await listFolder(run.root, { maxEntries: this.maxEntries * 2, maxMs: this.afterMs, skip: run.before.skipped });
    if (list.why) return { why: list.why };
    const files = [];
    let late = 0;
    let n = 0;
    for (const name of list.names) {
      if (run.before.names.has(name)) continue;
      if (++n % 500 === 0) await breathe();
      const st = fs.lstatSync(path.join(run.root, name), { throwIfNoEntry: false });
      if (!st?.isFile()) continue;
      // (Older than the run: moved here, not made. Or made since it ended, by something else.)
      if (st.birthtimeMs < run.startedAt - CLOCK_SLACK_MS || st.birthtimeMs > run.endedAt) continue;
      if (changedAt(st, this.platform) > run.endedAt) {
        late++;
        continue;
      }
      files.push({ path: name, ...stateOf(st), seen: run.seen.has(idOf(st)) });
      if (files.length > this.maxNew) return { why: 'many' };
    }
    // The files of the tab's earlier runs that this one was seen writing: they may still be offered, as it left them.
    const rewrote = [];
    for (const [name, was] of run.intact) {
      const st = fs.lstatSync(path.join(run.root, name), { throwIfNoEntry: false });
      if (!st?.isFile() || unchanged(was, st, this.platform) || changedAt(st, this.platform) > run.endedAt) continue;
      if (run.seen.has(idOf(st))) rewrote.push({ path: name, ...stateOf(st) });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    return { files, rewrote, late };
  }

  async save(run, { files = [], rewrote = [], late = 0, why = null }) {
    const file = this.file(run.id);
    if (!file || run.dropped) return;
    const record = { v: 1, root: run.root ?? run.folder, startedAt: run.startedAt, endedAt: run.endedAt, watched: run.watched, others: run.others, why, late, files, rewrote };
    await fs.promises.writeFile(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 });
    if (run.dropped) return void fs.rmSync(`${file}.tmp`, { force: true });
    fs.renameSync(`${file}.tmp`, file);
  }

  /** Run `id` is forgotten: its record goes (never the files it made). */
  drop(id) {
    const run = this.runs.get(id);
    if (run) {
      run.dropped = true;
      clearTimeout(run.timer);
      if (!run.done) this.runs.delete(id);
    }
    const file = this.file(id);
    if (file) fs.rm(file, { force: true }, () => {});
  }

  /**
   * The files on the records of `runs` (each { id }, oldest first), each once, as the last run that made or was seen
   * writing it left it: "root, path" -> { key, root, path, state, seen, run: the index of the run that made it }. A
   * record that isn't complete gives none.
   */
  merge(runs) {
    const all = new Map();
    runs.forEach(({ id }, i) => {
      const r = this.read(id);
      if (!r || r.why) return;
      const at = (p) => `${r.root}\0${p}`;
      r.files.forEach(({ path: p, seen, ...state }, n) => all.set(at(p), { key: `${id}:${n}`, root: r.root, path: p, state, seen: seen === true, run: i }));
      for (const { path: p, ...state } of r.rewrote) {
        const f = all.get(at(p));
        if (f) f.state = state;
      }
    });
    return all;
  }

  /**
   * Look at every file on the records of `runs` again: { ok: those that may be offered (see merge), out: key -> why
   * not ('gone', 'changed', 'link', 'tracked' or 'unsure') }.
   */
  async check(runs) {
    const ok = [];
    const out = new Map();
    let n = 0;
    for (const f of this.merge(runs).values()) {
      if (++n % 200 === 0) await breathe();
      const now = lookAt(f, this.platform);
      if (now === 'ok') ok.push(f);
      else out.set(f.key, now);
    }
    const free = [];
    for (const root of new Set(ok.map((f) => f.root))) {
      const here = ok.filter((f) => f.root === root);
      const { tracked, unsure } = await trackedFiles(root, here.map((f) => f.path));
      for (const f of here) {
        if (tracked.has(f.path)) out.set(f.key, 'tracked');
        else if (unsure.has(f.path)) out.set(f.key, 'unsure');
        else free.push(f);
      }
    }
    return { ok: free, out };
  }

  /**
   * The files that may be deleted with a tab whose runs are `runs` (oldest first, each { id, startedAt, recorded: it ran
   * since records are kept }): { made, appeared: each [{ key, path, size, run (1 for the first), folder (an index in
   * `folders`) }], folders: their full paths, leftOut: { changed, tracked } (how many), runs: what there is to say about
   * each run, { n, why: why none of its files are offered ('old', 'missing' or as on the record), others: { jobs,
   * claude } at work in its folder meanwhile, unwatched: its writes couldn't be watched }, bin: null, or why the bin
   * can't be used }.
   */
  async offer(runs) {
    await this.settled(runs.map((r) => r.id));
    const { ok, out } = await this.check(runs);
    const folders = [...new Set(ok.map((f) => f.root))];
    const view = (f) => ({ key: f.key, path: f.path, size: f.state.size, run: f.run + 1, folder: folders.indexOf(f.root) });
    const sort = (list) => list.sort((a, b) => a.folder - b.folder || a.path.localeCompare(b.path));
    const about = [];
    const leftOut = { changed: 0, tracked: 0 };
    for (const why of out.values()) if (why !== 'gone') leftOut[why === 'tracked' || why === 'unsure' ? 'tracked' : 'changed']++;
    runs.forEach((r, i) => {
      if (!r.startedAt) return; // (taken out of the queue before it started: it made nothing)
      const record = r.recorded ? this.read(r.id) : null;
      const why = !r.recorded ? 'old' : !record ? 'missing' : record.why ?? null;
      const others = { jobs: record?.others?.jobs ?? [], claude: !!record?.others?.claude };
      if (!why) leftOut.changed += record.late ?? 0;
      about.push({ n: i + 1, why, others, unwatched: !why && !record.watched });
    });
    let bin = null;
    try {
      for (const root of folders) binFor(root, { make: false, platform: this.platform, ...this.bin });
    } catch (err) {
      bin = err.message;
    }
    return { made: sort(ok.filter((f) => f.seen).map(view)), appeared: sort(ok.filter((f) => !f.seen).map(view)), folders, leftOut, runs: about, bin };
  }

  /**
   * Move files of `runs` (as for offer) to the computer's bin. `keys`: which, as offer named them; anything else is
   * refused. Everything is checked again first, and each file once more right before it goes. `busy(folder)`: why
   * nothing may be deleted there now (a job runs there), or null. Throws, with nothing moved, when it is busy or the bin can't
   * be used. Returns { moved: [{ path, size }], kept: [{ path, why }], gone: how many weren't there any more }.
   */
  async remove(runs, keys, { busy } = {}) {
    await this.settled(runs.map((r) => r.id));
    const known = new Map([...this.merge(runs).values()].map((f) => [f.key, f]));
    const picked = [...new Set(keys.map(String))];
    if (picked.some((k) => !known.has(k))) throw new Error('One of these files isn\'t on this tab\'s list any more. Nothing was deleted. Close this window and try again.');
    const { ok, out } = await this.check(runs);
    const may = new Set(ok.map((f) => f.key));
    const files = picked.filter((k) => may.has(k)).map((k) => known.get(k));
    const moved = [];
    const kept = [];
    let gone = 0;
    const leave = (f, why) => (why === 'gone' ? gone++ : kept.push({ path: f.path, why }));
    for (const k of picked) if (!may.has(k)) leave(known.get(k), out.get(k) ?? 'changed');
    const stop = (list) => {
      for (const root of new Set(list.map((f) => f.root))) {
        const why = busy?.(root);
        if (why) return why;
      }
      return null;
    };
    const no = stop(files);
    if (no) throw new Error(`${no} Nothing was deleted.`);
    // The bin of every disk the files are on, before any of them is moved.
    const bins = new Map();
    const dirOf = (f) => path.dirname(path.join(f.root, ...f.path.split('/')));
    for (const f of files) {
      const dev = fs.statSync(dirOf(f), { throwIfNoEntry: false })?.dev;
      if (dev === undefined || bins.has(dev)) continue;
      try {
        bins.set(dev, binFor(dirOf(f), { platform: this.platform, ...this.bin }));
      } catch (err) {
        throw new Error(`${err.message} Nothing was deleted.`);
      }
    }
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      // (Others may start something there meanwhile.)
      if (i && i % 50 === 0) {
        await breathe();
        if (stop(files.slice(i))) {
          for (const rest of files.slice(i)) leave(rest, 'busy');
          break;
        }
      }
      const now = lookAt(f, this.platform);
      if (now !== 'ok') {
        leave(f, now);
        continue;
      }
      try {
        const dir = dirOf(f);
        moveToBin(path.join(dir, path.basename(f.path)), bins.get(fs.statSync(dir).dev));
        moved.push({ path: f.path, size: f.state.size });
      } catch (err) {
        leave(f, lookAt(f, this.platform) === 'gone' ? 'gone' : ['EACCES', 'EPERM', 'EROFS'].includes(err.code) ? 'locked' : 'refused');
      }
    }
    return { moved, kept, gone };
  }
}
