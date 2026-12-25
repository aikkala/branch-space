import { useEffect, useRef, useState } from 'react';

/**
 * A split button: [main action | ▾], the ▾ opening a small menu of the other ways to do it, each with a short hint
 * under it (the menu styles of "Add and build ▾" in the New task window). Used for "↻ Continue this task ▾" in the
 * branch panel, the task's window and the merge window. `items`: [{ key, label, hint, title, onClick }] (none: a plain
 * button). `variant`: another look for both buttons ('danger', 'warning') instead of the primary one. `wide`: takes the whole row, as the panel's main buttons do. `menuLabel`: the ▾'s accessible name.
 */
export function SplitButton({ label, title, onClick, items = [], primary = true, variant = '', wide = false, disabled = false, menuLabel = 'Other ways', autoFocus = false }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => !ref.current?.contains(e.target) && setOpen(false);
    // Escape closes the menu only, not the window under it (listened to first, before the window's own).
    const key = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const kind = variant || (primary ? 'primary' : '');
  if (!items.length) {
    return (
      <button type="button" className={`${kind}${wide ? ' wide' : ''}`.trim()} onClick={onClick} disabled={disabled} title={title} autoFocus={autoFocus}>
        {label}
      </button>
    );
  }
  const pick = (run) => (e) => {
    setOpen(false);
    run(e);
  };
  return (
    <span className={`choice-button split-button${wide ? ' wide' : ''}`} ref={ref}>
      <button type="button" className={`${kind} split-main`.trim()} onClick={onClick} disabled={disabled} title={title} autoFocus={autoFocus}>
        {label}
      </button>
      <button type="button" className={`${kind} split-arrow`.trim()} aria-haspopup="menu" aria-expanded={open} aria-label={menuLabel}
              title={menuLabel} disabled={disabled} onClick={() => setOpen((o) => !o)}>
        <span className="choice-arrow" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="choice-menu" role="menu">
          {items.map((it, i) => (
            <button key={it.key ?? it.label} type="button" role="menuitem" className="menu-action" onClick={pick(it.onClick)} title={it.title} autoFocus={i === 0}>
              {it.label}
              {it.hint && <span className="menu-hint">{it.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
