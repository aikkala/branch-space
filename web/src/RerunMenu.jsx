import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// The ways to run a finished Console job again, grouped under one "Run again" (see TabView in Console.jsx): the
// button itself runs it again as it was, and the ▾ beside it opens a small menu saying how each way differs.

/**
 * The three ways, with the short hint each shows in the menu. `branch`: the job's own branch; `gone`: it was removed;
 * `sameHint`: more about running it again as it was (which branches of other projects it uses, see rerunDepsWords).
 */
export function rerunWays(branch, gone = false, sameHint = '') {
  return [
    ...(gone ? [] : [{ id: 'same', label: 'Run again', hint: `The same command, on the latest version of ${branch}.${sameHint ? ` ${sameHint}` : ''}` }]),
    { id: 'other', label: 'Run again on another branch…', hint: 'Pick a branch, for example one where Claude built a fix.' },
    { id: 'edit', label: 'Edit and run again…', hint: 'Change the command, its branch or its variables first.' },
  ];
}

/**
 * "Run again" with a ▾ beside it: the button runs the job again on the latest version of its own branch (`onPick('same')`,
 * `title` saying more, `label` while it starts), and the ▾ opens a menu of every way (see rerunWays), each with its
 * hint, calling `onPick(id)`. With its branch removed (`gone`) there is only the ▾, reading "Run again ▾".
 * `editing`: "Edit and run again" is open. `sameHint`: added to the hint of "Run again" in the menu (see rerunWays).
 */
export function RerunMenu({ branch, gone = false, disabled = false, editing = false, label = 'Run again', title, expanded, onPick, sameHint = '' }) {
  const toggleRef = useRef(null);
  const menu = useRef(null);
  const [at, setAt] = useState(null); // where the menu is, while it is open
  const open = !!at;
  useEffect(() => {
    if (!open) return undefined;
    menu.current?.querySelector('button')?.focus();
    const away = (e) => !menu.current?.contains(e.target) && !toggleRef.current?.contains(e.target) && setAt(null);
    const shut = () => setAt(null);
    window.addEventListener('pointerdown', away);
    window.addEventListener('resize', shut);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('resize', shut);
    };
  }, [open]);
  const close = () => {
    setAt(null);
    toggleRef.current?.focus();
  };
  const toggle = () => {
    if (open) return close();
    const r = toggleRef.current.getBoundingClientRect();
    return setAt({ left: Math.max(4, Math.min(r.right - 300, window.innerWidth - 304)), top: r.bottom + 4 });
  };
  const pick = (id) => {
    setAt(null);
    onPick(id);
  };
  const onKeyDown = (e) => {
    const items = [...menu.current.querySelectorAll('button:not(:disabled)')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus();
    else if (e.key === 'ArrowUp') items[(i + items.length - 1) % items.length]?.focus();
    else if (e.key === 'Escape') close();
    else if (e.key === 'Tab') return setAt(null);
    else return undefined;
    e.preventDefault();
    e.stopPropagation();
    return undefined;
  };
  return (
    <span className={`rerun-group${gone ? ' gone' : ''}`}>
      {!gone && (
        <button type="button" className="msg-build primary rerun-main" disabled={disabled || editing} onClick={() => onPick('same')}
                aria-expanded={expanded} title={title}>{label}</button>
      )}
      <button ref={toggleRef} type="button" className={`msg-build rerun-more${gone ? '' : ' primary'}`} disabled={disabled} onClick={toggle}
              aria-haspopup="menu" aria-expanded={open} aria-label={gone ? 'Run again: the ways to run it again' : 'Other ways to run it again'}
              title="The ways to run it again, and how they differ">
        {gone ? 'Run again ▾' : '▾'}
      </button>
      {open && createPortal(
        <div ref={menu} className="dep-menu console-rerun-menu" role="menu" aria-label="Run it again" style={at} onKeyDown={onKeyDown}>
          {/* (Each way's hint sits on a line of its own under its name, on purpose.) */}
          {rerunWays(branch, gone, sameHint).map((c) => (
            <button key={c.id} type="button" className="menu-action" role="menuitem" data-tour-wrap-ok disabled={c.id === 'same' && editing} onClick={() => pick(c.id)}>
              {c.label}
              <span className="menu-hint">{c.hint}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </span>
  );
}
