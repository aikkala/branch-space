import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PtySession, keepEnd, plainText, ptyEnv, ptyUnavailable } from './pty.js';
import { blankSecrets } from './secrets.js';
import { RUNNING_CHARS, RUNNING_LINES, outputSoFar, startCommand } from './chatRuns.js';
import { asType, consoleTypeOf, findPictures } from './consoles.js';

// Jobs: each command the person approves in a chat runs as a job of its own, shown as a card in the chat (the command,
// its live output, whether it still runs and how it ended), unless it was moved to the shared Console (or started
// there: see consoleTabs.js), where it is a tab. Each job remembers the exact version of the code it ran on: its
// branch, the commit its folder was at and whether that folder had changes not yet committed when it started. A job runs in a pseudo-terminal of its own behind the
// scenes (see pty.js), so progress bars, colours and programs that ask questions (sudo's password, "continue? y/n")
// work as in a terminal; the person never sees a shell, only the job's output, and can type to a running job through
// its card. What they type hidden (a password) is never shown, saved or given to Claude: it goes to the job only, and
// is taken out of what the job prints back for a few seconds after (see scrubStream).
//
// Each job's full output is saved with it (in the project's data folder, `chat-jobs/<id>.log`, as the terminal showed
// it), with its command, branch, folder, start and end time and exit code (`chat-jobs.json`). Claude is told each of
// the chat's jobs with every message the person sends (see jobsNote), and may read a job's whole output from a plain
// text copy (`chat-jobs/text/<id>.txt`, obvious secrets blanked) when asked, for example to compare two runs. Claude is
// never woken up by a job by itself: it only hears of them with the person's next message.
//
// Where the computer has no pseudo-terminals (Windows, or no Python 3; see ptyUnavailable), a job runs with plain pipes
// instead: its output still shows live and it can still be typed to, but programs see no terminal.

/** A job's pseudo-terminal: wide enough for most progress bars, and the height programs are told. */
export const JOB_COLS = 100;
export const JOB_ROWS = 30;
/** How much of a job's latest output the page gets when it shows the card (the rest is in its saved output). */
export const SCREEN_KEEP = 256 * 1024;
/** The most of one job's output that is saved (its end is still shown live beyond that). */
export const MAX_LOG = 50 * 1024 * 1024;
/** The most typed (or pasted) to a running job at once. */
export const MAX_INPUT = 10_000;
/** Finished jobs kept, and for how long. */
export const MAX_KEPT = 200;
export const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** How often new output goes to the page at most, and how long hidden input is looked for in what a job prints back. */
export const FLUSH_MS = 80;
export const HIDE_MS = 5000;
/** The last line of a job's output when it asks for a password (sudo, ssh, su): its card then hides what is typed. */
export const ASKS_PASSWORD = /(\[sudo\][^\n]*|[Pp]assword[^\n]{0,60}|[Pp]assphrase[^\n]{0,60}):\s*$/;
/** How many of a chat's latest jobs Claude is told about in full with each message (older ones get a line each). */
export const NOTE_JOBS = 12;
export const NOTE_OLDER = 20;
/** The end of a job's output Claude is shown: a job that ended since Claude last heard, and one it heard about already. */
export const FRESH_LINES = 150;
export const FRESH_CHARS = 12_000;
export const SEEN_LINES = 15;
export const SEEN_CHARS = 1500;

const newId = () => `j-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
// What is kept of a job in chat-jobs.json (the rest lives only while it runs).
// (`sha`, `dirty`: the version it ran on; `tab`: its Console tab, if any; `source`: who started it, 'chat' (a command
// approved in a chat, or one set up there to run later: `laterId`) or 'person' (typed or re-run in the Console).)
const SAVED = ['id', 'chat', 'branch', 'runId', 'laterId', 'name', 'command', 'folder', 'where', 'mismatch', 'type', 'sha', 'dirty', 'tab', 'source',
  'status', 'startedAt', 'endedAt', 'exitCode', 'error', 'note', 'size', 'truncated', 'pictures', 'pty', 'told', 'passwordAsks', 'dropping'];

/**
 * Take hidden input (`secrets`: what the person typed hidden, still looked for) out of a job's output as it comes:
 * `held` is what was held back from before, `chunk` the new output. Returns { out: what may be shown and saved, held: an
 * end that may be the start of a secret, held back until more comes (or shown as it is a moment later) }.
 */
export function scrubStream(held, chunk, secrets = []) {
  let text = `${held ?? ''}${chunk ?? ''}`;
  const list = secrets.filter((s) => typeof s === 'string' && s);
  if (!list.length) return { out: text, held: '' };
  for (const s of list) text = text.split(s).join('');
  let keep = 0;
  for (const s of list) {
    for (let n = Math.min(s.length - 1, text.length); n > keep; n--) {
      if (text.endsWith(s.slice(0, n))) {
        keep = n;
        break;
      }
    }
  }
  return { out: text.slice(0, text.length - keep), held: text.slice(text.length - keep) };
}

/** The shell a job's command runs through (bash where there is one, as the chat's commands always did). */
export function jobShell() {
  return fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
}

/**
 * The settings a job runs with: `env` as a real, colourful terminal's (see ptyEnv: without Branch Space's own), with
 * Python printing its output at once.
 */
export function jobEnv(env = process.env) {
  return { ...ptyEnv(env), PYTHONUNBUFFERED: '1' };
}

/** How long something took, in words for Claude ("3 min"). */
const took = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};

/** A time of day for Claude ("14:05"). */
const clock = (t) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** How a job stands, in words for Claude. */
export function jobState(j, now = Date.now()) {
  const time = took((j.endedAt ?? now) - (j.startedAt ?? now));
  if (j.status === 'running') {
    return `STILL RUNNING (for ${time})${j.stopping ? ', the person asked it to stop and it is finishing up' : ''}${j.password ? ', waiting for the person to type the password it asked for' : ''}`;
  }
  if (j.status === 'done') return `finished OK (exit code 0) after ${time}`;
  if (j.status === 'stopped') return `was stopped after ${time}${j.note ? ` (${j.note})` : ' by the person'}${j.exitCode != null ? `, exit code ${j.exitCode}` : ''}`;
  if (j.exitCode == null) return `could not be started${j.error ? `: ${j.error}` : ''}`;
  return `FAILED with exit code ${j.exitCode} after ${time}`;
}

/**
 * The version of the code job `j` ran on, in words for Claude: "on branch `x` at commit abc1234 plus changes not
 * committed yet", and whether that is still the branch's latest (`head`: the branch's commit now; left out when not
 * known). '' when the job doesn't say.
 */
export function versionNote(j, head = undefined) {
  if (!j?.branch) return '';
  if (!j.sha) return `on branch \`${j.branch}\``;
  const now = head === undefined ? '' : head === j.sha ? ', still the branch\'s latest' : head ? `; the branch is at ${head.slice(0, 7)} now` : '';
  return `on branch \`${j.branch}\` at commit ${j.sha.slice(0, 7)}${j.dirty ? ' plus changes not committed yet' : ''}${now}`;
}

/**
 * What Claude is told about how a job came to run, after its command: the person changed it from what Claude suggested
 * (`suggested`), it ran without asking (`auto`: always allowed), or in a folder on another branch (`mismatch`).
 */
function jobAside(j) {
  const parts = [];
  if (j.suggested && j.suggested !== j.command) parts.push(`the person changed it from your \`${blankSecrets(j.suggested)}\``);
  if (j.auto) parts.push('always allowed, so it ran without asking');
  if (j.mismatch) parts.push(`it ran in a folder on ${j.mismatch.folderBranch ? `branch \`${j.mismatch.folderBranch}\`` : `commit ${String(j.mismatch.sha ?? '').slice(0, 7)} (on no branch)`}, not on this chat's branch`);
  return parts.length ? ` (${parts.join('; ')})` : '';
}

/**
 * What Claude is told with a message about the chat's jobs (`jobs`, oldest first, each { command, name, status,
 * exitCode, error, note, startedAt, endedAt, stopping, password, text: its output as plain text, file: where its full
 * output is, fresh: it ended since Claude last heard; and suggested, auto, mismatch, see jobAside }): each one's command, how it stands and the end of its output
 * (more of it for one running or just ended), with obvious secrets blanked. '' when the chat has no jobs.
 */
export function jobsNote(jobs = [], now = Date.now()) {
  if (!jobs.length) return '';
  const older = jobs.slice(0, -NOTE_JOBS);
  const latest = jobs.slice(-NOTE_JOBS);
  const each = latest.map((j, i) => {
    const n = older.length + i + 1;
    const limits = j.status === 'running' ? { lines: RUNNING_LINES, chars: RUNNING_CHARS } : j.fresh ? { lines: FRESH_LINES, chars: FRESH_CHARS } : { lines: SEEN_LINES, chars: SEEN_CHARS };
    const so = outputSoFar(j.text, limits);
    const name = j.name ? ` (named "${j.name}")` : '';
    const version = versionNote(j, j.head);
    const head = `Job ${n}${name}: \`${blankSecrets(j.command)}\`${jobAside(j)}${version ? ` (${version})` : ''}, started ${clock(j.startedAt ?? now)}: ${jobState(j, now)}.${j.fresh ? ' (This is new to you.)' : ''}`;
    const file = j.file ? ` Its full output (${so.total} ${so.total === 1 ? 'line' : 'lines'}) is in ${j.file}.` : '';
    if (!so.text) return `${head}${file} ${j.status === 'running' ? 'It has printed nothing yet.' : 'It printed nothing.'}`;
    const which = so.cut ? `The last ${so.shown} ${so.shown === 1 ? 'line' : 'lines'} of its output${j.status === 'running' ? ' so far' : ''}:` : `Its output${j.status === 'running' ? ' so far' : ''}:`;
    return `${head}${file}\n${which}\n\`\`\`\n${blankSecrets(so.text).replace(/```/g, "'''")}\n\`\`\``;
  });
  const earlier = older.slice(-NOTE_OLDER).map((j) => `\`${blankSecrets(j.command)}\` (${clock(j.startedAt ?? now)}): ${jobState(j, now)}${j.file ? `; full output in ${j.file}` : ''}`);
  return [
    '(The jobs of this chat: each command the person approved runs as a job, shown as a card in the chat with its live',
    'output. This is how each stands at the moment of this message, oldest first; you are not told when one changes, only with',
    'the person\'s next message. A running one may still print more, so judge from its output so far whether it looks healthy',
    '(errors, warnings, numbers going wrong, no progress) when asked. The person can type to a running job from its card; what',
    'they type as a password is never shown to you. Each job\'s whole output is saved in the file named: read it with the',
    'Read tool when you need more than the end shown here, for example to compare two jobs. Do not ask to run a job again',
    `while it still runs.\n\n${older.length ? `Earlier jobs: ${earlier.join('; ')}${older.length > NOTE_OLDER ? '; and older ones' : ''}.\n\n` : ''}${each.join('\n\n')})\n`,
  ].join(' ');
}

/**
 * The jobs of one project: each a command approved in a chat, run in a pseudo-terminal of its own.
 *
 * Emits 'job' with a job's view whenever it changes (it started, asks for a password, is stopping, ended), 'output'
 * with { id, at, data } as it prints (`at`: how much it had printed before, so the page can tell it missed some),
 * 'started' and 'ended' with its view, and 'password' when it asks for a password.
 *
 * Options: `now` (for tests), `pty`: makes a job's pseudo-terminal as PtySession does (for tests), or false for plain
 * pipes even where pseudo-terminals work.
 */
export class ChatJobs extends EventEmitter {
  constructor(dataDir, { now = () => Date.now(), pty = null } = {}) {
    super();
    this.now = now;
    this.dir = dataDir ? path.join(dataDir, 'chat-jobs') : null;
    this.textDir = this.dir ? path.join(this.dir, 'text') : null;
    this.file = dataDir ? path.join(dataDir, 'chat-jobs.json') : null;
    this.makePty = pty === false ? null : pty ?? ((opts) => new PtySession(opts));
    this.ptyOk = pty === false ? false : pty ? true : undefined; // (looked at once, when first needed)
    this.items = new Map(); // id -> job
    // Finished jobs kept however old they are (those in the Console's open tabs, see ConsoleTabs).
    this.keeps = () => false;
    this.live = new Map(); // id -> what only a running job has: { handle, pending, held, secrets, buffer, timer, heldTimer, fd, logBytes }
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
    for (const j of Array.isArray(saved?.jobs) ? saved.jobs : []) {
      if (!j?.id || typeof j.command !== 'string') continue;
      // (A job that ran when the app stopped was stopped with it.)
      this.items.set(j.id, j.status === 'running' ? { ...j, status: 'stopped', note: 'the app stopped while it ran', endedAt: j.endedAt ?? this.now() } : j);
    }
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const jobs = [...this.items.values()].map((j) => Object.fromEntries(SAVED.filter((k) => j[k] !== undefined).map((k) => [k, j[k]])));
      fs.writeFileSync(this.file, JSON.stringify({ jobs }, null, 1));
    } catch {
      /* kept in memory; saved next time */
    }
  }

  /** A job as the page and the chat see it. */
  view(j) {
    if (!j) return null;
    const out = Object.fromEntries(SAVED.filter((k) => j[k] !== undefined).map((k) => [k, j[k]]));
    return { ...out, stopping: !!j.stopping, password: j.password ? { prompt: j.password.prompt } : null, logFile: this.logFile(j.id) };
  }

  get(id) {
    return this.view(this.items.get(id));
  }

  /** Every job, newest first. */
  list() {
    return [...this.items.values()].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)).map((j) => this.view(j));
  }

  /** The jobs of chat `chatId` (its id), oldest first: those still shown as cards there, not moved to the Console. */
  forChat(chatId) {
    if (!chatId) return [];
    return [...this.items.values()].filter((j) => j.chat?.id === chatId && !j.tab).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)).map((j) => this.view(j));
  }

  byRun(runId) {
    if (!runId) return null;
    return this.view([...this.items.values()].find((j) => j.runId === runId));
  }

  /** The job of the command set up to run later `laterId`. */
  byLater(laterId) {
    if (!laterId) return null;
    return this.view([...this.items.values()].find((j) => j.laterId === laterId));
  }

  /** Job `id` now belongs to Console tab `tab` (it was moved there from its chat's card). */
  setTab(id, tab) {
    const j = this.mustGet(id);
    j.tab = tab;
    this.save();
    this.emit('job', this.view(j));
    return this.view(j);
  }

  mustGet(id) {
    const j = this.items.get(id);
    if (!j) throw new Error('That job isn\'t there any more');
    return j;
  }

  logFile(id) {
    return this.dir ? path.join(this.dir, `${id}.log`) : null;
  }

  textFile(id) {
    return this.textDir ? path.join(this.textDir, `${id}.txt`) : null;
  }

  /** How many jobs run right now. */
  get runningCount() {
    let n = 0;
    for (const j of this.items.values()) if (j.status === 'running') n++;
    return n;
  }

  /** The jobs running for `branch`. */
  runningFor(branch) {
    return [...this.items.values()].filter((j) => j.status === 'running' && j.branch === branch).map((j) => this.view(j));
  }

  /** Whether a job runs in `folder` right now. */
  runningIn(folder) {
    if (!folder) return false;
    const want = path.resolve(folder);
    return [...this.items.values()].some((j) => j.status === 'running' && j.folder && path.resolve(j.folder) === want);
  }

  /** How many jobs of chat `chatId` still run (not counting those moved to the Console: they no longer belong to it). */
  chatBusy(chatId) {
    let n = 0;
    for (const j of this.items.values()) if (j.status === 'running' && chatId && j.chat?.id === chatId && !j.tab) n++;
    return n;
  }

  /** Whether jobs run in pseudo-terminals here (see ptyUnavailable). */
  usesPty() {
    if (this.ptyOk === undefined) this.ptyOk = !ptyUnavailable();
    return this.ptyOk;
  }

  /**
   * Start `command` as a job in `folder`, with `env`. `chat`: { id, branch } of the chat it was approved in; `runId`:
   * its card there (`laterId`: that of a command set up to run later); `name`: what Claude called it, if anything;
   * `type`: where Claude said it runs ('desktop', 'container' or 'terminal'), else guessed from the command; `where`,
   * `mismatch`: where it runs, as its card says; `sha`, `dirty`: the version it runs on (see Chats.versionOf); `tab`: its
   * Console tab, if it starts there; `source`: 'chat' or 'person' (see SAVED). Returns its view.
   */
  start({ command, folder, env = process.env, branch = null, chat = null, runId = null, laterId = null, name = null, type = null, where = null, mismatch = null, sha = null, dirty = false, tab = null, source = 'chat' }) {
    const id = newId();
    const j = {
      id, chat, branch, runId, laterId, name: name || null, command, folder, where, mismatch, type: asType(type) ?? consoleTypeOf(command) ?? 'terminal',
      sha: sha || null, dirty: !!dirty, tab: tab || null, source,
      status: 'running', startedAt: this.now(), endedAt: null, exitCode: null, error: null, note: null, size: 0, truncated: false,
      pictures: [], pty: false, told: false, passwordAsks: 0, stopping: false, password: null,
    };
    this.items.set(id, j);
    const live = { handle: null, pending: '', held: '', secrets: [], buffer: '', timer: null, heldTimer: null, fd: null, logBytes: 0 };
    this.live.set(id, live);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      live.fd = fs.openSync(this.logFile(id), 'a', 0o600);
    } catch {
      live.fd = null; // (shown live all the same; only its saved copy is missing)
    }
    if (this.usesPty()) {
      j.pty = true;
      let session;
      try {
        session = this.makePty({ argv: [jobShell(), '-c', command], cwd: folder, env: jobEnv(env), cols: JOB_COLS, rows: JOB_ROWS });
      } catch (err) {
        queueMicrotask(() => this.finish(id, { exitCode: null, error: err.message }));
        live.handle = { send: () => false, stop() {}, force() {}, end() {}, endInput: () => false };
        return this.started(j);
      }
      session.on('data', (data) => this.onOutput(id, data));
      session.on('exit', ({ code }) => this.finish(id, { exitCode: code ?? null, error: code == null ? 'It could not be started.' : null }));
      live.handle = {
        send: (text) => !session.exited && (session.write(`${text}\r`), true),
        // (Ctrl+C, as in a terminal: what runs there may finish up first.)
        stop: () => session.write('\x03'),
        force: () => session.signalAll('KILL'),
        end: () => {
          session.signalAll('HUP');
          session.signalAll('TERM');
          setTimeout(() => {
            session.signalAll('KILL');
            session.end();
          }, 3000).unref?.();
        },
        // (Ctrl+D: nothing more to type.)
        endInput: () => !session.exited && (session.write('\x04'), true),
      };
    } else {
      const run = startCommand(command, folder, {
        env,
        input: true,
        onOutput: (chunk) => this.onOutput(id, chunk),
        onDone: ({ exitCode, signal, error }) => this.finish(id, { exitCode, signal, error }),
      });
      live.handle = { send: (text) => run.write(`${text}\n`), stop: run.stop, force: run.force, end: run.end, endInput: run.endInput };
    }
    return this.started(j);
  }

  started(j) {
    this.tidy();
    this.save();
    this.emit('job', this.view(j));
    this.emit('started', this.view(j));
    return this.view(j);
  }

  /** New output from job `id`: hidden input is taken out of it, and it goes to the page and the saved output shortly. */
  onOutput(id, data) {
    const live = this.live.get(id);
    if (!live) return;
    const now = this.now();
    live.secrets = live.secrets.filter((s) => s.until > now);
    const { out, held } = scrubStream(live.held, data, live.secrets.map((s) => s.text));
    live.held = held;
    live.pending += out;
    clearTimeout(live.heldTimer);
    // (What was held back in case it was the start of a password is shown as it is when nothing more comes.)
    if (held) {
      live.heldTimer = setTimeout(() => {
        live.pending += live.held;
        live.held = '';
        this.flush(id);
      }, 300);
      live.heldTimer.unref?.();
    }
    if (!live.timer) {
      live.timer = setTimeout(() => this.flush(id), FLUSH_MS);
      live.timer.unref?.();
    }
  }

  /** Send job `id`'s new output on: to its saved output, what the page is shown, and the page. */
  flush(id) {
    const live = this.live.get(id);
    const j = this.items.get(id);
    if (!live || !j) return;
    clearTimeout(live.timer);
    live.timer = null;
    const text = live.pending;
    live.pending = '';
    if (!text) return;
    const at = j.size ?? 0;
    if (live.fd != null && !j.truncated) {
      const bytes = Buffer.byteLength(text);
      if (live.logBytes + bytes > MAX_LOG) j.truncated = true;
      else {
        try {
          fs.writeSync(live.fd, text);
          live.logBytes += bytes;
        } catch {
          j.truncated = true;
        }
      }
    }
    j.size = at + text.length;
    live.buffer = keepEnd(live.buffer + text, SCREEN_KEEP);
    this.emit('output', { id, at, data: text });
    this.notePassword(j, live);
  }

  /** Whether job `j` now asks for a password (its last line says so): its card then hides what is typed. */
  notePassword(j, live) {
    const last = plainText(live.buffer.slice(-400)).split('\n').at(-1) ?? '';
    const m = ASKS_PASSWORD.exec(last);
    if (m && !j.password) {
      j.passwordAsks = (j.passwordAsks ?? 0) + 1;
      j.password = { prompt: m[1].replace(/\s+/g, ' ').trim().slice(0, 200), since: this.now() };
      this.emit('job', this.view(j));
      this.emit('password', this.view(j));
    } else if (!m && j.password && last.trim()) {
      j.password = null;
      this.emit('job', this.view(j));
    }
  }

  finish(id, { exitCode = null, signal = null, error = null } = {}) {
    const j = this.items.get(id);
    const live = this.live.get(id);
    if (!j || j.status !== 'running') return;
    if (live) {
      clearTimeout(live.heldTimer);
      live.pending += live.held;
      live.held = '';
      this.flush(id);
      live.secrets = [];
      if (live.fd != null) {
        try {
          fs.closeSync(live.fd);
        } catch {
          /* closed already */
        }
        live.fd = null;
      }
    }
    const status = j.stopping ? 'stopped' : error && exitCode == null ? 'failed' : signal ? 'stopped' : exitCode === 0 ? 'done' : 'failed';
    Object.assign(j, {
      status,
      stopping: false,
      password: null,
      exitCode: exitCode ?? null,
      error: exitCode == null ? error ?? null : null,
      note: signal && !j.stopping && !j.note ? `it was ended from outside (${signal})` : j.note,
      endedAt: this.now(),
      pictures: findPictures(j.folder, (j.startedAt ?? 0) - 1000),
    });
    // (Kept for the page until it is shown again: what it printed last.)
    if (live) live.handle = null;
    this.writeText(id);
    this.save();
    this.emit('job', this.view(j));
    this.emit('ended', this.view(j));
    if (j.dropping) this.drop(id);
  }

  /**
   * The end of job `id`'s output as the terminal showed it (at most `max` characters), for the page: { text, end }
   * (`end`: how much it had printed in all by then, so live output that follows can be added on).
   */
  output(id, { max = SCREEN_KEEP } = {}) {
    const j = this.mustGet(id);
    const live = this.live.get(id);
    if (live) {
      const text = live.buffer.length > max ? live.buffer.slice(-max) : live.buffer;
      return { text, end: j.size ?? 0, truncated: !!j.truncated };
    }
    return { text: this.savedTail(id, max), end: j.size ?? 0, truncated: !!j.truncated };
  }

  /** The end of job `id`'s saved output, `max` characters at most. */
  savedTail(id, max) {
    const file = this.logFile(id);
    if (!file) return '';
    let fd = null;
    try {
      fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size;
      const want = Math.min(size, max * 2);
      const buf = Buffer.alloc(want);
      fs.readSync(fd, buf, 0, want, size - want);
      let text = buf.toString('utf8');
      // (A character cut in two at the start is dropped.)
      if (want < size) text = text.replace(/^[^\n]*\n/, '');
      return text.length > max ? text.slice(-max) : text;
    } catch {
      return '';
    } finally {
      if (fd != null) fs.closeSync(fd);
    }
  }

  /** Job `id`'s output so far as plain text (what Claude reads), its last `chars` characters at most. */
  tailText(id, chars = 60_000) {
    return plainText(this.output(id, { max: chars * 2 }).text).replace(/^\n+/, '');
  }

  /**
   * Write job `id`'s whole output as plain text, obvious secrets blanked, for Claude to read (see jobsNote). Returns
   * the file, or null when there is nothing saved. Written again only when the job printed more since.
   */
  writeText(id) {
    const j = this.items.get(id);
    const file = this.textFile(id);
    if (!j || !file) return null;
    if (j.textSize === j.size && fs.existsSync(file)) return file;
    let raw = '';
    try {
      raw = fs.readFileSync(this.logFile(id), 'utf8');
    } catch {
      /* nothing saved */
    }
    try {
      fs.mkdirSync(this.textDir, { recursive: true });
      const text = blankSecrets(plainText(raw).replace(/^\n+/, ''));
      fs.writeFileSync(file, `${j.truncated ? `(Only the first ${Math.round(MAX_LOG / 1024 / 1024)} MB of its output were saved.)\n` : ''}${text}`, { mode: 0o600 });
      Object.defineProperty(j, 'textSize', { value: j.size, writable: true, enumerable: false, configurable: true });
      return file;
    } catch {
      return null;
    }
  }

  /**
   * The person typed `text` to running job `id` (answering its question), as if typed in a terminal and then Enter.
   * `hidden` (a password): it is never shown, saved or given to Claude, and is taken out of what the job prints back.
   */
  send(id, text, { hidden = false } = {}) {
    const j = this.mustGet(id);
    const live = this.live.get(id);
    if (j.status !== 'running' || !live?.handle) throw new Error('That job has finished.');
    const line = String(text ?? '').replace(/\r\n?/g, '\n');
    if (line.length > MAX_INPUT) throw new Error('That is too much to type at once');
    const typed = j.pty ? line.replace(/\n/g, '\r') : line;
    if (hidden && line) live.secrets.push({ text: line, until: this.now() + HIDE_MS });
    if (!live.handle.send(typed)) throw new Error('That job isn\'t taking any more typing.');
    // (With plain pipes nothing is shown back: what was typed shows as a terminal would, a password not at all.)
    if (!j.pty && !hidden) this.onOutput(id, `${line}\n`);
    if (j.password) {
      j.password = null;
      this.emit('job', this.view(j));
    }
    return this.view(j);
  }

  /** The person has nothing more to type to job `id` (Ctrl+D in a terminal). */
  endInput(id) {
    const j = this.mustGet(id);
    if (j.status !== 'running') throw new Error('That job has finished.');
    this.live.get(id)?.handle?.endInput?.();
    return this.view(j);
  }

  /** Stop job `id` as Ctrl+C would (it may take a while to finish up); force ends it at once. */
  stop(id) {
    const j = this.mustGet(id);
    if (j.status !== 'running') return this.view(j);
    j.stopping = true;
    this.live.get(id)?.handle?.stop();
    this.emit('job', this.view(j));
    return this.view(j);
  }

  force(id) {
    const j = this.mustGet(id);
    if (j.status !== 'running') return this.view(j);
    j.stopping = true;
    this.live.get(id)?.handle?.force();
    this.emit('job', this.view(j));
    return this.view(j);
  }

  /** End job `id` because nobody is left to stop it (`note`: why): hung up, then ended at once after a moment. */
  end(id, note = null) {
    const j = this.items.get(id);
    if (!j || j.status !== 'running') return;
    if (note) j.note = note;
    j.stopping = true;
    this.live.get(id)?.handle?.end();
  }

  /** End every job running for `branch` (its branch was removed). */
  endFor(branch, note = 'its branch was removed') {
    for (const j of this.items.values()) if (j.status === 'running' && j.branch === branch) this.end(j.id, note);
  }

  /**
   * Chat `chatId` was removed for good: its running jobs are ended, and its jobs go once they have. Those moved to the
   * Console stay there.
   */
  endChat(chatId, note = 'its chat was removed') {
    if (!chatId) return;
    for (const j of [...this.items.values()]) {
      if (j.chat?.id !== chatId || j.tab) continue;
      if (j.status === 'running') {
        j.dropping = true;
        this.end(j.id, note);
      } else this.drop(j.id);
    }
    this.save();
  }

  /** End every running job (the project is closed). */
  endAll() {
    for (const j of this.items.values()) if (j.status === 'running') this.end(j.id, 'the project was closed');
  }

  /** Claude was told how jobs `ids` ended. */
  markTold(ids = []) {
    let changed = false;
    for (const id of ids) {
      const j = this.items.get(id);
      if (j && j.status !== 'running' && !j.told) {
        j.told = true;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /** Forget finished job `id`, with its saved output. */
  drop(id) {
    const j = this.items.get(id);
    if (!j || j.status === 'running') return;
    this.items.delete(id);
    this.live.delete(id);
    for (const f of [this.logFile(id), this.textFile(id)]) if (f) fs.rm(f, { force: true }, () => {});
    this.emit('gone', id);
  }

  /**
   * Forget finished jobs over the limits: older than KEEP_MS, or beyond the newest MAX_KEPT. Those in the Console's open
   * tabs stay (see keeps).
   */
  tidy() {
    const now = this.now();
    const finished = [...this.items.values()].filter((j) => j.status !== 'running' && !this.keeps(j)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    finished.forEach((j, i) => {
      if (i >= MAX_KEPT || now - (j.endedAt ?? now) > KEEP_MS) this.drop(j.id);
    });
    // (Only running jobs keep what they printed last in memory.)
    for (const id of this.live.keys()) if (this.items.get(id)?.status !== 'running') this.live.delete(id);
  }
}
