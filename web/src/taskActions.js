// What the task list offers for a task once it is clicked. Pure, so it can be tested without the page.

/**
 * Can the person still change what this task asks for? Only while Claude hasn't started on it: a waiting task that
 * isn't carrying on from earlier work (one stopped by the usage limit waits again with `resumeFrom` set, and that work
 * would no longer match a changed description). Keep in step with Tasks.edit in server/tasks.js.
 */
export function canEditTask(task) {
  return task?.status === 'waiting' && !task.resumeFrom;
}

/**
 * Can this unfinished task be continued on its own branch, from where Claude stopped (for example after a usage
 * limit)? It must have failed, its branch must still be there and Claude's job on it must be one that can be
 * continued (`canContinueJob`: canContinue from unfinished.js, passed in to keep this file free of other modules).
 */
export function canContinueTask(task, { branches = [], jobs = {}, canContinueJob }) {
  if (task?.status !== 'failed' || !task.branch) return false;
  if (!branches.includes(task.branch)) return false;
  return !!canContinueJob(jobs[task.branch]);
}
