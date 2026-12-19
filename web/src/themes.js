// The looks Branch Space can wear (chosen in Settings). Each theme sets its colours in styles.css under
// `[data-theme="<id>"]`, picks how branch lines bend (`shape`, see layout.js) and which backdrop is drawn
// behind the picture (Backdrop.jsx). The choice is kept in this browser, so it applies to every project. Until one is
// chosen, the starting theme follows the system's colour scheme (Space light for a light system, else Space) and keeps
// following it, without saving anything. Each look
// comes dark and light: the light ones (`light: true`) also put `data-tone="light"` on the page, which turns the
// colours all themes share around for a light page (styles.css, `:root[data-tone="light"]`); their own block sets
// only their palette.

export const THEMES = [
  {
    id: 'space',
    name: 'Space',
    description: 'Branches as glowing lines drifting through a starry sky.',
    shape: 'curve',
    backdrop: 'stars',
  },
  {
    id: 'space-light',
    name: 'Space (light)',
    description: 'Space at dawn: deep-coloured glowing lines across a pale blue and peach sky, a few faint stars still out.',
    shape: 'curve',
    backdrop: 'stars',
    light: true,
  },
  {
    id: 'jungle',
    name: 'Jungle',
    description: 'Branches grow as leafy vines through a dark, misty jungle.',
    shape: 'curve',
    backdrop: 'jungle',
    leaves: true,
  },
  {
    id: 'jungle-light',
    name: 'Jungle (light)',
    description: 'The jungle by day: dark leafy vines through pale green mist.',
    shape: 'curve',
    backdrop: 'jungle',
    leaves: true,
    light: true,
  },
  {
    id: 'circuit',
    name: 'Circuit board',
    description: 'Branches run as copper wires across a circuit board, with pulses of current.',
    shape: 'trace',
    backdrop: 'circuit',
  },
  {
    id: 'circuit-light',
    name: 'Circuit board (light)',
    description: 'The circuit board in daylight: dark copper wires on a pale green board, with dark text on light panels.',
    shape: 'trace',
    backdrop: 'circuit',
    light: true,
  },
  {
    id: 'sewer',
    name: 'Sewer',
    description: 'Branches are pipes along a brick tunnel, with water trickling through.',
    shape: 'pipe',
    backdrop: 'bricks',
  },
  {
    id: 'sewer-light',
    name: 'Sewer (light)',
    description: 'A lit tunnel: dark pipes along pale brick and stone.',
    shape: 'pipe',
    backdrop: 'bricks',
    light: true,
  },
];

export const DEFAULT_THEME = 'space';
const KEY = 'branch-space:theme';

/** The theme with this id, or the default one when it is unknown (e.g. a theme that was since removed). */
export const themeById = (id) => THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME);

/** The starting theme when none is chosen: Space (light) when the system prefers a light scheme, else Space. `win` is for tests. */
export function systemDefaultTheme(win = globalThis.window) {
  try {
    if (win?.matchMedia?.('(prefers-color-scheme: light)')?.matches) return 'space-light';
  } catch {
    // no usable matchMedia: dark
  }
  return DEFAULT_THEME;
}

/** The theme chosen in this browser, or the system's default when none is saved (or the saved one is unknown). `storage` and `win` are for tests. */
export function loadTheme(storage = globalThis.localStorage, win = globalThis.window) {
  try {
    const saved = storage?.getItem(KEY);
    if (THEMES.some((t) => t.id === saved)) return saved;
  } catch {
    // storage blocked: same as nothing saved
  }
  return systemDefaultTheme(win);
}

/**
 * While no theme is chosen, follow the system's colour scheme as it changes (applying the new default, saving nothing).
 * Returns a function that stops following. `storage`, `win` and `doc` are for tests.
 */
export function followSystemTheme(storage = globalThis.localStorage, win = globalThis.window, doc = globalThis.document) {
  let query;
  try {
    query = win?.matchMedia?.('(prefers-color-scheme: light)');
  } catch {
    return () => {};
  }
  if (!query?.addEventListener) return () => {};
  const on = () => applyTheme(loadTheme(storage, win), doc, win);
  query.addEventListener('change', on);
  return () => query.removeEventListener('change', on);
}

/** Remember the theme and switch the page to it at once. */
export function saveTheme(id, storage = globalThis.localStorage) {
  const theme = themeById(id);
  try {
    storage?.setItem(KEY, theme.id);
  } catch {
    // private browsing or storage full: the theme still applies until the page is reloaded
  }
  applyTheme(theme.id);
  return theme.id;
}

/** Whether the theme is for a light page ('light') or a dark one ('dark'): styles.css keys on `<html data-tone>`. */
export const themeTone = (id) => (themeById(id).light ? 'light' : 'dark');

/** Put the theme's colours on the page (styles.css keys them on `<html data-theme>` and `<html data-tone>`). */
export function applyTheme(id, doc = globalThis.document, win = globalThis.window) {
  if (!doc) return;
  const theme = themeById(id);
  doc.documentElement.dataset.theme = theme.id;
  doc.documentElement.dataset.tone = themeTone(theme.id);
  win?.dispatchEvent(new CustomEvent('branch-space-theme', { detail: theme.id }));
}

/**
 * Where to draw leaves along a vine (the Jungle theme): spaced along the straight stretches of a branch line (the
 * bends stay bare), alternating above and below it. `points` are a line's points as drawn by `flowPath`; `dx` is
 * how far a bend reaches (layout's DX). Resolves to [{ x, y, side: 1 | -1 }], `side` -1 meaning above the line.
 */
export function vineLeaves(points, { dx = 64, spacing = 30, start = 14 } = {}) {
  const leaves = [];
  let side = -1;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const x0 = a.y === b.y ? a.x : a.x + Math.min(dx, b.x - a.x);
    for (let x = x0 + start; x < b.x - 6; x += spacing) {
      leaves.push({ x, y: b.y, side });
      side = -side;
    }
  }
  return leaves;
}
