import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { needsGithubSignIn } from './githubSignInHint.js';

// "Sign in to GitHub" for wherever GitHub's command-line tool (gh) isn't ready on this computer: putting a project on
// GitHub, reporting an issue, suggesting a change. Branch Space runs `gh auth login --web` itself (server/githubLogin.js),
// shows the one-time code and the address to type it at, and checks by itself until GitHub says it's done; then
// `onCheck()` has the window check GitHub again. "Check again" stays as a fallback for a sign-in done some other way.
// (A window opened again while a sign-in still waits shows the button again; pressing it shows the same code, as the
// server keeps the sign-in that waits.)

const POLL_MS = 2000;

/** The address shown for a link: without https:// in front. */
const shortUrl = (url) => String(url ?? '').replace(/^https?:\/\//, '');

/**
 * `problem`: 'missing' (gh isn't installed) or 'signed-out'. `onCheck()` checks GitHub again (`checking` while it
 * does). `lead` replaces the first sentence, for a window that wants to say why it needs GitHub.
 */
export function GithubSignIn({ problem, onCheck, checking = false, lead = null, className = '' }) {
  const [login, setLogin] = useState(null); // { state, code, url, error, login } from the server
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const checked = useRef(false); // onCheck() was called for this finished sign-in
  const state = login?.state ?? 'idle';
  const going = state === 'starting' || state === 'waiting';

  // While GitHub waits for the code: ask how it stands every few seconds.
  useEffect(() => {
    if (!going) return undefined;
    const t = setInterval(() => {
      api('/api/github-login').then(setLogin).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(t);
  }, [going]);

  // Done: the window checks GitHub again (and then shows what it does once signed in).
  useEffect(() => {
    if (state === 'done' && !checked.current) {
      checked.current = true;
      onCheck?.();
      // (Should GitHub still not be ready by then, the button comes back.)
      setTimeout(() => setLogin((s) => (s?.state === 'done' ? null : s)), 6000);
    }
  }, [state, onCheck]);

  async function start() {
    setBusy(true);
    checked.current = false;
    try {
      setLogin(await api('/api/github-login/start', {}));
    } catch (e) {
      setLogin({ state: 'failed', error: e.message });
    }
    setBusy(false);
  }

  async function cancel() {
    setLogin(await api('/api/github-login/cancel', {}).catch(() => null));
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(login.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the code is on show to type by hand */
    }
  }

  const checkAgain = (
    <button type="button" className="link" disabled={checking} onClick={onCheck}>{checking ? 'Checking…' : 'Check again'}</button>
  );

  if (problem === 'missing') {
    return (
      <div className={`github-sign-in ${className}`}>
        <p>
          {lead ?? 'This needs GitHub’s command-line tool (gh), and it isn’t installed on the computer Branch Space runs on.'}{' '}
          Install it from <a href="https://cli.github.com" target="_blank" rel="noopener noreferrer">cli.github.com</a>, then check again.
        </p>
        <div className="github-sign-in-buttons">
          <button type="button" disabled={checking} onClick={onCheck}>{checking ? 'Checking…' : 'Check again'}</button>
        </div>
      </div>
    );
  }

  if (state === 'waiting' && login.code) {
    const url = login.url || 'https://github.com/login/device';
    return (
      <div className={`github-sign-in ${className}`} aria-live="polite">
        <p>Open <a href={url} target="_blank" rel="noopener noreferrer">{shortUrl(url)}</a> (on any device) and enter this code:</p>
        <p className="github-code">
          <code>{login.code}</code>
          {typeof navigator !== 'undefined' && navigator.clipboard && (
            <button type="button" className="small" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
          )}
        </p>
        <p className="activity"><span className="spinner" />Waiting for GitHub. This goes on by itself once you’ve entered the code.</p>
        <div className="github-sign-in-buttons">
          <button type="button" className="link" onClick={cancel}
                  title="Stop this sign-in: the code above stops working, and you can start again later.">Cancel sign-in</button>
          <span className="muted small">Closing the window leaves the sign-in waiting for the code; Cancel sign-in stops it.</span>
        </div>
      </div>
    );
  }

  if (state === 'done') {
    return (
      <div className={`github-sign-in ${className}`} aria-live="polite">
        <p className="activity"><span className="spinner" />Signed in{login.login ? ` as ${login.login}` : ''}. Checking GitHub…</p>
      </div>
    );
  }

  return (
    <div className={`github-sign-in ${className}`}>
      <p>{lead ?? 'You aren’t signed in to GitHub on this computer yet.'}</p>
      {state === 'failed' && login.error && <p className="problem">{login.error}</p>}
      <div className="github-sign-in-buttons">
        <button type="button" className="primary" disabled={busy || going} onClick={start}>
          {busy || going ? 'Starting…' : state === 'failed' ? 'Try signing in again' : 'Sign in to GitHub'}
        </button>
      </div>
      <p className="muted small">
        Branch Space runs <code>gh auth login</code> for you and shows a one-time code to enter on GitHub.
        Signed in some other way? {checkAgain}
      </p>
    </div>
  );
}

/** An error under a button: when it says GitHub needs a sign-in, the sign-in panel shows instead; `onCheck()` after it worked. */
export function ErrorOrSignIn({ error, onCheck, lead = 'GitHub doesn’t know who you are yet on this computer.' }) {
  if (!error) return null;
  if (!needsGithubSignIn(error)) return <div className="error">{error}</div>;
  return <GithubSignIn problem="signed-out" lead={lead} onCheck={onCheck} />;
}
