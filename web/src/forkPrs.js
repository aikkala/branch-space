// Open PRs on GitHub that come from someone else's copy of the project: their branch isn't in this project, so
// each is drawn as a faint line drifting in from space at the bottom of the picture, to the commit on the main line
// where its work started (the same look as the lines for projects this one uses, see linked.js, but from below).
// The server sends them as `openPrs.forks`: [{ number, title, owner, author, branch, base, sha, from, url }]
// (server/openPrs.js). PRs from the project's own GitHub copy (`openPrs.own`) only get a "PR #N" tag on their line.
// Also the choices about the dashed lines of open PRs: all of them on or off, and single ones hidden one by one.

const SHOW_KEY = 'branch-space:show-fork-prs';
const SHOW_EVENT = 'branch-space-show-fork-prs';

const clip = (text, max) => {
  const s = String(text ?? '').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

/** Whose copy a PR comes from, in plain words: "alice's copy" (or "someone's copy"). */
export function copyName(pr) {
  return pr?.owner ? `${pr.owner}'s copy` : "someone's copy";
}

/** The words for one PR's line: { label, title } (`label` is short; `title` is the longer hover text). */
export function forkPrText(pr, { defaultBranch = 'the main line' } = {}) {
  const label = `${copyName(pr)} · PR #${pr.number}${pr.title ? `: ${clip(pr.title, 48)}` : ''}`;
  const who = pr.author ?? pr.owner ?? 'Someone';
  const title = [
    `${who} suggested this change (PR #${pr.number}${pr.title ? `: ${pr.title}` : ''}) from their own copy of the project on GitHub.`,
    `Its work started from this point on ${defaultBranch}. It isn't one of your branches, so it can't be built on or merged here.`,
    'Click to look at it, or have Claude review it.',
  ].join('\n');
  return { label, title };
}

/**
 * Where each PR's line touches the picture, in the picture's own coordinates: the commit where its work started
 * (`from`), or, when that commit isn't drawn (older history folded away), the oldest commit drawn on the main line.
 * `nodes`: the layout's Map sha -> { x, y, branch }. Returns [{ pr, at, slot }] (`slot`: its place among the PRs
 * touching the same commit, so their lines don't overlap); PRs with nowhere to go are left out.
 */
export function forkPrLines(forks = [], nodes = new Map(), defaultBranch = null) {
  let oldest = null;
  for (const n of nodes.values()) {
    if (n.branch === defaultBranch && !n.remote && (!oldest || n.x < oldest.x)) oldest = n;
  }
  const used = new Map();
  const out = [];
  for (const pr of forks ?? []) {
    const node = (pr.from && nodes.get(pr.from)) || oldest;
    if (!node) continue;
    const key = `${node.x},${node.y}`;
    const slot = used.get(key) ?? 0;
    used.set(key, slot + 1);
    out.push({ pr, at: { x: node.x, y: node.y }, slot });
  }
  return out;
}

/** The point just under a commit where the `slot`-th line touches it (screen coordinates). */
export function forkTouch(at, slot = 0) {
  return { x: at.x, y: at.y + 10 + slot * 7 };
}

/**
 * Where the `index`-th line comes from: below the bottom edge of the picture (`height`), a little to the right of
 * where it touches, spread out sideways so the lines don't overlap.
 */
export function forkOrigin(touch, index = 0, height = 800) {
  return { x: touch.x + 180 + index * 120, y: height + 20 };
}

/**
 * The shape of one line: from `origin` (deep space, below) curving up to `touch`, where it ends.
 * Returns { d, label } (`label`: a point low on the curve for its words, kept above the bottom edge `height`).
 */
export function forkGeometry(origin, touch, height = 800) {
  const c1 = { x: origin.x + 10, y: Math.min(origin.y - 40, touch.y + 140) };
  const c2 = { x: touch.x + 90, y: touch.y };
  const d = `M${origin.x},${origin.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${touch.x},${touch.y}`;
  const t = 0.35;
  const u = 1 - t;
  const point = {
    x: u * u * u * origin.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * touch.x,
    y: u * u * u * origin.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * touch.y,
  };
  return { d, label: { x: point.x, y: Math.min(point.y, height - 14) } };
}

/**
 * The open PR number for a line in the picture (a branch here, or `origin/<name>`), or null. PRs from the
 * project's own GitHub copy (`openPrs.own`) and PRs made in this app (`prs`) count.
 */
export function prTagFor(name, { openPrs, prs, remote = 'origin' } = {}) {
  if (!name) return null;
  const branch = name.startsWith(`${remote}/`) ? name.slice(remote.length + 1) : name;
  const own = prs?.[branch];
  if (own?.state === 'open' && own.number != null) return own.number;
  return (openPrs?.own ?? []).find((p) => p.branch === branch)?.number ?? null;
}

/** Whether other people's PR lines are shown (on unless turned off in Settings; kept in this browser). */
export function loadShowForkPrs() {
  try {
    return globalThis.localStorage?.getItem(SHOW_KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveShowForkPrs(on) {
  try {
    globalThis.localStorage?.setItem(SHOW_KEY, on ? '1' : '0');
  } catch {
    /* private mode etc.: only this page */
  }
  globalThis.window?.dispatchEvent(new CustomEvent(SHOW_EVENT, { detail: !!on }));
}

export { SHOW_EVENT as SHOW_FORK_PRS_EVENT };

const SHOW_PR_LINES_KEY = 'branch-space:show-pr-lines';
const SHOW_PR_LINES_EVENT = 'branch-space-show-pr-lines';

/** Whether the dashed lines for open PRs (branch → where it is proposed to go) are drawn (on unless turned off; kept in this browser). */
export function loadShowPrLines() {
  try {
    return globalThis.localStorage?.getItem(SHOW_PR_LINES_KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveShowPrLines(on) {
  try {
    globalThis.localStorage?.setItem(SHOW_PR_LINES_KEY, on ? '1' : '0');
  } catch {
    /* private mode etc.: only this page */
  }
  globalThis.window?.dispatchEvent(new CustomEvent(SHOW_PR_LINES_EVENT, { detail: !!on }));
}

export { SHOW_PR_LINES_EVENT };

// Single PR lines hidden one by one (clicking a dashed line, then "Hide this line"), kept in this browser per project.
const HIDDEN_PR_LINES_EVENT = 'branch-space-hidden-pr-lines';
const hiddenKey = (projectId) => `branch-space:hidden-pr-lines:${projectId ?? ''}`;

/**
 * What a hidden PR line is remembered by: its PR number (`#12`), so a new PR later made from the same branch is drawn
 * again; a PR without a number yet by its branch and where it goes (`feature→main`).
 */
export function prLineKey(link) {
  if (!link) return null;
  return link.number != null ? `#${link.number}` : `${link.branch}→${link.base}`;
}

/** The PR lines hidden one by one in a project (a list of prLineKey keys). */
export function loadHiddenPrLines(projectId) {
  try {
    const list = JSON.parse(globalThis.localStorage?.getItem(hiddenKey(projectId)) ?? '[]');
    return Array.isArray(list) ? list.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

export function saveHiddenPrLines(projectId, keys) {
  const list = [...new Set(keys ?? [])];
  try {
    if (list.length) globalThis.localStorage?.setItem(hiddenKey(projectId), JSON.stringify(list));
    else globalThis.localStorage?.removeItem(hiddenKey(projectId));
  } catch {
    /* private mode etc.: only this page */
  }
  globalThis.window?.dispatchEvent(new CustomEvent(HIDDEN_PR_LINES_EVENT, { detail: { projectId, keys: list } }));
  return list;
}

/** Hide (`hidden` true) or show again one PR line in a project. Returns the new list. */
export function setPrLineHidden(projectId, link, hidden) {
  const key = typeof link === 'string' ? link : prLineKey(link);
  const now = loadHiddenPrLines(projectId).filter((k) => k !== key);
  return saveHiddenPrLines(projectId, hidden && key ? [...now, key] : now);
}

/** The PR lines to draw: all of them but those hidden one by one (`hidden`: a list or Set of prLineKey keys). */
export function visiblePrLinks(links = [], hidden = []) {
  const set = hidden instanceof Set ? hidden : new Set(hidden ?? []);
  if (!set.size) return links;
  return links.filter((l) => !set.has(prLineKey(l)));
}

export { HIDDEN_PR_LINES_EVENT };
