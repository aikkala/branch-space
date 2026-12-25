import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { useUsedUpModels, usedUpNote } from './ModelPick.jsx';
import { defaultEffortOption, defaultModelOption, defaultsTitle } from './taskModel.js';

// The "Set up this project" card: shown floating over the picture (not a window; the picture stays usable) the first
// time a project is opened, until the person answers it (see server/setupCard.js). It holds the few choices that
// matter most, each the same setting Settings changes (nothing is kept twice):
// - the model and reasoning level for building branches (Settings → Claude → Claude models, for every project),
// - whether Claude chooses a model for each task when planning (same place),
// - whether autopilot carries on by itself after Claude's usage limit resets (Settings → Project → Autopilot).
// "Looks good" and × keep it as it is; "Open Settings" opens Settings at the Claude models. All three dismiss the card.

/**
 * `autopilot`: the project's autopilot state (resumeAfterLimit); `onAutopilot(change)` saves it. `onDone()`: the card
 * was answered; `onOpenSettings()`: also open Settings.
 */
export function SetupCard({ autopilot = null, onAutopilot = null, onDone, onOpenSettings }) {
  const usedUp = useUsedUpModels();
  const [models, setModels] = useState(null);
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState(null);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    let live = true;
    api('/api/models').then((d) => live && setModels(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);

  // Just under the top bar, however many rows it takes at this width (as the "uses bike-fit?" suggestion).
  const ref = useRef(null);
  const [top, setTop] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const bar = el?.closest('.app')?.querySelector('.topbar');
    if (!el || !bar) return undefined;
    const place = () => {
      const stage = el.offsetParent?.getBoundingClientRect().top ?? 0;
      setTop(Math.max(8, Math.round(bar.getBoundingClientRect().bottom - stage + 8)));
    };
    place();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    ro?.observe(bar);
    window.addEventListener('resize', place);
    return () => { ro?.disconnect(); window.removeEventListener('resize', place); };
  }, []);

  const save = async (what, body) => {
    setSaving(what);
    setError(null);
    try {
      setModels(await api('/api/models', body));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(null);
    }
  };
  const dismiss = async (then) => {
    setClosing(true);
    setError(null);
    try {
      await api('/api/setup-card/dismiss', {});
      then?.();
      onDone?.();
    } catch (e) {
      setError(e.message);
      setClosing(false);
    }
  };

  const build = models?.choices?.build ?? { model: '', effort: '' };
  const buildUse = models?.uses?.find((u) => u.id === 'build');
  const suggest = models?.planModels?.suggest;
  return (
    <section ref={ref} className="setup-card" aria-label="Set up this project" style={top != null ? { '--setup-top': `${top}px` } : undefined}>
      <div className="setup-card-head">
        <h3>Set up this project</h3>
        <button className="setup-card-close" aria-label="Close" disabled={closing} onClick={() => dismiss()}
                title="Keeps these choices as they are and doesn't show this card again for this project (same as Looks good)">×</button>
      </div>
      {!models && !error && <p className="muted small">Loading…</p>}
      {models && (
        <div className="setup-card-rows">
          <div className="setup-card-row"
               title={`The Claude model and reasoning level that builds branches: ${buildUse?.hint ?? 'working on tasks'} Saved for all projects; the same choice as Settings → Claude → Claude models → Building branches. A task can still have its own.`}>
            <span className="setup-card-label">Building branches</span>
            <span className="setup-card-picks" title={!build.model || !build.effort ? defaultsTitle(models) : undefined}>
              <select className="plain-select" value={build.model} disabled={saving === 'build'} aria-label="Model for building branches"
                      onChange={(e) => save('build', { choices: { build: { model: e.target.value } } })}>
                {models.models.map((m) => <option key={m.id} value={m.id}>{m.id ? m.name : defaultModelOption(models)}{usedUpNote(m.id, usedUp)}</option>)}
              </select>
              <select className="plain-select" value={build.effort} disabled={saving === 'build'} aria-label="Reasoning level for building branches"
                      onChange={(e) => save('build', { choices: { build: { effort: e.target.value } } })}>
                {models.efforts.map((r) => <option key={r.id} value={r.id}>{r.id ? `${r.name} reasoning` : defaultEffortOption(models)}</option>)}
              </select>
            </span>
          </div>
          {models.planModels && (
            <label className="setup-card-row"
                   title="When Claude plans the tasks (✦ Plan tasks, or autopilot), it also suggests a model and reasoning level for each waiting task. Off: tasks use the model for building branches. A model you pick for a task yourself is always kept. Saved for all projects; the same switch as in Settings → Claude → Claude models.">
              <span className="setup-card-label">Claude picks each task’s model</span>
              <input type="checkbox" role="switch" className="switch" checked={!!suggest} disabled={saving === 'planModels'}
                     onChange={(e) => save('planModels', { planModels: { suggest: e.target.checked } })} />
            </label>
          )}
        </div>
      )}
      {autopilot && onAutopilot && (
        <div className="setup-card-rows">
          <label className="setup-card-row"
                 title="When Claude's usage limit is used up while autopilot works, it waits and then carries on with the task it was working on. Off: it stops instead and carries on when you switch it on again. Saved for this project; the same switch as Settings → Project → Autopilot.">
            <span className="setup-card-label">Autopilot carries on after a usage limit</span>
            <input type="checkbox" role="switch" className="switch" checked={autopilot.resumeAfterLimit !== false}
                   onChange={(e) => onAutopilot({ resumeAfterLimit: e.target.checked })} />
          </label>
        </div>
      )}
      {error && <p className="error small">{error}</p>}
      <div className="setup-card-actions">
        <button className="primary" disabled={closing} onClick={() => dismiss()}
                title="Keeps these choices and doesn't show this card again for this project">Looks good</button>
        <button disabled={closing} onClick={() => dismiss(onOpenSettings)}
                title="Opens Settings at the Claude models, where everything else is too; this card doesn't come back">Open Settings</button>
      </div>
    </section>
  );
}
