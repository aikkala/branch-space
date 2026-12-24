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

const list = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/**
 * Step 3's short summary: { text, workflows, parts }. `text` is one or two plain sentences, such as "Touches 2
 * workflows and 3 parts of the app. In all: 1 new file and 4 changed, +40 −12 lines."; `workflows` (the touched
 * ones) and `parts` are what it names, [{ id, name }], biggest change first, for the page to show beside it.
 */
export function designSummary(design) {
  const workflows = (design?.workflows ?? []).filter((w) => w.status !== 'same').map((w) => ({ id: w.id, name: w.name, status: w.status }));
  const parts = (design?.subsystems ?? []).map((s) => ({ id: s.id, name: s.name }));
  const others = design?.others?.length ?? 0;
  if (!design || (!design.files?.length && !others && !workflows.length)) return { text: 'Nothing in the code is changed.', workflows, parts };
  const what = [];
  if (workflows.length) what.push(n(workflows.length, 'workflow', 'workflows'));
  if (parts.length) what.push(`${n(parts.length, 'part', 'parts')} of the app`);
  const out = [what.length ? `Touches ${list(what)}.` : 'Touches no part of the app’s code.'];
  const t = design.totals ?? {};
  const f = t.files ?? {};
  const files = [['new', 'new'], ['changed', 'changed'], ['removed', 'taken out']].filter(([k]) => f[k] > 0).map(([k, w], i) => (i === 0 ? `${n(f[k], `${w} file`, `${w} files`)}` : `${f[k].toLocaleString()} ${w}`));
  const bits = [];
  if (files.length) bits.push(list(files));
  if (others) bits.push(n(others, 'other file (not code)', 'other files (not code)'));
  if (t.lines && (t.lines.added || t.lines.removed)) bits.push(`+${t.lines.added.toLocaleString()} −${t.lines.removed.toLocaleString()} lines`);
  if (bits.length) out.push(`In all: ${bits.join(', ')}.`);
  return { text: out.join(' '), workflows, parts };
}

/** How a file, class or function is named in a sentence: a file by its name only, the rest as itemLabel does. */
const shortName = (item) => (!item.kind || item.kind === 'file' ? String(item.path ?? item.id).split('/').pop() : itemLabel(item));
/** A changed part given by its id ("a.js" or "a.js#Store.get"), named for a sentence. */
const nameOfId = (id, byId) => {
  const known = byId?.get(id);
  if (known) return shortName(known);
  const i = id.indexOf('#');
  return i < 0 ? id.split('/').pop() : `${id.slice(i + 1)}()`;
};

/** One plain sentence on why a description mismatch (from step 4's list) is worth a look. */
function mismatchWhy(m) {
  if (m.reason === 'code') {
    const size = m.size > 0 ? ` (${n(m.size, 'line', 'lines')})` : '';
    return `Its code changed${size} but its description didn’t, so the description may be out of date.`;
  }
  if (m.reason === 'description') return 'Its description was reworded though its code didn’t change: check the new words are right.';
  return 'It is new and has no description yet, so others won’t know what it is for.';
}

/** One plain sentence on why unchanged code (an entry of step 4's "may be affected" list) is worth a look. */
function affectedWhy(f, byId) {
  const because = [...new Set([...(f.because ?? []), ...(f.symbols ?? []).flatMap((s) => s.because ?? [])])];
  const named = because.slice(0, 2).map((b) => nameOfId(b, byId));
  const rest = because.length - named.length;
  const uses = named.length ? `${list(named)}${rest > 0 ? ` and ${rest} more` : ''}` : 'code';
  const who = f.symbols?.length && !f.file ? `${n(f.symbols.length, 'of its classes or functions', 'of its classes and functions')} use${f.symbols.length === 1 ? 's' : ''}` : 'it uses';
  return `It wasn’t changed, but ${who} ${uses}, which ${because.length === 1 ? 'was' : 'were'}, so it may now behave differently.`;
}

/**
 * Step 4's few things to look at first: at most `max` (5) of the description mismatches and the code that may be
 * affected, each with one plain sentence on why. Out-of-date descriptions and affected code come first, two of each
 * when there are both, then the rest in that order. Returns { items, more }: items are
 * { key, id, kind, path, name, qualified, change, affected, why }, with `id` the spot to show in Code Space; `more`
 * is how many others the full lists have.
 */
export function lookCloselyTop(closer, { max = 5, byId = null } = {}) {
  if (!closer) return { items: [], more: 0 };
  const mism = (closer.mismatches ?? []).map((m) => ({
    key: `m:${m.id}`, id: m.id, kind: m.kind, path: m.path, name: m.name, qualified: m.qualified ?? null, oldPath: m.oldPath ?? null,
    change: m.change ?? null, affected: false, reason: m.reason, why: mismatchWhy(m),
  }));
  const aff = (closer.affected ?? []).map((f) => ({
    key: `a:${f.path}`, id: f.path, kind: 'file', path: f.path, name: null, qualified: null, change: null, affected: true, reason: 'affected', why: affectedWhy(f, byId),
  }));
  const code = mism.filter((m) => m.reason === 'code');
  const later = mism.filter((m) => m.reason !== 'code');
  const items = [...code.slice(0, 2), ...aff.slice(0, 2)];
  for (const m of [...code.slice(2), ...aff.slice(2), ...later]) {
    if (items.length >= max) break;
    items.push(m);
  }
  const shown = items.slice(0, max);
  const total = mism.length + (closer.moreMismatches ?? 0) + aff.length;
  return { items: shown, more: Math.max(0, total - shown.length) };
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
    { id: 'design', title: 'What changed in the design', hint: 'In short, which workflows and parts of the app it touches, and the map of it in Code Space', count: design ? design.subsystems.length : null, attention: false },
    { id: 'closer', title: 'Where to look closely', hint: 'The few spots most worth a look, each one click from the map', count: closer ? looks : null, attention: looks > 0 },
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

/**
 * The short verdict at the end of a review, summing up steps 2 and 4: `{ tone, headline, lines: [{ tone, text }], also }`.
 * `tone` is 'good', 'warn' or 'bad' (the worst of its lines): whether there is evidence and whether Branch Space
 * checked it, what didn't hold, and how many spots are worth a close look. When it isn't 'good', `lines` are only the
 * reasons for it, and `also` what is fine all the same (shown apart, under "Fine:"). It only sums up what the steps above show.
 * `what`: the verb for going ahead ('merge' for a branch, 'accept' for a PR).
 */
export function reviewVerdict(view, { what = 'merge' } = {}) {
  const lines = [];
  const ev = view?.evidence;
  if (ev) {
    const c = ev.counts ?? {};
    if (!ev.hasManifest) {
      lines.push({ tone: 'warn', text: 'No evidence: Claude wrote none down for this work, so check the changes yourself (step 5).' });
    } else {
      if (c.failed) lines.push({ tone: 'bad', text: `${n(c.failed, 'check', 'checks')} didn’t hold when Branch Space ran ${c.failed === 1 ? 'it' : 'them'} again (step 2).` });
      if (c.checked) lines.push({ tone: 'good', text: `Branch Space ran ${n(c.checked, 'piece', 'pieces')} of evidence again itself, and ${c.checked === 1 ? 'it' : 'they'} held.` });
      if (c.proves) lines.push({ tone: 'good', text: `${n(c.proves, 'test', 'tests')} failed on the old code and ${c.proves === 1 ? 'passes' : 'pass'} on the new.` });
      if (!c.checked && !c.failed && c.claims) lines.push({ tone: 'warn', text: 'The evidence is Claude’s word only: Branch Space hasn’t run it again (step 2).' });
      if (!c.claims) lines.push({ tone: 'warn', text: 'Claude’s evidence file makes no claims, so check the changes yourself (step 5).' });
      if (c.gaps) lines.push({ tone: 'warn', text: `${n(c.gaps, 'done-condition has', 'done-conditions have')} no evidence (step 2).` });
      if (c.unexplained) lines.push({ tone: 'warn', text: `${n(c.unexplained, 'changed file', 'changed files')} no claim explains (step 2).` });
    }
  }
  const closer = view?.closer;
  if (closer) {
    const looks = (closer.mismatches?.length ?? 0) + (closer.moreMismatches ?? 0) + (closer.affectedCount?.files ?? 0) + (closer.affectedCount?.symbols ?? 0);
    lines.push(looks
      ? { tone: 'warn', text: `Watch out for ${n(looks, 'spot', 'spots')} worth a close look (step 4).` }
      : { tone: 'good', text: 'Nothing in the code stands out (step 4).' });
  }
  const tone = lines.some((l) => l.tone === 'bad') ? 'bad' : lines.some((l) => l.tone === 'warn') ? 'warn' : 'good';
  const headline = { good: `Looks ready to ${what}`, warn: `Worth a closer look before you ${what} it`, bad: 'Not ready: something didn’t hold' }[tone];
  // (Under "Worth a closer look" or "Not ready", only the reasons why: what is fine goes apart, in `also`, never listed
  // as if it were one of them.)
  if (tone === 'good') return { tone, headline, lines, also: [] };
  return { tone, headline, lines: lines.filter((l) => l.tone !== 'good'), also: lines.filter((l) => l.tone === 'good') };
}

/**
 * What to do with a branch once its review is read, for the button at the end of the review: `{ kind }`, one of
 * - 'running': Claude still works on it, so there is nothing to merge yet
 * - 'merged': its work is in the main line already
 * - 'conflict': it clashes with the main line; that is sorted out first
 * - 'pr': it has an open PR: it is accepted there (from the PR's own review)
 * - 'create': the project takes changes in on GitHub (`viaPr`): send it as a PR (merging here stays possible)
 * - 'merge': merge it into the main line here
 * `vs` is the branch compared with the main line (state.vsDefault), `pr` its PR record (state.prs).
 */
export function reviewNext({ job = null, vs = null, pr = null, viaPr = false } = {}) {
  if (job?.status === 'running') return { kind: 'running' };
  if (vs?.status === 'merged') return { kind: 'merged' };
  if (pr?.state === 'open') return { kind: 'pr', pr };
  if (vs?.status === 'conflict') return { kind: 'conflict' };
  return { kind: viaPr ? 'create' : 'merge' };
}
