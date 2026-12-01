import { useEffect, useRef, useState } from 'react';
import { limitsView, windowText, buttonText, timeAgo, asOf, modelOutText } from './limits.js';

/**
 * Top-bar button showing how much of Claude's usage limits is used (5-hour and weekly, and any limit for one model
 * only), with a small menu that explains each one and when it starts over. When only one model's own limit is used up
 * it says other models can still work (the warning look, not the blocked one). Hidden until Claude has reported its limits at least once. The limits
 * are those of the Claude account this project uses (`account`: { id, name }, see Accounts.jsx).
 */
export function UsageLimits({ limits, account = null }) {
  // The default account is only named when the person gave it a name of their own.
  const named = account && (account.id !== 'default' || account.name !== 'Default') ? account.name : null;
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const ref = useRef(null);

  // Countdowns and "reset since" change with time, not only when Claude reports something new.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!open) return;
    const away = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const view = limitsView(limits, now);
  if (!view) return null;

  return (
    <span className="usage-limits" ref={ref}>
      <button
        className={`fit usage-button ${view.level}${open ? ' active' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title={`How much of your Claude usage limits is used, as Claude last reported it${asOf(view.seenAt, now)}. Click for details.`}
      >
        <span className="usage-bars" aria-hidden="true">
          {view.windows.map((w) => (
            <span key={w.key} className={`usage-mini ${w.level}`}>
              <span style={{ width: `${w.percent ?? 0}%` }} />
            </span>
          ))}
        </span>
        {buttonText(view, now)}
      </button>
      {open && (
        <div className="usage-menu" role="dialog" aria-label="Claude usage limits">
          <p className="menu-heading">Claude usage limits{named ? ` · ${named}` : ''}</p>
          {view.windows.map((w) => (
            <div key={w.key} className={`usage-row ${w.level}`}>
              <div className="usage-row-head">
                <span className="usage-name" title={`How much of ${w.what} is used`}>{w.long}</span>
                <span className="usage-percent">{w.percent == null ? '?' : `${w.percent}%`}</span>
              </div>
              <div className="usage-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.percent ?? 0} aria-label={w.long}>
                <span style={{ width: `${w.percent ?? 0}%` }} />
              </div>
              <p className="usage-note">{windowText(w, now)}</p>
            </div>
          ))}
          {view.level === 'blocked' && (
            <p className="usage-explain blocked">
              Claude has used up this allowance. Work you start now will fail until it starts over; you can still look
              around and merge branches.
            </p>
          )}
          {view.level !== 'blocked' && view.modelsOut.map((m) => (
            <p key={m.model} className="usage-explain">
              {modelOutText(m, now)}{asOf(m.seenAt, now)}. Other models can still work: work set to {m.name} stops until
              then, so pick another model for it (Claude won't suggest {m.name} meanwhile).
            </p>
          ))}
          {view.level === 'warning' && !view.modelsOut.length && (
            <p className="usage-explain">Getting close to the limit. Bigger tasks may stop partway; they can be continued later.</p>
          )}
          {view.usingExtra && <p className="usage-explain">Claude is using extra paid usage beyond your plan.</p>}
          <p className="usage-footnote">
            Updated {view.seenAt ? timeAgo(view.seenAt, now) : 'earlier'}, the last time Claude worked. These limits are
            for {named ? `the whole “${named}” Claude account this project uses` : 'your whole Claude account'}, so work done elsewhere (for example in the Claude app) counts too.
            A limit for one model is only reported when Claude works with that model. For the always-current picture,
            type <code>/usage</code> in Claude Code.
          </p>
        </div>
      )}
    </span>
  );
}
