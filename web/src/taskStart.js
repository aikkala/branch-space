// Which branch a new task starts from, and the note the New task form shows when that isn't the main line.
// Pure, so it can be tested without the page.

/**
 * The branch the New task form starts from. `picked`: a branch the person clearly chose for this task (the
 * "Add a task for later" button in a branch's side panel, or the branch on show in Code Space). Everything else
 * (the task list's "New task" button, tasks from GitHub issues) starts from the main line, whatever happens to be
 * selected in the picture. A picked branch that isn't there any more also falls back to the main line.
 */
export function taskStartBranch({ picked = null, branches = [], defaultBranch }) {
  return picked && branches.includes(picked) ? picked : defaultBranch;
}

/**
 * The plain-language note under "Start from" when a task builds on a branch other than the main line, or null when
 * it starts from the main line.
 */
export function taskStartNote(base, defaultBranch) {
  if (!base || base === defaultBranch) return null;
  return `This task builds on ${base}, so merging it later also brings in that branch's work that isn't in the main line yet.`;
}
