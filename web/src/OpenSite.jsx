import { useState } from 'react';
import { api } from './api.js';
import { RepairedNote } from './RepairedNote.jsx';
import { ALLOW_SITE_HINT, DECLINE_SITE_HINT, openSiteCard } from './openSite.js';

/**
 * The chat card for a site Claude asked to open with WebFetch (an ```open-site block): the site and Claude's reason.
 * Nothing is added until the person presses "Allow for all projects", which puts it on the list in Settings → Claude →
 * What chat Claude may open; a site the server refuses (not a site, *, an IP address, a whole country's domain) says
 * why, with Allow turned off. `m`: the message (role 'open-site'); `branch`: the chat's branch.
 */
export function OpenSiteMessage({ m, branch }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const card = openSiteCard(m);
  const act = async (action) => {
    setBusy(action);
    setError(null);
    try {
      await api(`/api/chat/open-site/${action}`, { branch, id: m.id });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className={`msg task read-folder${card.tone ? ` ${card.tone}` : ''}`} data-msg={m.id}>
      <span className="msg-task-label" title={card.hint}>{card.label}</span>
      <code className="read-folder-path" title={m.asked ? `Claude wrote ${m.asked}` : 'The site, with its subdomains'}>{m.site}</code>
      <RepairedNote m={m} />
      {m.why && <span className="small">Why: {m.why}</span>}
      {m.status === 'refused' && m.reason && <span className="msg-run-warning small" role="status">{m.reason}</span>}
      {(card.buttons.length > 0 || card.already) && (
        <div className="msg-task-buttons">
          {card.already && <span className="muted small" title={card.hint}>✓ Already allowed</span>}
          {card.buttons.includes('allow') && (
            <button className="msg-build primary" disabled={!!busy || !!card.allowOff} onClick={() => act('allow')} title={card.allowOff ?? ALLOW_SITE_HINT}>
              {busy === 'allow' ? 'Allowing…' : 'Allow for all projects'}
            </button>
          )}
          {card.buttons.includes('decline') && (
            <button className="msg-build" disabled={!!busy} onClick={() => act('decline')} title={DECLINE_SITE_HINT}>Not now</button>
          )}
        </div>
      )}
      {error && <span className="error small" role="alert">{error}</span>}
    </div>
  );
}
