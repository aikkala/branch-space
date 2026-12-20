import { useState } from 'react';
import { api } from './api.js';
import { RepairedNote } from './RepairedNote.jsx';
import { taskName, taskRemoveCard } from './taskRemove.js';

/**
 * The chat card for a task Claude asked to remove from the task list (a ```task-remove block): the task's number, title,
 * the start of its description and Claude's reason. Nothing is removed until the person presses "Remove task"; afterwards
 * Undo puts the task back as it was. A task that can't be removed (started, building, finished) gets a card that says
 * so, with no buttons. `m`: the message (role 'task-remove'); `branch`: the chat's branch.
 */
export function TaskRemoveMessage({ m, branch }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const card = taskRemoveCard(m);
  const act = async (action) => {
    setBusy(action);
    setError(null);
    try {
      await api(`/api/chat/task-remove/${action}`, { branch, id: m.id });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className={`msg task task-remove${card.tone ? ` ${card.tone}` : ''}`} data-msg={m.id}>
      <span className="msg-task-label">{card.label}</span>
      <b>{taskName(m)}</b>
      <RepairedNote m={m} />
      {m.prompt && (
        <details>
          <summary>Its description</summary>
          <div className="msg-task-prompt small">{m.prompt}</div>
        </details>
      )}
      {m.why && <span className="small">Why: {m.why}</span>}
      {m.status === 'refused' && m.reason && <span className="msg-run-warning small" role="status">{m.reason}</span>}
      {card.buttons.length > 0 && (
        <div className="msg-task-buttons">
          {card.buttons.includes('remove') && (
            <button className="msg-build primary" disabled={!!busy} onClick={() => act('approve')}
                    title="Take this task off the task list. You can undo it afterwards">
              {busy === 'approve' ? 'Removing…' : 'Remove task'}
            </button>
          )}
          {card.buttons.includes('decline') && (
            <button className="msg-build" disabled={!!busy} onClick={() => act('decline')} title="Leave the task on the list">No thanks</button>
          )}
          {card.buttons.includes('undo') && (
            <button className="msg-build" disabled={!!busy} onClick={() => act('undo')}
                    title="Put the task back on the list exactly as it was: same number, description, linked issues and order">
              {busy === 'undo' ? 'Putting back…' : 'Undo'}
            </button>
          )}
        </div>
      )}
      {error && <span className="error small" role="alert">{error}</span>}
    </div>
  );
}
