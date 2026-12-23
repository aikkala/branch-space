import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { AccountsDialog } from './Accounts.jsx';
import { signedOutCheck } from './signedOutCheck.js';

/**
 * A notice on a project's page while Claude is signed out (the same check as the start screen's), with a button to
 * Claude accounts. Asked again when the page comes back into view and after the accounts window closes.
 */
export function SignedOutNotice() {
  const [check, setCheck] = useState(null);
  const [managing, setManaging] = useState(false);
  const ask = useCallback(() => {
    api('/api/launcher').then((res) => setCheck(signedOutCheck(res.checks))).catch(() => {}); // only a hint
  }, []);
  useEffect(() => {
    ask();
    const onShow = () => { if (document.visibilityState === 'visible') ask(); };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [ask]);
  return (
    <>
      {check && (
        <div className="signed-out-notice" role="status">
          <span title={check.message}><b>Claude is signed out.</b> Tasks and chats can't run until an account is signed in.</span>
          <button type="button" className="primary small" onClick={() => setManaging(true)}
                  title="Sign in to a Claude account, or add another">Claude accounts…</button>
        </div>
      )}
      {managing && <AccountsDialog onClose={() => { setManaging(false); ask(); }} />}
    </>
  );
}
