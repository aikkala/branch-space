// Keeping the page's state in order while it reloads it from the server (see useLiveState in api.js), and putting
// what the server answered about an update straight into it. Reloads overlap (they are frequent while Claude
// works), and their answers can arrive in any order:
// - a button that waits for "the page shows what my click did" must not be let go by a reload that was already on
//   its way before the click: that one carries the old state;
// - an older answer must not replace a newer one that is shown already (also not one the page put in itself, such
//   as "Restarting…" straight from the update's answer).

/**
 * Numbers the reloads and says which answers to show and which waiting callers to let go.
 * - `wait()`: a caller wants a state newer than now; resolves once a reload started after this call has ended.
 * - `start()`: a reload starts; gives its number.
 * - `answered(n)`: reload `n` came back; true when its answer is to be shown (nothing newer is shown already).
 * - `failed(n)`: reload `n` got no answer; the callers it would have let go are let go anyway (nothing hangs).
 * - `shownLocally()`: the page put something newer than every reload started so far into its state itself.
 */
export function reloadOrder() {
  let started = 0; // the number of the last reload started
  let shown = 0; // the newest reload number whose answer (or something at least as new) is on the page
  let waiting = []; // { after, release }: let go once a reload numbered above `after` has ended

  const settle = (n) => {
    const now = waiting.filter((w) => w.after < n);
    waiting = waiting.filter((w) => w.after >= n);
    now.forEach((w) => w.release());
  };

  return {
    wait() {
      const after = started;
      return new Promise((release) => waiting.push({ after, release }));
    },
    start() {
      started += 1;
      return started;
    },
    answered(n) {
      // An older answer than what is shown: dropped. Whoever it would have let go is let go by the newer one, or by
      // the reload that follows a change put in directly (see shownLocally).
      if (n <= shown) return false;
      shown = n;
      settle(n);
      return true;
    },
    failed(n) {
      settle(n);
    },
    shownLocally() {
      shown = started;
    },
    /** How many callers are still waiting (for tests). */
    get waiting() {
      return waiting.length;
    },
  };
}

// What in the update's state is about the project the page shows: the server's update routes are app-wide, so their
// answer has these for no project in particular. The page keeps its own.
const PROJECT_FIELDS = ['canSwitch', 'canTryRefs'];

/**
 * The page's state with the update's state from a server answer (`reply.update`, from /api/update, /api/update/check,
 * cancel, my-version, official or /api/try) put in at once, so the buttons show "Restarting…", "Waiting for
 * Claude…" or "Update now" straight away. Unchanged when the answer has no update's state.
 */
export function withUpdate(state, reply) {
  if (!state || !reply?.update) return state;
  const update = { ...(state.update ?? {}), ...reply.update };
  if (state.update) for (const k of PROJECT_FIELDS) if (k in state.update) update[k] = state.update[k];
  return { ...state, update };
}
