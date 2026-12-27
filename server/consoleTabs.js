import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { RUNNING_CHARS, RUNNING_LINES, outputSoFar } from './chatRuns.js';
import { ownVarsWords } from './projectVars.js';
import { FRESH_CHARS, FRESH_LINES, SEEN_CHARS, SEEN_LINES, jobState, versionNote } from './chatJobs.js';
import { blankSecrets } from './secrets.js';

// The Console: one for the whole project, shown as a panel beside every chat, made of jobs (see chatJobs.js) from all
// branches and chats. Each tab is one job: its command, its live output and how it ended, as on a chat's card. A job
// gets there when the person moves it out of a chat ("Move to Console"), when Claude runs a command straight there
// (the person asked for it: ```run console```), or when the person types a command of their own ("New job").
//
// A tab keeps its runs as a history (run 1, run 2, …): "Re-run" runs the same command again on the latest commit of
// a branch (its own by default, or another, typically where Claude built a fix), and "Edit and re-run" changes the
// command first. Each run is a job of its own, with the commit of the code it ran on (branch, commit, and whether its
// folder had changes not yet committed), so earlier runs can be compared with later ones. Finished tabs can be
// closed; closed tabs are kept in a history the person can reopen, until there are too many (Settings → Chats and Console, MAX_CLOSED
// when nothing was chosen). Removing one for good can take the files its runs made along, to the computer's bin, when
// the person asks for it (see removeWithFiles); nothing else here ever touches those.
//
// A tab can also be about files Claude makes for the person (`made`: the deliverable's id, see deliverables.js) instead of
// a command: its runs are the deliverable's, kept there with their files. The limits here never apply to those: every
// run stays, closed ones are never dropped by themselves, and one goes only when the person removes it, after being asked
// about its files.
//
// Claude in any chat is told the Console's tabs with each message (see consoleNote), and may read every run's whole
// saved output.

/** Closed tabs kept to reopen unless Settings says otherwise (the oldest go first, with their runs' saved output), and runs kept per tab. */
export const MAX_CLOSED = 40;
export const MAX_RUNS = 30;
/** The longest name a tab may have. */
export const MAX_NAME = 40;
/** Closed tabs Claude is told about (a line each), and earlier runs per tab named for Claude. */
export const NOTE_CLOSED = 10;
export const NOTE_RUNS = 10;

const newId = () => `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** A tab's name as the person (or Claude) wrote it, made safe: one short line, or null when nothing is left. */
export function cleanTabName(name) {
  const s = String(name ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  return s || null;
}

/**
 * The order the open tabs are shown in, as ids: the saved one (`order`) without tabs that are gone, closed or listed
 * twice, then the open ones it doesn't mention, in the order they were opened. `tabs`: every tab, { id, n, closed }.
 */
export function tidyOrder(order, tabs = []) {
  const open = tabs.filter((t) => !t.closed).sort((a, b) => a.n - b.n).map((t) => t.id);
  const is = new Set(open);
  return [...new Set([...(Array.isArray(order) ? order : []).filter((id) => is.has(id)), ...open])];
}

/**
 * The Console's tabs. Each: { id, n (its number, "tab 3", never reused), name (or null), runs: [job ids, oldest
 * first], closed, openedAt, closedAt, from: { chat, branch } of the chat it came from, or null }.
 *
 * `order`: the open tabs' ids in the order they are shown, which the person can change (see move); a new tab, or a closed
 * one opened again, goes at the end. It is only how the tabs look: numbers, runs and the project's queue don't follow it.
 *
 * Emits 'tab' with a tab's view whenever it changes, 'tabGone' with its id when it goes for good, and 'order' with the
 * new order when a tab was moved.
 */
export class ConsoleTabs extends EventEmitter {
  constructor(dataDir, jobs, { now = () => Date.now(), keepClosed = () => MAX_CLOSED, made = null } = {}) {
    super();
    this.made = made; // the files Claude made (see deliverables.js), some of which are tabs here
    this.keepClosed = keepClosed;
    this.jobs = jobs;
    this.now = now;
    this.file = dataDir ? path.join(dataDir, 'console-tabs.json') : null;
    this.tabs = new Map();
    this.lastN = 0;
    this.order = [];
    this.removing = new Set(); // ids of tabs whose files are being moved to the bin right now
    this.load();
    // (The runs of open tabs are kept however old they are; a run that goes leaves its tab.)
    jobs.keeps = (j) => !!j.tab && this.tabs.get(j.tab)?.closed === false;
    jobs.on('gone', (id) => this.jobGone(id));
    made?.on('run', (id) => this.madeRun(id));
    made?.on('gone', (id) => this.madeGone(id));
  }

  load() {
    if (!this.file) return;
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return;
    }
    this.lastN = Number(saved?.lastN) || 0;
    for (const t of Array.isArray(saved?.tabs) ? saved.tabs : []) {
      if (!t?.id) continue;
      if (t.made) {
        if (!this.made?.get(t.made)) continue;
        this.tabs.set(t.id, { id: t.id, n: Number(t.n) || ++this.lastN, name: cleanTabName(t.name), made: t.made, runs: [], closed: !!t.closed, openedAt: t.openedAt ?? null, closedAt: t.closedAt ?? null, from: t.from ?? null });
        this.lastN = Math.max(this.lastN, Number(t.n) || 0);
        continue;
      }
      const runs = (Array.isArray(t.runs) ? t.runs : []).filter((id) => this.jobs.items.has(id));
      if (!runs.length) continue;
      this.tabs.set(t.id, { id: t.id, n: Number(t.n) || ++this.lastN, name: cleanTabName(t.name), runs, closed: !!t.closed, openedAt: t.openedAt ?? null, closedAt: t.closedAt ?? null, from: t.from ?? null, ...(t.byClaude ? { byClaude: true } : {}) });
      this.lastN = Math.max(this.lastN, Number(t.n) || 0);
    }
    this.order = tidyOrder(saved?.order, [...this.tabs.values()]);
  }

  /** Save the tabs and their order (first brought up to date with the tabs opened and closed since). */
  save() {
    this.order = tidyOrder(this.order, [...this.tabs.values()]);
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ lastN: this.lastN, order: this.order, tabs: [...this.tabs.values()] }, null, 1));
    } catch {
      /* kept in memory; saved next time */
    }
  }

  /** A tab as the page sees it. */
  view(t) {
    if (!t) return null;
    return { id: t.id, n: t.n, name: t.name, ...(t.made ? { made: t.made } : {}), ...(t.byClaude ? { byClaude: true } : {}), runs: t.made ? this.made.runIds(t.made) : [...t.runs], closed: t.closed, openedAt: t.openedAt, closedAt: t.closedAt, from: t.from };
  }

  /** Every tab, open and closed, in the order they were opened. */
  list() {
    return [...this.tabs.values()].sort((a, b) => a.n - b.n).map((t) => this.view(t));
  }

  get(id) {
    return this.view(this.tabs.get(id));
  }

  mustGet(id) {
    const t = this.tabs.get(id);
    if (!t) throw new Error('That Console tab isn\'t there any more');
    return t;
  }

  /** The tab job `jobId` is a run of, or null. */
  ofJob(jobId) {
    return this.view([...this.tabs.values()].find((t) => t.runs.includes(jobId)));
  }

  /** The latest run of tab `id` (a job's view), or null (also for one with files Claude made: those are no jobs). */
  latest(id) {
    const t = this.tabs.get(id);
    return t ? this.jobs.get(t.runs.at(-1)) : null;
  }

  /** Whether a run of tab `t` still runs, or waits in the project's queue. */
  busy(t) {
    if (t.made) return this.made.isRunning(t.made);
    return t.runs.some((id) => ['running', 'queued'].includes(this.jobs.items.get(id)?.status));
  }

  /** Whether a run of tab `id` still runs or waits in the queue (files Claude makes there: still being made). */
  isBusy(id) {
    const t = this.tabs.get(id);
    return t ? this.busy(t) : false;
  }

  /** How many of the Console's jobs run right now (terminals left out: see ChatJobs.runningCount). */
  get runningCount() {
    let n = 0;
    for (const t of this.tabs.values()) {
      for (const id of t.runs) {
        const j = this.jobs.items.get(id);
        if (j?.status === 'running' && !j.terminal) n++;
      }
    }
    return n;
  }

  /** A new tab's id, for a job to start in (see open). */
  newId() {
    return newId();
  }

  /**
   * Open a new tab (`id`, see newId, or a new one) for job `jobId`, which then belongs to it (moved there from a chat,
   * or started there). `name`: the tab's name, if any; `from`: { chat, branch } of the chat it came from; `byClaude`:
   * Claude ran it straight there (```run console```), so it isn't a tab the person chose to keep (until they run it
   * again or rename it). Returns it.
   */
  open({ id = null, jobId, name = null, from = null, byClaude = false }) {
    const j = this.jobs.items.get(jobId);
    if (!j) throw new Error('That job isn\'t there any more');
    const old = this.ofJob(jobId);
    if (old) return old;
    const t = { id: id ?? newId(), n: ++this.lastN, name: cleanTabName(name ?? j.name), runs: [jobId], closed: false, openedAt: this.now(), closedAt: null, from: from ?? null, ...(byClaude ? { byClaude: true } : {}) };
    this.tabs.set(t.id, t);
    if (j.tab !== t.id) this.jobs.setTab(jobId, t.id);
    this.save();
    this.emit('tab', this.view(t));
    return this.view(t);
  }

  /**
   * Open a tab for the files `madeId` (a deliverable, see deliverables.js), which then belongs to the Console; the one it
   * has already, opened again when it was closed. `closed`: put it straight among the closed ones. Returns it.
   */
  openMade(madeId, { from = null, closed = false } = {}) {
    const d = this.made?.get(madeId);
    if (!d) throw new Error('These files were removed from Branch Space');
    const old = this.ofMade(madeId);
    if (old) return closed ? old : this.reopen(old.id);
    const t = { id: newId(), n: ++this.lastN, name: cleanTabName(d.name), made: madeId, runs: [], closed, openedAt: this.now(), closedAt: closed ? this.now() : null, from };
    this.tabs.set(t.id, t);
    this.made.setTab(madeId, t.id);
    this.save();
    this.emit('tab', this.view(t));
    return this.view(t);
  }

  /** The tab of the files `madeId`, or null. */
  ofMade(madeId) {
    return this.view([...this.tabs.values()].find((t) => t.made === madeId));
  }

  /** A new run of the files `madeId` started: its tab, if it has one, shows it (a closed one opens again). */
  madeRun(madeId) {
    const t = this.tabs.get(this.ofMade(madeId)?.id);
    if (!t) return;
    Object.assign(t, { closed: false, closedAt: null });
    this.save();
    this.emit('tab', this.view(t));
  }

  /** The files `madeId` were removed for good: so is their tab. */
  madeGone(madeId) {
    const t = [...this.tabs.values()].find((x) => x.made === madeId);
    if (!t) return;
    this.tabs.delete(t.id);
    this.save();
    this.emit('tabGone', t.id);
  }

  /** Job `jobId` (started with `tab: id`) is the newest run of tab `id`: a re-run. A closed tab opens again. */
  addRun(id, jobId) {
    const t = this.mustGet(id);
    if (!t.runs.includes(jobId)) t.runs.push(jobId);
    if (this.jobs.items.get(jobId)?.tab !== id) this.jobs.setTab(jobId, id);
    t.closed = false;
    t.closedAt = null;
    delete t.byClaude; // (the person ran it again: they keep it)
    // (A long history keeps its newest runs; the oldest finished ones go, with their saved output.)
    while (t.runs.length > MAX_RUNS) {
      const oldest = t.runs.find((r) => !['running', 'queued'].includes(this.jobs.items.get(r)?.status));
      if (!oldest) break;
      t.runs = t.runs.filter((r) => r !== oldest);
      this.jobs.drop(oldest);
    }
    this.save();
    this.emit('tab', this.view(t));
    return this.view(t);
  }

  /** Close tab `id` once nothing runs there: it goes to the history of closed tabs, from where it can be reopened. */
  close(id) {
    const t = this.mustGet(id);
    if (this.busy(t)) throw new Error('It is still running. Stop it first, or wait for it to finish.');
    if (t.closed) return this.view(t);
    t.closed = true;
    t.closedAt = this.now();
    this.tidy();
    this.save();
    if (this.tabs.has(id)) this.emit('tab', this.view(t));
    return this.view(t);
  }

  /**
   * Close terminal tab `id` (see Chats.openTerminal): its shell is ended first, as closing a terminal window would. While
   * something still runs in it (or that can't be told), nothing happens without `sure`: { ask: what to ask the person }.
   * Otherwise { tab } once it is closed.
   */
  async closeTerminal(id, { sure = false } = {}) {
    const t = this.mustGet(id);
    const last = this.jobs.items.get(t.runs.at(-1));
    if (!last?.terminal) throw new Error('That tab is no terminal');
    if (last.status === 'running') {
      const busy = this.jobs.shellBusy(last.id);
      if (busy !== false && !sure) {
        return {
          ask: busy
            ? 'Something is still running in this terminal. Closing it ends that too.'
            : 'Something may still be running in this terminal. Closing it ends that too.',
        };
      }
      await this.jobs.endAndWait(last.id, { note: 'the terminal was closed' });
      if (this.busy(t)) throw new Error('The terminal hasn\'t ended yet. Try again in a moment.');
    }
    return { tab: this.close(id) };
  }

  /** Open closed tab `id` again. */
  reopen(id) {
    const t = this.mustGet(id);
    if (!t.closed) return this.view(t);
    t.closed = false;
    t.closedAt = null;
    this.save();
    this.emit('tab', this.view(t));
    return this.view(t);
  }

  /** Show open tab `id` just before open tab `before`, or after all the others (null). Returns the new order. */
  move(id, before = null) {
    if (this.mustGet(id).closed) throw new Error('That tab is closed. Open it again to move it.');
    if (before === id) return this.order;
    const order = this.order.filter((x) => x !== id);
    const at = before == null ? order.length : order.indexOf(before);
    if (at < 0) throw new Error('The tab next to that place was closed just now. Try again.');
    order.splice(at, 0, id);
    if (order.every((x, i) => x === this.order[i])) return this.order;
    this.order = order;
    this.save();
    this.emit('order', this.order);
    return this.order;
  }

  /** Give tab `id` a name (or none). */
  rename(id, name) {
    const t = this.mustGet(id);
    t.name = cleanTabName(name);
    delete t.byClaude; // (the person named it: they keep it)
    this.save();
    this.emit('tab', this.view(t));
    return this.view(t);
  }

  /**
   * Forget the closed tabs beyond the newest few Settings allows (MAX_CLOSED if unset), with their runs' saved output. Those
   * with files Claude made don't count and never go this way.
   */
  tidy() {
    let keep = Number(this.keepClosed());
    if (!Number.isInteger(keep) || keep < 0) keep = MAX_CLOSED;
    const closed = [...this.tabs.values()].filter((t) => t.closed && !t.made).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
    for (const t of closed.slice(keep)) this.drop(t.id);
    this.save();
  }

  /** Forget tab `id` for good, with its runs (none of them may still run). */
  drop(id) {
    const t = this.tabs.get(id);
    if (!t || t.made || this.busy(t)) return;
    this.tabs.delete(id);
    for (const r of t.runs) this.jobs.drop(r);
    this.save();
    this.emit('tabGone', id);
  }

  /**
   * Remove closed tab `id` for good, with its runs and their saved output. Open tabs and tabs with a run going are
   * refused. The files its runs made in the project stay (see removeWithFiles), as with every other way a tab goes.
   */
  remove(id) {
    const t = this.mustGet(id);
    if (!t.closed) throw new Error('Close this tab first; only closed tabs can be removed.');
    if (this.busy(t)) throw new Error('It is still running. Stop it first, or wait for it to finish.');
    if (t.made) throw new Error('This tab holds files Claude made. Remove it on its own, so you are asked about them.');
    this.drop(id);
    return id;
  }

  /**
   * Remove one run (`jobId`) of tab `id` for good: its job record and saved output go, and it leaves the tab's runs.
   * Refused while it runs or waits in the queue. When it was the tab's last run the tab goes too (open or closed), as a
   * tab left without runs always does (see jobGone). The files it made in the project stay. Returns { removed: the
   * run's id, tab: the tab's id, tabGone: whether the tab went with it }.
   */
  removeRun(id, jobId) {
    const t = this.mustGet(id);
    if (t.made) throw new Error('This tab holds files Claude made. Remove it on its own, so you are asked about them.');
    if (!t.runs.includes(jobId)) throw new Error('That run isn\'t in this job any more.');
    if (this.removing.has(id)) throw new Error('This job is being removed already.');
    const j = this.jobs.items.get(jobId);
    if (j?.status === 'queued') throw new Error('It is waiting in the queue. Take it out of the queue first.');
    if (j?.status === 'running') throw new Error('It is still running. Stop it first, or wait for it to finish.');
    // (Dropping the job tells this tab through jobGone, which takes the run out and the tab too when it was the last.)
    if (j) this.jobs.drop(jobId);
    else this.jobGone(jobId);
    return { removed: jobId, tab: id, tabGone: !this.tabs.has(id) };
  }

  /** The files the runs of tab `id` made that may be deleted with it (see offer in jobFiles.js), for "Also delete files". */
  async files(id) {
    if (this.mustGet(id).made) return this.made.offer(this.mustGet(id).made);
    return this.jobs.madeFiles(this.mustGet(id).runs);
  }

  /**
   * "Also delete files": move the files `keys` (as `files` named them) to the computer's bin, then remove closed tab `id`
   * for good. When some couldn't be moved, the tab stays, so the person can try again. Returns { removed: [the tab's id,
   * if it went], moved, kept, gone } (see remove in jobFiles.js); throws, with nothing deleted, when it can't be done now.
   */
  async removeWithFiles(id, keys = []) {
    const t = this.mustGet(id);
    if (!t.closed) throw new Error('Close this tab first; only closed tabs can be removed.');
    if (this.busy(t)) throw new Error('It is still running. Stop it first, or wait for it to finish.');
    if (this.removing.has(id)) throw new Error('This tab is being removed already.');
    if (t.made) {
      // (Its tab goes with it, see madeGone.)
      const done = await this.made.remove(t.made, keys);
      return { ...done, removed: done.removed ? [id] : [] };
    }
    this.removing.add(id);
    try {
      const done = await this.jobs.removeFiles(t.runs, keys);
      // (Opened again meanwhile, from another window: it stays.)
      const stays = done.kept.length > 0 || !this.tabs.get(id)?.closed || this.busy(t);
      return { ...done, removed: stays ? [] : [this.remove(id)] };
    } finally {
      this.removing.delete(id);
    }
  }

  /** Remove every closed tab for good (those with a run going, or with files Claude made, stay). Returns the ids removed. */
  removeClosed() {
    const gone = [];
    for (const t of [...this.tabs.values()]) {
      if (!t.closed || t.made || this.busy(t)) continue;
      this.drop(t.id);
      if (!this.tabs.has(t.id)) gone.push(t.id);
    }
    return gone;
  }

  /** Job `id` was forgotten (too old, say): it leaves its tab, and a tab left with no runs goes. */
  jobGone(id) {
    for (const t of [...this.tabs.values()]) {
      if (!t.runs.includes(id)) continue;
      t.runs = t.runs.filter((r) => r !== id);
      if (!t.runs.length) this.tabs.delete(t.id);
      this.save();
      if (this.tabs.has(t.id)) this.emit('tab', this.view(t));
      else this.emit('tabGone', t.id);
    }
  }
}

/**
 * Where the chat a Console run `j` came from is now (as runChat in web/src/consoleTabs.js works it out for the page):
 * { where: 'open' | 'closed' | 'gone', branch }, or null for a run that came from no chat. `chats`: the open chats,
 * each { id, branch, messages }; `archive`: the closed ones, each { id, branch }. 'open' when an open chat holds the
 * message with its command (the run's own chat first: one set up to run later moves along into the new chat when its
 * chat is closed with "New chat") or is the run's chat; 'closed' when its chat was closed with "New chat"; 'gone' when
 * it was removed.
 */
export function runChatWhere(j, chats = [], archive = []) {
  if (!j || j.source === 'person') return null;
  const id = j.runId ?? j.laterId ?? null;
  if (!id) return null;
  const role = j.runId ? 'run' : 'later';
  const chatId = j.chat?.id ?? null;
  const open = [...(chats ?? [])].filter(Boolean);
  const holds = (c) => (c.messages ?? []).some((m) => m.role === role && m.id === id);
  const holder = open.find((c) => chatId && c.id === chatId && holds(c)) ?? open.find(holds) ?? (chatId ? open.find((c) => c.id === chatId) : null);
  if (holder) return { where: 'open', branch: holder.branch };
  const closed = chatId ? (archive ?? []).find((c) => c.id === chatId) : null;
  if (closed) return { where: 'closed', branch: closed.branch };
  return { where: 'gone', branch: j.chat?.branch ?? j.branch ?? null };
}

/**
 * Who started a Console run, in words for Claude: the person, or which chat it came from (`j.fromChat`: see runChatWhere;
 * when not known, just "a chat").
 */
export function whoRan(j) {
  if (j.source === 'person') return 'the person ran it themselves';
  if (!j.runId && !j.laterId) return '';
  const later = !j.runId;
  const at = j.fromChat;
  if (at?.where === 'gone') return later ? 'set up to run by itself in a chat that was removed since' : 'approved in a chat that was removed since';
  const chat = at?.branch ? `${at.where === 'closed' ? 'an earlier, closed chat' : 'the chat'} about ${at.branch}` : 'a chat';
  return later ? `set up in ${chat} to run by itself` : `approved in ${chat}`;
}

/**
 * What Claude is told with every message about the Console (`tabs`: its open ones and the latest closed ones, each
 * { n, name, closed, runs: [job views, oldest first, each with `text`: the end of its output as plain text (only the
 * latest run of an open tab needs it), `file`: where its whole output is, `fresh`: it ended since Claude last heard,
 * `head`: its branch's commit now, `fromChat`: where the chat it came from is now, see runChatWhere] }): each tab's
 * command and runs, the commit each ran on, who started it (which chat) and how it went, with the
 * end of the latest run's output; and where every run's whole output is saved, so runs can be compared. '' when the
 * Console is empty.
 */
export function consoleNote(tabs = [], now = Date.now()) {
  const open = tabs.filter((t) => !t.closed && t.runs?.length);
  const closed = tabs.filter((t) => t.closed && t.runs?.length).slice(-NOTE_CLOSED);
  if (!open.length && !closed.length) return '';
  const clock = (t) => {
    const d = new Date(t);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const runLine = (j, i, all) => {
    const version = versionNote(j, j.head);
    const changed = i > 0 && j.command !== all[i - 1].command ? `, changed to \`${blankSecrets(j.command)}\`` : '';
    const who = whoRan(j);
    const file = j.file ? `; its whole output is in ${j.file}` : '';
    if (j.status === 'queued') return `Run ${i + 1}${i === all.length - 1 ? ' (the latest)' : ''}${changed}, on branch \`${j.branch}\`, added to the queue ${clock(j.queuedAt ?? now)}${who ? ` (${who})` : ''}: ${jobState(j, now)}.`;
    const queued = j.queue ? ', from the queue' : '';
    const own = ownVarsWords(j.ranWith);
    const vars = own ? `, with environment variables set for it only: ${own}` : '';
    return `Run ${i + 1}${i === all.length - 1 ? ' (the latest)' : ''}${changed}${version ? `, ${version}` : ''}, started ${clock(j.startedAt ?? now)}${queued}${vars}${who ? ` (${who})` : ''}: ${jobState(j, now)}${file}.${j.fresh ? ' (This is new to you.)' : ''}`;
  };
  const title = (t) => (t.runs[0].terminal
    ? `Job ${t.n}${t.name ? ` "${t.name}"` : ''}: a terminal, the person's own interactive ${t.runs[0].terminal} shell where they type commands themselves (it can't be run again; its output shows what they typed and what it printed)`
    : `Job ${t.n}${t.name ? ` "${t.name}"` : ''}${t.byClaude ? ' (you started it here)' : ''}: \`${blankSecrets(t.runs[0].command)}\``);
  const eachOpen = open.map((t) => {
    const runs = t.runs;
    const shown = runs.slice(-NOTE_RUNS);
    const skipped = runs.length - shown.length;
    const lines = shown.map((j, i) => runLine(j, i + skipped, runs));
    const last = runs.at(-1);
    const limits = last.status === 'running' ? { lines: RUNNING_LINES, chars: RUNNING_CHARS } : last.fresh ? { lines: FRESH_LINES, chars: FRESH_CHARS } : { lines: SEEN_LINES, chars: SEEN_CHARS };
    const so = outputSoFar(last.text, limits);
    const out = so.text
      ? `\n${so.cut ? `The last ${so.shown} ${so.shown === 1 ? 'line' : 'lines'} of the latest run's output${last.status === 'running' ? ' so far' : ''}:` : `The latest run's output${last.status === 'running' ? ' so far' : ''}:`}\n\`\`\`\n${blankSecrets(so.text).replace(/```/g, "'''")}\n\`\`\``
      : `\n${last.status === 'queued' ? 'The latest run waits in the queue and hasn\'t started yet.' : last.status === 'running' ? 'The latest run has printed nothing yet.' : 'The latest run printed nothing.'}`;
    return `${title(t)}${skipped ? ` (${skipped} older ${skipped === 1 ? 'run' : 'runs'} not listed)` : ''}\n${lines.join('\n')}${out}`;
  });
  const eachClosed = closed.map((t) => {
    const last = t.runs.at(-1);
    const files = t.runs.slice(-NOTE_RUNS).map((j, i, all) => `run ${t.runs.length - all.length + i + 1}${j.sha ? ` (commit ${j.sha.slice(0, 7)}${j.dirty ? ' plus changes' : ''})` : ''}${j.file ? `: ${j.file}` : ''}`);
    return `${title(t)}, ${t.runs.length} ${t.runs.length === 1 ? 'run' : 'runs'}, the latest ${versionNote(last, last.head) || 'on an unknown version'}: ${jobState(last, now)}. Whole outputs: ${files.join('; ')}.`;
  });
  return [
    '(The shared Console: one for the whole project, beside every chat, with jobs from all branches and chats, named Job 1,',
    'Job 2, …. Each job has its runs: the person can run it again, on the latest commit of its own branch or of another (to',
    'check a fix, say), and change the command first. Each run says the commit of the code it ran on. The person kept',
    'these jobs from a chat\'s commands, typed them there themselves, or approved a job block of yours (those say you',
    'started them); the others are jobs the person chose to keep. You cannot type to them or run them again yourself, and may only ask to',
    'stop, close or remove one with a job block when the person asks for it, but you can read any run\'s whole output',
    'from the file named with the Read tool, for example to compare the run before a fix with the run after it. This is how each stands at the moment',
    `of this message; you are not told when one changes.\n\n${eachOpen.join('\n\n')}${eachClosed.length ? `${eachOpen.length ? '\n\n' : ''}Closed jobs (the person closed them; their output can still be read): ${eachClosed.join(' ')}` : ''})\n`,
  ].join(' ');
}
