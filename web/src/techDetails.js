// The words on the Console's "What it ran with" fold under a job's output (RunDetails in Console.jsx): what it holds, so
// the person knows whether to open it, without the details themselves taking room above the output. (The run's own
// variables are also on their own line above the output, so they are not missed; the computer's load and what jobs run
// in are in the Console's status line.)

/**
 * The short line after "What it ran with": `vars`, how many variables the run got (its own included); `own`, how many
 * of those the job set itself; `overridden`, how many of those took the place of a value from the project's settings;
 * `deps`, how many other projects it used; `will`, it hasn't started yet. E.g. "4 variables, 2 set by this job (1
 * replacing the project's) · 1 other project it used".
 */
export function runDetailsWords({ vars = 0, own = 0, overridden = 0, deps = 0, will = false } = {}) {
  const parts = [];
  if (vars) {
    const mine = own ? `, ${own} set by this job${overridden ? ` (${overridden} replacing the project’s)` : ''}` : '';
    parts.push(`${vars} variable${vars === 1 ? '' : 's'}${mine}`);
  }
  if (deps) parts.push(`${deps} other project${deps === 1 ? '' : 's'} it ${will ? 'will use' : 'used'}`);
  return parts.join(' · ');
}

/**
 * The hover text of the fold's heading: what it holds. `overridden`: how many the run set in place of the project's
 * own value; `will`: it hasn't started yet.
 */
export function runDetailsTitle({ overridden = 0, will = false } = {}) {
  const over = overridden ? ` Where the job sets a variable the project has too, the project's value is struck through and the job's follows it.` : '';
  return `Every environment variable this job ${will ? 'will run' : 'ran'} with, its own and the project's, and the other projects it ${will ? 'will use' : 'used'}.${over}`;
}

const KEY = 'branch-space-console-tech-open';

/** Whether the person left "What it ran with" open last time (remembered in this browser for every job's tab). */
export function techOpenAtFirst(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Remembers whether "What it ran with" is open. */
export function rememberTechOpen(open, storage = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, open ? '1' : '0');
  } catch {
    // (A browser that keeps nothing: it simply starts folded each time.)
  }
}
