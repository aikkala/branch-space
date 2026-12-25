import { useEffect, useState } from 'react';
import { api } from './api.js';
import { ClaudeSignInDialog } from './ClaudeSignIn.jsx';
import { onSignInAsked, openSignIn, signInNotice } from './signInNotice.js';

const HIDDEN_KEY = 'branch-space-sign-in-notice';
const readHidden = () => { try { return localStorage.getItem(HIDDEN_KEY); } catch { return null; } };

/**
 * The notice on a project's page about its Claude account's sign-in (what it says: signInNotice): it is signed out, it
 * ends soon, or it is signed in again and work it stopped can go on. Also holds the sign-in window, opened from here
 * or anywhere on the page (openSignIn). `toast(text, kind)`; `onChanged()` after signing in or continuing.
 */
export function SignedOutNotice({ state, toast, onChanged }) {
  const [hidden, setHidden] = useState(readHidden);
  const [signingIn, setSigningIn] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => onSignInAsked(setSigningIn), []);
  const account = state.account;
  const notice = signInNotice({ account, jobs: state.jobs, tasks: state.tasks, hidden });
  const hide = () => {
    setHidden(notice.key);
    try { localStorage.setItem(HIDDEN_KEY, notice.key); } catch { /* only for now, then */ }
  };
  const carryOn = async () => {
    setBusy(true);
    try {
      const res = await api('/api/branches/continue-stopped', { branches: notice.branches });
      for (const p of res.problems ?? []) toast(`${p.branch}: ${p.error}`, 'error');
      if (res.continued?.length) toast(`Claude carries on with ${res.continued.length === 1 ? res.continued[0] : `${res.continued.length} tasks`}`, 'ok');
      onChanged?.();
    } catch (err) {
      toast(err.message, 'error');
    }
    setBusy(false);
  };
  const n = notice?.branches?.length ?? 0;
  const notNow = <button type="button" className="small" onClick={hide}>Not now</button>;
  return (
    <>
      {notice && (
        <div className={`signed-out-notice ${notice.kind}`} role="status">
          {notice.kind === 'out' && (
            <>
              <span><b>Claude is signed out of {account.name}.</b> Tasks and chats in this project can’t run until you sign in.</span>
              <button type="button" className="primary small" onClick={() => openSignIn(account)}>Sign in</button>
            </>
          )}
          {notice.kind === 'soon' && (
            <>
              <span title={`It ends ${new Date(account.expiresAt).toLocaleString()}. Claude’s sign-ins have a fixed end; signing in again starts a new one.`}>
                <b>Claude’s sign-in for {account.name} ends {notice.when}.</b>
              </span>
              <button type="button" className="primary small" onClick={() => openSignIn(account)}>Sign in again</button>
              {notNow}
            </>
          )}
          {notice.kind === 'continue' && (
            <>
              <span title={notice.branches.join('\n')}><b>Claude is signed in again.</b> {n === 1 ? `${notice.branches[0]} stopped` : `${n} tasks stopped`} when it was signed out.</span>
              <button type="button" className="primary small" disabled={busy} onClick={carryOn}
                      title="Claude picks up the same conversations and carries on where it stopped">{busy ? 'Starting…' : n === 1 ? 'Continue' : `Continue all ${n}`}</button>
              {notNow}
            </>
          )}
        </div>
      )}
      {signingIn && <ClaudeSignInDialog account={signingIn} onClose={() => setSigningIn(null)} onDone={onChanged} />}
    </>
  );
}
