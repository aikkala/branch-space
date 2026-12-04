// The start screen's three choices (open a project on this computer, download one, start a new one) and which one is
// showing. The chosen one is kept in the page address after "#", so the browser's Back button returns to the choices.

export const CHOICES = [
  {
    id: 'open',
    icon: '◆',
    title: 'Open a project on this computer',
    blurb: 'Pick a project folder you already have, or one you opened before.',
  },
  {
    id: 'download',
    icon: '⤓',
    title: 'Download a project',
    blurb: 'Copy a project from GitHub (or another git server) onto this computer.',
  },
  {
    id: 'new',
    icon: '✦',
    title: 'Start a new project',
    blurb: 'Make a new, empty project for Claude to build.',
  },
];

const IDS = new Set(CHOICES.map((c) => c.id));

/** The choice named by a page address's "#…" part (e.g. "#download"), or null for the list of choices. */
export function choiceFromHash(hash) {
  const id = String(hash ?? '').replace(/^#/, '').trim().toLowerCase();
  return IDS.has(id) ? id : null;
}

/**
 * Which choice to show when the start screen loads: a download still running shows the download view, so its progress
 * is seen; otherwise the one named in the address, if any.
 */
export function initialChoice({ hash, clone } = {}) {
  if (clone?.status === 'cloning') return 'download';
  return choiceFromHash(hash);
}

/** The "#…" part of the page address for a choice (empty for the list of choices). */
export function hashFor(choice) {
  return IDS.has(choice) ? `#${choice}` : '';
}
