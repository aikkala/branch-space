// The setup of a Console job's next run, before it starts (see TabView and RunDraft in Console.jsx): picking "Run
// again on another branch…", "Edit and run again…", or "Run again" when it asks for a slot first, adds a draft
// "Run N+1 (new)" tab to the job's row of runs and puts it on show, in place of the old run's output.

/** What the row of runs' `picked` is while the draft tab is on show (a run's own id otherwise, or null for the latest). */
export const DRAFT = 'draft';

/**
 * The draft after a way to run it again was picked (`way`: 'other', 'edit' or 'slots'; `branch`: the branch it runs
 * on, for 'slots'), given the draft there is now (or null) and the run on show (`picked`). The same way again (and,
 * for 'slots', the same branch) keeps the draft as it is, so what was typed or picked in it stays; another way starts a
 * fresh one (a new `key`). Either way `back` stays the run that was on show before the first draft, for Cancel.
 */
export function openDraft(draft, { way, branch = null }, picked) {
  const live = draft && !draft.dropped ? draft : null; // (a dropped one only waits for "Undo": a pick starts afresh)
  if (live && live.way === way && (way !== 'slots' || live.branch === branch)) return live;
  return { way, branch, back: live ? live.back : picked === DRAFT ? null : picked, key: (draft?.key ?? 0) + 1 };
}

/**
 * The draft after Cancel: dropped from the row of runs, but kept (hidden, so what was typed or picked in it stays) for
 * "Undo" in the short line that says so (see DroppedDraft). `undoDraft` brings it back.
 */
export const dropDraft = (draft) => (draft ? { ...draft, dropped: true } : draft);

/** The draft after "Undo": the setup as it was left. */
export function undoDraft(draft) {
  if (!draft?.dropped) return draft;
  const { dropped, ...back } = draft;
  return back;
}

/** The short line after Cancel: "Run 2 (new) was dropped, so nothing will run." (its "Undo" button is beside it). */
export const droppedWords = (count) => `Setup for Run ${count + 1} dropped, nothing was started.`;

/** How long the "dropped" line waits for "Undo" before it goes (ms). */
export const DROPPED_FOR = 10000;

/** The draft tab's name in the row of runs, after the job's `count` runs: "Run 3 (new)". */
export function draftLabel(count) {
  return `Run ${count + 1} (new)`;
}

/**
 * Whether the draft's Run button can start it (`pickSlot`: the project asks which slot first, so the slot rows start it
 * instead; `editing` drafts have their own form).
 */
export function draftRunnable(draft, pickSlot) {
  return !!draft && draft.way === 'other' && !pickSlot && !!draft.branch;
}
