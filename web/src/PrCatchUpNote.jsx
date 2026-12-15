import { useState } from 'react';
import { catchUpNote } from './prCatchUp.js';

/**
 * The small notes on the picture after a PR is accepted here: "Bringing PR #25 into your main line…" while the main
 * line here catches up with GitHub's, and, when it can't simply do that, what happened and the person's ways of
 * sorting it out (never done by itself). `entries`: [{ number, base, state, ahead, reason, error }], see prCatchUp.js;
 * each PR is shown once, the first entry for it winning.
 */
export function PrCatchUpNotes({ entries, defaultBranch, onRetry, onDismiss, onBringIn, onShow }) {
  const byNumber = new Map();
  for (const e of entries ?? []) if (e?.number != null && !byNumber.has(e.number)) byNumber.set(e.number, e);
  if (!byNumber.size) return null;
  return (
    <div className="pr-catchup-notes" role="status" aria-live="polite">
      {[...byNumber.values()].map((entry) => (
        <PrCatchUpNote key={entry.number} entry={entry} defaultBranch={defaultBranch} onRetry={onRetry} onDismiss={onDismiss} onBringIn={onBringIn} onShow={onShow} />
      ))}
    </div>
  );
}

function PrCatchUpNote({ entry, defaultBranch, onRetry, onDismiss, onBringIn, onShow }) {
  const note = catchUpNote(entry, { defaultBranch });
  const [busy, setBusy] = useState(false);
  const run = async (fn) => {
    setBusy(true);
    try {
      await fn(entry);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`pr-catchup ${note.kind}`}>
      {note.kind === 'going' && <span className="pr-catchup-dot" aria-hidden="true" />}
      <span className="pr-catchup-text">
        {note.text}
        {note.hint && <span className="pr-catchup-hint">{note.hint}</span>}
      </span>
      {(note.bringIn || note.retry || note.dismiss) && (
        <span className="pr-catchup-actions">
          {note.bringIn && (
            <button onClick={() => onBringIn(entry)} title="Shows what bringing GitHub's changes into yours would do, and asks before doing it.">
              Bring GitHub's changes in…
            </button>
          )}
          {note.bringIn && (
            <button className="link" onClick={() => onShow(entry)}>Show mine</button>
          )}
          {note.retry && (
            <button onClick={() => run(onRetry)} disabled={busy}>Try again</button>
          )}
          {note.dismiss && (
            <button className="pr-catchup-close" onClick={() => onDismiss(entry)} aria-label="Put this note away" title="Put this note away">×</button>
          )}
        </span>
      )}
    </div>
  );
}
