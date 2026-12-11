// Ending Branch Space when `branch-space --stop` asks for it (see background.js): what it has to wait for or ask
// about, and making sure no Claude keeps working after it is gone.

import { execFile } from 'node:child_process';
import { sameFolder } from './home.js';

/**
 * What to answer to a request to stop, { home, force }: { status, body, stop }. Only a request naming this copy's
 * own folder `ownHome` is followed, so one meant for another copy (or sent by a web page) never ends this one; while
 * something is going on (`busy`: { claude, commands }), only with `force`.
 */
export function answerStop(body, { ownHome, busy }) {
  if (typeof body?.home !== 'string' || !body.home || !sameFolder(body.home, ownHome)) {
    return { status: 400, body: { error: 'That is for another Branch Space: this one keeps its things in another folder.' }, stop: false };
  }
  if (busy.claude + busy.commands > 0 && body.force !== true) return { status: 409, body: { busy }, stop: false };
  return { status: 200, body: { stopping: true }, stop: true };
}

const processes = (psText) =>
  String(psText).split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 3 && r.every(Number.isInteger));

/** Everything process `pid` started, and what those started, from what `ps -A -o pid=,ppid=,pgid=` prints. */
export function allUnder(pid, psText, first = () => true) {
  const all = processes(psText);
  const out = [];
  const add = (parent, take) => {
    for (const [p, pp, g] of all) {
      if (pp !== parent || out.includes(p) || !take(g)) continue;
      out.push(p);
      add(p, () => true);
    }
  };
  add(pid, first);
  return out;
}

/**
 * The processes to end with the server, process `pid`: the ones it started in its own process group (Claude at work)
 * and everything those started. Programs it started apart on purpose, such as the viewer showing a file the person
 * opened, are left alone.
 */
export function startedBy(pid, psText) {
  const group = processes(psText).find(([p]) => p === pid)?.[2];
  return allUnder(pid, psText, (g) => g === group);
}

export const listProcesses = () =>
  new Promise((resolve) => {
    const child = execFile('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      // (Not ps itself, which is among them.)
      resolve(err ? '' : stdout.split('\n').filter((l) => Number(l.trim().split(/\s+/)[0]) !== child.pid).join('\n'));
    });
  });

/** End whatever Claude work process `pid` still has going: asked first, then, after `graceMs`, for certain. */
export async function endWork(pid = process.pid, { list = listProcesses, kill = process.kill, graceMs = 2000 } = {}) {
  if (process.platform === 'win32') return;
  const send = (pids, signal) => {
    for (const p of pids) {
      try {
        kill(p, signal);
      } catch {
        /* ended already */
      }
    }
  };
  const first = startedBy(pid, await list());
  if (!first.length) return;
  send(first, 'SIGTERM');
  const until = Date.now() + graceMs;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (!startedBy(pid, await list()).length) return;
  }
  send(startedBy(pid, await list()), 'SIGKILL');
}
