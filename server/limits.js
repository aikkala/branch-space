import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

/**
 * Claude's usage limits (how much of the subscription's 5-hour and weekly allowance is used), as last reported by
 * the Claude Code CLI. Every `claude -p --output-format stream-json` run prints `rate_limit_event` lines; spawnClaude
 * (claude.js) passes them here, saying which Claude account the run used (see accounts.js). The limits belong to the
 * account, so there is one store per account, shared by every project that uses it (see AccountLimits).
 *
 * The store only knows what the last Claude run said: nothing is asked of Anthropic directly.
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

  /** A stream-json line (or parsed event) from Claude: remember it if it is about limits. */
  record(lineOrEvent, now = Date.now()) {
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
    // A window this event doesn't mention keeps what it said before, unless it has reset since.
    const windows = { ...this.current?.windows };
    for (const [k, w] of Object.entries(windows)) if (w.resetsAt && w.resetsAt <= now) delete windows[k];
    Object.assign(windows, parsed.windows);
    this.current = { ...parsed, windows, seenAt: now };
    this.save();
    this.emit('change', this.current);
    return true;
  }

  get() {
    return this.current;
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

  /** A stream-json line from a Claude run that used the account `accountId`. */
  record(lineOrEvent, accountId = 'default', now = Date.now()) {
    return this.for(accountId).record(lineOrEvent, now);
  }

  /** The latest limits of the account `accountId`, or null. */
  get(accountId = 'default') {
    return this.for(accountId).get();
  }
}

/** The one set of stores the app uses. */
export const rateLimits = new AccountLimits();
