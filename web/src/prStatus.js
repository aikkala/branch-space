// How a branch's open PR stands on GitHub, for the "Proposed change" part of the branch panel: the one thing it waits
// for, its checks and whether it clashes, as the GitHub window's list shows them (GithubPanel.jsx; the PR as shaped by
// shapePr in server/github.js). It is about the PR on GitHub, so it is said apart from the branch's own status here
// ("Merges cleanly into main", which compares the branch with the main line in this copy).

/** The one thing a PR waits for (`stage` from server/github.js prStage), in the GitHub list's words. */
export const PR_STAGE_WORDS = {
  ready: 'Approved, ready to accept',
  review: 'Waiting for review',
  changes: 'Changes asked for',
  failing: 'Checks failed',
  conflict: 'Clashes',
  draft: 'Draft',
};

const CHECK_WORDS = { passing: 'checks passed', pending: 'checks running', failing: 'checks failed' };

/**
 * What GitHub says about the PR: `{ stage, label, parts: [{ key, text, tone }] }`, or null when GitHub's list hasn't
 * been read (or doesn't have it). `stage` names the dot's colour (`stage-pr-<stage>`); `parts` follow the stage:
 * its checks, and whether it clashes with `base`, each said once (not again when it is the stage itself). `tone` is
 * 'good', 'bad' or 'wait'. `cleanHere`: the branch panel's header already says the branch merges cleanly into the main
 * line, so "no clashes" is left out (a clash on GitHub is still said, as it is news).
 */
export function prStatus(githubPr, base = 'main', { cleanHere = false } = {}) {
  if (!githubPr || !githubPr.stage) return null;
  const stage = githubPr.stage;
  const into = base || githubPr.base || 'main';
  const parts = [];
  if (githubPr.checks && !(stage === 'failing' && githubPr.checks === 'failing')) {
    parts.push({ key: 'checks', text: CHECK_WORDS[githubPr.checks] ?? githubPr.checks, tone: githubPr.checks === 'passing' ? 'good' : githubPr.checks === 'failing' ? 'bad' : 'wait' });
  }
  const mergeable = githubPr.mergeable ? String(githubPr.mergeable).toUpperCase() : null;
  if (mergeable === 'CONFLICTING' && stage !== 'conflict') parts.push({ key: 'clash', text: `clashes with ${into}`, tone: 'bad' });
  if (mergeable === 'MERGEABLE' && !cleanHere) parts.push({ key: 'clash', text: `no clashes with ${into}`, tone: 'good' });
  if (mergeable === 'UNKNOWN') parts.push({ key: 'clash', text: 'clashes not checked yet', tone: 'wait' });
  const label = stage === 'conflict' ? `Clashes with ${into}` : PR_STAGE_WORDS[stage] ?? stage;
  return { stage, label, parts };
}

/** GitHub's list entry for this branch's PR, found by its number (a branch name may be shared with someone else's copy). */
export function githubPrFor(record, githubPrs) {
  if (!record?.number || record.state !== 'open' || !Array.isArray(githubPrs)) return null;
  return githubPrs.find((p) => p.number === record.number) ?? null;
}
