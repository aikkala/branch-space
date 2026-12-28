import { Fragment, useEffect, useState } from 'react';
import { api, MODEL_OUTCOMES_EVENT } from './api.js';
import { SettingSwitch } from './SettingsLayout.jsx';
import { BY, BY_WORDS, MIN_SAMPLES, SURVIVAL_DAYS, branchLine, branchTitle, effortTitle, keptText, rateText, roundsText } from '../../server/outcomeStats.js';

// How the work built with each model pick held up in this project (GET /api/model-outcomes, see
// server/modelOutcomes.js): loaded once per page and shared, and again when the server says it changed. Shown in
// Settings → Claude models (OutcomesCard), on the task model chip (taskModelTag) and in a finished branch's panel
// (BranchOutcome). Nothing shows while tracking is off (the server then sends no rows).

let cached = null;
let loading = null;
const listeners = new Set();
function load() {
  loading ??= api('/api/model-outcomes')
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
function put(d) {
  cached = d;
  for (const l of listeners) l(d);
}
if (typeof window !== 'undefined') window.addEventListener(MODEL_OUTCOMES_EVENT, () => listeners.size && load());

/** The numbers (null while loading, or on the start screen). */
export function useModelOutcomes() {
  const [data, setData] = useState(cached);
  useEffect(() => {
    listeners.add(setData);
    load();
    return () => listeners.delete(setData);
  }, []);
  return data;
}

const COLUMNS = [
  { id: 'n', label: 'Tasks', title: 'Tasks built with this pick (model + reasoning level) in this project' },
  { id: 'rework', label: 'Rework', title: 'Needed rework: the branch was discarded without merging, the model was switched partway (not because a usage limit ran out), or the task was started over. Out of the tasks whose branch was merged or discarded.' },
  { id: 'followUps', label: 'Follow-ups', title: 'Needed follow-up fixes: later work on the same branch, or a task started within a week of the merge that changed the same functions. Out of the tasks merged at least a week ago.' },
  { id: 'kept', label: `Kept ${SURVIVAL_DAYS[0]}\u00a0d`, title: `Lines kept: of the lines the branches added or changed, how many git blame still gives to them on the main line ${SURVIVAL_DAYS[0]} days after the merge (the rest were rewritten later). Measured in the background.` },
  { id: 'rounds', label: 'Rounds', title: 'Effort during the job: continue rounds and answers to Claude\'s questions per task. Hover over a cell for failed test runs, failures in Branch Space\'s check and review fix rounds.' },
];

function cells(t) {
  const k = t.kept[SURVIVAL_DAYS[0]];
  const k30 = t.kept[SURVIVAL_DAYS[1]];
  return {
    n: { text: String(t.n) },
    rework: { text: rateText(t.rework), title: t.rework.of ? `${t.rework.count} of ${t.rework.of} settled tasks needed rework` : 'None merged or discarded yet' },
    followUps: { text: rateText(t.followUps), title: t.followUps.of ? `${t.followUps.count} of ${t.followUps.of} needed follow-up fixes` : 'None merged a week ago yet' },
    kept: {
      text: keptText(k) ?? '–',
      title: k.total
        ? `${k.kept} of ${k.total} lines kept after ${SURVIVAL_DAYS[0]} days, over ${k.tasks} task${k.tasks === 1 ? '' : 's'}${k30.total ? `; after ${SURVIVAL_DAYS[1]} days ${keptText(k30)}${k30.tasks >= MIN_SAMPLES ? '' : ' lines'}` : ''}`
        : `Measured ${SURVIVAL_DAYS[0]} days after a merge`,
    },
    rounds: { text: roundsText(t), title: effortTitle(t) },
  };
}

/** Who picked it, in words: "Planner 4 · You 2". */
const byWords = (row) => BY.filter((b) => row.by[b]?.n).map((b) => `${BY_WORDS[b]} ${row.by[b].n}`).join(' · ');

function Row({ row, label, title, className = '', onToggle = null, open = false }) {
  const c = cells(row);
  return (
    <tr className={className}>
      <th scope="row" title={title}>
        {onToggle ? (
          <button type="button" className="link outcomes-toggle" aria-expanded={open} onClick={onToggle}>
            <span aria-hidden="true">{open ? '▾' : '▸'}</span> {label}
          </button>
        ) : label}
      </th>
      {COLUMNS.map((col) => <td key={col.id} title={c[col.id].title}>{c[col.id].text}</td>)}
    </tr>
  );
}

/**
 * Under the model picks in Settings → Claude models: this project's two switches ("Track how model picks hold up",
 * "Use in model suggestions", Settings' usual switch rows), the table (one row per pick used, opening to who picked it and the task shapes with
 * enough tasks) and "Clear collected data". Explanations are in hover text.
 */
export function OutcomesCard() {
  const data = useModelOutcomes();
  const [open, setOpen] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState(null);
  if (!data) return null;
  const { track, suggest } = data.settings;
  const save = async (body, url = '/api/model-outcomes/settings') => {
    setSaving(true);
    setError(null);
    try {
      put(await api(url, body));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
      setClearing(false);
    }
  };
  const toggle = (key) => setOpen((s) => {
    const next = new Set(s);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  return (
    <div className="outcomes-card">
      <h4>How model picks hold up <span className="muted small">· this project</span></h4>
      <SettingSwitch checked={track} disabled={saving} onChange={(on) => save({ track: on })}
                     title="Track how model picks hold up"
                     hint="Rework, follow-up fixes and lines kept for each task."
                     rowTitle="Keeps, for each task, how its work held up: rework, follow-up fixes, lines still there after 14 and 30 days, and the rounds it took. Off: nothing is collected or measured and nothing is shown; what was collected stays until you clear it." />
      <SettingSwitch checked={track && suggest} disabled={saving || !track} onChange={(on) => save({ suggest: on })}
                     title="Use in model suggestions"
                     hint={track ? 'Claude sees how earlier picks held up when it suggests a model.' : 'Only while tracking is on.'}
                     rowTitle={track
                       ? 'Tells Claude, when it suggests a model for a task, how earlier picks held up here (only picks with at least 5 tasks). Off: the numbers are still kept and shown, but Claude gets none of them.'
                       : 'Only while tracking is on'} />
      {track && !data.rows.length && <p className="muted small outcomes-empty">Nothing yet: this fills in as Claude finishes tasks here.</p>}
      {track && data.rows.length > 0 && (
        <div className="outcomes-table-wrap">
          <table className="outcomes-table">
            <thead>
              <tr>
                <th scope="col" title="The model and reasoning level a task was built with. Calibration, not model quality: easier tasks often get the faster models.">Pick</th>
                {COLUMNS.map((col) => <th key={col.id} scope="col" title={col.title}>{col.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => {
                const isOpen = open.has(row.key);
                return (
                  <Fragment key={row.key}>
                    <Row row={row} label={row.label} open={isOpen} onToggle={() => toggle(row.key)}
                         title={`When ${row.label} was picked here. Picked by: ${byWords(row)}. Open it for who picked it and the task shapes with at least ${MIN_SAMPLES} tasks.`} />
                    {isOpen && BY.filter((b) => row.by[b]?.n).map((b) => (
                      <Row key={b} row={row.by[b]} label={BY_WORDS[b]} className="outcomes-sub"
                           title={b === 'plan' ? 'Picked by Claude when planning' : b === 'person' ? 'Picked by you' : b === 'chat' ? 'Suggested by Claude in the chat' : 'Built with Settings’ model (no pick of its own)'} />
                    ))}
                    {isOpen && row.slices.map((s) => (
                      <Row key={`${s.dim}:${s.id}`} row={s} label={s.label} className="outcomes-sub outcomes-slice" title={`Tasks ${s.label} built with ${row.label}`} />
                    ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {(data.collected > 0 || error) && (
        <div className="outcomes-actions">
          {clearing ? (
            <>
              <button className="danger" disabled={saving} onClick={() => save({}, '/api/model-outcomes/clear')}>Clear {data.collected} record{data.collected === 1 ? '' : 's'}</button>
              <button disabled={saving} onClick={() => setClearing(false)}>Keep them</button>
            </>
          ) : data.collected > 0 && (
            <button className="link small" onClick={() => setClearing(true)}
                    title="Forgets how this project's earlier tasks held up (the switches stay as they are)">Clear collected data</button>
          )}
          {error && <span className="error">{error}</span>}
        </div>
      )}
    </div>
  );
}

/** The one line in a finished branch's panel: that branch's own signals ("1 follow-up fix · 82% of lines kept after 14 days"). */
export function BranchOutcome({ branch }) {
  const data = useModelOutcomes();
  const s = data?.settings?.track ? data.branches?.[branch] : null;
  const line = branchLine(s);
  if (!line) return null;
  return <p className="muted small branch-outcome" title={branchTitle(s)}>{line}</p>;
}
