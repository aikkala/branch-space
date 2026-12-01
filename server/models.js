// Which Claude model, and how hard it thinks (its reasoning effort), Branch Space uses for each kind of work
// (Settings → Claude models). Kept for the whole app, in every project, in models.json in the app's state folder.
// A choice left empty uses Claude Code's own default (or the CLAUDE_MODEL environment variable for the model).

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './projects.js';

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

/** The saved choices, every kind of work present ('' where nothing was chosen). */
export function readModelChoices(stateDir = STATE_DIR) {
  try {
    return cleanModelChoices(JSON.parse(fs.readFileSync(path.join(stateDir, FILE), 'utf8')));
  } catch {
    return cleanModelChoices(null);
  }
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
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, FILE), JSON.stringify(current, null, 2));
  return current;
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
 * from planning: { model, effort, by: 'person' | 'plan', why? }. Unknown models or levels are refused (throws);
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
  const why = by === 'plan' ? String(raw.why ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return { model, effort, by: by === 'plan' ? 'plan' : 'person', ...(why ? { why } : {}) };
}

/**
 * The app-wide routes for Settings → Claude models: GET gives the kinds of work, the models and levels to choose
 * from and what is chosen; POST { choices: { <kind>: { model, effort } } } changes some of them.
 */
export function modelsRouter(stateDir = STATE_DIR) {
  const router = express.Router();
  router.use(express.json());
  const state = (choices = readModelChoices(stateDir)) => ({ uses: MODEL_USES, models: MODELS, efforts: EFFORTS, choices });
  router.get('/', (_req, res) => res.json(state()));
  router.post('/', (req, res) => {
    try {
      res.json(state(saveModelChoices(stateDir, req.body?.choices)));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  return router;
}
