import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

/**
 * Claude's usage limits (how much of the subscription's 5-hour and weekly allowance is used), as last reported by
 * the Claude Code CLI. Every `claude -p --output-format stream-json` run prints `rate_limit_event` lines; spawnClaude
 * (claude.js) passes them here, saying which Claude account the run used (see accounts.js). The limits belong to the
 * account, so there is one store per account, shared by every project that uses it (see AccountLimits).
 *
 * The store only knows what the last Claude run said: nothing is asked of Anthropic directly. Each window also keeps
 * when it was last reported (seenAt), since a limit for one model (see modelLimits.js) is only reported by runs with it.
 *
 * A settings folder can be signed in to a different Claude subscription later (or a run can inherit another folder
 * from the app's own environment), so each saved report also says which sign-in it came from (signInOf), and limits
 * from another sign-in than the account's current one are not shown as the account's.
 */

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Claude gives reset times in seconds since 1970; some versions may give milliseconds. */
const toMs = (v) => (num(v) == null ? null : v < 1e12 ? v * 1000 : v);

/**
 * The limits in one stream-json event, or null when it isn't a rate-limit event:
 * { status, type, resetsAt (ms), usingExtra, windows: { five_hour: { used (0–1 or null), resetsAt, status } … } }
 */
export function parseRateLimitEvent(ev) {
  if (ev?.type !== 'rate_limit_event' || !ev.rate_limit_info || typeof ev.rate_limit_info !== 'object') return null;
  const info = ev.rate_limit_info;
  const windows = {};
  for (const [key, w] of Object.entries(info.unifiedWindows ?? {})) {
    if (!w || typeof w !== 'object') continue;
    windows[key] = { used: num(w.utilization), resetsAt: toMs(w.resetsAt), status: w.status ?? null };
  }
  // Older CLIs only name the window that is closest to its limit.
  if (info.rateLimitType && !windows[info.rateLimitType]) {
    windows[info.rateLimitType] = { used: num(info.utilization), resetsAt: toMs(info.resetsAt), status: info.status ?? null };
  }
  return {
    status: info.status ?? null,
    type: info.rateLimitType ?? null,
    resetsAt: toMs(info.resetsAt),
    usingExtra: !!info.isUsingOverage,
    windows,
  };
}

const signIns = new Map(); // file -> { mtimeMs, who }

/**
 * Which Claude sign-in (person and organisation) a Claude run with the environment `env` uses, as Claude Code keeps it
 * in its settings file (.claude.json in CLAUDE_CONFIG_DIR, or in the home folder without it), or null when that
 * can't be read. Read again only when the file changes.
 */
export function signInOf(env = process.env, home = os.homedir()) {
  const file = path.join(env?.CLAUDE_CONFIG_DIR || home, '.claude.json');
  let mtimeMs;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    signIns.delete(file);
    return null;
  }
  const known = signIns.get(file);
  if (known && known.mtimeMs === mtimeMs) return known.who;
  let who = null;
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'))?.oauthAccount;
    if (o?.accountUuid) who = `${o.accountUuid}/${o.organizationUuid ?? ''}`;
  } catch {
    // being written right now, or not Claude Code's: unknown
  }
  signIns.set(file, { mtimeMs, who });
  return who;
}

/** Whether limits saved as `saved` belong to the sign-in `who` (anything goes when `who` isn't known). */
const sameSignIn = (saved, who) => !who || saved?.who === who;

export class RateLimits extends EventEmitter {
  constructor() {
    super();
    this.current = null; // { …parseRateLimitEvent, seenAt }
    this.file = null;
  }

  /** Keep the limits in `file` (so they show again after a restart) and read what is there. */
  useFile(file) {
    this.file = file;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved && typeof saved === 'object' && saved.windows) this.current = saved;
    } catch {
      // nothing saved yet
    }
  }

  /**
   * A stream-json line (or parsed event) from Claude: remember it if it is about limits. `who`: the sign-in the run
   * used (see signInOf); what an earlier sign-in said is not mixed in.
   */
  record(lineOrEvent, now = Date.now(), who = null) {
    let ev = lineOrEvent;
    if (typeof ev === 'string') {
      if (!ev.includes('"rate_limit_event"')) return false;
      try {
        ev = JSON.parse(ev);
      } catch {
        return false;
      }
    }
    const parsed = parseRateLimitEvent(ev);
    if (!parsed) return false;
    // A window this event doesn't mention keeps what it said before (and when it said it: a limit for one model is
    // only reported again after a run with that model), unless it has reset since.
    const windows = sameSignIn(this.current, who) ? { ...this.current?.windows } : {};
    for (const [k, w] of Object.entries(windows)) {
      if (w.resetsAt && w.resetsAt <= now) delete windows[k];
      else if (w.seenAt == null) windows[k] = { ...w, seenAt: this.current?.seenAt ?? null };
    }
    for (const [k, w] of Object.entries(parsed.windows)) windows[k] = { ...w, seenAt: now };
    this.current = { ...parsed, windows, seenAt: now, ...(who ? { who } : {}) };
    this.save();
    this.emit('change', this.current);
    return true;
  }

  /** The latest limits, or null; with `who`, only when they came from that sign-in (see signInOf). */
  get(who = null) {
    return this.current && sameSignIn(this.current, who) ? this.current : null;
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.current));
    } catch {
      // not worth failing a Claude run over
    }
  }
}

/**
 * The limits of every Claude account, one RateLimits each, kept in `dir` (limits.json for "Default",
 * limits-<account id>.json for the others). Emits 'change' (accountId, limits).
 */
export class AccountLimits extends EventEmitter {
  constructor() {
    super();
    this.dir = null;
    this.stores = new Map();
  }

  /** Keep each account's limits in a file in `dir` (read what is there as each account is first asked about). */
  useDir(dir) {
    this.dir = dir;
    this.stores.clear();
  }

  /** The store for the account `accountId` ('default' for the normal login). */
  for(accountId = 'default') {
    const id = String(accountId || 'default');
    let store = this.stores.get(id);
    if (!store) {
      store = new RateLimits();
      if (this.dir) store.useFile(path.join(this.dir, id === 'default' ? 'limits.json' : `limits-${id.replace(/[^\w-]+/g, '_')}.json`));
      store.on('change', (limits) => this.emit('change', id, limits));
      this.stores.set(id, store);
    }
    return store;
  }

  /** A stream-json line from a Claude run that used the account `accountId` (signed in as `who`, see signInOf). */
  record(lineOrEvent, accountId = 'default', now = Date.now(), who = null) {
    return this.for(accountId).record(lineOrEvent, now, who);
  }

  /** The latest limits of the account `accountId`, or null; with `who`, only those from that sign-in. */
  get(accountId = 'default', who = null) {
    return this.for(accountId).get(who);
  }
}

/** The one set of stores the app uses. */
export const rateLimits = new AccountLimits();
