import { useEffect, useState } from 'react';
import { api } from './api.js';
import { envSummary, runsInBrief, runsInWords } from './environment.js';
import { resourceTitle, statusParts } from './resources.js';

// The Console's status line (see Console.jsx): one thin line under its row of tabs, there as soon as the Console opens
// whatever tab is on show (also when it is empty), about things that are the same for every job: the computer's memory,
// CPU and graphics card right now (from the numbers the server sends every few seconds, see resources.js), each part in
// the warning colour when it runs low, and the Python environment the project's jobs, terminals and Claude's commands
// run in, with Change. On a phone (`short`) the same line without the totals, so the job stays in view under it.

/** What GET /api/environment says now (null until it answers, or when it can't), asked again whenever `again` changes. */
function useEnvState(again = 0) {
  const [state, setState] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/environment').then((res) => live && setState(res)).catch(() => live && setState(null));
    return () => {
      live = false;
    };
  }, [again]);
  return state;
}

/**
 * The status line: `resources` (the computer's load, null until known), `short` (a phone or narrow Console), and
 * `onChangeEnv` (opens the "How the code runs" window) with `envTick`, which changes when that was saved.
 */
export function ConsoleStatus({ resources = null, short = false, onChangeEnv = null, envTick = 0 }) {
  const env = useEnvState(envTick);
  const parts = statusParts(resources, { short });
  const brief = env ? runsInBrief(env, { short }) : null;
  if (!parts.length && !brief) return null;
  const low = parts.some((p) => p.low);
  return (
    <div className={`console-status small${short ? ' short' : ''}${low ? ' low' : ''}`} role="group" aria-label="The computer's load and what jobs run in">
      {parts.length > 0 && (
        <span className="console-status-load" title={resourceTitle(resources)}>
          {low && <span className="console-status-warn" aria-hidden="true">⚠ </span>}
          {parts.map((p, i) => (
            <span key={p.key} className="console-status-part">
              {i > 0 && <span className="console-status-sep" aria-hidden="true"> · </span>}
              <span className={p.low ? 'low' : undefined} title={p.title || undefined}>{p.text}</span>
            </span>
          ))}
        </span>
      )}
      {brief && (
        <span className={`console-status-env${brief.warn ? ' warn' : ''}`}
              title={`The Python environment this project's jobs, terminals and Claude's commands run in: ${runsInWords(envSummary(env))}`}>
          <span className="console-status-label">{short ? 'Python:' : 'Python for jobs:'}</span>{' '}
          <span className="console-status-env-what">{brief.warn && <span aria-hidden="true">⚠ </span>}{brief.text}</span>
          {onChangeEnv && (
            <>
              {' · '}
              <button type="button" className="link" onClick={onChangeEnv}
                      title="Pick which Python environment (conda, a virtual environment, uv, Poetry…) this project's jobs, terminals and Claude's commands run in, and the variables they get">Change</button>
            </>
          )}
        </span>
      )}
    </div>
  );
}
