// Plain-language view of Claude's usage limits (see server/limits.js), for the top bar and the model pickers.
// Some limits hold for one model only (e.g. a weekly limit for Opus, see server/modelLimits.js): when only such a limit
// is used up, other models can still work, so the page says so instead of "Claude limit reached".

import { MODEL_LABELS, fullModels, modelLabel, splitWindow } from '../../server/modelLimits.js';

// The periods Claude reports limits for, in the order they are shown.
const PERIODS = {
  five_hour: { short: '5 h', long: 'Next few hours', what: 'Claude\'s allowance for a 5-hour stretch', model: 'allowance for a 5-hour stretch' },
  seven_day: { short: 'week', long: 'This week', what: 'Claude\'s allowance for the week', model: 'weekly allowance' },
};
const PERIOD_ORDER = Object.keys(PERIODS);
const MODEL_ORDER = Object.keys(MODEL_LABELS);

const words = (s) => String(s ?? '').split(/[_\s]+/).filter(Boolean).join(' ');

/**
 * The names of a window: { short (for the button), long (its row), what (in a sentence), model (the model id it is
 * for, or null for a general limit) }. A limit for one model reads "This week, Fable model"; an unknown model gets its
 * name made readable ("This week, Mythos model"), and an unknown period plain words.
 */
export function windowNames(key) {
  const { period, model, rest } = splitWindow(key);
  const p = PERIODS[period] ?? (period ? { short: words(period), long: words(period)[0].toUpperCase() + words(period).slice(1), what: `the "${words(period)}" allowance`, model: `"${words(period)}" allowance` } : null);
  if (model) {
    const name = modelLabel(model);
    if (!p) return { short: name, long: `${name} model`, what: `the allowance for the ${name} model`, model };
    return { short: `${p.short} (${name})`, long: `${p.long}, ${name} model`, what: `the ${p.model} for the ${name} model`, model };
  }
  if (p && !rest) return { short: p.short, long: p.long, what: p.what, model: null };
  const extra = words(rest || key);
  if (p) return { short: `${p.short} (${extra})`, long: `${p.long} (${extra})`, what: `the ${p.model} for ${extra}`, model: null };
  return { short: extra, long: extra[0].toUpperCase() + extra.slice(1), what: `the "${extra}" allowance`, model: null };
}

/** Where a window goes in the list: general ones first (5 h, week), then each model's, most capable model first. */
function windowRank(key) {
  const { period, model } = splitWindow(key);
  const p = PERIOD_ORDER.indexOf(period);
  const m = model ? MODEL_ORDER.indexOf(model) : -1;
  return [model ? 1 : 0, p < 0 ? PERIOD_ORDER.length : p, model ? (m < 0 ? MODEL_ORDER.length : m) : 0];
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

/** " (as of 2 h ago)" when Claude's figure is older than a few minutes, else '' (it is as good as current). */
export function asOf(seenAt, now = Date.now()) {
  if (!seenAt || now - seenAt < 5 * 60000) return '';
  return ` (as of ${timeAgo(seenAt, now)})`;
}

/**
 * The limits to show, or null when Claude hasn't reported any (for example when it uses an API key):
 * { level: 'ok' | 'warning' | 'blocked', windows: [{ key, short, long, what, model, percent (0–100 or null), level,
 *   resetsAt, reset, seenAt }], top (the fullest window), seenAt, usingExtra, modelsOut }
 * A window whose reset time has passed counts as empty again ("reset"): Claude hasn't run since, so it can't say more.
 * Only a used-up general limit (5-hour, weekly) is 'blocked'; when only a model's own limit is used up, other models
 * can still work: the level is 'warning' and `modelsOut` lists those models ([{ model, name, resetsAt, seenAt }]).
 */
export function limitsView(limits, now = Date.now()) {
  if (!limits?.windows) return null;
  const keys = Object.keys(limits.windows).sort((a, b) => {
    const ra = windowRank(a);
    const rb = windowRank(b);
    return ra[0] - rb[0] || ra[2] - rb[2] || ra[1] - rb[1] || a.localeCompare(b);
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
    return { key, ...windowNames(key), percent, level, resetsAt: w.resetsAt ?? null, reset, seenAt: w.seenAt ?? limits.seenAt ?? null };
  });
  const rank = { ok: 0, warning: 1, blocked: 2 };
  const fullest = (list) => list.reduce((a, b) => (rank[b.level] > rank[a.level] || (rank[b.level] === rank[a.level] && (b.percent ?? -1) > (a.percent ?? -1)) ? b : a));
  const general = windows.filter((w) => !w.model);
  const out = fullModels(limits, now);
  const modelsOut = MODEL_ORDER.filter((m) => out[m]).concat(Object.keys(out).filter((m) => !MODEL_ORDER.includes(m)))
    .map((model) => ({ model, name: modelLabel(model), resetsAt: out[model].resetsAt, seenAt: out[model].seenAt }));
  const generalTop = general.length ? fullest(general) : null;
  if (generalTop?.level === 'blocked') {
    return { level: 'blocked', windows, top: generalTop, seenAt: limits.seenAt ?? null, usingExtra: !!limits.usingExtra, modelsOut };
  }
  // No general limit is used up: a model's own used-up limit is only a warning (other models can still work).
  const top = fullest(windows);
  const level = top.level === 'blocked' ? 'warning' : top.level;
  return { level, windows, top, seenAt: limits.seenAt ?? null, usingExtra: !!limits.usingExtra, modelsOut };
}

/** One line about a window, e.g. "27% used · starts over in 2 h 10 min (at 15:30)". */
export function windowText(w, now = Date.now()) {
  if (w.reset) return 'Started over since Claude last worked: full allowance again';
  const used = w.percent == null ? 'Used: unknown' : `${w.percent}% used`;
  const fresh = w.model ? asOf(w.seenAt, now) : '';
  if (!w.resetsAt) return `${used}${fresh}`;
  const when = `${timeUntil(w.resetsAt, now)} (at ${clockTime(w.resetsAt, now)})`;
  if (w.level === 'blocked' && w.model) return `${used}${fresh}: ${modelLabel(w.model)} can't work until this starts over, in ${when}`;
  if (w.level === 'blocked') return `${used}: Claude can't work until this starts over, in ${when}`;
  return `${used}${fresh} · starts over in ${when}`;
}

/** "Fable's limit is used up until 18:00" for one entry of limitsView's `modelsOut`. */
export function modelOutText(m, now = Date.now()) {
  return `${m.name}'s limit is used up${m.resetsAt ? ` until ${clockTime(m.resetsAt, now)}` : ''}`;
}

/** The text on the top-bar button. */
export function buttonText(view, now = Date.now()) {
  if (view.level === 'blocked') return `Claude limit reached · back in ${view.top.resetsAt ? timeUntil(view.top.resetsAt, now) : 'a while'}`;
  const out = view.modelsOut ?? [];
  if (out.length === 1) return `${modelOutText(out[0], now)} · other models can still work`;
  if (out.length > 1) {
    const names = out.map((m) => m.name);
    return `${names.slice(0, -1).join(', ')} and ${names.at(-1)} limits are used up · other models can still work`;
  }
  return `Claude usage · ${view.windows.map((w) => `${w.short} ${w.percent == null ? '?' : `${w.percent}%`}`).join(' · ')}`;
}

/**
 * For the model pickers: the models whose own limit is used up right now, by Claude's last report `limits`, each with
 * what to show next to it: { fable: { name, resetsAt, seenAt, text: 'used up until 18:00 (as of 2 h ago)' } }.
 * A limit whose reset time has passed is left out (available again).
 */
export function usedUpModels(limits, now = Date.now()) {
  const out = {};
  for (const [model, f] of Object.entries(fullModels(limits, now))) {
    out[model] = { name: modelLabel(model), resetsAt: f.resetsAt, seenAt: f.seenAt, text: `used up${f.resetsAt ? ` until ${clockTime(f.resetsAt, now)}` : ''}${asOf(f.seenAt, now)}` };
  }
  return out;
}
