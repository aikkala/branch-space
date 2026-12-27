// The commit panel's "On these branches" card: which branches to show at once and which to fold behind "Show all".

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Split a commit's branches (from /api/commit, sorted fewest newer commits first) into what the card shows:
 * `mainRow` (the main line, when it has the commit), `shown` (unmerged branches, at most `limit`) and `hidden`
 * (branches already merged into the main line, then unmerged ones past the limit), with `total` and the `title`
 * explaining what "Show all" adds.
 */
export function commitBranchList(branches = [], main = null, { limit = 5 } = {}) {
  const mainRow = branches.find((b) => b.name === main) ?? null;
  const rest = branches.filter((b) => b !== mainRow);
  const unmerged = rest.filter((b) => !b.merged);
  const merged = rest.filter((b) => b.merged);
  const shown = unmerged.slice(0, limit);
  const more = unmerged.slice(limit);
  const hidden = [...merged, ...more];
  const parts = [];
  if (merged.length) parts.push(`${plural(merged.length, 'branch', 'branches')} already merged into ${main}`);
  if (more.length) parts.push(`${more.length} more ${merged.length ? 'unmerged' : more.length === 1 ? 'branch' : 'branches'}`);
  return { mainRow, shown, hidden, total: branches.length, title: parts.join(', ') };
}

/** The card's line when no local branch has the commit; `where` names the remote (GitHub or e.g. origin). */
export function notOnBranchText(remoteBranches = [], where = 'origin') {
  return remoteBranches.length
    ? `Not on any branch here, only on ${where}:`
    : `Not on any branch. No branch here or on ${where} has it, so git may clean it up eventually.`;
}
