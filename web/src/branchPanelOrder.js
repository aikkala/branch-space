// The order of the parts of a branch's panel (SidePanel in SidePanel.jsx), top to bottom.
//
// A branch Claude worked on reads as a story: what needs the person now, what was asked and what Claude did, checking
// the work, sending it in, building more on it, then the details and "Remove branch…" at the bottom, with only the
// quiet, folded "Where the time went" below it. The main line
// and branches without a Claude task have nothing to tell for the first parts, so "＋ New branch from here" stays first
// (and primary) right under the name, followed by the main line's own pieces (its copy on GitHub, releases, a fix
// branch's steps) and then the rest in the same order. A branch with an open PR has its PR, and how it stands on GitHub,
// high up: right under what needs the person now (or under "New branch from here").
//
// While Claude works on the branch (its job's status is "running"), most of that can't be used yet: the panel then has
// a "working" layout of the same parts, with only what the person can follow or do now (progress and Stop, the task,
// the chat, removing the branch) and one quiet line naming what comes once Claude finishes.

/**
 * The panel's parts, top to bottom:
 * - `header`: the branch's name and its status (kept in view while the panel scrolls)
 * - `remoteCopy`: the "newer copy on GitHub" notice, or GitHub's changes to bring in (their buttons wait for Claude)
 * - `newBranch`: "＋ New branch from here" as the primary button (only without a Claude task)
 * - `now`: what needs the person or is happening now: Claude's question, its progress and Stop, then Claude's steps
 *   while it works (see claudeStepsPart), the "unfinished" note
 * - `pr`: its open PR and how it stands on GitHub (only with `openPr`; otherwise the PR part stays in `sendIn`)
 * - `task`: what was asked and what Claude did
 * - `check`: Try it, Review, and the chat about the work
 * - `mainLine`: the main line's copy on GitHub and releases, and a fix branch's steps
 * - `sendIn`: the PR and "Into main"
 * - `buildMore`: a new branch from here (an ordinary button when there is a task), more work, suggesting, Code Space
 * - `details`: Claude's steps once it has finished (or stopped, or waits for an answer), kept outputs, what the branch was
 *   made for, what it uses, recent changes, and the choice of drawing its PR's dashed line in the picture
 * - `remove`: "Remove branch…"
 * - `time`: where the time went while Claude built it, folded (only with a task)
 * Only in the working layout:
 * - `chat`: the chat about the work, which a separate read-only Claude answers while the build goes on
 * - `afterWork`: one quiet line naming what opens up once Claude finishes (Try it, Review, merge or PR, …)
 *
 * `working`: Claude's job on the branch is running (see isWorking); only with a task. Then the panel shows just the
 * header, what is happening now, its open PR (if any, without actions that would clash with the run), the task, the
 * chat, the "once Claude finishes" line and "Remove branch…" (whose window says it stops Claude first).
 */
export function branchPanelOrder({ task = false, openPr = false, working = false } = {}) {
  const pr = openPr ? ['pr'] : [];
  if (task && working) return ['header', 'now', ...pr, 'task', 'chat', 'afterWork', 'remove'];
  return task
    ? ['header', 'remoteCopy', 'now', ...pr, 'task', 'check', 'mainLine', 'sendIn', 'buildMore', 'details', 'remove', 'time']
    : ['header', 'remoteCopy', 'newBranch', ...pr, 'mainLine', 'check', 'sendIn', 'buildMore', 'details', 'remove'];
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
 * up out of sight (as while following Claude's steps, which then move down to the details), it comes back right under
 * the header.
 */
export function anchoredScroll({ scrollTop, nowBefore, nowAt, headHeight = 0 }) {
  if (scrollTop <= 0) return 0;
  return Math.max(0, nowAt - Math.max(nowBefore, headHeight));
}

/** The quiet line the working layout shows instead of what waits for Claude to finish (`isDefault`: the main line, `codeSpace`: Code Space is offered). */
export function afterWorkLine({ isDefault = false, codeSpace = true } = {}) {
  const next = isDefault ? ['Try it'] : ['Try it', 'Review', 'merge or PR'];
  next.push('new branch from here');
  if (codeSpace) next.push('Code Space');
  return `Once Claude finishes: ${next.join(', ')}.`;
}

/**
 * Which part of the panel shows "Claude's steps": `now`, right under its progress and Stop, while Claude works on the
 * branch, so what it does is in sight; `details` otherwise (finished, stopped, waiting for an answer, or no task), so
 * the summary and what to do next come first. It shows in only one of them.
 */
export function claudeStepsPart(job) {
  return job?.status === 'running' ? 'now' : 'details';
}

/** About how many lines of the task's text show before "Show all". */
export const TASK_TEXT_LINES = 4;
