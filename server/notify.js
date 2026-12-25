// Notifications (Settings → Notifications): telling the person when something needs them or has happened, so they
// don't have to keep the Branch Space tab in view. Kept for the whole app, for every open project.
//
// The server notices the events (Claude asked a question, a task finished or didn't, autopilot stopped, Claude's usage
// limit was used up and later reset) and sends each one once:
// - to every open Branch Space page, over a stream (GET /api/notifications/stream), where the browser's own
//   notifications show it when the person switched them on in that browser (see web/src/notifications.js);
// - as a phone alert to a simple push service such as an ntfy.sh topic address, when one is set: only a short line in
//   plain words (project, task title, what happened), never code or file contents.
// Which events count is chosen in Settings; saved in notifications.json in the app's state folder.

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { STATE_DIR } from './projects.js';
import { modelLabel, windowModel } from './modelLimits.js';

/** The events the person can tick, in the order Settings lists them. `on`: ticked until the person chooses. */
export const NOTIFY_EVENTS = [
  { id: 'question', name: 'Claude has a question', hint: 'Claude stopped to ask you something about a task.', on: true },
  { id: 'done', name: 'A task finished', hint: 'Claude finished building a task, or files you asked it to make.', on: false },
  { id: 'unfinished', name: "A task didn't finish", hint: 'Claude failed, was interrupted, said the work is not done, or skipped the task. Also when it did not finish files you asked it to make.', on: false },
  { id: 'autopilot', name: 'Autopilot stopped or started by itself', hint: 'The list is done, the tasks left wait on one that didn\'t finish, or something went wrong; or autopilot started by itself to use leftover Claude allowance.', on: true },
  { id: 'password', name: 'A command needs your password', hint: 'A command running in a console is waiting for your sudo password, and stays stuck until you type it.', on: true },
  { id: 'answer', name: 'A command waits for your answer', hint: 'A command running in a chat or console seems to be waiting for you to type an answer (such as "continue? y/n"), and stays stuck until you do.', on: true },
  { id: 'limit', name: 'Usage limit', hint: "Claude's usage limit is used up, and again when Claude can work again.", on: true },
  { id: 'signin', name: 'Claude needs signing in', hint: 'The sign-in of a Claude account your open projects use ends soon, or has ended.', on: true },
];

const FILE = 'notifications.json';
const MAX_LINE = 200;
const MAX_TITLE = 80;

/** A web address a phone alert can be sent to (http or https), or null when `value` isn't one. */
export function cleanPhoneUrl(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 500) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The settings with anything missing filled in: { events: { question: true, … }, phone: { on, url } }. */
export function cleanNotifySettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const events = {};
  for (const e of NOTIFY_EVENTS) events[e.id] = typeof r.events?.[e.id] === 'boolean' ? r.events[e.id] : e.on;
  const url = cleanPhoneUrl(r.phone?.url) ?? '';
  return { events, phone: { on: !!r.phone?.on && !!url, url } };
}

export function readNotifySettings(stateDir = STATE_DIR) {
  try {
    return cleanNotifySettings(JSON.parse(fs.readFileSync(path.join(stateDir, FILE), 'utf8')));
  } catch {
    return cleanNotifySettings(null);
  }
}

/**
 * Change some settings: `changes` like { events: { done: true } } or { phone: { on: true, url: '…' } }. A phone
 * address that isn't a web address is refused. Returns them all.
 */
export function saveNotifySettings(stateDir = STATE_DIR, changes = {}) {
  const current = readNotifySettings(stateDir);
  for (const [id, on] of Object.entries(changes?.events ?? {})) {
    if (id in current.events) current.events[id] = !!on;
  }
  if (changes?.phone) {
    if ('url' in changes.phone) {
      const text = String(changes.phone.url ?? '').trim();
      const url = cleanPhoneUrl(text);
      if (text && !url) throw new Error('That is not a web address. It should look like https://ntfy.sh/your-topic');
      current.phone.url = url ?? '';
    }
    if ('on' in changes.phone) current.phone.on = !!changes.phone.on;
    if (current.phone.on && !current.phone.url) {
      if (changes.phone.on) throw new Error('Enter the address to send phone alerts to first, such as https://ntfy.sh/your-topic');
      current.phone.on = false;
    }
  }
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, FILE), JSON.stringify(current, null, 2));
  return current;
}

/** What a console waiting for the password says: the command (short), and that it waits. */
export function passwordWhat(command) {
  const short = shortCommand(command);
  return short ? `the command “${short}” is waiting for your password` : 'a command is waiting for your password';
}

/** What a job that seems to wait for a typed answer says: the command (short), and that it waits. */
export function answerWhat(command) {
  const short = shortCommand(command);
  return short ? `the command “${short}” seems to be waiting for your answer` : 'a command seems to be waiting for your answer';
}

/** A command kept short, on one line, for a notification. */
function shortCommand(command) {
  const line = String(command ?? '').replace(/\s+/g, ' ').trim();
  return line.length > 50 ? `${line.slice(0, 49).trimEnd()}…` : line;
}

/** A task's title kept short, on one line. */
export function shortTitle(title) {
  const line = String(title ?? '').replace(/\s+/g, ' ').trim();
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1).trimEnd()}…` : line;
}

/**
 * The one short line a notification says: "<project>: “<task title>” – <what happened>", any part left out when it
 * isn't there.
 */
export function alertLine({ projectName = null, title = null, what }) {
  const t = shortTitle(title);
  const text = [projectName ? `${projectName}:` : null, t ? `“${t}”` : null].filter(Boolean).join(' ');
  const line = text ? `${text} – ${what}` : what;
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1).trimEnd()}…` : line;
}

/**
 * What Claude's work on a task ending means for notifications, or null when there is nothing to say. `before`: the
 * job's status before this change; `job`: the job now; only a change away from running counts (so each ending is
 * told once). Returns { kind: 'question' | 'done' | 'unfinished', what }. Stopping Claude by hand says nothing: the
 * person did it.
 */
export function jobOutcome(before, job) {
  if (!job || job.kind !== 'task' || before !== 'running' || job.status === 'running') return null;
  return outcomeOf(job);
}

/** The outcome of a task's job that has ended (see jobOutcome), also for one interrupted when the app restarted. */
export function outcomeOf(job) {
  switch (job.status) {
    case 'question': return { kind: 'question', what: 'Claude has a question for you' };
    case 'done': return { kind: 'done', what: 'Claude finished this task' };
    case 'skipped': return { kind: 'unfinished', what: 'Claude skipped this task (the task list says why)' };
    case 'interrupted': return { kind: 'unfinished', what: "this task was interrupted when Branch Space stopped, so it didn't finish" };
    case 'limit': return { kind: 'unfinished', what: 'Claude ran out of usage before finishing this task; it can carry on from where it stopped' };
    case 'signedout': return { kind: 'unfinished', what: 'Claude was signed out before finishing this task; it can carry on once you sign in again' };
    case 'failed':
      return { kind: 'unfinished', what: job.unfinishedReason ? "Claude says this task isn't finished" : "Claude didn't finish this task" };
    default: return null; // 'stopped': the person stopped it themselves
  }
}

/** What autopilot stopping for `reason` says: 'done', 'chosen-done', 'stuck', 'limit' or 'error'. */
export function autopilotWhat(reason) {
  switch (reason) {
    case 'done': return 'Autopilot has finished: all tasks are done';
    case 'chosen-done': return 'Autopilot has finished: the tasks you picked are done';
    case 'stuck': return "Autopilot stopped: the tasks left wait on one that didn't finish";
    case 'limit': return "Autopilot stopped: Claude's usage limit is used up";
    default: return 'Autopilot stopped because something went wrong (the task list says what)';
  }
}

/** A time said briefly: "15:30" today, else "Dec 2, 15:30". */
export function whenText(t, now = Date.now()) {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return new Date(now).toDateString() === d.toDateString()
    ? time
    : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

/**
 * Send a phone alert: `line` as plain text to `url` (an ntfy.sh topic address, or another push service that takes a
 * plain-text POST). Resolves when the service took it; rejects with a plain message otherwise.
 */
export async function sendPhoneAlert(url, line, { fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const target = cleanPhoneUrl(url);
  if (!target) throw new Error('There is no address to send phone alerts to');
  let res;
  try {
    res = await fetchImpl(target, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain; charset=utf-8', Title: 'Branch Space' },
      body: line,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`Couldn't reach ${new URL(target).host}: ${err.cause?.message ?? err.message}`);
  }
  if (!res.ok) throw new Error(`${new URL(target).host} didn't take the alert (it answered ${res.status} ${res.statusText ?? ''})`.trim());
}

/**
 * Sends each event once, to the open pages (the 'notify' event, see notifyRouter's stream) and as a phone alert,
 * when the person ticked that kind of event in Settings.
 */
export class Notifier extends EventEmitter {
  constructor({ stateDir = STATE_DIR, fetchImpl = globalThis.fetch, log = console } = {}) {
    super();
    this.setMaxListeners(0); // one listener per open page
    this.stateDir = stateDir;
    this.fetchImpl = fetchImpl;
    this.log = log;
    this.seen = new Set(); // keys of events already sent, so each is sent once
    this.lastPhoneError = null;
    this.counter = 0;
  }

  settings() {
    return readNotifySettings(this.stateDir);
  }

  /**
   * An event: { kind (an id from NOTIFY_EVENTS), key (the same for the same event, to send it once), project ({ id,
   * name } or null), title (the task's, or null), what (what happened, in plain words), open ({ branch, place:
   * 'chat' | 'branch' | 'tasks' } where clicking it goes, or null) }. Returns what was sent, or null.
   */
  notify({ kind, key = null, project = null, title = null, what, open = null }) {
    if (key) {
      if (this.seen.has(key)) return null;
      this.seen.add(key);
      if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value);
    }
    const settings = this.settings();
    if (!settings.events[kind]) return null;
    const line = alertLine({ projectName: project?.name ?? null, title, what });
    const sent = {
      id: `${Date.now().toString(36)}-${++this.counter}`,
      kind,
      line,
      project: project ? { id: project.id, name: project.name } : null,
      title: title ? shortTitle(title) : null,
      what,
      open,
      at: Date.now(),
    };
    this.emit('notify', sent);
    if (settings.phone.on && settings.phone.url) {
      sendPhoneAlert(settings.phone.url, line, { fetchImpl: this.fetchImpl })
        .then(() => (this.lastPhoneError = null))
        .catch((err) => {
          this.lastPhoneError = err.message;
          this.log.error?.(`branch-space: couldn't send a phone alert: ${err.message}`);
        });
    }
    return sent;
  }

  /** "Send a test": a phone alert right now, whatever is ticked. Rejects with a plain message when it fails. */
  async test(url = this.settings().phone.url) {
    await sendPhoneAlert(url, 'Branch Space: this is a test alert. Phone alerts work.', { fetchImpl: this.fetchImpl });
    this.lastPhoneError = null;
  }
}

/**
 * Follows Claude's usage limit for each Claude account, so "used up" is said once, and "Claude can work again" once
 * it resets. `describe(accountId)` gives { name (the account's, or null for the usual one), projects (names of the
 * open projects that use it) }.
 */
export class LimitWatch {
  constructor(notifier, { describe = () => ({ name: null, projects: [] }), now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    this.notifier = notifier;
    this.describe = describe;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.limited = new Map(); // accountId -> { since, n, resetsAt, timer }
    this.modelLimited = new Map(); // "accountId:model" -> { since, n, resetsAt }
    this.count = 0;
  }

  /**
   * Claude's usage limit for `accountId` is used up; `resetsAt`: when it resets, if known. `model`: when only that
   * model's own limit is used up (other models can still work), see modelHit.
   */
  hit(accountId = 'default', resetsAt = null, model = null) {
    if (model) return this.modelHit(accountId, model, resetsAt);
    const id = accountId || 'default';
    const known = this.limited.get(id);
    if (known) {
      // Already said: only learn when it resets, if that wasn't known yet (or moved later).
      if (resetsAt && (!known.resetsAt || resetsAt > known.resetsAt)) this.wake(id, known, resetsAt);
      return false;
    }
    const entry = { since: this.now(), n: ++this.count, resetsAt: null, timer: null };
    this.limited.set(id, entry);
    if (resetsAt) this.wake(id, entry, resetsAt);
    const { name, projects } = this.describe(id);
    const who = name ? ` (account “${name}”)` : '';
    const until = resetsAt ? ` It resets at ${whenText(resetsAt, this.now())}.` : '';
    this.notifier.notify({
      kind: 'limit',
      key: `limit:${id}:${entry.since}:${entry.n}`,
      project: projects?.length === 1 ? projects[0] : null,
      what: `Claude's usage limit is used up${who}, so Claude can't work for now.${until}`,
    });
    return true;
  }

  /**
   * Only `model`'s own usage limit is used up for `accountId` (e.g. a weekly limit for Opus): said once until it
   * resets (or, when that isn't known, for an hour), saying other models can still work. Claude being able to work
   * again isn't said for it: other models never stopped.
   */
  modelHit(accountId = 'default', model, resetsAt = null) {
    const id = accountId || 'default';
    const key = `${id}:${model}`;
    const now = this.now();
    const known = this.modelLimited.get(key);
    if (known && now < (known.resetsAt ?? known.since + 60 * 60 * 1000)) {
      if (resetsAt && (!known.resetsAt || resetsAt > known.resetsAt)) known.resetsAt = resetsAt;
      return false;
    }
    const entry = { since: now, n: ++this.count, resetsAt: resetsAt ?? null };
    this.modelLimited.set(key, entry);
    const { name, projects } = this.describe(id);
    const who = name ? ` (account “${name}”)` : '';
    const label = modelLabel(model);
    const until = resetsAt ? ` until ${whenText(resetsAt, now)}` : '';
    this.notifier.notify({
      kind: 'limit',
      key: `limit:${id}:${model}:${entry.since}:${entry.n}`,
      project: projects?.length === 1 ? projects[0] : null,
      what: `${label}'s usage limit is used up${until}${who}. Other models can still work; work set to ${label} waits until then.`,
    });
    return true;
  }

  /** Claude can work again with `accountId` (its limit reset, or a Claude run was let through). */
  cleared(accountId = 'default') {
    const id = accountId || 'default';
    const entry = this.limited.get(id);
    if (!entry) return false;
    if (entry.timer) this.clearTimer(entry.timer);
    this.limited.delete(id);
    const { name, projects } = this.describe(id);
    const who = name ? ` (account “${name}”)` : '';
    this.notifier.notify({
      kind: 'limit',
      key: `limit-reset:${id}:${entry.since}:${entry.n}`,
      project: projects?.length === 1 ? projects[0] : null,
      what: `Claude can work again: its usage limit has reset${who}.`,
    });
    return true;
  }

  /**
   * The newest usage report for `accountId` (see limits.js): rejected means used up, allowed means Claude can work.
   * Rejected by a limit for one model only (see modelLimits.js) is said as that model's limit.
   */
  report(accountId, limits) {
    if (!limits) return;
    const model = limits.type ? windowModel(limits.type) : null;
    if (limits.status === 'rejected') this.hit(accountId, limits.resetsAt && limits.resetsAt > this.now() ? limits.resetsAt : null, model);
    else if (limits.status === 'allowed' || limits.status === 'allowed_warning') this.cleared(accountId);
  }

  wake(id, entry, resetsAt) {
    if (entry.timer) this.clearTimer(entry.timer);
    entry.resetsAt = resetsAt;
    // Timers can't wait longer than about 24 days; a limit resets well within that.
    const wait = Math.min(Math.max(resetsAt - this.now(), 0) + 5000, 2 ** 31 - 1);
    entry.timer = this.setTimer(() => {
      if (this.limited.get(id) === entry) this.cleared(id);
    }, wait);
    entry.timer?.unref?.();
  }
}

/**
 * The app-wide routes for Settings → Notifications: GET gives the settings and the events to tick; POST { events,
 * phone } changes them; POST /test sends a test phone alert (to `url` when given, else the saved address); GET /stream
 * is the live stream of notifications for the open pages (server-sent events).
 */
export function notifyRouter(notifier) {
  const router = express.Router();
  router.use(express.json());
  const state = (settings = notifier.settings()) => ({
    settings,
    events: NOTIFY_EVENTS.map(({ id, name, hint, on }) => ({ id, name, hint, on })),
    lastPhoneError: notifier.lastPhoneError,
  });
  router.get('/', (_req, res) => res.json(state()));
  router.post('/', (req, res) => {
    try {
      res.json(state(saveNotifySettings(notifier.stateDir, req.body ?? {})));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  router.post('/test', async (req, res) => {
    const url = req.body?.url ? String(req.body.url) : notifier.settings().phone.url;
    if (!cleanPhoneUrl(url)) return res.status(400).json({ error: 'Enter the address to send phone alerts to first, such as https://ntfy.sh/your-topic' });
    try {
      await notifier.test(url);
      res.json({ sent: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  router.get('/stream', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    const send = (n) => res.write(`data: ${JSON.stringify(n)}\n\n`);
    const keepAlive = setInterval(() => res.write(': still here\n\n'), 25000);
    keepAlive.unref?.();
    notifier.on('notify', send);
    req.on('close', () => {
      clearInterval(keepAlive);
      notifier.off('notify', send);
    });
  });
  return router;
}
