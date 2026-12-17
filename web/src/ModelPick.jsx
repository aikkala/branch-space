import { useEffect, useState } from 'react';
import { api } from './api.js';
import { continueChoice, describeModel, effective, effortWords, limitHint, settingsBuild, shortModel } from './taskModel.js';
import { usedUpModels } from './limits.js';

// The Claude models and reasoning levels to choose from, with what Settings has for each kind of work
// (/api/models). Loaded once per page and shared; `refresh` loads them again (Settings may have changed).
let cached = null;
let loading = null;
const listeners = new Set();
function load() {
  loading ??= api('/api/models')
    .then((d) => {
      cached = d;
      for (const l of listeners) l(d);
      return d;
    })
    .catch(() => null)
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** The model options (null while loading). Loads them again each time a component using it first shows. */
export function useModelOptions() {
  const [options, setOptions] = useState(cached);
  useEffect(() => {
    listeners.add(setOptions);
    load();
    return () => listeners.delete(setOptions);
  }, []);
  return options;
}

// Claude's usage limits of the account this page's project uses (App passes them in with shareLimits), so the model
// pickers can say which model's own limit is used up. Shared like the model options above.
let sharedLimits = null;
const limitListeners = new Set();

/** The page's newest usage limits (see server/limits.js), for the model pickers. */
export function shareLimits(limits) {
  if (limits === sharedLimits) return;
  sharedLimits = limits ?? null;
  for (const l of limitListeners) l(sharedLimits);
}

/**
 * The models whose own usage limit is used up right now (see usedUpModels in limits.js):
 * { fable: { name, resetsAt, seenAt, text: 'used up until 18:00' } }. Shows them as available again once their reset
 * time passes.
 */
export function useUsedUpModels() {
  const [limits, setLimits] = useState(sharedLimits);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    limitListeners.add(setLimits);
    setLimits(sharedLimits);
    return () => limitListeners.delete(setLimits);
  }, []);
  const out = usedUpModels(limits, now);
  // Look again when the first of them starts over (and now and then, for "as of … ago").
  const next = Math.min(...Object.values(out).map((m) => m.resetsAt ?? Infinity), now + 60000);
  useEffect(() => {
    const t = setTimeout(() => setNow(Date.now()), Math.max(1000, next - Date.now() + 1000));
    return () => clearTimeout(t);
  }, [next]);
  return out;
}

/** What a model's option says after its name when its own limit is used up: ' · used up until 18:00', else ''. */
export function usedUpNote(model, usedUp) {
  return model && usedUp?.[model] ? ` · ${usedUp[model].text}` : '';
}

/**
 * Whether `model` is unticked under Settings → "Models Claude may use", so planning never suggests it (the person
 * may still pick it). Only said while Claude chooses models for tasks at all.
 */
export function claudeWontPick(model, options) {
  const p = options?.planModels;
  return !!(model && p?.suggest && Array.isArray(p.allowed) && !p.allowed.includes(model));
}

/**
 * The "Model" choice of the New task and New branch windows, and of a task's details: folded away as one line
 * ("Model: as in Settings (Opus · high reasoning) · change") until opened, then a model and a reasoning level, each
 * starting at "As in Settings". `value`: { model, effort } or null (Settings); `onChange(value)` gets null when
 * both are back on Settings. `open`: start opened.
 */
export function ModelPick({ value, onChange, disabled = false, open: startOpen = false, note = null }) {
  const options = useModelOptions();
  const usedUp = useUsedUpModels();
  const [open, setOpen] = useState(startOpen);
  const s = settingsBuild(options);
  const model = value?.model ?? '';
  const effort = value?.effort ?? '';
  const settingsText = describeModel(s, options);
  const own = !!(model || effort);
  const set = (change) => {
    const next = { model, effort, ...change };
    onChange(next.model || next.effort ? next : null);
  };
  // The model this work would really run with, when its own usage limit is used up right now.
  const runsOut = usedUp[model || s.model] ?? null;
  const outLine = runsOut && <span className="warning"> · {runsOut.name}: {runsOut.text}</span>;
  if (!open) {
    return (
      <p className="model-pick-line small">
        <span className="muted">Model:</span>{' '}
        {own ? describeModel({ model: model || s.model, effort: effort || s.effort }, options) : <>as in Settings <span className="muted">({settingsText})</span></>}
        {outLine}
        {' '}
        <button type="button" className="link" onClick={() => setOpen(true)} disabled={disabled} title="Pick the Claude model and reasoning level for this work only">change</button>
      </p>
    );
  }
  return (
    <div className="model-pick">
      <span className="muted small">Model for this work</span>
      <span className="model-picks">
        <select className="plain-select" value={model} disabled={disabled || !options} aria-label="Model"
                onChange={(e) => set({ model: e.target.value })}>
          <option value="">As in Settings ({shortModel(s.model) ?? 'default model'}{usedUpNote(s.model, usedUp)})</option>
          {(options?.models ?? []).filter((m) => m.id).map((m) => (
            <option key={m.id} value={m.id}>{m.name}{usedUpNote(m.id, usedUp)}{claudeWontPick(m.id, options) ? ' · Claude won\'t pick this' : ''}</option>
          ))}
        </select>
        <select className="plain-select" value={effort} disabled={disabled || !options} aria-label="Reasoning level"
                onChange={(e) => set({ effort: e.target.value })}>
          <option value="">As in Settings ({effortWords(s.effort, options) ?? 'default'} reasoning)</option>
          {(options?.efforts ?? []).filter((r) => r.id).map((r) => <option key={r.id} value={r.id}>{r.name} reasoning</option>)}
        </select>
      </span>
      {runsOut && (
        <span className="warning small">
          {runsOut.name}'s own usage limit is {runsOut.text}, as Claude last reported it. Work on {runsOut.name} stops until
          then; another model may be able to carry on.
        </span>
      )}
      <span className="muted small">
        {note ?? 'A smaller model is quicker and uses less of your Claude usage limit; a higher reasoning level thinks longer.'}
      </span>
    </div>
  );
}

/**
 * "Continue with another model…" next to "Continue this task" (branch panel and task details): opens the model and
 * reasoning-level picker, saying which model's usage limit ran out when Claude's stop message named one (`limited`,
 * see limitedModel in server/continue.js, or when the latest usage report says the task's model is used up) and not
 * starting on it (nor on another used-up model while one is left). `current`: the task's own choice ({ model, effort }
 * or null). `onContinue({ model, effort })` starts Claude on the same branch with that choice.
 */
export function ContinueWithModel({ current, limited, onContinue, disabled = false, open: openProp, onOpenChange }) {
  const options = useModelOptions();
  const usedUp = useUsedUpModels();
  // Opened by itself, or from outside (`open` / `onOpenChange`) when something next to it depends on that.
  const [openOwn, setOpenOwn] = useState(false);
  const open = openProp ?? openOwn;
  const setOpen = (on) => {
    setOpenOwn(on);
    onOpenChange?.(on);
  };
  const [picked, setPicked] = useState(undefined); // undefined: not changed yet, so the suggested starting choice
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // The stop message may not name a model, but the latest usage report may say the task's model is used up.
  const runs = effective(current, options).model;
  const out = limited || (usedUp[runs] ? runs : null);
  const value = picked === undefined ? continueChoice(current, out, options, Object.keys(usedUp)) : picked ?? { model: '', effort: '' };
  const hint = limitHint(out);
  const sameAsLimited = !!out && effective(value, options).model === out;
  if (!open) {
    return (
      <button type="button" className="wide" disabled={disabled} onClick={() => setOpen(true)}
              title="Pick another Claude model or reasoning level, then carry on with it right away">
        Continue with another model…
      </button>
    );
  }
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await onContinue({ model: value.model ?? '', effort: value.effort ?? '' });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="continue-model">
      {hint && <p className="warning small">{hint}</p>}
      <ModelPick value={value} onChange={setPicked} open disabled={busy || disabled}
                 note="Claude carries on right away on this branch with this model, and the task keeps it for later." />
      {sameAsLimited && <p className="muted small">This is the model whose limit is used up.</p>}
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <span className="spacer" />
        <button type="button" onClick={() => { setOpen(false); setPicked(undefined); setError(null); }} disabled={busy}>Cancel</button>
        <button type="button" className="primary" onClick={start} disabled={busy || disabled || !options}>
          {busy ? 'Starting…' : `↻ Continue with ${describeModel(effective(value, options), options)}`}
        </button>
      </div>
    </div>
  );
}
