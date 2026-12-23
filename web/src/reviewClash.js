/**
 * Whether a PR being reviewed clashes with the branch it should go into, and what the review view's clash box says.
 * Pure, so it can be tested without a browser.
 */

/** The open PR `number` is followed on this branch here (made here, or taken in to fix a clash), or null. */
export function prBranchHere(prs, branches, number) {
  const names = new Set((branches ?? []).map((b) => b.name));
  for (const [branch, pr] of Object.entries(prs ?? {})) {
    if (pr?.number === number && pr.state === 'open' && names.has(branch)) return branch;
  }
  return null;
}

/** Nothing can be sent to this PR from here: it is from someone else's copy, or GitHub refused the last try. */
export function cantSendTo(pr) {
  return !!pr && (!!pr.fromFork || !pr.remote || !!pr.sendError);
}

/**
 * What to show about a PR's clash, or null when there is nothing to say (no clash, or the PR isn't open).
 * - `pr`: the PR as the review view has it ({ state, base, mergeable, headSha, fromFork }).
 * - `check`: the server's look at the PR's code (GET /prs/:number/clash: { status, files, against, unrelated }).
 * - `here`: the branch here the PR is followed on, if any: { branch, record (its PR record), vsBase
 *   (state.prVsBase[branch]), head (its newest commit), running (Claude works on it), job (the latest job there) }.
 * - `lineClash`: the PR's dashed line in the picture is drawn as clashing.
 * Resolves to { kind, files, against, branch, unrelated, fromFork }, where kind is
 * 'clash' (it can't go in as it is), 'working' (Claude is sorting it out on `branch`) or
 * 'fixed' (sorted out on `branch` here, but not sent to the PR yet).
 */
export function reviewClash({ pr, check, here, lineClash = false } = {}) {
  if (pr?.state && pr.state !== 'open') return null;
  const fromFork = !!(pr?.fromFork || here?.record?.fromFork);
  const base = pr?.base ?? here?.record?.base ?? null;
  const githubSays = pr?.mergeable === 'CONFLICTING';
  const checkSays = check?.status === 'conflict';
  const files = (here?.vsBase?.status === 'conflict' ? here.vsBase.files : null) ?? check?.files ?? [];
  const against = here?.vsBase?.against ?? check?.against ?? base;
  const out = { files: files ?? [], against, branch: here?.branch ?? null, unrelated: !!check?.unrelated, fromFork };

  if (here?.branch) {
    // Claude fixing the findings of its review there is not sorting out the clash (see reviewFix.js).
    if (here.running) return here.job?.purpose === 'review-fix' ? null : { ...out, kind: 'working' };
    if (here.vsBase?.status === 'conflict') return { ...out, kind: 'clash' };
    // The branch here no longer clashes but has changes GitHub doesn't have yet: the fix waits to be sent.
    const unsent = here.head && here.record?.headSha && here.head !== here.record.headSha;
    if (here.vsBase && unsent && (githubSays || checkSays || lineClash)) return { ...out, files: check?.files ?? [], kind: 'fixed' };
    if (here.vsBase) return null; // the app's own check of the branch here is the newest word
  }
  return githubSays || checkSays || lineClash ? { ...out, kind: 'clash' } : null;
}

/**
 * Why "Accept" is off while the clash box says the PR can't go in as it is, or null when it may be pressed. `clash` is
 * what reviewClash() gave (null when the PR fits).
 */
export function acceptHold(clash) {
  if (!clash) return null;
  if (clash.kind === 'working') return 'Claude is sorting out the clash; Accept is off until it is done and sent.';
  if (clash.kind === 'fixed') return 'The clash is only sorted out here, not on GitHub yet. Send the newest changes first, then accept.';
  if (clash.unrelated) return "This PR and the branch it goes into have no history in common, so GitHub can't put them together.";
  return "This PR can't be accepted as it is: it clashes with where it goes in. Sort out the clash first (see the box at the top).";
}
