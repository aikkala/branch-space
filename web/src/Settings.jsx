import { useEffect, useState } from 'react';
import { Modal } from './Dialogs.jsx';
import { THEMES, loadTheme, saveTheme, themeById } from './themes.js';
import { flowPath, mergePath } from './layout.js';
import { ReportIssueDialog } from './ReportIssue.jsx';
import { loadShowForkPrs, saveShowForkPrs, SHOW_FORK_PRS_EVENT } from './forkPrs.js';

// The Settings window: choices about how Branch Space looks and works: the theme, whether autopilot carries on by
// itself after Claude's usage limit resets (kept with the project's task list), looking for a newer version of
// the app and installing it once found (the top bar shows "Update app" then too), and reporting a problem or idea.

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

export function SettingsDialog({ onClose, update, checkingUpdate, onCheckUpdate, onUpdate = null, updateBlocked = false, branch = null, autopilot = null, onAutopilot = null }) {
  const current = useTheme();
  const showForkPrs = useShowForkPrs();
  const [reporting, setReporting] = useState(false);
  // "Report an issue" takes the window's place (one window at a time); closing it comes back to Settings.
  if (reporting) return <ReportIssueDialog branch={branch} onClose={() => setReporting(false)} />;
  return (
    <Modal onCancel={onClose} name="settings">
      <div className="settings">
        <h2>Settings</h2>
        <SettingsSection title="Theme" scope="Saved in this browser">
          <p className="muted">How the picture looks, in every project.</p>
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
        </SettingsSection>
        <SettingsSection title="On the map" scope="Saved in this browser">
          <SettingSwitch checked={showForkPrs} onChange={saveShowForkPrs}
                         title="Show changes suggested from other people's copies"
                         hint="Faint lines rise from the bottom of the picture, one for each open PR on GitHub that comes from someone's own copy of the project." />
        </SettingsSection>
        {autopilot && onAutopilot && (
          <SettingsSection title="Autopilot" scope="Saved for this project">
            <SettingSwitch checked={autopilot.resumeAfterLimit !== false}
                           onChange={(on) => onAutopilot({ resumeAfterLimit: on })}
                           title="Carry on by itself once Claude's usage limit resets"
                           hint="Autopilot waits, then carries on with the task it was working on. When this is off, it stops instead and carries on when you switch it on again." />
          </SettingsSection>
        )}
        {update && <UpdateSection update={update} checking={checkingUpdate} onCheck={onCheckUpdate} onUpdate={onUpdate} blocked={updateBlocked} />}
        <SettingsSection title="Report an issue">
          <div className="setting-row">
            <p className="muted">Found a problem, or have an idea? Tell the people who make Branch Space. You can write it yourself or with Claude.</p>
            <button onClick={() => setReporting(true)}>Report an issue…</button>
          </div>
        </SettingsSection>
      </div>
      <div className="actions">
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}

/**
 * "App updates": whether a newer version has been found, and one button: "Check for updates" to look right now, or,
 * once a newer version has been found, "Update now" (or "Restart now") to install it without leaving Settings.
 */
export function UpdateSection({ update, checking, onCheck, onUpdate = null, blocked = false }) {
  const found = update.available;
  // Updating from here is possible when the top bar would offer it too: not while trying a branch, nor when the
  // official update clashes with the user's own changes (the top bar explains what to do then).
  const canUpdate = found && onUpdate && !update.trying && !blocked;
  let status;
  if (update.restarting) status = 'The app is restarting with the new version…';
  else if (update.pending) status = 'The app will update as soon as Claude has finished. You can cancel this at the top of the page.';
  else if (canUpdate) status = update.restartOnly
    ? 'A newer version is installed. Restart the app to start using it.'
    : 'A newer version is available.';
  else if (found) status = update.trying
    ? 'A newer version is available. Go back to your version (or the official version) first, then update.'
    : 'A newer version is available, but it clashes with your own changes. See the top of the page for what to do.';
  else status = update.from === 'github'
    ? 'The app looks for a newer version on GitHub every 15 minutes and shows “Update app” at the top when it finds one.'
    : `The app shows “Update app” at the top when there is a newer version on ${update.branch}.`;

  let button;
  if (update.restarting || update.pending) {
    button = <button disabled>{update.restarting ? 'Restarting…' : 'Waiting for Claude…'}</button>;
  } else if (canUpdate) {
    button = (
      <button className="primary" onClick={onUpdate}
              title={update.restartOnly
                ? 'Restarts the app with the same projects open; if Claude is working, it waits until Claude has finished.'
                : 'Installs the newer version, then restarts the app with the same projects open; if Claude is working, it waits until Claude has finished.'}>
        {update.restartOnly ? 'Restart now' : 'Update now'}
      </button>
    );
  } else {
    button = (
      <button onClick={onCheck} disabled={checking}
              title={update.from === 'github' ? 'Look on GitHub for a newer version right now.' : `Look right now for a newer version of the app on ${update.branch}.`}>
        {checking ? 'Checking…' : 'Check for updates'}
      </button>
    );
  }
  return (
    <SettingsSection title="App updates">
      <div className="setting-row">
        <p className={`update-status${found ? ' new' : ''}`}>{status}</p>
        {button}
      </div>
    </SettingsSection>
  );
}

/** One part of the Settings window, set apart as its own card; `scope` says where the choice is kept. */
function SettingsSection({ title, scope = null, children }) {
  return (
    <section className="settings-section">
      <header>
        <h3>{title}</h3>
        {scope && <span className="settings-scope">{scope}</span>}
      </header>
      {children}
    </section>
  );
}

/** An on/off choice: its name and a short explanation on the left, a switch on the right. */
function SettingSwitch({ checked, onChange, title, hint }) {
  return (
    <label className="setting-row setting-switch">
      <span className="setting-text">
        <strong>{title}</strong>
        {hint && <span className="muted">{hint}</span>}
      </span>
      <input type="checkbox" role="switch" className="switch" checked={checked}
             onChange={(e) => onChange(e.target.checked)} />
    </label>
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
