/**
 * Code Space's guided walk through a change (CodeSpace.jsx, when comparing): the few stops worth seeing, in order,
 * each with one plain caption, and the "!" marks on the spots that need a close look. Built from the same data as
 * the review view (server/reviewView.js's reviewLayers and reviewSteps.js's lookCloselyTop), so the map and the
 * review's "Where to look closely" list always agree. Kept apart from the page so it can be tested.
 */
import { reviewLayers } from '../../server/reviewView.js';
import { lookCloselyTop, itemLabel } from './reviewSteps.js';

export const MAX_WORKFLOW_STOPS = 3;
export const MAX_PART_STOPS = 4;
export const MAX_SPOT_STOPS = 5;
export const MIN_FILE_STOPS = 3; // with fewer spots to look at closely than this, the biggest changed files fill in

const CHANGE = { new: 'new', changed: 'changed', removed: 'taken out' };
const n = (count, one, many) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const list = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const fileName = (path) => String(path ?? '').split('/').pop();
const nameOf = (item) => (!item.kind || item.kind === 'file' ? fileName(item.path ?? item.id) : itemLabel(item));
const unique = (ids) => [...new Set(ids.filter(Boolean))];

/** The first sentence of a description, cut short when long ('' for none). */
export function firstSentence(text, max = 90) {
  const s = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (!s) return '';
  const m = /^(.+?[.!?])(\s|$)/.exec(s);
  const one = (m ? m[1] : s).replace(/[.!?]$/, '');
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

/** "1 new file and 3 changed" from { new, changed, removed } counts ('' when all are zero). */
function filesText(c) {
  const bits = [['new', 'new'], ['changed', 'changed'], ['removed', 'taken out']].filter(([k]) => c?.[k] > 0)
    .map(([k, w], i) => (i === 0 ? n(c[k], `${w} file`, `${w} files`) : `${c[k].toLocaleString()} ${w}`));
  return list(bits);
}

/** One caption for a workflow the change touches. */
function workflowCaption(w) {
  if (w.status === 'new') return `A new workflow, “${w.name}”, with ${n(w.steps.length, 'step', 'steps')}`;
  if (w.status === 'removed') return `The workflow “${w.name}” is taken out`;
  return `The workflow “${w.name}”: ${w.words.join('; ')}`;
}

/** One caption for a part of the project the change touches. */
function partCaption(p, files) {
  const mine = files.filter((f) => f.subsystem === p.id);
  const lines = p.lines ? ` (+/− ${n(p.lines, 'line', 'lines')})` : '';
  if (mine.length === 1) {
    const f = mine[0];
    const what = f.change ? CHANGE[f.change] : 'changed inside';
    return `In “${p.name}”, only ${fileName(f.path)} is ${what}${lines}`;
  }
  const t = filesText(p.files);
  return `“${p.name}”: ${t || 'changes inside its files'}${lines}`;
}

/** One caption for a changed file, with what it is for when it says. */
function fileCaption(f) {
  const what = f.change ? CHANGE[f.change] : 'changed inside';
  const desc = firstSentence(f.description);
  const syms = f.symbols ?? [];
  let inside = '';
  if (syms.length) {
    const counts = { new: 0, changed: 0, removed: 0 };
    for (const s of syms) if (counts[s.change] != null) counts[s.change]++;
    const parts = Object.entries(counts).filter(([, c]) => c > 0).map(([k, c]) => `${c} ${CHANGE[k]}`);
    inside = ` (${list(parts)} ${syms.length === 1 ? 'class or function' : 'classes and functions'})`;
  }
  return `${fileName(f.path)} is ${what}${inside}${desc ? ` — ${desc}` : ''}`;
}

/**
 * The marks for the spots that need a close look, from the review's step 4 (its description mismatches and what may
 * be affected): Map id -> one plain sentence on why. A file's classes and functions that may be affected get the mark
 * too. `groups`: part of the project id -> how many marks are inside it (for the "!" on its cloud).
 */
export function attentionMarks(closer, byId = null) {
  const marks = new Map();
  if (!closer) return { marks, groups: new Map() };
  const why = new Map(lookCloselyTop(closer, { max: Infinity, byId }).items.map((it) => [it.key, it.why]));
  for (const m of closer.mismatches ?? []) if (!marks.has(m.id)) marks.set(m.id, why.get(`m:${m.id}`) ?? 'Its description may be out of date.');
  for (const f of closer.affected ?? []) {
    const text = why.get(`a:${f.path}`) ?? 'It wasn’t changed, but it uses code that was, so it may now behave differently.';
    if (!marks.has(f.path)) marks.set(f.path, text);
    for (const s of f.symbols ?? []) if (!marks.has(s.id)) marks.set(s.id, 'It wasn’t changed, but it uses code that was, so it may now behave differently.');
  }
  const groups = new Map();
  if (byId) {
    const files = new Set();
    for (const id of marks.keys()) files.add(id.includes('#') ? id.slice(0, id.indexOf('#')) : id);
    for (const path of files) {
      const parent = byId.get(path)?.parent;
      if (parent) groups.set(parent, (groups.get(parent) ?? 0) + 1);
    }
  }
  return { marks, groups };
}

/**
 * The stops of the guided walk, in the order to see them: the workflows the change touches (at most 3), the parts of
 * the project it touches, biggest change first (at most 4), then the spots worth a close look (the review's step 4,
 * at most 5), with the biggest changed files filling in when there are fewer than 3 of those. Each stop is
 * { key, kind: 'workflow'|'part'|'file'|'spot', id (what to fly to; null for a workflow), workflow, ids (a workflow's
 * changed steps, to show together), caption, attention }.
 */
export function walkStops(layers, { byId = null } = {}) {
  if (!layers?.design) return [];
  const { design, closer } = layers;
  const stops = [];
  const used = new Set();

  for (const w of (design.workflows ?? []).filter((x) => x.status !== 'same').slice(0, MAX_WORKFLOW_STOPS)) {
    const steps = (w.steps ?? []).filter((s) => s.list !== 'removed');
    const hit = steps.filter((s) => s.code || s.fileChanged || s.list === 'added');
    const ids = unique((hit.length ? hit : steps.length ? steps : w.steps ?? []).map((s) => (s.state === 'found' ? s.id : s.path)));
    stops.push({ key: `w:${w.id}`, kind: 'workflow', id: null, workflow: w.id, ids, caption: workflowCaption(w), attention: false });
  }

  for (const p of (design.subsystems ?? []).slice(0, MAX_PART_STOPS)) {
    stops.push({ key: `p:${p.id}`, kind: 'part', id: p.id, workflow: null, ids: [p.id], caption: partCaption(p, design.files ?? []), attention: false });
    used.add(p.id);
  }

  const { items } = lookCloselyTop(closer, { max: MAX_SPOT_STOPS, byId });
  const spots = items.filter((it) => !used.has(it.id));
  const room = Math.max(0, MIN_FILE_STOPS - spots.length);
  if (room) {
    const spotIds = new Set(spots.map((s) => s.id));
    const biggest = [...(design.files ?? [])].filter((f) => f.change !== 'removed' && !spotIds.has(f.id))
      .sort((a, b) => (b.added + b.removed) - (a.added + a.removed) || a.path.localeCompare(b.path)).slice(0, room);
    for (const f of biggest) {
      stops.push({ key: `f:${f.id}`, kind: 'file', id: f.id, workflow: null, ids: [f.id], caption: fileCaption(f), attention: false });
      used.add(f.id);
    }
  }
  for (const s of spots) {
    if (used.has(s.id)) continue;
    used.add(s.id);
    stops.push({ key: `s:${s.key}`, kind: 'spot', id: s.id, workflow: null, ids: [s.id], caption: `Look closely at ${nameOf(s)}: ${s.why.charAt(0).toLowerCase()}${s.why.slice(1).replace(/\.$/, '')}`, attention: true });
  }
  return stops;
}

/** "Step 2 of 4: …" for stop `i` of `count`. */
export function walkCaption(stop, i, count) {
  return `Step ${i + 1} of ${count}: ${stop.caption}`;
}

/**
 * Everything Code Space needs for the walk from a model made with a base (the same as the review's steps 3 and 4):
 * { stops, marks, groups }, or empty ones when there is nothing to compare. `byId`: the page's index of nodes.
 */
export function reviewWalk(model, byId = null) {
  const empty = { stops: [], marks: new Map(), groups: new Map() };
  if (!model?.compare) return empty;
  let layers;
  try {
    layers = reviewLayers(model);
  } catch {
    return empty;
  }
  const { marks, groups } = attentionMarks(layers.closer, byId);
  return { stops: walkStops(layers, { byId }), marks, groups };
}
