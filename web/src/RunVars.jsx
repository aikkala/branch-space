import { useEffect, useState } from 'react';
import { api } from './api.js';
import { changeRow, emptyRow, namedRows, previewRanWith, ranWithList, ranWithWords } from './runVars.js';

// The person's own settings for a project's commands (environment variables, see server/projectVars.js): the rows to
// edit them (in the "How the code runs" window, and "for this job only" on cards and in the Console's forms), and the
// "Runs in: … · 3 variables" line on each command and job, which opens to list them (secret values as dots).

/** Sent when the project's settings change, so what cards show before running is asked for again. */
export const VARS_CHANGED = 'branch-space-vars-changed';

let cache = null; // { at, promise }: what the project's code runs in and its variables, shared by every card
const KEEP_MS = 30_000;

/** The project's settings changed (saved in the window): every card asks again. */
export function varsChanged() {
  cache = null;
  window.dispatchEvent(new Event(VARS_CHANGED));
}

function loadSetup() {
  if (!cache || Date.now() - cache.at > KEEP_MS) {
    cache = {
      at: Date.now(),
      promise: Promise.all([api('/api/environment').catch(() => null), api('/api/variables').catch(() => null)]).then(([env, vars]) => ({ env, vars })),
    };
  }
  return cache.promise;
}

/** What a command of this project runs in and with: { env, vars } from the server (null while loading). */
export function useRunSetup() {
  const [setup, setSetup] = useState(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const again = () => setN((x) => x + 1);
    window.addEventListener(VARS_CHANGED, again);
    return () => window.removeEventListener(VARS_CHANGED, again);
  }, []);
  useEffect(() => {
    let live = true;
    loadSetup().then((s) => live && setSetup(s));
    return () => {
      live = false;
    };
  }, [n]);
  return setup;
}

/**
 * "Runs in: conda environment “fit” · 3 variables" (`will`: before it runs, else "Ran in"), which opens to list the
 * variables: each name, its value (dots for a secret) and where it came from. Nothing when there is nothing to say.
 */
export function RanWithLine({ ran, will = false }) {
  const words = ranWithWords(ran, { will });
  if (!words) return null;
  const list = ranWithList(ran);
  if (!list.length) return <span className="ran-with small muted">{words}</span>;
  return (
    <details className="ran-with small">
      <summary title="The environment variables it runs with: click to list them">{words}</summary>
      <ul className="ran-with-list">
        {list.map((v) => (
          <li key={v.name}>
            <code>{v.name}</code>
            {v.value != null && <> = <span className={v.secret ? 'ran-with-secret' : 'ran-with-value'}>{v.value}</span></>}
            {v.note && <span className="muted"> ({v.note})</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The same line before a command runs: the project's setup now, with the rows set for it only (`own`). */
export function WillRunWith({ own = [] }) {
  const setup = useRunSetup();
  if (!setup) return null;
  return <RanWithLine ran={previewRanWith(setup.env, setup.vars, own)} will />;
}

/**
 * The NAME = value rows: `rows` (see rowsFrom in runVars.js), changed with `onChange(rows)`. A secret's value is typed
 * as a password (dots), with "Show" to see it; one saved and not sent to the page (`hidden`) is fetched with
 * `reveal(row)` (resolving with its value), when given.
 */
export function VarRows({ rows, onChange, disabled = false, reveal = null, addLabel = '+ Add a variable' }) {
  const [problem, setProblem] = useState(null);
  const set = (key, patch) => onChange(rows.map((r) => (r.key === key ? changeRow(r, patch) : r)));
  const show = async (r) => {
    if (r.show) return set(r.key, { show: false });
    if (!r.hidden) return set(r.key, { show: true });
    if (!reveal) return;
    setProblem(null);
    try {
      const value = await reveal(r);
      onChange(rows.map((x) => (x.key === r.key ? { ...x, value, hidden: false, show: true } : x)));
    } catch (err) {
      setProblem(err.message);
    }
  };
  return (
    <div className="var-rows">
      {rows.map((r) => (
        <div key={r.key} className="var-row">
          <input className="var-name" value={r.name} disabled={disabled} placeholder="NAME" aria-label="Name of the variable" spellCheck={false}
                 autoCapitalize="off" autoCorrect="off" onChange={(e) => set(r.key, { name: e.target.value })} />
          <span className="var-eq" aria-hidden="true">=</span>
          <input className="var-value" title={r.hidden ? 'Saved and hidden: type a new value to replace it' : undefined} type={r.secret && !r.show ? 'password' : 'text'} value={r.hidden ? '' : r.value} disabled={disabled}
                 placeholder={r.hidden ? '•••••• (saved)' : 'value'} aria-label={`Value of ${r.name || 'the variable'}`}
                 spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete={r.secret ? 'new-password' : 'off'}
                 onChange={(e) => set(r.key, { value: e.target.value })} />
          {r.secret && (
            <button type="button" className="link small var-show" disabled={disabled || (r.hidden && !reveal)} onClick={() => show(r)}
                    title={r.hidden && !reveal ? 'It is kept hidden here; type a new value to replace it' : r.show ? 'Hide the value again' : 'Show the value'}>
              {r.show ? 'Hide' : 'Show'}
            </button>
          )}
          <label className="check var-secret small" title="A secret's value is shown as dots and never told to Claude (Claude only hears that it is set)">
            <input type="checkbox" checked={r.secret} disabled={disabled || r.hidden} onChange={(e) => set(r.key, { secret: e.target.checked })} /> Secret
          </label>
          <button type="button" className="var-remove" disabled={disabled} aria-label={`Remove ${r.name || 'this variable'}`} title="Remove it"
                  onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>×</button>
        </div>
      ))}
      <button type="button" className="link small var-add" disabled={disabled} onClick={() => onChange([...rows, emptyRow()])}>{addLabel}</button>
      {problem && <span className="problem small">{problem}</span>}
    </div>
  );
}

/**
 * "Variables for this job only": folded away until opened (or when it has some), the rows set for one job or command,
 * on top of the project's (its own values win). Below, what it will run with altogether.
 */
export function JobVars({ rows, onChange, disabled = false, reveal = null, what = 'job' }) {
  const [open, setOpen] = useState(namedRows(rows) > 0);
  const n = namedRows(rows);
  return (
    <div className="job-vars small">
      <WillRunWith own={rows} />
      {!open ? (
        <button type="button" className="link small" disabled={disabled} onClick={() => {
          setOpen(true);
          if (!rows.length) onChange([emptyRow()]);
        }} title={`Add or change environment variables for this ${what} only, for example CUDA_VISIBLE_DEVICES=1`}>
          {n ? `Variables for this ${what} only (${n})` : `+ Variables for this ${what} only`}
        </button>
      ) : (
        <div className="job-vars-open">
          <span className="muted">Variables for this {what} only (they win over the project’s{what === 'job' ? ', and running it again uses them again' : ''}):</span>
          <VarRows rows={rows} onChange={onChange} disabled={disabled} reveal={reveal} />
        </div>
      )}
    </div>
  );
}
