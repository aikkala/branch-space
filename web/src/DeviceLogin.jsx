import { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { deviceLink, isLocalAddress, loadAddress, normalAddress, qrPath, saveAddress, timeLeft } from './deviceLogin.js';

// Settings → App → "Log in another device": a browser that is logged in already logs in a phone (or another browser)
// without the token being typed or shown. The server makes a one-time code (POST /api/login/device, see
// server/loginToken.js), good for one login within 5 minutes; this shows <address>/?once=<code> as a QR code and as a
// link to copy or share, with how long it is still good for.

const TAILNET_EXAMPLE = 'https://<machine>.<tailnet>.ts.net';

/** `Section` is Settings' card. */
export function DeviceLoginSection({ Section }) {
  const here = window.location.origin;
  const [typed, setTyped] = useState(loadAddress);
  const [code, setCode] = useState(null); // { code, until }
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);

  const address = typed.trim() ? normalAddress(typed) : here;
  const local = !!address && isLocalAddress(address);
  const left = code ? code.until - now : 0;
  const live = !!code && left > 0;
  const link = live && address ? deviceLink(address, code.code) : null;
  const qr = useMemo(() => (link ? qrPath(link) : null), [link]);

  useEffect(() => {
    if (!code) return undefined;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [code]);

  const fresh = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      // (The earlier code from here stops working, so only the one shown logs in.)
      const res = await api('/api/login/device', live ? { replaces: code.code } : {});
      setCode({ code: res.code, until: Date.now() + res.ms });
      setNow(Date.now());
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const type = (text) => {
    setTyped(text);
    saveAddress(text);
  };
  const copy = () => navigator.clipboard.writeText(link).then(() => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, (e) => setError(`Couldn't copy the link: ${e.message}`));
  const share = () => navigator.share({ title: 'Log in to Branch Space', url: link }).catch(() => {});
  const canCopy = typeof navigator !== 'undefined' && !!navigator.clipboard?.writeText;
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const localTitle = `${address} only opens on this computer: on a phone it would mean the phone itself. Another browser on this computer can use it; for a phone, type the address it reaches this computer at, for example ${TAILNET_EXAMPLE} from tailscale serve (see docs/running.md → On a phone).`;
  return (
    <Section title="Log in another device" scope="Address saved in this browser">
      <div className="setting-row">
        <p className="muted">Log a phone or another browser in without typing the token: scan the QR code there, or open the link.</p>
        <button className={code ? undefined : 'primary'} onClick={fresh} disabled={busy}
                title={live
                  ? 'Makes a new one-time code; the one shown now stops working.'
                  : 'Gets a one-time code from Branch Space: it logs in one browser, once, within 5 minutes. It is never the token itself.'}>
          {busy && <span className="spinner" />}
          {live ? 'New code' : code ? 'Get a new code' : 'Show a login code'}
        </button>
      </div>
      <label className="setting-row device-address">
        <span className="setting-text">
          <strong>Address the other device uses</strong>
          {!address && <span className="error">That isn’t a web address, such as {TAILNET_EXAMPLE} or http://192.168.1.20:3001.</span>}
          {local && (
            <span className="warning device-local" title={localTitle}>
              ⚠ Only this computer can open {new URL(address).host}: a phone needs another address.
            </span>
          )}
        </span>
        <input className="plain" type="url" inputMode="url" spellCheck={false} autoComplete="off"
               value={typed} placeholder={isLocalAddress(here) ? TAILNET_EXAMPLE : here}
               aria-label="Address the other device uses"
               title={`The address the phone or other browser opens Branch Space at. Empty: ${here}, the one this page uses.`}
               onChange={(e) => type(e.target.value)} />
      </label>
      {link && qr && (
        <div className="device-code">
          <svg className="device-qr" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" role="img"
               aria-label="QR code of the one-time login link">
            <rect width={qr.size} height={qr.size} className="device-qr-light" />
            <path d={qr.path} className="device-qr-dark" />
          </svg>
          <div className="device-link">
            <code className="device-link-text">{link}</code>
            <div className="device-link-buttons">
              {canCopy && (
                <button onClick={copy}
                        title="Copies the link. Whoever opens it first, within the time left, is logged in, so send it only to yourself.">
                  {copied ? 'Copied' : 'Copy link'}
                </button>
              )}
              {canShare && (
                <button onClick={share} title="Sends the link with this device's share menu, for example to yourself. Whoever opens it first is logged in.">Share…</button>
              )}
            </div>
            <p className="muted small" role="status">Good for one login, for {timeLeft(left)} more.</p>
          </div>
        </div>
      )}
      {code && !live && (
        <p className="muted setting-note" role="status">That code has run out. Get a new one to log in another device.</p>
      )}
      {error && <p className="error">{error}</p>}
    </Section>
  );
}
