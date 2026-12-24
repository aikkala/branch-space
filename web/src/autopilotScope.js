/**
 * The tasks autopilot works on when the person picked some (`only`: their ids): the picked ones and every task
 * they build on, however far back. Returns a Set of ids, or null when autopilot works on every task.
 * Keep in line with autopilotScope in server/tasks.js (server/autopilotScope.test.js checks both).
 */
export function autopilotScope(tasks, only) {
  if (!Array.isArray(only)) return null;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const scope = new Set();
  for (const id of only) {
    for (let t = byId.get(String(id)); t && !scope.has(t.id); t = t.dependsOn && byId.get(t.dependsOn)) scope.add(t.id);
  }
  return scope;
}

const inProgress = (t) => t.status === 'waiting' || t.status === 'building' || t.status === 'question';

/**
 * The "Autopilot: on / off" switch on each waiting task's card while autopilot runs (`only` as in autopilotScope:
 * null for an "every task" run). Returns a Map from each waiting task's id to { on, neededBy }: `on` whether autopilot
 * builds it; `neededBy` the id of a task autopilot builds that builds on it (so it stays on and can't be switched
 * off), or null. Keep in line with neededBy in server/tasks.js (server/autopilotToggle.test.js checks both).
 */
export function autopilotSwitches(tasks, only) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const scope = autopilotScope(tasks, Array.isArray(only) ? only : tasks.filter(inProgress).map((t) => t.id));
  const needer = new Map();
  for (const t of tasks) {
    if (!inProgress(t) || !scope.has(t.id)) continue;
    const seen = new Set();
    for (let d = t.dependsOn && byId.get(t.dependsOn); d && !seen.has(d.id); d = d.dependsOn && byId.get(d.dependsOn)) {
      if (!needer.has(d.id)) needer.set(d.id, t.id);
      seen.add(d.id);
    }
  }
  const out = new Map();
  for (const t of tasks) {
    if (t.status === 'waiting') out.set(t.id, { on: scope.has(t.id), neededBy: needer.get(t.id) ?? null });
  }
  return out;
}

/**
 * The autopilot switch of one task, for anywhere that shows it (the task list's "Auto" switch, the chat's task card):
 * { on, neededBy } as autopilotSwitches gives it, or null while autopilot isn't running or the task isn't waiting
 * (or isn't on the list). `autopilot`: the task list's autopilot state ({ on, only }).
 */
export function taskSwitch(tasks, autopilot, taskId) {
  if (!autopilot?.on || !taskId) return null;
  return autopilotSwitches(tasks ?? [], autopilot.only).get(taskId) ?? null;
}

/** The hover text of a task's autopilot switch (the same wherever it is shown); { on, neededBy } as in autopilotSwitches. */
export function switchTitle({ on, neededBy }) {
  if (neededBy) return `Task #${neededBy} builds on this one, so autopilot builds this one too`;
  return on ? 'Autopilot builds this task. Click to leave it out (autopilot keeps going with the others)'
    : 'Autopilot leaves this task alone. Click to have autopilot build it too';
}

/**
 * The start of the line under the autopilot controls in a picked run: how many waiting tasks it still builds, so it
 * stays right after tasks are switched on or off. `scope`: autopilotScope's set.
 */
export function pickedLine(tasks, scope) {
  const left = tasks.filter((t) => t.status === 'waiting' && scope.has(t.id)).length;
  if (!left) return 'Nothing waiting is switched on for autopilot: it stops once the work in progress is done.';
  return `Building only the ${left === 1 ? 'waiting task' : `${left} waiting tasks`} switched on for autopilot; the others, and tasks you add now, wait for you unless you switch them on.`;
}

/**
 * Whether two tasks' lists of the files they change (`touches`, from Claude's plan) overlap: the same file, or one
 * path inside a folder the other lists. A missing list overlaps everything. Keep in line with touchesOverlap in
 * server/tasks.js (server/autopilotOverlap.test.js checks both).
 */
export function touchesOverlap(a, b) {
  if (!Array.isArray(a) || !a.length || !Array.isArray(b) || !b.length) return true;
  return a.some((x) => b.some((y) => x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`)));
}

const running = (t) => t.status === 'building' || t.gathered === 'catching-up';

/**
 * Waiting tasks autopilot holds back because they change the same parts of the project as a task Claude is busy
 * with: a Map from each such task's id to that task's id. Only while autopilot runs with room for more than one
 * task, and only for tasks it would otherwise start. Keep in line with overlapWait in server/tasks.js.
 */
export function overlapWaits(tasks, autopilot) {
  const out = new Map();
  if (!autopilot?.on || !(autopilot.maxParallel > 1)) return out;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const scope = autopilotScope(tasks, autopilot.only);
  const busy = tasks.filter(running);
  for (const t of tasks) {
    if (t.status !== 'waiting' || t.mergeProposal || (scope && !scope.has(t.id))) continue;
    const dep = t.dependsOn && byId.get(t.dependsOn);
    if (dep && ((dep.status !== 'done' && dep.status !== 'skipped') || dep.gathered === 'catching-up')) continue;
    const other = busy.find((b) => b.id !== t.id && touchesOverlap(b.touches, t.touches));
    if (other) out.set(t.id, other.id);
  }
  return out;
}

/** Why a waiting task hasn't started (see overlapWaits), in plain words. */
export const overlapWords = (otherId) => `Waits for task #${otherId}: they change the same parts of the app`;
