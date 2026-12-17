import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, projectPage, projectIdFromPath } from './api.js';
import { CustomiseDialog, customiseLabel, openCustomisation, suggestionWaiting } from './Customise.jsx';
import { WaitingWarning } from './Suggest.jsx';
import { recentRows } from './recentProjects.js';

// Several projects can be open at once, each on its own page (and so in its own browser tab if you like).

/**
 * The project menu in the top bar: which projects are open, whether Claude is working in them, and a quick way to
 * go to one, open another or close this one.
 */
export function ProjectSwitcher({ current, projects, busyHere, onClose, onPutOnGithub }) {
  const [open, setOpen] = useState(false);
  const [customisation, setCustomisation] = useState(null);
  const [askCustomise, setAskCustomise] = useState(false);
  const [warnWaiting, setWarnWaiting] = useState(false);
  const [freshCustomise, setFreshCustomise] = useState(false);
  const [customiseError, setCustomiseError] = useState(null);
  // 'projects': the open projects and the menu's actions; 'another': "Open another project…" (see OpenAnother).
  const [view, setView] = useState('projects');
  const ref = useRef(null);
  const menuRef = useRef(null);

  // On a narrow screen the menu starts at the project's name, so a wider view (Open another project…) can run off the
  // screen's right edge: slide it back left by as much as it overhangs.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    menu.style.transform = '';
    const over = menu.getBoundingClientRect().right - (document.documentElement.clientWidth - 12);
    if (over > 0) menu.style.transform = `translateX(-${Math.ceil(over)}px)`;
  });

  // Whether a customisation of Branch Space is in progress, for the menu's "Customise" item.
  useEffect(() => {
    if (!open) return;
    setView('projects'); // the menu always opens on its list
    setCustomiseError(null);
    api('/api/launcher/customise')
      .then((res) => setCustomisation(res.customisation))
      .catch(() => setCustomisation(null));
  }, [open]);

  const customise = async () => {
    setCustomiseError(null);
    if (suggestionWaiting(customisation)) {
      setOpen(false);
      setWarnWaiting(true);
      return;
    }
    if (!customisation.inProgress) {
      setOpen(false);
      setAskCustomise(true);
      return;
    }
    if (customisation.openId === current.id) return setOpen(false); // this page is the customisation
    try {
      await openCustomisation();
    } catch (err) {
      setCustomiseError(err.message);
    }
  };

  useEffect(() => {
    if (!open) return;
    const away = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const others = projects.filter((p) => p.id !== current.id);
  const busyElsewhere = others.filter((p) => p.busy > 0).length;

  return (
    <span className="project-switcher" ref={ref}>
      <button
        className={`fit project-button${open ? ' active' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title={`${current.path}\nClick to switch to another project, open one or close this one`}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {current.name}
        {others.length > 0 && <span className="project-count"> +{others.length}</span>}
        {busyHere > 0 && <span className="busy-dot" title="Claude is working in this project" />}
        {busyElsewhere > 0 && <span className="busy-dot" title="Claude is working in another open project" />}
        <span className="caret">▾</span>
      </button>
      {open && view === 'another' && (
        <div className="project-menu" role="menu" ref={menuRef}>
          <OpenAnother openPaths={projects.map((p) => p.path)} onBack={() => setView('projects')} />
        </div>
      )}
      {open && view === 'projects' && (
        <div className="project-menu" role="menu" ref={menuRef}>
          <p className="menu-heading">Open projects</p>
          <ul>
            <li className="here">
              <span className="project-name">{current.name}</span>
              <span className="project-note">
                this page{busyHere > 0 && ` · Claude is working (${busyHere})`}
              </span>
            </li>
            {others.map((p) => (
              <li key={p.id}>
                <a className="project-link" href={projectPage(p.id)} title={p.remote ?? p.path} role="menuitem">
                  <span className="project-name">{p.name}</span>
                  <span className="project-note">{p.busy > 0 ? `Claude is working (${p.busy})` : 'idle'}</span>
                </a>
                <a className="new-tab" href={projectPage(p.id)} target="_blank" rel="noreferrer" title="Open in a new tab">↗</a>
              </li>
            ))}
          </ul>
          <div className="menu-actions">
            <button className="menu-action" onClick={() => setView('another')} aria-haspopup="menu"
                    title="Open one of your recent projects, a folder on this computer, a download from GitHub or a new project. This project stays open: the other one opens beside it.">
              Open another project…
            </button>
            {current.onlyHere && onPutOnGithub && (
              <button
                className="menu-action"
                onClick={() => {
                  setOpen(false);
                  onPutOnGithub();
                }}
                title="This project is only on this computer. Make a copy of it on your GitHub account (private or public), so it is backed up and Claude's work can go in as PRs."
              >
                Put it on GitHub…
              </button>
            )}
            {customisation && (
              <button
                className="menu-action"
                onClick={customise}
                title={
                  customisation.inProgress
                    ? `Open your copy of Branch Space (${customisation.path}) to carry on changing it`
                    : 'Change Branch Space itself, in a copy of its code kept just for this'
                }
              >
                {customiseLabel(customisation)}
              </button>
            )}
            {customiseError && <p className="problem small">{customiseError}</p>}
            <button
              className="menu-action"
              onClick={() => {
                setOpen(false);
                onClose();
              }}
              disabled={busyHere > 0}
              title={
                busyHere > 0
                  ? 'Claude is still working in this project. Wait for it to finish (or stop it) before closing it.'
                  : 'Stop showing this project. Nothing is deleted; you can open it again from the start screen.'
              }
            >
              Close this project
            </button>
          </div>
        </div>
      )}
      {askCustomise && (
        <CustomiseDialog onCancel={() => setAskCustomise(false)} onStarted={() => openCustomisation({ fresh: freshCustomise })} />
      )}
      {warnWaiting && (
        <WaitingWarning
          suggestion={customisation.suggestion}
          inProgress={customisation.inProgress && customisation.openId !== current.id}
          onCancel={() => setWarnWaiting(false)}
          onOpen={() => openCustomisation()}
          onStartAnyway={() => {
            setWarnWaiting(false);
            setFreshCustomise(!!customisation.inProgress);
            setAskCustomise(true);
          }}
        />
      )}
    </span>
  );
}

/**
 * What "Open another project…" in the project menu shows in place of the menu: it says the other project opens beside
 * this one (this one stays open, listed in the menu), lists the recent projects that aren't open to open with one
 * click, and links to the start screen's three ways in (a folder on this computer, a download, a new project).
 * `openPaths`: the folders of the projects open now.
 */
function OpenAnother({ openPaths, onBack }) {
  const [rows, setRows] = useState(null);
  const [opening, setOpening] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/launcher')
      .then((info) => live && setRows(recentRows(info, true).rows.filter((r) => !r.open && r.exists && !openPaths.includes(r.path)).slice(0, 5)))
      .catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const openIt = async (row, confirmNoRemote = false) => {
    setError(null);
    setOpening(row.path);
    try {
      const res = await api('/api/launcher/open', { path: row.path, confirmNoRemote });
      if (res.confirm === 'no-remote') {
        setOpening(null);
        if (window.confirm(`${res.message}\n\nOpen it anyway?`)) openIt(row, true);
        return;
      }
      if (res.confirm) return window.location.assign(projectPage(null)); // not a project yet: the start screen asks about it
      window.location.assign(projectPage(res.opened.id));
    } catch (e) {
      setOpening(null);
      setError(e.message);
    }
  };

  return (
    <>
      <button className="menu-action menu-back" onClick={onBack}>← Back to open projects</button>
      <p className="menu-heading">Open another project</p>
      <p className="project-menu-note small muted">
        It opens beside this one: this project stays open, and you can come back to it from this menu.
      </p>
      {rows === null && !error && <p className="project-menu-note small muted">Loading your recent projects…</p>}
      {rows?.length === 0 && <p className="project-menu-note small muted">No other recent projects.</p>}
      {rows?.length > 0 && (
        <>
          <p className="menu-heading">Recent projects</p>
          <ul>
            {rows.map((r) => (
              <li key={r.path}>
                <button className="project-link" onClick={() => openIt(r)} disabled={!!opening} title={r.remote ?? r.path} role="menuitem">
                  <span className="project-name">{r.name}</span>
                  <span className="project-note">{opening === r.path ? 'Opening…' : r.remote ?? r.path}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p className="problem small project-menu-note">{error}</p>}
      <div className="menu-actions">
        <p className="menu-heading">Something else</p>
        <a className="menu-action" href={`${projectPage(null)}#open`} title="Pick a project folder on this computer">Browse for a project folder…</a>
        <a className="menu-action" href={`${projectPage(null)}#download`} title="Copy a project from GitHub (or another git server) onto this computer">Download a project from GitHub…</a>
        <a className="menu-action" href={`${projectPage(null)}#new`} title="Make a new, empty project for Claude to build">Start a new project…</a>
        <a className="menu-action" href={projectPage(null)} target="_blank" rel="noreferrer" title="Opens the start screen in a new tab">Start screen, in a new tab ↗</a>
      </div>
    </>
  );
}

/** Shown when the project on this page isn't open any more (closed in another tab). */
export function ProjectClosed({ name, error }) {
  const [problem, setProblem] = useState(null);
  const reopen = async () => {
    try {
      await api('/api/projects/reopen', { id: projectIdFromPath() });
      window.location.reload();
    } catch (err) {
      setProblem(err.message);
    }
  };
  return (
    <div className="splash closed-project">
      <p>{name ? `${name} is no longer open in Branch Space.` : "This project isn't open in Branch Space."}</p>
      {(problem || (!name && error)) && <p className="problem">{problem || error}</p>}
      <p>
        <button className="primary" onClick={reopen}>Open it again</button>{' '}
        <a className="button-like" href={projectPage(null)}>Start screen</a>
      </p>
    </div>
  );
}
