import { useEffect, useRef, useState } from 'react';
import { api, projectPage, projectIdFromPath } from './api.js';
import { CustomiseDialog, customiseLabel, openCustomisation, suggestionWaiting } from './Customise.jsx';
import { WaitingWarning } from './Suggest.jsx';

// Several projects can be open at once, each on its own page (and so in its own browser tab if you like).

/**
 * The project menu in the top bar: which projects are open, whether Claude is working in them, and a quick way to
 * go to one, open another or close this one.
 */
export function ProjectSwitcher({ current, projects, busyHere, onClose, linkedCount = 0, onLinks, onEnvironment, onPutOnGithub }) {
  const [open, setOpen] = useState(false);
  const [customisation, setCustomisation] = useState(null);
  const [askCustomise, setAskCustomise] = useState(false);
  const [warnWaiting, setWarnWaiting] = useState(false);
  const [freshCustomise, setFreshCustomise] = useState(false);
  const [customiseError, setCustomiseError] = useState(null);
  const ref = useRef(null);

  // Whether a customisation of Branch Space is in progress, for the menu's "Customise" item.
  useEffect(() => {
    if (!open) return;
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
      {open && (
        <div className="project-menu" role="menu">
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
            <a className="menu-action" href={projectPage(null)} target="_blank" rel="noreferrer" title="Opens the start screen in a new tab">
              Open another project…
            </a>
            {onLinks && (
              <button
                className="menu-action"
                onClick={() => {
                  setOpen(false);
                  onLinks();
                }}
                title="Pick other projects this one uses (for example one in a folder next to it); tasks then use the main line of each, unless you pick another branch"
              >
                Projects this one uses{linkedCount > 0 ? ` (${linkedCount})` : ''}…
              </button>
            )}
            {onEnvironment && (
              <button
                className="menu-action"
                onClick={() => {
                  setOpen(false);
                  onEnvironment();
                }}
                title="Say which Python environment this project uses (uv, pixi, Poetry, a conda environment or a venv), so Claude runs its code that way and never changes your own"
              >
                How the code runs…
              </button>
            )}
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
