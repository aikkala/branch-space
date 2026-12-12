// The GitHub issues a task fixes, as the page shows them: on the task in the task list, on its branch, and in what
// the page says after merging. Pure functions (tested in server/taskIssues.test.js).

/**
 * The issues task `task` is linked to ({ number, url, title }, its `issue` and then its `alsoIssues`), with a missing
 * title or web address filled in from `known` (the project's open issues the page has read from GitHub, if any).
 */
export function taskIssues(task, known = []) {
  const list = [task?.issue, ...(task?.alsoIssues ?? [])].filter((i) => Number.isInteger(i?.number) && i.number > 0);
  return withDetails(list.filter((i, n) => list.findIndex((j) => j.number === i.number) === n), known);
}

/**
 * The issues the work on `branch` fixes: those of the task built on it, and of the tasks it was built on top of (as
 * the server works it out for the merge's "Fixes #N" lines, see Tasks.issuesFor), smallest number first.
 */
export function branchIssues(branch, tasks = [], known = []) {
  const found = [];
  const seen = new Set();
  for (let current = branch; current && !seen.has(current); ) {
    seen.add(current);
    const task = (tasks ?? []).find((t) => t.branch === current && t.status !== 'waiting');
    if (!task) break;
    for (const i of taskIssues(task)) if (!found.some((f) => f.number === i.number)) found.push(i);
    current = task.startedFrom;
  }
  return withDetails(found.sort((a, b) => a.number - b.number), known);
}

function withDetails(list, known) {
  return list.map((i) => {
    const k = (known ?? []).find((x) => x?.number === i.number);
    return { number: i.number, url: i.url || k?.url || null, title: i.title || k?.title || null };
  });
}

/** "Fixes issue #20: The start screen is blank" (the title left out when it isn't known). */
export function fixesText(issue) {
  return `Fixes issue #${issue.number}${issue.title ? `: ${issue.title}` : ''}`;
}

/** "issue #3" or "issues #3 and #5" (GitHub issue numbers, for messages). */
export function issueList(numbers = []) {
  const refs = numbers.map((n) => `#${n}`);
  if (refs.length <= 1) return `issue ${refs[0] ?? ''}`.trim();
  return `issues ${refs.slice(0, -1).join(', ')} and ${refs[refs.length - 1]}`;
}

/**
 * What the page says about issues after merging (`res`: what the server's merge answered, see closeIssuesMergedBy
 * in server/project.js; `target`: the branch merged into): { closedNote } to add to the "Merged" message, and
 * further messages [{ text, kind }]. Issues Branch Space couldn't close now close by themselves once `target` is
 * sent to GitHub (the merge's message says "Fixes #N"); only one it couldn't close although GitHub already has the
 * merge is a warning.
 */
export function mergeIssueNotes(res, target) {
  const closed = res?.closedIssues ?? [];
  const onceSent = res?.issuesOnceSent ?? [];
  const failed = (res?.issuesNotClosed ?? []).filter((n) => !onceSent.includes(n));
  const notes = [];
  if (onceSent.length) {
    const fixes = onceSent.length === 1 ? `Fixes issue #${onceSent[0]}` : `Fixes ${issueList(onceSent)}`;
    const closes = onceSent.length === 1 ? 'it closes on GitHub by itself' : 'they close on GitHub by themselves';
    notes.push({ text: `${fixes}: ${closes} once ${target} is sent there.`, kind: 'info' });
  }
  if (failed.length) {
    notes.push({ text: `Couldn't close ${issueList(failed)} on GitHub: ${res?.issueError ?? 'GitHub did not answer'}`, kind: 'warn' });
  }
  return { closedNote: closed.length ? `; ${issueList(closed)} closed on GitHub` : '', notes };
}

/** The issue numbers typed in a box ("20", "#20, 21"), each once, in order; anything that isn't a number is left out. */
export function parseIssueNumbers(text) {
  const found = String(text ?? '').split(/[\s,;]+/).map((w) => Number(w.replace(/^#/, ''))).filter((n) => Number.isInteger(n) && n > 0);
  return found.filter((n, i) => found.indexOf(n) === i);
}

/** The box's text for a task's linked issues: "20, 21" (empty for none). */
export function issuesText(task) {
  return taskIssues(task).map((i) => i.number).join(', ');
}
