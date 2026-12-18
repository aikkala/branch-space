// The words on the Console's "Run details" fold under a job's output (RunDetails in Console.jsx): what it holds, so the
// person knows whether to open it, without the details themselves taking room above the output. (The run's own variables
// and what it ran in are above the output; the computer's load and what jobs run in are in the Console's status line.)

/**
 * The short line after "Run details": `vars`, how many variables the run got from the project; `deps`, how many other
 * projects it used; `will`, it hasn't started yet. E.g. "3 variables from the project · 1 other project it used".
 */
export function runDetailsWords({ vars = 0, deps = 0, will = false } = {}) {
  const parts = [];
  if (vars) parts.push(`${vars} variable${vars === 1 ? '' : 's'} from the project`);
  if (deps) parts.push(`${deps} other project${deps === 1 ? '' : 's'} it ${will ? 'will use' : 'used'}`);
  return parts.join(' · ');
}

const KEY = 'branch-space-console-tech-open';

/** Whether the person left "Run details" open last time (remembered in this browser for every job's tab). */
export function techOpenAtFirst(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Remembers whether "Run details" is open. */
export function rememberTechOpen(open, storage = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, open ? '1' : '0');
  } catch {
    // (A browser that keeps nothing: it simply starts folded each time.)
  }
}
