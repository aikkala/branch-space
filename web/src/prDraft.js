// The first draft of a PR's title and description in "Create a PR" (Dialogs.jsx), made on the page from Claude's task
// on the branch, shown while Claude writes a better one from the changes (or in its place when that fails).

/** A first guess at a PR's title: the first line of Claude's task, or the branch name in words. */
export function prTitle(branch, job) {
  const line = job?.kind !== 'resolve' && job?.prompt?.split('\n').find((l) => l.trim())?.trim();
  if (line) return line.length > 72 ? `${line.slice(0, 71).trimEnd()}…` : line;
  const words = branch.replace(/^(feature|fix|resolve)\//, '').replace(/[-_/]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A first guess at a PR's description: what Claude was asked to do and what it said it did. `issues`: the GitHub
 * issues the branch's work resolves, each on its own "Closes #N" line so GitHub closes them when the PR is accepted
 * (the server adds any that are missing, too).
 */
export function prBody(job, issues = []) {
  const parts = [];
  if (job?.prompt) parts.push(`## What was asked\n\n${job.prompt.trim()}`);
  if (job?.summary) parts.push(`## What changed\n\n${job.summary.trim()}`);
  parts.push('_Made with Branch Space._');
  if (issues.length) parts.push(issues.map((n) => `Closes #${n}`).join('\n'));
  return parts.join('\n\n');
}

/** Whether the first draft has something from Claude's task in it (prBody's "What was asked" or "What changed"). */
export const draftFromTask = (job) => !!(job?.prompt?.trim() || job?.summary?.trim());

/**
 * What the dialog says when Claude couldn't write the text (`error`): that the draft below comes from Claude's task
 * (`fromTask`), or, for a branch without one (made by hand, say), that the title is the branch's name and the
 * description is for the person to write, as there is nothing to draft it from.
 */
export function draftFailedWords(error, fromTask) {
  const why = `Claude couldn't write the text (${error}).`;
  return fromTask
    ? `${why} Below is a first draft made from Claude's task instead.`
    : `${why} This branch has no task of Claude's to draft from, so the title comes from the branch's name: describe the change yourself.`;
}
