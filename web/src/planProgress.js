// The progress bar of Claude's work on a branch: from the checklist of steps Claude keeps while it works
// (job.plan, see server/plan.js). It shows how far along the work is if all goes as Claude expects.

/**
 * How far along a job's plan is: `{ done, total, fraction, current, label, title }`, or null when Claude hasn't
 * written a plan (yet). `current` is the first step not ticked off (null when all are), `label` e.g. "3 of 7 steps done".
 */
export function planProgress(job) {
  const plan = job?.plan;
  const steps = Array.isArray(plan?.steps) ? plan.steps.filter((s) => s && typeof s.text === 'string') : [];
  if (!steps.length) return null;
  const total = steps.length;
  const done = steps.filter((s) => s.done).length;
  const current = steps.find((s) => !s.done)?.text ?? null;
  const label = done === total ? (total === 1 ? 'The one step is done' : `All ${total} steps done`) : `${done} of ${total} ${total === 1 ? 'step' : 'steps'} done`;
  const title = steps.map((s) => `${s.done ? '✓' : '○'} ${s.text}`).join('\n');
  return { steps, done, total, fraction: done / total, current, label, title };
}

/** The short count shown under a branch's name in the picture, e.g. "3/7". */
export function planCount(job) {
  const p = planProgress(job);
  return p ? `${p.done}/${p.total}` : null;
}

/**
 * The small text under a running branch's name: "Claude working · 3/7 · <activity>", kept within `max` characters
 * of activity-and-count, so the label never grows wider than the room the picture keeps for it.
 */
export function workingText(job, max = 48) {
  const count = planCount(job);
  const prefix = count ? `${count} · ` : '';
  return `Claude working · ${prefix}${String(job?.activity ?? '').slice(0, Math.max(0, max - prefix.length))}`;
}
