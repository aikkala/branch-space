import { useEffect, useRef } from 'react';

/**
 * The little menu shown when a dashed PR line is clicked: open the PR, look at its branch, or hide just this line.
 * `at`: where it was clicked, in page coordinates. Looks like the one for lines from other projects (see DepLineMenu).
 * `fork`: the PR comes from someone else's copy, so it has no branch here: "Look at who sent it" opens its own panel, and hiding
 * it hides its whole row.
 */
export function PrLineMenu({ title, hasNumber, at, fork = false, onOpen, onBranch, onHide, onClose }) {
  const ref = useRef(null);

  useEffect(() => {
    const away = (e) => !ref.current?.contains(e.target) && onClose();
    const key = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);

  const choose = (run) => () => { onClose(); run(); };
  return (
    <div ref={ref} className="dep-menu" role="menu" style={{ left: at.x, top: at.y }}>
      <p className="menu-heading">{title}</p>
      {hasNumber && (
        <button className="menu-action" role="menuitem" onClick={choose(onOpen)}>
          Open the PR
          <span className="menu-hint">What it changes, its comments, and where you can review or accept it.</span>
        </button>
      )}
      <button className="menu-action" role="menuitem" onClick={choose(onBranch)}>
        {fork ? 'Look at who sent it' : 'Look at the branch'}
        <span className="menu-hint">Open its panel on the side.</span>
      </button>
      <button className="menu-action" role="menuitem" onClick={choose(onHide)}>
        Hide this line
        <span className="menu-hint">
          {fork
            ? 'Stop drawing this PR and its row. The PR itself stays as it is; Settings can show it again.'
            : "Stop drawing this dashed line. The PR itself stays as it is; the branch's panel or Settings can show it again."}
        </span>
      </button>
      <button className="menu-action cancel" onClick={onClose}>Cancel</button>
    </div>
  );
}
