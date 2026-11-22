// Plain-language view of Claude's usage limits (see server/limits.js), for the top bar.

const NAMES = {
  five_hour: { short: '5 h', long: 'Next few hours', what: 'Claude\'s allowance for a 5-hour stretch' },
  seven_day: { short: 'week', long: 'This week', what: 'Claude\'s allowance for the week' },
  seven_day_opus: { short: 'week (Opus)', long: 'This week, Opus model', what: 'the weekly allowance for the Opus model' },
  seven_day_sonnet: { short: 'week (Sonnet)', long: 'This week, Sonnet model', what: 'the weekly allowance for the Sonnet model' },
};
const ORDER = Object.keys(NAMES);

function nameOf(key) {
  return NAMES[key] ?? { short: key.replace(/_/g, ' '), long: key.replace(/_/g, ' '), what: `the "${key.replace(/_/g, ' ')}" allowance` };
}

/** "2 h 10 min", "5 min", "3 days 4 h" until `at` (ms). */
export function timeUntil(at, now = Date.now()) {
  const mins = Math.max(1, Math.round((at - now) / 60000));
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return mins % 60 ? `${hours} h ${mins % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} ${days === 1 ? 'day' : 'days'} ${hours % 24} h` : `${days} ${days === 1 ? 'day' : 'days'}`;
}

/** "3 min ago", "just now", "2 h ago". */
export function timeAgo(at, now = Date.now()) {
  const mins = Math.round((now - at) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** A reset time as the person reads it: "15:30" today, else "Tue 15:30". */
export function clockTime(at, now = Date.now()) {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return new Date(now).toDateString() === d.toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/**
 * The limits to show, or null when Claude hasn't reported any (for example when it uses an API key):
 * { level: 'ok' | 'warning' | 'blocked', windows: [{ key, short, long, what, percent (0–100 or null), level, resetsAt, reset }],
 *   top (the fullest window), seenAt, usingExtra }
 * A window whose reset time has passed counts as empty again ("reset"): Claude hasn't run since, so it can't say more.
 */
export function limitsView(limits, now = Date.now()) {
  if (!limits?.windows) return null;
  const keys = Object.keys(limits.windows).sort((a, b) => {
    const ia = ORDER.indexOf(a);
    const ib = ORDER.indexOf(b);
    return (ia < 0 ? ORDER.length : ia) - (ib < 0 ? ORDER.length : ib) || a.localeCompare(b);
  });
  if (!keys.length) return null;
  const windows = keys.map((key) => {
    const w = limits.windows[key];
    const reset = !!w.resetsAt && w.resetsAt <= now;
    const percent = reset ? 0 : w.used == null ? null : Math.round(Math.min(1, Math.max(0, w.used)) * 100);
    const level = reset ? 'ok'
      : w.status === 'rejected' || percent >= 100 ? 'blocked'
      : w.status === 'allowed_warning' || percent >= 75 ? 'warning'
      : 'ok';
    return { key, ...nameOf(key), percent, level, resetsAt: w.resetsAt ?? null, reset };
  });
  const rank = { ok: 0, warning: 1, blocked: 2 };
  const top = windows.reduce((a, b) => (rank[b.level] > rank[a.level] || (rank[b.level] === rank[a.level] && (b.percent ?? -1) > (a.percent ?? -1)) ? b : a));
  return { level: top.level, windows, top, seenAt: limits.seenAt ?? null, usingExtra: !!limits.usingExtra };
}

/** One line about a window, e.g. "27% used · starts over in 2 h 10 min (at 15:30)". */
export function windowText(w, now = Date.now()) {
  if (w.reset) return 'Started over since Claude last worked: full allowance again';
  const used = w.percent == null ? 'Used: unknown' : `${w.percent}% used`;
  if (!w.resetsAt) return used;
  const when = `${timeUntil(w.resetsAt, now)} (at ${clockTime(w.resetsAt, now)})`;
  if (w.level === 'blocked') return `${used}: Claude can't work until this starts over, in ${when}`;
  return `${used} · starts over in ${when}`;
}

/** The text on the top-bar button. */
export function buttonText(view, now = Date.now()) {
  if (view.level === 'blocked') return `Claude limit reached · back in ${view.top.resetsAt ? timeUntil(view.top.resetsAt, now) : 'a while'}`;
  return `Claude usage · ${view.windows.map((w) => `${w.short} ${w.percent == null ? '?' : `${w.percent}%`}`).join(' · ')}`;
}
