// What the app waits for before it restarts for an update (or to switch to another version or branch), in plain
// words, for the top bar's button and the messages after asking for it. A restart ends everything running in the
// app, so it waits for Claude's work and for what the person uses in the consoles: commands of their own that still
// run, and full terminals left open (an editor or an ssh session may be in one). The server sends the counts with
// the update's state: `busy` (Claude's work) and `consoles: { commands, terminals }`.

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What is in use in the consoles, e.g. "a full terminal open and 2 of your commands running", or '' when nothing. */
export function consolesInUse({ commands = 0, terminals = 0 } = {}) {
  const parts = [];
  if (terminals > 0) parts.push(terminals === 1 ? 'a full terminal open' : `${terminals} full terminals open`);
  if (commands > 0) parts.push(commands === 1 ? 'a command of yours running' : `${commands} of your commands running`);
  return parts.join(' and ');
}

/**
 * The end of the top bar's button while the restart waits: "when Claude is done (2 running)", "when the consoles are
 * free (a full terminal open)", or both. `busy` is used when the update's state has no count of its own.
 */
export function waitShort(update, busy = 0) {
  const claude = update?.busy ?? busy;
  const inUse = consolesInUse(update?.consoles);
  if (!inUse) return `when Claude is done (${claude} running)`;
  if (claude > 0) return `when Claude is done (${claude} running) and the consoles are free (${inUse})`;
  return `when the consoles are free (${inUse})`;
}

/**
 * The end of a message after asking for a restart: "as soon as Claude has finished (2 jobs still running)", or what
 * is in use in the consoles, or both.
 */
export function waitSentence(update, busy = 0) {
  const claude = update?.busy ?? busy;
  const inUse = consolesInUse(update?.consoles);
  const done = `Claude has finished (${plural(claude, 'job', 'jobs')} still running)`;
  if (!inUse) return `as soon as ${done}`;
  const free = `you are done in the consoles (${inUse}, which a restart would end)`;
  return claude > 0 ? `as soon as ${done} and ${free}` : `as soon as ${free}`;
}

/** The tooltip of the top bar's button while the restart waits. */
export function waitTitle(update) {
  const inUse = consolesInUse(update?.consoles);
  if (!inUse) return 'The app restarts once Claude has finished. Click to cancel.';
  return (
    `The app restarts once Claude has finished and nothing is in use in the consoles any more (${inUse}), so that ` +
    'restarting doesn\'t end an editor, an ssh session or a command of yours. End a full terminal by typing exit in it. ' +
    'Click to cancel the restart.'
  );
}

/** For the "Update app" buttons' tooltips: what the restart waits for, once pressed. */
export const WAITS_FOR =
  'if Claude is working, or something is in use in a console (a command of yours or a full terminal), it waits until that has finished';
