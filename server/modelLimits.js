// Claude's usage limits that belong to one model only (for example a weekly limit for Opus), told apart from the
// general ones (5-hour, weekly) that hold for every model. Plain code without Node's own modules, so the page uses it
// too (web/src/limits.js, ModelPick.jsx): the server to keep planning off a used-up model, the page to say so.
//
// Branch Space only knows what Claude reported after its last run (see limits.js); a limit whose reset time has passed
// counts as available again, since nothing newer was said.

/** Plain names of the model families, by the id Settings uses for them. */
export const MODEL_LABELS = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };

// Words that follow a window's period without naming a model (e.g. "seven_day_oauth_apps").
const NOT_MODELS = new Set(['oauth', 'apps', 'api', 'cowork', 'overage', 'extra', 'total', 'all']);
// The periods Claude reports windows for, longest first, so "seven_day_opus" splits into "seven_day" + "opus".
const PERIODS = ['five_hour', 'seven_day'];

/** A model's plain name: 'fable' → 'Fable'; an unknown one is made readable ('mythos' → 'Mythos'). */
export function modelLabel(id) {
  if (!id) return null;
  const key = String(id).toLowerCase();
  if (MODEL_LABELS[key]) return MODEL_LABELS[key];
  return key.split(/[_\s-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/**
 * The period and model a window's key names: 'seven_day_opus' → { period: 'seven_day', model: 'opus' },
 * 'five_hour' → { period: 'five_hour', model: null }. A suffix that isn't a model ('seven_day_oauth_apps') gives
 * model null with the suffix in `rest`. A version after the model ('seven_day_opus_4') is left out of the model.
 */
export function splitWindow(key) {
  const k = String(key ?? '').toLowerCase();
  let period = PERIODS.find((p) => k === p || k.startsWith(`${p}_`)) ?? null;
  if (!period) {
    // An unknown period ("thirty_day_opus"): the first two words, when they look like one.
    const m = /^([a-z]+_(?:hour|hours|day|days|week|weeks|month|months))(?:_|$)/.exec(k);
    period = m ? m[1] : null;
  }
  const rest = period ? k.slice(period.length).replace(/^_/, '') : k;
  if (!period) {
    const family = Object.keys(MODEL_LABELS).find((f) => new RegExp(`(^|_)${f}(_|$)`).test(k));
    return { period: null, model: family ?? null, rest: family ? '' : rest };
  }
  if (!rest) return { period, model: null, rest: '' };
  const m = /^([a-z]+)(?:_\d+)*$/.exec(rest);
  if (m && !NOT_MODELS.has(m[1])) return { period, model: m[1], rest: '' };
  return { period, model: null, rest };
}

/** The model a window is for ('opus'), or null for a general one. */
export function windowModel(key) {
  return splitWindow(key).model;
}

/** Whether the window `w` (as kept in limits.js) is used up at `now`: not once its reset time has passed. */
export function windowFull(w, now = Date.now()) {
  if (!w) return false;
  if (w.resetsAt && w.resetsAt <= now) return false;
  return w.status === 'rejected' || (typeof w.used === 'number' && w.used >= 1);
}

/**
 * The models whose own limit is used up right now, by Claude's last report `limits` (see limits.js):
 * { opus: { resetsAt (ms or null), seenAt (when Claude said so, ms or null), key } }. Several windows for one model:
 * the one that starts over last counts. Empty when nothing is known.
 */
export function fullModels(limits, now = Date.now()) {
  const out = {};
  for (const [key, w] of Object.entries(limits?.windows ?? {})) {
    const model = windowModel(key);
    if (!model || !windowFull(w, now)) continue;
    const known = out[model];
    if (known && (known.resetsAt == null || (w.resetsAt != null && w.resetsAt <= known.resetsAt))) continue;
    out[model] = { resetsAt: w.resetsAt ?? null, seenAt: w.seenAt ?? limits.seenAt ?? null, key };
  }
  return out;
}

/** Whether a general limit (one for every model: 5-hour, weekly) is used up right now. */
export function generalFull(limits, now = Date.now()) {
  return Object.entries(limits?.windows ?? {}).some(([key, w]) => !windowModel(key) && windowFull(w, now));
}

/** Models from the most capable down: "the next best one" when a model's limit is used up. */
export const MODEL_ORDER = ['fable', 'opus', 'sonnet', 'haiku'];

/**
 * The next best model to `model` among `allowed` (ids) that isn't in `full` (ids): the next one down, else the
 * nearest one up. '' when none is left.
 */
export function nextModel(model, allowed = MODEL_ORDER, full = []) {
  const i = MODEL_ORDER.indexOf(model);
  const ok = (m) => m !== model && allowed.includes(m) && !full.includes(m);
  const down = MODEL_ORDER.slice(i + 1);
  const up = MODEL_ORDER.slice(0, Math.max(i, 0)).reverse();
  return [...down, ...up].find(ok) ?? '';
}
