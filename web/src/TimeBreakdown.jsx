import { useEffect, useState } from 'react';
import { api } from './api.js';
import { formatShare, formatTime, jobTimeChoices, partsByTime, slowCommandText, timeParts } from './buildTime.js';
import { SettingsSection } from './SettingsLayout.jsx';

// Where the time went while Claude built a task (see server/buildTime.js): one thin stacked bar and a short list of
// the categories, shared by the branch panel ("Where the time went") and Settings → Project ("Where build time goes").

/** The thin stacked bar and the list of categories with their times and shares, both biggest first; each says what it counts on hover. */
export function TimeBreakdown({ totals, note = null }) {
  // (Biggest first, in the bar as in the list under it, so the two read in the same order.)
  const parts = partsByTime(timeParts(totals));
  if (!parts.length) return null;
  // (The note explains the * of the approximate category, so it shows only when that category is there.)
  const shown = parts.some((p) => p.approx) ? note : null;
  return (
    <div className="time-breakdown">
      <div className="time-bar" role="img" aria-label={parts.map((p) => `${p.label} ${formatShare(p.pct)}`).join(', ')}>
        {parts.map((p) => (
          <span key={p.id} className="time-bar-part" title={`${p.label}: ${formatTime(p.ms)} (${formatShare(p.pct)})${p.hint ? `. ${p.hint}` : ''}`}
                style={{ flexGrow: p.ms, background: `var(--c-time-${p.id})` }} />
        ))}
      </div>
      <ul className="time-list">
        {parts.map((p) => (
          <li key={p.id} title={p.hint}>
            <span className="time-swatch" style={{ background: `var(--c-time-${p.id})` }} aria-hidden="true" />
            <span className="time-label">{p.label}{p.approx ? <span className="time-approx" aria-hidden="true">*</span> : null}</span>
            <span className="time-ms">{formatTime(p.ms)}</span>
            <span className="time-pct">{formatShare(p.pct)}</span>
          </li>
        ))}
      </ul>
      {shown && <p className="muted small time-note">{shown}</p>}
    </div>
  );
}

/**
 * The branch panel's "Where the time went", in Claude's task card right under the line with how long it took: folded
 * to start with, and only once Claude has finished a run that kept its times. With several attempts, each can be looked at alone or all together.
 */
export function BranchTime({ job }) {
  const [open, setOpen] = useState(false);
  const choices = jobTimeChoices(job);
  const [pick, setPick] = useState('all');
  if (!choices.length) return null;
  const chosen = choices.find((c) => c.id === pick) ?? choices[0];
  const time = chosen.time;
  return (
    <section className="side-time">
      <h3>
        <button type="button" className="console-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}
                title="How long Claude spent on running tests, installing packages, reading and editing files, thinking and so on">
          <span className="console-arrow">{open ? '▾' : '▸'}</span> Where the time went · {formatTime(time.ms)}
        </button>
      </h3>
      {open && (
        <>
          {choices.length > 1 && (
            <div className="time-choices" role="group" aria-label="Which attempt">
              {choices.map((c) => (
                <button key={c.id} type="button" className={`link small${c.id === chosen.id ? ' on' : ''}`} aria-pressed={c.id === chosen.id}
                        onClick={() => setPick(c.id)}>{c.label}</button>
              ))}
            </div>
          )}
          <TimeBreakdown totals={time.totals} note="* approximate: worked out from the gaps between the entries of Claude's log." />
          {time.slowest?.length > 0 && (
            <>
              <h4 className="time-subhead">Slowest commands</h4>
              <ol className="time-slowest">
                {time.slowest.map((c, i) => (
                  <li key={i}>
                    <code title={c.command}>{c.key || c.command}</code>
                    <span className="time-ms">{formatTime(c.ms)}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Settings → Project → "Where build time goes": the last 20 or so finished tasks of this project, worked out by the
 * server (GET /api/build-time): the average split, the commands most often slow, and the median and longest tasks.
 */
export function BuildTimeSection() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/build-time').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  return (
    <SettingsSection title="Where build time goes" scope="This project, its latest finished tasks">
      {!data && !error && <p className="muted"><span className="spinner" />Adding up…</p>}
      {data && !data.tasks && (
        <p className="muted setting-note">Nothing yet: this fills in as Claude finishes tasks in this project.</p>
      )}
      {data?.tasks > 0 && (
        <div className="build-time">
          {data.tasks === 1 ? (
            <p className="muted setting-note">One task has finished since times were kept. It took <strong>{formatTime(data.medianMs)}</strong>, and the time went to:</p>
          ) : (
            <p className="muted setting-note">
              Over the last {data.tasks} finished tasks, a typical task took <strong>{formatTime(data.medianMs)}</strong> (half
              took longer, half less) and {formatTime(data.avgMs)} on average. On average, the time went to:
            </p>
          )}
          <TimeBreakdown totals={data.totals} note="* approximate: worked out from the gaps between the entries of Claude's log." />
          {data.slowCommands?.length > 0 && (
            <>
              <h4 className="setting-subhead time-subhead">Commands that are often slow</h4>
              <ul className="time-slowest">
                {data.slowCommands.map((c) => (
                  <li key={c.command} className="time-often-row">
                    <code title={c.command}>{c.command}</code>
                    <span className="muted small time-often">{slowCommandText(c, data.tasks)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {data.longest?.length > 0 && (
            <>
              <h4 className="setting-subhead time-subhead">{data.longest.length === 1 ? 'Longest task' : 'Longest tasks'}</h4>
              <ul className="time-slowest">
                {data.longest.map((t) => (
                  <li key={t.id ?? t.branch}>
                    <span className="time-task" title={t.branch ? `${t.title} (${t.branch})` : t.title}>{t.title}</span>
                    <span className="time-ms">{formatTime(t.ms)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}
