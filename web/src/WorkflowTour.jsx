import { useEffect, useRef } from 'react';
import { stepAfter, stepTrouble } from './workflowTour.js';

/**
 * Code Space's workflows (see docs/code-space.md, "Workflows"): the list to pick one from, and the step-by-step tour
 * of the one picked. The steps come from workflowSteps() in workflowTour.js.
 */

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const CHANGE_WORDS = { new: 'New', changed: 'Changed' };

/** The workflows of this project, to pick one and follow it through the space. */
export function WorkflowPicker({ workflows, onPick }) {
  return (
    <div className="cs-workflows">
      <p className="small"><b>Workflows</b>: <span className="muted">follow how the parts work together, step by step</span></p>
      <ul className="cs-links">
        {workflows.map((w) => (
          <li key={w.id}>
            <button className="cs-node-link" onClick={() => onPick(w.id)} title={w.description ?? w.name}>
              <span className="cs-wf-icon" aria-hidden="true">⇢</span> {w.name}
              <span className="muted small"> · {plural(w.steps.length, 'step', 'steps')}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One workflow as a numbered list of steps, top to bottom, with arrows between them. `current`: the step the tour
 * is at (or null); `onStep(i)` goes to step i (the page flies there and opens its panel); `onClose()` ends the tour.
 */
export function WorkflowTour({ workflow, steps, current, kindIcon, onStep, onClose }) {
  const listRef = useRef(null);
  useEffect(() => {
    if (current == null) return;
    listRef.current?.querySelector(`[data-step="${current}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [current]);
  const missing = steps.filter((s) => s.state === 'missing' || s.state === 'removed').length;
  const atStart = current == null || current <= 0;
  const atEnd = current != null && current >= steps.length - 1;
  return (
    <div className="cs-tour" role="region" aria-label={`Workflow: ${workflow.name}`}>
      <button className="cs-tour-close" onClick={onClose} aria-label="Close this workflow" title="Close this workflow">×</button>
      <p className="cs-tour-kicker small">Workflow</p>
      <h3 className="cs-tour-name">{workflow.name}</h3>
      {workflow.description && <p className="small cs-tour-desc">{workflow.description}</p>}
      {missing > 0 && (
        <p className="small cs-tour-missing-note">
          {missing === 1 ? 'One step’s code wasn’t found' : `${missing} steps’ code wasn’t found`}; the route jumps over {missing === 1 ? 'it' : 'them'}.
        </p>
      )}
      <div className="cs-tour-controls">
        <button onClick={() => onStep(stepAfter(steps, current, -1))} disabled={atStart || !steps.length}
                title="Fly back to the step before">← Previous step</button>
        <span className="small muted cs-tour-at">
          {!steps.length ? 'No steps' : current == null ? plural(steps.length, 'step', 'steps') : `Step ${current + 1} of ${steps.length}`}
        </span>
        <button className="primary" onClick={() => onStep(stepAfter(steps, current, 1))} disabled={atEnd || !steps.length}
                title={current == null ? 'Fly to the first step' : 'Fly to the next step'}>{current == null ? 'Start →' : 'Next step →'}</button>
      </div>
      {!steps.length && <p className="muted small">This workflow doesn’t list any steps yet.</p>}
      <ol className="cs-tour-steps" ref={listRef}>
        {steps.map((s, i) => {
          const trouble = stepTrouble(s);
          const description = s.node?.description;
          return (
            <li key={`${i}:${s.id}`} data-step={i} className="cs-tour-item">
              {i > 0 && <div className="cs-tour-arrow" aria-hidden="true">↓</div>}
              <button className={`cs-tour-step ${s.state}${i === current ? ' on' : ''}${s.change ? ` ${s.change}` : ''}`}
                      onClick={() => onStep(i)}
                      title={s.state === 'found' || s.state === 'removed' ? 'Fly to this step and read about it' : s.id}>
                <span className="cs-tour-num">{s.number}</span>
                <span className="cs-tour-body">
                  <span className="cs-tour-title">
                    <span className={`cs-kind-icon ${s.kind}`}>{kindIcon[s.kind] ?? '·'}</span> <b>{s.name}</b>
                    {s.change && <span className={`cs-tour-chip ${s.change}`}>{CHANGE_WORDS[s.change]}</span>}
                    {s.descriptionChanged && <span className="cs-desc-key" title="Its description was written or reworded"> ✎</span>}
                  </span>
                  <span className="cs-tour-where">
                    {s.kind === 'subsystem' ? 'A part of the project'
                      : <>{s.file?.path ?? s.id.split('#')[0]}{s.part && <> · in <i>{s.part.name}</i></>}</>}
                  </span>
                  {trouble ? (
                    <span className={`cs-tour-trouble ${s.state}`}>{s.state === 'loading' && <span className="spinner" />}{trouble}</span>
                  ) : description ? (
                    <span className="cs-tour-text">{description}</span>
                  ) : (
                    <span className="cs-tour-text none">Not described yet.</span>
                  )}
                  {s.text && <span className="cs-tour-note">{s.text}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
