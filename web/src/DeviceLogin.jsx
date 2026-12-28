import { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { SettingsSection, SettingRow } from './SettingsLayout.jsx';
import { addressFor, checkAddress, deviceLink, isLocalAddress, oldAddress, pairSummary, qrPath, tidyCode, timeLeft } from './deviceLogin.js';

// Settings → App → "Log in another device": a browser that is logged in already logs in a phone (or another browser)
// without the token being typed or shown. Two ways:
// - By its code (the main way, see server/pairLogin.js): the other device's login page shows a short code; it is typed
//   here, looked up (POST /api/login/pair/lookup) to show which browser asked, and approved or denied. The other device
//   asks its own address whether it was approved, so no address is needed for this.
// - Or a QR code: the server makes a one-time code (POST /api/login/device, see server/loginToken.js), good for one login
//   within 5 minutes; this shows <address>/?once=<code> as a QR code, with how long it is still good for, and Copy link /
//   Share…. The address is Branch Space's public address (GET/POST /api/public-url, see server/publicUrl.js), else the
//   one this page was opened at, unless that is localhost: then an address has to be given first.

const APPROVE_TITLE = "Approve only a code you see on your own device's screen. Whoever shows this code is logged in to Branch Space, which runs commands on this computer as you.";

/** The top of the card: the code the other device shows, looked up, then approved or denied. */
function PairApprove() {
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState(null); // { request, at }: the waiting browser, and when this page heard of it
  const [busy, setBusy] = useState(null); // 'lookup' | 'approve' | 'deny'
  const [result, setResult] = useState(null); // { done } or { error }
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!found) return undefined;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [found]);

  const lookup = async (e) => {
    e.preventDefault();
    setBusy('lookup');
    setResult(null);
    setFound(null);
    try {
      const { request } = await api('/api/login/pair/lookup', { code: typed });
      setFound({ request, at: Date.now() });
      setNow(Date.now());
    } catch (err) {
      setResult({ error: err.message });
    } finally {
      setBusy(null);
    }
  };
  const decide = async (approve) => {
    setBusy(approve ? 'approve' : 'deny');
    setResult(null);
    try {
      const { request } = await api(`/api/login/pair/${approve ? 'approve' : 'deny'}`, { code: found.request.code });
      setResult({ done: approve ? `Logged in: ${request.browser}.` : `Denied: ${request.browser} isn't logged in.` });
      setFound(null);
      setTyped('');
    } catch (err) {
      setResult({ error: err.message });
      setFound(null);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="device-pair setting-group">
      <form onSubmit={lookup}>
        <SettingRow name={<label htmlFor="device-pair-code">Enter the code shown on the other device</label>}
                    hint="Its login page shows it under “Log in with this code”. You see which browser asked before approving it.">
          <input id="device-pair-code" className="plain device-pair-input" value={typed} placeholder="K7QF-2MX" maxLength={8}
                 autoComplete="off" autoCapitalize="characters" spellCheck={false} enterKeyHint="go"
                 title="The other device shows it on Branch Space's login page (Log in with this code)."
                 onChange={(e) => { setTyped(tidyCode(e.target.value)); setFound(null); setResult(null); }} />
          <button type="submit" className={found ? undefined : 'primary'} disabled={!typed || !!busy}
                  title="Looks the code up and shows which browser asked for it, to approve or deny.">
            {busy === 'lookup' && <span className="spinner" />}
            Approve…
          </button>
        </SettingRow>
      </form>
      {found && (
        <div className="device-confirm" role="group" aria-label="Approve this device?">
          <p>{pairSummary(found.request, now - found.at)}</p>
          <div className="device-buttons">
            <button className="primary" onClick={() => decide(true)} disabled={!!busy} title={APPROVE_TITLE}>
              {busy === 'approve' && <span className="spinner" />}
              Approve
            </button>
            <button onClick={() => decide(false)} disabled={!!busy} title="Turns the request down: that device isn't logged in, and its page shows a new code.">
              {busy === 'deny' && <span className="spinner" />}
              Deny
            </button>
          </div>
        </div>
      )}
      {result?.done && <p className="device-left device-used" role="status">{result.done}</p>}
      {result?.error && <p className="error small">{result.error}</p>}
    </div>
  );
}

const EXAMPLE = 'https://bs.example.org';

export function DeviceLoginSection() {
  const here = window.location.origin;
  const [publicUrl, setPublicUrl] = useState(undefined); // undefined while loading, then the address or null
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState(null);
  const [saving, setSaving] = useState(false);
  const [code, setCode] = useState(null); // { code, until }
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const [used, setUsed] = useState(false); // the shown code was used: that device is logged in
  const [asking, setAsking] = useState(false); // "Show a QR code" was pressed with no address a phone could use: the field is open

  const loaded = publicUrl !== undefined;
  const address = loaded ? addressFor(publicUrl, here) : null;
  // (This page is at localhost and no address was given: a phone can't use the link, so the field opens by itself.)
  const needsAddress = loaded && !address;
  const left = code ? code.until - now : 0;
  const live = !!code && left > 0 && !used;
  const link = live && address ? deviceLink(address, code.code) : null;
  const qr = useMemo(() => (link ? qrPath(link) : null), [link]);

  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        let { url } = await api('/api/public-url');
        // An address typed here before the public address existed was kept in this browser: it becomes the public
        // address once, when there is none yet, and is forgotten.
        const old = oldAddress();
        if (old.typed) {
          const checked = checkAddress(old.typed);
          if (url || !checked.url || isLocalAddress(checked.url)) old.forget();
          else {
            try {
              ({ url } = await api('/api/public-url', { url: checked.url }));
              old.forget();
            } catch {
              /* kept for the next time */
            }
          }
        }
        if (!gone) setPublicUrl(url ?? null);
      } catch (e) {
        if (gone) return;
        setError(e.message);
        setPublicUrl(null);
      }
    })();
    return () => { gone = true; };
  }, []);

  useEffect(() => {
    if (!code) return undefined;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [code]);

  // Ask the server now and then whether the code was used (it notes that when the code logs a browser in).
  useEffect(() => {
    if (!code || used || code.until <= Date.now()) return undefined;
    let gone = false;
    const ask = async () => {
      try {
        const { state } = await api(`/api/login/device?code=${encodeURIComponent(code.code)}`);
        if (!gone && state === 'used') setUsed(true);
      } catch {
        /* asked again next time */
      }
    };
    const poll = setInterval(ask, 2000);
    return () => { gone = true; clearInterval(poll); };
  }, [code, used]);

  const fresh = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    setUsed(false);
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
  const change = () => {
    setDraft(publicUrl ?? '');
    setProblem(null);
    setEditing(true);
  };
  const save = async (e) => {
    e.preventDefault();
    const checked = checkAddress(draft);
    if (checked.error) return setProblem(checked.error);
    if (checked.url && isLocalAddress(checked.url)) return setProblem('Only this computer can open that address; a phone needs the one it reaches this computer at.');
    setSaving(true);
    setProblem(null);
    try {
      const res = await api('/api/public-url', { url: checked.url });
      setPublicUrl(res.url ?? null);
      setEditing(false);
      // (Asked for a QR code first: it comes as soon as there is an address for it.)
      if (asking && addressFor(res.url ?? null, here)) {
        setAsking(false);
        fresh();
      }
    } catch (err) {
      setProblem(err.message);
    } finally {
      setSaving(false);
    }
  };
  const copy = () => navigator.clipboard.writeText(link).then(() => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, (e) => setError(`Couldn't copy the link: ${e.message}`));
  const share = () => navigator.share({ title: 'Log in to Branch Space', url: link }).catch(() => {});
  const canCopy = typeof navigator !== 'undefined' && !!navigator.clipboard?.writeText;
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const form = editing || (needsAddress && asking);
  const whenToChange = `Change it when the phone reaches Branch Space through a reverse proxy (${EXAMPLE}), a Tailscale name (https://machine.tailnet.ts.net) or an IP address (http://192.168.1.20:3001). It is saved as Branch Space's public address (the public-url file in its home folder) for every browser, so requests to that name are answered, and the login link is printed with it too. Empty: use the address of this page (${here}). See docs/running.md → On a phone.`;
  const localTitle = `This page is open at ${here}, which only opens on this computer: on a phone it would mean the phone itself. Give the address the phone reaches this computer at, such as ${EXAMPLE}, a Tailscale name from tailscale serve, or an IP address (see docs/running.md → On a phone). The QR code waits for it. (Logging in by a code, above, doesn't need it.)`;
  return (
    <SettingsSection title="Log in another device">
      <PairApprove />
      <div className="device-qr-part setting-group">
        {!live && (
          <SettingRow className="device-start" name="Log in with a QR code"
                      hint="For when typing a code is awkward: a phone scans it and is logged in once.">
            <button onClick={needsAddress ? () => setAsking(true) : fresh} disabled={busy || !loaded || (needsAddress && asking)}
                    title={needsAddress
                      ? 'Shows a QR code (with a link) that logs a phone in once. This page is at localhost, which a phone can’t open, so it asks for the address the phone uses first.'
                      : 'Shows a QR code (with a link) that logs a phone or another browser in, for when typing a code is awkward. It holds a one-time code from Branch Space that logs in one browser, once, within 5 minutes. It is never the token itself.'}>
              {busy && <span className="spinner" />}
              {code ? 'Show a new QR code' : 'Or show a QR code'}
            </button>
          </SettingRow>
        )}
        {used && (
          <p className="device-left device-used" role="status" title="The code was used once, so it no longer works. Show a new QR code to log in another device.">Used: that device is logged in</p>
        )}
        {live && link && qr && (
          <div className="device-code">
            <svg className="device-qr" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" role="img"
                 aria-label="QR code of the one-time login link">
              <title>{link}</title>
              <rect width={qr.size} height={qr.size} className="device-qr-light" />
              <path d={qr.path} className="device-qr-dark" />
            </svg>
            <p className="device-left" role="timer" title="The code works for one login only, and only for this long.">Good for one login · {timeLeft(left)} left</p>
            <div className="device-buttons">
              {canCopy && (
                <button onClick={copy}
                        title="Copies the link. Whoever opens it first, within the time left, is logged in, so send it only to yourself.">
                  {copied ? 'Copied' : 'Copy link'}
                </button>
              )}
              {canShare && (
                <button onClick={share} title="Sends the link with this device's share menu, for example to yourself. Whoever opens it first is logged in.">Share…</button>
              )}
              <button onClick={fresh} disabled={busy} title="Makes a new one-time code; the one shown now stops working.">
                {busy && <span className="spinner" />}
                New code
              </button>
            </div>
            <code className="device-link-text muted small" title={link}>{link}</code>
          </div>
        )}
        {loaded && address && !form && (live || used || code) && (
          <p className="muted small device-opens">
            Opens at <strong title={`The link opens at ${address}`}>{address}</strong> · <button className="link" onClick={change} title={whenToChange}>Change</button>
          </p>
        )}
        {form && (
          <form className="device-address" onSubmit={save}>
            {needsAddress && (
              <p className="warning small device-local" title={localTitle}>⚠ This page is at localhost, which a phone can’t open.</p>
            )}
            <label title={whenToChange}>
              <span>Address your phone opens Branch Space at</span>
              <input className="plain" type="url" inputMode="url" spellCheck={false} autoComplete="off" autoFocus={editing || asking}
                     value={draft} placeholder={EXAMPLE} onChange={(e) => setDraft(e.target.value)} />
            </label>
            {problem && <p className="error small">{problem}</p>}
            <div className="device-buttons">
              <button type="submit" className={needsAddress ? 'primary' : undefined} disabled={saving || (!draft.trim() && !publicUrl)}
                      title="Saves it as Branch Space's public address, for every browser. An empty address clears it.">
                {saving && <span className="spinner" />}
                Save
              </button>
              <button type="button" onClick={() => { setEditing(false); setAsking(false); setProblem(null); }} disabled={saving}>Cancel</button>
            </div>
          </form>
        )}
      </div>
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}
