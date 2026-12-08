// What the app waits for before it restarts for an update (or to switch to another version or branch), in plain
// words, for the top bar's button and the messages after asking for it. A restart ends everything running in the
// app, so it waits for Claude's work and for the jobs still running in the Console. The server sends the counts with
// the update's state: `busy` (Claude's work) and `consoles: { commands }` (the Console's running jobs).

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What runs in the Console, e.g. "2 jobs running", or '' when nothing. */
export function consolesInUse({ commands = 0 } = {}) {
  if (!(commands > 0)) return '';
  return commands === 1 ? 'a job running' : `${commands} jobs running`;
}

/**
 * The end of the top bar's button while the restart waits: "when Claude is done (2 running)", "when the Console is
 * free (a job running)", or both. `busy` is used when the update's state has no count of its own.
 */
export function waitShort(update, busy = 0) {
  const claude = update?.busy ?? busy;
  const inUse = consolesInUse(update?.consoles);
  if (!inUse) return `when Claude is done (${claude} running)`;
  if (claude > 0) return `when Claude is done (${claude} running) and the Console is free (${inUse})`;
  return `when the Console is free (${inUse})`;
}

/**
 * The end of a message after asking for a restart: "as soon as Claude has finished (2 jobs still running)", or what
 * runs in the Console, or both.
 */
export function waitSentence(update, busy = 0) {
  const claude = update?.busy ?? busy;
  const inUse = consolesInUse(update?.consoles);
  const done = `Claude has finished (${plural(claude, 'job', 'jobs')} still running)`;
  if (!inUse) return `as soon as ${done}`;
  const free = `the Console's jobs have ended (${inUse}, which a restart would stop)`;
  return claude > 0 ? `as soon as ${done} and ${free}` : `as soon as ${free}`;
}

/** The tooltip of the top bar's button while the restart waits. */
export function waitTitle(update) {
  const inUse = consolesInUse(update?.consoles);
  if (!inUse) return 'The app restarts once Claude has finished. Click to cancel.';
  return (
    `The app restarts once Claude has finished and nothing runs in the Console any more (${inUse}), so that ` +
    'restarting doesn\'t stop a job of yours. Stop it in the Console, or wait for it to finish. Click to cancel the restart.'
  );
}

/** For the "Update app" buttons' tooltips: what the restart waits for, once pressed. */
export const WAITS_FOR =
  'if Claude is working, or a job runs in the Console, it waits until that has finished';
