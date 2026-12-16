/**
 * How a finished branch joins the main line (see server/squash.js): 'merge' keeps all of its steps, 'squash' combines
 * them into one step. The project's usual way is set in Settings → Project; each merge into the main line (and each
 * PR accepted into it) can switch to the other way just for itself. Autopilot rounds always join with a normal merge,
 * so they get no choice.
 */

export const JOIN_WORDS = {
  merge: {
    name: 'Keep all steps',
    short: 'all steps',
    hint: 'Every step the branch made stays in the history, joined to the main line by one more step (as git usually does).',
  },
  squash: {
    name: 'Combine into one step',
    short: 'as one step',
    hint: "The branch's steps become one new step on the main line, with one summary of what the branch did. The picture marks that step with the branch's name.",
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
  // GitHub's own copy of the main line (origin/main into main) always keeps every step.
  const remotes = new Set(['origin', ...(state.remoteBranches ?? []).map((r) => r.remote).filter(Boolean)]);
  if (isRemoteCopyOf(source, target, remotes)) return null;
  return normalJoin(state.mergeMethod);
}

/** Whether `source` is a remote's copy of `target` (`origin/main` for `main`). Keep in step with server/squash.js. */
export function isRemoteCopyOf(source, target, remotes = null) {
  const names = remotes == null ? ['origin'] : [...remotes];
  return names.some((r) => r && String(source) === `${r}/${target}`);
}

/** The merge button's words: "Merge into main" (perhaps "… anyway"), with how it joins when there is a choice. */
export function joinButtonText(verb, target, method, { anyway = false } = {}) {
  const words = `${verb} into ${target}${anyway ? ' anyway' : ''}`;
  return method ? `${words} · ${JOIN_WORDS[normalJoin(method)].short}` : words;
}
