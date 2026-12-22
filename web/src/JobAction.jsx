import { useState } from 'react';
import { jobActionCard } from './jobAction.js';
import { AFTER_ALL_ACTION_TITLE, droppedCard, earlierNote } from './chatRun.js';
import { RepairedNote } from './RepairedNote.jsx';

/**
 * Claude asked (in a ```job block) to stop a job, close or remove a Console tab, take a command off the queue, or move a
 * waiting one to another slot or up, down or to the front of its own slot's line. The
 * card names exactly which job it means (its name, command, where it belongs and its branch, and whether it runs) and
 * nothing happens until the person says yes; a force stop and a tab the person chose to keep are said plainly. While
 * something stands in the way (say, a tab still running that must be stopped before it is closed) it can't be approved.
 * One still waiting from before its chat was closed and reopened says so ("Asked in an earlier session"). One left
 * because the person wrote a new message instead offers "Do it after all", which puts it back waiting for them.
 * `onRun(action, body)`: 'action-approve', 'action-skip' or 'action-restore' with { id }; `branch`: the chat's branch.
 */
export function JobActionMessage({ m, branch, onRun }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const card = jobActionCard(m, branch);
  const act = async (action) => {
    setBusy(action);
    setError(null);
    try {
      await onRun?.(action, { id: m.id });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  const asking = m.status === 'asking';
  return (
    <div className={`msg run job-action ${card.tone}`} data-msg={m.id}>
      <span className="msg-run-label">{card.label}</span>
      <RepairedNote m={m} />
      {m.status !== 'unclear' && (card.name || card.command) && (
        <>
          {card.name && <span className="job-action-name">“{card.name}”</span>}
          {card.command && <code className="msg-run-command">{card.command}</code>}
        </>
      )}
      {m.status !== 'unclear' && <span className="msg-run-where small">{[card.where, card.other ? '' : card.branch].filter(Boolean).join(' ')}</span>}
      {m.status !== 'unclear' && card.other && <span className="msg-run-warning small">{card.branch}</span>}
      {card.state && <span className="msg-run-state small">{card.state}</span>}
      {earlierNote(m) && <span className="muted small msg-run-earlier" title="This was waiting for you when the chat was closed. Nothing has been done yet: you can still say yes or no.">{earlierNote(m)}</span>}
      {asking && card.notes.map((n) => (
        <span key={n} className={m.force && n.startsWith('Force stop') ? 'job-action-force small' : 'msg-run-warning small'}>{n}</span>
      ))}
      {asking && card.problem && <span className="msg-run-warning small" role="status">{card.problem}</span>}
      {card.result && <span className="msg-run-state small">{card.result}</span>}
      {asking && (
        <div className="msg-task-buttons">
          <button className="msg-build primary" onClick={() => act('action-approve')} disabled={!!busy || !!card.problem}
                  title={card.problem ?? 'Do this now, as the button on the job would'}>
            {busy === 'action-approve' ? card.doing : card.yes}
          </button>
          <button className="msg-build" onClick={() => act('action-skip')} disabled={!!busy} title="Leave the job as it is">No</button>
        </div>
      )}
      {droppedCard(m) && (
        <div className="msg-task-buttons">
          <button className="msg-build" onClick={() => act('action-restore')} disabled={!!busy} title={AFTER_ALL_ACTION_TITLE}>
            {busy === 'action-restore' ? 'Bringing it back…' : 'Do it after all'}
          </button>
        </div>
      )}
      {error && <span className="error small" role="alert">{error}</span>}
    </div>
  );
}
