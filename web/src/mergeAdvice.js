/**
 * Does this project offer to create PRs? Not the customised copy of Branch Space: there "Suggest this to Branch Space"
 * is the one way to send a change (it goes through the person's own copy on GitHub and is followed until it is
 * accepted or turned down). A PR made there earlier still shows how it is going.
 */
export function offersPr(state) {
  return !state?.customisation?.isCustomisation;
}

/**
 * Should Branch Space speak up before merging `source` into `target` here, on this computer?
 *
 * When a project has a copy on GitHub, changes usually go into the main line there, as PRs. Merging the same
 * branch here as well merges it twice, in two places: the history here then no longer matches GitHub's, and the
 * main line here can't be brought up to date by itself any more. So a merge into the main line is questioned
 * when the project is on GitHub. Merges between other branches (trying two branches together) are left alone.
 *
 * Returns null (just merge), or { kind, pr }:
 * - 'create': no PR yet; suggest making one instead (never where PRs aren't offered, see offersPr).
 * - 'open': a PR for this branch is already waiting on GitHub; suggest accepting it there.
 * - 'accepted': the PR was already accepted on GitHub; the main line here catches up by itself.
 */
export function mergeAdvice({ source, target, state, remoteSource = false, mergeHereOk = false }) {
  if (!state?.repo?.github || mergeHereOk) return null;
  if (target !== state.defaultBranch || source === state.defaultBranch) return null;
  if (remoteSource) return null; // bringing GitHub's own changes in is exactly what should happen here
  if (state.vsDefault?.[source]?.status === 'merged') return null; // nothing would change
  const pr = state.prs?.[source] ?? null;
  if (pr?.state === 'open') return { kind: 'open', pr };
  if (pr?.state === 'merged') return { kind: 'accepted', pr };
  return offersPr(state) ? { kind: 'create', pr: null } : null;
}

// Remembering, per project, that the user wants to merge here without being asked.
const key = (projectId) => `branch-space:merge-here-ok:${projectId}`;

export function mergeHereOk(projectId) {
  try {
    return localStorage.getItem(key(projectId)) === '1';
  } catch {
    return false;
  }
}

export function setMergeHereOk(projectId, ok) {
  try {
    if (ok) localStorage.setItem(key(projectId), '1');
    else localStorage.removeItem(key(projectId));
  } catch {
    /* private mode etc.: just ask again next time */
  }
}
