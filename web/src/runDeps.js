// Words for the other projects a command (or a task's work) runs with: which branch of each project installed in this
// project's environment straight from its own folder (see server/runDeps.js). Pure functions, so they can be tested.

import { depColour } from './linked.js';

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

/** The picker's value for "Ignore this project" (a colon can't be in a git branch name). */
export const IGNORE = ':ignore';

/**
 * The picker's choices for one dependency: its own folder as installed, never switched (value ''), ignoring it
 * (IGNORE), then its branches, the one its own folder has open marked. `info`: { name, branches, checkout: { on } }
 * from /api/run-deps/branches; `name`: the project's name when `info` isn't there yet.
 */
export function depOptions(info, name = null) {
  const open = info?.checkout?.on ?? null;
  const who = info?.name || name;
  return [
    { value: '', label: `${who ? `${who}'s own folder` : 'Its own folder'}, as installed (no switch${open ? `, now on ${open}` : ''})` },
    { value: IGNORE, label: `Ignore ${who || 'this project'}` },
    ...(info?.branches ?? []).map((b) => ({ value: b, label: `Branch ${b}${b === open ? ' (open in its folder)' : ''}` })),
  ];
}

/**
 * What ignoring another project does, honestly, for its hover text: Branch Space stops tracking and switching it, but
 * Python still imports it as installed until it is uninstalled from the environment.
 */
export function ignoreWords(name) {
  const n = name || 'this project';
  return `Branch Space stops tracking and switching ${n} for every branch of this project: no line on command cards, no warnings, ` +
    `nothing told to Claude, and choices saved for it are cleared. ${n} stays importable from the environment as installed ` +
    `(from its own folder) until you uninstall it there, e.g. pip uninstall <its package> in that environment.`;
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

/**
 * The small tags on a run's card and its Console tab naming each other project it ran with and which branch:
 * "used bike-fit · feature/x" (its own folder as it was: the branch that folder had open, or its commit when it had
 * none). `deps`: what the run recorded (see server/runDeps.js); `links`: this project's linked projects ([{ path }]),
 * for each one's colour (`colour`: the N of the --c-dep-N variables, as its lines in the picture have; see depColour).
 * `title`: the hover text, in full. [] when it ran with none.
 */
export function usedTags(deps, links = []) {
  const list = (deps ?? []).filter((d) => d?.path);
  const others = list.map((d) => d.path);
  return list.map((d) => {
    const which = d.use || d.on || short(d.sha);
    const name = d.name || String(d.path).split(/[\\/]/).filter(Boolean).at(-1) || d.path;
    return {
      path: d.path,
      name,
      branch: d.use || d.on || null,
      label: `used ${name}${which ? ` · ${which}` : ''}`,
      title: `This ran with ${name}: ${depWhat({ ...d, name })}.`,
      colour: depColour(d.path, links ?? [], others),
    };
  });
}
