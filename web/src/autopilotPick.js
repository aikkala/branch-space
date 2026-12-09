import { autopilotScope } from './autopilotScope.js';

/**
 * How each task looks while the person picks, in the task list, which tasks autopilot builds.
 * `picked` holds the ids of the tasks picked so far. Returns a Map from task id to:
 *   'picked' – picked; 'along' – waiting and built anyway, because a picked task builds on it;
 *   'free' – waiting (or a draft) and can be picked; 'off' – not waiting (finished, being built…), so it can't be picked.
 * Uses the same rule as the server (autopilotScope).
 */
export function pickLooks(tasks, picked) {
  // A saved draft can be picked too: picking it puts it on the list (the server does that when autopilot starts).
  const waiting = new Set(tasks.filter((t) => t.status === 'waiting' || t.status === 'draft').map((t) => t.id));
  const chosen = new Set(picked.filter((id) => waiting.has(id)));
  const scope = autopilotScope(tasks, [...chosen]);
  const looks = new Map();
  for (const t of tasks) {
    looks.set(t.id, !waiting.has(t.id) ? 'off' : chosen.has(t.id) ? 'picked' : scope.has(t.id) ? 'along' : 'free');
  }
  return looks;
}

/** The picked ids after clicking the task `id`: picks it, or un-picks it when it was picked. */
export function togglePicked(picked, id) {
  return picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id];
}
