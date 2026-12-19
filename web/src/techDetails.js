// The words on the Console's "From the project" fold under a job's output (RunDetails in Console.jsx): what it holds, so
// the person knows whether to open it, without the details themselves taking room above the output. (The run's own
// variables and what it ran in are above the output; the computer's load and what jobs run in are in the Console's
// status line.)

/**
 * The short line after "From the project": `vars`, how many variables the run got from the project's settings (those
 * it overrode with its own included); `overridden`, how many of those it overrode; `deps`, how many other projects it
 * used; `will`, it hasn't started yet. E.g. "2 variables, 1 overridden · 1 other project it used".
 */
export function runDetailsWords({ vars = 0, overridden = 0, deps = 0, will = false } = {}) {
  const parts = [];
  if (vars) parts.push(`${vars} variable${vars === 1 ? '' : 's'}${overridden ? `, ${overridden} overridden` : ''}`);
  if (deps) parts.push(`${deps} other project${deps === 1 ? '' : 's'} it ${will ? 'will use' : 'used'}`);
  return parts.join(' · ');
}

/**
 * The hover text of the fold's heading: what it holds, and where the run's own values are (above the output). `overridden`:
 * how many the run overrode; `will`: it hasn't started yet.
 */
export function runDetailsTitle({ overridden = 0, will = false } = {}) {
  const over = overridden ? ` A value struck through is one this job ${will ? 'will override' : 'overrode'} with its own (on its Variables line above the output).` : '';
  return `What this job ${will ? 'will get' : 'got'} from the project: the environment variables in the project's settings and the other projects it ${will ? 'will use' : 'used'}.${over}`;
}

const KEY = 'branch-space-console-tech-open';

/** Whether the person left "From the project" open last time (remembered in this browser for every job's tab). */
export function techOpenAtFirst(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Remembers whether "From the project" is open. */
export function rememberTechOpen(open, storage = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, open ? '1' : '0');
  } catch {
    // (A browser that keeps nothing: it simply starts folded each time.)
  }
}
