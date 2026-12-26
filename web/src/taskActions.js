// What the task list offers for a task once it is clicked. Pure, so it can be tested without the page.
import { hasOwnModel } from './taskModel.js';
import { autopilotScope } from './autopilotScope.js';

/**
 * Can the person still change what this task asks for? Only while Claude hasn't started on it: a waiting task that
 * isn't carrying on from earlier work (one stopped by the usage limit waits again with `resumeFrom` set, and that work
 * would no longer match a changed description), or one Claude suggested. Keep in step with Tasks.edit in server/tasks.js.
 */
export function canEditTask(task) {
  // A task Claude suggested can be changed before the person accepts it, too.
  return task?.status === 'suggested' || task?.status === 'draft' || (task?.status === 'waiting' && !task.resumeFrom);
}

/**
 * "Put back to continue" in a task's window: a task that didn't finish, with work on a branch of its own (not one it
 * continued, onBase), can go back on the list to carry on from that work. Keep in step with Tasks.retry's carryOn in
 * server/tasks.js.
 */
export function canPutBackToContinue(task) {
  return task?.status === 'failed' && !!task.branch && !task.onBase;
}

/** 2 -> "2nd", 3 -> "3rd", 4 -> "4th", 11 -> "11th". */
function ordinal(n) {
  const last = n % 10;
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teen || last > 3 || last === 0 ? 'th' : ['th', 'st', 'nd', 'rd'][last]}`;
}

/**
 * What the task list says for a task Claude is continuing: "Claude continuing", with the reason or the try when it
 * is known, e.g. "Claude continuing (after a usage limit)" or "Claude continuing (2nd try)". The reason is the
 * earlier attempt's status in `job` (the job on the task's branch); the try is the task's own `attempt`.
 */
export function continuingText(task, job) {
  const earlier = job?.attempts?.[job.attempts.length - 1];
  const bits = [];
  if (earlier?.status === 'limit') bits.push('after a usage limit');
  if (earlier?.status === 'signedout') bits.push('after signing in again');
  if (task?.attempt > 1) bits.push(`${ordinal(task.attempt)} try`);
  return bits.length ? `Claude continuing (${bits.join(', ')})` : 'Claude continuing';
}

/**
 * The branch an unfinished task's work is on: a failed task's own branch, or, for a task the usage limit put back on
 * the list (waiting, `resumeFrom`), the branch it carries on from. Null for any other task.
 */
export function unfinishedBranch(task) {
  if (task?.status === 'failed') return task.branch ?? null;
  if (task?.status === 'waiting') return task.resumeFrom ?? null;
  return null;
}

/**
 * Can this unfinished task be continued on its own branch, from where Claude stopped (for example after a usage
 * limit)? It must have failed (or been put back on the list by the usage limit, see unfinishedBranch), its branch must
 * still be there and Claude's job on it must be one that can be continued (`canContinueJob`: canContinue from
 * unfinished.js, passed in to keep this file free of other modules).
 */
export function canContinueTask(task, { branches = [], jobs = {}, canContinueJob }) {
  const branch = unfinishedBranch(task);
  if (!branch || !branches.includes(branch)) return false;
  return !!canContinueJob(jobs[branch]);
}

/**
 * Can this task be sent to another open project (it was added to this one by mistake)? Only while Claude hasn't
 * started on it, or after Claude skipped it. Keep in step with canSendTask in server/tasks.js.
 */
export function canSendTask(task) {
  return (task?.status === 'waiting' && !task.resumeFrom) || task?.status === 'skipped';
}

/** The projects a task here can be sent to: the other open ones ({ id, name }), by name. */
export function sendTargets(projects = [], hereId) {
  return projects.filter((p) => p?.id && p.id !== hereId).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

/**
 * The open project Claude said a skipped task is meant for (its `belongsIn`, a project name), among `targets`
 * (from sendTargets), or null.
 */
export function suggestedTarget(task, targets = []) {
  if (task?.status !== 'skipped' || !task.belongsIn) return null;
  const want = String(task.belongsIn).toLowerCase();
  return targets.find((p) => String(p.name).toLowerCase() === want) ?? null;
}

/**
 * Does the task window offer "Plan and build" (Claude picks the model and reasoning level the task needs, then builds
 * it) next to "Build it now"? Only for a waiting task Claude hasn't started on (one waiting to carry on after a usage
 * limit keeps its model and continues) that has no model of its own yet (one the person picked, or Claude suggested
 * while planning or in the chat, is simply built with "Build it now"), and only while Settings lets Claude choose a
 * model for each task (`options`: what /api/models gives, null while it loads). Keep in step with Tasks.planAndStart
 * in server/tasks.js.
 */
export function canPlanAndBuild(task, options) {
  if (task?.status !== 'waiting' || task.resumeFrom || hasOwnModel(task)) return false;
  return !!options && options.planModels?.suggest !== false;
}

/**
 * A waiting task Claude has already started on, stopped by the usage limit (resumeFrom): it stays first among the
 * waiting tasks and is never planned again. Keep in step with carriesOn in server/tasks.js.
 */
export const carriesOn = (t) => t?.status === 'waiting' && !!t.resumeFrom;

/**
 * Can the waiting task at `i` in `waiting` move up (-1) or down (+1)? Not off either end, and never past a task
 * stopped by the usage limit (carriesOn): those stay first (see Tasks.reorder in server/tasks.js).
 */
export function canMoveTask(waiting, i, delta) {
  const j = i + delta;
  if (i < 0 || j < 0 || j >= waiting.length) return false;
  return carriesOn(waiting[i]) === carriesOn(waiting[j]);
}

/**
 * What the Tasks panel's "✦ Plan tasks" button does with `waiting` tasks: { enabled, why }. Two or more: the full plan.
 * Exactly one: only Claude's quick model pick for it (no building), when Settings lets Claude choose models and the
 * task has none of its own yet; `why` explains the button in plain words. None: greyed out. Tasks stopped by the
 * usage limit (carriesOn) don't count: they carry on first and are never planned. Keep in step with
 * Tasks.startPlan in server/tasks.js.
 */
export function canPlanOneTask(allWaiting, options) {
  const waiting = allWaiting.filter((t) => !carriesOn(t));
  const n = waiting.length;
  if (n === 0) {
    return allWaiting.length
      ? { enabled: false, why: 'Claude has already started on the waiting tasks, so they carry on as they are' }
      : { enabled: false, why: 'Add a task first' };
  }
  if (n > 1) return { enabled: true, why: null };
  if (options && options.planModels?.suggest === false) {
    return { enabled: false, why: "With one task, planning only picks its model; turn on 'Let Claude choose a model for each task' in Settings to use it" };
  }
  if (!canPlanAndBuild(waiting[0], options ?? {})) {
    return { enabled: false, why: 'This task already has a model, so there is nothing for Claude to pick' };
  }
  return { enabled: true, why: "With one task, Claude only picks the model and reasoning level for it (it doesn't start building)." };
}

/**
 * The task autopilot itself carries on on `branch` after Claude's usage limit or a sign-in that ended stopped it there, or null: autopilot is
 * on, and the task waiting to carry on from that branch (resumeFrom) is one it builds. Then "Continue this task" on
 * the branch and in the task's window give way to "Carry on now", so the task is never started twice. `view`: the
 * server's task view ({ tasks, autopilot }). Keep in step with Tasks.heldByAutopilot in server/tasks.js.
 */
export function autopilotHolds(view, branch) {
  const autopilot = view?.autopilot;
  if (!autopilot?.on || !branch) return null;
  const all = view.tasks ?? [];
  const task = all.find((t) => t.status === 'waiting' && t.resumeFrom === branch);
  if (!task) return null;
  const scope = autopilotScope(all, autopilot.only);
  return !scope || scope.has(task.id) ? task : null;
}

/** When Claude's usage limit resets, for a note: "15:00", or "Mon 15:00" when that isn't today. */
export function resetText(date) {
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}
