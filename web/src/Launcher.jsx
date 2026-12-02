import { useCallback, useEffect, useRef, useState } from 'react';
import { api, projectPage } from './api.js';
import { CustomiseCard } from './Customise.jsx';
import { MyVersionNotice } from './MyVersion.jsx';
import { AccountPicker, AccountsDialog } from './Accounts.jsx';
import { usePhone } from './Window.jsx';

// The start screen: open a project folder on this computer, or download one from a remote repository. Projects
// already open are listed first; opening another one keeps them open. Each project shows the Claude account it uses
// and can switch to another (see Accounts.jsx).

const nameFromUrl = (url) =>
  url.trim().replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\.git$/i, '').split(/[/:]/).pop() || '';

export default function Launcher() {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [opening, setOpening] = useState(null);
  const [browsing, setBrowsing] = useState(false);
  const [managingAccounts, setManagingAccounts] = useState(false);

  useEffect(() => {
    document.title = 'Branch Space';
    api('/api/launcher')
      .then(setInfo)
      .catch((e) => setError(e.message));
  }, []);

  // A project's Claude account changed: show it on both lists (a project can be open and recent).
  const accountChanged = (folder, account) =>
    setInfo((i) => ({
      ...i,
      open: i.open.map((p) => (p.path === folder ? { ...p, account } : p)),
      recent: i.recent.map((r) => (r.path === folder ? { ...r, account } : r)),
    }));
  // The list of accounts changed (one added or removed): projects that used a removed one are back on "Default".
  const accountsChanged = (accounts) => {
    if (!accounts) return;
    const ids = new Set(accounts.map((a) => a.id));
    const keep = (p) => (ids.has(p.account) ? p : { ...p, account: 'default' });
    setInfo((i) => ({ ...i, accounts, open: i.open.map(keep), recent: i.recent.map(keep) }));
  };
  const picker = (p) => (
    <AccountPicker path={p.path} value={p.account} accounts={info.accounts} onManage={() => setManagingAccounts(true)}
                   onChanged={(id) => accountChanged(p.path, id)} className="recent-account" />
  );

  // A project is open: go to its page.
  const goTo = useCallback((opened) => {
    setOpening(opened.name);
    window.location.assign(projectPage(opened.id));
  }, []);

  const openFolder = async (folder, confirmNoRemote = false) => {
    setError(null);
    try {
      setOpening(folder.split('/').pop());
      const res = await api('/api/launcher/open', { path: folder, confirmNoRemote });
      if (res.confirm === 'no-remote') {
        setOpening(null);
        if (window.confirm(`${res.message}\n\nOpen it anyway?`)) openFolder(res.path, true);
        return;
      }
      goTo(res.opened);
    } catch (e) {
      setOpening(null);
      setError(e.message);
    }
  };

  if (opening) return <div className="splash">Opening {opening}…</div>;
  if (!info) return <div className="splash">{error ? `Can't reach Branch Space: ${error}` : 'Starting Branch Space…'}</div>;

  const problems = info.checks.filter((c) => !c.ok || c.warn);
  // After the Claude accounts window closes, ask again whether everything is signed in (one may have been just now).
  const closeAccounts = () => {
    setManagingAccounts(false);
    if (info.checks.some((c) => c.accounts)) {
      api('/api/launcher')
        .then((fresh) => setInfo((i) => ({ ...i, checks: fresh.checks })))
        .catch(() => {});
    }
  };

  return (
    <div className="launcher">
      <header className="launcher-head">
        <h1><span className="logo">⟿</span> Branch Space</h1>
        <p className="muted">Choose a project to work on.</p>
        <ul className="checks">
          {info.checks.map((c) => (
            <li key={c.label} className={c.warn ? 'warn' : c.ok ? 'ok' : 'bad'} title={c.message}>
              <span className="mark">{c.warn ? 'i' : c.ok ? '✓' : '!'}</span> <b>{c.label}</b>
              {c.ok && !c.warn && <span className="muted"> · {c.message}</span>}
            </li>
          ))}
        </ul>
        {problems.map((c) => (
          <p key={c.label} className={c.warn ? 'check-note' : 'problem'}>
            {c.message}
            {c.accounts && (
              <>
                {' '}
                <button className="link" onClick={() => setManagingAccounts(true)}>Open Claude accounts…</button>
              </>
            )}
          </p>
        ))}
        {error && <p className="problem">{error}</p>}
        <p className="muted small">
          Each project uses a Claude account, chosen next to it below.{' '}
          <button className="link" onClick={() => setManagingAccounts(true)}>Claude accounts…</button>
        </p>
      </header>
      {managingAccounts && <AccountsDialog onClose={closeAccounts} onChanged={accountsChanged} />}

      {info.open.length > 0 && (
        <section className="card open-now">
          <h2>Open now</h2>
          <p className="muted">These projects are open in Branch Space. Each has its own page, so you can keep them in separate tabs.</p>
          <ul className="recent">
            {info.open.map((p) => (
              <li key={p.id} className="recent-row">
                <a className="recent-item" href={projectPage(p.id)} title={p.path}>
                  <span className="recent-name">{p.name}</span>
                  <span className="recent-path">{p.busy > 0 ? `Claude is working (${p.busy})` : (p.remote ?? p.path)}</span>
                </a>
                {picker(p)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="launcher-cards">
        <section className="card">
          <h2>Open a project on this computer</h2>
          <p className="muted">A folder with a git project in it, ideally connected to GitHub.</p>
          {info.recent.length > 0 && (
            <>
              <h3>Recent</h3>
              <ul className="recent">
                {info.recent.map((r) => (
                  <li key={r.path} className="recent-row">
                    <button className="recent-item" disabled={!r.exists} onClick={() => (r.openId ? goTo({ id: r.openId, name: r.name }) : openFolder(r.path))} title={r.path}>
                      <span className="recent-name">{r.name}{r.openId && <span className="open-badge">open</span>}</span>
                      <span className="recent-path">{r.exists ? (r.remote ?? 'no remote repository') : 'folder no longer there'}</span>
                    </button>
                    {r.exists && picker(r)}
                  </li>
                ))}
              </ul>
            </>
          )}
          {browsing ? (
            <FolderBrowser start={info.recent[0]?.path ? info.recent[0].path.replace(/\/[^/]+$/, '') : null} onOpen={openFolder} onClose={() => setBrowsing(false)} />
          ) : (
            <button className="primary wide" onClick={() => setBrowsing(true)}>Choose a folder…</button>
          )}
        </section>

        <CloneCard defaultParent={info.cloneParent} initialClone={info.clone} onOpened={goTo} />
      </div>

      <div className="launcher-cards customise-row">
        <MyVersionNotice />
        <CustomiseCard customisation={info.customisation} />
      </div>
    </div>
  );
}

function FolderBrowser({ start, onOpen, onClose }) {
  const [dir, setDir] = useState(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState(null);

  const go = useCallback(async (p) => {
    try {
      const data = await api(`/api/launcher/browse${p ? `?path=${encodeURIComponent(p)}` : ''}`);
      setDir(data);
      setTyped(data.path);
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    go(start);
  }, [go, start]);

  if (!dir) return <p className="muted">{error ?? 'Loading folders…'}</p>;
  return (
    <div className="browser">
      <form
        className="browser-path"
        onSubmit={(e) => {
          e.preventDefault();
          go(typed);
        }}
      >
        <button type="button" onClick={() => dir.parent && go(dir.parent)} disabled={!dir.parent} title="Up one folder">↑</button>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} aria-label="Folder" />
        <button type="button" onClick={() => go(dir.home)} title="Home folder">⌂</button>
      </form>
      {error && <p className="problem small">{error}</p>}
      {dir.isRepo && (
        <button className="primary wide" onClick={() => onOpen(dir.path)}>Open this project</button>
      )}
      <ul className="folders">
        {dir.folders.length === 0 && <li className="muted small">No folders here.</li>}
        {dir.folders.map((f) => (
          <li key={f.path} className={f.isRepo ? 'repo' : ''}>
            <button className="folder" onClick={() => go(f.path)}>
              <span className="icon">{f.isRepo ? '◆' : '▸'}</span> {f.name}
            </button>
            {f.isRepo && <button className="open" onClick={() => onOpen(f.path)}>Open</button>}
          </li>
        ))}
      </ul>
      <p className="muted small">◆ marks git projects. <button className="link" onClick={onClose}>Close</button></p>
    </div>
  );
}

function CloneCard({ defaultParent, initialClone, onOpened }) {
  const phone = usePhone();
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState(defaultParent);
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [clone, setClone] = useState(initialClone);
  const [error, setError] = useState(null);
  const timer = useRef(null);

  const effectiveName = nameTouched ? name : nameFromUrl(url);
  const busy = clone?.status === 'cloning';

  const poll = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        const res = await api('/api/launcher/clone');
        setClone(res.clone);
        if (res.clone?.status === 'done' && res.clone.opened) return onOpened(res.clone.opened);
        if (res.clone?.status === 'cloning') poll();
      } catch {
        poll(); // try again
      }
    }, 500);
  }, [onOpened]);

  useEffect(() => {
    if (initialClone?.status === 'cloning') poll();
    return () => clearTimeout(timer.current);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api('/api/launcher/clone', { url, parent, name: effectiveName });
      if (res.opened) return onOpened(res.opened);
      setClone(res.clone);
      poll();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <section className="card">
      <h2>Download a project</h2>
      <p className="muted">Make a copy of a repository from GitHub (or another git server) on this computer, and open it.</p>
      <form onSubmit={submit}>
        <label>
          Repository address
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/owner/project  or  owner/project"
            spellCheck={false}
            disabled={busy}
            autoFocus={!phone} // on a phone, focusing it opens the keyboard over the start screen
          />
        </label>
        <label>
          Save it in
          <input value={parent} onChange={(e) => setParent(e.target.value)} spellCheck={false} disabled={busy} />
        </label>
        <label>
          Folder name
          <input
            value={effectiveName}
            onChange={(e) => {
              setNameTouched(true);
              setName(e.target.value);
            }}
            spellCheck={false}
            disabled={busy}
          />
        </label>
        {busy && <p className="activity"><span className="spinner" />{clone.progress}</p>}
        {clone?.status === 'failed' && <p className="problem">{clone.error}</p>}
        {error && <p className="problem">{error}</p>}
        <button type="submit" className="primary wide" disabled={busy || !url.trim() || !effectiveName.trim()}>
          {busy ? 'Downloading…' : 'Download and open'}
        </button>
      </form>
    </section>
  );
}
