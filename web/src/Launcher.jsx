import { useCallback, useEffect, useRef, useState } from 'react';
import { Logo } from './Logo.jsx';
import { api, projectPage } from './api.js';
import { CustomiseCard } from './Customise.jsx';
import { AccountPicker, AccountsDialog, usableAccounts } from './Accounts.jsx';
import { usePhone } from './Window.jsx';
import { GithubVisibility } from './PutOnGithub.jsx';
import { GithubSignIn } from './GithubSignIn.jsx';
import { CHOICES, choiceFromHash, downloadBlocked, hashFor, initialChoice, joinFolder, newProjectBlocked } from './launcherChoice.js';
import { recentLine, recentRows } from './recentProjects.js';

// The start screen: recent projects (the open ones first) are listed at the top, one click opens one; below them are
// three choices (open a project folder on this computer, download one from a remote repository, or start a new one,
// optionally also put on GitHub), and picking one shows its own view (see launcherChoice.js). A chosen folder that
// isn't a project yet can be made one. Opening another project keeps the open ones open. Each project shows the Claude
// account it uses and can switch to another when there is more than one (see Accounts.jsx).

const nameFromUrl = (url) =>
  url.trim().replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\.git$/i, '').split(/[/:]/).pop() || '';

export default function Launcher() {
  const [info, setInfo] = useState(null);
  // Whether the app runs a customised version (or a branch of it), for the customisation card: undefined until answered.
  const [myVersion, setMyVersion] = useState(undefined);
  const loadMyVersion = useCallback(() => {
    api('/api/update/my-version')
      .then((res) => setMyVersion(res.myVersion ?? null))
      .catch(() => setMyVersion(null));
  }, []);
  const [error, setError] = useState(null);
  const [opening, setOpening] = useState(null);
  const [showAll, setShowAll] = useState(false); // the whole recent list, not only the first few
  const [managingAccounts, setManagingAccounts] = useState(false);
  const [github, setGithub] = useState(null); // can a new project go on GitHub: { ready } or { ready: false, problem, help }
  const [checkingGithub, setCheckingGithub] = useState(false);
  const checkGithub = useCallback(() => {
    setCheckingGithub(true);
    api('/api/launcher/github')
      .then(setGithub)
      .catch(() => setGithub({ ready: false }))
      .finally(() => setCheckingGithub(false));
  }, []);
  const [askMake, setAskMake] = useState(null); // a chosen folder that isn't a project yet: { path, name, message }
  const [madeNote, setMadeNote] = useState(null); // made, but GitHub didn't work: { opened, message }
  const [choice, setChoice] = useState(() => choiceFromHash(window.location.hash)); // 'open' | 'download' | 'new' | null
  const phone = usePhone();

  // The chosen view is kept in the address after "#", so the browser's Back button returns to the three choices.
  const choose = useCallback((next) => {
    const url = `${window.location.pathname}${window.location.search}${hashFor(next)}`;
    if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.pushState(null, '', url);
    setChoice(next);
    setError(null);
    window.scrollTo?.(0, 0);
  }, []);
  useEffect(() => {
    const back = () => setChoice(choiceFromHash(window.location.hash));
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);

  useEffect(() => {
    document.title = 'Branch Space';
    api('/api/launcher')
      .then((fresh) => {
        setInfo(fresh);
        // A download still running (started before this page loaded) shows its progress.
        setChoice((c) => initialChoice({ hash: hashFor(c), clone: fresh.clone }));
      })
      .catch((e) => setError(e.message));
    checkGithub();
    loadMyVersion();
  }, [checkGithub, loadMyVersion]);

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
  // Only worth a choice when there is more than one account to pick from.
  const picker = (p) => (usableAccounts(info.accounts)?.length ?? 0) > 1 && (
    <AccountPicker path={p.path} value={p.account} accounts={info.accounts} quiet
                   onChanged={(id) => accountChanged(p.path, id)} className="recent-account" />
  );

  // "Remove from list" on a recent project: take it off the list (the folder is not touched).
  const forgetRecent = async (r) => {
    setError(null);
    try {
      await api('/api/launcher/forget-recent', { path: r.path });
      setInfo((i) => ({ ...i, recent: i.recent.filter((x) => x.path !== r.path) }));
    } catch (e) {
      setError(e.message);
    }
  };

  // The Close button on an open project: close it here, then show the lists as they are now.
  const [closingId, setClosingId] = useState(null);
  const closeOpen = async (r) => {
    setError(null);
    setClosingId(r.id);
    try {
      await api(`/api/p/${encodeURIComponent(r.id)}/close`, {});
      const fresh = await api('/api/launcher');
      setInfo((i) => ({ ...i, open: fresh.open, recent: fresh.recent }));
    } catch (e) {
      setError(e.message);
    } finally {
      setClosingId(null);
    }
  };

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
      if (res.confirm === 'make-project') {
        // Not a project yet: ask before making it one (with the choice of also putting it on GitHub).
        setOpening(null);
        setAskMake(res);
        return;
      }
      goTo(res.opened);
    } catch (e) {
      setOpening(null);
      setError(e.message);
    }
  };

  // A project was made (new, or from a folder): go to it, unless putting it on GitHub didn't work; then say why first.
  const made = (res) => {
    setAskMake(null);
    if (res.github && !res.github.ok) setMadeNote({ opened: res.opened, message: res.github.message });
    else goTo(res.opened);
  };

  if (opening) return <div className="splash">Opening {opening}…</div>;
  if (!info) return <div className="splash">{error ? `Can't reach Branch Space: ${error}` : 'Starting Branch Space…'}</div>;

  const shown = recentRows(info, showAll);
  // The three ways to start (below the recent projects; on a phone above them, compact: icon and short title).
  const choiceTiles = (
    <section className={`launcher-choices${phone ? ' compact' : ''}`} aria-label="What would you like to do?">
      <h2>{phone ? 'Open, download or start a project' : shown.rows.length > 0 ? 'Or work on another project' : 'What would you like to do?'}</h2>
      <div className="choice-tiles">
        {CHOICES.map((c) => (
          <button key={c.id} className={`choice-tile choice-${c.id}`} onClick={() => choose(c.id)} title={phone ? `${c.title}: ${c.blurb}` : undefined}>
            <span className="choice-icon" aria-hidden="true">{c.icon}</span>
            <span className="choice-title">{phone ? c.short : c.title}</span>
            {!phone && <span className="choice-blurb">{c.blurb}</span>}
          </button>
        ))}
      </div>
    </section>
  );

  const problems = info.checks.filter((c) => !c.ok || c.warn);
  const blocked = info.checks.some((c) => !c.ok);
  // Beside "Claude accounts…": how many there are to pick from, or that none is signed in (Claude can't work then).
  const accountCount = usableAccounts(info.accounts)?.length ?? 0;
  const noAccount = info.checks.find((c) => c.accounts && !c.ok);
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
        <h1><Logo /> Branch Space</h1>
        {/* (Only on the first view: a chosen view says what it is for in its own card.) */}
        {choice === null && <p className="muted">Choose a project to work on.</p>}
        {/* What the app found out about this computer and the Claude accounts, in one card. The accounts come first in
            the markup and float to the right, so opening the status's details never moves the button. */}
        <section className="launcher-computer" aria-label="This computer">
          <h3>This computer</h3>
          <div className="computer-row">
            <div className="computer-accounts">
              <button className="accounts-button" onClick={() => setManagingAccounts(true)}
                      title={`Sign in to a Claude account, add another (personal or team) or remove one. ${accountCount > 1 ? 'Each project below shows the account it uses and can switch to another.' : 'With more than one account, each project can use its own.'}`}>
                Claude accounts…
              </button>
              {noAccount ? (
                <span className="status-chip bad" title={noAccount.message}><span className="mark">!</span> none signed in</span>
              ) : accountCount > 1 && (
                <span className="accounts-count muted small" title="Accounts projects can use (those still waiting for their sign-in aren't counted)">{accountCount} accounts</span>
              )}
            </div>
            {/* Closed: one line of chips. Open: the same checks in detail, in place of the chips. */}
            <details className="launcher-status" open={blocked || undefined}>
              <summary title="What Branch Space found on this computer: click for details">
                <b>Status</b>
                {info.checks.map((c) => (
                  <span key={c.label} className={`status-chip ${c.warn ? 'warn' : c.ok ? 'ok' : 'bad'}`} title={c.message}>
                    <span className="mark">{c.warn ? 'i' : c.ok ? '✓' : '!'}</span> {c.label}
                  </span>
                ))}
                {info.testCopy && <span className="my-version-tag test-copy">test copy</span>}
              </summary>
              <ul className="checks">
                {info.checks.map((c) => (
                  <li key={c.label} className={c.warn ? 'warn' : c.ok ? 'ok' : 'bad'} title={c.message}>
                    <span className="mark">{c.warn ? 'i' : c.ok ? '✓' : '!'}</span> <b>{c.label}</b>
                    {c.ok && !c.warn && <span className="muted"> · {c.message}</span>}
                  </li>
                ))}
              </ul>
              {problems.filter((c) => c.warn).map((c) => <p key={c.label} className="check-note">{c.message}</p>)}
              {info.testCopy && (
                <p className="muted small launcher-test-copy">
                  <span className="my-version-tag test-copy">test copy</span> Keeps everything it saves in <code>{info.testCopy.home}</code>,
                  apart from your main Branch Space. The projects are still the real ones: branches Claude makes and merges here are real.
                </p>
              )}
            </details>
          </div>
          {/* A check that failed stays in sight: the app can't work without it. */}
          {problems.filter((c) => !c.warn).map((c) => (
            <p key={c.label} className="problem">
              {c.message}
              {c.accounts && (
                <>
                  {' '}
                  <button className="link" onClick={() => setManagingAccounts(true)}>Open Claude accounts…</button>
                </>
              )}
            </p>
          ))}
        </section>
        {error && <p className="problem">{error}</p>}
      </header>
      {managingAccounts && <AccountsDialog onClose={closeAccounts} onChanged={accountsChanged} />}

      {/* On a phone the three ways to start come first, compact, so none is below the fold. */}
      {choice === null && phone && choiceTiles}

      {choice === null && shown.rows.length > 0 && (
        <section className="card open-now recent-projects">
          <h2 title="The projects open now come first, marked open (the same ones a project's menu lists at its top), then the ones you opened before.">Recent projects</h2>
          <ul className="recent">
            {/* One card per project: its name and place open it; its own buttons (account, Close or Remove from list)
                share a row beside it (under it on a phone). */}
            {shown.rows.map((r) => (
              <li key={r.key} className={`recent-row${r.exists ? '' : ' gone'}`}>
                {r.open ? (
                  <a className="recent-item" href={projectPage(r.id)} title={`${r.path}\nAlready open in Branch Space: click to go to it`}>
                    <span className="recent-name">{r.name}<span className="open-badge" title="Already open in Branch Space: click to go to it, or press Close to close it">open</span></span>
                    <span className="recent-path">{recentLine(r)}</span>
                  </a>
                ) : (
                  <button className="recent-item" disabled={!r.exists} onClick={() => openFolder(r.path)}
                          title={r.exists ? `${r.path}\nClick to open it` : `${r.path}\nThis folder is no longer there`}>
                    <span className="recent-name">{r.name}</span>
                    <span className="recent-path">{recentLine(r)}</span>
                  </button>
                )}
                <div className="recent-actions">
                  {r.exists && picker(r)}
                  {r.open ? (
                    <button className="recent-close" disabled={closingId === r.id || r.busy > 0}
                            aria-label={r.busy > 0 ? `Close ${r.name} (off: work is still running there)` : `Close ${r.name}`}
                            title={r.busy > 0
                              ? `${r.busy > (r.commands ?? 0) ? 'Claude is still working in this project' : 'Jobs still run in this project'}. Close doesn't stop it, so it is off until that has finished (or you stop it in the project).`
                              : 'Close this project here. Nothing is running in it, so nothing is stopped, and nothing is deleted; you can open it again from this list.'}
                            onClick={() => closeOpen(r)}>{closingId === r.id ? 'Closing…' : 'Close'}</button>
                  ) : r.recent && (
                    <button className="recent-forget" aria-label={`Remove ${r.name} from this list`}
                            title="Remove from this list. Nothing is deleted or stopped: the folder stays as it is." onClick={() => forgetRecent(r)}>Remove from list</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {shown.hidden > 0 && (
            <button className="link recent-show-all" onClick={() => setShowAll(true)}>Show all ({shown.hidden} more)</button>
          )}
          {showAll && (
            <button className="link recent-show-all" onClick={() => setShowAll(false)}>Show fewer</button>
          )}
        </section>
      )}

      {madeNote && (
        <section className="card open-now made-note">
          <h2>Your project is ready</h2>
          <p className="problem">{madeNote.message}</p>
          <p className="muted">You can still work on it here, on this computer.</p>
          <button className="primary" onClick={() => goTo(madeNote.opened)}>Go to {madeNote.opened.name}</button>
        </section>
      )}

      {askMake && (
        <MakeProjectAsk ask={askMake} github={github} onCheckGithub={checkGithub} checkingGithub={checkingGithub} onMade={made} onCancel={() => setAskMake(null)} />
      )}

      {choice === null ? (
        !phone && choiceTiles
      ) : (
        <div className={`launcher-detail choice-${choice}`}>
          <button className="link choice-back" onClick={() => choose(null)}>← All choices</button>
          {choice === 'open' && (
            <section className="card">
              <h2>Open a project on this computer</h2>
              <p className="muted">Pick a folder with a git project in it, ideally connected to GitHub.</p>
              <FolderBrowser start={info.recent[0]?.path ? info.recent[0].path.replace(/\/[^/]+$/, '') : null} onOpen={openFolder} />
            </section>
          )}
          {choice === 'download' && (
            // The download's progress is kept here too, so going back to the choices and returning still shows it.
            <CloneCard defaultParent={info.cloneParent} initialClone={info.clone} onOpened={goTo}
                       onClone={(clone) => setInfo((i) => ({ ...i, clone }))} />
          )}
          {choice === 'new' && <NewProjectCard defaultParent={info.cloneParent} github={github} onCheckGithub={checkGithub} checkingGithub={checkingGithub} onMade={made} />}
        </div>
      )}

      {choice === null && (
        <div className="launcher-cards customise-row">
          {/* Shown once both are known, so it doesn't change from "customise" to "running your version" as it loads. */}
          {myVersion !== undefined && (
            <CustomiseCard
              customisation={info.customisation}
              myVersion={myVersion}
              // Discarded: the card and the list of projects (the copy left it) are shown afresh.
              onChanged={() => {
                api('/api/launcher').then(setInfo).catch((e) => setError(e.message));
                loadMyVersion();
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

// Walks this computer's folders. With `onOpen`, opens a project (or offers, more quietly, to make a plain folder one);
// with `onPick`, chooses a folder (for where a project goes) instead, and `onClose` cancels that.
function FolderBrowser({ start, onOpen, onPick, onClose }) {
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
        <button type="button" onClick={() => dir.parent && go(dir.parent)} disabled={!dir.parent} title="Go up to the parent folder" aria-label="Go up to the parent folder">↑</button>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} aria-label="Folder" />
        <button type="button" onClick={() => go(dir.home)} title="Go to your home folder" aria-label="Go to your home folder">⌂</button>
      </form>
      {error && <p className="problem small">{error}</p>}
      {onPick ? (
        <button className="primary wide" onClick={() => onPick(dir.path)}>Put it in this folder</button>
      ) : dir.isRepo && (
        <button className="primary wide" onClick={() => onOpen(dir.path)}>Open this project</button>
      )}
      <ul className="folders">
        {dir.folders.length === 0 && <li className="muted small">No folders here.</li>}
        {dir.folders.map((f) => (
          <li key={f.path} className={f.isRepo ? 'repo' : ''}>
            <button className="folder" onClick={() => go(f.path)}>
              <span className="icon">{f.isRepo ? '◆' : '▸'}</span> {f.name}
            </button>
            {f.isRepo && !onPick && <button className="open" onClick={() => onOpen(f.path)}>Open</button>}
          </li>
        ))}
      </ul>
      <p className="muted small browser-foot">
        {onPick ? '◆ marks git projects.' : '◆ marks git projects: press Open beside one, or go into it.'}
        {onPick && onClose && <> <button className="link" onClick={onClose}>Cancel</button></>}
        {/* Opening a project is the main action here; making a plain folder one is the less usual way in. */}
        {!onPick && !dir.isRepo && dir.path !== dir.home && dir.parent && (
          <> <button className="link" onClick={() => onOpen(dir.path)}
                     title={`Make ${dir.path} a git project and open it. Branch Space asks before changing anything.`}>Make this folder a project…</button></>
        )}
      </p>
    </div>
  );
}

function CloneCard({ defaultParent, initialClone, onOpened, onClone }) {
  const phone = usePhone();
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState(defaultParent);
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [clone, setCloneHere] = useState(initialClone);
  const setClone = useCallback((c) => {
    setCloneHere(c);
    onClone?.(c);
  }, [onClone]);
  const [error, setError] = useState(null);
  const timer = useRef(null);

  const fromUrl = nameFromUrl(url);
  // Left blank, the folder is named after the repository (the server does the same).
  const effectiveName = (nameTouched && name.trim()) || fromUrl;
  const busy = clone?.status === 'cloning';
  const [picking, setPicking] = useState(false);
  const why = downloadBlocked({ busy, url, name: effectiveName, parent });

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
  }, [onOpened, setClone]);

  useEffect(() => {
    if (initialClone?.status === 'cloning') poll();
    return () => clearTimeout(timer.current);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    if (why) return;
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
      {/* No <form> here: the folder browser has one of its own, and forms can't hold forms. */}
      <div className="new-project" onKeyDown={(e) => e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.target.closest('.browser') && submit()}>
        <label>
          Repository address
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="e.g. https://github.com/owner/project  or  owner/project"
            spellCheck={false}
            disabled={busy}
            autoFocus={!phone} // on a phone, focusing it opens the keyboard over the start screen
          />
        </label>
        <p className="muted small field-note">
          A private repository needs git on this computer to be allowed to read it: sign in with <code>gh auth login</code>,
          or use its SSH address (<code>git@github.com:owner/project</code>) with an SSH key GitHub knows.
        </p>
        <label>
          Save it in
          <span className="pick-folder">
            <input value={parent} onChange={(e) => setParent(e.target.value)} spellCheck={false} disabled={busy} />
            <button type="button" onClick={() => setPicking((p) => !p)} disabled={busy}>Choose…</button>
          </span>
        </label>
        {picking && (
          <FolderBrowser start={parent} onPick={(p) => { setParent(p); setPicking(false); }} onClose={() => setPicking(false)} />
        )}
        <label>
          Folder name <span className="muted small">· left blank, it is named after the repository</span>
          <input
            value={nameTouched ? name : fromUrl}
            onChange={(e) => {
              setNameTouched(true);
              setName(e.target.value);
            }}
            placeholder={fromUrl || 'the repository’s name'}
            spellCheck={false}
            disabled={busy}
          />
        </label>
        {effectiveName && parent.trim() && <p className="muted small field-note">It goes into <code>{joinFolder(parent, effectiveName)}</code>.</p>}
        {busy && <p className="activity"><span className="spinner" />{clone.progress}</p>}
        {clone?.status === 'failed' && <p className="problem">{clone.error}</p>}
        {error && <p className="problem">{error}</p>}
        <button type="button" className="primary wide" onClick={submit} disabled={!!why} title={why ?? `Download ${url.trim()} into ${joinFolder(parent, effectiveName)} and open it`}>
          {busy ? 'Downloading…' : 'Download and open'}
        </button>
      </div>
    </section>
  );
}

// "Also put it on GitHub": ticked by default only when GitHub's command-line tool is installed and signed in
// (`github.ready`); private unless the person picks public. Until the person changes it, it follows `github`.
function useGithubChoice(github) {
  const [touched, setTouched] = useState(false);
  const [on, setOn] = useState(false);
  const [visibility, setVisibility] = useState('private');
  return {
    on: touched ? on : !!github?.ready,
    visibility,
    setOn: (v) => {
      setTouched(true);
      setOn(v);
    },
    setVisibility,
  };
}

function GithubOption({ github, choice, disabled, onCheck, checking }) {
  return (
    <div className="github-option">
      <label className="tick">
        <input type="checkbox" checked={choice.on} disabled={disabled} onChange={(e) => choice.setOn(e.target.checked)} />
        Also put it on GitHub
      </label>
      {choice.on && <GithubVisibility visibility={choice.visibility} onChange={choice.setVisibility} disabled={disabled} />}
      {/* How to get GitHub ready only matters once the person wants it there. */}
      {choice.on && github && !github.ready && (github.problem
        ? <GithubSignIn problem={github.problem} onCheck={onCheck} checking={checking}
                        lead={github.problem === 'signed-out' ? 'To put it on GitHub, sign in to GitHub on this computer first.' : null} />
        : github.help && <p className="check-note small">{github.help}</p>)}
    </div>
  );
}

// Start a new project: a folder with a short README in it, its first version saved, then opened.
function NewProjectCard({ defaultParent, github, onCheckGithub, checkingGithub, onMade }) {
  const [name, setName] = useState('');
  const [parent, setParent] = useState(defaultParent);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const choice = useGithubChoice(github);

  const why = newProjectBlocked({ busy, name, parent });
  const submit = async () => {
    if (why) return;
    setError(null);
    setBusy(true);
    try {
      onMade(await api('/api/launcher/new', { name: name.trim(), parent, github: choice.on, visibility: choice.visibility }));
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };
  const enter = (e) => {
    if (e.key === 'Enter') submit();
  };

  return (
    <section className="card">
      <h2>Start a new project</h2>
      <p className="muted">Make a new, empty project on this computer for Claude to build, and open it.</p>
      {/* No <form> here: the folder browser below has one of its own, and forms can't hold forms. */}
      <div className="new-project">
        <label>
          Project name
          <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={enter} placeholder="e.g. my-project" spellCheck={false} disabled={busy} />
        </label>
        <label>
          Save it in
          <span className="pick-folder">
            <input value={parent} onChange={(e) => setParent(e.target.value)} onKeyDown={enter} spellCheck={false} disabled={busy} />
            <button type="button" onClick={() => setPicking((p) => !p)} disabled={busy}>Choose…</button>
          </span>
        </label>
        {picking && (
          <FolderBrowser start={parent} onPick={(p) => { setParent(p); setPicking(false); }} onClose={() => setPicking(false)} />
        )}
        {parent.trim() && (
          <p className="muted small field-note">
            {name.trim() ? <>It goes into <code>{joinFolder(parent, name.trim())}</code>.</> : <>It goes into a new folder in <code>{parent.trim()}</code>, named after the project.</>}
          </p>
        )}
        <GithubOption github={github} choice={choice} disabled={busy} onCheck={onCheckGithub} checking={checkingGithub} />
        {busy && <p className="activity"><span className="spinner" />{choice.on ? 'Making the project and putting it on GitHub…' : 'Making the project…'}</p>}
        {error && <p className="problem">{error}</p>}
        <button className="primary wide" onClick={submit} disabled={!!why}
                title={why ?? `Make ${joinFolder(parent, name.trim())}${choice.on ? ` and put it on GitHub (${choice.visibility})` : ''}, then open it`}>
          {busy ? 'Making it…' : 'Make and open'}
        </button>
      </div>
    </section>
  );
}

// A chosen folder isn't a project yet: say what making it one does, and do it once the person agrees.
function MakeProjectAsk({ ask, github, onCheckGithub, checkingGithub, onMade, onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const choice = useGithubChoice(github);
  const ref = useRef(null);
  useEffect(() => ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }), []);

  const yes = async () => {
    setError(null);
    setBusy(true);
    try {
      onMade(await api('/api/launcher/make-project', { path: ask.path, github: choice.on, visibility: choice.visibility }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <section className="card open-now make-project-ask" ref={ref}>
      <h2>Make “{ask.name}” a project?</h2>
      <p>{ask.message}</p>
      <GithubOption github={github} choice={choice} disabled={busy} onCheck={onCheckGithub} checking={checkingGithub} />
      {busy && <p className="activity"><span className="spinner" />{choice.on ? 'Making the project and putting it on GitHub…' : 'Making the project…'}</p>}
      {error && <p className="problem">{error}</p>}
      <div className="make-project-buttons">
        <button className="primary" onClick={yes} disabled={busy}>Make it a project and open it</button>
        <button onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </section>
  );
}
