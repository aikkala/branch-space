// How well the work built with each Claude model and reasoning level held up, added up per pick (model + effort):
// the four signals of each task's outcome record (see modelOutcomes.js), the small-sample rule, the slices by task
// shape, the planner's short data-driven lines and the words the page shows. Plain code without Node's own modules,
// so the page uses it too (web/src/modelOutcomes.js).
//
// The numbers are calibration, not model quality: cheaper models tend to get the easier tasks, so a row says "when
// this pick was made here, how often did its work need more", never "this model is better".

import { MODEL_LABELS } from './modelLimits.js';

/** Below this many tasks a share is never shown as a percentage, only as counts ("3 of 4"). */
export const MIN_SAMPLES = 5;
/** A task started within this many days after a merge, touching the same functions, counts as its follow-up fix. */
export const FOLLOW_UP_DAYS = 7;
/** Line survival is measured this many days after the merge (the first is the one shown in the table). */
export const SURVIVAL_DAYS = [14, 30];
const DAY = 24 * 60 * 60 * 1000;

/** Who picked the model: Claude when planning, the person, Claude in the chat, or nobody (Settings' choice). */
export const BY = ['plan', 'person', 'chat', 'settings'];
export const BY_WORDS = { plan: 'Planner', person: 'You', chat: 'Chat', settings: 'Settings' };

/** The key of a pick: 'sonnet/low' ('' parts left to Claude Code or Settings: '/high', '/'). */
export const pickKey = (model, effort) => `${model || ''}/${effort || ''}`;

/** A pick in short words: 'Sonnet/low', 'Default/high', 'Default/default'. */
export function pickLabel(model, effort) {
  return `${(model && (MODEL_LABELS[model] ?? model)) || 'Default'}/${effort || 'default'}`;
}

/** A share as text: a percentage from MIN_SAMPLES cases on, counts below ("3 of 4"), '–' with none. */
export function rateText(r) {
  if (!r?.of) return '–';
  return r.of >= MIN_SAMPLES ? `${Math.round((100 * r.count) / r.of)}%` : `${r.count} of ${r.of}`;
}

/** Whether a share has enough cases to be told as a percentage (and to go into the planner's lines). */
export const enough = (r) => (r?.of ?? 0) >= MIN_SAMPLES;

// ---- one task ------------------------------------------------------------------------------------------------

/**
 * Follow-up fixes of each record: { [key]: [{ kind, title, at }] }. 'branch': later work on the same branch (a task
 * built right on it, or "Keep working on this branch"), kept on the record as it happens; 'touches': another task
 * started within FOLLOW_UP_DAYS after this one's merge that changed some of the same functions (or non-code files,
 * see `targets` in modelOutcomes.js). Found from the records alone, so it stays right as new tasks come in.
 */
export function followUpsOf(records) {
  const out = {};
  const list = Object.values(records ?? {});
  for (const r of list) {
    const ups = (r.branchFollowUps ?? []).map((f) => ({ kind: 'branch', title: f.title ?? null, at: f.at ?? null }));
    if (r.outcome === 'merged' && r.mergedAt && r.targets?.length) {
      const mine = new Set(r.targets);
      for (const f of list) {
        if (f === r || !f.startedAt || f.startedAt <= r.mergedAt || f.startedAt > r.mergedAt + FOLLOW_UP_DAYS * DAY) continue;
        if (f.branch === r.branch) continue; // (counted as 'branch' already)
        if ((f.targets ?? []).some((t) => mine.has(t))) ups.push({ kind: 'touches', title: f.title ?? null, at: f.startedAt });
      }
    }
    out[r.key] = ups;
  }
  return out;
}

/**
 * The signals of one record (`followUps`: its list from followUpsOf): { rework: reasons, reworkSettled,
 * followUps, followUpsSettled, kept: { 14: { kept, total } | null, 30 }, rounds, continues, answers, failedTests,
 * checkFailures, reviewFixes }. A signal is "settled" once it can't change any more for the better: rework once the
 * branch was merged or discarded (or already needed rework), follow-ups once the follow-up window after the merge
 * has passed (or one came). Records still open count in neither share yet.
 */
export function signalsOf(r, followUps = [], now = Date.now()) {
  const rework = [];
  if (r.outcome === 'discarded') rework.push('discarded');
  if (r.rebuilt) rework.push('rebuilt');
  if (r.switchedModel) rework.push('switched');
  const kept = {};
  for (const d of SURVIVAL_DAYS) {
    const s = r.survival?.[d];
    kept[d] = s && s.total > 0 ? { kept: s.kept, total: s.total } : null;
  }
  const continues = r.continues ?? 0;
  const answers = r.answers ?? 0;
  return {
    rework,
    reworkSettled: rework.length > 0 || r.outcome === 'merged' || r.outcome === 'discarded',
    followUps,
    followUpsSettled: followUps.length > 0 || (r.outcome === 'merged' && !!r.mergedAt && now >= r.mergedAt + FOLLOW_UP_DAYS * DAY),
    kept,
    continues,
    answers,
    rounds: continues + answers,
    failedTests: r.failedTests ?? 0,
    checkFailures: r.checkFailures ?? 0,
    reviewFixes: r.reviewFixes ?? 0,
  };
}

/** The shape slices a record's change falls in: [{ dim, id, label }] by where it is, how many files and lines. */
export function shapeSlices(shape) {
  if (!shape) return [];
  const out = [];
  if (shape.area) out.push({ dim: 'area', id: shape.area, label: areaLabel(shape.area) });
  if (shape.files > 0) {
    const id = shape.files <= 2 ? '1-2' : shape.files < 10 ? '3-9' : '10+';
    out.push({ dim: 'files', id, label: { '1-2': '1–2 files', '3-9': '3–9 files', '10+': '10+ files' }[id] });
  }
  if (shape.lines > 0) {
    const id = shape.lines < 50 ? '<50' : shape.lines < 300 ? '50-299' : '300+';
    out.push({ dim: 'lines', id, label: { '<50': 'under 50 lines', '50-299': '50–299 lines', '300+': '300+ lines' }[id] });
  }
  return out;
}

/** Where a change is, in words: 'in web/', 'in several folders', 'in the top folder'. */
export function areaLabel(area) {
  if (area === '*') return 'in several folders';
  if (area === '.') return 'in the top folder';
  return `in ${area}/`;
}

/**
 * Where a change is (see shapeSlices): its files' common top folder ('web'), '.' when all sit in the project's top
 * folder, '*' when they spread over several. Also used for a task's planned `touches`, before it is built.
 */
export function areaOf(files) {
  const tops = new Set((files ?? []).filter(Boolean).map((f) => (String(f).includes('/') ? String(f).split('/')[0] : '.')));
  if (!tops.size) return null;
  return tops.size === 1 ? [...tops][0] : '*';
}

// ---- adding up ----------------------------------------------------------------------------------------------

function emptyTally() {
  return {
    n: 0,
    rework: { count: 0, of: 0 },
    followUps: { count: 0, of: 0 },
    kept: Object.fromEntries(SURVIVAL_DAYS.map((d) => [d, { kept: 0, total: 0, tasks: 0 }])),
    rounds: 0,
    continues: 0,
    answers: 0,
    failedTests: 0,
    checkFailures: 0,
    reviewFixes: 0,
  };
}

function addTo(t, s) {
  t.n++;
  if (s.reworkSettled) {
    t.rework.of++;
    if (s.rework.length) t.rework.count++;
  }
  if (s.followUpsSettled) {
    t.followUps.of++;
    if (s.followUps.length) t.followUps.count++;
  }
  for (const d of SURVIVAL_DAYS) {
    if (!s.kept[d]) continue;
    t.kept[d].kept += s.kept[d].kept;
    t.kept[d].total += s.kept[d].total;
    t.kept[d].tasks++;
  }
  for (const k of ['rounds', 'continues', 'answers', 'failedTests', 'checkFailures', 'reviewFixes']) t[k] += s[k];
}

/**
 * Everything added up: { total, rows, branches }. `rows`: one per pick (model + effort) used, most tasks first, each
 * { key, model, effort, label, ...tally, by: { plan|person|chat|settings: tally }, slices: [{ dim, id, label, ...tally }],
 * files: [{ path, ...tally }] }, where a tally is { n, rework: { count, of }, followUps: { count, of },
 * kept: { 14: { kept, total, tasks }, 30 }, rounds, continues, answers, failedTests, checkFailures, reviewFixes }.
 * Slices and files are only kept with at least MIN_SAMPLES tasks. `branches`: each branch's own latest record, as
 * { key, model, effort, by, title, ...signals }, for its side panel.
 */
export function summarize(records, { now = Date.now() } = {}) {
  const list = Object.values(records ?? {}).filter((r) => r && r.key);
  const ups = followUpsOf(records);
  const rows = new Map();
  const branches = {};
  for (const r of list) {
    const s = signalsOf(r, ups[r.key] ?? [], now);
    const key = pickKey(r.model, r.effort);
    let row = rows.get(key);
    if (!row) {
      row = { key, model: r.model || '', effort: r.effort || '', label: pickLabel(r.model, r.effort), ...emptyTally(), by: {}, sliceMap: new Map(), fileMap: new Map() };
      rows.set(key, row);
    }
    addTo(row, s);
    const by = BY.includes(r.by) ? r.by : 'settings';
    addTo((row.by[by] ??= emptyTally()), s);
    for (const sl of shapeSlices(r.shape)) {
      const id = `${sl.dim}:${sl.id}`;
      if (!row.sliceMap.has(id)) row.sliceMap.set(id, { ...sl, ...emptyTally() });
      addTo(row.sliceMap.get(id), s);
    }
    for (const f of r.files ?? []) {
      if (!row.fileMap.has(f)) row.fileMap.set(f, { path: f, ...emptyTally() });
      addTo(row.fileMap.get(f), s);
    }
    const had = branches[r.branch];
    if (r.branch && (!had || (r.endedAt ?? 0) >= (had.endedAt ?? 0))) {
      branches[r.branch] = { key: r.key, model: r.model || '', effort: r.effort || '', by, title: r.title ?? null, endedAt: r.endedAt ?? null, outcome: r.outcome ?? null, ...s };
    }
  }
  const out = [...rows.values()].map(({ sliceMap, fileMap, ...row }) => ({
    ...row,
    slices: [...sliceMap.values()].filter((x) => x.n >= MIN_SAMPLES),
    files: [...fileMap.values()].filter((x) => x.n >= MIN_SAMPLES).sort((a, b) => b.n - a.n).slice(0, 20),
  }));
  out.sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
  return { total: list.length, rows: out, branches };
}

// ---- words ---------------------------------------------------------------------------------------------------

/** Lines kept: "82%" from MIN_SAMPLES tasks on, else counts "98 of 120"; null with nothing measured. */
export function keptText(k) {
  if (!k?.total) return null;
  return k.tasks >= MIN_SAMPLES ? `${Math.round((100 * k.kept) / k.total)}%` : `${k.kept} of ${k.total}`;
}

/** The extra continue/answer rounds: "0.4/task" from MIN_SAMPLES tasks on, else counts "2 in 3". */
export function roundsText(t) {
  if (!t?.n) return '–';
  if (t.n >= MIN_SAMPLES) return `${(t.rounds / t.n).toFixed(1)}/task`;
  return `${t.rounds} in ${t.n}`;
}

/** The effort column's hover text: what went into it. */
export function effortTitle(t) {
  return [
    `Continue rounds: ${t.continues}`,
    `answers to Claude's questions: ${t.answers}`,
    `failed test runs while building: ${t.failedTests}`,
    `failures in Branch Space's check of the work: ${t.checkFailures}`,
    `rounds fixing review findings: ${t.reviewFixes}`,
  ].join(', ') + '.';
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The one line under a finished branch's side panel: "1 follow-up fix · 82% of lines kept after 14 days". `s`: the
 * branch's entry in summarize's `branches`. Null when nothing is known yet.
 */
export function branchLine(s) {
  if (!s) return null;
  const parts = [];
  if (s.rework.includes('discarded')) parts.push('discarded without merging');
  if (s.rework.includes('rebuilt')) parts.push('started over');
  if (s.rework.includes('switched')) parts.push('model switched partway');
  if (s.followUps.length) parts.push(plural(s.followUps.length, 'follow-up fix', 'follow-up fixes'));
  const k14 = s.kept?.[SURVIVAL_DAYS[0]];
  if (k14) parts.push(`${Math.round((100 * k14.kept) / k14.total)}% of lines kept after ${SURVIVAL_DAYS[0]} days`);
  if (s.rounds) parts.push(plural(s.rounds, 'extra round'));
  if (s.failedTests) parts.push(plural(s.failedTests, 'failed test run'));
  if (s.checkFailures) parts.push(`${plural(s.checkFailures, 'failure')} in Branch Space's check`);
  if (s.reviewFixes) parts.push(plural(s.reviewFixes, 'review fix round'));
  if (parts.length) return parts.join(' · ');
  return s.reworkSettled ? 'No rework or follow-up fixes so far' : null;
}

/** Hover text for the branch line: what each part means and the 30-day figure. */
export function branchTitle(s) {
  if (!s) return '';
  const k30 = s.kept?.[SURVIVAL_DAYS[1]];
  return [
    `How this branch's work held up (built with ${pickLabel(s.model, s.effort)}, picked by ${(BY_WORDS[s.by] ?? 'Settings').toLowerCase()}).`,
    'Follow-up fixes: later work on this branch, or a task started within a week of its merge that changed the same functions.',
    `Lines kept: of the lines it added or changed, how many are still on the main line ${SURVIVAL_DAYS[0]} days after the merge${k30 ? ` (${Math.round((100 * k30.kept) / k30.total)}% after ${SURVIVAL_DAYS[1]} days)` : ''}.`,
    'Added up per model in Settings → Claude models.',
  ].join(' ');
}

/** The rates of a tally in words, for hover text: "rework 2 of 4 · follow-up fixes 30% · 82% of lines kept after 14 days". */
export function tallyWords(t) {
  const parts = [];
  if (t.rework.of) parts.push(`needed rework ${rateText(t.rework)}`);
  if (t.followUps.of) parts.push(`follow-up fixes ${rateText(t.followUps)}`);
  const k = keptText(t.kept[SURVIVAL_DAYS[0]]);
  if (k) parts.push(`${k} ${k.endsWith('%') ? 'of lines' : 'lines'} kept after ${SURVIVAL_DAYS[0]} days`);
  return parts.join(' · ');
}

/**
 * Hover text for a task's model chip: how this pick held up in this project, and in the task's slice (where its planned
 * files are) when that has enough tasks. `row`: the pick's row from summarize (or null); `area`: see areaOf. Empty
 * when nothing is known.
 */
export function pickHint(row, area = null) {
  if (!row?.n) return '';
  const words = tallyWords(row);
  if (!words) return '';
  const slice = area ? row.slices?.find((s) => s.dim === 'area' && s.id === area) : null;
  const sliceWords = slice ? tallyWords(slice) : '';
  return `When ${row.label} was picked here (${plural(row.n, 'task')}): ${words}.${sliceWords ? ` For tasks ${slice.label}: ${sliceWords}.` : ''} Calibration from this project's past tasks, not model quality.`;
}

/**
 * A few lines for the planner's model rules (modelRules in tasks.js): only picks and slices with at least
 * MIN_SAMPLES settled tasks, at most `max` lines in all. Empty when there is nothing to say yet.
 */
export function plannerLines(summary, { max = 6 } = {}) {
  const facts = (t) => {
    const parts = [];
    if (enough(t.rework)) parts.push(`needed rework in ${t.rework.count} of ${t.rework.of}`);
    if (enough(t.followUps)) parts.push(`needed follow-up fixes in ${t.followUps.count} of ${t.followUps.of}`);
    const k = t.kept[SURVIVAL_DAYS[0]];
    if (k.tasks >= MIN_SAMPLES && k.total) parts.push(`${Math.round((100 * k.kept) / k.total)}% of their lines were still there after ${SURVIVAL_DAYS[0]} days`);
    return parts;
  };
  const rows = (summary?.rows ?? []).map((r) => ({ r, parts: facts(r) })).filter((x) => x.parts.length);
  if (!rows.length) return [];
  const lines = rows.slice(0, Math.max(1, max - 3)).map(({ r, parts }) => `  - ${r.label} (${plural(r.n, 'task')}): ${parts.join(', ')}.`);
  // Slices where a pick did notably badly (half or more needed follow-ups or rework): the most telling first.
  const notable = [];
  for (const { r } of rows) {
    for (const s of [...(r.files ?? []).map((f) => ({ ...f, where: `touching ${f.path}` })), ...(r.slices ?? []).filter((x) => x.dim === 'area').map((x) => ({ ...x, where: x.label }))]) {
      for (const [sig, words] of [['followUps', 'follow-ups'], ['rework', 'rework']]) {
        const v = s[sig];
        if (enough(v) && v.count * 2 >= v.of) notable.push({ text: `  - ${r.label} tasks ${s.where} needed ${words} in ${v.count} of ${v.of} cases.`, share: v.count / v.of });
      }
    }
  }
  notable.sort((a, b) => b.share - a.share);
  const room = max - 2 - lines.length;
  return [
    '  How earlier picks held up in this project (from its past tasks; easier tasks often got the faster models, so',
    '  read this as calibration, "when this pick was made, how often did its work need more", not as model quality):',
    ...lines,
    ...[...new Set(notable.map((n) => n.text))].slice(0, Math.max(0, room)),
  ];
}
