import { useEffect, useState } from 'react';
import { Modal } from './Dialogs.jsx';
import { THEMES, loadTheme, saveTheme, themeById } from './themes.js';
import { flowPath, mergePath } from './layout.js';

// The Settings window: choices about how Branch Space looks and works. For now that is the theme; it has room for
// more sections later.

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

export function SettingsDialog({ onClose }) {
  const current = useTheme();
  return (
    <Modal onCancel={onClose}>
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
      </div>
      <div className="actions">
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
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
