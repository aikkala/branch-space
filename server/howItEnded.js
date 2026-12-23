// How Branch Space ended, in the app log (see appLog.js), whatever ended it:
// - a signal it got (Ctrl-C, the terminal it ran in being closed, logging out): receivedText, said by whoever got it;
// - the server ended by a signal nobody asked for (the system, or out of memory): killedText, said by the
//   `branch-space` command that started it;
// - everything ended at once, so nobody could write anything (the out-of-memory killer taking the whole process group,
//   the power going off): the note in <home>/running (see running.js) is still there on the next start, and that is
//   said then (reportLeftBehind).
//
// The messages are short and say what happened; technical detail such as the signal's name is shown normally.

import os from 'node:os';
import { appendLog, logFile, readLog } from './appLog.js';
import { endTrackedGroups } from './processTree.js';

export const HANGUP_TEXT = 'Branch Space stopped because the terminal it ran in was closed.';

/**
 * What to log when Branch Space got `signal` itself: { level, text }. Closing the terminal stopped it without the
 * person maybe meaning to, so that one is a warning (it shows under "problems only"); Ctrl-C and logging out aren't.
 */
export function receivedText(signal) {
  if (signal === 'SIGHUP') return { level: 'warn', text: HANGUP_TEXT };
  if (signal === 'SIGINT') return { level: 'info', text: 'Branch Space stopped (Ctrl-C was pressed where it ran).' };
  if (signal === 'SIGTERM') {
    return { level: 'info', text: 'Branch Space was asked to stop (for example because you logged out, or the computer is shutting down).' };
  }
  return { level: 'warn', text: `Branch Space stopped (signal ${signal}).` };
}

/** What to log when the server was ended by `signal` without anyone asking for it here. */
export function killedText(signal) {
  const text = `Branch Space was stopped by the system (signal ${signal}).`;
  return signal === 'SIGKILL' ? `${text} This often means the computer ran out of memory.` : text;
}

/** When a run noted in `note` (see running.js) was last heard of: the last entry of the log `file`, or when it started. */
export function lastSignOfLife(note, file) {
  let last = Number(note?.startedAt) || 0;
  const entries = readLog({ file, limit: 50 });
  for (let i = entries.length - 1; i >= 0; i--) {
    const at = Date.parse(entries[i].at ?? '');
    if (Number.isFinite(at)) {
      last = Math.max(last, at);
      break;
    }
  }
  return last ? new Date(last) : null;
}

/** The words for a run that ended without a word; `lastSeen` a Date, or null when not known. */
export function endedUnexpectedlyText(lastSeen) {
  const when = lastSeen ? ` (last sign of life around ${lastSeen.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })})` : '';
  return `The last run of Branch Space ended unexpectedly${when}. It was probably stopped all at once by the system, for example because the computer ran out of memory or was switched off.`;
}

/** Say in the log of `home` that the run noted in `note` ended without a word (its note was left behind). */
export function reportLeftBehind(note, home) {
  const file = logFile(home);
  appendLog({ source: 'command', level: 'error', text: endedUnexpectedlyText(lastSignOfLife(note, file)) }, file);
}

/** The app log's line for the `n` commands ended with the app (see stopBySignal). */
export function endedCommandsText(n) {
  return `Ended ${n === 1 ? '1 command' : `${n} commands`} Branch Space was running (Console jobs or handed-over RUN-AFTER commands).`;
}

/**
 * The server got `signal` (Ctrl-C, the terminal closed, logging out): say so in the app log (unless `supervised`: the
 * `branch-space` command says so itself), end the commands it runs in their own process group, which the signal
 * doesn't reach (Console jobs, handed-over RUN-AFTER commands: see endTrackedGroups), and end as the signal would have.
 */
export function stopBySignal(signal, { supervised = false, proc = process, endCommands = endTrackedGroups } = {}) {
  if (!supervised) appendLog({ source: 'server', ...receivedText(signal) });
  let ended = 0;
  try {
    ended = endCommands();
  } catch {
    /* end all the same */
  }
  if (ended) appendLog({ source: 'server', level: 'info', text: endedCommandsText(ended) });
  endBySignal(signal, proc);
}

/**
 * After a signal was noted: end the way that signal ends a program, so whatever started this one sees the same as
 * before (a server stopped with Ctrl-C still looks stopped by Ctrl-C to the `branch-space` command).
 */
export function endBySignal(signal, proc = process) {
  proc.removeAllListeners(signal);
  if (proc.platform === 'win32') proc.exit(128 + (os.constants.signals[signal] ?? 0));
  else proc.kill(proc.pid, signal);
}
