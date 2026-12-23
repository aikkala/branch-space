// Open PRs on GitHub that come from someone else's copy of the project: their branch isn't in this project, so each
// is drawn like a branch of its own on a row below the others (see placeForkRows in layout.js): out of the commit on
// the main line where its work started, faint at first and coming in from space, solid toward its hollow end-dot, with
// its label there and a small "from someone's copy" tag, and its dashed PR line on to where it would go in.
// The server sends them as `openPrs.forks`: [{ number, title, owner, author, branch, base, sha, from, headTime, url }]
// (server/openPrs.js). PRs from the project's own GitHub copy (`openPrs.own`) are drawn on their own branch's line.
// Also the choices about the dashed lines of open PRs: all of them on or off, and single ones hidden one by one.

import { textWidth } from './layout.js';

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

/** The small tag beside the label of a PR's row from someone else's copy. */
export const FORK_TAG = "from someone's copy";

/**
 * How many characters of a PR's title its row's label shows, so the label fits the screen: few on a phone, where the
 * picture is narrow, more on a computer. The whole title is always in the hover text.
 */
export const forkTitleMax = (phone = false) => (phone ? 20 : 56);

/**
 * The words for one PR's row: { label, title, tag }. `label` ("ada's copy · Greet people in more languages") goes at
 * the row's end-dot, its title shortened to `maxTitle` characters; the PR number is on the row's dashed line instead,
 * so it is shown once. `title` is the hover text, with the whole title; `tag` the small "from someone's copy".
 */
export function forkPrText(pr, { defaultBranch = 'the main line', maxTitle = forkTitleMax(false) } = {}) {
  const label = `${copyName(pr)}${pr.title ? ` · ${clip(pr.title, maxTitle)}` : ` · PR #${pr.number}`}`;
  const who = pr.author ?? pr.owner ?? 'Someone';
  const title = [
    `${who} suggested this change (PR #${pr.number}${pr.title ? `: ${pr.title}` : ''}) from their own copy of the project on GitHub.`,
    `Its work started from where its line leaves ${defaultBranch}. It isn't one of your branches, so it can't be built on or merged here.`,
    'Click to look at it, or have Claude review it.',
  ].join('\n');
  return { label, title, tag: FORK_TAG };
}

/** Font sizes of a fork row's label and tag (px), as styles.css draws them. */
const LABEL_SIZE = 13.5;
const TAG_SIZE = 10.5;

/**
 * About how wide a fork row's label is on screen (px): the wider of its label and the tag under it. A title is mostly
 * narrow lower-case letters and spaces, so it is counted narrower than branch names (textWidth errs wide for those),
 * keeping the row's dashed PR line, which turns only after the label, from reaching needlessly far right.
 */
export function forkLabelWidth(pr, opts = {}) {
  const { label } = forkPrText(pr, opts);
  return Math.max(label.length * LABEL_SIZE * 0.58, forkTagWidth());
}

/** How wide the "from someone's copy" tag's pill is (px). */
export const forkTagWidth = () => textWidth(FORK_TAG, TAG_SIZE) + 10;

/**
 * The PRs from someone else's copy that get a row in the picture: none when either "Show changes suggested from other
 * people's copies" or "Show lines for open PRs" is off (hiding all PR lines hides these rows too, as they are PRs),
 * and not those whose line was hidden one by one (`hidden`: prLineKey keys, a list or Set).
 */
export function shownForkPrs(forks = [], { showForkPrs = true, showPrLines = true, hidden = [] } = {}) {
  if (!showForkPrs || !showPrLines) return [];
  const set = hidden instanceof Set ? hidden : new Set(hidden ?? []);
  return (forks ?? []).filter((pr) => pr && Number.isInteger(pr.number) && !set.has(`#${pr.number}`));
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
