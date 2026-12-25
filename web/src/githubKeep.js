// What the page keeps of GitHub's overview (open PRs and issues) when a refresh fails: the last list GitHub really
// gave stays in use, so open PRs' lines don't vanish over a network blip, a rate limit, `gh` timing out or the server
// restarting. A PR drops out only when GitHub answers without it. Pure, so it can be tested with Node's runner.

/**
 * The overview to keep after an answer `next` ({ github, prs, issues, fetchedAt, goodAt?, failedAt?, error? }) when
 * `prev` was kept before. An answer without an error is taken as it is. A failed one keeps the server's lists when the
 * server still had good ones (`goodAt`), else the page's own last good lists for the same repository, with their
 * `goodAt`; with neither, `goodAt` is null and the lists aren't known (see knownGithubPrs).
 */
export function keepGoodOverview(prev, next) {
  if (!next) return prev ?? null;
  if (!next.error) return { ...next, goodAt: next.goodAt ?? next.fetchedAt ?? null };
  const failedAt = next.failedAt ?? next.fetchedAt ?? null;
  if (next.goodAt != null) return { ...next, failedAt };
  const same = prev && prev.goodAt != null && (next.github == null || prev.github === next.github);
  if (!same) return { ...next, goodAt: null, failedAt };
  return { ...next, github: next.github ?? prev.github, prs: prev.prs, issues: prev.issues, goodAt: prev.goodAt, failedAt };
}

/** The overview to keep when the page couldn't reach the server at all at `at` (error message `error`). */
export function failedOverview(prev, error, at) {
  return keepGoodOverview(prev, { github: prev?.github ?? null, prs: [], issues: [], fetchedAt: at, failedAt: at, error });
}

/**
 * The open PRs GitHub last said there are, or null while that isn't known (it never answered yet). Places that act on
 * a PR being gone (forgetting hidden lines, say) must skip null, not take it as "no PRs".
 */
export function knownGithubPrs(data) {
  if (!data) return null;
  if (data.error && data.goodAt == null) return null;
  return data.prs ?? [];
}

const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dayAndClock = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * A short hover note when what is shown of GitHub is older than the last try because that try failed: "GitHub didn't
 * answer at 14:05; showing what it said at 13:51." '' when the shown list is fresh or there is none.
 * `fmt(time, sameDay)` writes a time (by default the clock time, with the date when the two aren't on the same day).
 */
export function githubStaleNote(data, fmt = null) {
  if (!data?.error || data.goodAt == null) return '';
  const failedAt = data.failedAt ?? data.fetchedAt;
  if (failedAt == null) return '';
  const sameDay = new Date(failedAt).toDateString() === new Date(data.goodAt).toDateString();
  const write = fmt ?? ((t, same) => (same ? clock(t) : dayAndClock(t)));
  return `GitHub didn't answer at ${write(failedAt, sameDay)}; showing what it said at ${write(data.goodAt, sameDay)}.`;
}
