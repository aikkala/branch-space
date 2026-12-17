import { execFileSync, spawnSync } from 'node:child_process';

/**
 * Ending a process together with everything it started: a Claude run that stays open after its usage limit stopped
 * it, held open by a command it left running in the background (see watchUsageLimit in claude.js).
 */

/** The processes started (directly or further down) by `pid`, from a table of [{ pid, ppid }]. */
export function descendantsIn(table, pid) {
  const kids = new Map();
  for (const p of table ?? []) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  const out = [];
  const seen = new Set([pid]);
  const queue = [pid];
  while (queue.length) {
    for (const k of kids.get(queue.shift()) ?? []) {
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(k);
      queue.push(k);
    }
  }
  return out;
}

/** Every process on the computer as [{ pid, ppid }] (Linux and Mac), or [] when it can't be read. */
export function processTable() {
  if (process.platform === 'win32') return [];
  try {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter(([a, b]) => Number.isInteger(a) && Number.isInteger(b)).map(([pid, ppid]) => ({ pid, ppid }));
  } catch {
    return [];
  }
}

/** The processes `pid` started, as the computer lists them now. */
export const descendantsOf = (pid) => (pid ? descendantsIn(processTable(), pid) : []);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * End process `pid` and everything it started (also `also`: processes it started earlier, noted while it still ran,
 * which may have outlived it), politely first and for sure `forceAfterMs` later. On Windows, taskkill ends the tree.
 */
export function killTree(pid, { also = [], forceAfterMs = 3000 } = {}) {
  if (process.platform === 'win32') {
    if (pid) spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  const all = [...new Set([...descendantsOf(pid), ...also, pid].filter((p) => Number.isInteger(p) && p > 1 && p !== process.pid))];
  for (const p of all) {
    try {
      process.kill(p, 'SIGTERM');
    } catch {
      /* gone already */
    }
  }
  const force = setTimeout(() => {
    for (const p of all) {
      if (!alive(p)) continue;
      try {
        process.kill(p, 'SIGKILL');
      } catch {
        /* gone meanwhile */
      }
    }
  }, forceAfterMs);
  force.unref?.();
}
