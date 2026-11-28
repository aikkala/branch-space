// The "New issue" window's choice of where the issue goes (see NewIssue.jsx), kept apart so it can be tested.

/**
 * What the window says before sending, naming the project and its GitHub repository the issue goes to (`target`:
 * { name, github, current }), or asking to choose one when none is chosen yet.
 */
export function newIssueNotice(target) {
  if (!target) return 'Choose above which project’s GitHub page the issue goes on. Nothing is posted until you press “Send to GitHub”.';
  const where = target.current ? `this project’s GitHub page (${target.name}, ${target.github})` : `the GitHub page of ${target.name} (${target.github}), not this project’s`;
  return `Pressing “Send to GitHub” posts this issue on ${where}. If ${target.current ? 'the' : 'that'} project is public, anyone can see it.`;
}

/** How a project is listed in the window's choice. */
export const targetLabel = (t) => `${t.name}${t.current ? ' (this project)' : ''} – ${t.github}`;

const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

/**
 * Which project the window starts with, from `targets` (the open projects on GitHub, this one marked `current`) and
 * Claude's `draft` (which may name another open project: `project` { id, name }, or `wanted`, a name that wasn't open).
 * Resolves to { id, missing }: `id` the project chosen (null: the person has to choose), and `missing` the name of a
 * project the draft was meant for that can't be chosen (not open, or not on GitHub).
 */
export function firstTarget(targets = [], draft = null) {
  const wanted = draft?.project ?? (draft?.wanted ? { name: draft.wanted } : null);
  if (wanted) {
    const found = targets.find((t) => (wanted.id && t.id === wanted.id)) ?? targets.find((t) => same(t.name, wanted.name));
    return found ? { id: found.id, missing: null } : { id: null, missing: wanted.name };
  }
  return { id: targets.find((t) => t.current)?.id ?? null, missing: null };
}
