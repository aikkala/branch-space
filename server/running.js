// Which copies of Branch Space run on this computer, for `branch-space --background` and `branch-space --stop`, and
// for starting at login (see loginStart.js).
//
// A running copy is recognised by its /api/hello answer: it says it is Branch Space and which folder it keeps its
// things in ("home"), so a test copy, the usual one and other programs are never mixed up. While a copy starts or
// updates itself nothing answers, though. So whatever runs the server (bin/branch-space.js or scripts/self-host.sh)
// also keeps a note in <home>/running/<process id>.json for as long as it runs: { pid, born, port, way, startedAt }.
// `born` tells the process from a later one that got the same number (after the computer restarted, for example), so
// a note left behind by a crash is recognised and thrown away. Every clean stop takes the note away, so one left behind
// means that run was ended all at once without a word (the out-of-memory killer, the power going off): the app log
// says so when it is found, on the next start (see howItEnded.js).
//
// scripts/self-host.sh calls this file itself: `node server/running.js start <its process id> <port>`.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import { runningHome, sameHome } from './home.js';
import { reportLeftBehind } from './howItEnded.js';
import { proofFor, readToken } from './loginToken.js';
import { STATE_DIR } from './projects.js';

/** How many ports from the preferred one on are tried (also when starting, see findPort in bin/branch-space.js). */
export const PORT_SPAN = 20;
/** What `running.js start` exits with when Branch Space runs already, so the script that called it stops too. */
export const ALREADY_RUNNING = 10;

export const urlFor = (port) => `http://127.0.0.1:${port}`;

/** The headers carrying the login token of the home folder `home` (see loginToken.js), for a copy that proved it is ours. */
export function tokenHeaders(home = STATE_DIR) {
  const token = readToken(home);
  return token ? { authorization: `Bearer ${token}` } : {};
}

/**
 * What the Branch Space on `port` says about itself, or null when there is none. Generous with time: on a slow
 * computer (a Raspberry Pi) the first answer alone can take over a second, and a Branch Space that isn't recognised
 * in time is passed over, starting a second one next to it.
 *
 * `trusted`: whether it is one this command may send the login token of `home` to. It must first answer a random
 * challenge with proof that it knows that token (see proofFor), so a program of another user account on a port
 * Branch Space usually takes never gets it; only then is it asked again with the token, which adds the open projects.
 * One too old to need a token is trusted as before.
 */
export async function hello(port, { home = STATE_DIR } = {}) {
  const ask = async (query = '', headers = {}) => {
    const res = await fetch(`${urlFor(port)}/api/hello${query}`, { headers, signal: AbortSignal.timeout(4000) });
    const data = await res.json();
    return data?.app === 'branch-space' ? data : null;
  };
  try {
    const challenge = crypto.randomBytes(16).toString('hex');
    const said = await ask(`?challenge=${challenge}`);
    if (!said) return null;
    if (!said.login) return { ...said, trusted: true };
    const token = home ? readToken(home) : null;
    const proven = !!token && typeof said.proof === 'string' && said.proof === proofFor(token, challenge, port);
    if (!proven) return { ...said, trusted: false };
    return { ...((await ask('', { authorization: `Bearer ${token}` })) ?? said), trusted: true };
  } catch {
    return null;
  }
}

// ---- notes kept by whatever runs the server -----------------------------------------------------------------------

const notesDir = (home) => path.join(home, 'running');
const noteFile = (home, pid) => path.join(notesDir(home), `${pid}.json`);

/** Something that tells the process `pid` from any other one that ever had that number; null when it doesn't run. */
export function bornOf(pid) {
  try {
    if (process.platform === 'linux') {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      // (The program's name, in brackets, may hold spaces: count from after it. Field 22 is when it started.)
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (fields[0] === 'Z') return null; // ended already
      return `${fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()} ${fields[19]}`;
    }
    if (process.platform === 'win32') {
      process.kill(pid, 0);
      return 'running';
    }
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Note that process `pid` runs Branch Space with the folder `home` (on `port`, once known). Returns a function that
 * takes the note away again. Never throws: not being able to write it must not stop the app.
 */
export function noteRunning({ home = STATE_DIR, pid = process.pid, port = null, way = 'command' } = {}) {
  const file = noteFile(home, pid);
  try {
    fs.mkdirSync(notesDir(home), { recursive: true });
    fs.writeFileSync(`${file}.new`, JSON.stringify({ pid, born: bornOf(pid), port, way, startedAt: Date.now() }));
    fs.renameSync(`${file}.new`, file);
  } catch {
    /* it is still found by its port */
  }
  return () => {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* recognised as left behind later */
    }
  };
}

/** Whether the process a note is about still runs. */
export function stillRuns(note) {
  return !!note?.born && bornOf(note.pid) === note.born;
}

/** The note process `pid` keeps, or null. */
export function readNote(pid, home = STATE_DIR) {
  try {
    return JSON.parse(fs.readFileSync(noteFile(home, pid), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The notes of everything running Branch Space with the folder `home` now. One left behind means that run ended
 * without being able to say so (killed all at once, or the computer went off): the app log gets that, and the note is
 * thrown away.
 */
export function runningNotes(home = STATE_DIR) {
  let names;
  try {
    names = fs.readdirSync(notesDir(home)).filter((n) => /^\d+\.json$/.test(n));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const note = readNote(parseInt(name, 10), home);
    if (stillRuns(note)) out.push(note);
    else throwAway(path.join(notesDir(home), name), note, home);
  }
  return out;
}

/** Throw a note left behind away, saying in the log that its run ended unexpectedly (once, also when two look at once). */
function throwAway(file, note, home) {
  const taken = `${file}.ended-${process.pid}`;
  try {
    fs.renameSync(file, taken); // (only one of two looking at once gets it)
  } catch {
    return;
  }
  if (note) reportLeftBehind(note, home);
  fs.rmSync(taken, { force: true });
}

// ---- finding them --------------------------------------------------------------------------------------------------

/**
 * Every running copy there is to find, from the notes and by asking the ports from `port` on:
 * - `copies`: those keeping their things in `home`: [{ port, said, note }] (`said`: the hello answer; `note` may be null)
 * - `starting`: notes of ones that don't answer yet, because they are starting or updating themselves
 * - `others`: copies with another folder (a test copy, or the usual one when `home` is a test copy's): [{ port, home }];
 *   `unproven` when it says it has this folder but couldn't prove it knows its login token (not ours, so left alone)
 * `except`: a process id to leave out (the one asking).
 */
export async function findRunning({ home = STATE_DIR, port = 3001, span = PORT_SPAN, except = null } = {}) {
  const notes = runningNotes(home).filter((n) => n.pid !== except);
  const ports = new Set(notes.map((n) => n.port).filter(Boolean));
  for (let p = port; p < port + span && p < 65536; p++) ports.add(p);
  const answers = await Promise.all([...ports].map(async (p) => ({ port: p, said: await hello(p, { home }) })));
  const copies = [];
  const others = [];
  for (const { port: p, said } of answers) {
    if (!said) continue;
    if (sameHome(said, home) && said.trusted) copies.push({ port: p, said, note: notes.find((n) => n.port === p) ?? null });
    else others.push({ port: p, home: runningHome(said), ...(sameHome(said, home) ? { unproven: true } : {}) });
  }
  const starting = notes.filter((n) => !copies.some((c) => c.note === n));
  return { copies, starting, others };
}

/** What to say when Branch Space can't be found on its address because it is starting or updating itself. */
export const STARTING_NOTE = 'Branch Space is starting or updating itself right now';

/**
 * For something started without a person watching (at login, in the background): whether Branch Space runs already, as
 * a sentence to put in the log, or null when it doesn't and may be started.
 */
export async function alreadyRunning({ home = STATE_DIR, port, except = null } = {}) {
  const { copies, starting } = await findRunning({ home, port, except });
  if (copies.length) return `Branch Space is already running at ${urlFor(copies[0].port)}, so it was not started again.`;
  if (starting.length) return `${STARTING_NOTE}, so it was not started again.`;
  return null;
}

// Called by scripts/self-host.sh, which can't do this itself.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [what, pid, port] = process.argv.slice(2);
  if (what === 'start') {
    // Started by hand, it keeps doing what the person asked; by itself, it never starts next to a running one.
    const running = process.env.BRANCH_SPACE_STARTED ? await alreadyRunning({ port: Number(port), except: Number(pid) }) : null;
    if (running) {
      console.log(running);
      process.exit(ALREADY_RUNNING);
    }
    noteRunning({ pid: Number(pid), port: Number(port), way: 'self-host' });
  }
}
