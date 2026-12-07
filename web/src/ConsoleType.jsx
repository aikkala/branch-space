import { typeNote } from './consoles.js';

// Where a command runs (see server/consoles.js): a note on the command, not something a console has. Only hints:
// Desktop (the command uses the computer's screen, so the person should look there; the picture itself is not shown)
// and Container (the command runs inside a container). An ordinary command gets no note.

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
