import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { spawnClaude, eachLine, plainToolActivity, NO_TIMER_TOOLS, claudeStartError } from './claude.js';
import { branchNameFor } from './suggest.js';
import { PICK_UP } from './continue.js';
import { allAttachments } from './attachments.js';
import { withoutDep } from './runDeps.js';
import { askClaude } from './prText.js';
import { looksRateLimited, LIMIT_FALLBACK_MS, limitResetsAt } from './usageLimit.js';
import { MODELS, EFFORTS, cleanTaskModel, cleanPlanModels, mayPlanModel, ruledOutSuggestion, suggestableModels, replaceUsedUp, hasOwnModel } from './models.js';

/**
 * The task list: things the person wants built, each as its own new branch made from an existing branch.
 *
 * - Tasks wait in a queue until someone presses "Build it" or autopilot picks them up.
 * - "Plan" asks Claude (read-only) for a good order, and which tasks should build on another task's branch. Claude
 *   may also suggest doing two or more tasks as one when they belong together (plan.merges); nothing is combined
 *   until the person agrees (acceptMerge / declineMerge). Meanwhile those tasks wait, and autopilot goes on with the rest.
 * - Autopilot first has Claude plan the order (again whenever new tasks have arrived since the last plan), then
 *   starts the waiting tasks by itself, in order, a few at a time, and pauses when Claude hits its
 *   usage limit or nothing more can be started.
 * - When Claude reports its usage limit, autopilot pauses until the limit resets (autopilot.pausedUntil): the task
 *   it was working on goes back to the queue and later carries on, on the same branch, from where it stopped
 *   (resumeFrom; Claude resumes its own conversation when it can, see Jobs.continueOn). Such a task always goes first:
 *   it stays at the front of the waiting tasks whatever a plan or the person's moves say (reorder), autopilot picks
 *   it before any other waiting task (startable) and carries it on before planning the rest (tick), and planning
 *   leaves it out (needsPlan, startPlan: Claude is only told it is already in progress). With the
 *   `resumeAfterLimit` setting off (Settings: "carry on after the usage limit resets"), autopilot switches itself
 *   off instead of waiting; the interrupted task still waits in the queue and carries on from where it stopped the
 *   next time autopilot is switched on. While autopilot is on and holds such a task, it is the only way to carry it
 *   on: "Continue this task" on that branch does what "Carry on now" does (heldByAutopilot, carryOnHeld). With
 *   autopilot off, continuing the branch by hand takes the waiting task over (continued), and autopilot never starts
 *   a second copy of work Claude is already doing on that branch (start's isRunning).
 * - "Stop autopilot and its tasks" (stopAutopilotWithTasks) puts the tasks it stops back in the queue the same way
 *   (resumeFrom, resumeWhy 'stopped'), so starting autopilot again carries them on from their branches; and a task
 *   that didn't finish can be put back to carry on from its branch (retry with carryOn, resumeWhy 'unfinished').
 * - When Claude stops a task to ask something, autopilot goes on with the other tasks (not with ones that build on
 *   it) and stays on while the question waits for an answer.
 * - Gathering (on by default): autopilot first makes one new branch (`autopilot/<date>`) from the default branch, or
 *   from the branch the person picked. Tasks that would start from that branch, or from a branch whose work is all
 *   in it already (e.g. merged into main since), start from the gathering branch instead, and each finished task
 *   is merged into it (see server/project.js). So autopilot's work ends up on one branch, ready for one PR,
 *   instead of many separate branches off main that may clash with each other.
 *
 * A task: { id, title, prompt, base, issue, deps, dependsOn, why, status, branch, note, createdAt, startedAt, endedAt,
 *   gatherInto, gathered, gatherTried }
 * (`issue`: { number, url, title } when it was made for a GitHub issue, else null; `alsoIssues`: any further issues
 * it is linked to, such as those of tasks combined into this one; `mergedFrom`: the titles of the tasks combined into it; `mergeProposal`: the key of the
 * plan's suggestion to combine it with others, while the person hasn't answered yet; `touches`: the files or folders
 * Claude's plan expects it to change, see cleanTouches; none means it may change anything, so autopilot runs it alone)
 * status: 'draft' (saved by the person to finish later: planning and autopilot leave it alone, until it is added to the
 * list - acceptSuggestion - or picked for autopilot by hand, then 'waiting'),
 * status: 'suggested' (Claude noticed it while working on another task, see addSuggestions: `suggestedBy` says on
 * which branch; nobody builds it, autopilot and planning leave it alone, until the person accepts it, then 'waiting'; if autopilot
 * runs at that moment the task stays out of that run until the person switches it on, see acceptSuggestion),
 * 'waiting' (in the queue), 'building' (Claude is working on its branch), 'done', 'failed', 'skipped'
 * (Claude looked and didn't build it: too vague, can't be done, or already there; `note` says why; its empty
 * branch is removed, see server/project.js), 'question' (Claude stopped part-way to ask the person something:
 * `question` says what; the work so far stays on its branch, and Claude carries on there once it is answered, see
 * answered(). Meanwhile it takes no place among the tasks Claude works on, so autopilot goes on with others).
 * continuing: true while Claude picks up the unfinished work on its branch ("Continue this task"; status is
 * 'building', so the page lists it under "In progress" with the others, its row saying it is continued); attempt: which attempt at the task this is (2, 3…)
 * once it has been continued; continuedFrom: (older records) the other branch of the attempt it continues.
 * resumeFrom: while waiting again after Claude hit its usage limit (or was signed out, stopped with autopilot, or
 * put back to continue), the branch with the work done so far. resumeWhy: why it waits to carry on, when not for the
 * usage limit: 'stopped' (stopped with autopilot) or 'unfinished' (put back to continue; see retry).
 * stopWithAutopilot: true while its work is being stopped by "Stop autopilot and its tasks" (see jobEnded).
 * gatherInto: the gathering branch its work goes into (or null); gathered: null (not yet), 'merged', 'catching-up'
 * (Claude is fitting it together with the work already gathered), 'clash' (couldn't be added; see note).
 * onBase: true when the task is built right on its `base` branch, committing there, instead of on a new branch made
 * from it ("continues X"). Such a task never removes or resets that branch (skipping, failing or removing the task
 * leaves it as it is), is never gathered on autopilot's branch nor moved to start from it, and only one task (or other
 * work) runs on that branch at a time: it waits while the branch is busy (`waitsTurn` once the person asked to build
 * it then; see start and turnsDue). When the branch was merged into the main line before it started, it is built on a
 * new branch from the main line instead (`fellBack`: { from, to }, onBase then false); a branch with uncommitted changes
 * in its folder refuses to start (note says so).
 */

const READ_TOOLS = 'Read,Glob,Grep';
const BLOCKED_TOOLS = `Bash,Edit,Write,NotebookEdit,MultiEdit,WebFetch,WebSearch,Task,${NO_TIMER_TOOLS}`;
export const MAX_PARALLEL = 3;
const ALL_DONE = 'All tasks are done.';
const CHOSEN_DONE = 'The tasks you picked for autopilot are done.';
/** Whether autopilot's note says its tasks are done (all of them, or the ones picked for it). */
export const isDoneNote = (note) => !!note && (note.startsWith(ALL_DONE) || note.startsWith(CHOSEN_DONE));
const PAUSED = 'Paused:';
const ASKING = 'Waiting for you:';
const BRANCH_WAIT = 'Waiting:';

/** Still in progress: waiting, being built, or waiting for the person's answer to Claude's question. */
const inProgress = (t) => t.status === 'waiting' || t.status === 'building' || t.status === 'question';
export const GATHER_PREFIX = 'autopilot';

/** A name for a new gathering branch: autopilot/<date>, with -2, -3… if that is taken. */
export function gatherBranchName(taken, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const base = `${GATHER_PREFIX}/${day}`;
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  return name;
}

/** A short title for a task: the first line of its description. */
export function titleFor(prompt) {
  const line = String(prompt).split('\n').map((l) => l.trim()).find(Boolean) ?? 'Task';
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}

/**
 * One GitHub issue a task is linked to, cleaned up: { number, url, title } (url and title null when not known), from
 * { number, url?, title? }, a number, or "#20"; null when it names no issue.
 */
export function cleanIssue(issue) {
  const raw = issue && typeof issue === 'object' ? issue.number : issue;
  const number = Number(String(raw ?? '').trim().replace(/^#/, ''));
  if (!Number.isInteger(number) || number <= 0) return null;
  const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  return { number, url: text(issue?.url, 500), title: text(issue?.title, 256) };
}

/**
 * The GitHub issues a task is linked to, in its two fields: { issue, alsoIssues } (`issue`: the first, or null;
 * `alsoIssues`: the others, or undefined), from one issue or a list of them (see cleanIssue), each number once.
 */
export function issueFields(issues) {
  const list = (Array.isArray(issues) ? issues : [issues]).map(cleanIssue).filter(Boolean);
  const unique = list.filter((i, n) => list.findIndex((j) => j.number === i.number) === n);
  return { issue: unique[0] ?? null, alsoIssues: unique.length > 1 ? unique.slice(1) : undefined };
}

/** All the GitHub issues task `task` is linked to ({ number, url, title }, see issueFields), in order. */
export function taskIssues(task) {
  return [task?.issue, ...(task?.alsoIssues ?? [])].filter((i) => i?.number);
}

/**
 * Why a task can't be removed by Claude's request from the chat (a plain phrase for "It can't be removed: …"), or null
 * when it may: only a task still waiting, or a saved draft, can be (not one Claude has started, is building or finished,
 * nor a suggestion the person hasn't accepted yet).
 */
export function removeRefusal(task) {
  if (!task) return 'it is not on the task list';
  if (task.status === 'draft') return null;
  if (task.status === 'waiting') return task.resumeFrom ? `Claude has already started on it and carries on ${task.resumeWhy ? 'from its branch' : 'after a usage limit'}` : null;
  return {
    building: 'Claude is building it',
    question: 'Claude is waiting for an answer about it',
    done: 'it is finished',
    failed: 'Claude has already worked on it, and it didn\'t finish',
    skipped: 'Claude has already looked at it and skipped it',
    suggested: 'it is a suggestion Claude made that is still waiting for the person to accept it',
  }[task.status] ?? `it is ${task.status}, not waiting`;
}

// The limit wording helpers live in usageLimit.js (shared with claude.js and jobs.js); kept here for older imports.
export { looksRateLimited, LIMIT_FALLBACK_MS, limitResetsAt } from './usageLimit.js';
/**
 * What Claude is asked when a task stopped by the usage limit carries on from `branch` on a new branch (only when
 * that work can't be continued on its own branch, e.g. its record of Claude's work is gone). `why`: the task's
 * resumeWhy ('stopped', 'unfinished', 'signedout'), or null for the usage limit.
 */
export function resumePrompt(prompt, branch, why = null) {
  const how = why === 'stopped' ? 'was stopped part-way by the person who asked for it'
    : why === 'unfinished' ? 'didn\'t finish'
      : why === 'signedout' ? 'was stopped because Claude\'s sign-in had run out'
      : 'was stopped because Claude reached its usage limit';
  return [
    String(prompt).trim(),
    '',
    '---',
    `${PICK_UP} An earlier attempt at this task (on branch \`${branch}\`) ${how}. This branch starts from its work, so ` +
      'look at what is already done (git log, the code, the tests) and finish the task from there instead of starting over.',
  ].join('\n');
}

/**
 * What Claude is asked for a task built right on an existing branch (onBase): the task, and that it continues the
 * unmerged work already on `branch`, committing there.
 */
export function continuesPrompt(prompt, branch) {
  return [
    String(prompt).trim(),
    '',
    '---',
    `This task continues the existing, unmerged work on branch \`${branch}\`: you are on that branch itself, not a new ` +
      'one. Build on what is already there (look at git log and the code first) and commit your work on this branch.',
  ].join('\n');
}

/**
 * The rules Claude follows when it suggests a model and reasoning level for a task, the same for planning and for
 * one task's "Plan and build": what suits which kind of change, what "" means (`buildDefault`: Settings'
 * "Building branches"), and the models (`pm`, see cleanPlanModels) and reasoning levels it may name. `stats`: a few
 * lines on how earlier picks held up in this project (see plannerLines in outcomeStats.js), added at the end; none
 * while "Use in model suggestions" or tracking is off. Lines of text.
 */
export function modelRules(pm, buildDefault = null, stats = []) {
  const named = (all, id) => all.find((x) => x.id === id)?.name ?? id;
  const usual = buildDefault && (buildDefault.model || buildDefault.effort)
    ? `${buildDefault.model ? named(MODELS, buildDefault.model) : 'Claude Code\'s default model'}, ${buildDefault.effort ? `${named(EFFORTS, buildDefault.effort).toLowerCase()} reasoning` : 'default reasoning'}`
    : 'Claude Code\'s own defaults';
  return [
    '  A small, clear change (a text fix, a colour, one small function) does well on a faster model with',
    '  low or medium reasoning; a tricky change across many files, or one that needs careful design, deserves the most',
    '  capable of the models below with high reasoning. Faster models use less of the usage limit.',
    `  Use "" to keep the usual choice (${usual}).`,
    ...(suggestableModels(pm).length
      ? [`  Only these models may be used: ${MODELS.filter((m) => suggestableModels(pm).includes(m.id)).map((m) => `"${m.id}" (${m.name})`).join(', ')}.`]
      : ['  No model may be named right now: use "" for the model (a reasoning level may still be given).']),
    ...(pm.full?.length
      ? [`  Not now: ${MODELS.filter((m) => pm.full.includes(m.id)).map((m) => `"${m.id}"`).join(', ')} (its own usage limit is used up until it starts over; pick the next best model instead).`]
      : []),
    `  Reasoning levels: ${EFFORTS.filter((e) => e.id).map((e) => `"${e.id}"`).join(', ')}.`,
    ...(Array.isArray(stats) ? stats : []),
  ];
}

/**
 * The request sent to Claude when planning. `planModels` (see cleanPlanModels in models.js): whether Claude suggests
 * a model for each task at all, and which models it may pick from. `held`: tasks stopped by the usage limit, only
 * mentioned as already in progress and going first (they are never planned again, see carriesOn). `others`: waiting
 * tasks outside this plan (autopilot on picked tasks only, see startPlan), listed by title and a line of their
 * description so Claude can mention overlap, but never ordered, combined or given a model.
 */
export function planPrompt({ tasks, held = [], others = [], defaultBranch, branches = [], running = [], maxParallel = 1, buildDefault = null, planModels = null, modelStats = [] }) {
  const list = (items, empty) => (items.length ? items.map((x) => `- ${x}`).join('\n') : empty);
  const pm = cleanPlanModels(planModels);
  // Tasks the person chose a model for: Claude leaves those as they are.
  const chosen = (t) => pm.suggest && t.model?.by === 'person';
  // Some tasks are built right on an existing branch (onBase): Claude is told how those differ.
  const onBase = tasks.some((t) => t.onBase);
  return [
    `The current folder holds the project as it is on branch \`${defaultBranch}\` (the main line).`,
    'Below is a list of tasks someone wants built. Each task becomes its own new branch, built by a separate Claude',
    `session that only sees its own task${onBase ? ' (except tasks marked "continues branch", which are built right on that existing branch, committing there)' : ''}.`,
    'Decide in which order they should be done. Look at the code (do not change any files) to understand which tasks',
    'touch the same parts of the project.',
    '',
    'Things to weigh:',
    '- Do tasks logically need another one first (for example a feature that uses something another task adds)?',
    '  Then it should come after it, and usually build on that task\'s branch: set "after" to that task\'s id.',
    '- Tasks that change the same files are better done one after the other, so their branches don\'t conflict.',
    '  For each task, list under "touches" the files it will probably change (paths from the project folder), or a',
    '  folder for a wide change. Autopilot never runs two tasks side by side when their lists share a file or one',
    '  lists a folder holding a file the other lists, so list shared files (styles, the main page, the server entry)',
    '  whenever a task will change them, and keep the lists as narrow as the work allows.',
    ...(onBase ? [
      '- A task marked "continues branch: X" is built right on the existing branch X, not on a new branch, so it never',
      '  builds on another task\'s branch: give it "after" only to wait for that task. Two tasks that continue the same',
      '  branch must run one after the other: set the later one\'s "after" to the earlier one. Their work stays on that',
      '  branch (it is not gathered with the other tasks\' work).',
    ] : []),
    '- Claude has usage limits: put the most valuable and the quick, low-risk tasks first, so the most gets done',
    '  before a limit is reached. Large or risky tasks go later.',
    `- Up to ${maxParallel} task${maxParallel === 1 ? '' : 's'} may run at the same time; independent tasks can run side by side.`,
    '- Two or more tasks that logically belong together (for example they change the same small feature, or one is',
    '  only a small addition to another) may be better done as one task. You may suggest combining them under "merge":',
    '  only tasks that start from the same branch, and only when it clearly makes sense; most plans need none. The',
    '  person decides whether to combine them; still give every task its own place in "order".',
    ...(pm.suggest ? [
      '- Suggest which Claude model and reasoning level should build each task (not for tasks marked "model chosen by',
      '  the person").',
      ...modelRules(pm, buildDefault, modelStats),
    ] : []),
    '',
    `Tasks (id: title, then the full description; "starts from" is the branch it is made from${onBase ? ', "continues branch" the existing branch it is built right on' : ''}):`,
    tasks
      .map((t) => `\n[${t.id}] ${t.title}\n${t.onBase ? `continues branch: ${t.base} (built right on it, no new branch)` : t.buildsOn ? `starts from: ${t.buildsOn} (it builds on that earlier task's work, already started or finished; it keeps that, so give it no "after")` : `starts from: ${t.base}`}${chosen(t) ? '\n(model chosen by the person)' : ''}\n${String(t.prompt).slice(0, 1500)}${t.attachments?.length ? `\n(with attached files: ${t.attachments.map((a) => a.name).join(', ')})` : ''}`)
      .join('\n'),
    '',
    'Branches that already exist:',
    list(branches, '(none)'),
    '',
    'Tasks Claude is working on right now:',
    list(running, '(none)'),
    ...(held.length ? [
      '',
      'Tasks already in progress that Claude\'s usage limit interrupted; they carry on first, before every task above,',
      'so leave them out of "order" (do not plan them again):',
      list(held.map((t) => `${t.title} (on branch ${t.resumeFrom})`), '(none)'),
    ] : []),
    ...(others.length ? [
      '',
      'Other waiting tasks, not part of this run: don\'t order, merge or pick models for these, and leave them out of',
      '"order" and "merge". They are only here so you can mention in "summary" when a task above overlaps one of them:',
      list(others.map((t) => {
        // The title and the first line of the description that isn't just the title.
        const line = String(t.prompt ?? '').split('\n').map((l) => l.trim()).find((l) => l && l !== t.title) ?? '';
        return line ? `${t.title}: ${line.slice(0, 160)}` : t.title;
      }), '(none)'),
    ] : []),
    '',
    'Write "why" and "summary" concisely; technical terms are fine.',
    'Reply with ONLY a JSON object, no other text, in this shape (every task id exactly once, first task first):',
    '{"summary": "two or three sentences on the overall order",',
    ' "order": [{"id": "task id", "why": "one short sentence on why it is here", "touches": ["paths it will probably change"],',
    '   "after": "id of the task it must wait',
    ...(pm.suggest ? [
      '   for and build on, or null", "model": "a model id, or empty", "effort": "a reasoning level, or empty",',
      '   "modelWhy": "a few words on why that model, e.g. small text fix: a faster model is enough"}],',
    ] : ['   for and build on, or null"}],']),
    ' "merge": [{"ids": ["ids of the tasks to do as one"], "title": "short title of the combined task",',
    '   "prompt": "the full description of the combined task, keeping everything each task asked for",',
    '   "why": "one short sentence on why they belong together"}]}',
    'Leave "merge" as an empty list when no tasks should be combined.',
  ].join('\n');
}

/** Find the JSON object in Claude's reply: bare, inside a ```json fence, or surrounded by prose. */
export function extractObject(text) {
  const candidates = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/g;
  for (let m; (m = fence.exec(text)); ) candidates.push(m[1]);
  candidates.push(text);
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    try {
      const value = JSON.parse(c.trim());
      if (Array.isArray(value)) return { order: value };
      if (value && typeof value === 'object') return value;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/**
 * Turn Claude's plan into { summary, order: [{ id, why, after, touches, model? }] } covering exactly the ids in `ids`, in a
 * usable order: unknown ids are dropped, missing ones are added at the end (in their old order), and "after" may only
 * point at a task that comes earlier. A suggested model is kept only when `planModels` (see cleanPlanModels) lets
 * Claude pick it; with suggesting off, no model suggestion is kept at all. `touches`: the files or folders Claude
 * expects the task to change (see cleanTouches), or null when it gave none.
 */
export function parsePlan(text, ids, planModels = null) {
  const pm = cleanPlanModels(planModels);
  const raw = extractObject(String(text ?? ''));
  if (!raw || !Array.isArray(raw.order)) throw new Error('Claude did not reply with an order for the tasks');
  const known = new Set(ids.map(String));
  const seen = new Set();
  const order = [];
  for (const item of raw.order) {
    const id = String(typeof item === 'object' && item ? item.id : item);
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    const after = item?.after == null ? null : String(item.after);
    // Claude's suggested model and reasoning level (unknown ones are ignored, see cleanTaskModel).
    // A model Claude may not use (unticked in Settings) is dropped, keeping only the reasoning level.
    const model = pm.suggest && typeof item === 'object' && item
      ? cleanTaskModel({ model: mayPlanModel(item.model, pm) ? item.model : '', effort: item.effort, why: item.modelWhy }, { by: 'plan', strict: false })
      : null;
    const touches = typeof item === 'object' && item ? cleanTouches(item.touches) : null;
    order.push({ id, why: String(item?.why ?? '').trim(), after: after && seen.has(after) && after !== id ? after : null, touches, ...(model ? { model } : {}) });
  }
  if (!order.length) throw new Error('Claude\'s plan did not mention any of the tasks');
  for (const id of ids.map(String)) if (!seen.has(id)) order.push({ id, why: '', after: null, touches: null });
  return { summary: String(raw.summary ?? '').trim(), order, merges: parseMerges(raw.merge, known) };
}

/**
 * The request for "Plan and build" on one task: the same rules as planning (modelRules), for `task` alone, judged
 * from its description only (a quick run without tools). `planModels`: see cleanPlanModels. `modelStats`: see
 * modelRules.
 */
export function modelSuggestPrompt({ task, buildDefault = null, planModels = null, modelStats = [] }) {
  const pm = cleanPlanModels(planModels);
  return [
    'Someone wants the task below built by a separate Claude session, on its own new branch. Suggest which Claude model',
    'and reasoning level should build it. Judge from the description alone; do not look at any files.',
    ...modelRules(pm, buildDefault, modelStats),
    '',
    `Task: ${task.title}`,
    `${String(task.prompt ?? '').slice(0, 3000)}${task.attachments?.length ? `\n(with attached files: ${task.attachments.map((a) => a.name).join(', ')})` : ''}`,
    '',
    'Write "modelWhy" concisely; technical terms are fine.',
    'Reply with ONLY a JSON object, no other text, in this shape:',
    '{"model": "a model id, or empty", "effort": "a reasoning level, or empty",',
    ' "modelWhy": "a few words on why that model, e.g. small text fix: a faster model is enough"}',
  ].join('\n');
}

/**
 * Turn Claude's reply to modelSuggestPrompt into { model, why }: `model` is the task's model ({ model, effort,
 * by: 'plan', why }), or null when Claude keeps the Settings choice; `why` is Claude's reason either way. A model
 * Claude may not use is dropped (keeping the reasoning level), as in parsePlan. Throws when the reply holds no
 * suggestion at all.
 */
export function parseModelSuggestion(text, planModels = null) {
  const pm = cleanPlanModels(planModels);
  const raw = extractObject(String(text ?? ''));
  if (!raw || !('model' in raw || 'effort' in raw)) throw new Error('Claude did not reply with a model');
  const model = cleanTaskModel({ model: mayPlanModel(raw.model, pm) ? raw.model : '', effort: raw.effort, why: raw.modelWhy }, { by: 'plan', strict: false });
  return { model, why: String(raw.modelWhy ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) };
}

/**
 * Claude's suggestions to do several tasks as one: [{ ids, title, prompt, why }]. Each needs at least two known
 * tasks and a description; a task is in one suggestion at most.
 */
export function parseMerges(raw, known) {
  if (!Array.isArray(raw)) return [];
  const used = new Set();
  const out = [];
  for (const m of raw) {
    if (!m || typeof m !== 'object' || !Array.isArray(m.ids)) continue;
    const ids = [...new Set(m.ids.map(String))].filter((id) => known.has(id) && !used.has(id));
    const prompt = String(m.prompt ?? '').trim();
    if (ids.length < 2 || !prompt) continue;
    for (const id of ids) used.add(id);
    out.push({ ids, title: String(m.title ?? '').trim().slice(0, 120) || titleFor(prompt), prompt, why: String(m.why ?? '').trim() });
  }
  return out;
}

/**
 * The tasks autopilot works on when the person picked some (`only`: their ids; null or undefined: every task):
 * the picked ones and every task they build on, however far back, so a picked task is never left waiting for
 * an earlier one autopilot wouldn't start. Returns a Set of ids, or null for "all". The page has a copy
 * (web/src/autopilotScope.js) to show the same.
 */
export function autopilotScope(tasks, only) {
  if (!Array.isArray(only)) return null;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const scope = new Set();
  for (const id of only) {
    for (let t = byId.get(String(id)); t && !scope.has(t.id); t = t.dependsOn && byId.get(t.dependsOn)) scope.add(t.id);
  }
  return scope;
}

/**
 * A task in autopilot's scope that needs the waiting task `id` (builds on it, however far back), so `id` can't be
 * left out; null when none does. `only` as in autopilotScope; with null (every task), every task still on the list
 * counts. The page has a copy (autopilotSwitches in web/src/autopilotScope.js).
 */
export function neededBy(tasks, only, id) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const scope = autopilotScope(tasks, Array.isArray(only) ? only : tasks.filter(inProgress).map((t) => t.id));
  for (const t of tasks) {
    if (t.id === id || !inProgress(t) || !scope.has(t.id)) continue;
    const seen = new Set();
    for (let d = t.dependsOn && byId.get(t.dependsOn); d && !seen.has(d.id); d = d.dependsOn && byId.get(d.dependsOn)) {
      if (d.id === id) return t;
      seen.add(d.id);
    }
  }
  return null;
}

/**
 * Autopilot's `only` after the person switches the waiting task `id` on or off for it while it runs. Switching a task
 * off in an "every task" run (`only` null) turns it into a picked run of every task still on the list (waiting, being
 * built or asking) except that one; switching one on in a picked run adds it. Throws when a task autopilot builds
 * needs this one (see neededBy).
 */
export function switchedOnly(tasks, only, id, on) {
  if (on) return Array.isArray(only) && !only.includes(id) ? [...only, id] : only;
  const needer = neededBy(tasks, only, id);
  if (needer) throw new Error(`Task #${needer.id} builds on this one, so autopilot builds it too`);
  return Array.isArray(only) ? only.filter((i) => i !== id) : tasks.filter((t) => inProgress(t) && t.id !== id).map((t) => t.id);
}

/**
 * The files or folders a task will probably change, from Claude's plan, as clean paths from the project folder
 * ("./web/src/" → "web/src", "server/*.test.js" → "server"); null when there is no usable list, or one entry is the
 * whole project, since such a task may change anything.
 */
export function cleanTouches(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list.slice(0, 60)) {
    if (typeof item !== 'string' || !item.trim()) continue;
    let p = item.trim().replace(/\\/g, '/').replace(/[*?[{].*$/, '');
    p = p.replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/').slice(0, 240);
    if (!p || p === '.') return null; // the whole project
    if (!out.includes(p)) out.push(p);
  }
  return out.length ? out : null;
}

/**
 * Whether two tasks' lists of files they change (see cleanTouches) overlap: the same file, or one path inside a
 * folder the other lists. A missing list overlaps everything. The page has a copy (web/src/autopilotScope.js).
 */
export function touchesOverlap(a, b) {
  if (!Array.isArray(a) || !a.length || !Array.isArray(b) || !b.length) return true;
  return a.some((x) => b.some((y) => x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`)));
}

/**
 * A waiting task Claude has already started on, stopped by the usage limit or with autopilot, or put back to
 * continue (resumeFrom): it carries on before any
 * other waiting task and is never planned again. The page has a copy (carriesOn in web/src/taskActions.js).
 */
export const carriesOn = (t) => t?.status === 'waiting' && !!t.resumeFrom;

/** Claude is busy with the task's work: building it, or fitting it in with the work gathered on autopilot's branch. */
const running = (t) => t.status === 'building' || t.gathered === 'catching-up';

/**
 * The task on the list that keeps branch `branch` busy right now, or null: one Claude is building there (or fitting in
 * with gathered work), or one waiting there for the person's answer to Claude's question. A task continuing that branch
 * (onBase) waits for it. `except`: a task to leave out (the one asking).
 */
export function taskBusyOn(tasks, branch, except = null) {
  if (!branch) return null;
  return tasks.find((t) => t !== except && t.branch === branch && (running(t) || t.status === 'question')) ?? null;
}

/**
 * What the task list says while a task continuing a branch (onBase) waits for that branch to be free: `why` says what
 * keeps it busy ("Claude is working on 'x'").
 */
export const waitsTurnNote = (branch, why) => `Waits for ${branch}: ${why}. It starts by itself once that is done.`;

/**
 * Which waiting tasks autopilot can start now, at most `slots` of them, in queue order, except that tasks stopped
 * by the usage limit (carriesOn) come before every other waiting task. A task that builds on
 * another one waits until that one is done. `only`: the ids autopilot was given (see autopilotScope); others wait.
 * Tasks that change the same parts of the project (touchesOverlap) never run side by side: a task that overlaps one
 * Claude is busy with, or one picked earlier in this round, waits its turn (it still starts from its own branch,
 * not the other task's), while later tasks that don't overlap may start. With room for one task at a time nothing
 * runs side by side, so this changes nothing there. A task continuing a branch (onBase) waits while that branch is
 * busy: a task working there, another one continuing it in the same round, or `busyBranch(branch)` (Claude, a chat
 * reply or a command running there outside the task list; optional) says so.
 */
export function startable(tasks, slots, only = null, { busyBranch = null } = {}) {
  if (slots <= 0) return [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const scope = autopilotScope(tasks, only);
  const out = [];
  const busy = tasks.filter(running);
  // The branches tasks continue right on (onBase) that are taken in this round already.
  const claimed = new Set();
  for (const t of [...tasks.filter(carriesOn), ...tasks.filter((x) => !carriesOn(x))]) {
    if (t.status !== 'waiting') continue;
    if (scope && !scope.has(t.id)) continue;
    const dep = t.dependsOn && byId.get(t.dependsOn);
    // A skipped earlier task left nothing to build on: start from the task's own branch (see baseFor).
    if (dep && dep.status !== 'done' && dep.status !== 'skipped') continue;
    // Its earlier task is being fitted in with the gathered work: start once that is sorted out.
    if (dep && dep.gathered === 'catching-up') continue;
    // Claude suggested combining it with other tasks: wait for the person to say yes or no.
    if (t.mergeProposal) continue;
    // Changes the same files as a task Claude is busy with (or one starting now): wait for it, so they don't clash.
    if (busy.some((b) => touchesOverlap(b.touches, t.touches))) continue;
    // Continues an existing branch: never while something else works there (a task, Claude, a chat or a command),
    // nor next to another task continuing the same branch; it waits its turn.
    if (t.onBase && (claimed.has(t.base) || taskBusyOn(tasks, t.base) || busyBranch?.(t.base))) continue;
    if (t.onBase) claimed.add(t.base);
    out.push(t);
    busy.push(t);
    if (out.length >= slots) break;
  }
  return out;
}

/**
 * The task a waiting task waits for because they change the same parts of the project (see startable), or null.
 * Only while autopilot runs with room for more than one task (with one at a time, tasks wait their turn anyway),
 * and only for a task autopilot would otherwise start: one it builds, not waiting for an earlier task or for the
 * person's answer on combining it. The page has a copy (overlapWaits in web/src/autopilotScope.js).
 */
export function overlapWait(tasks, autopilot, id) {
  if (!autopilot?.on || !(autopilot.maxParallel > 1)) return null;
  const t = tasks.find((x) => x.id === id);
  if (!t || t.status !== 'waiting' || t.mergeProposal) return null;
  const scope = autopilotScope(tasks, autopilot.only);
  if (scope && !scope.has(t.id)) return null;
  const dep = t.dependsOn && tasks.find((x) => x.id === t.dependsOn);
  if (dep && ((dep.status !== 'done' && dep.status !== 'skipped') || dep.gathered === 'catching-up')) return null;
  return tasks.find((b) => b.id !== id && running(b) && touchesOverlap(b.touches, t.touches)) ?? null;
}

/**
 * Whether Claude skipping task `task` (its job `job`) removes the task's branch: only a branch the task made itself
 * (empty, since nothing was committed). A task built right on an existing branch (onBase), or any work added on top of
 * an existing branch (`job.followUp`), never removes that branch.
 */
export function removesBranchOnSkip(task, job) {
  return !!task && !task.onBase && !job?.followUp;
}

/**
 * Whether `task` depends on a task that has started or finished already (an earlier plan's "after", or a follow-up
 * Claude suggested, see Tasks.addSuggestions): planning can only order waiting tasks, so it keeps that dependsOn
 * instead of clearing it.
 */
export function keepsEarlier(task, tasks) {
  if (!task?.dependsOn) return false;
  const dep = tasks.find((t) => t.id === task.dependsOn);
  return !!dep && dep.status !== 'waiting' && dep.status !== 'suggested' && dep.status !== 'draft';
}

/**
 * Can this task be sent to another open project (added there by mistake)? Only while Claude hasn't started on it (a
 * waiting task not carrying on from earlier work), or after Claude skipped it (it changed nothing). The page has a
 * copy (canSendTask in web/src/taskActions.js).
 */
export function canSendTask(task) {
  return (task?.status === 'waiting' && !task.resumeFrom) || task?.status === 'skipped';
}

/**
 * The model "Plan and build" asks for one task's model on: small and fast, with little reasoning, so asking uses hardly
 * any of the usage limit (planning, which looks through the code, uses Settings' "Planning and ideas").
 */
export const SUGGEST_MODEL = { model: 'haiku', effort: 'low' };

export class Tasks extends EventEmitter {
  /**
   * `planModels()` (optional) gives Settings' "Let Claude choose a model for each task" and "Models Claude may use"
   * (see cleanPlanModels in models.js), with the models whose own usage limit is used up now (`full`, see
   * withUsedUp); without it Claude may suggest any model. `askModel(prompt)` (optional)
   * answers one task's "Plan and build" (see suggestModel) instead of a quick Claude run. `modelStats()` (optional)
   * gives the lines on how earlier model picks held up in this project (see ModelOutcomes.plannerLines), added to the
   * model rules of both; [] while they shouldn't be used.
   */
  constructor(repo, dataDir, { bin, planModels = null, askModel = null, modelStats = null } = {}) {
    super();
    this.repo = repo;
    this.dataDir = dataDir;
    this.bin = bin;
    this.planModels = () => cleanPlanModels(planModels ? planModels() : null);
    this.modelStats = () => {
      try {
        return modelStats ? modelStats() ?? [] : [];
      } catch {
        return [];
      }
    };
    // Answers "Plan and build" for one task (see suggestModel); replaceable in tests.
    this.askModel = askModel ?? ((prompt) => askClaude(prompt, {
      cwd: this.repo?.path, bin: this.bin, use: 'plan', project: this.repo?.path ?? null, model: SUGGEST_MODEL,
      timeoutMs: 90_000, tooLong: 'Claude took too long to suggest a model',
    }));
    this.file = path.join(dataDir, 'tasks.json');
    this.tasks = [];
    // plannedIds: the waiting tasks the last plan looked at, so autopilot knows when new ones need planning in.
    // merges: Claude's suggestions to do several tasks as one, waiting for the person's answer.
    this.plan = { status: 'idle', summary: null, activity: null, error: null, endedAt: null, plannedIds: [], merges: [] };
    // gather: put the finished work together on one branch; gatherFrom: the branch that one is made from (null: the
    // default branch); gatherBranch/gatherBase: the gathering branch in use and what it was made from.
    // pausedUntil: while Claude's usage limit is used up, when autopilot carries on by itself (null: not paused).
    // signedOut: while the project's Claude account isn't signed in: that account ({ id, name }); autopilot waits for it.
    // resumeAfterLimit: whether autopilot waits for the limit to reset and then carries on by itself (else it stops).
    // only: the ids of the tasks the person picked for autopilot when switching it on (null: every task, including
    // ones added later).
    // leftover: set while autopilot runs because it was started by itself to use Claude allowance that would otherwise
    // go unused before it starts over ({ key, name, unused, resetsAt, at, text }, see leftover.js); null otherwise.
    this.autopilot = { on: false, maxParallel: 1, note: null, pausedUntil: null, signedOut: null, resumeAfterLimit: true, gather: true, gatherFrom: null, gatherBranch: null, gatherBase: null, only: null, leftover: null };
    this.nextId = 1;
    this.ticking = null;
    fs.mkdirSync(path.join(dataDir, 'worktrees'), { recursive: true });
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.tasks = saved.tasks ?? [];
      Object.assign(this.plan, saved.plan ?? {});
      Object.assign(this.autopilot, saved.autopilot ?? {});
      this.nextId = saved.nextId ?? this.tasks.length + 1;
      // The jobs whose suggested tasks were put on the list already (see addSuggestions).
      this.suggestedKeys = Array.isArray(saved.suggestedKeys) ? saved.suggestedKeys : [];
      // A model suggestion that was still being asked for when the app stopped is not coming any more.
      // Tasks saved by an older version that sent them to Claude's cloud (removed): ordinary tasks again. One that
      // was still out there never finished here, so it waits; the others keep their state. The cloud details go.
      for (const t of this.tasks) {
        if (t.status === 'cloud') Object.assign(t, { status: 'waiting', startedAt: null, endedAt: null, branch: null });
        delete t.cloud;
      }
      for (const t of this.tasks) if (t.modelAsk?.status === 'thinking') delete t.modelAsk;
      if (this.plan.status === 'thinking') Object.assign(this.plan, { status: 'failed', error: 'Interrupted when the app restarted', activity: null, plannedIds: [] });
      if (!this.tasks.some(inProgress)) this.clearPlanNote();
    } catch {
      /* first run */
    }
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify({ tasks: this.tasks, plan: this.plan, autopilot: this.autopilot, nextId: this.nextId, suggestedKeys: this.suggestedKeys ?? [] }, null, 2));
  }

  /** What the page shows. */
  view() {
    return { tasks: this.tasks, plan: this.plan, autopilot: this.autopilot };
  }

  changed() {
    // Once every task on the list is done (none waiting or being built), Claude's plan of the order says nothing any more.
    if ((this.plan.status === 'done' || this.plan.status === 'failed') && !this.tasks.some(inProgress)) {
      this.clearPlanNote();
    }
    this.save();
    this.emit('tasks', this.view());
  }

  /** The project in `depPath` is ignored now (see RunDeps.ignore): tasks drop the choice made for it for them only. */
  dropRunDepChoice(depPath) {
    let changed = false;
    for (const t of this.tasks) {
      const choice = withoutDep(t.runDepChoice, depPath);
      if (choice === t.runDepChoice) continue;
      if (choice) t.runDepChoice = choice;
      else delete t.runDepChoice;
      changed = true;
    }
    if (changed) this.changed();
  }

  get(id) {
    const task = this.tasks.find((t) => t.id === String(id));
    if (!task) throw new Error('That task is not on the list any more');
    return task;
  }

  add({ prompt, base, title, issue, deps, runDepChoice = null, focus = null, useMap = true, attachments = null, sentFrom = null, model = null, draft = false, onBase = false, fromChat = false }) {
    prompt = String(prompt ?? '').trim();
    if (!prompt) throw new Error('Describe what the task should do');
    if (!base) throw new Error('Pick the branch the task starts from');
    const issues = issueFields(issue);
    const task = {
      id: String(this.nextId++),
      title: String(title ?? '').trim().slice(0, 120) || titleFor(prompt),
      prompt,
      base: String(base),
      // true: built right on `base` itself ("continues X"), committing there, not on a new branch made from it.
      onBase: onBase === true ? true : undefined,
      // Made for one or more GitHub issues of the project ({ number, url, title }, see issueFields): the issue list
      // shows it is being worked on, the job is told, and merging the work says "Fixes #N" so GitHub closes it.
      issue: issues.issue,
      ...(issues.alsoIssues ? { alsoIssues: issues.alsoIssues } : {}),
      // Which branch of each project this one uses the task works against (see server/deps.js); none: their main lines.
      deps: Array.isArray(deps) && deps.length ? deps : null,
      // Which branch of each other project installed in this project's environment Claude's commands use for this task
      // only ({ [path]: branch | null }, see server/runDeps.js); none: what the branch it starts from has chosen.
      runDepChoice: runDepChoice && Object.keys(runDepChoice).length ? runDepChoice : undefined,
      // Started from Code Space ("New task here"): the component it is about, { id, kind, name, path } (see cleanFocus).
      focus: focus ?? null,
      // true: the person unticked the Code Space summary, so Claude starts without the map digest.
      noMap: useMap === false ? true : undefined,
      // Files and pictures the person attached, for Claude to look at: [{ id, name, size, type }] (see attachments.js).
      attachments: Array.isArray(attachments) && attachments.length ? attachments : undefined,
      // Sent here from another project's task list (it was added there by mistake): that project's name.
      sentFrom: sentFrom ? String(sentFrom) : undefined,
      // The model and reasoning level Claude builds it with: { model, effort, by: 'person' | 'plan' | 'chat', why } (see
      // cleanTaskModel); none: what Settings has for "Building branches", until planning suggests one. 'chat': Claude
      // suggested it when adding the task from the chat (unknown values dropped); planning may still revise it.
      model: (model?.by === 'chat' ? cleanTaskModel(model, { by: 'chat', strict: false }) : cleanTaskModel(model)) ?? undefined,
      dependsOn: null,
      why: null,
      // 'draft': saved unfinished; nobody plans or builds it (autopilot included) until it is put on the list or picked.
      status: draft ? 'draft' : 'waiting',
      branch: null,
      note: null,
      createdAt: Date.now(),
      startedAt: null,
      endedAt: null,
    };
    this.tasks.push(task);
    // A task Claude in the chat added (`fromChat`) is treated like an accepted suggestion: while autopilot runs it stays
    // out of that run until the person switches it on on its card (see acceptSuggestion).
    if (fromChat && !draft && this.autopilot.on) {
      try { this.autopilot.only = switchedOnly(this.tasks, this.autopilot.only, task.id, false); } catch { /* something builds on it: stays in */ }
    }
    if (!this.autopilot.on && isDoneNote(this.autopilot.note)) this.autopilot.note = null; // not true any more
    this.changed();
    return task;
  }

  /**
   * Take task `id` off the list as a chat card's approval asks for, keeping what putBack() needs to bring it back exactly
   * as it was: only a task still waiting or a saved draft (see removeRefusal). Returns { task, undo }; `undo` is plain
   * data (it is kept in the chat, also across restarts).
   */
  removeKeeping(id, { forSending = false } = {}) {
    const task = this.get(id);
    // Sending to another project also takes a skipped task (see canSendTask), which a chat card can't remove.
    const why = forSending && canSendTask(task) ? null : removeRefusal(task);
    if (why) throw new Error(`Task ${task.id} can't be removed: ${why}.`);
    const key = task.mergeProposal;
    const undo = {
      task: structuredClone(task),
      index: this.tasks.indexOf(task),
      dependents: this.tasks.filter((t) => t.dependsOn === task.id).map((t) => t.id),
      only: Array.isArray(this.autopilot.only) ? this.autopilot.only.indexOf(task.id) : -1,
      // Claude's suggestion to combine it with others, which a removal drops (see dropMergeProposal).
      merge: key ? { merge: structuredClone((this.plan.merges ?? []).find((m) => m.key === key) ?? null), members: this.tasks.filter((t) => t.mergeProposal === key).map((t) => t.id) } : null,
    };
    this.remove(task.id);
    return { task, undo };
  }

  /**
   * Bring back a task taken off by removeKeeping (`undo`, what it returned): same number, same place in the list, same
   * description and linked issues, and the tasks that built on it build on it again (those that don't build on
   * something else meanwhile), and autopilot's picked list takes it back. Throws when it is on the list already.
   */
  putBack(undo) {
    if (!undo?.task?.id) throw new Error('There is nothing to put back');
    if (this.tasks.some((t) => t.id === undo.task.id)) throw new Error(`Task ${undo.task.id} is back on the list already`);
    const task = structuredClone(undo.task);
    delete task.mergeProposal;
    this.tasks.splice(Math.min(Math.max(Number(undo.index) || 0, 0), this.tasks.length), 0, task);
    for (const id of undo.dependents ?? []) {
      const t = this.tasks.find((x) => x.id === id);
      if (t && !t.dependsOn) t.dependsOn = task.id;
    }
    if (Array.isArray(this.autopilot.only) && undo.only >= 0 && !this.autopilot.only.includes(task.id)) {
      this.autopilot.only.splice(Math.min(undo.only, this.autopilot.only.length), 0, task.id);
    }
    const m = undo.merge;
    const members = (m?.members ?? []).map((id) => this.tasks.find((t) => t.id === id));
    if (m?.merge && members.every((t) => t && !t.mergeProposal) && !(this.plan.merges ?? []).some((x) => x.key === m.merge.key)) {
      for (const t of members) t.mergeProposal = m.merge.key;
      this.plan.merges = [...(this.plan.merges ?? []), structuredClone(m.merge)];
    }
    if (!this.autopilot.on && isDoneNote(this.autopilot.note)) this.autopilot.note = null; // not true any more
    this.changed();
    return task;
  }

  remove(id) {
    const task = this.get(id);
    if (task.status === 'building') throw new Error('Claude is working on this task. Wait for it to finish first.');
    this.dropMergeProposal(task);
    this.tasks = this.tasks.filter((t) => t !== task);
    this.keepFollowUps([task]);
    for (const t of this.tasks) if (t.dependsOn === task.id) t.dependsOn = null;
    if (Array.isArray(this.autopilot.only)) this.autopilot.only = this.autopilot.only.filter((i) => i !== task.id);
    this.changed();
    return task;
  }

  /**
   * What sending task `id` to another project takes along: its title, description and attached files. Throws when
   * it can't be sent (see canSendTask). The task stays here until the other project has it (then remove() it).
   */
  parcel(id) {
    const task = this.get(id);
    if (task.status === 'building') throw new Error('Claude is working on this task. Wait for it to finish first.');
    if (!canSendTask(task)) throw new Error('Claude has already started on this task, so it can\'t be sent to another project. Put a new task there instead.');
    return { title: task.title, prompt: task.prompt, attachments: task.attachments ?? [] };
  }

  /**
   * Tasks Claude suggested while working on another one (`suggestions`: [{ title, prompt, model? }], see suggestedTasks
   * in jobs.js), put on the list as suggestions starting from `base`: they wait for the person to accept them
   * (acceptSuggestion) or remove them, and are never built or planned before that. `key` (the job's id) makes this
   * safe to call again for the same job; a suggestion with the title of a task already on the list is left out.
   * `from`: the branch Claude was working on; `task`: the id of the task that job built, if any. Returns the tasks added.
   * A suggestion's `model` ({ model, effort }) is kept as Claude's suggestion exactly like one from the chat's task
   * block (by: 'chat', see suggestedModel), so planning revises it once it is ruled out (see ruledOutSuggestion).
   * A `followUp` suggestion needs that job's own work: it depends on `task` (dependsOn, keeping `base`, so baseFor
   * starts it from that task's branch, the gathering branch or the main line as the work moves on), or, with no task
   * behind the job, starts as a new branch from `from`. `suggestedBy.followUp` marks it either way.
   */
  addSuggestions({ key, from, base, task: taskId = null, suggestions = [] }) {
    if (!base || !Array.isArray(suggestions) || !suggestions.length) return [];
    this.suggestedKeys ??= [];
    if (key != null && this.suggestedKeys.includes(String(key))) return [];
    const same = (x) => String(x ?? '').trim().toLowerCase();
    const earlier = taskId != null ? this.tasks.find((t) => t.id === String(taskId)) : null;
    const added = [];
    for (const s of suggestions) {
      const prompt = String(s?.prompt ?? '').trim();
      if (!prompt) continue;
      const title = String(s.title ?? '').trim().slice(0, 120) || titleFor(prompt);
      if (this.tasks.some((t) => same(t.title) === same(title))) continue;
      const model = this.suggestedModel(s.model);
      // Builds on the job's own work: after its task (see baseFor), or from its branch when no task is behind it.
      const after = s.followUp && earlier ? earlier.id : null;
      const start = s.followUp && !after && from ? String(from) : String(base);
      const task = {
        id: String(this.nextId++),
        title,
        prompt,
        base: start,
        issue: null,
        deps: null,
        focus: null,
        suggestedBy: { branch: from ? String(from) : null, at: Date.now(), ...(s.followUp && (after || from) ? { followUp: true } : {}) },
        dependsOn: after,
        why: null,
        status: 'suggested',
        branch: null,
        note: null,
        createdAt: Date.now(),
        startedAt: null,
        endedAt: null,
        ...(model ? { model } : {}),
      };
      this.tasks.push(task);
      added.push(task);
    }
    if (key != null) this.suggestedKeys = [...this.suggestedKeys, String(key)].slice(-500);
    if (added.length) this.changed();
    else if (key != null) this.save();
    return added;
  }

  /**
   * The model and reasoning level Claude named for a task it suggested while working (`raw`: { model, effort }, see
   * suggestedTasks in jobs.js), as the task keeps it: Claude's suggestion, marked like one from the chat's task block
   * ({ model, effort, by: 'chat' }, so hasOwnModel is true and the task window shows it as Claude's pick). Only while
   * Settings lets Claude choose a model for each task; a model it may not use right now (not ticked, or its usage
   * limit used up) is dropped, keeping the level. Null when nothing is left.
   */
  suggestedModel(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const pm = this.planModels();
    if (!pm.suggest) return null;
    const model = typeof raw.model === 'string' && mayPlanModel(raw.model, pm) ? raw.model : '';
    return cleanTaskModel({ model, effort: raw.effort }, { by: 'chat', strict: false });
  }

  /**
   * The person accepted a task Claude suggested, or put a saved draft on the list: it joins the waiting tasks (at the end of the queue), so it can be
   * built, planned and picked up by autopilot like any other. Exception: when autopilot is running, an accepted
   * Claude suggestion (not a draft) is switched off for that run (see switchedOnly), so an "every task" run turns into
   * a picked run of the others; in a picked run it is simply not added. The person can switch it on on its card.
   */
  acceptSuggestion(id) {
    const task = this.get(id);
    if (task.status !== 'suggested' && task.status !== 'draft') throw new Error('This task is not a suggestion or a draft any more');
    const wasSuggestion = task.status === 'suggested';
    task.status = 'waiting';
    task.acceptedAt = Date.now();
    // While autopilot runs, a task Claude suggested stays out of the run (the person can switch it on on its card);
    // a saved draft is the person's own and keeps the run's default.
    if (wasSuggestion && this.autopilot.on) {
      try { this.autopilot.only = switchedOnly(this.tasks, this.autopilot.only, task.id, false); } catch { /* something builds on it: stays in */ }
    }
    // At the end of the waiting tasks, after any older suggestions still left in the list.
    this.tasks = [...this.tasks.filter((t) => t !== task), task];
    if (!this.autopilot.on && isDoneNote(this.autopilot.note)) this.autopilot.note = null; // not true any more
    this.changed();
    return task;
  }

  /** Drop every finished task from the list (their branches stay). */
  clearFinished() {
    const before = this.tasks.length;
    const gone = this.tasks.filter((t) => t.status === 'done');
    this.tasks = this.tasks.filter((t) => t.status !== 'done');
    this.keepFollowUps(gone);
    if (this.tasks.length !== before) this.changed();
  }

  /**
   * Finished tasks `gone` were taken off the list: a follow-up Claude suggested to one of them that hasn't started yet
   * starts from that task's branch from now on (as a new branch from it; baseFor still moves it to the main line once
   * that branch is merged), instead of losing the work it builds on. Other tasks' links to them are left to the caller.
   */
  keepFollowUps(gone) {
    for (const dep of gone) {
      if (dep.status !== 'done' || !dep.branch) continue;
      for (const t of this.tasks) {
        if (t.dependsOn !== dep.id || !t.suggestedBy?.followUp || !['suggested', 'waiting', 'draft'].includes(t.status) || t.resumeFrom) continue;
        Object.assign(t, { base: dep.branch, dependsOn: null });
      }
    }
  }

  /** Forget the plan's summary (or why planning failed). The tasks keep the order Claude gave them. */
  clearPlanNote() {
    Object.assign(this.plan, { status: 'idle', summary: null, error: null });
  }

  /**
   * Autopilot switched off (done, stopped by the person, or on its own): its plan's note no longer applies, so clear it
   * like the "×" does (the caller saves). A plan still being made is left alone.
   */
  dropPlanNote() {
    if (this.plan.status !== 'thinking') this.clearPlanNote();
  }

  /** The "×" on the plan's summary: hide it. */
  dismissPlan() {
    if (this.plan.status === 'thinking') return;
    this.clearPlanNote();
    this.changed();
  }

  /**
   * Put a failed or skipped task back in the queue (it gets a fresh branch when it starts again, or, continuing a
   * branch (onBase), runs on that branch again, on top of what is there now). `prompt`: a new
   * description, e.g. made clearer after Claude skipped it as too vague. `carryOn` ("Put back to continue"): a
   * failed task with its own branch waits to carry on from the work there instead (resumeFrom, as after the usage
   * limit), when its turn comes or autopilot gets to it.
   */
  retry(id, { prompt, carryOn = false } = {}) {
    const task = this.get(id);
    if (carryOn) {
      if (task.status !== 'failed' || !task.branch) throw new Error('Only a task that didn\'t finish, with its branch, can be put back to continue');
      if (task.onBase) throw new Error(`This task continues ${task.branch}: put it back in the list to run it there again`);
      Object.assign(task, {
        status: 'waiting', continuing: false, resumeFrom: task.branch, resumeWhy: 'unfinished', branch: null, startedAt: null, endedAt: null, gathered: null, gatherTried: false,
        note: 'Put back to continue. It carries on from where it stopped when autopilot gets to it (or continue it from its branch now).',
      });
      delete task.waitsTurn;
      this.changed();
      return task;
    }
    if (task.status !== 'failed' && task.status !== 'skipped') throw new Error('Only a task that didn\'t finish or was skipped can be tried again');
    prompt = String(prompt ?? '').trim();
    if (prompt && prompt !== task.prompt) Object.assign(task, { prompt, title: titleFor(prompt) });
    Object.assign(task, { status: 'waiting', skipReason: null, belongsIn: null, note: null, branch: null, startedAt: null, endedAt: null, gatherInto: null, gathered: null, gatherTried: false, continuing: false, continuedFrom: null, resumeFrom: null, resumeWhy: null, attempt: null });
    delete task.waitsTurn; // (a task continuing a branch keeps doing so: onBase stays)
    this.changed();
    return task;
  }

  /**
   * Change a waiting task Claude hasn't started on yet: its description (`prompt`), its `title` and/or the branch it
   * starts from (`base`). A new description without a title gets a title made from it. A task whose description or
   * branch changed is planned in again (autopilot replans before starting it, like a new task).
   * `issues`: the GitHub issues it is linked to from now on (a list, see issueFields; [] for none); left out, they stay.
   * `onBase`: true to build it right on `base` itself, false for a new branch from it; left out, it stays.
   * `attachments`: the files attached to it from now on (records already checked with cleanAttachments; [] for none);
   * left out, they stay. Changed files are part of the request, so the task is planned in again.
   */
  edit(id, { prompt, base, title, issues, onBase, attachments } = {}) {
    const task = this.get(id);
    if (task.status !== 'waiting' && task.status !== 'suggested' && task.status !== 'draft') throw new Error('Only a task that is still waiting can be changed');
    // Stopped by the usage limit and waiting to carry on: Claude has already started on it.
    if (task.resumeFrom) throw new Error('Claude has already started on this task, so it can\'t be changed');
    let changed = false;
    if (prompt != null) {
      prompt = String(prompt).trim();
      if (!prompt) throw new Error('Describe what the task should do');
      if (prompt !== task.prompt) {
        Object.assign(task, { prompt, title: titleFor(prompt) });
        changed = true;
      }
    }
    // A follow-up Claude suggested starts on top of its earlier task's work until the person picks where it starts.
    if (task.dependsOn && task.suggestedBy?.followUp && ((base != null && String(base)) || typeof onBase === 'boolean')) {
      task.dependsOn = null;
      changed = true;
    }
    if (base != null && String(base) && String(base) !== task.base) {
      task.base = String(base);
      changed = true;
    }
    if (typeof onBase === 'boolean' && onBase !== !!task.onBase) {
      if (onBase) task.onBase = true;
      else delete task.onBase;
      changed = true;
    }
    if (Array.isArray(attachments)) {
      const ids = (list) => (list ?? []).map((a) => a.id).join(',');
      if (ids(attachments) !== ids(task.attachments)) {
        if (attachments.length) task.attachments = attachments;
        else delete task.attachments;
        changed = true;
      }
    }
    if (changed) {
      // It was waiting for its old branch to be free, or was refused there: that no longer holds.
      delete task.waitsTurn;
      if (task.note && task.status === 'waiting') task.note = null;
    }
    let relabelled = false;
    const named = String(title ?? '').trim().slice(0, 120);
    if (named && named !== task.title) {
      task.title = named;
      relabelled = true;
    }
    if (issues !== undefined) {
      const linked = issueFields(issues ?? []);
      const numbers = (t) => taskIssues(t).map((i) => i.number).join(',');
      if (numbers(linked) !== numbers(task)) {
        task.issue = linked.issue;
        if (linked.alsoIssues) task.alsoIssues = linked.alsoIssues;
        else delete task.alsoIssues;
        relabelled = true;
      }
    }
    if (!changed) {
      // Only the title or the linked issues changed: nothing for the plan to look at again.
      if (relabelled) this.changed();
      return task;
    }
    // Claude's reason for its place in the list (and any suggestion to combine it) was about the old description.
    task.why = null;
    delete task.touches; // planned again before autopilot starts it; until then it runs alone
    this.dropMergeProposal(task);
    this.plan.plannedIds = (this.plan.plannedIds ?? []).filter((x) => x !== task.id);
    this.changed();
    return task;
  }

  /**
   * The person chose the model and reasoning level for task `id` (`choice`: { model, effort }, '' for what Settings
   * has); planning leaves it alone from now on. Not while Claude is building it, nor once it is done: the next time
   * Claude works on it (building, carrying on, answering a question, or put back in the list) uses it.
   * `choice` null forgets it, so the task uses Settings again and planning may suggest one.
   */
  setModel(id, choice) {
    const task = this.get(id);
    if (task.status === 'building') throw new Error('Claude is working on this task. The model can be changed once it stops.');
    if (task.status === 'done') throw new Error('This task is done already');
    const model = choice == null ? null : cleanTaskModel(choice);
    if (model) task.model = model;
    else delete task.model;
    delete task.modelAsk;
    this.changed();
    return task;
  }

  /**
   * Asks Claude for task `id`'s model ("Plan and build", see planAndStart): forget any earlier choice and ask Claude straight away for a model and
   * reasoning level, with the same rules and choices as planning (modelRules), in a quick, cheap run without tools on
   * a small model (SUGGEST_MODEL). The task shows how it goes in `modelAsk`: { status: 'thinking' } while Claude
   * answers; { status: 'failed', error, detail } when it couldn't (the task keeps Settings); { status: 'kept', why }
   * when Claude thinks Settings' model is right. With "Let Claude choose a model for each task" off in Settings it only
   * goes back to Settings. `buildDefault`: Settings' "Building branches". `thenBuild`: asked by "Plan and build"
   * (see planAndStart), which also waits for a question already being asked. Throws at once when the task's model
   * can't be changed; otherwise returns a promise that resolves (never rejects) once Claude has answered.
   */
  suggestModel(id, { buildDefault = null, thenBuild = false } = {}) {
    const task = this.get(id);
    if (task.status === 'building') throw new Error('Claude is working on this task. The model can be changed once it stops.');
    if (task.status === 'done') throw new Error('This task is done already');
    this.asks ??= new Map();
    if (task.modelAsk?.status === 'thinking') {
      // Already asking: wait for that answer (noting that the task is built once it comes, for "Plan and build").
      if (!thenBuild) return Promise.resolve(task);
      if (!task.modelAsk.thenBuild) {
        task.modelAsk.thenBuild = true;
        this.changed();
      }
      return this.asks.get(task.id) ?? Promise.resolve(task);
    }
    delete task.model;
    delete task.modelAsk;
    const pm = this.planModels();
    if (!pm.suggest) {
      this.changed();
      return Promise.resolve(task);
    }
    // thenBuild: "Plan and build", so the page can say Claude builds it once the model is picked.
    const asking = { status: 'thinking', at: Date.now(), ...(thenBuild ? { thenBuild: true } : {}) };
    task.modelAsk = asking;
    this.changed();
    const answered = this.askForModel(task, asking, { buildDefault, pm }).finally(() => {
      if (this.asks.get(task.id) === answered) this.asks.delete(task.id);
    });
    this.asks.set(task.id, answered);
    return answered;
  }

  /**
   * "Plan and build" on a waiting task `id`, for building one task by hand without ✦ Plan tasks or autopilot: Claude
   * first picks the model and reasoning level the task needs (see suggestModel: a quick, cheap run), then the task
   * starts on it (see start; `startOpts` are start's). When Claude can't pick one, the task is built with the Settings
   * model and keeps the note saying why. A task that already has a model of its own (the person's pick, or Claude's
   * suggestion from planning or the chat) is built straight away with it, as "Build it now", and so is every task with
   * "Let Claude choose a model for each task" off in Settings. A task stopped by the usage limit carries on with
   * "Continue this task" instead. Returns the started task (or the one autopilot started meanwhile).
   * Keep in step with canPlanAndBuild in web/src/taskActions.js.
   */
  async planAndStart(id, { buildDefault = null, ...startOpts } = {}) {
    const task = this.get(id);
    if (task.status !== 'waiting') throw new Error('This task has already been started');
    if (task.resumeFrom) throw new Error('Claude has already started on this task. Continue it instead, with the model it had.');
    // Claude is asked only while the task has no model yet (one being asked already has none: that answer is awaited).
    if (this.planModels().suggest && !hasOwnModel(task)) await this.suggestModel(id, { buildDefault, thenBuild: true });
    // Meanwhile it may have been removed (get throws) or started, by autopilot or "Build it now".
    const now = this.get(id);
    if (now.status !== 'waiting') return now;
    return this.start(id, startOpts);
  }

  /** The Claude run behind suggestModel, and putting its answer on the task. */
  async askForModel(task, asking, { buildDefault, pm }) {
    let outcome;
    try {
      const reply = await this.askModel(modelSuggestPrompt({ task, buildDefault, planModels: pm, modelStats: this.modelStats() }));
      const { model, why } = parseModelSuggestion(reply, pm);
      outcome = model ? { model } : { ask: { status: 'kept', ...(why ? { why } : {}) } };
    } catch (err) {
      const detail = String(err?.message ?? err).replace(/\s+/g, ' ').trim().slice(0, 300);
      outcome = { ask: { status: 'failed', error: 'Claude could not suggest a model just now, so the task keeps the Settings model.', ...(detail ? { detail } : {}) } };
    }
    // Meanwhile the task may have been removed, started or finished, or the person picked a model (which forgets
    // this question): then Claude's answer no longer applies.
    const now = this.tasks.find((t) => t.id === task.id);
    if (!now || now.modelAsk !== asking) return now ?? null;
    delete now.modelAsk;
    if (now.status !== 'building' && now.status !== 'done') {
      // `asked`: suggested on its own, not while planning.
      if (outcome.model && !now.model) now.model = { ...outcome.model, asked: true };
      if (outcome.ask) now.modelAsk = outcome.ask;
    }
    this.changed();
    return now;
  }

  /**
   * Put the waiting tasks in the order of `ids` (others keep their place in front). Ids not mentioned keep their
   * relative order after the ones that are. Tasks stopped by the usage limit (carriesOn) always stay at the front of
   * the waiting tasks, so neither a plan nor moving tasks by hand puts them behind others.
   */
  reorder(ids) {
    const want = ids.map(String);
    const waiting = this.tasks.filter((t) => t.status === 'waiting');
    const rank = (t) => (want.includes(t.id) ? want.indexOf(t.id) : want.length + waiting.indexOf(t));
    const sorted = [...waiting].sort((a, b) => rank(a) - rank(b));
    const ordered = [...sorted.filter(carriesOn), ...sorted.filter((t) => !carriesOn(t))];
    this.tasks = [...this.tasks.filter((t) => t.status !== 'waiting'), ...ordered];
    // A task can only wait for one that comes before it (or that has started already).
    const pos = new Map(this.tasks.map((t, i) => [t.id, i]));
    for (const t of this.tasks) {
      if (t.dependsOn && !(pos.get(t.dependsOn) < pos.get(t.id))) t.dependsOn = null;
    }
    this.changed();
  }

  /** Move one waiting task up (-1) or down (+1) in the queue (never past a task stopped by the usage limit, see reorder). */
  move(id, delta) {
    const waiting = this.tasks.filter((t) => t.status === 'waiting').map((t) => t.id);
    const i = waiting.indexOf(String(id));
    if (i < 0) throw new Error('Only waiting tasks can be moved');
    const j = Math.max(0, Math.min(waiting.length - 1, i + delta));
    if (i === j) return;
    [waiting[i], waiting[j]] = [waiting[j], waiting[i]];
    this.reorder(waiting);
  }

  /**
   * Change autopilot's settings. `gather`: put the finished work together on one branch; `gatherFrom`: the branch
   * to make it from (null or '' for the default branch). Choosing another branch to gather on starts a new
   * gathering branch the next time autopilot needs one. `resumeAfterLimit`: carry on by itself once Claude's usage
   * limit resets (switching it off while paused stops autopilot right away). `only` (with `on: true`): the ids of
   * the tasks to build; left out or null, autopilot builds every task, also ones added later.
   */
  setAutopilot({ on, maxParallel, gather, gatherFrom, resumeAfterLimit, only }) {
    const a = this.autopilot;
    if (resumeAfterLimit !== undefined) {
      a.resumeAfterLimit = !!resumeAfterLimit;
      if (!a.resumeAfterLimit && a.on && a.pausedUntil && on === undefined) {
        this.stopForLimit(a.pausedUntil);
        return;
      }
    }
    if (on && Array.isArray(only)) {
      const known = new Set(this.tasks.map((t) => t.id));
      const picked = [...new Set(only.map(String))].filter((id) => known.has(id));
      if (!picked.length) throw new Error('Pick at least one task for autopilot');
      // A draft the person picked by hand for autopilot goes on the list (at the end of the queue) first.
      for (const id of picked) {
        const t = this.get(id);
        if (t.status === 'draft') this.acceptSuggestion(id);
      }
      a.only = picked;
    } else if (on !== undefined) {
      a.only = null;
    }
    const wasOn = a.on;
    if (on !== undefined) a.on = !!on;
    if (wasOn && !a.on) this.dropPlanNote();
    if (on !== undefined) a.leftover = null; // switched on or off by hand
    if (on) a.since = Date.now(); // when this run started: its closing note only counts tasks that failed since
    if (maxParallel !== undefined) a.maxParallel = Math.max(1, Math.min(MAX_PARALLEL, Number(maxParallel) || 1));
    if (gather !== undefined) a.gather = !!gather;
    if (gatherFrom !== undefined) a.gatherFrom = gatherFrom ? String(gatherFrom) : null;
    if (on !== undefined) a.signedOut = null;
    if (on !== undefined) a.pausedUntil = null; // switched on or off by hand: no longer waiting for the limit
    if (on) a.note = null;
    else if (on === false && (a.note?.startsWith(PAUSED) || a.note?.startsWith(ASKING) || a.note?.startsWith(BRANCH_WAIT))) a.note = null;
    this.changed();
  }

  /**
   * "Stop autopilot and its tasks": switch autopilot off (with the other `settings`, as setAutopilot) and mark the
   * tasks being built (stopWithAutopilot), so that when their stopped work ends they go back to the queue to carry on
   * from their branches (see jobEnded) instead of counting as failed. Returns the branches whose jobs to stop.
   */
  stopAutopilotWithTasks(settings = {}) {
    const building = this.tasks.filter((t) => t.status === 'building' && t.branch);
    for (const t of building) t.stopWithAutopilot = true;
    this.setAutopilot({ ...settings, on: false, only: undefined });
    return building.map((t) => t.branch);
  }

  /**
   * "Stop Claude and autopilot" on one branch (the branch panel's "Stop both"): as stopAutopilotWithTasks, but only
   * the task being built on `branch` is marked to go back to the queue and carry on from there; any other tasks
   * autopilot builds finish as usual. Returns that task, if there is one.
   */
  stopAutopilotWithTask(branch) {
    const task = this.tasks.find((t) => t.status === 'building' && t.branch === branch) ?? null;
    if (task) task.stopWithAutopilot = true;
    if (this.autopilot.on) this.setAutopilot({ on: false });
    else if (task) this.changed();
    return task;
  }

  /**
   * While autopilot runs, switch the waiting task `id` on or off for it ("Autopilot: on / off" on its card), without
   * stopping it (see switchedOnly). Tasks added later keep today's default: in for an "every task" run, out for a
   * picked one. When nothing is left for it, the next tick stops autopilot as when its picked tasks are done.
   */
  setAutopilotTask(id, on) {
    const a = this.autopilot;
    if (!a.on) throw new Error('Autopilot is not on');
    const task = this.get(String(id));
    if (task.status !== 'waiting') throw new Error('Only a waiting task can be switched on or off for autopilot');
    const only = switchedOnly(this.tasks, a.only, task.id, !!on);
    if (only === a.only) return false;
    a.only = only;
    this.changed();
    return true;
  }

  /**
   * The person hid autopilot's note (the × on it): clear it, so it stays gone after a reload and in other windows.
   * Only while autopilot is off; its notes while on (paused, waiting for an answer) go away by themselves.
   */
  hideNote() {
    const a = this.autopilot;
    if (a.on || !a.note) return false;
    a.note = null;
    this.changed();
    return true;
  }

  /**
   * Autopilot's "done" note points at the gathering branch; once that branch is merged into the main line (by the app,
   * a GitHub PR or git outside it) or gone, the person has dealt with the round and the note goes. `branches`: the
   * local branch names; `vsDefault`: each one's comparison with the main line (status 'merged'). "Stopped: …" and other
   * notes stay. With no gathering branch (each task on its own branch) the note names none, so it is left to the ×
   * (hideNote): telling which branches belong to the round reliably isn't possible. Returns whether it was cleared.
   */
  clearMergedDoneNote(branches, vsDefault) {
    const a = this.autopilot;
    if (a.on || !isDoneNote(a.note) || !a.gatherBranch || !a.note.includes(` ${a.gatherBranch}`)) return false;
    const exists = branches.includes(a.gatherBranch);
    if (exists && vsDefault?.[a.gatherBranch]?.status !== 'merged') return false;
    a.note = null;
    this.changed();
    return true;
  }

  /** Whether autopilot, switched on now for every task, would have a task it can start (see startable). */
  hasWorkForAutopilot() {
    return startable(this.tasks, 1, null).length > 0;
  }

  /**
   * Switch autopilot on by itself, for every task and with its usual choices, because Claude allowance would otherwise
   * go unused before it starts over (`leftover`: what to say why, see leftover.js). Returns false, changing nothing,
   * when autopilot is on already or has no task it could start.
   */
  startForLeftover(leftover) {
    if (this.autopilot.on || !this.hasWorkForAutopilot()) return false;
    this.setAutopilot({ on: true });
    this.autopilot.leftover = { ...leftover, at: leftover?.at ?? Date.now() };
    this.changed();
    return true;
  }

  /** Pause autopilot until `until` (Claude's usage limit resets then). A later time wins over an earlier one. */
  pause(until) {
    const a = this.autopilot;
    a.pausedUntil = Math.max(a.pausedUntil ?? 0, until);
    a.note = `${PAUSED} Claude has reached its usage limit. Autopilot carries on by itself when it resets, at ${new Date(a.pausedUntil).toLocaleString()}.`;
    this.changed();
  }

  /**
   * Claude's usage limit is used up and autopilot shouldn't carry on by itself (resumeAfterLimit is off): switch it
   * off, saying when the limit resets. Tasks it was working on wait in the queue to carry on from where they stopped.
   */
  stopForLimit(until) {
    const a = this.autopilot;
    this.dropPlanNote();
    const at = until ? ` It resets at ${new Date(until).toLocaleString()}.` : '';
    Object.assign(a, {
      on: false,
      pausedUntil: null,
      leftover: null,
      note: `Stopped: Claude has reached its usage limit.${at} Start autopilot again to carry on, starting with the task it was working on.`,
    });
    this.changed();
    this.emit('autopilotStopped', { reason: 'limit' });
  }

  /**
   * The task waiting to carry on from the unfinished work on `branch` after Claude's usage limit stopped it there
   * (resumeFrom), or null.
   */
  waitingOn(branch) {
    return this.tasks.find((t) => t.status === 'waiting' && t.resumeFrom && t.resumeFrom === branch) ?? null;
  }

  /**
   * The task autopilot itself carries on on `branch` (it is on, and the task waiting there is one it builds), or
   * null. While there is one, autopilot is the only way to carry on there: "Continue this task" on the branch does
   * what "Carry on now" does instead of starting Claude separately, so the task is never built twice.
   * The page has a copy (autopilotHolds in web/src/taskActions.js).
   */
  heldByAutopilot(branch) {
    if (!this.autopilot.on) return null;
    const task = this.waitingOn(branch);
    if (!task) return null;
    const scope = this.scope();
    return !scope || scope.has(task.id) ? task : null;
  }

  /**
   * "Carry on now" for the task autopilot holds on `branch` (see heldByAutopilot), e.g. from "Continue this task" on
   * the branch: ends the pause for the usage limit, so autopilot's next tick carries the task on there. `model`
   * (picked with "Continue with another model…") becomes the task's own, as with continued(). Returns the task, or
   * null when autopilot doesn't hold one there.
   */
  carryOnHeld(branch, { model } = {}) {
    const task = this.heldByAutopilot(branch);
    if (!task) return null;
    if (model) task.model = cleanTaskModel(model);
    if (!this.resume()) this.changed();
    return task;
  }

  /**
   * Claude's usage limit stopped work while autopilot is on (said by Claude, before its run has even ended): pause at
   * once until `resetsAt` (or a while, when it isn't known), so autopilot starts nothing more on the used-up account
   * meanwhile. The task itself goes back to the queue when its work ends (see jobEnded). Returns whether it paused.
   */
  limitReached(resetsAt) {
    if (!this.autopilot.on) return false;
    this.pause(resetsAt && resetsAt > Date.now() ? resetsAt : Date.now() + LIMIT_FALLBACK_MS);
    return true;
  }

  /**
   * The Claude account the project uses (`account`: { id, name }) isn't signed in while autopilot is on: wait, starting
   * nothing, until it is signed in again (accountSignedIn) or the project uses another one (accountChanged). Returns
   * whether it paused.
   */
  accountSignedOut(account) {
    const a = this.autopilot;
    if (!a.on || a.signedOut) return false;
    a.signedOut = { id: account?.id ?? 'default', name: account?.name ?? null };
    a.note = `${PAUSED} Claude is signed out${account?.name ? ` of the account ${account.name}` : ''}. Autopilot carries on by itself once you sign in again.`;
    this.changed();
    return true;
  }

  /** The account is signed in (again): autopilot no longer waits for that. Returns whether it did. */
  accountSignedIn() {
    const a = this.autopilot;
    if (!a.signedOut) return false;
    a.signedOut = null;
    if (a.pausedUntil) this.pause(a.pausedUntil); // (still out of usage: its note says so again)
    else if (a.note?.startsWith(PAUSED)) a.note = null;
    this.changed();
    return true;
  }

  /**
   * The project now uses another Claude account: a pause for the old account's usage limit no longer holds, so
   * autopilot carries on right away. The tasks the limit stopped go first: the next tick carries them on before it
   * plans or starts anything else (see tick, startable and reorder). Returns whether it was paused.
   */
  accountChanged() {
    return this.resume();
  }

  /** Carry on after a pause for the usage limit or a sign-in (when that is over, or the person asks to). */
  resume() {
    const a = this.autopilot;
    if (!a.pausedUntil && !a.signedOut) return false;
    a.pausedUntil = null;
    a.signedOut = null;
    if (a.note?.startsWith(PAUSED)) a.note = null;
    this.changed();
    return true;
  }

  /** The gathering branch tasks go into right now: { branch, from }, or null when autopilot isn't gathering. */
  gathering() {
    const a = this.autopilot;
    return a.on && a.gather && a.gatherBranch ? { branch: a.gatherBranch, from: a.gatherBase } : null;
  }

  /** Tasks still on their way into `branch` (being built, or being fitted in). */
  inFlightFor(branch) {
    return this.tasks.filter((t) => t.gatherInto === branch && (t.status === 'building' || t.status === 'question' || (t.status === 'done' && (!t.gathered || t.gathered === 'catching-up'))));
  }

  /**
   * Make sure autopilot has a gathering branch to put its work on (when gathering is on). Reuses the current one
   * while it exists and has work that isn't in the branch it was made from yet; with `fresh` (autopilot was just
   * switched on), a gathering branch whose work is all in already (e.g. its PR was accepted) is replaced by a new
   * one, so the new work starts from the newest version. Returns the branch name, or null when not gathering.
   */
  async ensureGatherBranch({ defaultBranch, fresh = false }) {
    const a = this.autopilot;
    if (!a.gather || !this.repo) return null;
    const from = a.gatherFrom || defaultBranch;
    if (!from || !(await this.repo.branchExists(from))) {
      throw new Error(`The branch '${from}' to gather the work on isn't there any more`);
    }
    if (a.gatherBranch && a.gatherBase === from && (await this.repo.branchExists(a.gatherBranch))) {
      const allIn = await this.repo.isAncestor(`refs/heads/${a.gatherBranch}`, `refs/heads/${from}`);
      if (!(fresh && allIn && this.inFlightFor(a.gatherBranch).length === 0)) return a.gatherBranch;
    }
    const taken = new Set((await this.repo.branches()).map((b) => b.name));
    const name = gatherBranchName(taken);
    await this.repo.run(['branch', name, `refs/heads/${from}`]);
    Object.assign(a, { gatherBranch: name, gatherBase: from });
    this.changed();
    return name;
  }

  /**
   * Where a task's work starts from, and which gathering branch it goes into afterwards: { base, gatherInto, movedFrom }.
   * Without gathering: the branch of the task it builds on (once that is done), else the branch it was added with.
   * While gathering, a task that would start from the branch the gathering branch was made from starts from the
   * gathering branch instead (so it already has the earlier tasks' work), and so does a task whose earlier task has
   * been added to it, and a task from a branch whose work is all in that branch already (e.g. a branch that has
   * been merged into main since the task was added). A task from a branch with work of its own stays on it.
   * Without gathering, a task whose starting branch is all in the main line (`defaultBranch`) already, e.g. the
   * earlier task's branch was accepted into main meanwhile, starts from the main line: it has that work and newer.
   * `movedFrom` names the branch it would have started from when it was moved for that reason (else null).
   */
  async baseFor(task, { defaultBranch = null } = {}) {
    const g = this.gathering();
    const dep = task.dependsOn && this.tasks.find((t) => t.id === task.dependsOn);
    let base = task.base;
    if (dep?.status === 'done' && dep.branch) {
      if (g && dep.gatherInto === g.branch) {
        return { base: dep.gathered === 'merged' ? g.branch : dep.branch, gatherInto: g.branch, movedFrom: null };
      }
      base = dep.branch;
    }
    if (g) {
      if (base === g.from) return { base: g.branch, gatherInto: g.branch, movedFrom: null };
      if (base !== g.branch && (await this.containedIn(base, g.from))) return { base: g.branch, gatherInto: g.branch, movedFrom: base };
      return { base, gatherInto: null, movedFrom: null };
    }
    if (defaultBranch && base !== defaultBranch && (await this.containedIn(base, defaultBranch))) {
      return { base: defaultBranch, gatherInto: null, movedFrom: base };
    }
    return { base, gatherInto: null, movedFrom: null };
  }

  /**
   * Is all of branch `branch`'s work in branch `into` already, also when it went in as one combined step? (False when
   * either isn't there or can't be told.)
   */
  async containedIn(branch, into) {
    if (!this.repo || !branch || !into) return false;
    try {
      if (!(await this.repo.branchExists(branch)) || !(await this.repo.branchExists(into))) return false;
      // (A branch that went in as one combined step counts too, see squash.js.)
      return this.repo.landedIn ? await this.repo.landedIn(branch, `refs/heads/${into}`) : await this.repo.isAncestor(`refs/heads/${branch}`, `refs/heads/${into}`);
    } catch {
      return false;
    }
  }

  /** Record how adding a finished task's work to its gathering branch went. */
  setGathered(id, gathered, { note, tried } = {}) {
    const task = this.tasks.find((t) => t.id === String(id));
    if (!task) return null;
    task.gathered = gathered;
    if (note !== undefined) task.note = note;
    if (tried !== undefined) task.gatherTried = tried;
    this.changed();
    return task;
  }

  /** Finished tasks whose work should go into their gathering branch but hasn't yet (e.g. after a restart). */
  toGather() {
    return this.tasks.filter((t) => t.status === 'done' && t.gatherInto && t.branch && (!t.gathered || t.gathered === 'catching-up'));
  }

  /**
   * Start Claude on a waiting task. `startJob({ branch, base, prompt, deps })` makes the branch and starts Claude
   * (see Jobs.start); `taken` lists branch names already in use (or gives them). A task stopped by the usage limit carries on on
   * its own branch with `continueJob({ branch, reason: 'limit' })` (see Jobs.continueOn), which returns null when
   * that work can't be continued; then it starts a new branch from that work instead. If Claude is already working
   * on that branch (`isRunning(branch)`, e.g. the person carried it on there by hand), the task is simply taken as
   * being built there: never a second copy on a new branch. A model Claude suggested
   * whose own usage limit is used up now is swapped for the next best one first (see replaceUsedUp in models.js).
   * A task continuing a branch (onBase) is built right on it with `workOnJob({ branch, prompt, mainBranch, … })` (see
   * Jobs.workOn), after checking again (it may have waited in the queue; see startOnBase): it waits while the branch
   * is busy (`busyBranch(branch)` gives why, or null; the task is returned still waiting), falls back to a new branch
   * from the main line when the branch was merged meanwhile, and refuses (throws, with a note on the task) while
   * `branchDirty(branch)` says its folder has uncommitted changes.
   */
  async start(id, { startJob, continueJob = null, workOnJob = null, isRunning = null, taken, defaultBranch = null, busyBranch = null, branchDirty = null }) {
    const task = this.get(id);
    if (task.status !== 'waiting') throw new Error('This task has already been started');
    this.dropMergeProposal(task); // built on its own after all
    if (task.resumeFrom && isRunning?.(task.resumeFrom)) {
      // Claude carries on there already: that is this task's work, so it is being built there (same place to gather into).
      Object.assign(task, { status: 'building', branch: task.resumeFrom, resumeFrom: null, startedAt: Date.now(), endedAt: null, note: null, gathered: null, gatherTried: false });
      this.changed();
      return task;
    }
    // A model Claude suggested whose own usage limit is used up now: the next best one instead (never the person's).
    const swap = replaceUsedUp(task.model, this.planModels());
    if (swap) {
      if (swap.model || swap.effort) task.model = swap;
      else delete task.model;
    }
    task.status = 'building'; // claimed, so autopilot doesn't start it a second time meanwhile
    if (task.resumeFrom && continueJob) {
      let job;
      try {
        // Stopped with autopilot or put back to continue: Claude is told how its last attempt really ended (from
        // the job's own record, see Jobs.continueOn), not that it hit the usage limit.
        job = await continueJob({ branch: task.resumeFrom, reason: task.resumeWhy ? undefined : 'limit', model: task.model ?? null });
      } catch (err) {
        task.status = 'waiting';
        this.changed();
        throw err;
      }
      if (job) {
        // Same branch, same place to gather into, same starting point: only this attempt is new.
        Object.assign(task, { branch: task.resumeFrom, startedAt: Date.now(), endedAt: null, note: null, gathered: null, gatherTried: false, resumeFrom: null, attempt: job.attempt ?? null });
        this.changed();
        return task;
      }
    }
    if (task.onBase) {
      const started = await this.startOnBase(task, { workOnJob, defaultBranch, busyBranch, branchDirty });
      if (started) return started;
      // (null: its branch was merged meanwhile, so it is built on a new branch from the main line below.)
    }
    let base;
    let gatherInto;
    let movedFrom;
    let prompt = task.prompt;
    try {
      const main = typeof defaultBranch === 'function' ? await defaultBranch() : defaultBranch;
      ({ base, gatherInto, movedFrom } = await this.baseFor(task, { defaultBranch: main }));
      // Stopped by the usage limit last time: carry on from the work done so far, if there is any.
      const from = task.resumeFrom;
      if (from && (!this.repo || (await this.repo.branchExists(from))) && !(await this.containedIn(from, task.startedFrom))) {
        base = from;
        movedFrom = null;
        prompt = resumePrompt(task.prompt, from, task.resumeWhy);
      }
    } catch (err) {
      task.status = 'waiting';
      this.changed();
      throw err;
    }
    const takenNames = new Set(typeof taken === 'function' ? await taken() : taken);
    let branch;
    try {
      // Two tasks with similar titles can pick the same name at once: the second one tries the next free name.
      for (let attempt = 0; ; attempt++) {
        branch = branchNameFor('feature', task.title, takenNames);
        try {
          await startJob({ branch, base, prompt, ...this.jobExtras(task) });
          break;
        } catch (err) {
          if (!err?.branchTaken || attempt >= 20) throw err;
          takenNames.add(branch);
        }
      }
    } catch (err) {
      task.status = 'waiting';
      this.changed();
      throw err;
    }
    Object.assign(task, { branch, startedAt: Date.now(), endedAt: null, note: null, startedFrom: base, movedFrom: movedFrom ?? null, gatherInto, gathered: null, gatherTried: false, resumeFrom: null });
    this.changed();
    return task;
  }

  /**
   * Start task `task` (claimed already: status 'building') right on its own branch `task.base` (onBase), checking again
   * first, as it may have waited in the queue. Returns the task (building, or back to waiting with `waitsTurn` while
   * the branch is busy), or null when the branch was merged into the main line (or is the main line): the task then
   * becomes an ordinary one from the main line (`fellBack` says so) for start() to build on a new branch. Throws, with
   * the task back to waiting and a note, when the branch is gone or its folder has uncommitted changes.
   */
  async startOnBase(task, { workOnJob, defaultBranch, busyBranch, branchDirty }) {
    const branch = task.base;
    const refuse = (note) => {
      task.status = 'waiting';
      delete task.waitsTurn;
      if (note) task.note = note;
      this.changed();
      const err = new Error(note ?? 'Could not start this task');
      err.refused = true;
      return err;
    };
    let main;
    try {
      main = typeof defaultBranch === 'function' ? await defaultBranch() : defaultBranch;
    } catch (err) {
      refuse(null);
      throw err;
    }
    if (this.repo && !(await this.repo.branchExists(branch))) {
      throw refuse(`${branch} isn't there any more, so this task can't continue it. Edit the task to pick another branch.`);
    }
    if (main && (branch === main || (await this.containedIn(branch, main)))) {
      // Nothing left to continue there: an ordinary task from the main line, which has that work and newer.
      task.fellBack = { from: branch, to: main, why: branch === main ? 'main' : 'merged' };
      delete task.onBase;
      delete task.waitsTurn;
      task.base = main;
      return null;
    }
    // Something else works on the branch: wait for it, never stack a second Claude on the same branch.
    const other = taskBusyOn(this.tasks, branch, task);
    const why = other
      ? `task #${other.id} ${other.status === 'question' ? 'is waiting for your answer there' : 'is being built there'}`
      : busyBranch?.(branch) ?? null;
    if (why) {
      task.status = 'waiting';
      task.waitsTurn = true;
      task.note = waitsTurnNote(branch, why);
      this.changed();
      return task;
    }
    const dirty = await branchDirty?.(branch);
    if (dirty) throw refuse(dirty);
    if (!workOnJob) throw refuse('Claude can\'t continue a branch from here.');
    const prompt = continuesPrompt(task.resumeFrom ? resumePrompt(task.prompt, branch, task.resumeWhy) : task.prompt, branch);
    try {
      await workOnJob({ branch, prompt, mainBranch: main ?? undefined, ...this.jobExtras(task) });
    } catch (err) {
      // (E.g. the branch is checked out in another folder, where Claude doesn't work: the note says so.)
      task.status = 'waiting';
      delete task.waitsTurn;
      task.note = `Couldn't start on ${branch}: ${err.message}`;
      this.changed();
      throw err;
    }
    delete task.waitsTurn;
    Object.assign(task, { branch, startedAt: Date.now(), endedAt: null, note: null, startedFrom: branch, movedFrom: null, gatherInto: null, gathered: null, gatherTried: false, resumeFrom: null, attempt: null });
    this.changed();
    return task;
  }

  /** What a task's job is started with besides its branch and prompt (its other projects, files, model, issues…). */
  jobExtras(task) {
    return { ...(task.deps ? { deps: task.deps } : {}), ...(task.runDepChoice ? { runDepChoice: task.runDepChoice } : {}), ...(task.focus ? { focus: task.focus } : {}), ...(task.noMap ? { useMap: false } : {}), ...(task.attachments?.length ? { attachments: task.attachments } : {}), ...(task.model ? { model: task.model } : {}), ...(taskIssues(task).length ? { issues: taskIssues(task) } : {}) };
  }

  /**
   * Tasks continuing a branch that the person asked to build while it was busy (waitsTurn) and whose branch is free
   * now (`busyBranch` as in start): they start without waiting for autopilot.
   */
  turnsDue(busyBranch = null) {
    return this.tasks.filter((t) => t.status === 'waiting' && t.onBase && t.waitsTurn && !t.mergeProposal && !taskBusyOn(this.tasks, t.base) && !busyBranch?.(t.base));
  }

  /**
   * The GitHub issue numbers that the work on `branch` resolves: from the task built on that branch, from the
   * tasks whose branches it was built on top of (their work is part of this branch too), and, for a gathering
   * branch, from every task added to it. Smallest number first.
   */
  issuesFor(branch) {
    const numbers = new Set();
    const seen = new Set();
    const follow = (start) => {
      let current = start;
      while (current && !seen.has(current)) {
        seen.add(current);
        // A gathering branch holds the work of every task added to it.
        for (const t of this.tasks) if (t.gatherInto === current && t.gathered === 'merged' && t.branch !== current) follow(t.branch);
        // (Tasks that continued the branch (onBase) put their work on it too.)
        const here = this.tasks.filter((t) => t.branch === current && t.status !== 'waiting');
        if (!here.length) break;
        for (const task of here) {
          if (task.issue?.number) numbers.add(task.issue.number);
          for (const i of task.alsoIssues ?? []) if (i?.number) numbers.add(i.number);
        }
        current = here.find((t) => t.startedFrom && t.startedFrom !== current)?.startedFrom ?? null;
      }
    };
    follow(branch);
    return [...numbers].sort((a, b) => a - b);
  }

  /**
   * The task last built on `branch` (started there, not waiting), or null. Several can share a branch when tasks
   * continued it (onBase): the newest one is the work there now.
   */
  taskOn(branch) {
    return this.tasks.findLast((t) => t.branch === branch && t.status !== 'waiting') ?? null;
  }

  /**
   * "Continue this task": Claude picks up the unfinished work on `from`, on `branch` (the same branch; older
   * versions used a new one). The task built on `from` follows the work: it shows as being continued (in progress, like any building task)
   * and becomes done, or didn't-finish again, when that job ends. Work that wasn't started from the
   * list (e.g. a branch made with "New branch") gets a task too, so it shows on the list as well.
   * `title`/`prompt`/`base` describe the task for that case. `model`: the model and reasoning level picked with
   * "Continue with another model…" (see cleanTaskModel), kept as the task's own choice, as if picked in its details,
   * so later continues and answers use it too. A task waiting to carry on from `from` after a usage limit (resumeFrom,
   * see jobEnded) is that task: it is taken over, keeping its id, title, model and the gathering branch it goes into,
   * so no second task is made and autopilot doesn't start it again. Returns the task.
   */
  continued({ from, branch = from, prompt, base, attempt, model }) {
    let task = this.waitingOn(from) ?? this.taskOn(from);
    if (task?.resumeFrom) task.resumeFrom = null;
    if (!task) {
      prompt = String(prompt ?? '').trim() || 'Task';
      task = {
        id: String(this.nextId++),
        title: titleFor(prompt),
        prompt,
        base: String(base ?? from),
        issue: null,
        dependsOn: null,
        why: null,
        createdAt: Date.now(),
      };
      this.tasks.push(task);
    }
    Object.assign(task, {
      status: 'building',
      continuing: true,
      continuedFrom: branch === from ? task.continuedFrom ?? null : from,
      branch,
      // On the same branch it still starts where it first did; on a new one, from the unfinished work.
      startedFrom: branch === from ? task.startedFrom ?? task.base : from,
      attempt: attempt ?? task.attempt ?? null,
      startedAt: Date.now(),
      endedAt: null,
      note: null,
      // Its work still goes into the gathering branch it was meant for (once it is done).
      gathered: null,
      gatherTried: false,
    });
    if (model) task.model = cleanTaskModel(model);
    this.changed();
    return task;
  }

  /**
   * "Start over from another branch": the unfinished work on `branch` was thrown away and Claude starts the same task
   * afresh on a branch of the same name made from `base`. The task built there (if there is one) is being built again,
   * now from `base` (also a task waiting to carry on there after a usage limit, as in continued()). Returns the task,
   * if there is one.
   */
  restarted({ branch, base }) {
    const task = this.waitingOn(branch) ?? this.taskOn(branch);
    if (!task) return null;
    Object.assign(task, {
      branch,
      resumeFrom: null,
      status: 'building',
      base: String(base),
      startedFrom: String(base),
      continuing: false,
      continuedFrom: null,
      attempt: null,
      question: null,
      skipReason: null,
      note: null,
      startedAt: Date.now(),
      endedAt: null,
      gathered: null,
      gatherTried: false,
    });
    this.changed();
    return task;
  }

  /**
   * The person answered the question Claude asked on `branch`, and Claude carries on there: its task (if there is
   * one) is being built again. Returns the task, if there is one.
   */
  answered(branch) {
    const task = this.tasks.find((t) => t.status === 'question' && t.branch === branch);
    if (!task) return null;
    Object.assign(task, { status: 'building', question: null, note: null, endedAt: null });
    this.changed();
    return task;
  }

  /**
   * Claude stopped working on `job.branch`: mark its task done, failed, skipped, or waiting for an answer to Claude's
   * question. Returns the task, if there is one.
   */
  jobEnded(job) {
    const task = this.tasks.find((t) => t.status === 'building' && t.branch === job.branch);
    if (!task) return null;
    // Stopped by "Stop autopilot and its tasks" (see stopAutopilotWithTasks): the mark is used up here, whatever happened.
    const withAutopilot = !!task.stopWithAutopilot;
    delete task.stopWithAutopilot;
    if (job.status === 'question') {
      Object.assign(task, { continuing: false, status: 'question', question: job.question ?? null, note: null, endedAt: Date.now(), gathered: null });
      this.changed();
      return task;
    }
    if (job.status === 'skipped') {
      // (A task continuing a branch leaves that branch as it was: see project.js, which removes only a branch the task made.)
      Object.assign(task, { continuing: false, status: 'skipped', endedAt: Date.now(), skipReason: job.skipReason ?? null, note: job.skipReason ?? null, gathered: null, belongsIn: job.belongsIn ?? null });
      this.changed();
      return task;
    }
    const ok = job.status === 'done';
    // Stopped together with autopilot (or the app restarted while it stopped): not the task's fault, so, as after the
    // usage limit, it goes back to the queue and carries on from its branch when autopilot is started again.
    if (withAutopilot && (job.status === 'stopped' || job.status === 'interrupted')) {
      Object.assign(task, {
        continuing: false, status: 'waiting', resumeFrom: task.branch, resumeWhy: 'stopped', branch: null, startedAt: null, endedAt: null, gathered: null, gatherTried: false,
        note: 'Stopped with autopilot. It carries on from where it stopped when autopilot is started again (or continue it from its branch).',
      });
      this.changed();
      return task;
    }
    // Its Claude account was signed out: like a usage limit, it waits in the queue and picks up from there.
    if (job.status === 'signedout') {
      Object.assign(task, {
        continuing: false, status: 'waiting', resumeFrom: task.branch, resumeWhy: 'signedout', branch: null, startedAt: null, endedAt: null, gathered: null, gatherTried: false,
        note: `Claude was signed out while working on this. It carries on from where it stopped ${this.autopilot.on ? 'once you sign in again' : 'when you continue it from its branch, or start autopilot, after signing in again'}.`,
      });
      if (!this.accountSignedOut(job.signedOut?.account)) this.changed();
      return task;
    }
    // Stopped by the usage limit: the job says so itself ('limit', see Jobs.finish); older records only in their summary.
    const limited = job.status === 'limit' || (!ok && job.status !== 'interrupted' && job.status !== 'stopped' && looksRateLimited(job.summary));
    if (limited && (this.autopilot.on || job.status === 'limit')) {
      // Not the task's fault, so it doesn't count as failed: it goes back to the queue (where it was), paused, and
      // picks up from here once Claude can work again (autopilot waits for the reset; see also accountChanged).
      Object.assign(task, {
        continuing: false,
        status: 'waiting',
        resumeFrom: task.branch,
        resumeWhy: null,
        branch: null,
        startedAt: null,
        endedAt: null,
        gathered: null,
        gatherTried: false,
        note: !this.autopilot.on
          ? 'Claude ran out of usage while working on this. Continue it from its branch, or start autopilot, and it carries on from where it stopped.'
          : this.autopilot.resumeAfterLimit === false
            ? 'Claude reached its usage limit while working on this. It carries on from where it stopped when autopilot is started again.'
            : 'Claude reached its usage limit while working on this. It carries on from where it stopped when autopilot does.',
      });
      if (!this.autopilot.on) {
        this.changed();
        return task;
      }
      const resets = job.usageLimit?.resetsAt ?? limitResetsAt(job.summary);
      if (this.autopilot.resumeAfterLimit === false) this.stopForLimit(resets);
      else this.pause(resets ?? Date.now() + LIMIT_FALLBACK_MS);
      return task;
    }
    Object.assign(task, {
      continuing: false,
      status: ok ? 'done' : 'failed',
      endedAt: Date.now(),
      note: ok ? null : limited ? 'Claude hit its usage limit before finishing' : job.status === 'stopped' ? 'You stopped this task' : job.status === 'interrupted' ? 'Interrupted when the app restarted' : job.unfinishedReason ? `Claude says this isn't finished: ${job.unfinishedReason}` : 'Claude didn\'t finish this task',
    });
    // Continued an existing branch: nothing is thrown away there, whatever happened.
    if (!ok && task.onBase) task.note = `${task.note.replace(/[.\s]+$/, '')}. The commits made so far stay on ${task.branch}.`;
    this.changed();
    return task;
  }

  /** After a restart: tasks whose Claude session no longer runs get the outcome from the jobs' records. */
  reconcile(jobs) {
    for (const t of this.tasks) {
      if (t.status !== 'building') continue;
      const job = jobs[t.branch];
      if (job?.status === 'running') continue;
      this.jobEnded(job ?? { branch: t.branch, status: 'interrupted' });
    }
  }

  /** The ids of the tasks autopilot works on (see autopilotScope), or null when it works on every task. */
  scope() {
    return autopilotScope(this.tasks, this.autopilot.only);
  }

  /**
   * Whether the waiting tasks should be planned before autopilot starts more of them: there are at least two, and
   * some have not been part of a plan yet (new since the last plan, or no plan made at all). When the person picked
   * tasks for autopilot, only the picked ones (and those they build on) count, and only they are planned (see
   * startPlan). With exactly one such task, it still needs Claude to pick its model first, when Settings lets Claude
   * choose models and the task has none of its own yet (once asked, it isn't asked again). Tasks stopped by the usage
   * limit (carriesOn) don't count: they carry on first and are never planned again.
   */
  needsPlan() {
    const scope = this.scope();
    const waiting = this.tasks.filter((t) => t.status === 'waiting' && !carriesOn(t) && (!scope || scope.has(t.id)));
    const planned = new Set(this.plan.plannedIds ?? []);
    // A task still on a model Claude suggested earlier but may no longer use gets a new suggestion.
    const pm = this.planModels();
    if (waiting.length >= 2) return waiting.some((t) => !planned.has(t.id) || ruledOutSuggestion(t.model, pm));
    if (!scope || waiting.length !== 1) return false;
    const [one] = waiting;
    return pm.suggest && one.modelAsk?.status !== 'thinking' && ((!planned.has(one.id) && !hasOwnModel(one)) || ruledOutSuggestion(one.model, pm));
  }

  /** The waiting tasks a plan made now would cover: all of them, or with autopilot on picked tasks, those in its scope. */
  planScope(scope) {
    return this.tasks.filter((t) => t.status === 'waiting' && !carriesOn(t) && (!scope || scope.has(t.id)));
  }

  /**
   * Autopilot: start as many waiting tasks as allowed. `isRunning(branch)` tells whether Claude still works on a
   * branch; `canStart()` throws (e.g. while the app waits to restart) to hold off; `startJob`/`continueJob`/`taken()` as in
   * start(). Turns autopilot off when the list is finished or stuck. Safe to call often.
   * `planContext()` (optional) gives startPlan()'s context: with it, autopilot first has Claude plan the order of
   * the waiting tasks, and plans again when new tasks have arrived since; it waits while a plan is being made. If
   * planning fails, it carries on in the list's current order. Tasks stopped by the usage limit that can carry on
   * now do so before any planning, so their work goes on at once when the limit resets or the account changes.
   * `workOnJob`, `busyBranch` and `branchDirty` (optional) as in start(), for tasks continuing a branch (onBase); one
   * waiting only because its branch is busy outside the task list keeps autopilot on, waiting for it.
   */
  async tick({ startJob, continueJob = null, workOnJob = null, isRunning = null, taken, canStart = () => {}, defaultBranch = null, planContext = null, busyBranch = null, branchDirty = null, log = console }) {
    if (this.ticking) {
      this.tickAgain = true;
      return this.ticking;
    }
    this.ticking = (async () => {
      do {
        this.tickAgain = false;
        if (!this.autopilot.on || this.autopilot.signedOut) return;
        if (this.autopilot.pausedUntil) {
          if (Date.now() < this.autopilot.pausedUntil) return; // waiting for Claude's usage limit to reset
          this.resume();
        }
        try {
          canStart();
        } catch {
          return; // try again on the next tick
        }
        if (this.plan.status === 'thinking') return; // ticked again once the plan is in (the 'planned' event)
        const only = this.autopilot.only;
        const scope = this.scope();
        const mine = (t) => !scope || scope.has(t.id);
        // Fitting a finished task in with the gathered work also keeps Claude busy, so it takes a place too.
        const busyNow = () => this.tasks.filter((t) => t.status === 'building' || t.gathered === 'catching-up').length;
        const gatherReady = async () => {
          if (!(this.autopilot.gather && this.repo && defaultBranch && startable(this.tasks, 1, only, { busyBranch }).length)) return true;
          try {
            await this.ensureGatherBranch({ defaultBranch: await defaultBranch() });
            return true;
          } catch (err) {
            Object.assign(this.autopilot, { on: false, leftover: null, note: `Stopped: ${err.message}.` });
            this.dropPlanNote();
            this.changed();
            this.emit('autopilotStopped', { reason: 'error' });
            return false;
          }
        };
        // Returns false when autopilot paused or switched off meanwhile (this tick then returns at the next round).
        const startAll = async (tasks) => {
          for (const task of tasks) {
            // Paused (or switched off) meanwhile, e.g. another task hit the usage limit while this one was starting:
            // start no more until it carries on (this tick returns at the top of the next round).
            if (!this.autopilot.on || this.autopilot.pausedUntil || this.autopilot.signedOut) {
              this.tickAgain = true;
              return false;
            }
            if (task.status !== 'waiting') continue; // started or carried on by hand meanwhile
            // Switched off for autopilot (or removed) while it was starting the tasks before this one.
            const inScope = this.scope();
            if (!this.tasks.includes(task) || (inScope && !inScope.has(task.id))) continue;
            try {
              // (`taken` itself, not awaited here: start() claims the task before its first wait, so a "Build it now"
              // meanwhile can't start it a second time.)
              await this.start(task.id, { startJob, continueJob, workOnJob, isRunning, taken, defaultBranch, busyBranch, branchDirty });
            } catch (err) {
              // Started by hand or removed meanwhile: not autopilot's failure to record.
              if (task.status !== 'waiting' || !this.tasks.includes(task)) continue;
              log.error(`branch-space: autopilot could not start "${task.title}": ${err.message}`);
              Object.assign(task, { status: 'failed', note: `Couldn't start: ${err.message}`, endedAt: Date.now() });
              this.changed();
              this.tickAgain = true;
            }
          }
          return true;
        };
        if (planContext && this.needsPlan()) {
          // Tasks the usage limit stopped carry on first, before Claude plans the rest (they aren't planned again).
          const held = startable(this.tasks, this.autopilot.maxParallel - busyNow(), only, { busyBranch }).filter(carriesOn);
          if (held.length) {
            if (!(await gatherReady())) return;
            if (!(await startAll(held))) continue;
          }
          // With picked tasks, only those (and what they build on) are planned; the rest of the list is left alone.
          try {
            await this.startPlan(await planContext(), { scope });
          } catch (err) {
            log.error(`branch-space: autopilot could not plan the order: ${err.message}`);
            Object.assign(this.plan, { status: 'failed', error: err.message, activity: null, endedAt: Date.now(), plannedIds: this.planScope(scope).map((t) => t.id) });
            this.changed();
          }
          if (this.plan.status === 'thinking') return;
          // One picked task: Claude picks its model (a quick run, see startPlan); it starts once that answer is in.
          const picking = !scope ? [] : this.planScope(scope).filter((t) => t.modelAsk?.status === 'thinking' && this.asks?.has(t.id));
          if (picking.length) {
            await Promise.all(picking.map((t) => this.asks.get(t.id)));
            this.tickAgain = true;
            continue;
          }
        }
        if (!(await gatherReady())) return;
        const building = busyNow();
        const next = startable(this.tasks, this.autopilot.maxParallel - building, only, { busyBranch });
        await startAll(next);
        // Tasks continuing a branch that something outside the task list keeps busy (Claude, a chat, a command): wait.
        const branchWaits = this.tasks.filter((t) => t.status === 'waiting' && mine(t) && t.onBase && !taskBusyOn(this.tasks, t.base) && busyBranch?.(t.base));
        // Only the tasks autopilot was given count: a question or suggestion about another task doesn't hold it up.
        const asking = this.tasks.filter((t) => t.status === 'question' && mine(t));
        const merges = (this.plan.merges ?? []).filter((m) => m.ids.some((id) => !scope || scope.has(id))).length;
        if (!next.length && building === 0 && (asking.length || merges)) {
          // Nothing else to do until the person answers: stay on, so the rest carries on afterwards.
          const note = asking.length
            ? `${ASKING} Claude has ${asking.length === 1 ? 'a question about a task' : `questions about ${asking.length} tasks`}. Autopilot carries on once you answer.`
            : `${ASKING} Claude suggests combining some tasks. Autopilot carries on once you say whether to combine them.`;
          if (this.autopilot.note !== note) {
            this.autopilot.note = note;
            this.changed();
          }
        } else if (!next.length && building === 0 && branchWaits.length) {
          const [first] = branchWaits;
          const note = `${BRANCH_WAIT} task #${first.id} continues ${first.base}, which is busy (${busyBranch(first.base)}). Autopilot starts it once that is done.`;
          if (this.autopilot.note !== note) {
            this.autopilot.note = note;
            this.changed();
          }
        } else if ((this.autopilot.note?.startsWith(ASKING) || this.autopilot.note?.startsWith(BRANCH_WAIT)) && (next.length || building)) {
          this.autopilot.note = null;
          this.changed();
        }
        if (!next.length && building === 0 && !asking.length && !merges && !branchWaits.length) {
          const waiting = this.tasks.filter((t) => t.status === 'waiting' && mine(t));
          const skipped = this.tasks.filter((t) => t.status === 'skipped' && mine(t)).length;
          const skippedNote = skipped ? ` Claude skipped ${skipped === 1 ? 'one task' : `${skipped} tasks`}; the list says why.` : '';
          const count = (n) => (n === 1 ? 'one task' : `${n} tasks`);
          // Tasks of this run that didn't finish, and finished work that couldn't be added to the gathering branch: the
          // note mustn't say all of it is there.
          const since = this.autopilot.since ?? 0;
          const failed = this.tasks.filter((t) => t.status === 'failed' && mine(t) && (t.endedAt ?? 0) >= since).length;
          const failedNote = failed ? ` Claude didn't finish ${count(failed)}; the list says why.` : '';
          const gb = this.autopilot.gatherBranch;
          const clashed = gb ? this.tasks.filter((t) => t.gatherInto === gb && t.gathered === 'clash').length : 0;
          const clashNote = clashed ? `, except ${count(clashed)} that couldn't be added to it (the list says why)` : '';
          const done = scope ? CHOSEN_DONE : ALL_DONE;
          this.autopilot.on = false;
          this.dropPlanNote();
          this.autopilot.only = null;
          this.autopilot.leftover = null;
          this.autopilot.note = waiting.length
            ? `Stopped: ${waiting.length === 1 ? 'the task left builds' : 'the tasks left build'} on a task that didn't finish.`
            : this.autopilot.gather && this.autopilot.gatherBranch
              ? `${done} The finished work is together on ${gb}${clashNote}.${failedNote}${skippedNote}`
              : `${done}${failedNote}${skippedNote}`;
          this.changed();
          // Told once (Settings → Notifications), why it stopped: done, or stuck behind a task that didn't finish.
          this.emit('autopilotStopped', { reason: waiting.length ? 'stuck' : scope ? 'chosen-done' : 'done' });
        }
      } while (this.tickAgain);
    })().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  /**
   * Ask Claude for a good order for the waiting tasks. `context`: { defaultBranch, branches, running }.
   * Resolves once Claude has started; listen for 'tasks' events. With just one waiting task there is nothing to put
   * in order, so it only has Claude pick that task's model (see suggestModel: the quick, cheap run, no building after);
   * `context.buildDefault` is Settings' "Building branches". Keep in step with canPlanOneTask in web/src/taskActions.js.
   * Tasks stopped by the usage limit (carriesOn) are left out: Claude is only told they are in progress and go first.
   * `scope` (autopilot on picked tasks, see autopilotScope; null for the whole list, as "✦ Plan tasks" does): only
   * the waiting tasks in it are planned, put in order, offered for combining and given models, and only they go
   * into `plannedIds`; the others are only named to Claude as not part of this run. With one task in scope, Claude
   * only picks its model when Settings lets it and the task has none of its own; otherwise nothing happens (no error),
   * and autopilot simply starts the task.
   */
  async startPlan(context, { scope = null } = {}) {
    if (this.plan.status === 'thinking') return this.plan;
    if (this.planStarting) {
      // Another plan is being started right now: that one covers these tasks.
      await this.planStarting.catch(() => {});
      return this.plan;
    }
    const waiting = this.planScope(scope);
    const held = this.tasks.filter((t) => carriesOn(t) && (!scope || scope.has(t.id)));
    const others = scope ? this.tasks.filter((t) => t.status === 'waiting' && !scope.has(t.id)) : [];
    if (scope && waiting.length === 1) {
      const [one] = waiting;
      const pm = this.planModels();
      this.plan.plannedIds = [one.id];
      if (pm.suggest && (!hasOwnModel(one) || ruledOutSuggestion(one.model, pm))) this.suggestModel(one.id, { buildDefault: context.buildDefault ?? null });
      else this.changed();
      return this.plan;
    }
    if (waiting.length === 1) {
      const [only] = waiting;
      if (!this.planModels().suggest) throw new Error("With one task, planning only picks its model. Turn on 'Let Claude choose a model for each task' in Settings to use it.");
      if (hasOwnModel(only)) throw new Error('This task already has a model, so there is nothing for Claude to pick.');
      this.suggestModel(only.id, { buildDefault: context.buildDefault ?? null });
      return this.plan;
    }
    if (waiting.length < 2) throw new Error('Add a waiting task for Claude to plan');
    const ids = waiting.map((t) => t.id);
    // A new plan looks at its tasks afresh: earlier suggestions to combine any of them no longer stand (with picked
    // tasks, suggestions among the other tasks do).
    this.clearMerges(scope ? ids : null);
    // Settings' model choices for planning, read once for this plan. A model Claude suggested earlier that it may no
    // longer use goes back to Settings now, so it is never kept even if this plan fails.
    const planModels = this.planModels();
    for (const t of waiting) if (ruledOutSuggestion(t.model, planModels)) delete t.model;

    const worktree = path.join(this.dataDir, 'worktrees', `plan-${Date.now()}`);
    // Until the plan shows as 'thinking' below, a second request (autopilot and "✦ Plan tasks" at the same moment)
    // waits for this one instead of starting a second Claude.
    const setup = (async () => {
      const sha = await this.repo.resolve(context.defaultBranch);
      await this.repo.run(['worktree', 'add', '--detach', '--force', worktree, sha]);
    })();
    this.planStarting = setup;
    try {
      await setup;
    } finally {
      this.planStarting = null;
    }
    // `picked`: how many tasks this plan covers when autopilot works on picked tasks only (null: the whole list).
    Object.assign(this.plan, { status: 'thinking', activity: 'Starting Claude…', error: null, startedAt: Date.now(), plannedIds: ids, picked: scope ? ids.length : null });
    this.changed();

    // A task after one already started or finished starts on top of that work (see keepsEarlier), whatever the plan says.
    const told = waiting.map((t) => {
      if (!keepsEarlier(t, this.tasks)) return t;
      const dep = this.tasks.find((d) => d.id === t.dependsOn);
      return { ...t, buildsOn: dep.branch ? `the branch of task "${dep.title}" (${dep.branch})` : `task "${dep.title}"` };
    });
    const prompt = planPrompt({ ...context, planModels, tasks: told, held, others, maxParallel: this.autopilot.maxParallel, modelStats: this.modelStats() });
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--allowedTools', READ_TOOLS, '--disallowedTools', BLOCKED_TOOLS];
    let child;
    try {
      child = spawnClaude(args, { cwd: worktree, input: prompt, bin: this.bin, use: 'plan', project: this.repo?.path ?? null });
    } catch (err) {
      await this.cleanup(worktree);
      Object.assign(this.plan, { status: 'failed', error: err.message, activity: null, endedAt: Date.now() });
      this.changed();
      this.emit('planned');
      return this.plan;
    }

    let result = null;
    let isError = false;
    let stderr = '';
    let startError = null;
    let lastPush = 0;
    const activity = (text) => {
      this.plan.activity = text;
      const now = Date.now();
      if (now - lastPush > 250) {
        lastPush = now;
        this.emit('tasks', this.view());
      }
    };
    eachLine(child.stdout, (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === 'assistant') {
        for (const part of ev.message?.content ?? []) {
          if (part.type === 'tool_use') activity(plainToolActivity(part));
          else if (part.type === 'text' && part.text.trim() && !/^[[{`]/.test(part.text.trim())) activity(part.text.trim().slice(0, 200));
        }
      } else if (ev.type === 'result') {
        result = ev.result ?? '';
        isError = !!ev.is_error;
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    child.on('error', (err) => {
      startError = err;
    });
    child.on('close', async (code) => {
      await this.cleanup(worktree);
      try {
        if (startError) throw new Error(claudeStartError(startError));
        if (result == null || isError || code !== 0) {
          throw new Error((isError && result) || stderr.trim() || `Claude stopped unexpectedly (exit code ${code})`);
        }
        this.applyPlan(parsePlan(result, ids, planModels), { planModels, ids: scope ? ids : null });
        Object.assign(this.plan, { status: 'done', error: null });
      } catch (err) {
        Object.assign(this.plan, { status: 'failed', error: err.message });
      }
      Object.assign(this.plan, { activity: null, endedAt: Date.now() });
      this.changed();
      this.emit('planned');
    });
    return this.plan;
  }

  /**
   * Re-arrange the queue as planned. Tasks added or started while Claude was thinking are left as they are. With
   * suggesting models switched off in Settings (`planModels`, see cleanPlanModels), no task's model is changed.
   * `ids` (a plan of autopilot's picked tasks, see startPlan): the tasks the plan covered; any other task the plan
   * names is ignored (its place, reasons, model and suggestions to combine it), and other suggestions to combine
   * tasks stay as they were.
   */
  applyPlan({ summary, order, merges = [] }, options = {}) {
    const pm = cleanPlanModels(options.planModels ?? this.planModels());
    const covered = Array.isArray(options.ids) ? new Set(options.ids.map(String)) : null;
    const still = new Set(this.tasks.filter((t) => t.status === 'waiting' && (!covered || covered.has(t.id))).map((t) => t.id));
    for (const step of order) {
      const task = this.tasks.find((t) => t.id === step.id);
      if (!task || !still.has(task.id)) continue;
      task.why = step.why || null;
      // A task after one already started or finished (an earlier plan's "after", or a follow-up Claude suggested) keeps
      // it: the plan can only name waiting tasks.
      const keeps = keepsEarlier(task, this.tasks);
      if (!keeps) task.dependsOn = step.after && this.tasks.some((t) => t.id === step.after) ? step.after : null;
      // The files it will probably change, so autopilot never runs it next to a task changing the same ones.
      if (step.touches?.length) task.touches = step.touches;
      else delete task.touches;
      // Claude's suggested model, never over the person's own choice; a new plan replaces an older suggestion (from
      // planning, "Plan and build" or the chat alike).
      if (pm.suggest && task.model?.by !== 'person') {
        // A model Claude may not use is dropped (keeping a suggested reasoning level), whatever reached here.
        const model = step.model && !mayPlanModel(step.model.model, pm) ? { ...step.model, model: '' } : step.model;
        if (model && (model.model || model.effort)) task.model = model;
        else delete task.model;
        // An earlier "Plan and build" note is replaced by this plan's suggestion (one still being asked stays).
        if (task.modelAsk && task.modelAsk.status !== 'thinking') delete task.modelAsk;
      }
    }
    this.plan.summary = summary || null;
    this.reorder(order.map((s) => s.id).filter((id) => still.has(id)));
    this.clearMerges(covered ? [...covered] : null);
    for (const m of merges) {
      // A suggestion naming a task outside the plan is about more than the plan covered: left out as a whole.
      if (covered && m.ids.some((id) => !covered.has(String(id)))) continue;
      const members = this.tasks.filter((t) => m.ids.includes(t.id) && still.has(t.id) && t.status === 'waiting');
      // Only tasks that start from the same place can become one task.
      // (…and are built the same way: on a new branch from it, or right on it.)
      if (members.length < 2 || members.some((t) => t.base !== members[0].base || !!t.onBase !== !!members[0].onBase)) continue;
      const key = `m${Date.now().toString(36)}-${this.plan.merges.length + 1}`;
      for (const t of members) t.mergeProposal = key;
      this.plan.merges.push({ key, ids: members.map((t) => t.id), title: m.title, prompt: m.prompt, why: m.why || null });
    }
    this.save();
  }

  /**
   * Forget every suggestion to combine tasks (the tasks stay as they are), or with `ids`, only the ones that name
   * any of those tasks.
   */
  clearMerges(ids = null) {
    const hit = ids ? new Set(ids.map(String)) : null;
    const gone = (this.plan.merges ?? []).filter((m) => !hit || m.ids.some((id) => hit.has(id))).map((m) => m.key);
    for (const t of this.tasks) if (t.mergeProposal && (!hit || gone.includes(t.mergeProposal))) delete t.mergeProposal;
    this.plan.merges = (this.plan.merges ?? []).filter((m) => !gone.includes(m.key));
  }

  /** A task was removed, changed or started: Claude's suggestion to combine it with others no longer stands. */
  dropMergeProposal(task) {
    const key = task.mergeProposal;
    if (!key) return;
    for (const t of this.tasks) if (t.mergeProposal === key) delete t.mergeProposal;
    this.plan.merges = (this.plan.merges ?? []).filter((m) => m.key !== key);
  }

  /**
   * The person agreed to Claude's suggestion `key`: its tasks become one task, in the place of the first of them,
   * with Claude's combined description. Tasks that built on any of them build on the combined task.
   */
  acceptMerge(key) {
    const merge = (this.plan.merges ?? []).find((m) => m.key === String(key));
    if (!merge) throw new Error('That suggestion is not there any more');
    const members = this.tasks.filter((t) => merge.ids.includes(t.id)); // in list order
    if (members.length !== merge.ids.length || members.some((t) => t.status !== 'waiting')) {
      for (const t of this.tasks) if (t.mergeProposal === merge.key) delete t.mergeProposal;
      this.plan.merges = this.plan.merges.filter((m) => m.key !== merge.key);
      this.changed();
      throw new Error('Some of these tasks have started or been removed since, so they can\'t be combined any more');
    }
    const [keep, ...rest] = members; // the combined task takes the first one's place
    const gone = new Set(rest.map((t) => t.id));
    const issues = issueFields(members.flatMap(taskIssues));
    const otherDep = members.map((t) => t.dependsOn).find((d) => d && !gone.has(d) && d !== keep.id) ?? null;
    const files = allAttachments(...members.map((t) => t.attachments ?? []));
    Object.assign(keep, {
      title: merge.title || titleFor(merge.prompt),
      prompt: merge.prompt,
      why: merge.why || keep.why,
      issue: issues.issue,
      alsoIssues: issues.alsoIssues,
      deps: keep.deps ?? rest.find((t) => t.deps)?.deps ?? null,
      attachments: files.length ? files : undefined,
      mergedFrom: members.flatMap((t) => t.mergedFrom ?? [t.title]),
      dependsOn: otherDep,
      // It changes what all of them would have; if one has no list, it may change anything, so it runs alone.
      touches: members.every((t) => t.touches?.length) ? [...new Set(members.flatMap((t) => t.touches))] : undefined,
      // A model the person chose for one of them goes along (the first one's); Claude's suggestion was for one part.
      model: members.find((t) => t.model?.by === 'person')?.model ?? undefined,
    });
    delete keep.mergeProposal;
    // Picked for autopilot: the combined task is picked when any of the tasks it combines was.
    const only = this.autopilot.only;
    if (Array.isArray(only)) {
      const picked = members.some((t) => only.includes(t.id));
      this.autopilot.only = [...only.filter((id) => !gone.has(id) && id !== keep.id), ...(picked ? [keep.id] : [])];
    }
    this.tasks = this.tasks.filter((t) => !gone.has(t.id));
    for (const t of this.tasks) if (t.dependsOn && gone.has(t.dependsOn)) t.dependsOn = keep.id;
    this.plan.merges = this.plan.merges.filter((m) => m.key !== merge.key);
    this.plan.plannedIds = (this.plan.plannedIds ?? []).filter((id) => !gone.has(id));
    this.reorder([]); // keeps the order; a task can only build on one that comes before it
    return keep;
  }

  /** The person said no to Claude's suggestion `key`: the tasks stay separate and can be built. */
  declineMerge(key) {
    const merge = (this.plan.merges ?? []).find((m) => m.key === String(key));
    if (!merge) return;
    for (const t of this.tasks) if (t.mergeProposal === merge.key) delete t.mergeProposal;
    this.plan.merges = this.plan.merges.filter((m) => m.key !== merge.key);
    this.changed();
  }

  async cleanup(worktree) {
    await this.repo.run(['worktree', 'remove', '--force', worktree], { allowFail: true });
    fs.rmSync(worktree, { recursive: true, force: true });
  }
}
