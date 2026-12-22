import { askChatBranch, askChip, askTitle, askWentWrong } from './askClaude.js';

// "Ask Claude" about one run of a Console job (see askClaude.js): the button on the job's tab, the run's chip in the
// chat's message box (removable, beside attached files), and the same chip on the sent message.

/**
 * "Ask Claude" in a Console job's top row, for the run on show (`run`, the `runN`th of the tab's `runs`): the main
 * button when that run failed or was stopped with an error, a normal one otherwise. `onAsk(branch, chip)` opens the
 * chat about `branch` (see askChatBranch) with the run's chip in its message box.
 */
export function AskButton({ run, runN = 1, tab = null, runs = [], branches = [], defaultBranch = null, onAsk = null, disabled = false }) {
  if (!run || !onAsk) return null;
  const branch = askChatBranch(run, { tab, runs, branches, defaultBranch });
  if (!branch) return null;
  const wrong = askWentWrong(run);
  return (
    <button type="button" className={`msg-build console-ask${wrong ? ' primary' : ''}`} disabled={disabled}
            onClick={() => onAsk(branch, askChip({ run, tab, runN }))} title={askTitle(branch, run)}>Ask Claude</button>
  );
}

/** The runs going with the next message, as chips beside the attached files, each with × to take it off (`onRemove(job)`). */
export function AskChips({ chips = [], onRemove }) {
  if (!chips.length) return null;
  return (
    <div className="attachments ask-chips">
      {chips.map((c) => (
        <span key={c.job} className="attachment ask-chip" title={`Claude gets a note about ${c.label}: its command, variables, branch and commit, how it ended, the end of its output and its whole log.`}>
          <span className="ask-chip-mark" aria-hidden="true">▶</span>
          <span className="attachment-name">{c.label}</span>
          <button type="button" className="close" onClick={() => onRemove?.(c.job)} aria-label={`Take off ${c.label}`} title="Take this run off the message">×</button>
        </span>
      ))}
    </div>
  );
}

/**
 * The runs a sent message asked about, as chips under it; each opens its job's tab in the Console on that run
 * (`onShow(tab, job)`), so the person sees which run the question was about.
 */
export function AskedRuns({ runs = [], onShow = null }) {
  if (!runs?.length) return null;
  return (
    <div className="attached msg-asked">
      {runs.map((r) => (onShow && r.tab
        ? (
          <button key={r.job} type="button" className="attached-file ask-chip" onClick={() => onShow(r.tab, r.job)} title="Show this run in the Console">
            <span className="ask-chip-mark" aria-hidden="true">▶</span> {r.label}
          </button>
        )
        : <span key={r.job} className="attached-file ask-chip"><span className="ask-chip-mark" aria-hidden="true">▶</span> {r.label}</span>))}
    </div>
  );
}
