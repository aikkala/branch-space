/**
 * Plain-language pieces of the review view (ReviewView.jsx), kept apart so they can be tested without a browser.
 */

export const CHANGE_WORD = { new: 'New', changed: 'Changed', removed: 'Taken out' };
export const ROLE_WORD = { test: 'tests', docs: 'text / docs', style: 'looks (styles)', settings: 'settings', asset: 'picture or file', script: 'script', page: 'web page', other: '' };

/** "Store.get()" for a function or method, "Store" for a class, the file's path for a file. */
export function itemLabel(item) {
  if (!item.kind || item.kind === 'file') return item.path;
  const name = item.qualified ?? item.name;
  return item.kind === 'class' ? name : `${name}()`;
}

const MISMATCH_TEXT = {
  code: { title: 'The code changed a lot, but its description didn’t', hint: '— check the description still says what it does.' },
  description: { title: 'The description was reworded, but the code didn’t change', hint: '— check the new words are right.' },
  undescribed: { title: 'New, with no description yet', hint: '— worth a sentence on what it is for.' },
};

/** The description mismatches grouped by why, in the order to read them: [{ reason, title, hint, items }]. */
export function mismatchGroups(mismatches = []) {
  return ['code', 'description', 'undescribed']
    .map((reason) => ({ reason, ...MISMATCH_TEXT[reason], items: mismatches.filter((m) => m.reason === reason) }))
    .filter((g) => g.items.length);
}

const n = (count, one, many) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const parts = (c) => [['new', 'new'], ['changed', 'changed'], ['removed', 'taken out']].filter(([k]) => c?.[k] > 0).map(([k, w]) => `${c[k].toLocaleString()} ${w}`).join(', ');

/** "Files: 1 new, 2 changed · Classes and functions: 3 new · +40 −12 lines" for the design step. */
export function totalsText(t) {
  const out = [];
  const f = parts(t.files);
  const s = parts(t.symbols);
  if (f) out.push(`Files: ${f}`);
  if (s) out.push(`Classes and functions: ${s}`);
  if (t.lines && (t.lines.added || t.lines.removed)) out.push(`+${t.lines.added.toLocaleString()} −${t.lines.removed.toLocaleString()} lines`);
  if (t.descriptions) out.push(`${n(t.descriptions, 'description', 'descriptions')} written or reworded`);
  return out.join(' · ') || 'No changes to the code.';
}

/**
 * The five steps for the list at the top: [{ id, title, hint, count, attention }]. `count` is what there is to look
 * at in that step (null when it doesn't apply); `attention` marks step 4 when something stands out there.
 */
export function reviewSteps(view) {
  const closer = view?.closer;
  const design = view?.design;
  const looks = closer ? closer.mismatches.length + closer.moreMismatches + (closer.affectedCount.files ?? 0) + (closer.affectedCount.symbols ?? 0) : 0;
  return [
    { id: 'asked', title: 'What was asked', hint: 'The task or the PR’s description, and what counts as done', count: null, attention: false },
    evidenceStep(view?.evidence),
    { id: 'design', title: 'What changed in the design', hint: 'The workflows, parts of the project, files, classes and functions it touches', count: design ? design.subsystems.length : null, attention: false },
    { id: 'closer', title: 'Where to look closely', hint: 'Descriptions that may not match, and code that may be affected', count: closer ? looks : null, attention: looks > 0 },
    { id: 'diffs', title: 'The changes', hint: 'Every changed file, one click from its lines', count: design ? design.files.length + design.others.length : null, attention: false },
  ];
}

/** Step 2's entry in the list at the top: what there is, and whether something is missing or didn't hold. */
export function evidenceStep(ev) {
  const step = { id: 'evidence', title: 'Evidence', hint: 'What shows the work does what was asked, and what Branch Space checked itself', count: null, attention: false };
  if (!ev) return step;
  const c = ev.counts ?? {};
  return { ...step, count: c.claims ?? 0, attention: !ev.hasManifest || c.gaps > 0 || c.unexplained > 0 || c.failed > 0 || ev.errors?.length > 0 };
}

export const TRUST_WORD = { checked: 'Branch Space checked', failed: 'Checked: didn’t hold', claude: 'Claude says' };
export const TRUST_HINT = {
  checked: 'Branch Space ran this again itself, in a fresh copy, and it held.',
  failed: 'Branch Space ran this again itself, in a fresh copy, and it did not hold.',
  claude: 'Only Claude says so: Branch Space hasn’t run it again (or can’t, such as for a picture).',
};

export const VERDICT = {
  proves: { word: 'Failed before, passes now', hint: 'The strongest proof: the test catches what was missing and the new code fixes it.' },
  passes: { word: 'Passed before and passes now', hint: 'Fine, but it doesn’t show the change made a difference.' },
  broke: { word: 'Passed before, fails now', hint: 'Something that worked has stopped working.' },
  fails: { word: 'Fails now', hint: 'The test doesn’t pass on the new code.' },
  error: { word: 'Couldn’t be run', hint: 'Branch Space couldn’t run this test.' },
};

/** "3 claims · 1 checked by Branch Space · 1 test failed before and passes now · 1 gap" for the top of step 2. */
export function evidenceSummary(ev) {
  if (!ev?.hasManifest) return 'Claude wrote down no evidence for this work.';
  const c = ev.counts;
  const out = [n(c.claims, 'claim', 'claims')];
  if (c.checked) out.push(`${n(c.checked, 'piece', 'pieces')} of evidence checked by Branch Space`);
  if (c.proves) out.push(`${n(c.proves, 'test', 'tests')} failed before and ${c.proves === 1 ? 'passes' : 'pass'} now`);
  if (c.failed) out.push(`${n(c.failed, 'check', 'checks')} didn’t hold`);
  if (c.gaps) out.push(`${n(c.gaps, 'done-condition', 'done-conditions')} with no evidence`);
  if (c.unexplained) out.push(`${n(c.unexplained, 'unexplained change', 'unexplained changes')}`);
  return out.join(' · ');
}

/**
 * The Evidence step's claims grouped under the workflows they support (a claim's `workflow:`), in the order of the
 * review's workflows, then the claims tied to none: [{ id, name, claims }] (id null for the last group). A claim that
 * supports two workflows shows under both. Null when no claim names a workflow, so there is nothing to group by.
 */
export function workflowGroups(claims = [], workflows = []) {
  if (!claims?.some((c) => c.workflows?.length)) return null;
  const out = [];
  for (const w of workflows ?? []) {
    const mine = claims.filter((c) => c.workflows?.includes(w.id));
    if (mine.length) out.push({ id: w.id, name: w.name, claims: mine });
  }
  const none = claims.filter((c) => !c.workflows?.length);
  if (none.length) out.push({ id: null, name: null, claims: none });
  return out;
}

/**
 * What clicking a workflow step in the review opens (a step from reviewTourSteps in workflowTour.js): its file, class
 * or function, as the review's diff window takes it, or null when there is nothing to show (a whole part of the
 * project, or code that isn't there). A class or function that wasn't looked at closely opens its file's changes.
 */
export function stepTarget(step) {
  if (!step || step.kind === 'subsystem' || !step.file?.path) return null;
  if (step.state === 'missing') return null;
  const change = step.change && !step.fileChanged ? step.change : null;
  const oldPath = step.file.oldPath ?? null;
  if (step.kind === 'file' || step.fileChanged || !String(step.id).includes('#')) {
    return { id: step.file.path, kind: 'file', path: step.file.path, oldPath, change: step.fileChanged ? 'changed' : change };
  }
  const qualified = String(step.id).slice(String(step.id).indexOf('#') + 1);
  return { id: step.id, kind: step.kind, path: step.file.path, oldPath, qualified, name: qualified, change };
}
