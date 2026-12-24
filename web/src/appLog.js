// The page's side of the app log (Settings → App → App log, see AppLog.jsx and server/appLog.js): how its entries
// are shown and copied, and what to say when a request got no answer from Branch Space itself.

/** What each place that writes to the log is called in the window. */
export const SOURCE_LABELS = {
  server: 'App',
  command: 'Starting and updating',
};

export const sourceLabel = (source) => SOURCE_LABELS[source] ?? source ?? 'Earlier';

/** When an entry was written, in the person's own time: the time today, or the day and time before that. */
export function whenText(at, now = new Date()) {
  if (!at) return '';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

/** The entries as plain text, to copy (for example into a chat with Claude or an issue). */
export function logAsText(entries) {
  return entries
    .map((e) => `${e.at ?? ''} [${sourceLabel(e.source)}] ${e.level}: ${e.text}`.trim())
    .join('\n');
}

/** Whether an entry is a problem: an error or a warning. */
export const isProblem = (e) => e?.level === 'error' || e?.level === 'warn';

/** How many of the entries are errors and warnings. */
export const problemCount = (entries) => entries.filter(isProblem).length;

/** Where the problems are among `entries` (their positions, oldest first). */
export const problemIndexes = (entries) => (entries ?? []).flatMap((e, i) => (isProblem(e) ? [i] : []));

/**
 * The problem to go to from the one at `current` (a position among the entries, or null for none yet): `step` -1
 * for the one before, +1 for the one after, staying at the first or last. With none picked, the latest problem.
 * Null when there are none.
 */
export function stepProblem(indexes, current, step) {
  if (!indexes?.length) return null;
  if (current == null) return indexes.at(-1);
  if (step < 0) return [...indexes].reverse().find((i) => i < current) ?? indexes[0];
  return indexes.find((i) => i > current) ?? indexes.at(-1);
}

/**
 * The message for a request that failed. When the answer isn't one of Branch Space's own (no error text came back,
 * for example a "502 Bad Gateway" from something in between while the app restarts), say so in plain words and
 * where to see what happened, instead of only the bare code.
 */
export function failedRequestMessage(status, statusText, data = {}) {
  if (data?.error) return data.error;
  const code = status ? `${status}${statusText ? ` ${statusText}` : ''}` : statusText || 'no answer';
  if (status >= 500 || status === 0) {
    return `Branch Space didn't answer (${code}). It may be restarting, for example to update itself, or it may have stopped. ` +
      'Wait a minute and try again; Settings → App → App log shows what happened.';
  }
  return code;
}
