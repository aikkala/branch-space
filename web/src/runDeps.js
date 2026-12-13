// Words for the other projects a command (or a task's work) runs with: which branch of each project installed in this
// project's environment straight from its own folder (see server/runDeps.js). Pure functions, so they can be tested.

const short = (sha) => (sha ? String(sha).slice(0, 7) : '');

/**
 * What one dependency `d` uses, in plain words: "branch feature/x (ab12cd3)" or "its own folder as it is (on main,
 * ab12cd3, with unsaved changes)". `d`: { name, use, sha, on, unsaved } from the server.
 */
export function depWhat(d) {
  if (!d) return '';
  if (d.use) return `branch ${d.use}${d.sha ? ` (${short(d.sha)})` : ''}`;
  const bits = [d.on ? `on ${d.on}` : d.sha ? 'on no branch' : null, short(d.sha) || null, d.unsaved ? 'with unsaved changes' : null].filter(Boolean);
  return `its own folder as it is${bits.length ? ` (${bits.join(', ')})` : ''}`;
}

/** Where the choice came from, as a quiet note: for this command (or task) only, or chosen for the branch. */
export function depChosenWords(d, { what = 'command', branch = null } = {}) {
  if (what === 'branch') return '';
  if (d?.chosen === 'command') return `for this ${what} only`;
  if (d?.chosen === 'branch') return branch ? `chosen for ${branch}` : 'chosen for this branch';
  return '';
}

/** The line's start: "Runs with" before it runs, "Ran with" once it ran ("Claude's commands use" for a task). */
export function depsLead({ ran = false, what = 'command' } = {}) {
  if (what === 'task') return ran ? 'Claude\'s commands used' : 'Claude\'s commands use';
  if (what === 'branch') return 'Uses';
  return ran ? 'Ran with' : 'Runs with';
}

/**
 * The picker's choices for one dependency: its own folder as it is (value ''), then its branches, the one its own
 * folder has open marked. `info`: { branches, checkout: { on } } from /api/run-deps/branches.
 */
export function depOptions(info) {
  const open = info?.checkout?.on ?? null;
  return [
    { value: '', label: `Its own folder as it is${open ? ` (now on ${open})` : ''}` },
    ...(info?.branches ?? []).map((b) => ({ value: b, label: `Branch ${b}${b === open ? ' (open in its folder)' : ''}` })),
  ];
}

/** A choice for one command (or task) only, with `use` (a branch, or '' / null for its own folder) for `path`. */
export function withChoice(choice, path, use) {
  return { ...(choice ?? {}), [path]: use || null };
}

/** The choice without `path` (it now follows what the branch has chosen). null when nothing is left. */
export function withoutChoice(choice, path) {
  const rest = { ...(choice ?? {}) };
  delete rest[path];
  return Object.keys(rest).length ? rest : null;
}

/**
 * A task's own choice ({ [path]: branch | null }, see server/runDeps.js), short, for its row in the task list:
 * "uses lib: feature/x" ("lib: its own folder" for one left as it is). '' when it has none.
 */
export function taskDepWords(choice) {
  const parts = Object.entries(choice ?? {}).map(([p, use]) => `${String(p).split(/[\\/]/).filter(Boolean).at(-1) ?? p}: ${use || 'its own folder'}`);
  return parts.length ? `uses ${parts.join(', ')}` : '';
}
