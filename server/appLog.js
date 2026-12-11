// The app log: what Branch Space itself printed (its messages, warnings and errors), kept in a file in Branch
// Space's own folder (~/.branch-space/logs/app.log) so it outlasts restarts, and shown in Settings → App → App log.
//
// Who writes it:
// - The server writes its own console output there (captureConsole), unless BRANCH_SPACE_LOG_BY_PARENT says that
//   whatever started it does that already.
// - The `branch-space` command (bin/branch-space.js) writes its own messages and everything the server prints, so a
//   server that crashes while starting (for example after an update) is in the log too, and so is what happened
//   while the app was being updated (when the page can't be reached).
// - scripts/self-host.sh writes its messages and the build's output the same way.
//
// Each entry is one line: `<ISO time> [<source>] <level>: <text>`. Lines without that start (the rest of a stack
// trace, for example) belong to the entry before them. The file is kept under about a megabyte: when it grows past
// that, it becomes app.log.1 (replacing the older one) and a new app.log starts.

import fs from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';
import { STATE_DIR } from './projects.js';

export const MAX_LOG_BYTES = 1024 * 1024;
const LINE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) \[([^\]]+)\] (info|warn|error): ?(.*)$/;

/** Where the app log is kept (BRANCH_SPACE_LOG_FILE can move it, for tests). */
export function logFile(stateDir = STATE_DIR) {
  return process.env.BRANCH_SPACE_LOG_FILE || path.join(stateDir, 'logs', 'app.log');
}

/** The text of one entry as written in the file: its first line carries the time, source and level. */
export function formatEntry({ at = new Date(), source, level = 'info', text }) {
  const when = at instanceof Date ? at.toISOString() : String(at);
  const body = String(text ?? '').replace(/\r/g, '').replace(/\n+$/, '');
  return `${when} [${source}] ${level}: ${body}\n`;
}

/**
 * Add an entry to the log. Never throws: a log that can't be written must not stop the app.
 * `file`: the log file (logFile() when not given).
 */
export function appendLog({ source, level = 'info', text, at = new Date() }, file = logFile()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    rotate(file);
    fs.appendFileSync(file, formatEntry({ at, source, level, text }));
  } catch {
    /* no log then */
  }
}

function rotate(file, max = MAX_LOG_BYTES) {
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    return;
  }
  if (size > max) fs.renameSync(file, `${file}.1`);
}

/**
 * The log file opened for adding to (a file descriptor), for commands whose output should go straight into it; null
 * when it can't be opened. Their lines carry no time of their own, so they show as part of the entry before them.
 */
export function openLogFd(file = logFile()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    rotate(file);
    return fs.openSync(file, 'a');
  } catch {
    return null;
  }
}

/**
 * Write what `console.log`, `console.info`, `console.warn` and `console.error` print to the log too (they still
 * print as before, unless `echo` is false: in the background nobody reads it), and errors that stop the process.
 * Returns a function that undoes it.
 */
export function captureConsole({ source = 'server', file = logFile(), echo = true } = {}) {
  const levels = { log: 'info', info: 'info', warn: 'warn', error: 'error' };
  const before = {};
  for (const [name, level] of Object.entries(levels)) {
    before[name] = console[name];
    console[name] = (...args) => {
      if (echo) before[name].apply(console, args);
      appendLog({ source, level, text: format(...args) }, file);
    };
  }
  // Notes an error that stops the server (without changing what happens next).
  const crashed = (err, origin) => {
    const what = origin === 'unhandledRejection' ? 'stopped because of an error nobody caught' : 'stopped because of an error';
    appendLog({ source, level: 'error', text: `Branch Space ${what}: ${err?.stack || err}` }, file);
  };
  process.on('uncaughtExceptionMonitor', crashed);
  return () => {
    for (const name of Object.keys(levels)) console[name] = before[name];
    process.off('uncaughtExceptionMonitor', crashed);
  };
}

/**
 * A writer for output that arrives in pieces (a child process's stdout or stderr): each whole line becomes an
 * entry. `echo` gets the pieces unchanged (to print them as before). Call `.end()` to write what is left.
 */
export function lineWriter({ source, level = 'info', file = logFile(), echo = null }) {
  let rest = '';
  const write = (chunk) => {
    echo?.(chunk);
    rest += chunk.toString();
    const lines = rest.split('\n');
    rest = lines.pop();
    for (const line of lines) if (line.trim()) appendLog({ source, level, text: line }, file);
  };
  write.end = () => {
    if (rest.trim()) appendLog({ source, level, text: rest }, file);
    rest = '';
  };
  return write;
}

/** Turn the text of a log file into entries { at, source, level, text }, oldest first. */
export function parseLog(text) {
  const entries = [];
  for (const line of String(text).split('\n')) {
    const m = LINE.exec(line);
    const last = entries[entries.length - 1];
    // Output written line by line (by the `branch-space` command or scripts/self-host.sh): an indented line from the
    // same place at the same level carries on the entry before it (the rest of a stack trace, for example).
    if (m && last && /^\s/.test(m[4]) && last.source === m[2] && last.level === m[3]) last.text += `\n${m[4]}`;
    else if (m) entries.push({ at: m[1], source: m[2], level: m[3], text: m[4] });
    else if (line.length && entries.length) entries[entries.length - 1].text += `\n${line}`;
    else if (line.trim()) entries.push({ at: null, source: null, level: 'info', text: line });
  }
  return entries;
}

/**
 * The latest entries of the log (from the older file too when needed), oldest first: at most `limit`, only
 * warnings and errors when `problems` is set. `at` is when it happened (an ISO time), null when not known.
 */
export function readLog({ file = logFile(), limit = 500, problems = false } = {}) {
  const read = (f) => {
    try {
      return fs.readFileSync(f, 'utf8');
    } catch {
      return '';
    }
  };
  let entries = parseLog(`${read(`${file}.1`)}\n${read(file)}`);
  if (problems) entries = entries.filter((e) => e.level !== 'info');
  return entries.slice(-limit);
}
