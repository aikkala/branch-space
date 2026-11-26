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
    { id: 'evidence', title: 'Evidence', hint: 'Coming later', count: null, attention: false },
    { id: 'design', title: 'What changed in the design', hint: 'The parts of the project, files, classes and functions it touches', count: design ? design.subsystems.length : null, attention: false },
    { id: 'closer', title: 'Where to look closely', hint: 'Descriptions that may not match, and code that may be affected', count: closer ? looks : null, attention: looks > 0 },
    { id: 'diffs', title: 'The changes', hint: 'Every changed file, one click from its lines', count: design ? design.files.length + design.others.length : null, attention: false },
  ];
}
