// "Add more work to this branch" (side panel, with "New branch from here" among the ways to build more): Claude adds new work to that
// branch itself. This says when that choice is offered (the server checks again, see Jobs.workOn).

/**
 * Can Claude take a new request on `branch` itself? Only for a branch of this project (not the main line, not a
 * branch on GitHub, not a commit) that Claude isn't busy with or waiting on, and whose PR wasn't already accepted
 * (more work there wouldn't reach the main line through it).
 */
export function canKeepWorking(branch, state) {
  if (!branch || !state) return false;
  if (branch === state.defaultBranch) return false;
  if (!(state.branches ?? []).some((b) => b.name === branch)) return false;
  const status = state.jobs?.[branch]?.status;
  if (status === 'running' || status === 'question') return false;
  if (state.prs?.[branch]?.state === 'merged') return false;
  return true;
}
