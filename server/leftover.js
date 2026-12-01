// "Use leftover Claude allowance" (Settings, for the whole app, off until the person switches it on): when part of
// Claude's 5-hour or weekly allowance is still unused shortly before it starts over, Branch Space switches autopilot
// on by itself in the projects the person ticked, so that allowance isn't wasted.
//
// It only uses what Branch Space already knows about Claude's usage (limits.js: what the last Claude run of each
// account reported, as in the top bar); nothing is asked of Anthropic. Autopilot then works by its usual rules (the
// project's own autopilot choices: how many tasks at once, gathering work on one branch, planning first) and never
// merges into the main line or sends anything to GitHub. Not available when Claude uses an API key
// (BRANCH_SPACE_USE_API_KEY=1): there are no usage limits to read then.
//
// Kept in leftover-allowance.json in the app's state folder, together with which allowance it last started autopilot
// for in each project, so stopping autopilot by hand isn't undone a minute later (and not after a restart either).

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './projects.js';
import { fullModels, generalFull, modelLabel, windowModel } from './modelLimits.js';

const FILE = 'leftover-allowance.json';
const HOUR = 3600 * 1000;

/** The allowances it looks at, with how Settings and the messages name them. */
export const LEFTOVER_WINDOWS = {
  five_hour: { name: 'the 5-hour allowance' },
  seven_day: { name: 'the weekly allowance' },
};

/** The choices offered in Settings: how close the reset must be (hours), and how much must be unused (percent). */
export const WITHIN_CHOICES = [0.5, 1, 1.5, 2, 3, 4];
export const UNUSED_CHOICES = [10, 20, 30, 40, 50, 60, 70];

export const DEFAULT_LEFTOVER = Object.freeze({
  on: false,
  withinHours: 1.5,
  minUnused: 30,
  projects: [],
  hours: { on: false, from: '22:00', to: '07:00' },
});

/** "7:5" or "07:05" → "07:05"; null when the text isn't a time of day. */
export function cleanClock(value) {
  const m = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(String(value ?? ''));
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

const nearest = (choices, v, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return choices.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
};

/**
 * The settings with anything missing or wrong filled in: { on, withinHours, minUnused, projects (folders), hours: {
 * on, from, to } }, plus `started` (project folder → the allowance it last started autopilot for, "<window>@<reset>").
 */
export function cleanLeftoverSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const projects = Array.isArray(r.projects) ? [...new Set(r.projects.filter((p) => typeof p === 'string' && p))] : [];
  const started = {};
  for (const [folder, mark] of Object.entries(r.started && typeof r.started === 'object' ? r.started : {})) {
    if (typeof mark === 'string') started[folder] = mark;
  }
  return {
    on: r.on === true,
    withinHours: nearest(WITHIN_CHOICES, r.withinHours, DEFAULT_LEFTOVER.withinHours),
    minUnused: nearest(UNUSED_CHOICES, r.minUnused, DEFAULT_LEFTOVER.minUnused),
    projects,
    hours: {
      on: r.hours?.on === true,
      from: cleanClock(r.hours?.from) ?? DEFAULT_LEFTOVER.hours.from,
      to: cleanClock(r.hours?.to) ?? DEFAULT_LEFTOVER.hours.to,
    },
    started,
  };
}

export function readLeftoverSettings(stateDir = STATE_DIR) {
  try {
    return cleanLeftoverSettings(JSON.parse(fs.readFileSync(path.join(stateDir, FILE), 'utf8')));
  } catch {
    return cleanLeftoverSettings(null);
  }
}

function writeLeftover(stateDir, settings) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, FILE), JSON.stringify(settings, null, 2));
  return settings;
}

/**
 * Change some settings: `changes` like { on: true }, { withinHours: 2 }, { project: { path, on } } (tick or untick one
 * project), { hours: { on, from, to } }. A time that isn't a time of day is refused. Returns them all.
 */
export function saveLeftoverSettings(stateDir = STATE_DIR, changes = {}) {
  const current = readLeftoverSettings(stateDir);
  const c = changes ?? {};
  if ('on' in c) current.on = !!c.on;
  if ('withinHours' in c) current.withinHours = nearest(WITHIN_CHOICES, c.withinHours, current.withinHours);
  if ('minUnused' in c) current.minUnused = nearest(UNUSED_CHOICES, c.minUnused, current.minUnused);
  if (c.project && typeof c.project.path === 'string' && c.project.path) {
    const others = current.projects.filter((p) => p !== c.project.path);
    current.projects = c.project.on ? [...others, c.project.path] : others;
  }
  if (c.hours && typeof c.hours === 'object') {
    if ('on' in c.hours) current.hours.on = !!c.hours.on;
    for (const end of ['from', 'to']) {
      if (!(end in c.hours)) continue;
      const clock = cleanClock(c.hours[end]);
      if (!clock) throw new Error('Write the time as hours and minutes, such as 22:00 or 07:30');
      current.hours[end] = clock;
    }
  }
  return writeLeftover(stateDir, current);
}

/** Minutes since midnight of "HH:MM". */
const minutesOf = (clock) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/**
 * Whether `date` falls in the time window `hours` ({ on, from, to }, local time). Off means any time. A window that
 * crosses midnight (22:00 to 07:00) works; from and to the same means the whole day.
 */
export function inHours(hours, date = new Date()) {
  if (!hours?.on) return true;
  const from = minutesOf(hours.from);
  const to = minutesOf(hours.to);
  const now = date.getHours() * 60 + date.getMinutes();
  if (from === to) return true;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/** How much of a window is used (0–1), counting one whose reset time has passed as empty; null when unknown. */
function usedOf(w, now) {
  if (!w) return null;
  if (w.resetsAt && w.resetsAt <= now) return 0;
  return typeof w.used === 'number' ? Math.min(1, Math.max(0, w.used)) : null;
}

/**
 * Whether allowance is about to go unused, by Claude's last usage report `limits` (see limits.js) and the settings
 * `{ withinHours, minUnused }`. Returns { chance: { key, name, unused (0–1), resetsAt } } for the allowance that starts
 * over soonest, or { reason } saying in plain words why not. Never when Claude is held up by any limit right now, nor
 * when the other allowance (weekly for the 5-hour one, and the other way round) is itself nearly used up: then the
 * leftover isn't really spare.
 */
export function leftoverChance(limits, { withinHours, minUnused }, now = Date.now()) {
  if (!limits?.windows) return { reason: "Claude hasn't reported its usage yet. It does each time it works." };
  const windows = limits.windows;
  const held = Object.values(windows).some((w) => {
    const used = usedOf(w, now);
    return !(w.resetsAt && w.resetsAt <= now) && (w.status === 'rejected' || (used != null && used >= 1));
  });
  if (held || (limits.status === 'rejected' && !(limits.resetsAt && limits.resetsAt <= now))) {
    // Only a model's own limit (see modelLimits.js): still held back, since queued work may be set to that model.
    const out = Object.keys(fullModels(limits, now));
    if (out.length && !generalFull(limits, now) && !(limits.status === 'rejected' && !windowModel(limits.type ?? ''))) {
      return { reason: `${out.map(modelLabel).join(' and ')}'s own usage limit is used up right now, so autopilot doesn't start by itself.` };
    }
    return { reason: "Claude's usage limit is used up right now." };
  }
  const share = minUnused / 100;
  const horizon = now + withinHours * HOUR;
  const options = [];
  for (const key of Object.keys(LEFTOVER_WINDOWS)) {
    const w = windows[key];
    if (!w?.resetsAt || w.resetsAt <= now || w.resetsAt > horizon) continue;
    const used = usedOf(w, now);
    if (used == null || 1 - used < share) continue;
    // The other allowance must have room too, unless it also starts over soon.
    const others = Object.keys(LEFTOVER_WINDOWS).filter((k) => k !== key && windows[k]);
    const tight = others.some((k) => {
      const o = windows[k];
      const oUsed = usedOf(o, now);
      const soon = o.resetsAt && o.resetsAt <= horizon;
      return !soon && oUsed != null && 1 - oUsed < share;
    });
    if (tight) continue;
    options.push({ key, name: LEFTOVER_WINDOWS[key].name, unused: 1 - used, resetsAt: w.resetsAt });
  }
  if (!options.length) return { reason: 'No allowance is about to start over with enough of it unused.' };
  options.sort((a, b) => a.resetsAt - b.resetsAt);
  return { chance: options[0] };
}

/** The mark remembering that autopilot was started for this allowance (the window and when it starts over). */
export const chanceMark = (chance) => `${chance.key}@${chance.resetsAt}`;

/** "12:30" or, another day, "Dec 3, 12:30". */
function clock(t, now) {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return new Date(now).toDateString() === d.toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

/** What is said when autopilot started by itself for `chance`. */
export function startedText(chance, now = Date.now()) {
  return `Autopilot started by itself: ${Math.round(chance.unused * 100)}% of ${chance.name} was still unused and starts over at ${clock(chance.resetsAt, now)}.`;
}

/**
 * Checks every minute whether allowance is about to go unused and, when it is, starts autopilot in the ticked
 * projects. Given:
 * - `limitsFor(folder)`: the usage limits of the Claude account the project in `folder` uses (or null);
 * - `start(folder, chance)`: switch autopilot on there; resolves with 'started', or a word for why not ('on' when it
 *   runs already, 'nothing' when there are no tasks for it, 'gone' when the project can't be opened, 'busy');
 * - `apiKey()`: whether Claude uses an API key (then it does nothing).
 */
export class LeftoverPilot {
  constructor({ stateDir = STATE_DIR, limitsFor, start, apiKey = () => process.env.BRANCH_SPACE_USE_API_KEY === '1', now = () => Date.now(), log = console } = {}) {
    this.stateDir = stateDir;
    this.limitsFor = limitsFor;
    this.start = start;
    this.apiKey = apiKey;
    this.now = now;
    this.log = log;
    this.timer = null;
    this.checking = null;
    this.lastStarts = []; // the latest few starts, for Settings: { at, folder, text }
  }

  settings() {
    return readLeftoverSettings(this.stateDir);
  }

  /** Check every `every` ms (a minute), from now on. */
  watch(every = 60000) {
    this.stop();
    this.timer = setInterval(() => this.check(), every);
    this.timer.unref?.();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One check of every ticked project. Resolves with what happened: [{ folder, result, chance }]. */
  check() {
    if (this.checking) return this.checking;
    this.checking = this.checkNow().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  async checkNow() {
    const settings = this.settings();
    const out = [];
    if (!settings.on || this.apiKey() || !settings.projects.length) return out;
    const now = this.now();
    if (!inHours(settings.hours, new Date(now))) return out;
    for (const folder of settings.projects) {
      let limits = null;
      try {
        limits = this.limitsFor(folder);
      } catch {
        continue;
      }
      const { chance } = leftoverChance(limits, settings, now);
      if (!chance) continue;
      const mark = chanceMark(chance);
      // Started once for this allowance already (and maybe stopped by the person since): not again.
      if (settings.started[folder] === mark) continue;
      let result;
      try {
        result = await this.start(folder, chance);
      } catch (err) {
        this.log.error?.(`branch-space: couldn't start autopilot for leftover Claude allowance in ${folder}: ${err.message}`);
        result = 'error';
      }
      out.push({ folder, result, chance });
      if (result === 'started' || result === 'on') {
        // Running already (the person started it): it uses the allowance anyway; don't start it again after it stops.
        const fresh = this.settings();
        fresh.started[folder] = mark;
        writeLeftover(this.stateDir, fresh);
      }
      if (result === 'started') {
        this.lastStarts = [{ at: now, folder, text: startedText(chance, now) }, ...this.lastStarts].slice(0, 5);
      }
    }
    return out;
  }
}

/**
 * The app-wide routes for Settings → "Use leftover Claude allowance": GET gives the settings, whether Claude uses an
 * API key, the projects to choose from (`projects()`: [{ path, name, open }]) and the latest starts; POST changes the
 * settings (see saveLeftoverSettings).
 */
export function leftoverRouter(pilot, { projects = () => [] } = {}) {
  const router = express.Router();
  router.use(express.json());
  const state = (settings = pilot.settings()) => {
    const { started, ...shown } = settings;
    const list = projects();
    const known = new Set(list.map((p) => p.path));
    // Ticked projects that are no longer open or recent still show, so they can be unticked.
    const missing = shown.projects.filter((p) => !known.has(p)).map((p) => ({ path: p, name: path.basename(p), open: false }));
    return {
      settings: shown,
      apiKey: pilot.apiKey(),
      projects: [...list, ...missing],
      lastStarts: pilot.lastStarts.map((s) => ({ ...s, name: path.basename(s.folder) })),
      choices: { withinHours: WITHIN_CHOICES, minUnused: UNUSED_CHOICES },
    };
  };
  router.get('/', (_req, res) => res.json(state()));
  router.post('/', (req, res) => {
    try {
      const saved = saveLeftoverSettings(pilot.stateDir, req.body ?? {});
      res.json(state(saved));
      // Switched on or changed: look right away instead of in up to a minute.
      if (saved.on) pilot.check().catch(() => {});
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  return router;
}
