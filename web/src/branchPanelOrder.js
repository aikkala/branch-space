// The order of the parts of a branch's panel (SidePanel in SidePanel.jsx), top to bottom.
//
// A branch Claude worked on reads as a story: what needs the person now, what was asked and what Claude did (its
// summary right under the task, then its log and "Where the time went", both folded), checking the work (the
// commits since the main line with a way to the diff, then Try it, Review and the chat, then Code Space), sending it
// in (left out once everything on it is in the main line already), building more, removing it as the last of those
// actions, and then only what is there to look at: the details and the picture's own controls. Each section is a card
// (a faint background, a small heading and its buttons side by side where they fit). The main line and branches
// without a Claude task have nothing to tell for the first parts, so they start with the main line's own pieces (its
// copy on GitHub, releases, a fix branch's steps) and checking the work; the main line keeps its recent commits as a
// card of their own ("Try it" is only about trying it there). "＋ New branch from here" is in "Build more" on every
// kind of branch (on the main line, whose panel is long, right under the header). A branch with an open PR has its PR card, and how it stands on GitHub,
// high up: right under what needs the person now.
//
// While Claude works on the branch (its job's status is "running"), most of that can't be used yet: the panel then has
// a "working" layout of the same parts, with only what the person can follow or do now: the card with Claude's task (as
// one line that unfolds), its plan's progress, its activity line (which opens Claude's log under it), the task's details
// as a small line, and last the chat about the work beside Stop; and removing the branch.

/**
 * The panel's parts, top to bottom:
 * - `header`: the branch's name and its status (kept in view while the panel scrolls; the one place that says
 *   "Claude is working")
 * - `remoteCopy`: the "newer copy on GitHub" notice, or GitHub's changes to bring in (their buttons wait for Claude)
 * - `now`: what needs the person or is happening now: Claude's question; while it works, the card with Claude's task as
 *   one line, its plan's progress ("3 of 7 steps done"), its activity line, which opens and folds Claude's log right
 *   under it (folded at first, see claudeLogPart), the task's details as a small muted line ("from main · 12 min ·
 *   model", with the issues it fixes and what other projects its commands used), and last "Chat about this work" beside
 *   Stop; the "unfinished" note
 * - `pr`: its open PR's card, how it stands on GitHub, with merging here as a second way in (only with `openPr`)
 * - `task`: what was asked and what Claude did (its summary right under the task), then Claude's log under it, folded
 *   (see claudeLogPart), the task's details line and "Where the time went" right under it, folded; only once Claude
 *   is not running (finished, stopped, waiting for an answer)
 * - `changes`: only on the main line (`main`): its recent commits, with Code Space
 * - `check`: "Check the work": the commits since the main line (the first COMMITS_SHOWN, the rest folded) with "See the
 *   diff" (the review view at its line-by-line step), then Try it, Review and the chat side by side, then "View in Code
 *   Space"; on the main line only "Try it"
 * - `mainLine`: the main line's copy on GitHub and releases, and a fix branch's steps
 * - `sendIn`: the "Into main" card: creating a PR and merging here side by side, clashes, sending the branch to GitHub;
 *   left out when everything on the branch is in the main line already and it has no open PR (`inMain`, see
 *   alreadyInMain)
 * - `buildMore`: "＋ New branch from here" and "New task on this branch" side by side, suggesting it
 * - `remove`: "Remove branch…", the last of the actions, before anything that is only there to look at
 * - `details`: on a branch without a Claude task, what runs on it from a chat or the Console; the branch's own packages,
 *   the untracked files from Claude's copy, what the branch was made for, what it uses
 * - `picture`: how the picture draws the branch's PR (hide its dashed line, or all PR lines)
 *
 * `working`: Claude's job on the branch is running (see isWorking); only with a task. Then the panel shows just the
 * header, what is happening now (with the task, its details and the chat), its open PR (if any, without actions that
 * would clash with the run) and "Remove branch…" (whose window says it stops Claude first).
 */
export function branchPanelOrder({ task = false, openPr = false, working = false, inMain = false, main = false } = {}) {
  const pr = openPr ? ['pr'] : [];
  if (task && working) return ['header', 'now', ...pr, 'remove'];
  const changes = main ? ['changes'] : [];
  const sendIn = inMain && !openPr ? [] : ['sendIn'];
  // The main line's panel is long (its releases, recent commits), so on a small phone "Build more" would sit below the
  // fold: there it comes first, right under the header.
  if (main) {
    return task
      ? ['header', 'remoteCopy', 'now', ...pr, 'buildMore', 'task', 'changes', 'check', 'mainLine', ...sendIn, 'remove', 'details', 'picture']
      : ['header', 'remoteCopy', ...pr, 'buildMore', 'mainLine', 'changes', 'check', ...sendIn, 'remove', 'details', 'picture'];
  }
  return task
    ? ['header', 'remoteCopy', 'now', ...pr, 'task', ...changes, 'check', 'mainLine', ...sendIn, 'buildMore', 'remove', 'details', 'picture']
    : ['header', 'remoteCopy', ...pr, 'mainLine', ...changes, 'check', ...sendIn, 'buildMore', 'remove', 'details', 'picture'];
}

/**
 * Whether everything on the branch is in the main line already, so the panel has no "Into main" card: compared with the
 * main line itself (`vs`, the branch's entry in `state.vsDefault`: nothing on the branch newer than main, or its work
 * went in as one squash commit), not "merged into some branch" as the picture's grey dot means. Not with an open PR
 * (`openPr`), whose state is still worth seeing. Once the branch has commits after the merge, it isn't.
 */
export function alreadyInMain({ vs, openPr = false } = {}) {
  return vs?.status === 'merged' && !openPr;
}

/** How many of the branch's commits "Check the work" shows before the rest are folded away. */
export const COMMITS_SHOWN = 5;

/** The branch's commits split into the ones shown at first and the folded rest (`shown`: COMMITS_SHOWN); never folds just one. */
export function foldCommits(commits = [], shown = COMMITS_SHOWN) {
  const list = commits ?? [];
  return list.length > shown + 1 ? { first: list.slice(0, shown), rest: list.slice(shown) } : { first: list, rest: [] };
}

/** Whether the branch panel uses its working layout: only while Claude's job on the branch is running (not while it waits for an answer, or once it has stopped, failed or finished). */
export function isWorking(job) {
  return job?.status === 'running';
}

/**
 * Where the panel's scroll goes when it switches between the working and the full layout, so the person stays at the
 * branch's header and what is happening now instead of being thrown elsewhere. `scrollTop`: the scroll before the
 * switch; `nowBefore`: the top of the `now` part in the panel's view before it (px below the view's top); `nowAt`: where
 * the `now` part starts in the panel's content after it; `headHeight`: the height of the header kept in view at the top.
 * At the very top it stays there. Otherwise the `now` part keeps its place in the view, or, when it had been scrolled
 * up out of sight (as while following Claude's log, which then moves under Claude's summary, folded), it comes back
 * right under the header.
 */
export function anchoredScroll({ scrollTop, nowBefore, nowAt, headHeight = 0 }) {
  if (scrollTop <= 0) return 0;
  return Math.max(0, nowAt - Math.max(nowBefore, headHeight));
}

/**
 * Which part of the panel shows "Claude's log" (the commands Claude ran and the files it read and changed): `now`, in
 * the card with Claude's task, while Claude works on the branch, under its activity line (the log's newest entry), which
 * opens and folds it; `task`, folded, right under Claude's summary of the work once it is not running (finished,
 * stopped, failed, waiting for an answer), so the summary and what to do next come first and the log stays beside the
 * summary it belongs to; `details` without a task of Claude's (only what runs there from a chat or the Console). It
 * shows in only one of them.
 */
export function claudeLogPart(job) {
  if (!job) return 'details';
  return job.status === 'running' ? 'now' : 'task';
}

/** About how many lines of the task's text show before "Show all". */
export const TASK_TEXT_LINES = 4;
