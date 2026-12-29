// "Go to…" (GoTo.jsx): what a typed text matches among the releases, branches and loaded commits, and where to move
// the picture so a commit is in the middle of what is in sight. Pure, so the server tests check them.

/** How many of each kind the list shows at most (`older`: commits older than the loaded ones, found by message on the server). */
export const GO_TO_LIMITS = { release: 6, branch: 6, commit: 5, subject: 8, older: 6 };

/** Whether `text` could be (the start of) a commit hash: 4 to 40 hex digits. */
export const looksLikeHash = (text) => /^[0-9a-f]{4,40}$/i.test(String(text ?? '').trim());

/** Prefix matches first, then the rest, each keeping its order; null when `text` doesn't contain `q` at all. */
const rank = (text, q) => {
  const at = String(text ?? '').toLowerCase().indexOf(q);
  return at < 0 ? null : at === 0 ? 0 : 1;
};

function ranked(items, q, textOf, limit) {
  return items
    .map((item, i) => ({ item, i, r: rank(textOf(item), q) }))
    .filter((x) => x.r != null)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.item);
}

/**
 * What "Go to…" lists for the typed `query`, in this order: releases (newest first), branches (here, then GitHub's
 * copies that have no branch here), commits whose hash starts with it, then loaded commits whose subject contains it
 * (newest first). Within each kind, names starting with the text come before ones that only contain it. With nothing
 * typed: the newest releases, as making a fix to an earlier release is what it is mostly for.
 * `state`: the page's state ({ releases, branches, remoteBranches, commits, defaultBranch }).
 * Each result: { kind: 'release' | 'branch' | 'commit', key, label, sha, branch?, detail, why } (`why`: 'hash' or
 * 'subject' for commits); `hashLookup` is true when the text looks like a hash no loaded commit starts with, so the
 * server is asked (see /commits/resolve).
 */
export function goToMatches(query, state, limits = GO_TO_LIMITS) {
  const q = String(query ?? '').trim().toLowerCase();
  const commits = state?.commits ?? [];
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const subjectOf = (sha) => bySha.get(sha)?.subject ?? '';
  const releases = (state?.releases ?? []).map((r) => ({
    kind: 'release', key: `release:${r.name}`, label: r.name, sha: r.sha, detail: subjectOf(r.sha),
  }));
  if (!q) return { results: releases.slice(0, limits.release), hashLookup: false };

  const local = new Set((state?.branches ?? []).map((b) => b.name));
  const main = state?.defaultBranch;
  const branchItems = [
    ...(state?.branches ?? []).map((b) => ({ name: b.name, sha: b.sha })).sort((a, b) => (b.name === main) - (a.name === main)),
    ...(state?.remoteBranches ?? []).filter((r) => !local.has(r.branch)).map((r) => ({ name: r.name, sha: r.sha })),
  ].map((b) => ({ kind: 'branch', key: `branch:${b.name}`, label: b.name, branch: b.name, sha: b.sha, detail: subjectOf(b.sha) }));

  const newestFirst = [...commits].reverse();
  const hashHits = looksLikeHash(q) ? newestFirst.filter((c) => c.sha.startsWith(q)).slice(0, limits.commit) : [];
  const shown = new Set(hashHits.map((c) => c.sha));
  const subjectHits = q.length >= 2
    ? ranked(newestFirst.filter((c) => !shown.has(c.sha)), q, (c) => c.subject, limits.subject)
    : [];
  const commitItem = (why) => (c) => ({
    kind: 'commit', key: `${why}:${c.sha}`, label: c.sha.slice(0, 7), sha: c.sha, detail: c.subject ?? '', why,
  });

  return {
    results: [
      ...ranked(releases, q, (r) => r.label, limits.release),
      ...ranked(branchItems, q, (b) => b.label, limits.branch),
      ...hashHits.map(commitItem('hash')),
      ...subjectHits.map(commitItem('subject')),
    ],
    hashLookup: looksLikeHash(q) && hashHits.length === 0,
  };
}

/**
 * The pan and zoom (`{ x, y, k }`, as App.jsx's `view`) that puts the point `at` (picture units, a commit's node) in
 * the middle of `area` (screen pixels { left, top, right, bottom }: the part of the picture not covered by the side
 * panel, the chat or a phone's sheet). The zoom stays as it is unless it is outside [minK, maxK], where names would be
 * too small to read or the picture needlessly big.
 */
export function centerView(at, view, area, { minK = 0.8, maxK = 1.6 } = {}) {
  const k = Math.min(maxK, Math.max(minK, view?.k ?? 1));
  const cx = (area.left + area.right) / 2;
  const cy = (area.top + area.bottom) / 2;
  return { k, x: cx - at.x * k, y: cy - at.y * k };
}

/**
 * The part of the screen a commit jumped to is centred in (see centerView): `size` the picture's { width, height };
 * on a phone, between the top bar and the side panel's sheet (which covers the lower ~78%); elsewhere left of the side
 * panel (when the page is wide enough for it to sit beside the picture) and right of the docked chat (`chatWidth`).
 */
export function jumpArea(size, { phone = false, chatWidth = 0, panelWidth = 380, topBar = 60, sheet = 0.78 } = {}) {
  const { width: W, height: H } = size;
  if (phone) {
    const top = Math.min(topBar + 40, H / 2);
    return { left: 0, right: W, top, bottom: Math.max(top + 60, H * (1 - sheet)) };
  }
  const right = W > 700 ? W - panelWidth - 16 : W;
  return { left: Math.min(chatWidth, right / 2), right, top: topBar, bottom: H };
}

/**
 * How many of the newest commits to draw (`recent`, see layout.js's foldPoint) so that the commit at `index` (of
 * `total`) is drawn, with a couple to spare (the layout may move a squash commit a place or two, see orderForCombined).
 */
export const recentFor = (index, total, recent) => (index < 0 ? recent : Math.max(recent, total - index + 2));
