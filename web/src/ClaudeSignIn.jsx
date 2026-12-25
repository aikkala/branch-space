import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';

// Signing in to a Claude account from the page: Branch Space runs `claude auth login` for that account (see
// server/claudeLogin.js). The browser on Branch Space's computer opens and finishes it by itself; from another device
// the person opens the address here and pastes the code they get.

const POLL_MS = 1500;
const GOING = ['starting', 'waiting', 'checking'];

/**
 * The sign-in of `account` ({ id, name }): its button, then what to do while it waits. `again`: it is signed in
 * already (to renew it, or sign in as someone else). `autoStart`: start at once, the person having pressed "Sign in"
 * to get here. `onDone()` once it worked.
 */
export function ClaudeSignIn({ account, again = false, autoStart = false, onDone }) {
  const [login, setLogin] = useState(null); // from the server: { state, account, url, error, plan, changed }
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState(null);
  const told = useRef(true); // onDone() was called for this sign-in (or it isn't one seen going here)
  const mine = login?.account === account.id ? login : null;
  const state = mine?.state ?? 'idle';
  const going = GOING.includes(state);

  const start = async () => {
    setBusy(true);
    setCode('');
    setCodeError(null);
    told.current = false;
    try {
      setLogin(await api('/api/claude-login/start', { account: account.id }));
    } catch (e) {
      setLogin({ state: 'failed', account: account.id, error: e.message });
    }
    setBusy(false);
  };

  // One left waiting when the window was closed goes on here.
  useEffect(() => {
    if (autoStart) {
      start();
      return;
    }
    api('/api/claude-login').then((s) => {
      if (s.account !== account.id || !GOING.includes(s.state)) return;
      told.current = false;
      setLogin((cur) => cur ?? s);
    }).catch(() => {});
  }, [account.id]);

  useEffect(() => {
    if (!going) return undefined;
    const t = setInterval(() => api('/api/claude-login').then(setLogin).catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [going]);

  useEffect(() => {
    if (state !== 'done' || told.current) return;
    told.current = true;
    onDone?.();
  }, [state, onDone]);

  const cancel = async () => setLogin(await api('/api/claude-login/cancel', {}).catch(() => null));
  const send = async (e) => {
    e.preventDefault();
    setCodeError(null);
    try {
      setLogin(await api('/api/claude-login/code', { code }));
      setCode('');
    } catch (err) {
      setCodeError(err.message);
    }
  };

  if (state === 'waiting') {
    return (
      <div className="github-sign-in claude-sign-in" aria-live="polite">
        <p>Sign in to <b>{account.name}</b> in the browser window that opened on Branch Space’s computer. Check that it’s the right Claude account and organisation.</p>
        <p className="activity"><span className="spinner" />Waiting for you to sign in. This goes on by itself.</p>
        <form onSubmit={send}>
          <p className="small">
            No window, or on another device? <a href={mine.url} target="_blank" rel="noopener noreferrer">Open the sign-in page</a>, then paste the code it gives you:
          </p>
          <div className="claude-sign-in-code">
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code" aria-label="Code from the sign-in page" autoComplete="off" spellCheck={false} />
            <button type="submit" disabled={!code.trim()}>Submit</button>
          </div>
          {codeError && <p className="problem small">{codeError}</p>}
        </form>
        <div className="github-sign-in-buttons">
          <button type="button" className="link" onClick={cancel}>Cancel sign-in</button>
        </div>
      </div>
    );
  }
  if (state === 'checking') {
    return <div className="github-sign-in claude-sign-in" aria-live="polite"><p className="activity"><span className="spinner" />Checking the sign-in…</p></div>;
  }
  if (state === 'done') {
    return (
      <div className="github-sign-in claude-sign-in" aria-live="polite">
        <p>✓ <b>{account.name}</b> is signed in{mine.plan ? ` (${mine.plan})` : ''}.</p>
        {mine.changed && (
          <>
            <p className="problem">That’s a different Claude account or organisation than “{account.name}” used before. If you didn’t mean that, sign in again.</p>
            <div className="github-sign-in-buttons"><button type="button" disabled={busy} onClick={start}>Sign in again</button></div>
          </>
        )}
      </div>
    );
  }
  return (
    <div className="github-sign-in claude-sign-in">
      {state === 'failed' && <p className="problem">{mine.error}</p>}
      <div className="github-sign-in-buttons">
        <button type="button" className="primary" disabled={busy || going} onClick={start}
                title={`Runs claude auth login for “${account.name}” and opens the browser`}>
          {busy || going ? 'Starting…' : state === 'failed' ? 'Try again' : again ? 'Sign in again' : 'Sign in'}
        </button>
      </div>
    </div>
  );
}

/** The window signing one account in, from a project's page. Closing it leaves a sign-in that waits going. */
export function ClaudeSignInDialog({ account, onClose, onDone }) {
  return (
    <Modal onCancel={onClose} name="claude-sign-in" label="Sign in to Claude">
      <h2>Sign in to Claude: {account.name}</h2>
      <ClaudeSignIn key={account.id} account={account} autoStart onDone={onDone} />
      <div className="actions"><span className="spacer" /><button type="button" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
