// Which Claude model, and how hard it thinks (its reasoning effort), Branch Space uses for each kind of work
// (Settings → Claude models). Kept for the whole app, in every project, in models.json in the app's state folder.
// A choice left empty uses Claude Code's own default (or the CLAUDE_MODEL environment variable for the model).

import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STATE_DIR } from './projects.js';
import { fullModels, modelLabel, nextModel } from './modelLimits.js';

/** The kinds of work that can each have their own model, in the order Settings shows them. */
export const MODEL_USES = [
  { id: 'build', name: 'Building branches', hint: 'Working on tasks: writing code, continuing work, fixing clashes and keeping Code Space descriptions up to date.' },
  { id: 'chat', name: 'Chatting', hint: 'Answering when you chat about a branch.' },
  { id: 'plan', name: 'Planning and ideas', hint: 'Splitting work into tasks and suggesting what to build next.' },
  { id: 'review', name: 'Reviewing', hint: 'Looking through pull requests, and looking into problems you report.' },
  { id: 'write', name: 'Writing PR texts', hint: 'Short texts: the title and description of a pull request or a suggested change.' },
];

/** Models to choose from: Claude Code's aliases for the latest of each family. '' leaves it to Claude Code. */
export const MODELS = [
  { id: '', name: 'Default' },
  { id: 'fable', name: 'Fable (most capable)' },
  { id: 'opus', name: 'Opus' },
  { id: 'sonnet', name: 'Sonnet (faster)' },
  { id: 'haiku', name: 'Haiku (fastest, smallest)' },
];

/**
 * How many tokens of context a model can hold, for when Claude Code's own report doesn't say (its `result` event
 * gives `modelUsage[model].contextWindow`, which wins: see contextLimit in chatStats.js). Matched in order against the
 * model's full name ("claude-opus-5-5") or an alias; a "[1m]" name always has a million.
 */
export const CONTEXT_WINDOWS = [
  { match: /\[1m\]/i, tokens: 1_000_000 },
  { match: /(fable|opus|sonnet|haiku)-5\b|^(fable|opus|sonnet|haiku)$/i, tokens: 1_000_000 },
  { match: /claude/i, tokens: 200_000 },
];

/** The context window of `model` from CONTEXT_WINDOWS (200,000 for one it doesn't know), or null without a model. */
export function contextWindowFor(model) {
  if (!model) return null;
  return CONTEXT_WINDOWS.find((w) => w.match.test(String(model)))?.tokens ?? 200_000;
}

/** Reasoning effort levels Claude Code accepts. '' leaves it to Claude Code. */
export const EFFORTS = [
  { id: '', name: 'Default' },
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'Extra high' },
  { id: 'max', name: 'Maximum' },
];

const FILE = 'models.json';
const USE_IDS = new Set(MODEL_USES.map((u) => u.id));
const MODEL_IDS = new Set(MODELS.map((m) => m.id));
const EFFORT_IDS = new Set(EFFORTS.map((e) => e.id));

/** Keep only known kinds of work, models and efforts: { build: { model, effort }, … } with every kind present. */
export function cleanModelChoices(raw) {
  const out = {};
  for (const id of USE_IDS) {
    const c = raw && typeof raw === 'object' ? raw[id] : null;
    const model = typeof c?.model === 'string' && MODEL_IDS.has(c.model) ? c.model : '';
    const effort = typeof c?.effort === 'string' && EFFORT_IDS.has(c.effort) ? c.effort : '';
    out[id] = { model, effort };
  }
  return out;
}

/** Everything saved in models.json (an empty object when nothing is). */
function readFile(stateDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(stateDir, FILE), 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function writeFile(stateDir, data) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, FILE), JSON.stringify(data, null, 2));
}

/** Whether models.json exists in the state folder: false on a fresh install (or after `--uninstall`). Reading never creates it. */
export function modelsFileExists(stateDir = STATE_DIR) {
  return fs.existsSync(path.join(stateDir, FILE));
}

/** The saved choices, every kind of work present ('' where nothing was chosen). */
export function readModelChoices(stateDir = STATE_DIR) {
  return cleanModelChoices(readFile(stateDir));
}

/** Change the choices for some kinds of work (`changes` like { write: { model: 'haiku' } }); returns them all. */
export function saveModelChoices(stateDir = STATE_DIR, changes = {}) {
  const current = readModelChoices(stateDir);
  for (const [id, c] of Object.entries(changes ?? {})) {
    if (!USE_IDS.has(id) || !c || typeof c !== 'object') continue;
    if ('model' in c && !MODEL_IDS.has(c.model ?? '')) throw new Error(`Unknown model: ${c.model}`);
    if ('effort' in c && !EFFORT_IDS.has(c.effort ?? '')) throw new Error(`Unknown reasoning level: ${c.effort}`);
    current[id] = { ...current[id], ...('model' in c ? { model: c.model ?? '' } : {}), ...('effort' in c ? { effort: c.effort ?? '' } : {}) };
  }
  writeFile(stateDir, { ...readFile(stateDir), ...current });
  return current;
}

/** The models Claude may suggest for a task when planning (every model with an id, in the order Settings shows). */
export const TASK_MODEL_IDS = MODELS.filter((m) => m.id).map((m) => m.id);

/**
 * Settings → Claude models → "Let Claude choose a model for each task" (`suggest`, on by default) and "Models Claude
 * may use" (`allowed`, every model by default, never none). Unknown models are dropped; an empty list means all.
 * `full` (only there when some are): models whose own usage limit is used up right now (see withUsedUp), which Claude
 * doesn't suggest until it starts over. Never saved.
 */
export function cleanPlanModels(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const allowed = Array.isArray(r.allowed) ? TASK_MODEL_IDS.filter((id) => r.allowed.includes(id)) : [];
  const full = Array.isArray(r.full) ? TASK_MODEL_IDS.filter((id) => r.full.includes(id)) : [];
  return { suggest: r.suggest !== false, allowed: allowed.length ? allowed : [...TASK_MODEL_IDS], ...(full.length ? { full } : {}) };
}

/**
 * Settings' planModels (see cleanPlanModels) with the models whose own usage limit is used up right now, by Claude's
 * last report `limits` (see limits.js and fullModels in modelLimits.js), so planning and "Plan and build" skip them.
 */
export function withUsedUp(planModels, limits, now = Date.now()) {
  return cleanPlanModels({ ...cleanPlanModels(planModels), full: Object.keys(fullModels(limits, now)) });
}

/** The models Claude may suggest right now: ticked in Settings and not used up (see cleanPlanModels). */
export function suggestableModels(planModels = null) {
  const p = cleanPlanModels(planModels);
  return p.allowed.filter((id) => !p.full?.includes(id));
}

/** Whether Claude may still suggest models, and which ones (kept in models.json with the other choices). */
export function readPlanModels(stateDir = STATE_DIR) {
  return cleanPlanModels(readFile(stateDir).planModels);
}

/**
 * Change "Let Claude choose a model for each task" and/or "Models Claude may use" (`changes`: { suggest, allowed }).
 * Refuses unknown models and an empty list (at least one model must stay allowed). Returns them both.
 */
export function savePlanModels(stateDir = STATE_DIR, changes = {}) {
  const current = readPlanModels(stateDir);
  const c = changes && typeof changes === 'object' ? changes : {};
  if ('suggest' in c) current.suggest = !!c.suggest;
  if ('allowed' in c) {
    if (!Array.isArray(c.allowed)) throw new Error('Give the models Claude may use as a list');
    for (const id of c.allowed) if (!TASK_MODEL_IDS.includes(id)) throw new Error(`Unknown model: ${id}`);
    const allowed = TASK_MODEL_IDS.filter((id) => c.allowed.includes(id));
    if (!allowed.length) throw new Error('Leave at least one model Claude may use');
    current.allowed = allowed;
  }
  delete current.full;
  writeFile(stateDir, { ...readFile(stateDir), planModels: current });
  return current;
}

/**
 * Whether Claude may suggest `model` for a task under `planModels` (see cleanPlanModels): '' (keep the usual
 * Settings choice) always may; a model only while suggesting is on, it is ticked and its own limit isn't used up.
 */
export function mayPlanModel(model, planModels = null) {
  if (!model) return true;
  const p = cleanPlanModels(planModels);
  return p.suggest && suggestableModels(p).includes(model);
}

/**
 * Whether a task's model is Claude's suggestion (from planning, "Plan and build" or the chat), which planning may
 * revise, rather than the person's own choice.
 */
export const isSuggestion = (taskModel) => taskModel?.by === 'plan' || taskModel?.by === 'chat';

/**
 * Whether a task has a model of its own (the person's pick, or Claude's suggestion from planning or the chat) rather
 * than plain Settings, so "Plan and build" builds it straight away with that. Same as hasOwnModel in
 * web/src/taskModel.js.
 */
export function hasOwnModel(task) {
  return !!task?.model && (task.model.by === 'person' || !!task.model.model || !!task.model.effort);
}

/**
 * Whether a task's model is Claude's own earlier suggestion of a model that is no longer allowed (or whose own usage
 * limit is used up now), so planning should suggest another one. A model the person picked is never ruled out. Only
 * while Claude may suggest models at all.
 */
export function ruledOutSuggestion(taskModel, planModels = null) {
  const p = cleanPlanModels(planModels);
  return !!(p.suggest && isSuggestion(taskModel) && taskModel.model && !suggestableModels(p).includes(taskModel.model));
}

/**
 * When Claude suggested a model for a task earlier and that model's own usage limit is used up now (`planModels.full`),
 * the next best model Claude may use instead, keeping the reasoning level: { model, effort, by: 'plan', why }. Null
 * when nothing needs changing: no suggestion of Claude's, the model is fine, or the person picked it (never changed).
 */
export function replaceUsedUp(taskModel, planModels = null) {
  const p = cleanPlanModels(planModels);
  if (!p.suggest || !isSuggestion(taskModel) || !taskModel.model || !p.full?.includes(taskModel.model)) return null;
  const next = nextModel(taskModel.model, p.allowed, p.full);
  const label = modelLabel(taskModel.model);
  return {
    model: next,
    effort: taskModel.effort ?? '',
    by: 'plan',
    why: next ? `${label}'s usage limit is used up, so the next best model` : `${label}'s usage limit is used up, so the usual model`,
  };
}

/**
 * The extra Claude Code arguments for a kind of work: `--model` and `--effort` when chosen. Without a chosen model,
 * the CLAUDE_MODEL environment variable still applies (as before there was a choice).
 */
export function modelArgs(use, choices = readModelChoices(), envModel = process.env.CLAUDE_MODEL, override = null) {
  const c = effectiveModel(use, choices, override);
  const model = c.model || envModel || '';
  return [...(model ? ['--model', model] : []), ...(c.effort ? ['--effort', c.effort] : [])];
}

/**
 * The model and reasoning level a run really uses: `override` (one task's own choice, see cleanTaskModel) where it
 * names one, otherwise what Settings has for the kind of work `use`. { model, effort }, '' where neither chose.
 */
export function effectiveModel(use, choices = readModelChoices(), override = null) {
  const c = (use && choices?.[use]) || {};
  return { model: override?.model || c.model || '', effort: override?.effort || c.effort || '' };
}

/**
 * One task's own model and reasoning level (New task / New branch, or the task's details), or Claude's suggestion
 * from planning or the chat: { model, effort, by: 'person' | 'plan' | 'chat', why? } ('chat': Claude suggested it in
 * the task block that added the task from the chat; planning treats it like its own suggestion). Unknown models or levels are refused (throws);
 * nothing given (or both left to Settings by planning) gives null, so the task uses what Settings says.
 * A person's choice of "same as Settings" for both is kept (by: 'person'), so planning leaves it alone.
 */
export function cleanTaskModel(raw, { by = 'person', strict = true } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  let model = typeof raw.model === 'string' ? raw.model : '';
  let effort = typeof raw.effort === 'string' ? raw.effort : '';
  if (!MODEL_IDS.has(model)) {
    if (strict) throw new Error(`Unknown model: ${model}`);
    model = '';
  }
  if (!EFFORT_IDS.has(effort)) {
    if (strict) throw new Error(`Unknown reasoning level: ${effort}`);
    effort = '';
  }
  if (by !== 'person' && !model && !effort) return null;
  const claude = by === 'plan' || by === 'chat';
  const why = claude ? String(raw.why ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return { model, effort, by: claude ? by : 'person', ...(why ? { why } : {}) };
}

/**
 * What Claude Code itself uses when Branch Space leaves the model or reasoning level to it ("Default"), as far as its
 * settings let that be read: { model, effort, modelFrom, effortFrom }, null where nothing says (Claude Code's own
 * built-in default then, which can't be read). The model: CLAUDE_MODEL (Branch Space passes it on, see modelArgs),
 * then ANTHROPIC_MODEL, then `model` in Claude Code's settings.json (in CLAUDE_CONFIG_DIR, else ~/.claude). The
 * reasoning level: CLAUDE_CODE_EFFORT_LEVEL, then `effortLevel` in that settings.json.
 */
export function claudeCodeDefaults({ env = process.env, home = os.homedir() } = {}) {
  const dir = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const file = path.join(dir, 'settings.json');
  let settings = {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object') settings = raw;
  } catch { /* no settings file, or not JSON: nothing from there */ }
  const where = env.CLAUDE_CONFIG_DIR ? `${file}` : '~/.claude/settings.json';
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  let model = null;
  let modelFrom = null;
  for (const [value, from] of [[env.CLAUDE_MODEL, 'CLAUDE_MODEL'], [env.ANTHROPIC_MODEL, 'ANTHROPIC_MODEL'], [settings.model, where]]) {
    if (text(value)) {
      model = text(value);
      modelFrom = from;
      break;
    }
  }
  let effort = null;
  let effortFrom = null;
  for (const [value, from] of [[env.CLAUDE_CODE_EFFORT_LEVEL, 'CLAUDE_CODE_EFFORT_LEVEL'], [settings.effortLevel, where]]) {
    const v = text(value)?.toLowerCase();
    if (v && EFFORT_IDS.has(v)) {
      effort = v;
      effortFrom = from;
      break;
    }
  }
  return { model, effort, modelFrom, effortFrom };
}

/**
 * The app-wide routes for Settings → Claude models: GET gives the kinds of work, the models and levels to choose
 * from, what is chosen, planModels (see cleanPlanModels) and `defaults`, what "Default" really is (see
 * claudeCodeDefaults); POST { choices: { <kind>: { model, effort } } } changes
 * some of them, and POST { planModels: { suggest, allowed } } what Claude may suggest for tasks.
 */
export function modelsRouter(stateDir = STATE_DIR, { defaults = () => claudeCodeDefaults() } = {}) {
  const router = express.Router();
  router.use(express.json());
  const state = (choices = readModelChoices(stateDir), planModels = readPlanModels(stateDir)) => ({ uses: MODEL_USES, models: MODELS, efforts: EFFORTS, choices, planModels, defaults: defaults() });
  router.get('/', (_req, res) => res.json(state()));
  router.post('/', (req, res) => {
    try {
      const planModels = req.body?.planModels ? savePlanModels(stateDir, req.body.planModels) : undefined;
      res.json(state(req.body?.choices ? saveModelChoices(stateDir, req.body.choices) : undefined, planModels));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  return router;
}
