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
 * The start of the line under the autopilot controls in a picked run: how many waiting tasks it still builds, so it
 * stays right after tasks are switched on or off. `scope`: autopilotScope's set.
 */
export function pickedLine(tasks, scope) {
  const left = tasks.filter((t) => t.status === 'waiting' && scope.has(t.id)).length;
  if (!left) return 'Nothing waiting is switched on for autopilot: it stops once the work in progress is done.';
  return `Building only the ${left === 1 ? 'waiting task' : `${left} waiting tasks`} switched on for autopilot; the others, and tasks you add now, wait for you unless you switch them on.`;
}
