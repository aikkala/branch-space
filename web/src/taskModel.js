// Plain words for a task's own Claude model and reasoning level (see cleanTaskModel in server/models.js), and for the
// model a branch was built with. `options` is what /api/models gives: { models, efforts, choices } (may be null while
// it loads).

import { MODEL_LABELS as SHORT } from '../../server/modelLimits.js';
import { areaOf, pickHint, pickKey } from '../../server/outcomeStats.js';

const EFFORT = { low: 'low', medium: 'medium', high: 'high', xhigh: 'extra high', max: 'maximum' };

/** A model's short name ('Sonnet'), or null for '' (left to Claude Code). */
export function shortModel(id) {
  if (!id) return null;
  return SHORT[id] ?? id;
}

/** A reasoning level in words ('extra high'), or null for ''. */
export function effortWords(id, options = null) {
  if (!id) return null;
  const known = options?.efforts?.find((e) => e.id === id)?.name;
  return (known ?? EFFORT[id] ?? id).toLowerCase();
}

/** What Settings has for "Building branches": { model, effort } ('' where it leaves it to Claude Code). */
export function settingsBuild(options) {
  return options?.choices?.build ?? { model: '', effort: '' };
}

/**
 * What a task (or new branch) really runs with: its own choice where it names one, otherwise Settings.
 * { model, effort } ('' where neither chose).
 */
export function effective(choice, options) {
  const s = settingsBuild(options);
  return { model: choice?.model || s.model || '', effort: choice?.effort || s.effort || '' };
}

/**
 * The model Claude Code uses when Branch Space leaves it to it ('Opus', 'Opus 5.5'), from its settings
 * (`options.defaults`, see claudeCodeDefaults in server/models.js), or null when they don't say.
 */
export function defaultModelName(options) {
  const id = options?.defaults?.model;
  if (!id) return null;
  return SHORT[String(id).toLowerCase()] ?? modelName(id);
}

/** The reasoning level Claude Code uses by default, in words ('high'), or null when its settings don't say. */
export function defaultEffortWords(options) {
  return effortWords(options?.defaults?.effort ?? '', options);
}

/** The "Default" model option, saying which model that really is: "Default (Opus)", else "Claude Code's default". */
export function defaultModelOption(options) {
  const name = defaultModelName(options);
  return name ? `Default (${name})` : 'Claude Code’s default';
}

/** The "Default" reasoning option: "Default reasoning (high)", else "Claude Code’s default reasoning". */
export function defaultEffortOption(options) {
  const e = defaultEffortWords(options);
  return e ? `Default reasoning (${e})` : 'Claude Code’s default reasoning';
}

/** Hover text for the defaults: where Claude Code's settings said them, or that they can't be read. */
export function defaultsTitle(options) {
  const d = options?.defaults;
  const parts = [];
  if (d?.model) parts.push(`Default model: ${defaultModelName(options)}, from ${d.modelFrom}.`);
  else parts.push('Default model: whatever Claude Code picks for your account (no model is set in its settings).');
  if (d?.effort) parts.push(`Default reasoning: ${defaultEffortWords(options)}, from ${d.effortFrom}.`);
  else parts.push('Default reasoning: Claude Code’s own (no level is set in its settings).');
  return parts.join(' ');
}

/**
 * "Sonnet · low reasoning", "Opus", and for a model left to Claude Code "Default (Opus)" when its settings say
 * which, else "Claude Code’s default model", for a { model, effort }.
 */
export function describeModel({ model, effort } = {}, options = null) {
  const fallback = defaultModelName(options);
  const m = shortModel(model) ?? (fallback ? `Default (${fallback})` : 'Claude Code’s default model');
  const e = effortWords(effort, options);
  return e ? `${m} · ${e} reasoning` : m;
}

/** Does the task have a choice of its own (the person's or Claude's suggestion) that differs from plain Settings? */
export function hasOwnModel(task) {
  return !!task?.model && (task.model.by === 'person' || !!task.model.model || !!task.model.effort);
}

/**
 * How the pick `run` ({ model, effort }) held up in this project, for a task's hover text (see pickHint in
 * server/outcomeStats.js): its row in `outcomes` (GET /api/model-outcomes), and the slice where the task's planned
 * files (`touches`) are, when that has enough tasks. '' when nothing is known or tracking is off.
 */
export function outcomeHint(task, run, outcomes) {
  if (!outcomes?.settings?.track || !outcomes.rows?.length) return '';
  const row = outcomes.rows.find((r) => r.key === pickKey(run.model, run.effort));
  return pickHint(row, task?.touches?.length ? areaOf(task.touches) : null);
}

/**
 * The tag on a task in the list: { text, title, own } — the model it is built with and where that choice comes from
 * ('person', 'plan', 'chat', null for Settings), or "Suggesting…" (own: 'asking') while Claude is asked for one.
 * `outcomes` (optional, GET /api/model-outcomes): how that pick held up here is added to the hover text.
 */
export function taskModelTag(task, options, outcomes = null) {
  const tag = baseModelTag(task, options);
  if (tag.own === 'asking' || !outcomes) return tag;
  const hint = outcomeHint(task, effective(task?.model, options), outcomes);
  return hint ? { ...tag, title: `${tag.title}\n\n${hint}` } : tag;
}

function baseModelTag(task, options) {
  // Claude is being asked for the model right now (see Tasks.suggestModel in server/tasks.js); with "Plan and build"
  // (thenBuild) the task is built as soon as Claude has picked.
  if (task?.modelAsk?.status === 'thinking') {
    return task.modelAsk.thenBuild
      ? { text: 'Picking a model…', title: 'Claude is picking a model and reasoning level for this task, then builds it', own: 'asking' }
      : { text: 'Suggesting…', title: 'Claude is suggesting a model and reasoning level for this task', own: 'asking' };
  }
  const run = effective(task?.model, options);
  const text = describeModel(run, options);
  const by = task?.model?.by;
  if (by === 'person' && (task.model.model || task.model.effort)) return { text, title: 'You chose this model for the task', own: 'person' };
  // (A task Claude suggested while building another one keeps its model the same way, see Tasks.suggestedModel.)
  if (by === 'chat') {
    const where = task.suggestedBy ? `Claude suggested this while working on ${task.suggestedBy.branch ?? 'another task'}` : 'Suggested in the chat';
    return { text, title: `${where}${task.model.why ? `: ${task.model.why}` : ''}`, own: 'chat' };
  }
  if (by === 'plan') return { text, title: `Claude suggested this${task.model.asked ? '' : ' when planning'}${task.model.why ? `: ${task.model.why}` : ''}`, own: 'plan' };
  return { text, title: 'As in Settings → Claude models → Building branches', own: null };
}

/**
 * The model shown under a task Claude added in the chat (`task`: the task as the list has it now, or null when it is
 * gone; `suggested`: the model the chat's message kept, see Chats.taskMessage): { text: "Opus · high reasoning",
 * title, own } while the task has a model of its own (Claude's suggestion, or what planning or the person changed it
 * to), else null (it builds with Settings, nothing to say).
 */
export function chatTaskModel(task, suggested = null, options = null) {
  const model = task ? task.model : suggested;
  if (!model || !hasOwnModel({ model })) return null;
  return taskModelTag({ model }, options);
}

/**
 * The model Claude Code said it used, in words: 'claude-opus-5-5' → 'Opus 5.5', 'claude-sonnet-4-5-20250929' →
 * 'Sonnet 4.5'. Anything else is shown as it is.
 */
export function modelName(full) {
  if (!full) return null;
  const clean = String(full).replace(/\[.*\]$/, '');
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(clean);
  if (!m) return clean;
  const name = m[1][0].toUpperCase() + m[1].slice(1);
  return `${name} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

/**
 * "built with Opus 5.5 · high reasoning" for a branch's side panel, from the job's record (the model Claude Code
 * reported, else what it was started with). Null when nothing is known (work from before this was kept).
 */
export function builtWith(job, options = null) {
  if (!job) return null;
  const model = modelName(job.modelUsed) ?? shortModel(job.ranWith?.model);
  const effort = effortWords(job.ranWith?.effort, options);
  if (!model && !effort) return job.ranWith ? 'built with the default model' : null;
  return `built with ${model ?? 'the default model'}${effort ? ` · ${effort} reasoning` : ''}`;
}

/** Plain words for "Continue with another model…" when the stop message named the model whose limit ran out. */
export function limitHint(limited) {
  const name = shortModel(limited);
  return name ? `The ${name} limit is used up; other models may still work.` : null;
}

// Models in order from the most capable down, for picking another one when a model's limit ran out.
const ORDER = ['fable', 'opus', 'sonnet', 'haiku'];

/**
 * What "Continue with another model…" starts on: the task's current choice (`current`: { model, effort } or null),
 * unless the model it would really run with is `limited` (its usage limit ran out); then the next model down
 * (Haiku: Sonnet), keeping the reasoning level, and skipping models in `usedUp` (ids whose own limit is used up too,
 * see usedUpModels in limits.js) while another is left. { model, effort } ('' for "as in Settings").
 */
export function continueChoice(current, limited, options = null, usedUp = []) {
  const choice = { model: current?.model ?? '', effort: current?.effort ?? '' };
  if (!limited) return choice;
  const runs = effective(choice, options).model;
  if (runs && runs !== limited) return choice;
  const i = ORDER.indexOf(limited);
  const known = new Set((options?.models ?? ORDER.map((id) => ({ id }))).map((m) => m.id));
  const others = [...ORDER.slice(i + 1), ...ORDER.slice(0, Math.max(i, 0)).reverse()].filter((m) => m !== limited && known.has(m));
  const next = others.find((m) => !usedUp.includes(m)) ?? others[0];
  return { model: next ?? '', effort: choice.effort };
}

/**
 * A task's model as the model picker holds it in the Edit task window: { model, effort } ('' for the Settings one of
 * the two), or null when the task builds with Settings.
 */
export function modelChoice(model) {
  return model && (model.model || model.effort) ? { model: model.model ?? '', effort: model.effort ?? '' } : null;
}

/** Whether two picks (see modelChoice) are the same model and reasoning level. */
export function sameModel(a, b) {
  return (a?.model || '') === (b?.model || '') && (a?.effort || '') === (b?.effort || '');
}
