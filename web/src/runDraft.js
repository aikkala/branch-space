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
  if (draft && draft.way === way && (way !== 'slots' || draft.branch === branch)) return draft;
  return { way, branch, back: draft ? draft.back : picked === DRAFT ? null : picked, key: (draft?.key ?? 0) + 1 };
}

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
