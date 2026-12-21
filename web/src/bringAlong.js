// Pure helpers for Settings → "Bring along into branch copies" (see BringAlong.jsx and server/bringAlong.js).

/** The usual way to bring an item along: folders are shared, single files copied. */
export const defaultMode = (kind) => (kind === 'folder' ? 'share' : 'copy');

/** A place typed by the person, tidied ("./data/" → "data"), or null when it isn't a place inside the project. */
export function typedPath(text) {
  const raw = String(text ?? '').trim();
  if (!raw || raw.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('~')) return null;
  const parts = raw.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
  if (!parts.length || parts.includes('..') || parts[0] === '.git') return null;
  return parts.join('/');
}

/**
 * `items` with `path` added (of `kind`, with its default way), unless it is chosen already. Of an unknown kind (typed
 * in), the way is left for the server to choose from what it finds in the project folder.
 */
export function addItem(items, path, kind = null) {
  if (!path || items.some((i) => i.path === path)) return items;
  return [...items, kind ? { path, mode: defaultMode(kind) } : { path }];
}

/** `items` with `path` switched to `mode`. */
export const setMode = (items, path, mode) => items.map((i) => (i.path === path ? { ...i, mode } : i));

/** `items` without `path`. */
export const removeItem = (items, path) => items.filter((i) => i.path !== path);

/** The choices not picked yet, for the "Add…" list. */
export const unpicked = (options, items) => options.filter((o) => !items.some((i) => i.path === o.path));

/**
 * What is said under a chosen item: why it is skipped, or what sharing means. `where`: the folder the items come from
 * (for a project this one uses, e.g. "the lib folder").
 */
export function itemNote(item, where = 'your project folder') {
  if (!item.exists) return { warn: true, text: `It isn’t in ${where} right now, so nothing is brought along.` };
  if (item.saved) return { warn: true, text: 'It is saved with the project already, so every copy has it: nothing is brought along.' };
  // Installed Node packages with a lock file beside them: each copy installs its own instead (see server/nodeInstall.js).
  if (item.installs) {
    return { warn: false, text: `Not brought along: each branch copy installs its own packages (\`${item.installs}\`) before its commands run, so yours are never changed.` };
  }
  if (item.mode === 'share') {
    // Installed Node packages: a copy's `npm install` (a task adding a package, say) would change the person's own.
    const packages = String(item.path ?? '').split('/').pop() === 'node_modules'
      ? ' Installing packages in a copy (npm, pnpm, yarn) changes your own installed packages, and a branch whose package.json differs still runs with yours.'
      : '';
    return { warn: true, text: `Shared: anything written into it in a copy changes the real one in ${where}.${packages}` };
  }
  return { warn: false, text: `Copied: each copy gets its own, so changes there don’t reach ${where}.` };
}

/** The line under a linked project in Settings: where its list comes from. */
export function linkedSource(project) {
  if (project.missing) return `${project.name} can’t be found any more (${project.path}).`;
  if (project.from === 'own') {
    return `${project.name} has its own list in its own Settings, so that one is used. Open ${project.name} in Branch Space to change it.`;
  }
  return `${project.name} has no list of its own in Branch Space, so pick here what to bring into its copies.`;
}
