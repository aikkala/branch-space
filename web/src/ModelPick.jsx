import { useEffect, useState } from 'react';
import { api } from './api.js';
import { describeModel, effortWords, settingsBuild, shortModel } from './taskModel.js';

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

/**
 * The "Model" choice of the New task and New branch windows, and of a task's details: folded away as one line
 * ("Model: as in Settings (Opus · high reasoning) · change") until opened, then a model and a reasoning level, each
 * starting at "As in Settings". `value`: { model, effort } or null (Settings); `onChange(value)` gets null when
 * both are back on Settings. `open`: start opened.
 */
export function ModelPick({ value, onChange, disabled = false, open: startOpen = false, note = null }) {
  const options = useModelOptions();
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
  if (!open) {
    return (
      <p className="model-pick-line small">
        <span className="muted">Model:</span>{' '}
        {own ? describeModel({ model: model || s.model, effort: effort || s.effort }, options) : <>as in Settings <span className="muted">({settingsText})</span></>}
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
          <option value="">As in Settings ({shortModel(s.model) ?? 'default model'})</option>
          {(options?.models ?? []).filter((m) => m.id).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <select className="plain-select" value={effort} disabled={disabled || !options} aria-label="Reasoning level"
                onChange={(e) => set({ effort: e.target.value })}>
          <option value="">As in Settings ({effortWords(s.effort, options) ?? 'default'} reasoning)</option>
          {(options?.efforts ?? []).filter((r) => r.id).map((r) => <option key={r.id} value={r.id}>{r.name} reasoning</option>)}
        </select>
      </span>
      <span className="muted small">
        {note ?? 'A smaller model is quicker and uses less of your Claude usage limit; a higher reasoning level thinks longer.'}
      </span>
    </div>
  );
}
