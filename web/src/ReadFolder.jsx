import { useState } from 'react';
import { api } from './api.js';
import { RepairedNote } from './RepairedNote.jsx';
import { ALLOW_HINT, DECLINE_HINT, readFolderCard } from './readFolder.js';

/**
 * The chat card for a folder Claude asked to read (a ```read-folder block): the folder's full path (~ expanded, links
 * followed) and Claude's reason. Nothing is added until the person presses "Allow for this project", which puts it on
 * the project's list of folders chats may read (the one in Settings → Project); a folder the server refuses (missing,
 * /, the home folder, a secret folder, Branch Space's own) says why, with Allow turned off. `m`: the message (role
 * 'read-folder'); `branch`: the chat's branch.
 */
export function ReadFolderMessage({ m, branch }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const card = readFolderCard(m);
  const act = async (action) => {
    setBusy(action);
    setError(null);
    try {
      await api(`/api/chat/read-folder/${action}`, { branch, id: m.id });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className={`msg task read-folder${card.tone ? ` ${card.tone}` : ''}`} data-msg={m.id}>
      <span className="msg-task-label" title={card.hint}>{card.label}</span>
      <code className="read-folder-path" title={m.asked ? `Claude wrote ${m.asked}` : 'The folder’s full path'}>{m.folder}</code>
      <RepairedNote m={m} />
      {m.why && <span className="small">Why: {m.why}</span>}
      {m.status === 'refused' && m.reason && <span className="msg-run-warning small" role="status">{m.reason}</span>}
      {(card.buttons.length > 0 || card.already) && (
        <div className="msg-task-buttons">
          {card.already && <span className="muted small" title={card.hint}>✓ Already allowed</span>}
          {card.buttons.includes('allow') && (
            <button className="msg-build primary" disabled={!!busy || !!card.allowOff} onClick={() => act('allow')} title={card.allowOff ?? ALLOW_HINT}>
              {busy === 'allow' ? 'Allowing…' : 'Allow for this project'}
            </button>
          )}
          {card.buttons.includes('decline') && (
            <button className="msg-build" disabled={!!busy} onClick={() => act('decline')} title={DECLINE_HINT}>Not now</button>
          )}
        </div>
      )}
      {error && <span className="error small" role="alert">{error}</span>}
    </div>
  );
}
