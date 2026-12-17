// The order of the parts of a branch's panel (SidePanel in SidePanel.jsx), top to bottom.
//
// A branch Claude worked on reads as a story: what needs the person now, what was asked and what Claude did, checking
// the work, sending it in, building more on it, then the details and "Remove branch…" at the bottom, with only the
// quiet, folded "Where the time went" below it. The main line
// and branches without a Claude task have nothing to tell for the first parts, so "＋ New branch from here" stays first
// (and primary) right under the name, followed by the main line's own pieces (its copy on GitHub, releases, a fix
// branch's steps) and then the rest in the same order. A branch with an open PR has its PR, and how it stands on GitHub,
// high up: right under what needs the person now (or under "New branch from here").

/**
 * The panel's parts, top to bottom:
 * - `header`: the branch's name and its status (kept in view while the panel scrolls), and the "newer copy on GitHub" notice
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
 */
export function branchPanelOrder({ task = false, openPr = false } = {}) {
  const pr = openPr ? ['pr'] : [];
  return task
    ? ['header', 'now', ...pr, 'task', 'check', 'mainLine', 'sendIn', 'buildMore', 'details', 'remove', 'time']
    : ['header', 'newBranch', ...pr, 'mainLine', 'check', 'sendIn', 'buildMore', 'details', 'remove'];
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
