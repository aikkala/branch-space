/**
 * How a finished branch joins the main line (see server/squash.js): 'merge' keeps all of its commits (a merge commit),
 * 'squash' squashes them into one commit. The project's usual way is set in Settings → Project; each merge into the main line (and each
 * PR accepted into it) can switch to the other way just for itself. Autopilot rounds always join with a normal merge,
 * so they get no choice.
 */

export const JOIN_WORDS = {
  merge: {
    name: 'Keep all commits',
    short: 'merge commit',
    hint: 'Every commit the branch made stays in the history, joined to the main line by a merge commit (as git usually does).',
  },
  squash: {
    name: 'Squash into one commit',
    short: 'squash',
    hint: "The branch's commits are squashed into one new commit on the main line, with one summary of what the branch did. The picture marks that commit with the branch's name.",
  },
};

export const normalJoin = (method) => (method === 'squash' ? 'squash' : 'merge');
export const otherJoin = (method) => (normalJoin(method) === 'squash' ? 'merge' : 'squash');

/** The autopilot rounds, from the task list. Keep in step with roundBranches in server/squash.js. */
export function roundBranches(tasksView) {
  const out = new Set();
  if (tasksView?.autopilot?.gatherBranch) out.add(tasksView.autopilot.gatherBranch);
  for (const t of tasksView?.tasks ?? []) if (t.gatherInto) out.add(t.gatherInto);
  return out;
}

/**
 * The way `source` would join `target` when the person can choose it (the project's setting, to start with), or null
 * when there is no choice: only work going into the main line can be combined, and never an autopilot round or the
 * main line itself. (Features joining a round follow the setting by themselves.) Keep in step with mergeMethodFor in
 * server/squash.js.
 */
export function joinChoice({ source, target, state }) {
  if (!state || !source || !target || source === target) return null;
  if (target !== state.defaultBranch || source === state.defaultBranch) return null;
  const rounds = roundBranches(state.tasks);
  // GitHub's copy of a round (origin/autopilot/…) is a round too.
  const plain = String(source).replace(/^[^/]+\/(?=autopilot\/)/, '');
  if (rounds.has(source) || rounds.has(plain)) return null;
  // GitHub's own copy of the main line (origin/main into main) always keeps every commit.
  const remotes = new Set(['origin', ...(state.remoteBranches ?? []).map((r) => r.remote).filter(Boolean)]);
  if (isRemoteCopyOf(source, target, remotes)) return null;
  return normalJoin(state.mergeMethod);
}

/** Whether `source` is a remote's copy of `target` (`origin/main` for `main`). Keep in step with server/squash.js. */
export function isRemoteCopyOf(source, target, remotes = null) {
  const names = remotes == null ? ['origin'] : [...remotes];
  return names.some((r) => r && String(source) === `${r}/${target}`);
}

/** The merge button's words, saying what will happen: "Merge into main" or "Squash into main" (perhaps "… anyway"). */
export function joinButtonText(verb, target, method, { anyway = false } = {}) {
  const word = method && normalJoin(method) === 'squash' ? 'Squash' : verb;
  return `${word} into ${target}${anyway ? ' anyway' : ''}`;
}

/** The ▾ menu's one item: the other way to join, for this merge only. */
export function otherJoinLabel(method) {
  return `${JOIN_WORDS[otherJoin(method)].name} (just this merge)`;
}

/** Its hover text. */
export function otherJoinTitle(method) {
  return `${JOIN_WORDS[otherJoin(method)].hint} Just for this one; Settings → Project sets the usual way.`;
}
