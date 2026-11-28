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
