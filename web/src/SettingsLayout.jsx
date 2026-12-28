// The shared layout of every part of the Settings window, so all cards look alike, whichever file a part is in:
// - SettingsSection: the card, with its heading, where the choice is kept (`scope`) and, optionally, one short
//   explanation of the whole part (`note`) right under the heading.
// - SettingRow: one setting, its name in bold with a short muted hint under it on the left, and one control slot of a
//   fixed width on the right (a button, a picker, a switch, a number box, or a box to type in with its button under
//   it), so every hint wraps at the same edge and the controls line up from card to card. On a phone the control goes
//   under the words at full width; a `compact` one (a switch, a number box) stays beside them.
// - SettingSwitch: a SettingRow whose control is an on/off switch.
// The space between the parts of a card is one rule in styles.css (.settings-section's gap), not margins of their own.

/** One part of the Settings window, set apart as its own card; `scope` says where the choice is kept. */
export function SettingsSection({ title, scope = null, note = null, noteTitle = undefined, children }) {
  return (
    <section className="settings-section">
      <header>
        <h3>{title}</h3>
        {scope && <span className="settings-scope">{scope}</span>}
      </header>
      {note && <div className="muted setting-note" title={noteTitle}>{note}</div>}
      {children}
    </section>
  );
}

/**
 * One setting: `name` (bold) and `hint` (muted, short) on the left, `children` in the control slot on the right.
 * `label`: the row is a <label> (for a row with one box or switch, so clicking the words works it too).
 * `compact`: a small control (a switch, a number box) that stays beside the words on a phone.
 */
export function SettingRow({ name, hint = null, children = null, label = false, compact = false, className = '', title = undefined, hintClass = 'muted' }) {
  const Tag = label ? 'label' : 'div';
  return (
    <Tag className={`setting-row${className ? ` ${className}` : ''}`} title={title}>
      <span className="setting-text">
        {name && <strong>{name}</strong>}
        {hint && <span className={hintClass}>{hint}</span>}
      </span>
      {children && <span className={`setting-control${compact ? ' compact' : ''}`}>{children}</span>}
    </Tag>
  );
}

/** An on/off choice: its name and a short explanation on the left, a switch in the control slot on the right. */
export function SettingSwitch({ checked, onChange, title, hint, disabled = false, rowTitle = undefined }) {
  return (
    <SettingRow label compact className="setting-switch" name={title} hint={hint} title={rowTitle}>
      <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled}
             onChange={(e) => onChange(e.target.checked)} />
    </SettingRow>
  );
}
