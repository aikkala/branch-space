import { useEffect, useRef, useState } from 'react';
import { api, projectPage, projectIdFromPath } from './api.js';

// Several projects can be open at once, each on its own page (and so in its own browser tab if you like).

/**
 * The project menu in the top bar: which projects are open, whether Claude is working in them, and a quick way to
 * go to one, open another or close this one.
 */
export function ProjectSwitcher({ current, projects, busyHere, onClose }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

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
