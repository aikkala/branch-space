// The looks Branch Space can wear (chosen in Settings). Each theme sets its colours in styles.css under
// `[data-theme="<id>"]`, picks how branch lines bend (`shape`, see layout.js) and which backdrop is drawn
// behind the picture (Backdrop.jsx). The choice is kept in this browser, so it applies to every project. All are dark
// but "Circuit board (light)", whose second block in styles.css turns the shared colours around for a light page.

export const THEMES = [
  {
    id: 'space',
    name: 'Space',
    description: 'Branches as glowing lines drifting through a starry sky.',
    shape: 'curve',
    backdrop: 'stars',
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
  },
  {
    id: 'sewer',
    name: 'Sewer',
    description: 'Branches are pipes along a brick tunnel, with water trickling through.',
    shape: 'pipe',
    backdrop: 'bricks',
  },
];

export const DEFAULT_THEME = 'space';
const KEY = 'branch-space:theme';

/** The theme with this id, or the default one when it is unknown (e.g. a theme that was since removed). */
export const themeById = (id) => THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME);

/** The theme chosen in this browser. `storage` is for tests. */
export function loadTheme(storage = globalThis.localStorage) {
  try {
    return themeById(storage?.getItem(KEY)).id;
  } catch {
    return DEFAULT_THEME;
  }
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

/** Put the theme's colours on the page (styles.css keys them on `<html data-theme>`). */
export function applyTheme(id) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = themeById(id).id;
  window.dispatchEvent(new CustomEvent('branch-space-theme', { detail: themeById(id).id }));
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
