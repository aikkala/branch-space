// The two views of a job (see JobTerminal.jsx): "Log", its whole run read as a log (JobOutput in JobCard.jsx), and
// "Terminal", a live terminal screen of the same running program, where what the person types goes straight to it.
// Switching never touches the job itself. This file has the parts without a page: which view each job shows (the same
// on its card, its bigger view and its Console tab), the order keys are sent in, and the terminal's colours.

export const LOG = 'log';
export const TERMINAL = 'terminal';
/** How many jobs' choice of view is remembered in this browser tab (the latest kept). */
export const MAX_REMEMBERED = 100;
/** The most keys sent in one request (the server takes 10,000 at most: see MAX_INPUT in server/chatJobs.js). */
export const MAX_SEND = 8000;
const KEY = 'branch-space:job-views';

/** Whether job `job` can be shown in a Terminal view: it ran (or runs) in a pseudo-terminal, which a queued one hasn't yet. */
export const canTerminal = (job) => !!job?.pty && job.status !== 'queued';

/**
 * The view job `job` shows until the person picks another: the Terminal view for a terminal (the person's own shell,
 * see server/terminal.js), the Log view for everything else.
 */
export const usualView = (job) => (job?.terminal ? TERMINAL : LOG);

/**
 * `list` ([[job id, view]…], oldest first) with `id` now showing `view`: the job's usual view (`usual`, see usualView)
 * isn't kept, and only the latest `max` choices are.
 */
export function rememberView(list, id, view, max = MAX_REMEMBERED, usual = LOG) {
  const rest = (Array.isArray(list) ? list : []).filter((e) => Array.isArray(e) && e[0] !== id);
  if (view !== usual && (view === TERMINAL || view === LOG)) rest.push([id, view]);
  return rest.slice(-max);
}

let chosen = null;
const listeners = new Set();

function load(storage) {
  if (chosen) return chosen;
  try {
    chosen = JSON.parse(storage?.getItem(KEY) ?? '[]');
  } catch {
    chosen = [];
  }
  if (!Array.isArray(chosen)) chosen = [];
  return chosen;
}

const session = () => {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
};

/** The view job `id` shows: its usual one (`usual`, see usualView) unless the person picked the other (remembered in this browser tab). */
export function jobViewOf(id, storage = session(), usual = LOG) {
  const e = load(storage).find((x) => x[0] === id);
  return e?.[1] === TERMINAL || e?.[1] === LOG ? e[1] : usual;
}

/** Show job `id` in `view` everywhere it is on the page (`usual`: the view it shows by itself, see usualView). */
export function setJobView(id, view, storage = session(), usual = LOG) {
  chosen = rememberView(load(storage), id, view, MAX_REMEMBERED, usual);
  try {
    storage?.setItem(KEY, JSON.stringify(chosen));
  } catch {
    /* kept for this page only */
  }
  for (const fn of [...listeners]) fn();
}

/** For useSyncExternalStore: `fn` hears whenever a job's view changes. */
export function onJobViews(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** `text` cut so its end isn't half a character (a surrogate pair), at most `max` long: [first part, rest]. */
export function cutKeys(text, max = MAX_SEND) {
  if (text.length <= max) return [text, ''];
  let at = max;
  const c = text.charCodeAt(at - 1);
  if (c >= 0xd800 && c <= 0xdbff) at--;
  return [text.slice(0, at), text.slice(at)];
}

/**
 * Sends keys pressed in a Terminal view in the order they were pressed: one request at a time (`send(data)`, a
 * promise), what is pressed meanwhile going with the next one, and a big paste in pieces. `push(keys)` adds keys;
 * `stop()` drops what wasn't sent yet. A request that fails (the job has just ended) is let go.
 */
export function keySender(send) {
  let pending = '';
  let busy = false;
  let stopped = false;
  const pump = () => {
    if (busy || stopped || !pending) return;
    const [now, rest] = cutKeys(pending);
    pending = rest;
    busy = true;
    Promise.resolve()
      .then(() => send(now))
      .catch(() => {})
      .finally(() => {
        busy = false;
        pump();
      });
  };
  return {
    push(keys) {
      if (stopped || typeof keys !== 'string' || !keys) return;
      pending += keys;
      pump();
    },
    stop() {
      stopped = true;
      pending = '';
    },
    get waiting() {
      return pending;
    },
  };
}

/** The 16 basic colours as xterm.js names them, in the order of the page's --c-ansi-0 … --c-ansi-15. */
export const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];

/**
 * The Terminal view's colours from the page's theme (`read(name)`: a CSS variable's value, see styles.css), so it looks
 * like the rest of the app and changes with it. Colours the theme doesn't set are left to xterm.js.
 */
export function termTheme(read) {
  const get = (name) => String(read(name) ?? '').trim();
  const theme = {
    background: get('--c-term-bg'),
    foreground: get('--c-term-fg'),
    cursor: get('--c-term-cursor'),
    cursorAccent: get('--c-term-bg'),
    selectionBackground: get('--c-term-selection'),
    scrollbarSliderBackground: get('--c-term-scrollbar'),
    scrollbarSliderHoverBackground: get('--c-term-scrollbar-hover'),
    scrollbarSliderActiveBackground: get('--c-term-scrollbar-hover'),
  };
  ANSI_NAMES.forEach((name, i) => {
    theme[name] = get(`--c-ansi-${i}`);
  });
  return Object.fromEntries(Object.entries(theme).filter(([, v]) => v));
}

/** A name for one Terminal view, so the server can tell several apart (see ChatJobs.terminalSize). */
export const newViewer = () => `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
