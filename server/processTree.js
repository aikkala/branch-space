import { execFileSync, spawn, spawnSync } from 'node:child_process';

/**
 * Ending a process together with everything it started: a Claude run that stays open after its usage limit stopped
 * it, held open by a command it left running in the background (see watchUsageLimit in claude.js); and the commands
 * running in their own process group when the app is stopped by a signal (trackGroup, endTrackedGroups).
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

// ---- commands that run in their own process group --------------------------------------------------------------
// A Console job's command and a handed-over RUN-AFTER command are started `detached`, so they can be ended as a group.
// That also keeps them out of the terminal's group: Ctrl-C, or the terminal being closed, never reaches them, so they
// would outlive the app. The app notes each one here while it runs and ends them all when it is stopped by a signal.
const groups = new Set();

/** Note the process group led by `pid` as running; returns the function that forgets it again (once it has ended). */
export function trackGroup(pid) {
  if (process.platform === 'win32' || !Number.isInteger(pid) || pid <= 1) return () => {};
  groups.add(pid);
  return () => groups.delete(pid);
}

/** The process groups noted as running now (their leaders' pids). */
export const trackedGroups = () => [...groups];

// (Run apart from the app, which has exited by then: SIGKILL for whatever of its arguments, process groups as negative
// numbers, is still there after the given milliseconds.)
const REAPER = "setTimeout(()=>{for(const t of process.argv.slice(2)){try{process.kill(Number(t),'SIGKILL')}catch{}}},Number(process.argv[1]))";

/** Start the reaper above for `targets`, apart from the app so it outlives it. */
function startReaper(targets, ms) {
  try {
    spawn(process.execPath, ['-e', REAPER, String(ms), ...targets.map(String)], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch {
    /* SIGTERM it is, then */
  }
}

/**
 * End every noted process group and whatever its processes started (also what left the group, while its leader still
 * runs), for an app about to exit: SIGTERM at once, and a reaper that outlives the app sends SIGKILL to what is still
 * there `forceAfterMs` later. Returns at once, with how many groups there were. Nothing waits for them here, so the app
 * neither starts what usually follows a command's end (the next queued command, Claude resuming) nor reports them as
 * ended: the next start finds them interrupted, as before. `kill`, `table` and `reaper` stand in for process.kill,
 * processTable and startReaper in tests.
 */
export function endTrackedGroups({ forceAfterMs = 2000, kill = process.kill.bind(process), table = processTable, reaper = startReaper } = {}) {
  const leaders = [...groups];
  if (!leaders.length) return 0;
  const all = table();
  const pids = [...new Set(leaders.flatMap((g) => descendantsIn(all, g)))].filter((p) => p > 1 && p !== process.pid);
  const targets = [...leaders.map((g) => -g), ...pids];
  for (const t of targets) {
    try {
      kill(t, 'SIGTERM');
    } catch {
      /* gone already */
    }
  }
  groups.clear();
  reaper(targets, forceAfterMs);
  return leaders.length;
}
