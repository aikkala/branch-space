import { parseRateLimitEvent } from './limits.js';

/**
 * Claude's usage limit: telling from what Claude says that its usage allowance is used up, and when it starts over.
 * Shared by claude.js (which ends a run that stays open after the limit stopped it), jobs.js (a branch stopped by the
 * limit gets its own state, see Jobs.finish), tasks.js (autopilot waits for the reset) and the other kinds of runs.
 */

/** Does Claude's final message say it stopped because of a usage or rate limit? */
export function looksRateLimited(text) {
  return /rate.?limit|usage limit|limit (has been )?reached|reached your .*limit|hit your .*limit|\d+-hour limit|weekly limit|too many requests|\b429\b|overloaded/i.test(String(text ?? ''));
}

/** How long autopilot waits when Claude doesn't say when its usage limit resets. */
export const LIMIT_FALLBACK_MS = 60 * 60 * 1000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The calendar date/time of `t` in time zone `tz` (null: this computer's), as numbers. */
function partsIn(t, tz) {
  if (!tz) {
    const d = new Date(t);
    return { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), h: d.getHours(), mi: d.getMinutes() };
  }
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  });
  const p = Object.fromEntries(fmt.formatToParts(t).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, mo: p.month - 1, d: p.day, h: p.hour % 24, mi: p.minute };
}

/** The moment that is y-mo-d h:mi in time zone `tz` (null: this computer's). */
function momentIn({ y, mo, d, h, mi }, tz) {
  if (!tz) return new Date(y, mo, d, h, mi).getTime();
  const wall = Date.UTC(y, mo, d, h, mi);
  const offset = (t) => {
    const p = partsIn(t, tz);
    return Date.UTC(p.y, p.mo, p.d, p.h, p.mi) - Math.floor(t / 60000) * 60000;
  };
  const first = wall - offset(wall);
  return wall - offset(first);
}

/**
 * When Claude's usage limit resets, from its message (e.g. "You've hit your 5-hour limit · resets 3pm",
 * "… resets 3:30pm (Europe/Helsinki)", "… resets Nov 23, 9am", "Claude AI usage limit reached|1700000000"), as a
 * timestamp after `now`, or null when the message doesn't say.
 */
export function limitResetsAt(text, now = Date.now()) {
  text = String(text ?? '');
  const epoch = text.match(/\|(\d{10})\b/);
  if (epoch) {
    const t = Number(epoch[1]) * 1000;
    return t > now ? t : null;
  }
  const m = text.match(/resets?\s+(?:at\s+|on\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([^)]+)\))?/i);
  if (!m || (!m[4] && !m[5])) return null;
  let tz = m[6]?.trim() || null;
  if (tz) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
    } catch {
      tz = null;
    }
  }
  let h = Number(m[3]);
  const mi = Number(m[4] ?? 0);
  if (m[5]) h = (h % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0);
  if (h > 23 || mi > 59) return null;
  const today = partsIn(now, tz);
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (m[1] && month < 0) return null;
  let t;
  if (month >= 0) {
    t = momentIn({ y: today.y, mo: month, d: Number(m[2]), h, mi }, tz);
    if (t < now - 24 * 3600 * 1000) t = momentIn({ y: today.y + 1, mo: month, d: Number(m[2]), h, mi }, tz);
  } else {
    t = momentIn({ ...today, h, mi }, tz);
    if (t <= now) t = momentIn({ ...today, d: today.d + 1, h, mi }, tz);
  }
  // Something odd (in the past, or weeks away): don't trust it.
  return Number.isFinite(t) && t > now && t - now < 8 * 24 * 3600 * 1000 ? t : null;
}

/**
 * Does `text` say Claude's usage allowance is used up ("You've hit your 5-hour limit · resets 1:10pm", "Claude AI
 * usage limit reached|1700000000", "You've reached your Fable limit")? Stricter than looksRateLimited: being too busy
 * for a moment (overloaded, too many requests) isn't a usage limit.
 */
export function isUsageLimitText(text) {
  return /usage limit|limit (has been )?reached|(reached|hit) your .*limit|\d+-hour limit|weekly limit|out of (extra )?usage/i.test(String(text ?? ''));
}

/**
 * Whether one event of Claude's stream (stream-json) says its usage limit stopped it, or null:
 * { final, resetsAt, text }. `final`: Claude's last word, its `result` event turned away with the limit (api_error
 * "usage_limit_reached", or an error result whose text says so); nothing more comes after it. Not final: a
 * `rate_limit_event` whose status is "rejected", which comes just before that result (but Claude may still carry
 * on, say on another model, so it counts only until Claude says something again). `resetsAt`: when the allowance
 * starts over (ms), from the event or the message, or null.
 */
export function usageLimitOf(ev, now = Date.now()) {
  if (!ev || typeof ev !== 'object') return null;
  if (ev.type === 'result') {
    const text = typeof ev.result === 'string' ? ev.result : '';
    const flagged = ev.api_error === 'usage_limit_reached' || ev.error === 'usage_limit_reached';
    if (!flagged && !(ev.is_error && isUsageLimitText(text))) return null;
    return { final: true, resetsAt: limitResetsAt(text, now), text: text || null };
  }
  if (ev.type === 'rate_limit_event') {
    const parsed = parseRateLimitEvent(ev);
    if (parsed?.status !== 'rejected') return null;
    return { final: false, resetsAt: parsed.resetsAt && parsed.resetsAt > now ? parsed.resetsAt : null, text: null };
  }
  return null;
}
