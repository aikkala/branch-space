// The words on the Console's "Technical details" fold under a job's output (TechDetails in Console.jsx): what it holds,
// so the person knows whether to open it, without the details themselves taking room above the output.

/**
 * The short line after "Technical details": `vars`, how many variables were set for this run only; `computer`, whether the
 * fold also holds the computer's memory and CPU and the project's Python environment (on a computer; a phone has those in
 * "Queue and settings"); `low`, free memory is low (said, as it matters before running anything heavy).
 */
export function techDetailsWords({ vars = 0, computer = false, low = false } = {}) {
  const parts = [vars ? `${vars} variable${vars === 1 ? '' : 's'} set for this run` : 'variables', 'what it runs in'];
  if (computer) parts.push('memory and CPU');
  const words = parts.length > 2 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts.join(' and ');
  return low ? `${words} · ⚠ memory low` : words;
}

const KEY = 'branch-space-console-tech-open';

/** Whether the person left "Technical details" open last time (remembered in this browser for every job's tab). */
export function techOpenAtFirst(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Remembers whether "Technical details" is open. */
export function rememberTechOpen(open, storage = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, open ? '1' : '0');
  } catch {
    // (A browser that keeps nothing: it simply starts folded each time.)
  }
}
