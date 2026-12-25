import crypto from 'node:crypto';

// Logging in a device by its code (the way a TV or `gh auth login` does it). A browser without the token (usually a
// phone) asks for a pairing request on the login page and shows its short code; the person types that code into a
// browser that is logged in already (Settings → App → Log in another device), sees which browser asked, and approves
// it; the waiting browser, which asks every couple of seconds, then gets the login cookie. See docs/security.md.
//
// Each request has two parts that are kept apart on purpose:
// - its id: 192 random bits, known only to the waiting browser, and the only thing that can claim the cookie, once;
// - its code (K7QF-2MX): short enough to type, shown on the waiting browser's screen, and good only for finding the
//   request to approve (by a browser that has the token). Guessing a code gets nobody in: approving it logs in the
//   browser that showed it, and only that browser has the id.
//
// Requests are kept in memory only (a restart forgets them), for PAIR_MS, at most MAX_PENDING at once (the oldest
// goes); one address may start only STARTS_PER_MINUTE a minute, and after WRONG_LIMIT wrong codes within a minute,
// codes are refused for a minute.

/** How long a pairing request (and its code) stays good. */
export const PAIR_MS = 5 * 60000;
/** How long an approved request can still be claimed when it was approved near its end. */
export const CLAIM_MS = 30000;
/** How many requests are kept at once: a new one beyond that drops the oldest. */
export const MAX_PENDING = 20;
/** How many requests one address may start in a minute. */
export const STARTS_PER_MINUTE = 10;
/** How many wrong codes within a minute make codes refused for a minute. */
export const WRONG_LIMIT = 5;
const MINUTE = 60000;

/** The letters a code is made of: no 0/O, 1/I/L, which are easily mixed up. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
/** How many letters a code has (shown as 4, a dash, and 3): 31^7, about 2.7 × 10^10 codes. */
export const CODE_LENGTH = 7;

/** A new random code, as shown: `K7QF-2MX`. */
export function newCode() {
  let s = '';
  for (let i = 0; i < CODE_LENGTH; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** A typed code as it is kept: capitals, without spaces or dashes ("k7qf 2mx" → "K7QF2MX"). */
export const plainCode = (typed) => String(typed ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');

/** A rough name for the browser and system of a User-Agent: "Chrome on Android", "Safari on iOS", or "A browser". */
export function describeBrowser(userAgent) {
  const ua = String(userAgent ?? '');
  const browser = /\bEdgA?\//.test(ua) || /\bEdgiOS\//.test(ua) ? 'Edge'
    : /\bOPR\/|\bOPiOS\//.test(ua) ? 'Opera'
      : /\bSamsungBrowser\//.test(ua) ? 'Samsung Internet'
        : /\bFirefox\/|\bFxiOS\//.test(ua) ? 'Firefox'
          : /\b(Headless)?Chrome\/|\bCriOS\/|\bChromium\//.test(ua) ? 'Chrome'
            : /\bSafari\//.test(ua) && /\bVersion\//.test(ua) ? 'Safari'
              : /\bcurl\//i.test(ua) ? 'curl'
                : null;
  const system = /\bAndroid\b/.test(ua) ? 'Android'
    : /\b(iPhone|iPad|iPod)\b/.test(ua) ? 'iOS'
      : /\bCrOS\b/.test(ua) ? 'ChromeOS'
        : /\bWindows\b/.test(ua) ? 'Windows'
          : /\bMac OS X\b|\bMacintosh\b/.test(ua) ? 'macOS'
            : /\bLinux\b/.test(ua) ? 'Linux'
              : null;
  if (!browser) return system ? `A browser on ${system}` : 'A browser';
  return system ? `${browser} on ${system}` : browser;
}

const plainAddress = (a) => String(a ?? '').trim().replace(/^::ffff:/i, '');
const loopback = (a) => a === '::1' || /^127\./.test(a) || a === 'localhost';

/**
 * Where request `req` came from, for the person approving it and for the limit on starts: `{ from, viaProxy }`. Behind
 * a proxy on this computer every request comes from 127.0.0.1, so then the last address in X-Forwarded-For (the one
 * the nearest proxy saw) is shown instead, as a hint only: a proxy can be told anything further back.
 */
export function requestAddress(req) {
  const socket = plainAddress(req.socket?.remoteAddress ?? req.ip);
  const forwarded = String(req.headers?.['x-forwarded-for'] ?? '').split(',').map(plainAddress).filter(Boolean);
  const last = forwarded.at(-1);
  if (last && (!socket || loopback(socket)) && /^[0-9A-Fa-f.:]{2,45}$/.test(last)) return { from: last, viaProxy: true };
  return { from: socket || 'unknown', viaProxy: false };
}

/**
 * The pairing requests of one server (`now`: the clock, `log`: where approvals and denials are said, the app log).
 * Plain logic; the routes are in loginToken.js (requireToken).
 */
export function pairLogins({ now = Date.now, log = console, max = MAX_PENDING, startsPerMinute = STARTS_PER_MINUTE, wrongLimit = WRONG_LIMIT } = {}) {
  const byId = new Map(); // id -> { id, code, browser, from, viaProxy, at, until, state: 'pending' | 'approved' | 'denied' }
  const starts = new Map(); // address -> times it started a request within the last minute
  let wrong = []; // times of wrong codes within the last minute
  let refuseUntil = 0;

  const prune = () => {
    const t = now();
    for (const [id, r] of byId) if (r.until <= t) byId.delete(id);
    for (const [a, times] of starts) {
      const recent = times.filter((x) => x > t - MINUTE);
      if (recent.length) starts.set(a, recent);
      else starts.delete(a);
    }
    wrong = wrong.filter((x) => x > t - MINUTE);
  };
  const pendingByCode = (typed) => {
    const code = plainCode(typed);
    if (!code) return null;
    for (const r of byId.values()) if (r.state === 'pending' && plainCode(r.code) === code) return r;
    return null;
  };
  const details = (r) => ({ code: r.code, browser: r.browser, from: r.from, viaProxy: r.viaProxy, at: r.at, age: Math.max(0, now() - r.at) });
  /** Finds the pending request for `typed`, counting a miss; `{ request }` or `{ status, error }`. */
  const find = (typed) => {
    prune();
    if (refuseUntil > now()) {
      return { status: 429, error: `Too many wrong codes: try again in ${Math.ceil((refuseUntil - now()) / 1000)} s.` };
    }
    const r = pendingByCode(typed);
    if (r) return { request: r };
    wrong.push(now());
    if (wrong.length >= wrongLimit) {
      refuseUntil = now() + MINUTE;
      wrong = [];
      log.warn?.(`branch-space: ${wrongLimit} wrong device login codes within a minute: codes are refused for a minute.`);
    }
    return { status: 404, error: 'No device is waiting with that code. Check it on the other device, or get a new one there.' };
  };

  return {
    /** Starts a request for the browser of `req`: `{ id, code, ms }`, or `{ status: 429, error }` when its address started too many. */
    start(req) {
      prune();
      const { from, viaProxy } = requestAddress(req);
      const times = starts.get(from) ?? [];
      if (times.length >= startsPerMinute) {
        return { status: 429, error: 'Too many login codes asked for from this address: try again in a minute.' };
      }
      starts.set(from, [...times, now()]);
      while (byId.size >= max) byId.delete(byId.keys().next().value);
      let code;
      do code = newCode(); while ([...byId.values()].some((r) => plainCode(r.code) === plainCode(code)));
      const id = crypto.randomBytes(24).toString('base64url');
      byId.set(id, { id, code, browser: describeBrowser(req.headers?.['user-agent']), from, viaProxy, at: now(), until: now() + PAIR_MS, state: 'pending' });
      return { id, code, ms: PAIR_MS };
    },
    /**
     * What the waiting browser with the id `id` is told: 'pending', 'approved' (once: the request is then gone, and the
     * caller logs the browser in), 'denied' (once) or 'expired' (also for an unknown id).
     */
    poll(id) {
      prune();
      const r = typeof id === 'string' ? byId.get(id) : null;
      if (!r) return 'expired';
      if (r.state === 'pending') return 'pending';
      byId.delete(id);
      return r.state;
    },
    /** The pending request with the code `typed`, for the person to confirm: `{ request }` (its details) or `{ status, error }`. */
    lookup(typed) {
      const found = find(typed);
      return found.request ? { request: details(found.request) } : found;
    },
    /** Approves (`approve` true) or denies the pending request with the code `typed`: `{ request }` or `{ status, error }`. */
    decide(typed, approve) {
      const found = find(typed);
      if (!found.request) return found;
      const r = found.request;
      r.state = approve ? 'approved' : 'denied';
      // (Approved near its end: still claimable for a little while, as the waiting browser asks every couple of seconds.)
      r.until = Math.max(r.until, now() + CLAIM_MS);
      const said = `${r.browser}, from ${r.from}${r.viaProxy ? ' (as the proxy says)' : ''}, code ${r.code}`;
      if (approve) log.log?.(`branch-space: logged in another device by its code: ${said}.`);
      else log.log?.(`branch-space: turned down a device login: ${said}.`);
      return { request: details(r) };
    },
    /** How many requests are kept (for the tests). */
    get size() {
      prune();
      return byId.size;
    },
  };
}
