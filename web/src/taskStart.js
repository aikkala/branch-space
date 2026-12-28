// Which branch a new task starts from, and the note the New task form shows when that isn't the main line.
// Pure, so it can be tested without the page.

/**
 * The branch the New task form starts from. `picked`: a branch the person clearly chose for this task (the
 * branch on show in Code Space). Everything else
 * (the task list's "New task" button, tasks from GitHub issues) starts from the main line, whatever happens to be
 * selected in the picture. A picked branch that isn't there any more also falls back to the main line.
 */
export function taskStartBranch({ picked = null, branches = [], defaultBranch }) {
  return picked && branches.includes(picked) ? picked : defaultBranch;
}

/**
 * The plain-language note under "Start from" when a task builds on a branch other than the main line, or null when
 * it starts from the main line. `onBase`: built right on that branch, so its commits go there.
 */
export function taskStartNote(base, defaultBranch, onBase = false) {
  if (!base || base === defaultBranch) return null;
  if (onBase) return `Claude commits on ${base} itself, on top of its work so far. No new branch is made, and nothing is removed from ${base} if the task is skipped or fails.`;
  return `This task builds on ${base}, so merging it later also brings in that branch's work that isn't in the main line yet.`;
}

/**
 * Why a task can't be built right on `branch` ("right on" in the New task and Edit task windows, greyed out with this
 * as its hover text), or null when it can: the main line, a branch already merged into it (`merged`: its status
 * against the main line is 'merged'), or one Claude is working on now (`working`: a job running there, or a task on
 * the list being built there). The server checks the first two again (see onBaseRefusal in server/project.js); a
 * task already on the list whose branch becomes busy later simply waits its turn.
 */
export function onBaseBlock({ branch, defaultBranch, merged = false, working = false }) {
  if (!branch) return 'Pick a branch first';
  if (branch === defaultBranch) return `${branch} is the main line: Claude doesn't work on it directly, so a task always gets a new branch from it`;
  if (merged) return `${branch} is already merged into ${defaultBranch}, so there is nothing to continue there: build it on a new branch instead`;
  if (working) return `Claude is working on ${branch} now. Pick it again once that is done, or build this on a new branch from it`;
  return null;
}

/**
 * onBaseBlock for `branch` from the page's state (`state`: the graph's state, with vsDefault, mergedInto, jobs and the
 * task list).
 */
export function onBaseBlockIn(state, branch) {
  const merged = state?.vsDefault?.[branch]?.status === 'merged' || (state?.mergedInto?.[branch]?.length ?? 0) > 0;
  const working = state?.jobs?.[branch]?.status === 'running'
    || (state?.tasks?.tasks ?? []).some((t) => t.branch === branch && t.status === 'building');
  return onBaseBlock({ branch, defaultBranch: state?.defaultBranch, merged, working });
}

/**
 * Where a task is built, in a few words for the task list, its details and the chat's card: "continues X" for a task
 * built right on X (onBase), else "new branch from X".
 */
export function taskWhereWords(task) {
  return task?.onBase ? `continues ${task.base}` : `new branch from ${task?.base}`;
}

/**
 * Where a follow-up Claude suggested to its own work starts (`task.suggestedBy.followUp`, built after `dependsOn`, the
 * earlier task; see Tasks.addSuggestions): { followUp, startBase }. Once the earlier task is done, `startBase` is its
 * branch (the Branch row starts there); before that, and for any other task, the task's own `base`. The server may
 * still start it from the main line or the gathering branch when that work is in there (see Tasks.baseFor).
 */
export function followUpStart(task, dependsOn) {
  const followUp = !!task?.suggestedBy?.followUp && !!dependsOn && task.dependsOn === dependsOn.id;
  const startBase = followUp && dependsOn.status === 'done' && dependsOn.branch ? dependsOn.branch : task?.base;
  return { followUp, startBase };
}

/** What the task list says when a task meant to continue a branch was built on a new branch instead, or null. */
export function fellBackWords(task) {
  const f = task?.fellBack;
  if (!f) return null;
  return f.why === 'main'
    ? `${f.from} is the main line, so this was built on a new branch from it`
    : `${f.from} was merged into ${f.to} before this started, so it was built on a new branch from ${f.to}`;
}
