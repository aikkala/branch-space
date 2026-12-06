import { typeNote, typeOf, typeWords, TYPE_CHOICES } from './consoles.js';

// A console's type (see server/consoles.js): where its commands run. Only labels and hints: Terminal (the default),
// Desktop (a command uses the computer's screen, so the person should look there; the picture itself is not shown)
// and Container (the commands run inside a container).

/** The small picture for a type: a prompt, a screen or a box. */
export function TypeIcon({ type }) {
  const common = { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
  if (type === 'desktop') {
    return (
      <svg {...common}><rect x="1.5" y="2.5" width="13" height="8.5" rx="1" /><path d="M5.5 14h5M8 11v3" /></svg>
    );
  }
  if (type === 'container') {
    return (
      <svg {...common}><path d="M8 1.5l6 3v7l-6 3-6-3v-7z" /><path d="M2 4.5l6 3 6-3M8 7.5v7" /></svg>
    );
  }
  return (
    <svg {...common}><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" /><path d="M4.5 6l2.5 2-2.5 2M8.5 10.5h3" /></svg>
  );
}

/**
 * The label on a console: its type, with the icon. With `onPick`, the label also opens the choice (Terminal, Desktop,
 * Container, or "pick by itself", which follows the commands that run there); `fixed` says the person chose it.
 */
export function TypeBadge({ t, onPick }) {
  const type = typeOf(t);
  const words = typeWords(type);
  const pick = onPick && !t.gone && t.id;
  return (
    <span className={`type-badge ${type}${pick ? ' pick' : ''}${t.typeFixed ? ' fixed' : ''}`}
          title={`${words.title}${pick ? (t.typeFixed ? ' You chose this; pick "By itself" to let it follow the commands.' : ' Click to change it.') : ''}`}>
      <TypeIcon type={type} />
      <span>{words.label}</span>
      {pick && (
        <select value={t.typeFixed ?? 'auto'} onChange={(e) => onPick(e.target.value)} aria-label={`Type of console ${t.name}: ${words.label}. Change it`}>
          {TYPE_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.value === 'auto' ? `By itself (now ${words.label})` : c.label}</option>)}
        </select>
      )}
    </span>
  );
}

/**
 * The line saying where a command runs when that isn't an ordinary terminal: "This is using your desktop…" while it
 * runs (`when`: 'now'), "This will…" before it does, "This used…" after. Nothing for a terminal.
 */
export function TypeNote({ type, when = 'now' }) {
  const text = when ? typeNote(type, when) : null;
  if (!text) return null;
  return (
    <div className={`type-note ${type}`} role="note">
      <TypeIcon type={type} />
      <span>{text}</span>
    </div>
  );
}
