import { useEffect, useState } from 'react';
import { Modal } from './Dialogs.jsx';
import { THEMES, loadTheme, saveTheme, themeById } from './themes.js';
import { flowPath, mergePath } from './layout.js';
import { ReportIssueDialog } from './ReportIssue.jsx';
import { loadShowForkPrs, saveShowForkPrs, SHOW_FORK_PRS_EVENT } from './forkPrs.js';

// The Settings window: choices about how Branch Space looks and works: the theme, looking for a newer version of
// the app (the top bar only shows "Update app" once one has been found), and reporting a problem or idea.

/** The theme in use (its full description from themes.js), following changes made in Settings. */
export function useTheme() {
  const [id, setId] = useState(loadTheme);
  useEffect(() => {
    const on = (e) => setId(e.detail);
    window.addEventListener('branch-space-theme', on);
    return () => window.removeEventListener('branch-space-theme', on);
  }, []);
  return themeById(id);
}

/** Whether PRs from someone else's copy of the project are drawn, following changes made in Settings. */
export function useShowForkPrs() {
  const [on, setOn] = useState(loadShowForkPrs);
  useEffect(() => {
    const changed = (e) => setOn(!!e.detail);
    window.addEventListener(SHOW_FORK_PRS_EVENT, changed);
    return () => window.removeEventListener(SHOW_FORK_PRS_EVENT, changed);
  }, []);
  return on;
}

export function SettingsDialog({ onClose, update, checkingUpdate, onCheckUpdate, branch = null }) {
  const current = useTheme();
  const showForkPrs = useShowForkPrs();
  const [reporting, setReporting] = useState(false);
  // "Report an issue" takes the window's place (one window at a time); closing it comes back to Settings.
  if (reporting) return <ReportIssueDialog branch={branch} onClose={() => setReporting(false)} />;
  return (
    <Modal onCancel={onClose} name="settings">
      <div className="settings">
        <h2>Settings</h2>
        <section>
          <h3>Theme</h3>
          <p className="muted">How the picture looks. The theme is kept in this browser and used for every project.</p>
          <div className="theme-list" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button key={t.id} role="radio" aria-checked={current.id === t.id}
                      className={`theme-card${current.id === t.id ? ' on' : ''}`} onClick={() => saveTheme(t.id)}>
                <ThemePreview theme={t} />
                <strong>{t.name}</strong>
                <span className="muted">{t.description}</span>
              </button>
            ))}
          </div>
        </section>
        <section>
          <h3>On the map</h3>
          <label className="setting-toggle">
            <input type="checkbox" checked={showForkPrs} onChange={(e) => saveShowForkPrs(e.target.checked)} />
            <span>
              Show changes other people have suggested from their own copy of the project
              <span className="muted"> — faint lines rising from the bottom of the picture, one for each open PR on GitHub that comes from someone's copy. Kept in this browser.</span>
            </span>
          </label>
        </section>
        {update && <UpdateSection update={update} checking={checkingUpdate} onCheck={onCheckUpdate} />}
        <section>
          <h3>Report an issue</h3>
          <div className="update-row">
            <p className="muted">Found a problem, or have an idea? Tell the people who make Branch Space. You can write it yourself or let Claude write it with you.</p>
            <button onClick={() => setReporting(true)}>Report an issue…</button>
          </div>
        </section>
      </div>
      <div className="actions">
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}

/** "App updates": whether a newer version has been found, and a button to look right now. */
export function UpdateSection({ update, checking, onCheck }) {
  const found = update.available;
  return (
    <section>
      <h3>App updates</h3>
      <div className="update-row">
        <p className={`update-status${found ? ' new' : ''}`}>
          {found
            ? update.restartOnly
              ? 'A newer version is installed. Use “Restart to use the new version” at the top of the page.'
              : 'A newer version is available. Use “Update app” at the top of the page to install it.'
            : update.from === 'github'
              ? 'The app looks for a newer version on GitHub every 15 minutes and shows “Update app” at the top when it finds one.'
              : `The app shows “Update app” at the top when there is a newer version on ${update.branch}.`}
        </p>
        <button onClick={onCheck} disabled={checking}
                title={update.from === 'github' ? 'Look on GitHub for a newer version right now.' : `Look right now for a newer version of the app on ${update.branch}.`}>
          {checking ? 'Checking…' : 'Check for updates'}
        </button>
      </div>
    </section>
  );
}

// A small sample of two branch lines in the theme's colours and shape.
function ThemePreview({ theme }) {
  const main = [{ x: 10, y: 50 }, { x: 170, y: 50 }];
  const side = [{ x: 30, y: 50 }, { x: 140, y: 18 }];
  const lines = [
    { points: main, c: 'var(--c-default)' },
    { points: side, c: 'var(--c-clean)' },
  ];
  return (
    <svg className="theme-preview" data-theme={theme.id} viewBox="0 0 180 70" aria-hidden="true">
      <rect className="preview-bg" width="180" height="70" rx="8" />
      {lines.map((l, i) => {
        const d = flowPath(l.points, theme.shape);
        return (
          <g key={i} className="line" style={{ '--c': l.c }}>
            <path className="glow" d={d} />
            <path className="core" d={d} />
          </g>
        );
      })}
      <path className="merge-strand" d={mergePath({ x: 140, y: 18 }, { x: 160, y: 50 }, theme.shape)} style={{ stroke: 'var(--c-clean)' }} />
      {[40, 100].map((x) => <circle key={x} className="commit" cx={x} cy={50} r={4} style={{ '--c': 'var(--c-default)' }} />)}
      <circle className="commit" cx={110} cy={18} r={4} style={{ '--c': 'var(--c-clean)' }} />
    </svg>
  );
}
