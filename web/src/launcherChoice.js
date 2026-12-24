// The start screen's three choices (open a project on this computer, download one, start a new one) and which one is
// showing. The chosen one is kept in the page address after "#", so the browser's Back button returns to the choices.

export const CHOICES = [
  {
    id: 'open',
    icon: '◆',
    title: 'Open a project on this computer',
    short: 'Open a folder', // (on a phone, where the three sit side by side)
    blurb: 'Pick a project folder that isn\'t on the recent list.',
  },
  {
    id: 'download',
    icon: '⤓',
    title: 'Download a project',
    short: 'Download',
    blurb: 'Copy a project from GitHub (or another git server) onto this computer.',
  },
  {
    id: 'new',
    icon: '✦',
    title: 'Start a new project',
    short: 'New project',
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

/** A folder inside another, as the server will make it ("~/code" + "app" -> "~/code/app"). */
export function joinFolder(parent, name) {
  const raw = String(parent ?? '').trim();
  const p = raw.replace(/\/+$/, '') || (raw.startsWith('/') ? '' : raw);
  const n = String(name ?? '').trim();
  if (!n) return raw.startsWith('/') && !p ? '/' : p;
  return p || raw.startsWith('/') ? `${p}/${n}` : n;
}

/** Why "Download and open" can't be pressed yet (its hover text), or null when it can. */
export function downloadBlocked({ busy, url, name, parent } = {}) {
  if (busy) return 'A download is running: wait for it to finish.';
  if (!String(url ?? '').trim()) return 'Type the repository address first.';
  if (!String(parent ?? '').trim()) return 'Say which folder to save it in.';
  if (!String(name ?? '').trim()) return 'Give it a folder name.';
  return null;
}

/** Why "Make and open" can't be pressed yet (its hover text), or null when it can. */
export function newProjectBlocked({ busy, name, parent } = {}) {
  if (busy) return 'The project is being made.';
  if (!String(name ?? '').trim()) return 'Type a project name first.';
  if (!String(parent ?? '').trim()) return 'Say which folder to save it in.';
  return null;
}
