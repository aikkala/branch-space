// Consoles on the page: each command the person approved in a chat (or set up there to run by itself later) runs in
// a console of its own (see server/consoles.js). These are the plain-words and list helpers for Consoles.jsx.
import { duration } from './chatRun.js';

/** A running command counts as long-running after this long: the list shows it first, marked, with Stop at hand. */
export const LONG_MS = 10 * 60 * 1000;
/** A finished console moves into the list's "Earlier" part after this long. */
export const EARLIER_MS = 30 * 60 * 1000;

/** Whether console `c` has been running for long (see LONG_MS). */
export const isLong = (c, now = Date.now()) => c?.status === 'running' && now - (c.startedAt ?? now) >= LONG_MS;

/**
 * The list of consoles in its three parts: `running` (long-running ones first, then newest first), `recent` (finished
 * in the last half hour, newest first) and `earlier` (the rest).
 */
export function consoleGroups(list = [], now = Date.now(), { earlierMs = EARLIER_MS } = {}) {
  const running = list.filter((c) => c.status === 'running')
    .sort((a, b) => Number(isLong(b, now)) - Number(isLong(a, now)) || (b.startedAt ?? 0) - (a.startedAt ?? 0));
  const finished = list.filter((c) => c.status !== 'running').sort((a, b) => (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0));
  const recent = finished.filter((c) => now - (c.endedAt ?? c.startedAt ?? now) < earlierMs);
  const earlier = finished.filter((c) => !recent.includes(c));
  return { running, recent, earlier };
}

/** How many commands run in consoles right now. */
export const runningCount = (list = []) => list.filter((c) => c.status === 'running').length;

/**
 * What console `c` is doing, in plain words: { state, tone } (tone: running, asking, ok, failed or off). `asking`: sudo
 * waits for the person's password.
 */
export function consoleState(c, now = Date.now()) {
  const took = c.startedAt != null ? duration((c.endedAt ?? now) - c.startedAt) : '';
  switch (c.status) {
    case 'running':
      if (c.password) return { state: 'Waiting for your password', tone: 'asking' };
      if (c.stopping) return { state: `Stopping… finishing up (${took})`, tone: 'running' };
      return { state: `Running for ${took}`, tone: 'running' };
    case 'done':
      return { state: `Finished in ${took}`, tone: 'ok' };
    case 'failed':
      if (c.exitCode == null) return { state: c.error ? `Could not run: ${c.error}` : 'Could not be started', tone: 'failed' };
      return { state: `Ended with a problem (error code ${c.exitCode}) after ${took}`, tone: 'failed' };
    case 'stopped':
      return { state: `Stopped${c.note ? `: ${c.note}` : ''} after ${took}`, tone: 'off' };
    default:
      return { state: '', tone: 'off' };
  }
}

/**
 * Where the console's command came from, and whether its chat can be gone back to: `{ words, how, chatId }`, `how`
 * being 'open' (it is the chat on show about that branch), 'closed' (among the closed chats: going back reopens it)
 * or 'gone' (that chat was deleted). `chats`: the chats by branch; `archive`: the closed ones.
 */
export function consoleChat(c, chats = {}, archive = []) {
  const branch = c?.chat?.branch ?? c?.branch ?? null;
  const chatId = c?.chat?.id ?? null;
  const later = c?.kind === 'later';
  const words = branch
    ? `${later ? 'Set up in' : 'Started from'} the chat about ${branch}${later ? ' to run by itself' : ''}`
    : 'Started from a chat';
  if (!branch) return { words, how: 'gone', chatId, branch };
  if (!chatId || chats[branch]?.id === chatId) return { words, how: 'open', chatId, branch };
  if (archive.some((a) => a.id === chatId)) return { words: `${words} (an earlier chat)`, how: 'closed', chatId, branch };
  return { words: `${words} (that chat was closed for good)`, how: 'gone', chatId, branch };
}

/** The list with console `c` added or brought up to date (from a live update). */
export function withConsole(list = [], c) {
  if (!c?.id) return list;
  const at = list.findIndex((x) => x.id === c.id);
  if (at < 0) return [c, ...list];
  const next = list.slice();
  next[at] = c;
  return next;
}

/** The list without console `id`. */
export const withoutConsole = (list = [], id) => list.filter((c) => c.id !== id);

/**
 * The whole output of a console, kept up to date from its live updates (`c`: with only the end of its output, `tail`,
 * and its full length, `outputSize`), given what is known already (`known`). Returns the new text, or null when the
 * update doesn't follow on from what is known (its start was cut off, or too much came at once): then the whole
 * output has to be fetched again.
 */
export function followOutput(known, c) {
  if (known == null || c?.tail == null || c.outputSize == null) return null;
  if (c.truncated) return null;
  const grew = c.outputSize - known.length;
  if (grew < 0 || grew > c.tail.length) return null;
  if (grew === 0) return known;
  return known + c.tail.slice(c.tail.length - grew);
}

/** The address of console `id`'s picture or page `file` (its path in the folder), changing when the file does. */
export function consoleFilePath(id, file) {
  const enc = String(file.path).split('/').map(encodeURIComponent).join('/');
  return `/api/consoles/${encodeURIComponent(id)}/files/${enc}?v=${file.mtime ?? 0}`;
}

/** The button's words: how many consoles run (and whether one waits for a password). */
export function consolesButtonText(list = []) {
  const n = runningCount(list);
  if (list.some((c) => c.status === 'running' && c.password)) return 'Consoles · password needed';
  return n ? `Consoles · ${n} running` : 'Consoles';
}
