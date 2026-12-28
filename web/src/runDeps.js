// Words for the other projects a command (or a task's work) runs with: which branch of each project it uses straight
// from that project's own folder (installed in its Python environment, linked in node_modules or package.json, a
// go.mod replace or go.work use line, a Cargo path dependency; see server/runDeps.js). Pure functions, so they can be
// tested.

import { depColour } from './linked.js';

const short = (sha) => (sha ? String(sha).slice(0, 7) : '');

/**
 * What one dependency `d` uses, in plain words: "branch feature/x (ab12cd3)" or "its own folder as it is (on main,
 * ab12cd3, with unsaved changes)". `d`: { name, use, sha, on, unsaved } from the server.
 */
export function depWhat(d) {
  if (!d) return '';
  if (d.use) return `branch ${d.use}${d.sha ? ` (${short(d.sha)})` : ''}`;
  const bits = [d.on ? `on ${d.on}` : d.sha ? 'on no branch' : null, short(d.sha) || null, d.unsaved ? 'with uncommitted changes' : null].filter(Boolean);
  return `its own folder as it is${bits.length ? ` (${bits.join(', ')})` : ''}`;
}

/** The ecosystems' names, by the ids the server uses (see server/runDepAdapters.js). */
export const ECOSYSTEMS = { python: 'Python', node: 'Node', go: 'Go', cargo: 'Cargo' };

/** Which ecosystem a dependency `d` was found through, for its row: "Node", "Python, Node"; '' when none (only chosen). */
export function depEco(d) {
  return (d?.eco ?? []).map((id) => ECOSYSTEMS[id] ?? id).join(', ');
}

/**
 * The hover text for a dependency's row: how it was found (`d.how` from the server: "Node: node_modules/lib is a link
 * to its folder …") and its folder, and why only its own folder can be used for commands here, when so (`d.fixed`).
 */
export function depHow(d) {
  if (!d) return '';
  const how = d.how ?? `${d.name} is installed in this project's environment from its own folder.`;
  return `${how}${/[.)]$/.test(how) ? '' : '.'} Its folder: ${d.path}.${d.fixed ? ` Only its own folder can be used for commands here: ${d.fixed}` : ''}`;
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
 * from /api/run-deps/branches; `name`: the project's name when `info` isn't there yet; `fixed`: why no branch of it can
 * be used for commands here (the server's `d.fixed`): then no branches are offered.
 */
export function depOptions(info, name = null, { fixed = null } = {}) {
  const open = info?.checkout?.on ?? null;
  const who = info?.name || name;
  return [
    { value: '', label: `${who ? `${who}'s own folder` : 'Its own folder'}, as installed (no switch${open ? `, now on ${open}` : ''})` },
    { value: IGNORE, label: `Ignore ${who || 'this project'}` },
    ...(fixed ? [] : (info?.branches ?? []).map((b) => ({ value: b, label: `Branch ${b}${b === open ? ' (open in its folder)' : ''}` }))),
  ];
}

/** How each ecosystem keeps loading an ignored project from its own folder, and until when. */
const STILL = {
  python: (n) => `${n} stays importable from the environment as installed (from its own folder) until you uninstall it there, e.g. pip uninstall <its package> in that environment.`,
  node: (n) => `Node still loads ${n} from its own folder through node_modules until you remove that link or the file: dependency.`,
  go: (n) => `Go still builds ${n} from its own folder through the replace in go.mod or the use line in go.work until you remove it.`,
  cargo: (n) => `Cargo still builds ${n} from its own folder through the path dependency in Cargo.toml until you change it.`,
};
const stillOf = (eco) => {
  const ids = (eco ?? []).filter((id) => STILL[id]);
  return ids.length ? ids : ['python'];
};

/**
 * What ignoring another project does, honestly, for its hover text: Branch Space stops tracking and switching it, but
 * the project's setup still loads it from its own folder (`eco`: how it was found; Python's environment by default)
 * until that is undone there.
 */
export function ignoreWords(name, eco = null) {
  const n = name || 'this project';
  return `Branch Space stops tracking and switching ${n} for every branch of this project: no line on command cards, no warnings, ` +
    `nothing told to Claude, and choices saved for it are cleared. ${stillOf(eco).map((id) => STILL[id](n)).join(' ')}`;
}

/** The picker's note while "Ignore" is picked: what still loads the project from its own folder, for every branch. */
export function ignoringNote(name, eco = null) {
  const ids = stillOf(eco);
  if (ids.length === 1 && ids[0] === 'python') return `For every branch: Python still imports ${name} as installed, from its own folder, until you uninstall it from the environment.`;
  return `For every branch: ${ids.map((id) => STILL[id](name)).join(' ')}`;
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
 * What "Run again" on a Console job will use from other projects, for its hover text: "It uses lib on branch feature/x
 * and other's own folder (on main)." When a branch it would use is gone from that project: "lib has no branch
 * feature/x any more: pick which commit to use first." '' when it uses none. `deps`: the server's rerun plan (each as
 * RunDeps.view gives it, with `missing` for a gone branch; see Chats.rerunPlan).
 */
export function rerunDepsWords(deps) {
  const list = (deps ?? []).filter((d) => d?.path);
  if (!list.length) return '';
  const gone = list.filter((d) => d.missing);
  if (gone.length) return `${gone.map((d) => `${d.name} has no branch ${d.use} any more`).join('; ')}: pick which commit to use first.`;
  const parts = list.map((d) => (d.use ? `${d.name} on branch ${d.use}` : `${d.name}'s own folder${d.on ? ` (on ${d.on})` : ''}`));
  return `It uses ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]}.`;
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
 * How another project's branch `branch` (in the project at `path`) is doing now, from what the page already knows:
 * the branches here whose work used it (`depStatus`, see server/deps.js). { state: 'merged', note: "in bike-fit's main
 * now" } once it is in that project's main line, { state: 'gone', note: 'branch removed' } once it is gone, else null
 * (also when no branch here used it, so the page can't tell).
 */
export function otherBranchNow(path, branch, name, depStatus = {}) {
  if (!path || !branch) return null;
  const seen = Object.values(depStatus ?? {}).flat().filter((d) => d?.path === path && d.branch === branch);
  const gone = seen.find((d) => d.state === 'gone');
  if (gone) return { state: 'gone', note: 'branch removed', title: `${name} has no branch called ${branch} any more.` };
  const merged = seen.find((d) => d.state === 'merged');
  if (merged) {
    const main = merged.defaultBranch ?? 'main line';
    return { state: 'merged', note: `in ${name}'s ${main} now`, title: `${branch} has been put into ${name}'s ${main} since.` };
  }
  return null;
}

/**
 * The small tags on a run's card, its Console tab and its row in a version's runs menu naming each other project it
 * ran with and which branch: "used bike-fit · feature/x" (its own folder as it was: the branch that folder had open,
 * or its commit when it had none). `deps`: what the run recorded (see server/runDeps.js); `links`: this project's
 * linked projects ([{ path }]), for each one's colour (`colour`: the N of the --c-dep-N variables, as its chips in the
 * picture have; see depColour). `depStatus`: the page's, so a branch since merged into that project's main line or
 * removed gets a short `note` ("in bike-fit's main now", "branch removed"; see otherBranchNow). `title`: the hover
 * text, in full. `bare`: the label without "used" (under a "Ran with" heading, which says it already); `will`: the run
 * hasn't started, so the hover text says what it will run with. [] when it ran with none.
 */
export function usedTags(deps, links = [], { depStatus = {}, bare = false, will = false } = {}) {
  const list = (deps ?? []).filter((d) => d?.path);
  const others = list.map((d) => d.path);
  return list.map((d) => {
    const which = d.use || d.on || short(d.sha);
    const name = d.name || String(d.path).split(/[\\/]/).filter(Boolean).at(-1) || d.path;
    const branch = d.use || d.on || null;
    const now = otherBranchNow(d.path, branch, name, depStatus);
    return {
      path: d.path,
      name,
      branch,
      label: `${bare ? '' : 'used '}${name}${which ? ` · ${which}` : ''}`,
      note: now?.note ?? null,
      title: `This ${will ? 'will run' : 'ran'} with ${name}: ${depWhat({ ...d, name })}.${now ? ` ${now.title}` : ''}`,
      colour: depColour(d.path, links ?? [], others),
    };
  });
}
