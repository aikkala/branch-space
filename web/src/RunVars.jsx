import { useEffect, useState } from 'react';
import { api } from './api.js';
import { changeRow, emptyRow, namedRows, ownEnvList, previewRanWith, ranWithList, ranWithWords, withoutOwn } from './runVars.js';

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
 * `apart`: beside a "Variables" line (EnvLine) the run's own are left out ("3 variables from the project"), so no
 * variable is counted twice.
 */
export function RanWithLine({ ran: all, will = false, apart = false }) {
  // (`apart`: the run's own variables show on their own "Variables" line, so this one is about the project's.)
  const ran = apart ? withoutOwn(all) : all;
  const words = ranWithWords(ran, { will, fromProject: apart });
  if (!words) return null;
  if (!ranWithList(ran).length) return <span className="ran-with small muted">{words}</span>;
  return (
    <details className="ran-with small">
      <summary title="The environment variables it runs with: click to list them">{words}</summary>
      <ProjectVarList ran={ran} />
    </details>
  );
}

/**
 * The variables in `ran` (see ranWithList), one to a line: each name, its value (dots for a secret, "(empty)" for none)
 * and where it came from. For the list under RanWithLine, and in the fold of a run's "Ran with" block (all of the
 * run's variables, its own with the project's, see RanWith.jsx): a variable the run set itself in place of the
 * project's value shows the project's value struck through, an arrow, and the value the run used instead.
 */
export function ProjectVarList({ ran }) {
  const list = ranWithList(ran);
  if (!list.length) return null;
  return (
    <ul className="ran-with-list">
      {list.map((v) => (
        <li key={v.name}>
          <code>{v.name}</code>
          {v.value != null && (
            <>
              {' = '}
              {v.replaces?.value != null && (
                <>
                  <span className="ran-with-was" title="The value from the project's settings, which this run replaced">{v.replaces.value || '(empty)'}</span>
                  <span className="ran-with-arrow" aria-label="replaced by"> → </span>
                </>
              )}
              <span className={v.secret ? 'ran-with-secret' : v.value === '' ? 'ran-with-empty' : 'ran-with-value'}>{v.value === '' ? '(empty)' : v.value}</span>
            </>
          )}
          {v.note && <span className="muted"> ({v.note})</span>}
        </li>
      ))}
    </ul>
  );
}

/** The same line before a command runs: the project's setup now, with the rows set for it only (`own`; `apart`: as for RanWithLine). */
export function WillRunWith({ own = [], apart = false }) {
  const setup = useRunSetup();
  if (!setup) return null;
  return <RanWithLine ran={previewRanWith(setup.env, setup.vars, own)} will apart={apart} />;
}

/**
 * "Variables: CUDA_VISIBLE_DEVICES= (empty) · WANDB_MODE=offline (instead of the project's “online”)": the environment
 * variables set for this one run only (by Claude on its block, or by the person), on a line of their own under the
 * command, never folded away, so they are seen as clearly as the command itself. Each variable is one chip holding its
 * name and value and its own notes (empty; what it replaces, with the project's value when known), so a note never
 * reads as belonging to its neighbour. `ran`: what it ran with (see ranWith on the server), or will run with (see
 * previewRanWith). Nothing when it has none. `children`: more at the end of the line (the card's "Change").
 */
export function EnvLine({ ran, will = false, children = null }) {
  const list = ownEnvList(ran);
  if (!list.length) return null;
  return (
    <div className="run-env small" title={`Environment variables set for this run only, apart from the command. ${will ? 'It will run' : 'It ran'} with them on top of the project's own: where a name is in both, this value wins.`}>
      <span className="run-env-label">Variables</span>
      {list.map((v) => (
        <span key={v.name} className="run-env-var">
          <code className={v.secret ? 'ran-with-secret' : undefined}>{v.text}</code>
          {(v.empty || v.note) && <span className="run-env-note muted">({[v.empty ? 'empty' : '', v.note].filter(Boolean).join(', ')})</span>}
        </span>
      ))}
      {children}
    </div>
  );
}

/** The same line before it runs: the rows set for it only (`own`, see rowsFrom), against the project's setup now. */
export function WillEnvLine({ own = [] }) {
  const setup = useRunSetup();
  if (!namedRows(own)) return null;
  return <EnvLine ran={previewRanWith(setup?.env, setup?.vars, own)} will />;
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
 * on top of the project's (its own values win). Below, what it will run with altogether (`apart`: without the rows
 * themselves, when a Variables line shows them already, see RanWithLine).
 */
export function JobVars({ rows, onChange, disabled = false, reveal = null, what = 'job', startOpen = null, apart = false }) {
  // (Open at first when it has some, unless they show elsewhere already, such as the card's Environment line.)
  const [open, setOpen] = useState(startOpen ?? namedRows(rows) > 0);
  const n = namedRows(rows);
  return (
    <div className="job-vars small">
      <WillRunWith own={rows} apart={apart} />
      {!open ? (
        <button type="button" className="link small" disabled={disabled} onClick={() => {
          setOpen(true);
          if (!rows.length) onChange([emptyRow()]);
        }} title={`Add or change environment variables for this ${what} only, for example CUDA_VISIBLE_DEVICES=1`}>
          {n ? `Change the variables for this ${what} only (${n})` : `+ Variables for this ${what} only`}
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

/**
 * The variables on a waiting command's or job's card, said once, under one name: the "Variables" line with those set for
 * it only (Claude's from its block, or the person's: `rows`, changed with `onChange(rows)`), ending in "Change", which
 * opens the rows to edit them ("+ Variables for this job only" when it has none); under it, only when the project has an
 * environment or variables of its own, what those are ("Runs in: conda environment “fit” · 3 variables from the
 * project"), so no variable is counted twice. `what`: 'job' or 'command'.
 */
export function CardVars({ rows, onChange, disabled = false, what = 'job' }) {
  const setup = useRunSetup();
  const [open, setOpen] = useState(false);
  const ran = previewRanWith(setup?.env, setup?.vars, rows);
  const has = ownEnvList(ran).length > 0;
  return (
    <div className="card-vars small">
      {open ? (
        <div className="job-vars-open">
          <span><span className="run-env-label">Variables</span> <span className="muted">for this {what} only (they win over the project’s{what === 'job' ? ', and running it again uses them again' : ''}):</span></span>
          <VarRows rows={rows} onChange={onChange} disabled={disabled} />
          <button type="button" className="link small" onClick={() => setOpen(false)} title="Fold the rows away again (the variables stay as they are)">Done</button>
        </div>
      ) : has ? (
        <EnvLine ran={ran} will>
          <button type="button" className="link small" disabled={disabled} onClick={() => setOpen(true)} title={`Change, add or remove the variables for this ${what} only`}>Change</button>
        </EnvLine>
      ) : (
        <button type="button" className="link small" disabled={disabled} onClick={() => {
          setOpen(true);
          if (!rows.length) onChange([emptyRow()]);
        }} title={`Add environment variables for this ${what} only, for example CUDA_VISIBLE_DEVICES=1`}>+ Variables for this {what} only</button>
      )}
      {setup && <RanWithLine ran={ran} will apart />}
    </div>
  );
}
