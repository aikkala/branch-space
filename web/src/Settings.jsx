import { useEffect, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { THEMES, loadTheme, saveTheme, themeById } from './themes.js';
import { flowPath, mergePath } from './layout.js';
import { ReportIssueDialog } from './ReportIssue.jsx';

// The Settings window: choices about how Branch Space looks and works: the theme, which branch is this project's
// main line, looking for a newer version of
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

export function SettingsDialog({ onClose, update, checkingUpdate, onCheckUpdate, branch = null, project = null, onChanged }) {
  const current = useTheme();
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
        {project?.mainLine && <MainLineSection project={project} onChanged={onChanged} />}
        {update && <UpdateSection update={update} checking={checkingUpdate} onCheck={onCheckUpdate} onChanged={onChanged} />}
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

/**
 * "Main line": which branch is this project's main line, the one finished work goes into and new work starts
 * from. "Automatic" lets Branch Space work it out (it says which branch that gives).
 */
export function MainLineSection({ project, onChanged }) {
  const { mainLine, branches, defaultBranch } = project;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const chosen = mainLine.chosen && branches.some((b) => b.name === mainLine.chosen) ? mainLine.chosen : '';
  const choose = async (name) => {
    setSaving(true);
    setError(null);
    try {
      await api('/api/main-line', { branch: name || null });
      onChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <section>
      <h3>Main line</h3>
      <div className="update-row">
        <p className="muted">
          The line finished work goes into and new work starts from; the other lines branch off it. Now: <strong>{defaultBranch}</strong>.
        </p>
        <select className="plain-select" value={chosen} disabled={saving} aria-label="Main line" onChange={(e) => choose(e.target.value)}>
          <option value="">Automatic ({mainLine.automatic})</option>
          {branches.map((b) => b.name).sort().map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
      {mainLine.chosen && !chosen && (
        <p className="muted">The branch chosen before, {mainLine.chosen}, is gone, so Branch Space works it out again.</p>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

/**
 * "App updates": whether a newer version has been found, a button to look right now, and (for the installed copy)
 * whether to update to every change or to releases only.
 */
export function UpdateSection({ update, checking, onCheck, onChanged }) {
  const found = update.available;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const choose = async (releasesOnly) => {
    setSaving(true);
    setError(null);
    try {
      await api('/api/update/choice', { releasesOnly });
      onChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <section>
      <h3>App updates</h3>
      {update.canChooseReleases && (
        <div className="update-row update-choice">
          <p className="muted">Update to</p>
          <select className="plain-select" value={update.releasesOnly ? 'releases' : 'every'} disabled={saving} aria-label="Update to"
                  onChange={(e) => choose(e.target.value === 'releases')}>
            <option value="every">Every change</option>
            <option value="releases">Releases only</option>
          </select>
        </div>
      )}
      {update.canChooseReleases && (
        <p className="muted small">
          {update.releasesOnly
            ? 'The app updates only when Branch Space marks a new release (a tested version such as v1.4), not with every change.'
            : 'The app updates with every change made to Branch Space. Choose "Releases only" to wait for tested versions instead.'}
        </p>
      )}
      {error && <p className="error">{error}</p>}
      <div className="update-row">
        <p className={`update-status${found ? ' new' : ''}`}>
          {update.releasesOnly && !update.release
            ? 'Branch Space has no releases yet, so the app stays as it is until the first one.'
            : found && update.releasesOnly
            ? update.restartOnly
              ? `Release ${update.release} is installed. Use “Restart to use the new version” at the top of the page.`
              : `Release ${update.release} is available. Use “Update app” at the top of the page to install it.`
            : !found && update.releasesOnly
            ? `You have the latest release${update.release ? ` (${update.release}) or newer` : ''}. The app looks for a new release on GitHub every 15 minutes.`
            : found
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
