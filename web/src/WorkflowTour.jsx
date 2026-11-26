import { useEffect, useRef } from 'react';
import { stepAfter, stepTrouble } from './workflowTour.js';

/**
 * Code Space's workflows (see docs/code-space.md, "Workflows"): the list to pick one from, and the step-by-step tour
 * of the one picked. The steps come from workflowSteps() in workflowTour.js.
 */

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const CHANGE_WORDS = { new: 'New', changed: 'Changed', removed: 'Taken out' };
const CHANGE_HINT = {
  new: 'This step’s code is new',
  changed: 'This step’s code is changed',
  removed: 'This step’s code is taken out',
};
const DEFAULT_ICON = { subsystem: '◌', file: '●', class: '◆', function: 'ƒ', method: '·' };
/** The words for what happened to a workflow as a whole, when comparing (`status` from server/workflowChanges.js). */
export const WORKFLOW_STATUS = { new: 'New workflow', removed: 'Workflow taken out', touched: 'Changed', same: null };

/** The step's tags when comparing: what happened to its code, and to the step itself in the workflow. */
function StepChips({ s }) {
  const code = s.state === 'removed' ? 'removed' : s.change;
  return (
    <>
      {code && !s.fileChanged && <span className={`cs-tour-chip ${code}`} title={CHANGE_HINT[code]}>{CHANGE_WORDS[code]}</span>}
      {s.fileChanged && <span className="cs-tour-chip changed" title="Its file changed; this part of it wasn’t looked at closely">File changed</span>}
      {s.list === 'added' && <span className="cs-tour-chip new" title="This step was added to the workflow">Added to the workflow</span>}
      {s.list === 'removed' && <span className="cs-tour-chip removed" title="This step was taken out of the workflow">Taken out of the workflow</span>}
      {s.list === 'moved' && <span className="cs-tour-chip changed" title="This step now comes at a different point in the workflow">Moved{s.oldNumber ? ` (was step ${s.oldNumber})` : ''}</span>}
    </>
  );
}

/** The workflows of this project, to pick one and follow it through the space. */
export function WorkflowPicker({ workflows, onPick, changes = null }) {
  return (
    <div className="cs-workflows">
      <p className="small"><b>Workflows</b>: <span className="muted">follow how the parts work together, step by step</span></p>
      <ul className="cs-links">
        {workflows.map((w) => (
          <li key={w.id}>
            <button className="cs-node-link" onClick={() => onPick(w.id)} title={w.description ?? w.name}>
              <span className="cs-wf-icon" aria-hidden="true">⇢</span> {w.name}
              <span className="muted small"> · {plural(w.steps.length, 'step', 'steps')}</span>
              {changes?.get(w.id) && WORKFLOW_STATUS[changes.get(w.id).status] && (
                <span className={`cs-tour-chip wf-${changes.get(w.id).status}`} title={changes.get(w.id).words?.join('; ')}>
                  {WORKFLOW_STATUS[changes.get(w.id).status]}
                </span>
              )}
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
 * Comparing, `change` (from the model's `compare.workflows`) says what happened to the workflow, and the steps carry
 * their marks (markWorkflowChanges, reviewTourSteps). `inReview`: shown in the review view, where there is no space
 * to fly through: clicking a step opens its changed lines instead, and there are no previous and next buttons.
 */
export function WorkflowTour({ workflow, steps, current, kindIcon = DEFAULT_ICON, onStep, onClose, change = null, inReview = false }) {
  const listRef = useRef(null);
  useEffect(() => {
    if (current == null) return;
    listRef.current?.querySelector(`[data-step="${current}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [current]);
  const missing = steps.filter((s) => s.state === 'missing' || s.state === 'removed').length;
  const atStart = current == null || current <= 0;
  const atEnd = current != null && current >= steps.length - 1;
  return (
    <div className={`cs-tour${inReview ? ' in-review' : ''}`} role="region" aria-label={`Workflow: ${workflow.name}`}>
      <button className="cs-tour-close" onClick={onClose} aria-label="Close this workflow" title="Close this workflow">×</button>
      <p className="cs-tour-kicker small">
        Workflow{change && WORKFLOW_STATUS[change.status] && <span className={`cs-tour-chip wf-${change.status}`}>{WORKFLOW_STATUS[change.status]}</span>}
      </p>
      <h3 className="cs-tour-name">{workflow.name}</h3>
      {workflow.description && <p className="small cs-tour-desc">{workflow.description}</p>}
      {change && change.status !== 'same' && change.words?.length > 0 && (
        <p className="small cs-tour-changes">This change {change.words.join('; ')}.</p>
      )}
      {change && change.status === 'same' && <p className="small muted">This change doesn’t touch this workflow.</p>}
      {missing > 0 && (
        <p className="small cs-tour-missing-note">
          {missing === 1 ? 'One step’s code wasn’t found' : `${missing} steps’ code wasn’t found`}{inReview ? '.' : <>; the route jumps over {missing === 1 ? 'it' : 'them'}.</>}
        </p>
      )}
      {inReview && steps.length > 0 && <p className="small muted">Click a step to see what changed in its code.</p>}
      {!inReview && <div className="cs-tour-controls">
        <button onClick={() => onStep(stepAfter(steps, current, -1))} disabled={atStart || !steps.length}
                title="Fly back to the step before">← Previous step</button>
        <span className="small muted cs-tour-at">
          {!steps.length ? 'No steps' : current == null ? plural(steps.length, 'step', 'steps') : `Step ${current + 1} of ${steps.length}`}
        </span>
        <button className="primary" onClick={() => onStep(stepAfter(steps, current, 1))} disabled={atEnd || !steps.length}
                title={current == null ? 'Fly to the first step' : 'Fly to the next step'}>{current == null ? 'Start →' : 'Next step →'}</button>
      </div>}
      {!steps.length && <p className="muted small">This workflow doesn’t list any steps yet.</p>}
      <ol className="cs-tour-steps" ref={listRef}>
        {steps.map((s, i) => {
          const trouble = stepTrouble(s);
          const description = s.node?.description;
          const title = inReview
            ? (s.change || s.fileChanged ? 'See what changed in this step’s code' : s.state === 'found' ? 'See this step’s code' : s.id)
            : s.state === 'found' || s.state === 'removed' ? 'Fly to this step and read about it' : s.id;
          return (
            <li key={`${i}:${s.id}`} data-step={i} className="cs-tour-item">
              {i > 0 && <div className="cs-tour-arrow" aria-hidden="true">↓</div>}
              <button className={`cs-tour-step ${s.state}${i === current ? ' on' : ''}${s.change ? ` ${s.change}` : ''}${s.list ? ` list-${s.list}` : ''}`}
                      onClick={() => onStep(i)} title={title}>
                <span className="cs-tour-num">{s.number ?? '–'}</span>
                <span className="cs-tour-body">
                  <span className="cs-tour-title">
                    <span className={`cs-kind-icon ${s.kind}`}>{kindIcon[s.kind] ?? '·'}</span> <b>{s.name}</b>
                    <StepChips s={s} />
                    {s.descriptionChanged && <span className="cs-desc-key" title="Its description was written or reworded"> ✎</span>}
                  </span>
                  <span className="cs-tour-where">
                    {s.kind === 'subsystem' ? 'A part of the project'
                      : <>{s.file?.path ?? s.path ?? s.id.split('#')[0]}{s.part && <> · in <i>{s.part.name}</i></>}</>}
                  </span>
                  {trouble ? (
                    <span className={`cs-tour-trouble ${s.state}`}>{s.state === 'loading' && <span className="spinner" />}{trouble}</span>
                  ) : description ? (
                    <span className="cs-tour-text">{description}</span>
                  ) : (
                    <span className="cs-tour-text none">Not described yet.</span>
                  )}
                  {s.text && <span className="cs-tour-note">{s.text}</span>}
                  {s.textChanged && (
                    <span className="cs-tour-reworded small">
                      ✎ The workflow’s words for this step were {s.previousText ? <>reworded. Before: “{s.previousText}”</> : 'added'}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
