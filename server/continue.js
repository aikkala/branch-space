// "Continue this task": when Claude's job on a branch failed or was interrupted, start a new branch from it
// where Claude gets the original task again plus a note to pick up where the last attempt stopped.

export const PICK_UP = 'Pick up where the last attempt stopped.';

/** Can Claude's job be continued on a new branch? (It didn't finish, and it was a task, not a PR catch-up.) */
export function canContinue(job) {
  return !!job && (job.status === 'failed' || job.status === 'interrupted') && job.kind !== 'catch-up';
}

/** The task as first asked, also when `job` was itself a continuation of an earlier attempt. */
export function originalTask(job) {
  return job.originalPrompt ?? job.prompt;
}

/** What Claude is asked on the new branch: the original task, the pick-up note and what the last attempt said. */
export function continuePrompt(job) {
  const how = job.status === 'interrupted' ? 'was interrupted before it finished' : 'failed part-way';
  const parts = [
    originalTask(job).trim(),
    '',
    '---',
    `${PICK_UP} An earlier attempt at this task (on branch \`${job.branch}\`) ${how}. ` +
      'This branch starts from its work, so look at what is already done (git log, the code, the tests) ' +
      'and finish the task from there instead of starting over.',
  ];
  const said = job.summary?.trim();
  if (said) parts.push('', 'The last attempt ended with:', said.length > 2000 ? `…${said.slice(-2000)}` : said);
  return parts.join('\n');
}

/** A free name for the new branch: `<branch>-continued`, then `-continued-2`, … (never stacking suffixes). */
export async function continueBranchName(branch, exists) {
  const stem = branch.replace(/-continued(-\d+)?$/, '');
  let name = `${stem}-continued`;
  for (let i = 2; await exists(name); i++) name = `${stem}-continued-${i}`;
  return name;
}
