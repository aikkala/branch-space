import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { allAttachments, attachmentsDir, attachmentsPrompt } from './attachments.js';
import { readBringAlong } from './bringAlong.js';
import { jobSettings } from './jobHook.js';
import { eachLine, plainToolActivity, spawnClaude, NO_TIMER_TOOLS } from './claude.js';
import { stepsFromLog } from './console.js';
import { limitedModel } from './continue.js';
import { sizeOf } from './diskUse.js';
import { git } from './git.js';
import { ALLOWED_TOOLS } from './jobs.js';
import { MAX_REQUEST, cleanName, makePrompt, makeSystemPrompt, readResult } from './makeFiles.js';
import { openFile, showInFolder } from './openFile.js';
import { outputsDir, isThrowaway } from './outputs.js';
import { envHow, envPrefixes, envProcess, withoutEnvFolder } from './projectEnv.js';
import { installInCopies, withoutNodeModules } from './nodeInstall.js';
import { varsNote, withVars } from './projectVars.js';
import { hideSecretsEnv } from './hideOutput.js';
import { ownImports, importEnv, importNote } from './ownImports.js';
import { mainPaths, mainPathsNote, mainPathsWarning } from './mainPaths.js';
import { binFor, moveToBin } from './recycleBin.js';
import { runDepsPrompt } from './runDeps.js';
import { withDepEnv } from './runDepAdapters.js';
import { pathsNote } from './pathDeps.js';
import { projectTools } from './toolchains.js';
import { limitResetsAt, looksRateLimited } from './tasks.js';

// Files Claude makes for the person by itself (a PowerPoint deck, a report, a chart), with no branch and nothing to merge.
//
// One deliverable ("Q4 deck") is one job with a history: run 1, run 2, … The person starts the first run from a card in
// a chat (see Chats.startFiles); every change they ask for is a new run. In a run, Claude works headless with the tools
// and the account, model and usage limits of a job that builds a branch (see jobs.js), in a scratch folder in Branch
// Space's own data folder that holds a separate copy of the project. That copy only guards against accidental changes
// (Claude runs commands on this computer as the person, so it isn't a sandbox): it is a clone of its own, not a worktree, so
// even a commit or a new branch made there never reaches the project, and it is thrown away after the run.
//
// In the project's data folder, under `made/`:
//   files/<name>-<id>/Run 2/   the finished files of run 2, the person's to keep. Nothing here ever changes or removes
//                              them, apart from the person removing the deliverable and ticking them (to the computer's bin).
//   kept/<id>/run-2/           what Claude kept from making them (`work/`: its scripts; `files/`: of a run that didn't
//                              finish, what there was by then), so a later run can start from there.
//   previews/<id>/run-2/       pictures of the finished files, for the card.
//   logs/<id>-run-2.jsonl      what Claude did, step by step.
//   scratch/<id>/              the scratch folder while a run goes on. Always the same place for one deliverable: Claude
//                              Code finds an earlier conversation only from the folder it was in.
//
// A run starts from a copy of the files of an earlier one (the latest finished, unless the person said which) and
// continues a copy of that run's conversation, so each run has its own conversation and files, and any run can be gone
// back to. The records are in `made-files.json`. However many runs there are, none is ever dropped by itself.

/** Pictures shown of one run, and finished files listed on its record (more stay in the folder, and are counted). */
export const MAX_PREVIEWS = 30;
export const MAX_FILES = 200;
/** What is kept of Claude's working files per run, at most, and of one file. */
const KEEP_BYTES = 100 * 1024 * 1024;
const KEEP_FILE_BYTES = 25 * 1024 * 1024;
/** The most copied of what git doesn't keep (data, settings) that the person brings along into branch copies. */
const BRING_BYTES = 500 * 1024 * 1024;
const PREVIEW_BYTES = 15 * 1024 * 1024;
/** How long Claude gets to end by itself after Stop. */
const STOP_MS = 5000;

const PREVIEW = /\.(png|jpe?g|webp|gif)$/i;
/** Files that lie around in a folder without being anybody's result (an open document's lock, the system's own). */
const JUNK = /^(\.DS_Store|Thumbs\.db|desktop\.ini|\.~lock\..*#|~\$.*)$/i;
/** Kinds of files whose look matters: for these, "checked" is only believed when Claude opened a picture. */
const LOOKS = /\.(pptx?|odp|key|docx?|odt|pdf|html?|png|jpe?g|gif|webp|svg|xlsx?|ods)$/i;

const KINDS = {
  image: /\.(png|jpe?g|gif|webp|svg)$/i, pdf: /\.pdf$/i, slides: /\.(pptx?|odp|key)$/i, document: /\.(docx?|odt|rtf)$/i, sheet: /\.(xlsx?|ods|csv|tsv)$/i,
  page: /\.html?$/i, text: /\.(txt|md|json|ya?ml)$/i,
};
export const kindOf = (name) => Object.keys(KINDS).find((k) => KINDS[k].test(name)) ?? 'other';

const newId = () => `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const natural = (a, b) => a.localeCompare(b, 'en', { numeric: true });

/** A name as a folder of its own: letters and digits of any script, spaces as dashes. */
export function folderName(name, id) {
  const slug = cleanName(name).normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return `${slug || 'files'}-${String(id).split('-').at(-1)}`;
}

/** Every plain file under `dir`, links left out, as [{ path (with /), size, mtime }], in a natural order. */
async function filesIn(dir, { junk = false } = {}) {
  const out = [];
  const walk = async (rel) => {
    const entries = await fsp.readdir(path.join(dir, rel), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r);
      else if (e.isFile() && (junk || !JUNK.test(e.name))) {
        const st = await fsp.lstat(path.join(dir, r)).catch(() => null);
        if (st) out.push({ path: r, size: st.size, mtime: Math.round(st.mtimeMs) });
      }
    }
  };
  await walk('');
  return out.sort((a, b) => natural(a.path, b.path));
}

/** Move one file, also to another disk. */
async function moveFile(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try {
    await fsp.rename(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await fsp.copyFile(from, to);
    await fsp.rm(from, { force: true });
  }
}

const gone = (dir) => fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});

/** Links among the finished files become the files they lead to, as long as those lie in `inside`; others go. */
async function settleLinks(dir, inside) {
  const root = await fsp.realpath(inside).catch(() => inside);
  const walk = async (at) => {
    for (const e of await fsp.readdir(at, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(at, e.name);
      if (e.isDirectory()) await walk(full);
      if (!e.isSymbolicLink()) continue;
      const real = await fsp.realpath(full).catch(() => null);
      const st = real && (await fsp.stat(real).catch(() => null));
      await fsp.rm(full, { force: true });
      if (st?.isFile() && real.startsWith(root + path.sep)) await fsp.copyFile(real, full);
    }
  };
  await walk(dir);
}

/**
 * A copy of the project at `dir`, as it is at commit `sha`: a clone of its own with no way back (no remote), so nothing
 * done there reaches the project in `from`. It shares no branches with it, unlike the worktrees branches are built in.
 */
export async function copyProject(from, dir, sha) {
  await git(['clone', '--local', '--no-checkout', '--quiet', '--', from, dir]);
  // (Big files kept with Git LFS lie beside the project's own history: read from there, as a worktree would.)
  const { stdout } = await git(['rev-parse', '--git-common-dir'], { cwd: from, allowFail: true });
  const lfs = stdout.trim() && path.resolve(from, stdout.trim(), 'lfs');
  if (lfs && fs.existsSync(lfs)) await git(['config', 'lfs.storage', lfs], { cwd: dir, allowFail: true });
  await git(['remote', 'remove', 'origin'], { cwd: dir, allowFail: true });
  await git(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', sha], { cwd: dir });
}

/** The first of `names` found on the PATH (or at one of `places`), as its full path, or null. */
function findProgram(names, places = [], env = process.env) {
  const ends = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)) {
    for (const n of names) {
      for (const end of ends) {
        const full = path.join(dir, n + end);
        if (fs.statSync(full, { throwIfNoEntry: false })?.isFile()) return full;
      }
    }
  }
  return places.find((p) => p && fs.existsSync(p)) ?? null;
}

/** The programs on this computer that help to look at a finished file: { office, pdf, browser }, each a path or null. */
export function findHelpers(env = process.env) {
  const win = [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean);
  return {
    office: findProgram(['soffice', 'libreoffice'], ['/Applications/LibreOffice.app/Contents/MacOS/soffice', ...win.map((p) => path.join(p, 'LibreOffice', 'program', 'soffice.exe'))], env),
    pdf: findProgram(['pdftoppm'], ['/opt/homebrew/bin/pdftoppm', '/usr/local/bin/pdftoppm'], env),
    browser: findProgram(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'msedge', 'microsoft-edge'],
      ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ...win.map((p) => path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe'))], env),
  };
}

/**
 * A Claude left running by an app that went away without stopping it: ended, so it doesn't go on working in a scratch
 * folder the next run needs. Only when process `pid` really is one working in `scratch` (its command line says so).
 */
function endLeftover(pid, scratch) {
  if (!pid || process.platform === 'win32') return;
  try {
    const line = process.platform === 'linux'
      ? fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      : execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 });
    if (line.includes(scratch)) process.kill(pid, 'SIGTERM');
  } catch {
    /* not there any more */
  }
}

/** Why a run ended without finished files, in plain words: { error, limit: { resetsAt, model } | null }. */
export function whyNotFinished(text, { exitCode = null } = {}) {
  const said = String(text ?? '').trim();
  if (/overloaded|too many requests|\b429\b|\b529\b/i.test(said) && !/usage limit|limit reached|(reached|hit) your/i.test(said)) {
    return { error: 'Claude was too busy to go on, so it stopped before it was finished. What it had so far is kept: press "Try again" in a little while.', limit: null };
  }
  if (looksRateLimited(said)) {
    const model = limitedModel(said);
    return {
      error: `Claude's usage limit${model ? ` for ${model[0].toUpperCase()}${model.slice(1)}` : ''} is used up, so it stopped before it was finished. What it had so far is kept: press "Try again" once Claude can work again.`,
      limit: { resetsAt: limitResetsAt(said), model },
    };
  }
  return { error: said ? `Claude stopped before it was finished: ${said.slice(0, 600)}` : `Claude stopped unexpectedly${exitCode == null ? '' : ` (exit code ${exitCode})`} before it was finished.`, limit: null };
}

// What is saved of a run. (`by`: 'chat' or 'person', who wrote the request; `from`: the run whose files it started from;
// `resumed`: whether Claude's earlier conversation went on; `told`: the chat's Claude has heard how it ended.)
const SAVED_RUN = ['n', 'request', 'by', 'from', 'retryOf', 'attachments', 'branch', 'sha', 'status', 'startedAt', 'endedAt', 'summary', 'problems', 'checked', 'notChecked',
  'needs', 'error', 'limit', 'files', 'moreFiles', 'previews', 'sessionId', 'resumed', 'costUsd', 'modelUsed', 'pid', 'told'];

/**
 * The files Claude made for the person in one project. Each deliverable: { id, n (its number, "2", never reused), name,
 * branch, chat: { id, branch } it was asked for in, tab: its Console tab or null, folder, createdAt, runs }.
 *
 * Emits 'made' with a deliverable's view whenever it changes, 'run' with its id when a new run starts, 'started' and 'ended'
 * with (view, run), and 'gone' with its id when it was removed for good.
 *
 * Options: `projectEnv()`: how the project's code runs (see effectiveEnv), as for chats; `projectVars()`: the person's
 * own environment variables for the project (see projectVars.js), set for Claude here too; `bin`: the Claude to start;
 * `now`, `binOptions` (see binFor), `opener` ({ open, show }) and `helpers` (see findHelpers): for tests.
 */
export class Deliverables extends EventEmitter {
  constructor(repo, dataDir, { bin, projectEnv = () => null, projectVars = () => [], now = () => Date.now(), binOptions = {}, opener = { open: openFile, show: showInFolder }, helpers = findHelpers, runDeps = null, installRun = undefined } = {}) {
    super();
    // (`runDeps`: the project's RunDeps, so the copy gets the other projects and relative path dependencies as a branch's
    // copy does; project.js sets it once made.)
    Object.assign(this, { repo, dataDir, bin, projectEnv, projectVars, now, binOptions, opener, helpers, runDeps, installRun });
    this.root = path.join(dataDir, 'made');
    this.file = path.join(dataDir, 'made-files.json');
    this.items = new Map();
    this.lastN = 0;
    this.children = new Map(); // id -> the Claude at work on it
    this.settling = new Map(); // id -> what is still being put away from an earlier run (awaited before the next)
    this.load();
  }

  load() {
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return;
    }
    this.lastN = Number(saved?.lastN) || 0;
    let cut = false;
    for (const d of Array.isArray(saved?.made) ? saved.made : []) {
      if (!d?.id || !/^[\w-]+$/.test(d.id) || !Array.isArray(d.runs) || !d.runs.length) continue;
      this.items.set(d.id, d);
      this.lastN = Math.max(this.lastN, d.n ?? 0);
      for (const r of d.runs) {
        if (r.status !== 'running') continue;
        endLeftover(r.pid, this.scratch(d));
        Object.assign(r, { status: 'interrupted', endedAt: this.now(), pid: undefined, error: 'Branch Space was closed or restarted while Claude was working on this, so it was cut off. What it had so far is kept: press "Try again" to carry on.' });
        this.settle(d.id, () => this.putAway(d, r));
        cut = true;
      }
    }
    if (cut) this.save();
  }

  save() {
    const run = (r) => Object.fromEntries(SAVED_RUN.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const text = JSON.stringify({ lastN: this.lastN, made: [...this.items.values()].map((d) => ({ ...d, runs: d.runs.map(run) })) }, null, 1);
      // (Written beside it first: a crash half-way never costs the list of what was made.)
      fs.writeFileSync(`${this.file}.tmp`, text);
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch {
      /* kept in memory; saved next time */
    }
  }

  // ---- where things are ------------------------------------------------------------------------------------------
  folder(d, n = null) {
    const own = path.join(this.root, 'files', d.folder);
    return n === null ? own : path.join(own, `Run ${n}`);
  }

  kept(d, n) {
    return path.join(this.root, 'kept', d.id, `run-${n}`);
  }

  previews(d, n) {
    return path.join(this.root, 'previews', d.id, `run-${n}`);
  }

  log(d, n) {
    return path.join(this.root, 'logs', `${d.id}-run-${n}.jsonl`);
  }

  scratch(d) {
    return path.join(this.root, 'scratch', d.id);
  }

  // ---- looking at them -------------------------------------------------------------------------------------------
  /** A deliverable as the page sees it. */
  view(d) {
    if (!d) return null;
    const runs = d.runs.map((r) => {
      const { sessionId, pid, told, gotWork, looked, toldAt, ...rest } = r;
      return { ...rest, stopping: !!r.stopping, activity: r.status === 'running' ? r.activity ?? null : null, hasLog: fs.existsSync(this.log(d, r.n)) };
    });
    return { id: d.id, n: d.n, name: d.name, branch: d.branch, chat: d.chat, tab: d.tab ?? null, createdAt: d.createdAt, folder: this.folder(d), runs };
  }

  list() {
    return [...this.items.values()].sort((a, b) => a.n - b.n).map((d) => this.view(d));
  }

  get(id) {
    return this.view(this.items.get(id));
  }

  mustGet(id) {
    const d = this.items.get(id);
    if (!d) throw new Error('These files were removed from Branch Space');
    return d;
  }

  mustGetRun(d, n) {
    const r = d.runs.find((x) => x.n === Number(n));
    if (!r) throw new Error(`There is no run ${n} of "${d.name}"`);
    return r;
  }

  /** The deliverable with number `n` (what the chat's Claude calls it by), or null. */
  byNumber(n) {
    return this.get([...this.items.values()].find((d) => d.n === n)?.id);
  }

  /** The ids of the runs of `id`, as its Console tab lists them. */
  runIds(id) {
    return (this.items.get(id)?.runs ?? []).map((r) => `${id}:${r.n}`);
  }

  isRunning(id) {
    return this.items.get(id)?.runs.at(-1)?.status === 'running';
  }

  get runningCount() {
    return [...this.items.keys()].filter((id) => this.isRunning(id)).length;
  }

  /** Those asked for in chat `chatId` that aren't in the Console. */
  forChat(chatId) {
    return [...this.items.values()].filter((d) => chatId && d.chat?.id === chatId && !d.tab).sort((a, b) => a.n - b.n);
  }

  chatBusy(chatId) {
    return this.forChat(chatId).filter((d) => this.isRunning(d.id)).length;
  }

  /** Something about `d` changed: saved (unless only what Claude is doing right now did), and the page is told. */
  changed(d, { quiet = false } = {}) {
    if (!quiet) this.save();
    if (this.items.get(d.id) === d) this.emit('made', this.view(d));
  }

  /** Deliverable `id` is in Console tab `tab` from now on (null: not any more). */
  setTab(id, tab) {
    const d = this.mustGet(id);
    if ((d.tab ?? null) === tab) return;
    d.tab = tab;
    this.changed(d);
  }

  /** The chat's Claude has heard how these runs ended (`runs`: [{ id, n }]), so they aren't new to it any more. */
  markTold(runs) {
    let any = false;
    for (const { id, n } of runs) {
      const r = this.items.get(id)?.runs.find((x) => x.n === n);
      if (!r || r.status === 'running' || r.told) continue;
      r.told = true;
      any = true;
    }
    if (any) this.save();
  }

  /**
   * Run `n` of `id` when its end is worth a note from Claude in the chat: it finished, or failed by itself. Not one the
   * person stopped (they know), one cut off by a restart, one that ended because Claude's usage limit is used up (Claude
   * couldn't write the note either), or one Claude has heard about already. Null when it isn't.
   */
  news(id, n) {
    const r = this.items.get(id)?.runs.find((x) => x.n === n);
    return r && !r.told && (r.status === 'done' || (r.status === 'failed' && !r.limit)) ? r : null;
  }

  /** The run whose request run `n` of `id` carries out: itself, or the first one "Try again" went on from. */
  firstTry(id, n) {
    const runs = this.items.get(id)?.runs ?? [];
    let r = runs.find((x) => x.n === n);
    while (r?.retryOf && r.retryOf < r.n) r = runs.find((x) => x.n === r.retryOf);
    return r ?? null;
  }

  /** Do `work` on deliverable `id` after whatever is still being put away for it. */
  settle(id, work) {
    const next = (this.settling.get(id) ?? Promise.resolve()).then(work).catch(() => {});
    this.settling.set(id, next);
    next.then(() => this.settling.get(id) === next && this.settling.delete(id));
    return next;
  }

  // ---- runs --------------------------------------------------------------------------------------------------------
  /** Something new to make, approved by the person: its first run starts. Returns its view. */
  create({ name, prompt, branch, chat = null, attachments = [] }) {
    const request = this.request(prompt);
    const id = newId();
    const title = cleanName(name) || 'Files';
    const d = { id, n: ++this.lastN, name: title, branch, chat, tab: null, folder: folderName(title, id), createdAt: this.now(), runs: [] };
    this.items.set(id, d);
    this.start(d, { request, by: 'chat', attachments });
    return this.view(d);
  }

  request(text) {
    const s = String(text ?? '').trim();
    if (!s) throw new Error('Write what should be different');
    if (s.length > MAX_REQUEST) throw new Error('That is too long');
    return s;
  }

  mustBeFree(d) {
    if (this.isRunning(d.id)) throw new Error(`Claude is still working on "${d.name}". Wait for it to finish, or stop it first.`);
    if (d.removing) throw new Error('These files are being removed right now.');
  }

  /**
   * The person asks for a change to `id` (`by`: 'person' in the app, or 'chat' when Claude wrote it down there and the
   * person approved it): a new run, starting from the files of run `from`, or of the latest finished run. Refused while
   * a run is going on. Returns its view.
   */
  change(id, { request, from = null, by = 'person', attachments = [] }) {
    const d = this.mustGet(id);
    this.mustBeFree(d);
    const text = this.request(request);
    const base = from != null ? this.mustGetRun(d, from) : d.runs.findLast((r) => r.status === 'done') ?? null;
    if (base && base.status !== 'done') throw new Error(`Run ${base.n} has no finished files to start from`);
    if (base && !fs.existsSync(this.folder(d, base.n))) throw new Error(`The files of run ${base.n} aren't there any more. Pick another run to start from.`);
    this.start(d, { request: text, by, from: base?.n ?? null, attachments, goesOn: base ?? d.runs.at(-1) });
    return this.view(d);
  }

  /** "Try again" on run `n` of `id`, which didn't finish: a new run with the same request, carrying on where it stopped. */
  retry(id, n) {
    const d = this.mustGet(id);
    this.mustBeFree(d);
    const r = this.mustGetRun(d, n);
    if (r.status === 'done') throw new Error(`Run ${r.n} finished. Ask for a change instead.`);
    this.start(d, { request: r.request, by: r.by, from: r.from ?? null, attachments: r.attachments ?? [], goesOn: r, retryOf: r });
    return this.view(d);
  }

  /** Begin the next run of `d`. `goesOn`: the run whose conversation and working files it goes on from, if any. */
  start(d, { request, by, from = null, attachments = [], goesOn = null, retryOf = null }) {
    const before = d.runs.at(-1) ?? null;
    const r = {
      n: (before?.n ?? 0) + 1, request, by, from, ...(retryOf ? { retryOf: retryOf.n } : {}), ...(attachments.length ? { attachments } : {}), branch: d.branch, sha: null,
      status: 'running', startedAt: this.now(), endedAt: null, activity: 'Getting a copy of the project ready…', summary: '', problems: [], files: [], previews: [],
    };
    d.runs.push(r);
    this.changed(d);
    this.emit('run', d.id);
    this.emit('started', this.view(d), r);
    this.settle(d.id, () => this.prepare(d, r, { goesOn, before })
      .then((how) => (r.stopping ? this.finish(d, r, {}) : this.work(d, r, how)))
      .catch((err) => this.finish(d, r, { problem: `The scratch folder couldn't be made ready: ${err.message}` })));
  }

  /** Make the scratch folder of run `r` ready: the copy of the project, the files it starts from, and what was kept. */
  async prepare(d, r, { goesOn, before }) {
    const scratch = this.scratch(d);
    const at = (name) => path.join(scratch, name);
    await fsp.rm(scratch, { recursive: true, force: true, maxRetries: 3 });
    for (const name of ['files', 'work', 'previews']) await fsp.mkdir(at(name), { recursive: true });
    // (Its branch may be gone since: then the version the last run had, as long as the project still has it, or the main line.)
    const tries = [d.branch, before?.sha, 'HEAD'].filter(Boolean);
    for (const ref of tries) {
      r.sha = await this.repo.resolve(ref).catch(() => null);
      if (!r.sha) continue;
      r.branch = ref === d.branch ? d.branch : null;
      break;
    }
    if (!r.sha) throw new Error('the project has no saved version to copy');
    await copyProject(this.repo.path, at('project'), r.sha);
    const left = await this.bringCopies(at('project'));
    const deps = await this.depsFor(r, at('project'));
    const base = r.from != null ? d.runs.find((x) => x.n === r.from) : null;
    const keptFrom = goesOn ? this.kept(d, goesOn.n) : null;
    const copy = async (from, to) => fs.existsSync(from) && fsp.cp(from, to, { recursive: true, preserveTimestamps: true });
    if (r.retryOf && fs.existsSync(path.join(keptFrom, 'files'))) await copy(path.join(keptFrom, 'files'), at('files'));
    else if (base) await copy(this.folder(d, base.n), at('files'));
    if (keptFrom) await copy(path.join(keptFrom, 'work'), at('work'));
    return { goesOn, base, before, left, deps };
  }

  /**
   * What Claude's commands in the copy of the project at `folder` use from other projects, as in a branch's copy (see
   * RunDeps.prepare): the branches chosen for the run's branch, and relative path dependencies (`../lib`), which lead
   * nowhere from the scratch folder, pointed where they lead from the project folder. Kept on the run (not saved) while
   * it goes on, so none of it is tidied away meanwhile. Null without RunDeps or with nothing to get ready.
   */
  async depsFor(r, folder) {
    if (!this.runDeps) return null;
    const got = await this.runDeps.prepareOrOwn(r.branch ?? null, { folder });
    r.depsHeld = [...(got.used ?? []).flatMap((u) => [u.copy, ...(u.setups ?? [])]), ...(got.paths?.setups ?? [])].filter(Boolean);
    // (The copies of other projects' Node branches get their packages from their own lock files, as for a branch's
    // commands, see installInCopies; one that couldn't is said to Claude with the rest.)
    const failed = (await installInCopies(got.used, { env: { ...process.env, ...envProcess(this.env()) }, run: this.installRun })).filter((d) => !d.installed);
    if (failed.length) {
      const said = failed.map((d) => `The packages of ${d.name}'s branch ${d.use} couldn't be installed in its copy (${d.skipped === 'no-tool' ? "its package manager isn't on PATH" : 'the install failed'}), so loading it may fail.`).join(' ');
      got.warning = [got.warning, said].filter(Boolean).join(' ');
    }
    return got.used?.length || got.paths || got.warning ? got : null;
  }

  /** The copies of other projects and the setups running runs use (see depsFor). */
  inUse() {
    return [...this.items.values()].flatMap((d) => d.runs.filter((r) => r.status === 'running').flatMap((r) => r.depsHeld ?? []));
  }

  /**
   * What the person brings along into branch copies and git doesn't keep (data, settings; see bringAlong.js), copied into
   * `project`. Never linked, as a branch's copy does for folders: what runs here must not write into the real ones.
   * Returns the ones left out because they are too big to copy.
   */
  async bringCopies(project) {
    const left = [];
    let room = BRING_BYTES;
    for (const item of withoutNodeModules(withoutEnvFolder(readBringAlong(this.dataDir), this.env()), this.repo.path) ?? []) {
      const to = path.join(project, item.path);
      const from = await fsp.realpath(path.join(this.repo.path, item.path)).catch(() => null);
      if (!from || fs.existsSync(to)) continue;
      const size = await sizeOf(from);
      if (size > room) {
        left.push(item.path);
        continue;
      }
      room -= size;
      await fsp.cp(from, to, { recursive: true, preserveTimestamps: true, filter: async (p) => !(await fsp.lstat(p)).isSymbolicLink() }).catch(() => left.push(item.path));
    }
    return left;
  }

  env() {
    try {
      return this.projectEnv() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Whether Python in the copy of the project at `folder` (run with `env`, see env()) would load the project's package
   * from the person's own project folder, and the copy's folders that fix it (see ownImports.js): { roots, warning, names }.
   */
  importsOf(folder, env) {
    return ownImports({ env, projectPath: this.repo?.path ?? null, folder });
  }

  /**
   * The extra environment for Claude making the files: the project's own (see envProcess), the copy's own code first
   * on PYTHONPATH when the project is installed editable from the person's folder (`imports` from importsOf). pip
   * refuses to install outside an environment made for it (not into the person's own Python), and git doesn't look
   * further up than the scratch folder, in case it lies inside somebody's repository.
   */
  claudeEnv(env, imports, scratch, deps = null) {
    const out = { ...envProcess(env), PIP_REQUIRE_VIRTUALENV: '1', GIT_CEILING_DIRECTORIES: path.dirname(scratch) };
    // (The copy's own code first, then the copies of the other projects' chosen branches, see depsFor.)
    const roots = [...(imports?.roots ?? []), ...(deps?.roots ?? [])];
    if (roots.length) Object.assign(out, importEnv(roots));
    // (Then the person's own variables, which win, except what Claude itself reads, see withVars, and over what points
    // commands at the other projects and path dependencies: NODE_OPTIONS, GOFLAGS, CARGO_HOME, UV_PROJECT…)
    // (Secret values are hidden in what Claude's commands print back to it, see hideOutput.js.)
    const vars = this.vars();
    return hideSecretsEnv(withDepEnv(withVars(out, vars, { claude: true }), deps?.env ?? null), vars, { dataDir: this.dataDir });
  }

  /** The person's own environment variables for the project (the `projectVars` option), or [] when they can't be read. */
  vars() {
    try {
      return this.projectVars() ?? [];
    } catch {
      return [];
    }
  }

  /** The runs that led to run `r` of `d`, oldest first, for when Claude's conversation can't be picked up again. */
  history(d, r, goesOn) {
    const out = [];
    for (let at = goesOn; at && out.length < 20;) {
      out.unshift({ n: at.n, request: at.request, summary: at.summary });
      const up = at.from ?? at.retryOf ?? null;
      at = up != null && up < at.n ? d.runs.find((x) => x.n === up) : null;
    }
    return r.retryOf ? out.filter((h) => h.n !== r.retryOf) : out;
  }

  /** The files attached to the runs that led to run `r` (see history), without those attached to `r` itself. */
  earlierAttachments(d, r, goesOn) {
    const led = new Set(this.history(d, r, goesOn).map((h) => h.n));
    const own = new Set((r.attachments ?? []).map((a) => a.id));
    return allAttachments(...d.runs.filter((x) => led.has(x.n)).map((x) => x.attachments ?? [])).filter((a) => !own.has(a.id));
  }

  /** Start Claude on run `r`, in its scratch folder: first going on with the earlier conversation, else in a fresh one. */
  work(d, r, how, { fresh = false } = {}) {
    const { goesOn, base, before, left, deps = null } = how;
    const scratch = this.scratch(d);
    const env = this.env();
    const resume = !fresh && goesOn?.sessionId ? goesOn.sessionId : null;
    const folders = Object.fromEntries(['project', 'files', 'work', 'previews'].map((k) => [k, path.join(scratch, k)]));
    // A project installed editable from the person's own folder loads the copy's code instead (see ownImports.js),
    // so the files come from the version they say they used.
    const imports = this.importsOf(folders.project, env);
    // (And the person's variables may name the project folder by an absolute path, see mainPaths.js.)
    const vars = this.vars();
    const paths = mainPaths({ vars, folder: folders.project, projectPath: this.repo?.path ?? null, dataDir: this.dataDir, envPrefixes: envPrefixes(env, this.repo?.path ?? null, { folder: folders.project }) });
    // (The other projects it uses and its relative path dependencies, see depsFor: said as for a task.)
    const depsLines = [...runDepsPrompt(deps?.used ?? [], deps?.paths?.warning && deps.warning === deps.paths.warning ? null : deps?.warning ?? null), pathsNote(deps?.paths, { who: 'what you run here' })].map((l) => l.trim()).filter(Boolean);
    const runs = [envHow(env, projectTools(folders.project)), varsNote(vars, { where: 'for you and what you run here', hidden: process.platform !== 'win32' }), importNote(imports, { who: 'what you run here' }), mainPathsNote(paths, { who: 'what you run here' }), ...depsLines].filter(Boolean).join(' ');
    const system = makeSystemPrompt({ folders: { scratch, ...folders }, branch: r.branch, sha: r.sha, helpers: this.helpers(), env: runs, left });
    const results = outputsDir(this.dataDir, d.branch);
    const earlier = goesOn ? this.earlierAttachments(d, r, goesOn) : [];
    // (A conversation that goes on knows of the earlier files already; a fresh one has to be told.)
    const attached = [
      attachmentsPrompt(this.dataDir, r.attachments, { intro: 'The person attached these files' }),
      resume ? '' : attachmentsPrompt(this.dataDir, earlier, { intro: 'The person attached these files to earlier requests' }),
    ].filter(Boolean).join('\n\n');
    const input = makePrompt({
      name: d.name, request: r.request, attached,
      base: base ? { n: base.n, files: (base.files ?? []).map((f) => f.path) } : null,
      latest: before?.n ?? null,
      retry: r.retryOf ? { stopped: 'the person stopped it', interrupted: 'the app was closed' }[goesOn.status] ?? (goesOn.limit ? 'the usage limit was used up' : 'something went wrong') : null,
      history: goesOn && !resume ? this.history(d, r, goesOn) : null,
    });
    const args = [
      '-p',
      // (Also for files that came with an earlier request: "make the logo bigger" may need it again.)
      ...(attached || earlier.length ? ['--add-dir', attachmentsDir(this.dataDir)] : []),
      // (What runs on the branch left as results may well be what the files are made from.)
      ...(fs.existsSync(results) ? ['--add-dir', results] : []),
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', 'acceptEdits',
      '--allowedTools', ALLOWED_TOOLS,
      // (No timers to wake itself later: a pending one keeps the process open after the files are made.)
      '--disallowedTools', NO_TIMER_TOOLS,
      // (No detaching or wait loops either: nothing would wake it again. Runs here can't hand a command over.)
      '--settings', jobSettings({ handOver: false }),
      '--append-system-prompt', fs.existsSync(results) ? `${system}\n\nResults kept from earlier runs of the project's code on this branch are in ${results}: read them when they are what the files are about, never change them.` : system,
      // (Always a copy of the conversation: going back to run 2 finds it as it was then, whatever came after.)
      ...(resume ? ['--resume', resume, '--fork-session'] : []),
    ];
    Object.assign(r, { activity: 'Starting Claude…', resumed: goesOn ? !!resume : undefined, gotWork: false, looked: 0 });
    // The same warning a command's card shows, so it isn't only Claude who is told (see importNote).
    r.codeWarning = [imports?.warning, imports?.sources, mainPathsWarning(paths), deps?.warning].filter(Boolean).join(' ') || undefined;
    let child;
    try {
      child = spawnClaude(args, { cwd: scratch, input, env: this.claudeEnv(env, imports, scratch, deps), bin: this.bin, use: 'build', project: this.repo?.path ?? null });
    } catch (err) {
      return this.finish(d, r, { problem: `Claude couldn't be started: ${err.message}` });
    }
    this.children.set(d.id, child);
    r.pid = child.pid;
    fs.mkdirSync(path.dirname(this.log(d, r.n)), { recursive: true });
    const log = fs.createWriteStream(this.log(d, r.n), { flags: 'a' });
    log.on('error', () => {});
    this.changed(d);
    const out = { text: null, isError: false, stderr: '', startError: null };
    child.stdout.on('data', (chunk) => log.write(chunk));
    eachLine(child.stdout, (line) => this.onEvent(d, r, line, out));
    child.stderr.on('data', (chunk) => {
      out.stderr = (out.stderr + chunk).slice(-4000);
    });
    child.on('error', (err) => {
      out.startError = err;
    });
    // (Stopped: something Claude started may still hold its output open; it isn't waited for.)
    child.on('exit', () => {
      if (!r.stopping) return;
      child.stdout?.destroy();
      child.stderr?.destroy();
    });
    return new Promise((resolve) => {
      child.on('close', (code) => {
        if (this.children.get(d.id) === child) this.children.delete(d.id);
        r.pid = undefined;
        log.end(() => {
          // The earlier conversation couldn't be picked up: once more, told what went before instead.
          const failed = out.text == null || out.isError || code !== 0;
          if (resume && failed && !r.gotWork && !out.startError && !r.stopping && !looksRateLimited(`${out.text ?? ''} ${out.stderr}`)) resolve(this.work(d, r, how, { fresh: true }));
          else resolve(this.finish(d, r, { ...out, code }));
        });
      });
    });
  }

  onEvent(d, r, line, out) {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev.type === 'assistant') {
      r.gotWork = true;
      for (const part of ev.message?.content ?? []) {
        if (part.type === 'text' && part.text.trim()) r.activity = part.text.trim().slice(0, 300);
        else if (part.type === 'tool_use') {
          r.activity = plainToolActivity(part);
          if (part.name === 'Read' && /\.(png|jpe?g|gif|webp|pdf)$/i.test(part.input?.file_path ?? '')) r.looked += 1;
        }
      }
      // (What Claude does can come fast: the page hears of it a few times a second at most.)
      if (this.now() - (r.toldAt ?? 0) > 250) {
        r.toldAt = this.now();
        this.changed(d, { quiet: true });
      }
    } else if (ev.type === 'system' && ev.subtype === 'init') {
      Object.assign(r, { sessionId: ev.session_id ?? r.sessionId, modelUsed: ev.model ?? r.modelUsed });
      this.changed(d); // (saved at once: after a crash, "Try again" goes on with this conversation)
    } else if (ev.type === 'result') {
      out.text = ev.result ?? '';
      out.isError = !!ev.is_error;
      r.sessionId = ev.session_id ?? r.sessionId;
      r.costUsd = ev.total_cost_usd ?? r.costUsd;
    }
  }

  /**
   * Run `r` has ended (`text`: Claude's last message; `problem`: it never got to start). Only a run that finished by
   * itself hands over files: they go to a folder of their own, so no run ever touches another's.
   */
  async finish(d, r, { text = null, isError = false, stderr = '', startError = null, code = null, problem = null }) {
    const said = readResult(text);
    let end;
    if (r.stopping) end = { status: 'stopped', error: 'You stopped this run before it was finished.' };
    else if (problem) end = { status: 'failed', error: problem };
    else if (startError) end = { status: 'failed', error: `Claude couldn't be started on this computer: ${startError.message}` };
    else if (text == null || isError || code !== 0) end = { status: 'failed', ...whyNotFinished((isError && text) || stderr, { exitCode: code }) };
    else {
      try {
        Object.assign(r, { summary: said.summary, problems: said.problems, needs: said.needs ?? undefined });
        // (Something missing, and the files are still those it started from: nothing was made, so nothing is handed over.)
        const same = await this.sameAsBase(d, r);
        if (said.needs && same) end = { status: 'failed', error: 'Claude couldn\'t do this, because something it needs is missing.' };
        else {
          Object.assign(r, await this.handOver(d, r));
          if (same && r.files.length) r.problems = [...r.problems, `Nothing in the files is different from run ${r.from}.`];
          end = r.files.length ? { status: 'done' }
            : { status: 'failed', error: said.needs ? 'Claude couldn\'t do this, because something it needs is missing.' : 'Claude ended without making a file.' };
        }
      } catch (err) {
        end = { status: 'failed', error: `Claude finished, but its files couldn't be saved: ${err.message}` };
      }
    }
    if (end.status === 'done') Object.assign(r, this.lookNote(r, said));
    // (Put away before it is said to have ended: the next run starts from what is kept here.)
    await this.putAway(d, r, { unfinished: end.status !== 'done' });
    Object.assign(r, end, { endedAt: this.now(), activity: undefined, stopping: undefined, told: false });
    if (d.dropEmpty && !d.runs.some((x) => x.status === 'done')) return this.drop(d);
    this.changed(d);
    this.emit('ended', this.view(d), r);
    return undefined;
  }

  /** Whether the files in the scratch folder are still exactly the ones run `r` started from. */
  async sameAsBase(d, r) {
    if (r.from == null) return false;
    const now = await filesIn(path.join(this.scratch(d), 'files'));
    const then = await filesIn(this.folder(d, r.from));
    return now.length === then.length && now.every((f, i) => f.path === then[i].path && f.size === then[i].size && f.mtime === then[i].mtime);
  }

  /** What the card says about whether Claude looked at the result: never more than it did. */
  lookNote(r, said) {
    if (said.notChecked) return { notChecked: said.notChecked, checked: undefined };
    if (!said.checked) return { notChecked: 'Claude didn\'t say whether it looked at the finished result.' };
    if (!r.looked && r.files.some((f) => LOOKS.test(f.path))) return { notChecked: 'Claude says it checked the result, but Branch Space didn\'t see it open a picture of it.' };
    return { checked: said.checked };
  }

  /** Move what run `r` made out of the scratch folder into the run's own folder: { files, moreFiles, previews }. */
  async handOver(d, r) {
    const from = path.join(this.scratch(d), 'files');
    await settleLinks(from, this.scratch(d));
    const all = await filesIn(from);
    const to = this.folder(d, r.n);
    for (const f of all) await moveFile(path.join(from, f.path), path.join(to, f.path));
    const pictures = (await filesIn(path.join(this.scratch(d), 'previews'))).filter((p) => PREVIEW.test(p.path) && p.size <= PREVIEW_BYTES && !p.path.includes('/'));
    const previews = [];
    for (const p of all.length ? pictures.slice(0, MAX_PREVIEWS) : []) {
      await moveFile(path.join(this.scratch(d), 'previews', p.path), path.join(this.previews(d, r.n), p.path));
      previews.push(p.path);
    }
    const files = all.slice(0, MAX_FILES).map((f) => ({ ...f, kind: kindOf(f.path) }));
    return { files, ...(all.length > files.length ? { moreFiles: all.length - files.length } : {}), previews };
  }

  /**
   * Tidy the scratch folder of run `r` away, keeping what a later run needs to go on: Claude's working files, and with
   * `unfinished` the files it had by then. Tools' own folders, downloads and very big files aren't kept.
   */
  async putAway(d, r, { unfinished = true } = {}) {
    const scratch = this.scratch(d);
    let room = KEEP_BYTES;
    for (const part of unfinished ? ['work', 'files'] : ['work']) {
      for (const f of await filesIn(path.join(scratch, part))) {
        if (isThrowaway(f.path) || /^(lo-profile|site-packages)\//.test(f.path) || /(^|\/)site-packages\//.test(f.path) || f.size > KEEP_FILE_BYTES || f.size > room) continue;
        room -= f.size;
        await moveFile(path.join(scratch, part, f.path), path.join(this.kept(d, r.n), part, f.path)).catch(() => {});
      }
    }
    await gone(scratch);
  }

  /** Stop the run going on for `id`. What Claude had by then is kept for "Try again"; earlier runs stay as they are. */
  stop(id) {
    const d = this.mustGet(id);
    const r = d.runs.at(-1);
    if (r.status !== 'running' || r.stopping) return this.view(d);
    r.stopping = true;
    r.activity = 'Stopping…';
    const child = this.children.get(id);
    if (child) {
      child.kill('SIGTERM');
      setTimeout(() => this.children.get(id) === child && child.kill('SIGKILL'), STOP_MS).unref?.();
    }
    this.changed(d, { quiet: true });
    return this.view(d);
  }

  stopAll() {
    for (const id of this.items.keys()) if (this.isRunning(id)) this.stop(id);
  }

  /**
   * Chat `chatId` is removed for good, and the person said to stop what runs there: so are its runs. One that never
   * finished any file then goes with the chat; the rest move to the Console (see Chats.rescueFiles).
   */
  endChat(chatId) {
    for (const d of this.forChat(chatId)) {
      if (!this.isRunning(d.id)) continue;
      d.dropEmpty = true;
      this.stop(d.id);
    }
  }

  /** Claude's steps in run `n` of `id`, for "What Claude did" (see console.js). */
  steps(id, n) {
    const d = this.mustGet(id);
    return stepsFromLog(this.log(d, this.mustGetRun(d, n).n));
  }

  // ---- the finished files: opening, previews, removing ------------------------------------------------------------
  /** `rel` in `root` as a real file that is really in there (through no link), or null. */
  real(root, rel) {
    try {
      const full = path.join(root, ...String(rel).split('/'));
      if (!fs.lstatSync(full).isFile()) return null;
      const real = fs.realpathSync(full);
      return real === path.join(fs.realpathSync(root), ...String(rel).split('/')) ? real : null;
    } catch {
      return null;
    }
  }

  /**
   * The full path of finished file `name` of run `n` of `id`: only one on that run's own record, and only where the record
   * says it is. Null when there is none such.
   */
  fileOf(id, n, name) {
    const d = this.items.get(id);
    const r = d?.runs.find((x) => x.n === Number(n));
    const f = typeof name === 'string' ? r?.files?.find((x) => x.path === name) : null;
    return f ? this.real(this.folder(d, r.n), f.path) : null;
  }

  /** The full path of preview picture `name` of run `n` of `id`, likewise. */
  previewOf(id, n, name) {
    const d = this.items.get(id);
    const r = d?.runs.find((x) => x.n === Number(n));
    return r?.previews?.includes(name) ? this.real(this.previews(d, r.n), name) : null;
  }

  mustFile(id, n, name) {
    this.mustGetRun(this.mustGet(id), n);
    const full = this.fileOf(id, n, name);
    if (!full) throw new Error('That file isn\'t there any more (it may have been moved, renamed or deleted)');
    return full;
  }

  async open(id, n, name) {
    await this.opener.open(this.mustFile(id, n, name));
  }

  async show(id, n, name) {
    await this.opener.show(this.mustFile(id, n, name));
  }

  /**
   * The files that may go to the computer's bin when `id` is removed, in the form the Console's removal window takes
   * (see JobFiles.offer): `made` the finished files as Claude left them, `appeared` those changed since (by the person,
   * say) and others in the same folders.
   */
  async offer(id) {
    const d = this.mustGet(id);
    const made = [];
    const appeared = [];
    const folders = [];
    for (const r of d.runs) {
      const dir = this.folder(d, r.n);
      const known = new Map((r.files ?? []).map((f) => [f.path, f]));
      const here = await filesIn(dir, { junk: true });
      if (here.length) folders.push(dir);
      for (const f of here) {
        const was = known.get(f.path);
        const row = { key: `${r.n}:${f.path}`, path: f.path, size: f.size, run: r.n, folder: folders.length - 1 };
        (was && was.size === f.size && was.mtime === f.mtime ? made : appeared).push(row);
      }
    }
    let bin = null;
    try {
      if (folders.length) binFor(folders[0], { ...this.binOptions, make: false });
    } catch (err) {
      bin = err.message;
    }
    return { deliverable: true, made, appeared, folders, leftOut: { changed: 0, tracked: 0 }, runs: d.runs.map((r) => ({ n: r.n, why: null, others: { jobs: [], claude: false }, unwatched: false })), bin };
  }

  /**
   * Remove `id` for good: the files `keys` (as `offer` named them) go to the computer's bin, the others stay where they
   * are, and its record, working files and previews go. When a file couldn't be moved it all stays, to try again. Returns
   * { removed: whether it went, moved, kept, gone, left: how many files stay, folder: where }.
   */
  async remove(id, keys = []) {
    const d = this.mustGet(id);
    this.mustBeFree(d);
    d.removing = true;
    try {
      await this.settling.get(id);
      const offer = await this.offer(id);
      const known = new Map([...offer.made, ...offer.appeared].map((f) => [f.key, f]));
      const picked = [...new Set(keys.map(String))];
      const moved = [];
      const kept = [];
      let missing = 0;
      if (picked.some((k) => !known.has(k) && !d.runs.some((r) => r.files?.some((f) => `${r.n}:${f.path}` === k)))) {
        throw new Error('One of these files isn\'t on the list any more. Nothing was deleted. Close this window and try again.');
      }
      let bin = null;
      if (picked.length && offer.folders.length) {
        try {
          bin = binFor(offer.folders[0], this.binOptions);
        } catch (err) {
          throw new Error(`${err.message} Nothing was deleted.`);
        }
      }
      for (const k of picked) {
        const f = known.get(k);
        const full = f && this.real(offer.folders[f.folder], f.path);
        if (!full) {
          missing += 1;
          continue;
        }
        try {
          moveToBin(full, bin);
          moved.push({ path: f.path, size: f.size });
        } catch (err) {
          kept.push({ path: f.path, why: ['EACCES', 'EPERM', 'EROFS', 'EBUSY'].includes(err.code) ? 'locked' : 'refused' });
        }
      }
      const left = offer.made.length + offer.appeared.length - moved.length - missing;
      if (!kept.length) await this.drop(d);
      return { removed: !kept.length, moved, kept, gone: missing, left: Math.max(0, left), folder: this.folder(d) };
    } finally {
      d.removing = undefined;
    }
  }

  /** Forget `d`, with Claude's working files, previews and logs. The finished files are never touched here. */
  async drop(d) {
    this.items.delete(d.id);
    this.save();
    this.emit('gone', d.id);
    for (const dir of [path.dirname(this.kept(d, 1)), path.dirname(this.previews(d, 1)), this.scratch(d)]) await gone(dir);
    for (const r of d.runs) await gone(this.log(d, r.n));
    // (Only folders with nothing left in them: rmdir refuses the others.)
    const empty = async (dir) => {
      for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) if (e.isDirectory()) await empty(path.join(dir, e.name));
      await fsp.rmdir(dir).catch(() => {});
    };
    await empty(this.folder(d));
  }
}
