import { PROJECT_FILE_RULES } from './projectRules.js';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { NOTE_KEY, notesBetween, withNotes } from './releaseNotes.js';
import { spawnClaude, eachLine, plainToolActivity, chosenModel, accountFor, accountById, NO_TIMER_TOOLS, claudeStartError, plainClaudeError, FALLBACK_IDENTITY } from './claude.js';
import { carryToAccount } from './carryConversation.js';
import { canContinue, continuePrompt, resumeMessage, originalTask, attemptRecord, attemptNumber, earlierTask, limitedModel } from './continue.js';
import { openCopies, reopenCopies, closeCopies, copiesPrompt, importRoots, dropUnused, withLinks, namesOwnFolder, markMadeFor } from './deps.js';
import { runDepsPrompt, withoutDep } from './runDeps.js';
import { withDepEnv } from './runDepAdapters.js';
import { codeSpacePrompt, commandFolder, readCodeSpaceUpkeep, stampFingerprints, startingPointPrompt, staleAfterJob, staleNudgeMessage } from './codespace.js';
import { questionRules, questionFrom, questionPictures, talkText, answerPrompt, answerMessage, LET_CLAUDE_DECIDE } from './question.js';
import { attachmentsDir, attachmentsPrompt } from './attachments.js';
import { evidencePrompt, storeDir as evidenceStore, storedFiles } from './evidence.js';
import { doneCriteria } from './reviewView.js';
import { keepOutputs, outputsDir, outputsPrompt } from './outputs.js';
import { bringAlong, broughtPrompt, linkedBringAlong, readBringAlong, releaseBroughtAlong } from './bringAlong.js';
import { StepLog, LiveTail, LIVE_EVENT, STEP_EVENT, stepsFromLog, prepareRunFolder, runFolderPrompt } from './console.js';
import { BuildTimer, mergeTimes, hasTime } from './buildTime.js';
import { planPrompt, readPlanIfChanged, restorePlan } from './plan.js';
import { effectiveEnv, envFolders, envPrefixes, envPrompt, envProcess, overlayPython, withoutEnvFolder } from './projectEnv.js';
import { nodePrompt, withoutNodeModules } from './nodeInstall.js';
import { projectTools } from './toolchains.js';
import { overlaysApply } from './branchEnvs.js';
import { varsFor, varsNote, withVars } from './projectVars.js';
import { hideSecretsEnv, makeHider, secretsToHide, pickShell, HIDE_NAMES, HIDE_SHELL, HIDE_PREFIX } from './hideOutput.js';
import { ownImports, importEnv, importNote } from './ownImports.js';
import { pathsNote } from './pathDeps.js';
import { mainPaths, mainPathsNote } from './mainPaths.js';
import { usageLimitOf, limitResetsAt } from './usageLimit.js';
import { signedOutOf } from './signedOut.js';
import { BackgroundWaits, tooManyWaits, waitsFlag, waitsWarning, manyTasks, manyTasksInfo } from './backgroundWaits.js';
import { appendLog } from './appLog.js';
import { homeFrom, isTestCopy } from './home.js';
import { HAND_OVER_RULES, HAND_OVER_TIMEOUT_MS, MAX_HAND_OVERS, RUN_AFTER_MARK, handOverMessage, endedText, runAfterCommand, runCommand, took } from './handOver.js';
import { jobSettings } from './jobHook.js';
import { withoutInternalEnv } from './internalEnv.js';
import { accountEnv } from './accounts.js';
import { killTree } from './processTree.js';
import { branchSlug, oldBranchSlug } from './branchFolder.js';
import { MODELS, EFFORTS, cleanPlanModels } from './models.js';
import { modelRules } from './tasks.js';

export { RUN_AFTER_MARK, MAX_HAND_OVERS, HAND_OVER_RULES };

/** The tools Claude may use when it works by itself (building a branch, or making files: see deliverables.js). */
export const ALLOWED_TOOLS = process.env.CLAUDE_ALLOWED_TOOLS || 'Bash,Read,Edit,Write,Glob,Grep,TodoWrite';
/**
 * How long Claude may stay open after its turn ended with a result, with no background command it started still
 * running (or the last one ended without waking it), before it is ended and the job marked unfinished (see
 * Jobs.noteIdle). Normally it ends by itself at once, or a command ending wakes it within seconds.
 */
export const IDLE_AFTER_RESULT_MS = 3 * 60_000;
// The `branch-space` command (for `branch-space map confirm`): this copy of it, put first on Claude's PATH.
const BIN_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'branch-space.js');

export const SKIP_MARK = 'SKIPPED:';
export const UNFINISHED_MARK = 'UNFINISHED:';
export const ELSEWHERE_MARK = 'OTHER-PROJECT:';
export const SUGGEST_MARK = 'SUGGESTED-TASK:';
/** Starts a SUGGESTED-TASK line's text when the suggestion builds on the job's own work (see suggestedTasks). */
export const FOLLOW_UP_MARK = '[follow-up]';
/** At most this many task suggestions are taken from one job's final message. */
export const MAX_SUGGESTIONS = 3;

/**
 * While working on a task Claude may notice other things worth doing (a bug elsewhere, a fix, an improvement), even
 * ones not linked to its task. It names them in its final message (see suggestedTasks()); they go on the task list
 * as Claude's suggestions, which wait for the person to accept them before anyone builds them (see Tasks.addSuggestions).
 */
export const SUGGESTION_RULES = [
  '',
  'While working you may notice other things worth doing in this project that are not part of this task: a bug, a fix,',
  'an improvement, even in parts the task does not touch. Do not build them here. Instead, suggest each one as a task',
  `on a line of its own in your final message: \`${SUGGEST_MARK} <short title> | <what to do and why, in one to three`,
  'plain-language sentences>`. Suggest at most three, only ones you think are really worth it, and none at all when',
  'nothing stood out. They wait on the person\'s task list until the person accepts them. Put these lines before your',
  `summary's last line (a SKIPPED, UNFINISHED, QUESTION or ${RUN_AFTER_MARK.replace(':', '')} line, if you write one, must still be the last).`,
  'A suggested task starts from the main line by default, without the work on this branch. Only when it really needs',
  `this task's changes (it extends, fixes or builds on what you made here), mark it as a follow-up by starting its text with`,
  `\`${FOLLOW_UP_MARK}\` (\`${SUGGEST_MARK} ${FOLLOW_UP_MARK} <short title> | ...\`): it then starts on top of this task's work, or from`,
  'the main line once that work is merged there. Leave the mark out for anything that does not need this work, such as',
  'a bug you noticed elsewhere. The person can change where any suggestion starts on its card, so never advise merging',
  'this branch into the main line just so a suggested task can build on it.',
];

/** Whether Settings lets Claude choose a model for each task (`models`: { planModels }, see suggestionRules). */
const suggestsModels = (models) => !!models && cleanPlanModels(models.planModels).suggest;

/**
 * The suggestion rules a plain task's Claude gets (SUGGESTION_RULES). While Settings lets Claude choose a model for
 * each task (`models`: { planModels, buildDefault }, the same as the chat's, see taskModelHowTo in chat.js), it may
 * also say which model and reasoning level should build each suggestion, in an optional middle part of the line
 * (read by suggestedTasks), with the same rules and choices as planning (modelRules in tasks.js). Lines of text.
 */
export function suggestionRules(models = null) {
  if (!suggestsModels(models)) return SUGGESTION_RULES;
  const pm = cleanPlanModels(models.planModels);
  return [
    ...SUGGESTION_RULES,
    'You have just been in the code, so you may also say which Claude model and reasoning level should build a',
    `suggested task, in an optional middle part of its line: \`${SUGGEST_MARK} <short title> | <model id>, <reasoning level> | <what to do and why>\``,
    `(for example \`${SUGGEST_MARK} Fix the login typo | sonnet, low | ...\`). Either half may be left out (\`| sonnet |\` or \`| low |\`).`,
    'It is optional: leave the middle part out (keeping the two-part line) when you have no clear view of what the',
    'task needs, for example when you did not look at the code it touches. The rules:',
    ...modelRules(pm, models.buildDefault ?? null).map((l) => l.trim()
      .replace(/^Use "" to keep/, 'Leave the middle part out to keep')
      .replace(/use "" for the model/, 'leave the model out')),
  ];
}

/** The ids SUGGESTED-TASK lines may name in their middle part (see modelPart): every model and reasoning level. */
const SUGGEST_MODEL_IDS = new Set(MODELS.map((m) => m.id).filter(Boolean));
const SUGGEST_EFFORT_IDS = new Set(EFFORTS.map((e) => e.id).filter(Boolean));

/**
 * The model and reasoning level in the middle part of a SUGGESTED-TASK line ("sonnet, low", "opus", "high
 * reasoning"): { model, effort } with '' where it names none, or null when the text doesn't look like one (then it
 * is part of the description). It looks like one only when it is one or two short comma-separated words and at least
 * one is a known model id or reasoning level; an unknown word next to a known one is dropped.
 */
function modelPart(text) {
  const items = String(text).toLowerCase().split(',').map((s) => s.replace(/\breasoning\b/, '').replace(/[.\s]+$/, '').trim());
  if (!items.length || items.length > 2 || items.some((w) => !/^[a-z0-9][a-z0-9.\-]{0,30}$/.test(w))) return null;
  const model = items.find((w) => SUGGEST_MODEL_IDS.has(w)) ?? '';
  const effort = items.find((w) => SUGGEST_EFFORT_IDS.has(w)) ?? '';
  return model || effort ? { model, effort } : null;
}

// FOLLOW_UP_MARK at the start of a suggestion's text (markdown around it allowed).
const FOLLOW_UP_RE = /^[*_`]*\[\s*follow[\s-]?up\s*\][*_`]*\s*/i;

/**
 * The tasks Claude suggested in its final message, from its `SUGGESTED-TASK:` lines (markdown allowed, as for
 * skipReason): [{ title, prompt, model?, followUp? }], at most MAX_SUGGESTIONS, without repeats. `title | description`; with no
 * `|`, the whole line is the description and its start the title. `title | model, reasoning | description` also has
 * `model` ({ model, effort }, see modelPart; Tasks.addSuggestions keeps it only as Settings allows); a middle part that
 * isn't a model and reasoning level stays in the description. Text starting with FOLLOW_UP_MARK (`[follow-up]`, any
 * case, `followup` or `follow up` too) gives `followUp: true`: it builds on this job's work (see Tasks.addSuggestions);
 * anything else in brackets is left in the title as it is.
 */
export function suggestedTasks(summary) {
  if (!summary) return [];
  const mark = new RegExp(`^[\\s>*_\`#-]*${SUGGEST_MARK.replace(':', '')}[*_\`]*\\s*:[*_\`]*\\s*(.*)$`);
  const out = [];
  const seen = new Set();
  for (const line of String(summary).split('\n')) {
    const m = line.match(mark);
    if (!m) continue;
    let text = m[1].replace(/[*_`]+$/, '').replace(/\s+/g, ' ').trim();
    const followUp = FOLLOW_UP_RE.test(text);
    if (followUp) text = text.replace(FOLLOW_UP_RE, '').trim();
    if (!text) continue;
    const cut = text.indexOf(' | ');
    let title = cut > 0 ? text.slice(0, cut).trim() : '';
    let prompt = cut > 0 ? text.slice(cut + 3).trim() : text;
    // `title | model, reasoning | description`: the middle part only when it really is a model and reasoning level.
    const next = cut > 0 ? prompt.indexOf(' | ') : -1;
    const model = next > 0 ? modelPart(prompt.slice(0, next)) : null;
    if (model) prompt = prompt.slice(next + 3).trim();
    if (!prompt) prompt = title;
    if (!title) title = prompt.length > 80 ? `${prompt.slice(0, 79).trimEnd()}…` : prompt;
    title = title.replace(/^[*_`"“]+|[*_`"”]+$/g, '').replace(/[.:]+$/, '').slice(0, 120);
    const key = title.toLowerCase();
    if (!title || seen.has(key)) continue;
    seen.add(key);
    out.push({ title, prompt: cut > 0 && prompt !== title ? `${title}\n\n${prompt}` : prompt, ...(model ? { model } : {}), ...(followUp ? { followUp: true } : {}) });
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out;
}

// A plain task may be turned down instead of built (see skipReason()).
/**
 * A task that only asks to report a problem or idea about Branch Space itself (an issue on its GitHub page) can't be
 * done from a job: Claude writes the issue in its summary and points to the ways to send it (the chat, or Settings).
 */
export const BRANCH_SPACE_ISSUE_RULES = [
  'If the task only asks to report a problem with Branch Space itself, or an idea for it, to the people who make it (an',
  'issue on Branch Space\'s GitHub page), you cannot send that from here and there is nothing to build: skip it, put the',
  'issue\'s title and text in your final message, and say in the SKIPPED line that the person can send it with',
  '"Report an issue" in Branch Space\'s Settings, or by asking Claude in the chat, which writes it ready to check and send.',
];

const SKIP_RULES = [
  '',
  'You may skip the task instead of building it, but only when one of these is clearly true:',
  '- the description is too vague to know what is wanted, and no sensible reading of it is a good guess;',
  '- it cannot be done as described (e.g. it relies on something this project does not have or cannot do), or cannot be done at all;',
  '- the project already has this, or something so similar that building it again would add nothing.',
  'Look at the project first; when in doubt, build it. To skip: change and commit nothing, and make the last line of your',
  `final message \`${SKIP_MARK} <one or two plain-language sentences saying why, and what would make it doable>\`.`,
  ...BRANCH_SPACE_ISSUE_RULES,
];

/**
 * When the person has other projects open in Branch Space (`names`), a task asked in the wrong one by mistake may be
 * skipped with the project it seems meant for (see belongsIn()); the task list then offers to send it there.
 */
export function elsewhereRules(names = []) {
  if (!names?.length) return [];
  return [
    '',
    `The person also has these other projects open in Branch Space: ${names.map((n) => `\`${n}\``).join(', ')}.`,
    'If the task is clearly about one of them and not about this project (it was probably added to the wrong project by',
    'mistake), do not build it here: skip it as described above, saying in the SKIPPED line that it seems meant for that',
    `project, and put the line \`${ELSEWHERE_MARK} <that project's name, exactly as written above>\` just before it. The person can then send`,
    'the task there with one click. Only do this when it is clear; when the task could fit this project, build it.',
  ];
}

/**
 * The other project Claude says a skipped task is meant for: the name on its `OTHER-PROJECT:` line, when it is one
 * of `names` (compared without case, markdown or quotes), else null.
 */
export function belongsIn(summary, names = []) {
  if (!summary || !names?.length) return null;
  const mark = new RegExp(`^[\\s>*_\`#-]*${ELSEWHERE_MARK.replace(':', '')}[*_\`]*\\s*:[*_\`]*\\s*(.*)$`);
  const clean = (x) => String(x).replace(/[*_`"'“”‘’]/g, '').replace(/[.\s]+$/, '').trim().toLowerCase();
  const lines = String(summary).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(mark);
    if (!m) continue;
    const said = clean(m[1]);
    return names.find((n) => clean(n) === said) ?? null;
  }
  return null;
}

// Any job may say it didn't get the work done (see unfinishedReason()): the branch is then marked unfinished, like
// after a usage limit, so it isn't merged as if it were done and can be continued.
const UNFINISHED_RULES = [
  '',
  'Be honest about how it went. If you could not finish the work, or you believe it is not really done (for example a',
  'bug you could not fix, failing tests, or parts of the request you did not get to), commit what you have and make',
  `the last line of your final message \`${UNFINISHED_MARK} <one or two plain-language sentences saying what is not done or`,
  'not working>`. The branch is then marked as unfinished so it is not merged as if it were done. Do not use this for',
  'small notes or ideas for later when the request itself is done.',
];

// Each task leaves a release note in its commits; merges gather them and "Mark as release" collects them (see
// releaseNotes.js and releases.js).
const RELEASE_NOTE_RULES = [
  '',
  `Release note: end the message of the last commit of this task with a line \`${NOTE_KEY}: <text>\`, where the text is`,
  'one or two concise sentences saying what changed for someone who uses the app, in normal developer terms (no',
  `need to explain them), for example \`${NOTE_KEY}: You can now see how much disk space a project uses, and clean it up.\``,
  `When the change makes no difference people can see (internal clean-up, tests only), write \`${NOTE_KEY}: none\`.`,
  'Write one note for this task\'s own work, even when the branch already has notes from earlier tasks (do not repeat',
  'theirs). The notes are gathered when the branch is merged and become the release notes.',
];

// Fixing a clash: the merge's prepared message already carries the merged work's release notes (see prepareMergeNotes).
const RESOLVE_NOTE_RULE =
  `Complete the merge with \`git commit --no-edit\`, keeping the prepared message: it lists the merged work's \`${NOTE_KEY}:\` ` +
  `lines. Any further commit of your own ends with \`${NOTE_KEY}: none\` unless it changes what people see.`;

/** How many finished tasks' times the history keeps (the overview uses the latest of them). */
const TIME_HISTORY = 100;

// Clash marks committed by an earlier attempt that stopped half way don't show up as a git conflict, so say so.
const LEFTOVER_MARKERS =
  'Earlier, unfinished attempts may also have left conflict markers committed in files (lines starting with ' +
  '<<<<<<<, ======= or >>>>>>>): fix those too. When you are done, no such lines may be left in the files you touched.';

/**
 * What a follow-up task is told about the branch it works on: the work already there is kept and built on, and the
 * tasks done on it before (`earlier`, oldest first), so the new request can be read in their light.
 */
export function followUpLines(earlier = []) {
  const lines = [
    'This branch already has earlier work on it. This is a new request on top of that work: keep what is there and',
    'build on it (look at git log and the code first) instead of starting over. Do not undo the earlier work unless the',
    'request asks for that.',
  ];
  const told = (earlier ?? []).filter((e) => e.prompt?.trim()).slice(-3);
  if (told.length) {
    lines.push('', told.length === 1 ? 'The earlier task on this branch was:' : 'The earlier tasks on this branch were (oldest first):');
    for (const e of told) {
      const text = e.prompt.trim();
      lines.push(`- ${(text.length > 600 ? `${text.slice(0, 600)}…` : text).replace(/\n+/g, ' ')}`);
    }
  }
  return lines;
}

/**
 * For a merge started in `worktree` that Claude completes (fixing a clash): add the release notes of the work being
 * merged (`source`'s commits that `base` doesn't have) to the merge's prepared message, so the merge commit carries
 * them as one made by Branch Space itself does (see Repo.merge). Does nothing when no merge is in progress.
 */
export async function prepareMergeNotes(repo, worktree, base, source) {
  try {
    const { code, stdout } = await git(['rev-parse', '--git-path', 'MERGE_MSG'], { cwd: worktree, allowFail: true });
    if (code !== 0) return;
    const file = path.resolve(worktree, stdout.trim());
    if (!fs.existsSync(file)) return;
    const gathered = await notesBetween(repo, base, source);
    if (!gathered.said) return;
    fs.writeFileSync(file, withNotes(fs.readFileSync(file, 'utf8'), gathered));
  } catch {
    // The notes are gathered again when the branch is merged; a message without them still works.
  }
}

/**
 * What a job is told about the GitHub issues its task was made for (`issues`: [{ number, title? }]); none: nothing.
 * Branch Space itself writes "Fixes #N" into the message of the merge that brings the branch into the main line (see
 * withFixesLines in repo.js), which is what closes the issue; Claude only mentions it, so the work is linked to it
 * on GitHub as it goes.
 */
export function issuePrompt(issues = []) {
  const list = (issues ?? []).filter((i) => Number.isInteger(i?.number) && i.number > 0);
  if (!list.length) return [];
  const names = list.map((i) => `#${i.number}${i.title ? ` ("${String(i.title).replace(/\s+/g, ' ').trim()}")` : ''}`);
  const which = list.length === 1 ? `issue ${names[0]}` : `issues ${names.join(', ')}`;
  return [
    '',
    `This task fixes ${which} of the project's own GitHub repository.`,
    `Mention ${list.map((i) => `#${i.number}`).join(' and ')} in your commit messages (for example "Refs #${list[0].number}"). ` +
      `Branch Space adds "Fixes #${list[0].number}" to the merge into the main line itself, so GitHub closes the issue once that reaches it; ` +
      'you do not need to close it or write "Fixes" yourself.',
  ];
}

export function systemPrompt(job, { evidence = null, outputs = null, imports = null, project = null, vars = [], paths = [], models = null, codeSpaceUpkeep = true } = {}) {
  const lines = [
    `You are working inside a git worktree on branch \`${job.branch}\`, created from \`${job.base}\`.`,
    'The person who asked for this is a developer who may not read the code and trusts you to write it well, so:',
    '- Implement the request completely; make sensible decisions and note them (stop to ask only as described below).',
    '- If the project has tests, run them, and add tests for what you build when that is practical.',
    '- Commit all of your work to this branch with clear commit messages (git add + git commit).',
    '- Never push, never switch branches, never modify other branches.',
    '- Finish with a short, concise summary: what changed and why, how you checked it (tests, evidence), the risks, anything left open.',
    ...PROJECT_FILE_RULES,
  ];
  if (job.kind === 'catch-up') {
    lines[0] = `You are working inside a git worktree on the existing branch \`${job.branch}\`.`;
    lines.push(
      '',
      job.purpose === 'gather'
        ? `This branch's work is to be added to \`${job.mergeSource}\`, which gathers the work of several tasks, but it conflicts with what is there already.`
        : `This branch is proposed as a pull request, but \`${job.mergeSource}\` has moved on and now conflicts with it.`,
      `A merge of \`${job.mergeSource}\` into this branch is in progress. Resolve every conflict so that both sides' ` +
        'intentions are kept, run the tests, then complete the merge with git commit. Do not rewrite or rebase existing commits.',
      LEFTOVER_MARKERS,
      `This merge brings in other work, so it needs no release note; any further commit of your own ends with \`${NOTE_KEY}: none\` unless it changes what people see.`,
    );
  } else if (job.kind === 'resolve') {
    lines.push(
      '',
      `A merge of \`${job.mergeSource}\` into this branch is in progress and has conflicts.`,
      'Resolve every conflict so that both sides\' intentions are kept, run the tests, then complete the merge with git commit.',
      LEFTOVER_MARKERS,
      RESOLVE_NOTE_RULE,
    );
  } else if (job.attempts?.length) {
    lines[0] = `You are working inside a git worktree on the existing branch \`${job.branch}\`, created from \`${job.base}\`.`;
    lines.push('', `This is attempt ${job.attempts.length + 1} at this task: the earlier attempts' work is already on this branch.`, LEFTOVER_MARKERS);
    lines.push(...RELEASE_NOTE_RULES, 'If an earlier attempt already wrote this task\'s note and it is still right, do not write another.');
  } else {
    if (job.followUp) {
      lines[0] = `You are working inside a git worktree on the existing branch \`${job.branch}\`, created from \`${job.base}\`.`;
      lines.push('', ...followUpLines(job.earlier));
    }
    lines.push(...RELEASE_NOTE_RULES);
    if (skippable(job)) lines.push(...SKIP_RULES, ...elsewhereRules(job.otherProjects));
  }
  // How the project's code runs (uv, pixi, poetry, a conda environment, a venv; see projectEnv.js), and its other
  // toolchains found in the task's folder (npm/pnpm/yarn, Cargo, Go, CMake; see toolchains.js).
  // (A conda environment or venv: new packages go into the branch's own overlay, kept for it, see branchEnvs.js.)
  lines.push(...envPrompt(job.env, { work: job.worktree, overlay: job.overlay ?? null, packages: job.overlayPackages ?? [], tools: projectTools(job.worktree) }));
  // A Node project's copy has no node_modules: installed here from the lock file, never into the person's (nodeInstall.js).
  if (job.worktree) lines.push(...nodePrompt(job.worktree));
  // The person's own environment variables for the project (see projectVars.js): names, and values only of those not secret.
  const varsLine = varsNote(vars, { where: 'for you and everything you run here', hidden: process.platform !== 'win32' });
  if (varsLine) lines.push('', varsLine);
  // The project installed editable from the person's own folder: this folder's code goes first on PYTHONPATH (ownImports.js).
  const code = importNote(imports, { who: 'your commands here' });
  if (code) lines.push(`- ${code}`);
  // The person's variables naming the project folder (or another branch's copy) by an absolute path (mainPaths.js).
  const pathsLine = mainPathsNote(paths, { who: 'your commands here' });
  if (pathsLine) lines.push(`- ${pathsLine}`);
  lines.push(...copiesPrompt(job.deps, { work: job.worktree, project, branch: job.branch, pointed: job.runDepPaths?.fixes ?? [] }));
  // Other projects installed in this project's environment, on the branches chosen for this branch (see runDeps.js).
  lines.push(...runDepsPrompt(job.runDeps, job.runDepWarning));
  // Relative path dependencies this folder can't reach, pointed where they lead from the project folder (pathDeps.js).
  const pathDepsLine = pathsNote(job.runDepPaths, { who: 'your commands here' });
  if (pathDepsLine) lines.push('', pathDepsLine);
  // Files and folders git doesn't keep, brought in from the project folder (see bringAlong.js).
  lines.push(...broughtPrompt(job.worktree));
  // The project describes its code in .branch-space/ (Code Space): keep those descriptions up to date (unless the
  // person paused that in Settings → Project → Code Space).
  lines.push(...codeSpacePrompt(job.worktree, { upkeep: codeSpaceUpkeep }));
  // Started from Code Space ("New task here") and/or with the map digest (see docs/code-space.md, stage 4).
  if (job.kind === 'task') lines.push(...startingPointPrompt({ focus: job.focus, digest: job.digest }));
  // Made for GitHub issues of the project: Claude knows which, and that the merge will say "Fixes #N" (see issuePrompt).
  if (job.kind === 'task') lines.push(...issuePrompt(job.issues));
  // Evidence (see server/evidence.js): Claude writes down its claims and what shows them, pictures kept outside.
  if (job.kind === 'task' && evidence) {
    lines.push(...evidencePrompt({ branch: job.branch, store: evidence, done: doneCriteria(job.originalPrompt ?? job.prompt ?? '') }));
  }
  // Long commands also write their output to a log file the panel's console follows live (see server/console.js).
  lines.push(...runFolderPrompt());
  // Long commands are handed over to Branch Space, which runs them after Claude's turn and resumes it (see handOver.js).
  lines.push(...HAND_OVER_RULES);
  // A short checklist of Claude's plan, ticked off as it goes: the branch's progress bar (see server/plan.js).
  lines.push(...planPrompt());
  // The folder is removed after the work: results worth keeping go to the branch's results folder (see outputs.js).
  lines.push(...outputsPrompt(outputs));
  lines.push(...UNFINISHED_RULES);
  // Any plain task may stop to ask the person something (see questionFrom()), with screenshots when it can take them.
  if (job.kind === 'task') lines.push(...questionRules({ store: evidence }));
  // Plain tasks may suggest other tasks they noticed along the way (see suggestedTasks()), with the model to build
  // each while Settings lets Claude choose one (`models`, see suggestionRules).
  if (job.kind === 'task') lines.push(...suggestionRules(models));
  else lines[2] = '- Implement the request completely; do not stop to ask questions, make sensible decisions and note them.';
  return lines.join('\n');
}

/** What marks a job as the phone tour's sample of Claude still at work (see keepsSampleRunning). */
export const TOUR_SAMPLE = 'phone-tour';

/**
 * Whether `job`, saved as running, stays running when the app starts: only the phone tour's sample of Claude still at
 * work (see scripts/phone-tour.mjs), so its branch panel can be looked at. All three must hold: the job is marked
 * `sample: 'phone-tour'` (the app never writes that itself), the app was started with BRANCH_SPACE_SAMPLE_JOBS=1, and
 * it is a test copy (its own --home folder, never ~/.branch-space). Anywhere else, a job saved as running was
 * interrupted when the app stopped, as always. `env` and `homedir`: as the app sees them.
 */
export function keepsSampleRunning(job, { env = process.env, homedir = undefined } = {}) {
  if (job?.status !== 'running' || job.sample !== TOUR_SAMPLE || env.BRANCH_SPACE_SAMPLE_JOBS !== '1') return false;
  if (!String(env.BRANCH_SPACE_HOME ?? '').trim()) return false;
  return isTestCopy(homeFrom(env, homedir), homedir);
}

/** Stand-in author for the commit below when git doesn't know who the person is (see commitLeftovers). */
export { FALLBACK_IDENTITY };

/**
 * Commit what is staged in `cwd` with `message` (the safety net for work Claude left uncommitted, which is about to
 * go with its worktree). When git doesn't know the person's name and email (a new computer, say), it is committed as
 * FALLBACK_IDENTITY instead of failing, so the work isn't lost. Resolves to the commit's result.
 */
export async function commitLeftovers(cwd, message) {
  const made = await git(['commit', '--no-verify', '-m', message], { cwd, allowFail: true });
  if (made.code === 0 || !/identity unknown|tell me who you are|unable to auto-detect|empty ident/i.test(made.stderr)) return made;
  const { name, email } = FALLBACK_IDENTITY;
  const env = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
  return git(['commit', '--no-verify', '-m', message], { cwd, allowFail: true, env });
}

/** Runs one headless Claude Code session per branch, each in its own git worktree. */
export class Jobs extends EventEmitter {
  // `sampleEnv`: the environment (and home folder) keepsSampleRunning() goes by; the app's own unless a test gives one.
  constructor(repo, dataDir, { sampleEnv = {} } = {}) {
    super();
    this.sampleEnv = sampleEnv;
    this.repo = repo;
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'jobs.json');
    this.timeFile = path.join(dataDir, 'build-times.json'); // where finished tasks' time went (see recordTime)
    // The title a task's job goes by (set by the project, from the task list), for the time overview.
    this.titleOf = () => null;
    this.jobs = new Map(); // branch -> job
    this.waitCounters = new WeakMap(); // job -> its run's BackgroundWaits (see noteWaits)
    // How long a Claude that is done, with nothing left running, may stay open before it is ended (see noteIdle).
    this.idleAfterResultMs = IDLE_AFTER_RESULT_MS;
    this.children = new Map(); // branch -> the running Claude process (so it can be stopped)
    // branch -> the command Claude handed over, while Branch Space runs it after Claude's turn (see handOver).
    this.handOverRuns = new Map();
    this.maxHandOvers = MAX_HAND_OVERS;
    this.handOverTimeoutMs = HAND_OVER_TIMEOUT_MS;
    // branch -> the panel's console of the latest job run here: { jobId, steps: StepLog, tail: LiveTail|null, live }
    // (kept in memory only: a finished job's console is rebuilt from its log, see console()).
    this.consoles = new Map();
    // A reason Claude can't work in a branch's folder right now (set by the project: a chat about it is replying).
    this.folderBusy = () => null;
    // The data folder of the project in a folder, where its own Branch Space settings are (set by the project), or null.
    this.ownDataDirFor = () => null;
    // The project's name as people see it (set by the project; a clone of a web address is named after it).
    this.projectName = () => path.basename(this.repo.path);
    // The models a task's suggested tasks may name, { planModels, buildDefault } (set by the project, the same as the
    // chat's, see suggestionRules), or null: then suggestions carry no model.
    this.taskModels = () => null;
    // Whether Branch Space tags go into commits made in other projects' copies (set by the project from its setting,
    // see tagsOn() in deps.js).
    this.tagsOn = true;
    // What to bring into the copy of another project this one uses (see deps.js and linkedBringAlong()), without the
    // folder its tool builds its own environment in (see withoutEnvFolder()).
    this.linkedItems = (depPath) =>
      withoutEnvFolder(linkedBringAlong({ ownDataDir: this.ownDataDirFor(depPath), dataDir: this.dataDir, depPath }).items, this.envOf(depPath));
    fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'worktrees'), { recursive: true });
    this.load();
  }

  load() {
    // Work that was going on when the app stopped: interrupted (said once, see notify.js), and saved as such.
    this.interruptedAtStart = [];
    try {
      for (const job of JSON.parse(fs.readFileSync(this.file, 'utf8'))) {
        // (The phone tour's sample of Claude at work, only in its sealed-off test copy: it stays running.)
        if (keepsSampleRunning(job, this.sampleEnv)) this.showSample(job);
        else if (job.status === 'running') {
          job.status = 'interrupted';
          // (It ended when Claude last wrote to its log, or else now: without an end its time would go on counting.)
          job.endedAt ??= lastWritten(job.log, job.startedAt) ?? Date.now();
          this.interruptedAtStart.push(job);
        }
        this.jobs.set(job.branch, job);
      }
    } catch {
      /* first run */
    }
    if (this.interruptedAtStart.length) this.save();
  }

  /**
   * The phone tour's sample of Claude still at work (see keepsSampleRunning): no Claude runs for it, so its console is
   * built from its log once, with the command it is on (one without its output yet) still running, and the live output
   * the log keeps.
   */
  showSample(job) {
    const steps = new StepLog();
    const { live } = job.log ? stepsFromLog(job.log, { into: steps }) : { live: null };
    const last = steps.steps.at(-1);
    if (last?.kind === 'ran' && last.output === undefined) last.running = true;
    this.consoles.set(job.branch, { jobId: job.id, steps, tail: null, live });
  }

  save() {
    // gotWork, planSeen, timer and the hand-over's passing flags only matter while Claude runs (see spawnClaude,
    // notePlan, BuildTimer, handOver and unfinishedByBranchSpace).
    const passing = new Set(['gotWork', 'planSeen', 'timer', 'handOverResume', 'leftWaiting', 'handOverRefused']);
    fs.writeFileSync(this.file, JSON.stringify([...this.jobs.values()], (key, value) => (passing.has(key) ? undefined : value), 2));
  }

  /**
   * Where the time went in finished tasks, latest last: [{ id, branch, title, endedAt, attempts, time }] (see
   * recordTime), for the project's overview (buildTimeOverview in buildTime.js). Kept apart from the job records, so
   * it outlasts branches that are cleared away once merged.
   */
  timeHistory() {
    try {
      const list = JSON.parse(fs.readFileSync(this.timeFile, 'utf8'));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  /** A task finished: keep where its time went (all its attempts together) in the history. */
  recordTime(job) {
    const time = mergeTimes([...(job.attempts ?? []).map((a) => a.time), job.time]);
    if (!hasTime(time)) return;
    let title = null;
    try {
      title = this.titleOf(job);
    } catch {
      /* none */
    }
    const entry = { id: job.id, branch: job.branch, title, endedAt: job.endedAt ?? Date.now(), attempts: (job.attempts?.length ?? 0) + 1, time };
    const list = [...this.timeHistory().filter((e) => e.id !== job.id), entry].slice(-TIME_HISTORY);
    try {
      fs.writeFileSync(this.timeFile, JSON.stringify(list));
    } catch {
      /* the overview just misses it */
    }
  }

  list() {
    return Object.fromEntries(this.jobs);
  }

  isRunning(branch) {
    return this.jobs.get(branch)?.status === 'running';
  }

  /**
   * Claude's last job on `branch` failed, was interrupted, ran out of usage or was signed out, or Claude stopped to ask something, so
   * the work there may be unfinished.
   */
  isUnfinished(branch) {
    const status = this.jobs.get(branch)?.status;
    return status === 'failed' || status === 'interrupted' || status === 'stopped' || status === 'question' || status === 'limit' || status === 'signedout';
  }

  /**
   * "Continue at the reset time": carry on the work on `branch`, stopped by Claude's usage limit, by itself at `at`
   * (ms; null: not by itself after all). The project carries it on then (see project.js), on the account chosen then.
   */
  continueLater(branch, at) {
    const job = this.jobs.get(branch);
    if (job?.status !== 'limit') throw new Error(`Claude's work on '${branch}' didn't stop at the usage limit`);
    const when = at == null ? null : Number(at);
    if (when != null && !Number.isFinite(when)) throw new Error('When to carry on is missing');
    this.update(job, { continueAt: when ?? undefined, continueError: undefined });
    this.save();
    return job;
  }

  /** Branches whose work, stopped by the usage limit, is due to carry on by itself by `now` (see continueLater). */
  dueToContinue(now = null) {
    const at = now ?? Date.now();
    return [...this.jobs.values()].filter((j) => j.status === 'limit' && j.continueAt && j.continueAt <= at).map((j) => j.branch);
  }

  /** Branches whose work Claude's usage limit stopped (status 'limit'), to carry on, e.g. on another account. */
  stoppedByLimit() {
    return [...this.jobs.values()].filter((j) => j.status === 'limit').map((j) => j.branch);
  }

  /** Branches whose work stopped because Claude's account was signed out (status 'signedout'), to carry on after signing in. */
  stoppedBySignIn() {
    return [...this.jobs.values()].filter((j) => j.status === 'signedout').map((j) => j.branch);
  }

  /**
   * "Stop": end Claude's work on `branch` now. Whatever it did so far is kept (committed as work in progress when it
   * winds up, see finish), and the job ends as 'stopped', so it can be continued or started over from another branch.
   */
  stop(branch) {
    const job = this.jobs.get(branch);
    if (job?.status !== 'running') throw new Error(`Claude isn't working on '${branch}' right now`);
    if (job.stopRequested) return job;
    job.stopRequested = true;
    this.update(job, { activity: 'Stopping…' });
    // A command Claude handed over, running after its turn: it ends with all it started, and the job winds up as
    // stopped (see handOver).
    const run = this.handOverRuns.get(branch);
    if (run) {
      killTree(run.pid);
      return job;
    }
    const child = this.children.get(branch);
    // The phone tour's sample (see keepsSampleRunning) has no Claude to stop: it just ends as stopped.
    if (!child && job.sample === TOUR_SAMPLE) {
      this.update(job, { status: 'stopped', endedAt: Date.now(), activity: 'Stopped', stopRequested: undefined });
      this.save();
      return job;
    }
    if (child) {
      child.kill('SIGTERM');
      // Claude normally ends at once; make sure it does.
      const force = setTimeout(() => {
        if (this.children.get(branch) === child) child.kill('SIGKILL');
      }, 5000);
      force.unref?.();
    }
    return job;
  }

  /** Claude stopped its work on `branch` to ask the person something and waits for the answer. */
  isAsking(branch) {
    return this.jobs.get(branch)?.status === 'question';
  }

  /**
   * The Claude session of the last (finished) work on `branch` and the folder it ran in, so a chat can continue it:
   * `{ sessionId, folder, task, summary, account }`, or null. Jobs from before session ids were kept have it in their
   * log. `account`: the Claude account ({ id, name }) it last ran on, whose settings folder holds the conversation;
   * null when not known (older jobs).
   */
  buildSession(branch) {
    const job = this.jobs.get(branch);
    if (!job || job.status === 'running') return null;
    let sessionId = job.sessionId ?? null;
    if (!sessionId && job.log) {
      sessionId = sessionFromLog(job.log);
      if (sessionId) {
        job.sessionId = sessionId;
        this.save();
      }
    }
    return { sessionId, folder: job.worktree ?? this.worktreeFor(branch), task: job.originalPrompt ?? job.prompt, summary: job.summary, account: ranOn(job) };
  }

  /**
   * While Claude works on `branch`: what a side chat may know about the work in progress, or null when it isn't
   * working there. `{ folder, task, activity, steps, commits, changed }`: the folder Claude works in (with its
   * changes not committed yet), what it was asked, what it is doing now, its latest steps (from its log), the
   * commits it made so far and the files changed since its last commit. Only reads: git is asked not to take
   * any lock, so the running work is never disturbed.
   */
  async liveWork(branch) {
    const job = this.jobs.get(branch);
    if (job?.status !== 'running' || !job.worktree) return null;
    const folder = job.worktree;
    const quiet = async (args) => {
      if (!fs.existsSync(folder)) return '';
      const { stdout } = await git(['--no-optional-locks', ...args], { cwd: folder, allowFail: true });
      return stdout.trim();
    };
    const from = job.startSha ?? job.baseSha;
    const [commits, changed] = await Promise.all([
      from ? quiet(['log', '--oneline', '--no-decorate', '-n', '30', `${from}..HEAD`]) : '',
      quiet(['status', '--porcelain', '--untracked-files=all']),
    ]);
    return {
      folder,
      task: job.originalPrompt ?? job.prompt,
      activity: job.activity ?? null,
      steps: job.log ? progressFromLog(job.log) : [],
      commits,
      changed: changed.split('\n').slice(0, 80).join('\n'),
    };
  }

  /**
   * The branch panel's console for the latest job on `branch`: `{ jobId, running, steps, dropped, live }`, or null
   * when Claude never worked there. `steps` are what Claude ran and said, with the output (see StepLog); `live` is
   * the newest log file of a long command (`{ file, text, cut }`), followed while the job runs and kept afterwards.
   * While the job runs (and after, until a restart) it comes from memory; otherwise it is rebuilt from the job's log.
   */
  console(branch) {
    const job = this.jobs.get(branch);
    if (!job) return null;
    const con = this.consoles.get(branch);
    if (con && con.jobId === job.id) {
      return { jobId: job.id, running: job.status === 'running', ...con.steps.view(), live: con.tail?.snapshot() ?? con.live ?? null };
    }
    // A log removed by "Clean up" in Settings (see server/diskUse.js), or gone some other way: said, not an error.
    if (job.log && (job.logCleaned || !fs.existsSync(job.log))) return { jobId: job.id, running: false, steps: [], dropped: 0, live: null, cleaned: true };
    const rebuilt = job.log ? stepsFromLog(job.log) : { steps: [], dropped: 0, live: null };
    return { jobId: job.id, running: false, ...rebuilt };
  }

  /**
   * "Clean up" (see server/diskUse.js) removed these log files: note it on every job record that names one (the job's
   * own log, an earlier attempt's or an earlier task's), so the page says the log was cleaned up. Returns how many
   * records changed.
   */
  markLogsCleaned(paths) {
    const gone = new Set([...paths].map((p) => path.resolve(p)));
    let changed = 0;
    const mark = (rec) => {
      if (rec?.log && !rec.logCleaned && gone.has(path.resolve(rec.log))) {
        rec.logCleaned = true;
        changed += 1;
      }
    };
    for (const job of this.jobs.values()) {
      if (job.status === 'running') continue;
      mark(job);
      for (const a of job.attempts ?? []) mark(a);
      for (const t of job.earlier ?? []) mark(t);
    }
    if (changed) this.save();
    return changed;
  }

  /** Drop the record of Claude's work on `branch` (the branch was removed). Returns it, for undo. */
  forget(branch) {
    const job = this.jobs.get(branch);
    if (!job) return null;
    this.jobs.delete(branch);
    this.save();
    return job;
  }

  /** Put back a record dropped with forget(). */
  restore(job) {
    if (!job || this.jobs.has(job.branch)) return;
    this.jobs.set(job.branch, job);
    this.save();
  }

  /**
   * The person says the work on `branch` doesn't use the other project in folder `depPath` (see deps.js): drop it
   * from the job's record, so the picture stops drawing a line from it. Not while Claude is working there (its copy
   * is still open). Returns whether anything was dropped.
   */
  dropDep(branch, depPath) {
    const job = this.jobs.get(branch);
    if (!job?.deps?.length) return false;
    if (job.status === 'running') throw new Error(`Claude is working on ${branch} right now; try again when it is done`);
    const keep = job.deps.filter((d) => path.resolve(d.path) !== path.resolve(depPath));
    if (keep.length === job.deps.length) return false;
    job.deps = keep.length ? keep : undefined;
    this.save();
    return true;
  }

  /** The project in `depPath` is ignored now (see RunDeps.ignore): branches' work drops the choice made for it for its task only. */
  dropRunDepChoice(depPath) {
    let changed = false;
    for (const job of this.jobs.values()) {
      const choice = withoutDep(job.runDepChoice, depPath);
      if (choice === job.runDepChoice) continue;
      job.runDepChoice = choice;
      changed = true;
    }
    if (changed) this.save();
  }

  update(job, patch) {
    // The job ended: its time is counted up to then (see BuildTimer), and a finished task's goes into the history.
    if (patch.endedAt && job.timer) {
      job.timer.stop(patch.endedAt);
      job.timer = undefined;
    }
    Object.assign(job, patch);
    if (patch.endedAt && patch.status === 'done' && job.kind === 'task') this.recordTime(job);
    this.emit('job', job);
  }

  /**
   * Create `branch` from `base` and let Claude work on it.
   * kind 'task': plain task. kind 'resolve': start a merge of `mergeSource` first and resolve conflicts.
   */
  async start({ branch, base, prompt, kind = 'task', mergeSource, purpose, originalPrompt, continuedFrom, deps: choices = [], runDepChoice = null, focus, digest, attachments, otherProjects, model, issues }) {
    const repo = this.repo;
    if (!(await repo.validBranchName(branch))) throw new Error(`'${branch}' is not a valid branch name`);
    if (await repo.branchExists(branch)) throw Object.assign(new Error(`Branch '${branch}' already exists`), { branchTaken: true });

    const baseSha = await repo.resolve(base);
    const worktree = this.worktreeFor(branch);
    // Its own copy of each project this one uses, on the branch picked for the task (see deps.js).
    const deps = choices?.length ? await openCopies({ choices, branch, dataDir: this.dataDir, bringAlongFor: this.linkedItems }) : [];
    await markMadeFor(deps, { from: repo.path, fromName: this.projectName(), branch, prompt: originalPrompt ?? prompt });
    let made = false;
    try {
      await repo.createBranch(branch, baseSha, (await repo.branchExists(base)) ? base : null);
      made = true;
      await repo.run(['worktree', 'add', '--force', worktree, branch]);
    } catch (err) {
      await closeCopies(deps, { save: false, dropCreated: true });
      // (The branch was made just now and nothing is on it yet: it goes again, so the task can be started once more.)
      if (made) await repo.run(['update-ref', '-d', `refs/heads/${branch}`, baseSha], { allowFail: true });
      throw err;
    }

    if (kind === 'resolve') {
      await git(['merge', '--no-ff', '--no-commit', mergeSource], { cwd: worktree, allowFail: true });
      await prepareMergeNotes(repo, worktree, baseSha, mergeSource);
    }
    await this.bringAlongInto(worktree);
    // The new branch's commands use the same branches of other projects as the one it starts from (see runDeps.js).
    this.runDeps?.inherit(base, branch);
    return this.launch({ branch, base, baseSha, startSha: baseSha, kind, mergeSource, purpose, prompt, originalPrompt, continuedFrom, worktree, deps, runDepChoice, focus, digest, attachments, otherProjects, model, issues });
  }

  /**
   * Bring the project's chosen files and folders that git doesn't keep (.env, data/, …) into the job's folder
   * `worktree`, never overwriting what is there (see bringAlong.js). Never the folder uv, pixi or poetry builds its own
   * environment in, nor node_modules where the copy can install its own (see withoutNodeModules): Claude installs there.
   */
  async bringAlongInto(worktree) {
    if (!this.repo?.path) return null;
    const items = withoutNodeModules(withoutEnvFolder(readBringAlong(this.dataDir), this.envOf(this.repo.path)), this.repo.path);
    return bringAlong({ projectPath: this.repo.path, folder: worktree, items }).catch(() => null);
  }

  /**
   * How the code of the project in `projectPath` runs (this project's, or one it uses, from that project's own
   * settings or a guess from its files; see projectEnv.js), or null.
   */
  envOf(projectPath) {
    if (!projectPath) return null;
    try {
      const own = this.repo?.path && path.resolve(projectPath) === path.resolve(this.repo.path);
      return effectiveEnv({ dataDir: own ? this.dataDir : this.ownDataDirFor(projectPath), projectPath });
    } catch {
      return null;
    }
  }

  /**
   * What a task's Claude is told about the models its suggested tasks may name (see suggestionRules): taskModels()
   * while Settings lets Claude choose a model for each task, else null (also when Settings can't be read).
   */
  suggestionModels() {
    try {
      const m = this.taskModels?.() ?? null;
      return m && cleanPlanModels(m.planModels).suggest ? { planModels: cleanPlanModels(m.planModels), buildDefault: m.buildDefault ?? null } : null;
    } catch {
      return null;
    }
  }

  /**
   * The person's own environment variables for this project (and its .env file's, when ticked), see projectVars.js:
   * [{ name, value, secret, from }], with `jobVars` (for one job only) on top. [] when they can't be read.
   */
  varsOf(jobVars = []) {
    try {
      return varsFor({ dataDir: this.dataDir, projectPath: this.repo?.path ?? null }, jobVars);
    } catch {
      return [];
    }
  }

  /** The folder Claude builds `branch` in (see branchFolder.js for its name). */
  worktreeFor(branch) {
    return path.join(this.dataDir, 'worktrees', branchSlug(branch));
  }

  /**
   * `open` (git's worktree of `branch`, if any) when it is Branch Space's own job folder for it under the name from
   * before branchSlug added its hash (fix_ for fix/ä): carrying on uses that folder, with anything not yet committed
   * in it, instead of turning it down as opened elsewhere. Git knows which branch it has, so it is never another's.
   */
  ownOpenFolder(branch, open) {
    if (!open?.path) return null;
    return path.resolve(open.path) === path.resolve(this.dataDir, 'worktrees', oldBranchSlug(branch)) ? open.path : null;
  }

  /**
   * Let Claude bring `mergeSource` (e.g. origin/main) into the existing `branch` and resolve the conflicts there,
   * so a PR that clashes with newer changes can be accepted again. The branch keeps its earlier history; what
   * Claude was originally asked to do stays the "changes since" reference in the side panel.
   */
  async catchUp({ branch, mergeSource, purpose = 'pr' }) {
    const repo = this.repo;
    if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    if (this.isRunning(branch)) throw new Error(`Claude is already working on '${branch}'`);
    const busy = this.folderBusy(branch);
    if (busy) throw new Error(busy);
    await repo.run(['worktree', 'prune'], { allowFail: true }); // forget folders that were deleted by hand
    const open = (await repo.worktrees()).find((w) => w.branch === branch);
    if (open) throw new Error(`'${branch}' is open in the folder ${open.path}, so Claude can't work on it from here`);
    const previous = this.jobs.get(branch);
    const startSha = await repo.resolve(`refs/heads/${branch}`);
    const worktree = this.worktreeFor(branch);
    await repo.run(['worktree', 'add', '--force', worktree, branch]);
    await git(['merge', '--no-ff', '--no-commit', mergeSource], { cwd: worktree, allowFail: true });
    const deps = await reopenCopies({ deps: previous?.deps, branch, dataDir: this.dataDir, bringAlongFor: this.linkedItems });
    await this.bringAlongInto(worktree);
    return this.launch({
      deps,
      branch,
      base: previous?.base ?? mergeSource,
      baseSha: previous?.baseSha ?? (await repo.run(['merge-base', startSha, mergeSource])).stdout.trim(),
      startSha,
      kind: 'catch-up',
      mergeSource,
      purpose,
      prompt: purpose === 'gather'
        ? `Bring \`${mergeSource}\` into \`${branch}\` and resolve the conflicts, so this branch's work can be added to \`${mergeSource}\` together with the other tasks' work.`
        : `Bring the newest \`${mergeSource}\` into \`${branch}\` and resolve the conflicts, so its pull request can be accepted again.`,
      earlier: previous?.earlier,
      worktree,
    });
  }

  /**
   * "Continue this task" (and autopilot after a usage limit): Claude carries on with the unfinished job on `branch`
   * on the same branch. It first resumes the job's saved Claude conversation, so it remembers what it was doing; if
   * that can't be done, it gets the task again with a note to finish what is already there (see spawnClaude). The
   * unfinished attempt's log and summary are kept in the new job's `attempts`, so the branch's history shows them.
   * `reason`: 'limit' when it stopped at Claude's usage limit.
   */
  async continueOn({ branch, reason, model } = {}) {
    const repo = this.repo;
    const previous = this.jobs.get(branch);
    if (this.isRunning(branch)) throw new Error(`Claude is still working on '${branch}'`);
    if (!canContinue(previous)) throw new Error(`Claude's task on '${branch}' didn't stop part-way, so there is nothing to continue`);
    if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}' any more`);
    const busy = this.folderBusy(branch);
    if (busy) throw new Error(busy);
    await repo.run(['worktree', 'prune'], { allowFail: true }); // forget folders that were deleted by hand
    const open = (await repo.worktrees()).find((w) => w.branch === branch);
    const worktree = this.ownOpenFolder(branch, open) ?? this.worktreeFor(branch);
    // The app stopped while Claude worked: its folder (with anything not yet committed) is still there, so use it.
    if (open && path.resolve(open.path) !== path.resolve(worktree)) {
      throw new Error(`'${branch}' is open in the folder ${open.path}, so Claude can't work on it from here`);
    }
    if (!open) await repo.run(['worktree', 'add', '--force', worktree, branch]);
    const startSha = await repo.resolve(`refs/heads/${branch}`);

    let sessionId = previous.sessionId ?? null;
    if (!sessionId && previous.log) sessionId = sessionFromLog(previous.log);
    // Stopped by the usage limit: Claude is told so, whoever carries it on.
    reason ??= previous.status === 'limit' ? 'limit' : undefined;
    const attempts = [...(previous.attempts ?? []), attemptRecord({ ...previous, sessionId }, attemptNumber(previous))];
    const deps = await reopenCopies({ deps: previous.deps, branch, dataDir: this.dataDir, bringAlongFor: this.linkedItems });
    await this.bringAlongInto(worktree);
    return this.launch({
      deps,
      branch,
      base: previous.base,
      baseSha: previous.baseSha, // "changes since" still counts from where the task first started
      startSha,
      kind: 'task',
      purpose: previous.purpose,
      focus: previous.focus,
      digest: previous.digest,
      attachments: previous.attachments,
      issues: previous.issues,
      prompt: continuePrompt(previous, { reason }),
      // The task's own model, as chosen now (it may have been changed in the task's details), or as last time.
      model: model !== undefined ? model : previous.model,
      originalPrompt: originalTask(previous),
      continuedFrom: previous.continuedFrom, // an older record may have continued another branch
      followUp: previous.followUp,
      earlier: previous.earlier,
      worktree,
      attempts,
      resumeSession: sessionId,
      resumeText: sessionId ? resumeMessage(previous, { reason }) : null,
      resumeFrom: ranOn(previous),
      plan: previous.plan,
    });
  }

  /**
   * "Keep working on this branch": Claude works on a new request on the existing `branch` instead of a new branch
   * made from it. The branch's earlier work stays and is built on. The record of the last job there (if any) moves to
   * the new job's `earlier` list, so the branch's history still shows it; "changes since" keeps counting from where
   * the branch's first task started (or, for a branch Claude never worked on, from where it left `mainBranch`).
   * `deps`: choices for the other projects this one uses; without them, the last job's copies are used again.
   * `purpose`: what the work is for, when it is something particular ('review-fix': fixing findings from Claude's
   * review of the branch's PR, see /prs/:number/fix-review), so the page can say so. A task from the list built right
   * on the branch (onBase, see Tasks.startOnBase) also passes its `attachments`, `issues` and `otherProjects`, as
   * start() gets them.
   */
  async workOn({ branch, prompt, mainBranch, deps: choices, runDepChoice, focus, digest, model, purpose, attachments, issues, otherProjects } = {}) {
    const repo = this.repo;
    if (!prompt?.trim()) throw new Error('Describe what Claude should do on this branch');
    if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    if (branch === mainBranch) throw new Error(`Claude doesn't work on '${branch}' directly: make a new branch from it instead`);
    if (this.isRunning(branch)) throw new Error(`Claude is already working on '${branch}'`);
    const previous = this.jobs.get(branch);
    if (previous?.status === 'question') throw new Error(`Claude is waiting for your answer on '${branch}': answer it first`);
    const busy = this.folderBusy(branch);
    if (busy) throw new Error(busy);
    await repo.run(['worktree', 'prune'], { allowFail: true }); // forget folders that were deleted by hand
    const open = (await repo.worktrees()).find((w) => w.branch === branch);
    if (open) throw new Error(`'${branch}' is open in the folder ${open.path}, so Claude can't work on it from here`);

    const startSha = await repo.resolve(`refs/heads/${branch}`);
    const base = previous?.base ?? mainBranch ?? branch;
    let baseSha = previous?.baseSha ?? null;
    if (!baseSha && mainBranch) {
      const r = await repo.run(['merge-base', startSha, mainBranch], { allowFail: true });
      baseSha = r.stdout?.trim() || null;
    }
    const earlier = previous ? [...(previous.earlier ?? []), earlierTask(previous)] : [];
    const worktree = this.worktreeFor(branch);
    const deps = Array.isArray(choices)
      ? (choices.length ? await openCopies({ choices, branch, dataDir: this.dataDir, bringAlongFor: this.linkedItems }) : [])
      : await reopenCopies({ deps: previous?.deps, branch, dataDir: this.dataDir, bringAlongFor: this.linkedItems });
    await markMadeFor(deps, { from: repo.path, fromName: this.projectName(), branch, prompt: previous ? previous.originalPrompt ?? previous.prompt : prompt });
    try {
      await repo.run(['worktree', 'add', '--force', worktree, branch]);
    } catch (err) {
      await closeCopies(deps, { save: false, dropCreated: true });
      throw err;
    }
    await this.bringAlongInto(worktree);
    return this.launch({
      branch, base, baseSha: baseSha ?? startSha, startSha, kind: 'task', purpose, prompt: prompt.trim(), worktree, deps, focus, digest,
      followUp: true, earlier, model, runDepChoice, attachments, issues, otherProjects,
    });
  }

  /**
   * The person answered the question Claude stopped to ask on `branch` (`answer`; empty or `decide` lets Claude make
   * the choice itself). Claude carries on on the same branch: it resumes its saved conversation with the answer, or,
   * if that can't be picked up, gets the task again with every question and answer so far (see answerPrompt). The
   * questions and answers are kept on the job (`questions`), and the log goes on in the same file.
   * `talk`: what the person and Claude said about the question in the branch's chat before answering
   * ([{ role, text }]); Claude gets it with the answer, so it knows what was discussed.
   */
  async answer({ branch, answer, decide = false, talk = [], model } = {}) {
    const repo = this.repo;
    const previous = this.jobs.get(branch);
    if (this.isRunning(branch)) throw new Error(`Claude is already working on '${branch}'`);
    if (previous?.status !== 'question') throw new Error(`Claude isn't waiting for an answer on '${branch}'`);
    answer = String(answer ?? '').trim();
    if (!answer && !decide) throw new Error('Write an answer for Claude, or let Claude decide');
    if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}' any more`);
    const busy = this.folderBusy(branch);
    if (busy) throw new Error(busy);
    await repo.run(['worktree', 'prune'], { allowFail: true }); // forget folders that were deleted by hand
    const open = (await repo.worktrees()).find((w) => w.branch === branch);
    const worktree = this.ownOpenFolder(branch, open) ?? this.worktreeFor(branch);
    if (open && path.resolve(open.path) !== path.resolve(worktree)) {
      throw new Error(`'${branch}' is open in the folder ${open.path}, so Claude can't work on it from here`);
    }
    if (!open) await repo.run(['worktree', 'add', '--force', worktree, branch]);
    const startSha = await repo.resolve(`refs/heads/${branch}`);

    let sessionId = previous.sessionId ?? null;
    if (!sessionId && previous.log) sessionId = sessionFromLog(previous.log);
    const reply = answer || LET_CLAUDE_DECIDE;
    const talked = talkText(talk);
    const questions = [
      ...(previous.questions ?? []),
      {
        question: previous.question,
        pictures: previous.questionPictures?.length ? previous.questionPictures : undefined,
        answer: reply,
        decided: !answer,
        talk: talked || undefined,
        askedAt: previous.askedAt ?? previous.endedAt ?? null,
        answeredAt: Date.now(),
      },
    ];
    const job = {
      branch,
      base: previous.base,
      baseSha: previous.baseSha, // "changes since" still counts from where the task first started
      startSha,
      kind: 'task',
      purpose: previous.purpose,
      focus: previous.focus,
      digest: previous.digest,
      attachments: previous.attachments,
      issues: previous.issues,
      model: model !== undefined ? model : previous.model,
      originalPrompt: originalTask(previous),
      continuedFrom: previous.continuedFrom,
      followUp: previous.followUp,
      earlier: previous.earlier,
      worktree,
      attempts: previous.attempts,
      questions,
      log: previous.log,
      plan: previous.plan,
      time: previous.time, // the same attempt goes on: its time keeps adding up (Claude waiting for the answer not counted)
      resumeSession: sessionId,
      resumeFrom: ranOn(previous),
      deps: await reopenCopies({ deps: previous.deps, branch, dataDir: this.dataDir, bringAlongFor: this.linkedItems }),
    };
    job.prompt = answerPrompt({ ...job, prompt: originalTask(previous) });
    job.resumeText = sessionId ? answerMessage(job, reply, talked) : null;
    await this.bringAlongInto(worktree);
    return this.launch(job);
  }

  launch({ branch, base, baseSha, startSha, kind, mergeSource, purpose, prompt, originalPrompt, continuedFrom, worktree, attempts, questions, log, resumeSession, resumeText, resumeFrom, deps, focus, digest, followUp, earlier, attachments, otherProjects, model, plan, issues, runDepChoice, time }) {
    const env = this.envOf(this.repo?.path);
    // (Work carrying on on the branch keeps the choice made for its task only, see runDeps.js.)
    if (runDepChoice === undefined) runDepChoice = this.jobs.get(branch)?.runDepChoice ?? null;
    const job = {
      id: `${Date.now().toString(36)}`,
      branch,
      base,
      baseSha,
      startSha,
      kind,
      mergeSource,
      purpose,
      prompt,
      originalPrompt, // set when this job continues an unfinished one: the task as first asked
      continuedFrom, // …and the branch of that unfinished attempt, when it was another one (older records)
      // A new request on a branch that already had work ("Keep working on this branch", see workOn).
      followUp: followUp || undefined,
      // The earlier tasks done on this branch before this one, oldest first (see earlierTask).
      earlier: earlier?.length ? earlier : undefined,
      // Earlier, unfinished attempts at this task on this branch: [{ n, status, prompt, summary, log, … }].
      attempts: attempts?.length ? attempts : undefined,
      attempt: attempts?.length ? attempts.length + 1 : undefined,
      // Questions Claude stopped to ask on this task, with the person's answers: [{ question, answer, decided, … }].
      questions: questions?.length ? questions : undefined,
      question: undefined, // while waiting for an answer (status 'question'): what Claude asks
      questionPictures: undefined, // …the pictures it showed with it: [{ name, caption }] (in the evidence storage)
      askedAt: undefined, // …and when it asked
      // While continuing: the saved Claude conversation to pick up first, and the message that carries it on.
      resumeSession: resumeSession ?? undefined,
      resumeText: resumeText ?? undefined,
      resumeFrom: resumeFrom ?? undefined, // the account the conversation was last on: carried over if it is another now
      resumed: undefined, // true once Claude picked up its conversation, false when it had to start a fresh one
      status: 'running',
      startedAt: Date.now(),
      endedAt: null,
      activity: 'Starting Claude…',
      summary: null,
      // Claude's plan as last read from its checklist ({ steps: [{ text, done }], done, total }, see plan.js): the
      // progress bar. Work carrying on (after a question or an unfinished run) starts from the plan it had.
      plan: plan ?? undefined,
      // The task's own model and reasoning level ({ model, effort, by, why }, see cleanTaskModel in models.js); none:
      // what Settings has for "Building branches". Kept so continuing or answering a question uses it again.
      model: model ?? undefined,
      // What the run was started with ({ model, effort }, '' left to Claude Code) and the model Claude Code reported
      // using (its full name, e.g. claude-opus-…): shown next to the cost in the branch panel.
      ranWith: undefined,
      modelUsed: undefined,
      // The check at the end of the job (see codeSpaceCheck): which Code Space descriptions Claude's changes left out
      // of date, when its conversation was resumed once to fix them, and how that turn went.
      codeSpaceCheck: undefined,
      costUsd: null,
      usage: null, // the tokens Claude used: { input, cacheWrite, cacheRead, output, turns } (see usageOf)
      // Code Space (stage 4): the component the task was started from ("New task here"), and the map digest given to
      // Claude.
      // The person's other open projects when it started: Claude may say the task is meant for one (see belongsIn).
      otherProjects: otherProjects?.length ? otherProjects : undefined,
      focus: focus ?? undefined,
      digest: digest ?? undefined,
      // Files and pictures the person attached to the task: [{ id, name, size, type }] (see attachments.js).
      attachments: attachments?.length ? attachments : undefined,
      // The GitHub issues the task was made for ([{ number, url, title }], see issueFields in tasks.js): Claude is told
      // (see issuePrompt); kept so carrying on or answering a question tells it again.
      issues: issues?.length ? issues : undefined,
      worktree,
      // How the project's code runs (see projectEnv.js): for Claude's instructions and its process's environment.
      env: env ?? undefined,
      // With a conda environment or venv: the branch's own overlay environment for its extra packages (see
      // branchEnvs.js), and the packages in it when the job started (got ready first, see readyBranchEnv).
      overlay: this.branchEnvs && overlaysApply(env) ? this.branchEnvs.dir(branch) : undefined,
      overlayPackages: undefined,
      // The other projects this one uses, each in its own copy for this job (see deps.js), with what in this
      // project (or its environment) points at their own folders instead (npm link, editable installs, …), and how
      // each of them runs, for Claude's instructions.
      deps: deps?.length
        ? withLinks(deps.map((d) => ({ ...d, env: this.envOf(d.path) ?? undefined })), { work: worktree, own: this.repo?.path ?? null, envs: envFolders(env, this.repo?.path) })
        : undefined,
      // Which branch of each other project installed in this project's environment Claude's commands use (see
      // runDeps.js): the choice for this task only ({ [path]: branch | null }), and, once ready, what they run with
      // (`runDeps`, as a command's card records it), the copies to put on PYTHONPATH, and a warning if any.
      runDepChoice: runDepChoice && Object.keys(runDepChoice).length ? runDepChoice : undefined,
      runDeps: undefined,
      runDepRoots: undefined,
      // (What else points Claude's commands at them: NODE_OPTIONS, GOFLAGS, CARGO_HOME…, see runDepAdapters.js.)
      runDepEnv: undefined,
      runDepWarning: undefined,
      // (Relative path dependencies the job's folder can't reach, pointed where they lead from the project folder, see
      // pathDeps.js: { fixes, setups, via, warning }.)
      runDepPaths: undefined,
      // Carrying on after an answer: the same log goes on (it is opened for appending).
      log: log ?? path.join(this.dataDir, 'logs', `${branchSlug(branch)}-${Date.now()}.jsonl`),
    };
    // Where the time goes, counted as Claude works (see buildTime.js); carrying on after an answer goes on counting in
    // the same record, since it is the same attempt. Saved with the job; the timer itself only lives while it runs.
    job.timer = new BuildTimer(time ? JSON.parse(JSON.stringify(time)) : null);
    job.time = job.timer.time;
    this.jobs.set(branch, job);
    this.save();
    this.emit('job', job);
    // The console: a job carrying on in the same log (after an answer) starts with the steps already there.
    const old = this.consoles.get(branch);
    old?.tail?.stop();
    const steps = new StepLog();
    if (log && fs.existsSync(log)) stepsFromLog(log, { into: steps });
    this.consoles.set(branch, { jobId: job.id, steps, tail: null, live: null });
    this.emit('console', { branch, jobId: job.id, reset: true });
    this.startClaude(job);
    return job;
  }

  /**
   * Start Claude for a new `job`: with a conda environment or venv, the branch's own overlay environment is got ready
   * first (see readyBranchEnv), then the rest (see startClaudeNow).
   */
  startClaude(job) {
    if (!job.overlay || !this.branchEnvs) return this.startClaudeNow(job);
    this.readyBranchEnv(job)
      .catch(() => null)
      .then(() => {
        if (job.stopRequested) return this.finish(job, null, '');
        return this.startClaudeNow(job);
      })
      .catch((err) => {
        this.update(job, { status: 'failed', notStarted: true, summary: `Claude couldn't be started: ${err.message}` });
        this.save();
      });
    return undefined;
  }

  /**
   * Get the branch's own overlay environment ready before Claude starts on it (see BranchEnvs.ensure): a branch whose
   * dependency list already adds packages (work carrying on, a later task) finds them installed there, first on its
   * PATH. What was done shows as a step in the branch's console (and a line in the job's log); if it fails, Claude
   * starts with the person's environment, and makes or fixes the overlay itself as its instructions say.
   */
  async readyBranchEnv(job) {
    const said = [];
    let out = '';
    const got = await this.branchEnvs.ensure(job.branch, {
      say: (text) => {
        said.push(text);
        this.update(job, { activity: text.replace(/^Branch Space: /, '') });
      },
      output: (chunk) => {
        out = (out + chunk).slice(-20000);
      },
    });
    // (So the overlay a task makes itself is known to be this branch's, and goes with it.)
    this.branchEnvs.claim(job.branch);
    job.overlayPackages = got?.overlay ? got.packages.map((p) => p.spec) : undefined;
    if (!said.length) return;
    const text = [...said, out.trim()].filter(Boolean).join('\n');
    try {
      fs.appendFileSync(job.log, JSON.stringify({ type: 'branch-space', text }) + '\n');
    } catch {
      /* the log is only for the person to read */
    }
    const con = this.consoles.get(job.branch);
    if (con?.jobId === job.id) {
      const step = con.steps.push({ id: `branch-env-${Date.now().toString(36)}`, kind: 'ran', tool: 'Bash', title: "Getting this branch's own packages ready (Branch Space)", command: `# ${job.overlay}`, running: undefined });
      con.steps.setOutput(step, text, !!got?.error);
      this.emit('console', { branch: job.branch, jobId: job.id, steps: [step], dropped: con.steps.dropped });
    }
    this.save();
  }

  /**
   * Start Claude for `job`, with the other projects installed in this project's environment on the branches
   * chosen for its branch or task (see runDeps.js): copies of chosen branches are got ready first, so its commands
   * (and its tests) run against them; with none chosen, Claude starts at once, and what it runs with is noted after.
   * A chosen branch that can't be got ready doesn't stop the work: the branch's panel and Claude are told plainly.
   */
  startClaudeNow(job) {
    const rd = this.runDeps;
    if (!rd) return this.spawnClaude(job);
    // (Projects the task has a copy of its own of come first already, see deps.js.)
    const skip = (job.deps ?? []).map((d) => d.path);
    // (Detected in the job's own folder: its node_modules, package.json, go.mod, go.work, Cargo.toml.)
    // (The task's own copies of other projects: relative path dependencies into them lead to those copies, see pathDeps.js.)
    const copies = (job.deps ?? []).filter((d) => d.copy).map((d) => ({ path: d.path, copy: d.copy, name: d.name, use: d.branch ?? null }));
    const opts = { skip, folder: job.worktree ?? null, copies };
    let planned = [];
    try {
      planned = rd.plan(job.branch, job.runDepChoice ?? null, opts);
    } catch {
      /* none */
    }
    // (Relative path dependencies the job's folder can't reach are pointed where they lead from the project folder,
    // before Claude starts: its commands need that from the first one.)
    const paths = job.worktree ? rd.pathFixes(job.worktree, copies).length > 0 : false;
    if (!planned.length && !paths) return this.spawnClaude(job);
    const ready = (p) => {
      job.runDeps = p.used.length ? p.used : undefined;
      job.runDepRoots = p.roots?.length ? p.roots : undefined;
      job.runDepEnv = p.env ?? undefined;
      job.runDepWarning = p.warning ?? undefined;
      job.runDepPaths = p.paths ?? undefined;
      rd.noteRan(job.branch, p.used);
    };
    if (!planned.some((d) => d.use) && !paths) {
      job.runDeps = planned;
      this.spawnClaude(job);
      rd.prepare(job.branch, job.runDepChoice ?? null, opts)
        .then((p) => {
          ready(p);
          this.save();
          this.emit('job', job);
        })
        .catch(() => null);
      return undefined;
    }
    this.update(job, { activity: 'Getting the other projects ready…' });
    rd.prepare(job.branch, job.runDepChoice ?? null, opts)
      .then(ready, (err) => {
        job.runDeps = planned.length ? planned : undefined;
        job.runDepWarning = `${err.message} Claude's commands use the other projects' own folders as they are instead.`;
      })
      .then(() => {
        this.save();
        if (job.stopRequested) return this.finish(job, null, '');
        return this.spawnClaude(job);
      })
      .catch((err) => {
        this.update(job, { status: 'failed', notStarted: true, summary: `Claude couldn't be started: ${err.message}` });
        this.save();
      });
    return undefined;
  }

  /**
   * A continued `job` is about to resume its conversation on `account`, the account the project uses now. When the
   * conversation was last on another account (`job.resumeFrom`), Claude Code there can't find it, so it is copied over
   * from that account's settings folder first (see carryConversation.js); the job's log says so, or why it couldn't
   * be, in which case Claude starts a fresh conversation as usual when the resume doesn't work. `sessionId` and `from`:
   * another conversation and the account it was on (after a command Claude handed over, see handOver).
   */
  carryConversationTo(job, account, { sessionId = job.resumeSession, from = job.resumeFrom } = {}) {
    const carried = carryToAccount({ sessionId, cwd: job.worktree, from, to: account, byId: accountById });
    if (!carried) return;
    try {
      fs.appendFileSync(job.log, JSON.stringify({ type: 'branch-space', text: carried.text }) + '\n');
    } catch {
      /* the log is only for the person to read */
    }
  }

  /**
   * Run Claude for `job`. A continued job first resumes its saved conversation (`resumeSession`) with `resumeText`;
   * if Claude can't pick it up (it stops without doing anything, e.g. the conversation file is gone), it starts
   * again, fresh, with the full task (`job.prompt`), in the same branch and log.
   */
  spawnClaude(job) {
    // After a command Claude handed over (see handOver): its conversation goes on with the result, or, if it can't be
    // picked up, a fresh one gets the task with the result.
    const handOver = job.handOverResume ?? null;
    const resuming = handOver ? !!handOver.session : !!job.resumeSession && job.resumed === undefined;
    const session = handOver ? handOver.session : job.resumeSession;
    const input = handOver ? (handOver.session ? handOver.text : `${job.prompt}\n\n${handOver.text}`) : resuming ? job.resumeText : job.prompt;
    // Files the person attached: Claude may read their folder, and is told where each one is.
    const attached = attachmentsPrompt(this.dataDir, job.attachments, { intro: 'The person attached these files to the task' });
    // Where the task's pictures, GIFs and other big evidence go: Branch Space's storage, outside the project.
    let evidence = null;
    if (job.kind === 'task') {
      evidence = evidenceStore(this.dataDir, job.branch);
      try {
        fs.mkdirSync(evidence, { recursive: true });
      } catch {
        evidence = null;
      }
    }
    // Where results of long runs worth keeping go: the branch's results folder, which outlasts the job's folder.
    let outputs = outputsDir(this.dataDir, job.branch);
    try {
      fs.mkdirSync(outputs, { recursive: true });
    } catch {
      outputs = null;
    }
    // A project installed editable from the person's own folder loads this folder's code instead (see ownImports.js).
    const imports = this.importsOf(job);
    // (The project's name for the Branch Space tag in commits made in other projects' copies, unless turned off.)
    const tagAs = this.tagsOn ? this.projectName() : null;
    const vars = this.varsOf();
    // (The person's variables may name the project folder by an absolute path: Claude is told, see mainPaths.js.)
    const paths = this.pathsOf(job, vars);
    // (While Settings lets Claude choose a model for each task, its suggested tasks may name one, see suggestionRules.)
    const models = job.kind === 'task' ? this.suggestionModels() : null;
    const prompt = systemPrompt(job, { evidence, outputs, imports, project: tagAs, vars, paths, models, codeSpaceUpkeep: readCodeSpaceUpkeep(this.dataDir) });
    // Work carrying on in a new folder: its plan is put back, so Claude goes on ticking it off.
    restorePlan(job.worktree, job.plan);
    job.planSeen = undefined;
    const args = [
      '-p',
      ...(attached ? ['--add-dir', attachmentsDir(this.dataDir)] : []),
      ...(evidence ? ['--add-dir', evidence] : []),
      ...(outputs ? ['--add-dir', outputs] : []),
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', 'acceptEdits',
      '--allowedTools', ALLOWED_TOOLS,
      // (No timers or watchers to wake itself later: a pending one keeps the process open after the work is done, and
      // long commands are handed over instead. See NO_TIMER_TOOLS.)
      '--disallowedTools', NO_TIMER_TOOLS,
      // (A hook that turns down Bash commands that detach or wait in a loop, see jobHook.js.)
      '--settings', jobSettings(),
      '--append-system-prompt', attached ? `${prompt}\n\n${attached}` : prompt,
    ];
    if (resuming) args.push('--resume', session);
    job.gotWork = false;
    this.waitCounters.delete(job); // a new run of Claude counts afresh
    // Conflict fixes (and other work not from a task) use the Settings choice; a task its own, when it has one.
    const own = job.kind === 'task' ? job.model ?? null : null;
    job.ranWith = chosenModel('build', own);
    const account = accountFor(this.repo?.path ?? null);
    if (resuming) this.carryConversationTo(job, account, handOver ? { sessionId: session, from: ranOn(job) } : {});
    const child = spawnClaude(args, { cwd: job.worktree, input, env: this.jobEnv(job, imports), use: 'build', project: this.repo?.path ?? null, model: own, account });
    this.children.set(job.branch, child);
    // The Claude account this run uses (looked up as it started; choosing another one later doesn't change it).
    if (child.account) job.account = child.account;
    const log = fs.createWriteStream(job.log, { flags: 'a' });
    const tail = this.followRunFolder(job);

    let stderr = '';
    child.stdout.on('data', (chunk) => log.write(chunk));
    eachLine(child.stdout, (line) => this.onEvent(job, line));
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
      log.write(JSON.stringify({ type: 'stderr', text: String(chunk) }) + '\n');
    });
    let startError = null;
    child.on('error', (err) => {
      startError = err;
      // (Also its summary: the process then ends with a bare exit code, which says nothing.)
      const text = claudeStartError(err);
      this.update(job, { activity: text, summary: text });
    });
    child.on('exit', () => {
      clearTimeout(child.idleTimer);
      // Stopped (or ended once done, see noteIdle): tools Claude started (a test run, say) may still hold its output
      // open; don't wait for them.
      if (job.stopRequested || child.endedIdle) {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }
    });
    child.on('close', (code) => {
      clearTimeout(child.idleTimer);
      if (this.children.get(job.branch) === child) this.children.delete(job.branch);
      this.closeWaits(job);
      // (Not when the usage limit turned it away, or it isn't signed in: a fresh conversation would only run into the
      // same, and lose this one.)
      const turnedAway = job.usageLimit || job.signedOut;
      if (resuming && !job.gotWork && !startError && !job.stopRequested && !turnedAway && !handOver?.once) {
        // The conversation couldn't be picked up: carry on with the task in a fresh one instead.
        log.end(JSON.stringify({ type: 'branch-space', text: 'Could not resume the earlier conversation; starting a fresh one.', stderr: stderr.trim() || null }) + '\n');
        job.timer?.pause('setup'); // starting Claude again is getting ready, not work
        // (After a hand-over, the fresh conversation gets the task with the command's result.)
        if (handOver) job.handOverResume = { session: null, text: handOver.text };
        this.update(job, { ...(handOver ? {} : { resumed: false }), summary: null, costUsd: null, usage: null, claudeError: undefined, activity: 'Starting a fresh conversation with the task…' });
        this.save();
        log.on('close', () => {
          if (!job.stopRequested) return this.spawnClaude(job);
          this.finish(job, code, stderr).catch(() => {}); // stopped meanwhile: wind up instead of starting again
        });
        return;
      }
      if (resuming && !handOver) this.update(job, { resumed: !turnedAway || job.gotWork ? true : undefined });
      job.handOverResume = undefined;
      // Still open a while after the usage limit stopped it, so it was ended (see watchUsageLimit in claude.js).
      if (child.usageLimitEnded) log.write(JSON.stringify({ type: 'branch-space', text: 'Claude stayed open after its usage limit stopped it, so Branch Space ended it (and what it had left running) to wrap up.' }) + '\n');
      // Its turn ended, but it stayed open with nothing running that would wake it (see noteIdle), so it was ended.
      if (child.endedIdle) log.write(JSON.stringify({ type: 'branch-space', text: `Claude was left waiting on a background command after its final message, with nothing running that would wake it, so Branch Space ended it after ${took(this.idleAfterResultMs)}.` }) + '\n');
      // The last live output stays readable after the folder is gone, also after a restart (see stepsFromLog).
      const live = this.unfollowRunFolder(job, tail);
      if (live) log.write(JSON.stringify({ type: LIVE_EVENT, file: live.file, text: live.text }) + '\n');
      if (child.endedIdle) job.leftWaiting = true;
      // (Ended once idle: its exit code is the signal's, not a failure; its result still says whether it went wrong.)
      // (Once the log is written out: a command handed over goes on in the same log.)
      log.end(() => {
        this.afterClaude(job, child.endedIdle ? 0 : code, stderr).catch((err) => {
          this.update(job, { status: 'failed', summary: `${job.summary ?? ''}\n\n${err.message}`.trim() });
          this.save();
        });
      });
    });
  }

  /**
   * Claude's process ended. When its final message hands a command over (a RUN-AFTER line, see handOver.js), Branch
   * Space runs it and resumes Claude with the result (see handOver), at most maxHandOvers times per job; a further
   * one is not run, and the job ends unfinished, saying so. Otherwise (and when stopped, out of usage or failed) the
   * job wraps up (see finish).
   */
  async afterClaude(job, code, stderr) {
    // The turn resumed for the Code Space check (see codeSpaceCheck) has ended: the job wraps up as its own turn ended.
    if (job.codeSpaceCheck && !job.codeSpaceCheck.endedAt) return this.afterCodeSpaceCheck(job, code, stderr);
    const command = !job.stopRequested && !job.usageLimit && code === 0 && !job.claudeError ? runAfterCommand(job.summary) : null;
    if (command) {
      if ((job.handOvers?.length ?? 0) < this.maxHandOvers && job.worktree && fs.existsSync(job.worktree)) {
        job.leftWaiting = undefined; // (its turn ended with a hand-over: it was waiting for that)
        return this.handOver(job, command);
      }
      job.handOverRefused = command;
    }
    if (!command && (await this.codeSpaceCheck(job, code))) return;
    return this.finish(job, code, stderr);
  }

  /**
   * The check at the end of a job, in a project with a Code Space map (see staleAfterJob): when Claude's changes left
   * descriptions out of date, or pointing at code it removed, its conversation is resumed once with the list (see
   * staleNudgeMessage), to reword, confirm or remove them and commit; the fingerprints are stamped after that turn as
   * after any (see finish). Only after a turn that ended well and finished the work (not one that asks a question,
   * hands a command over, was stopped or ran out of usage), and at most once per job. Resolves true when Claude was
   * resumed. The job keeps a record (`codeSpaceCheck`), its log and the branch panel's console say why.
   */
  async codeSpaceCheck(job, code) {
    if (job.codeSpaceCheck || job.stopRequested || job.usageLimit || job.signedOut || job.claudeError || code !== 0) return false;
    // Paused in Settings → Project → Code Space: no extra turn (the fingerprints are still stamped, see finish).
    if (!readCodeSpaceUpkeep(this.dataDir)) return false;
    if (job.leftWaiting || job.handOverRefused || !job.sessionId || !job.worktree || !fs.existsSync(job.worktree)) return false;
    if (job.kind === 'task' && questionFrom(job.summary)) return false; // (carries on after the answer, checked then)
    const { stdout: unmerged } = await git(['diff', '--name-only', '--diff-filter=U'], { cwd: job.worktree, allowFail: true });
    if (unmerged.trim()) return false;
    const entries = await staleAfterJob({ cwd: job.worktree, from: job.startSha ?? job.baseSha }).catch(() => []);
    if (!entries.length) return false;
    const listed = entries.map((e) => `${e.symbol ? `${e.file}#${e.symbol}` : e.file}: ${e.status === 'gone' ? 'no longer in the code' : 'may be out of date'}`);
    job.codeSpaceCheck = { at: Date.now(), count: entries.length, entries: entries.slice(0, 100), summary: job.summary, costUsd: job.costUsd, usage: job.usage };
    const text = `Claude's changes left ${entries.length} Code Space description${entries.length === 1 ? '' : 's'} out of date or pointing at code that is gone, so Branch Space resumes it once to update, confirm or remove them.`;
    try {
      fs.appendFileSync(job.log, JSON.stringify({ type: 'branch-space', text, entries: listed }) + '\n');
    } catch {
      /* the log is only for the person to read */
    }
    // The console: a step of its own, saying why there is one more turn.
    const step = { id: `code-space-check-${job.id}`, title: 'Code Space check after Claude\'s turn (Branch Space)', output: `${text}\n\n${listed.join('\n')}` };
    const con = this.consoles.get(job.branch);
    if (con?.jobId === job.id) {
      const shown = con.steps.push({ id: step.id, kind: 'ran', title: step.title });
      con.steps.setOutput(shown, step.output, false);
      this.emit('console', { branch: job.branch, jobId: job.id, steps: [shown], dropped: con.steps.dropped });
    }
    try {
      fs.appendFileSync(job.log, JSON.stringify({ type: STEP_EVENT, step }) + '\n');
    } catch {
      /* the log is only for the person to read */
    }
    // (Only its own conversation: if it can't be picked up, the check is let go rather than redoing the task.)
    job.handOverResume = { session: job.sessionId, text: staleNudgeMessage(entries), once: true };
    job.timer?.pause('setup'); // starting Claude again is getting ready, not work
    this.update(job, { codeSpaceCheck: { ...job.codeSpaceCheck }, summary: null, claudeError: undefined, activity: `Resuming Claude to update ${entries.length} out-of-date Code Space description${entries.length === 1 ? '' : 's'}…` });
    this.save();
    this.spawnClaude(job);
    return true;
  }

  /**
   * The turn resumed for the Code Space check has ended: the job wraps up with its own turn's final message (the one
   * before the check) as its summary, and that turn's cost and usage plus the check's. However the check's turn went
   * (it failed, ran out of usage), the work was done before it: what it left is noted, and descriptions still out of
   * date stay so (Code Space's "Update out-of-date descriptions…" covers them). Stopping Claude still stops the job.
   */
  async afterCodeSpaceCheck(job, code, stderr) {
    const check = job.codeSpaceCheck;
    const went = job.stopRequested ? 'stopped' : code === 0 && !job.claudeError && !job.usageLimit ? 'done' : 'failed';
    const add = (a, b) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));
    const usage = check.usage && job.usage
      ? Object.fromEntries(Object.keys({ ...check.usage, ...job.usage }).map((k) => [k, add(check.usage[k], job.usage[k])]))
      : check.usage ?? job.usage ?? null;
    const note = went === 'done'
      ? 'The Code Space check turn ended; the fingerprints of the descriptions Claude updated are stamped as the job wraps up.'
      : went === 'stopped'
        ? 'Claude was stopped during the Code Space check turn.'
        : `The Code Space check turn did not end well${job.summary ? ` (${String(job.summary).slice(0, 300)})` : ''}; the work before it is kept and descriptions still out of date stay so.`;
    try {
      fs.appendFileSync(job.log, JSON.stringify({ type: 'branch-space', text: note }) + '\n');
    } catch {
      /* the log is only for the person to read */
    }
    job.codeSpaceCheck = { ...check, endedAt: Date.now(), went, summary: undefined, costUsd: undefined, usage: undefined };
    // (Its own turn ended well, or there would have been no check: a failure, or a usage limit, in this extra turn
    // doesn't undo that. The limit still counts for what comes next, see the 'usage-limit' event.)
    this.update(job, {
      codeSpaceCheck: job.codeSpaceCheck,
      summary: check.summary,
      costUsd: add(check.costUsd, job.costUsd),
      usage,
      claudeError: undefined,
      usageLimit: undefined,
      signedOut: undefined,
    });
    job.leftWaiting = undefined;
    return this.finish(job, went === 'stopped' ? null : 0, went === 'failed' ? stderr : '');
  }

  /**
   * Run the command Claude handed over at the end of its turn (`command`) in the job's folder, with the environment
   * its own commands get, as a step of the job: the branch panel's console shows it running, with its live output
   * (written to a log in the run folder, see console.js), and "Stop Claude" ends it. Then Claude's conversation is
   * resumed with the exit code, the end of the output and the log's path (see handOverMessage). The job keeps a
   * record of each one (`handOvers`); it stays running until the last command and Claude's turn after it ended.
   */
  async handOver(job, command) {
    if (job.stopRequested) return this.finish(job, null, '');
    const n = (job.handOvers?.length ?? 0) + 1;
    const max = this.maxHandOvers;
    const folder = prepareRunFolder(job.worktree);
    const slug = branchSlug(job.branch);
    const log = folder ? path.join(folder, `run-after-${n}.log`) : path.join(this.dataDir, 'logs', `${slug}-run-after-${n}-${Date.now()}.log`);
    const record = { n, command, startedAt: Date.now(), log };
    const short = command.length > 120 ? `${command.slice(0, 119)}…` : command;
    this.update(job, { handOvers: [...(job.handOvers ?? []), record], activity: `Running \`${short}\` after Claude's turn (${n} of ${max})…` });
    this.save();
    const note = (text) => {
      try {
        fs.appendFileSync(job.log, JSON.stringify({ type: 'branch-space', text }) + '\n');
      } catch {
        /* the log is only for the person to read */
      }
    };
    note(`Claude handed over a long command; Branch Space runs it after its turn (${n} of ${max}): ${command}`);
    // The console: a step of its own, running, with the live output of its log.
    const stepId = `run-after-${job.id}-${n}`;
    const title = `Run after Claude's turn (Branch Space, ${n} of ${max})`;
    const con = this.consoles.get(job.branch);
    const step = con?.jobId === job.id ? con.steps.push({ id: stepId, kind: 'ran', tool: 'Bash', title, command, running: true }) : null;
    if (step) this.emit('console', { branch: job.branch, jobId: job.id, steps: [step], dropped: con.steps.dropped });
    const tail = this.followRunFolder(job);
    // Where the time goes: as a command Claude ran (see buildTime.js).
    job.timer?.event({ type: 'assistant', message: { content: [{ type: 'tool_use', id: stepId, name: 'Bash', input: { command } }] } });

    const env = this.commandEnv(job);
    const hider = makeHider(secretsToHide(this.varsOf()));
    let ran;
    try {
      const { child, done } = runCommand(command, {
        cwd: job.worktree,
        env,
        shell: process.platform === 'win32' ? null : pickShell(env) ?? '/bin/sh',
        log,
        timeoutMs: this.handOverTimeoutMs,
        hide: (b) => hider.push(b),
        flush: () => hider.flush(),
      });
      this.handOverRuns.set(job.branch, child);
      ran = await done;
      if (this.handOverRuns.get(job.branch) === child) this.handOverRuns.delete(job.branch);
    } catch (err) {
      ran = { code: null, signal: null, timedOut: false, error: err.message, ms: Date.now() - record.startedAt, output: '' };
    }
    const stopped = !!job.stopRequested;
    job.timer?.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: stepId }] } });
    job.timer?.pause('setup');
    this.unfollowRunFolder(job, tail);
    const ended = endedText({ ...ran, stopped, timeoutMs: this.handOverTimeoutMs });
    // The full log is kept with the job's log (the run folder goes with the job's folder).
    let kept = null;
    if (folder) {
      kept = path.join(this.dataDir, 'logs', `${slug}-run-after-${n}-${record.startedAt}.log`);
      try {
        fs.copyFileSync(log, kept);
      } catch {
        kept = null;
      }
    }
    const failed = stopped || ran.timedOut || !!ran.error || ran.code !== 0;
    Object.assign(record, { endedAt: Date.now(), exitCode: ran.code, signal: ran.signal ?? undefined, timedOut: ran.timedOut || undefined, error: ran.error ?? undefined, stopped: stopped || undefined, kept: kept ?? undefined });
    const shown = `${ran.output.replace(/\s+$/, '')}${ran.output.trim() ? '\n' : ''}(${ended} It took ${took(ran.ms)}.)`;
    if (step) {
      con.steps.setOutput(step, shown, failed);
      this.emit('console', { branch: job.branch, jobId: job.id, steps: [step], dropped: con.steps.dropped });
    }
    try {
      fs.appendFileSync(job.log, JSON.stringify({ type: STEP_EVENT, step: { id: stepId, tool: 'Bash', title, command, output: shown, error: failed || undefined } }) + '\n');
    } catch {
      /* the log is only for the person to read */
    }
    note(`The handed-over command ended. ${ended} It took ${took(ran.ms)}.${kept ? ` Its full log: ${kept}` : ''}`);
    this.update(job, { handOvers: [...job.handOvers] });
    this.save();
    if (job.stopRequested) return this.finish(job, null, '');
    // Claude goes on in its own conversation with the result.
    const text = handOverMessage({ command, n, max, ran: { ...ran, timeoutMs: this.handOverTimeoutMs }, output: ran.output, log });
    job.handOverResume = { session: job.sessionId ?? null, text };
    job.timer?.pause('setup'); // starting Claude again is getting ready, not work
    // (The resumed turn has the last word: if it fails without one, the job says why, not the turn that handed this over.)
    this.update(job, { summary: null, claudeError: undefined, activity: `Resuming Claude with the result of \`${short}\`…` });
    return this.spawnClaude(job);
  }

  /**
   * The environment a command Claude handed over runs with: the one Claude's own commands get (see jobEnv), with the
   * same Claude account, without what only Claude Code reads (the output filter it runs its commands through).
   */
  commandEnv(job) {
    const env = { ...withoutInternalEnv(), ...this.jobEnv(job), ...accountEnv(accountById(job.account?.id ?? 'default')) };
    for (const key of ['CLAUDE_CODE_SHELL_PREFIX', 'CLAUDE_CODE_SHELL', HIDE_NAMES, HIDE_SHELL, HIDE_PREFIX]) delete env[key];
    if (process.env.BRANCH_SPACE_USE_API_KEY !== '1') {
      delete env.ANTHROPIC_API_KEY;
      delete env.ANTHROPIC_AUTH_TOKEN;
    }
    return env;
  }

  /**
   * Follow the log files long commands write in the job's RUN_FOLDER (see server/console.js), sending new lines to
   * the page as 'console' events. Returns the LiveTail, or null.
   */
  followRunFolder(job) {
    const con = this.consoles.get(job.branch);
    if (!con || con.jobId !== job.id) return null;
    if (con.tail) return con.tail;
    const folder = prepareRunFolder(job.worktree);
    if (!folder) return null;
    const tail = new LiveTail(folder);
    tail.on('output', (live) => this.emit('console', { branch: job.branch, jobId: job.id, live }));
    con.tail = tail.start();
    return tail;
  }

  /** Stop following the job's log files; returns the last live output kept (or null). */
  unfollowRunFolder(job, tail) {
    if (!tail) return null;
    tail.stop();
    const live = tail.snapshot();
    const con = this.consoles.get(job.branch);
    if (con?.tail === tail) {
      con.tail = null;
      con.live = live;
    }
    return live;
  }

  /**
   * Extra environment for Claude's process: the project's own environment (a conda environment or venv first on PATH,
   * see envProcess()), this project's own copy (when it is installed editable from the person's folder, see
   * ownImports.js) and the other projects' copies first on PYTHONPATH, and the `branch-space` command on PATH. Then
   * the person's own variables for the project (see projectVars.js), which win, except that their PATH and PYTHONPATH
   * folders come after those put first here, and what Claude itself reads (its account) is left to Claude.
   */
  jobEnv(job, imports = null) {
    // (The task's own copies of other projects first, then the chosen branches of those installed in the environment.)
    const extra = [...importRoots(job.deps), ...(job.runDepRoots ?? [])];
    // (The branch's own overlay environment first, once it is there: see readyBranchEnv.)
    const overlay = job.overlay && fs.existsSync(overlayPython(job.overlay)) ? job.overlay : null;
    const env = { ...envProcess(job.env, process.env, { overlay }), ...(extra.length ? { PYTHONPATH: [...extra, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) } : {}) };
    imports ??= this.importsOf(job);
    if (imports?.roots?.length) Object.assign(env, importEnv(imports.roots, { PYTHONPATH: env.PYTHONPATH ?? process.env.PYTHONPATH }));
    try {
      env.PATH = [commandFolder(this.dataDir, BIN_SCRIPT), env.PATH ?? process.env.PATH].filter(Boolean).join(path.delimiter);
    } catch {
      /* without it, Claude can still edit the descriptions; fingerprints are stamped after the job anyway */
    }
    // (Secret values are hidden in what Claude's commands print back to it, see hideOutput.js.)
    const vars = this.varsOf();
    // (What points Claude's commands at other projects' chosen branches goes on top: see runDepAdapters.js.)
    return hideSecretsEnv(withDepEnv(withVars(env, vars, { claude: true }), job.runDepEnv ?? null), vars, { dataDir: this.dataDir });
  }

  /**
   * Whether Python in job's folder would load this project's package from the person's own project folder, and the
   * job folder's own folders that fix it (see ownImports.js): { roots, warning, names }.
   */
  importsOf(job) {
    return ownImports({ env: job.env ?? null, projectPath: this.repo?.path ?? null, folder: job.worktree });
  }

  /**
   * The absolute paths in the person's variables (`vars`) that point into the project folder or another branch's copy
   * instead of job's own folder (see mainPaths.js).
   */
  pathsOf(job, vars = null) {
    return mainPaths({ vars: vars ?? this.varsOf(), folder: job.worktree, projectPath: this.repo?.path ?? null, dataDir: this.dataDir, envPrefixes: envPrefixes(job.env ?? null, this.repo?.path ?? null, { folder: job.worktree }) });
  }

  /**
   * A command Claude ran that names the own folder of a project this one uses, not its copy: counted on that dep
   * (`touchedOwn`), so the branch's card can say so (see depText() in web/src/linked.js).
   */
  noteOwnFolder(job, part) {
    if (!job.deps?.length || part.name !== 'Bash') return;
    const command = String(part.input?.command ?? '');
    for (const d of job.deps) {
      if (namesOwnFolder(command, d)) d.touchedOwn = (d.touchedOwn ?? 0) + 1;
    }
  }

  /**
   * Read Claude's plan again when its checklist changed (see server/plan.js), and keep it on the job for the progress
   * bar. Called on each event of Claude's stream, so a step ticked off shows soon after.
   */
  notePlan(job) {
    const read = readPlanIfChanged(job.worktree, job.planSeen);
    if (!read) return;
    job.planSeen = read.mtimeMs;
    if (read.plan) this.update(job, { plan: { ...read.plan, updatedAt: Date.now() } });
  }

  /**
   * Count the background commands Claude starts and how often it is woken after its first result (see
   * backgroundWaits.js). On a pile-up (many wake-ups, or a timer), the app log gets one warning and the job a flag (`backgroundWaits`: the
   * counts and any timer Claude set, named in the unfinished reason if it is ended idle, see unfinishedByBranchSpace);
   * the flag's counts keep up while it goes on. A very high number of commands alone only gets one info line.
   */
  noteWaits(job, ev) {
    let waits = this.waitCounters.get(job);
    if (!waits) this.waitCounters.set(job, (waits = new BackgroundWaits()));
    if (!waits.event(ev)) return;
    if (!waits.manyLogged && manyTasks(waits.counts())) {
      waits.manyLogged = true;
      appendLog({ source: 'jobs', level: 'info', text: manyTasksInfo(job.branch, waits.counts()) });
    }
    if (!tooManyWaits(waits.counts())) return;
    const flag = waitsFlag(waits.counts());
    const first = !job.backgroundWaits;
    // (Not on every event of a runaway run: the flag moves on every 10th command or wake-up, and the first time.)
    // (A timer Claude set to wake itself is always noted at once.)
    const newTimer = (flag.timers?.length ?? 0) > (job.backgroundWaits?.timers?.length ?? 0);
    if (!first && !newTimer && flag.tasks + flag.wakeUps - job.backgroundWaits.tasks - job.backgroundWaits.wakeUps < 10) return;
    if (first) appendLog({ source: 'jobs', level: 'warn', text: waitsWarning(job.branch, flag) });
    this.update(job, { backgroundWaits: flag });
    this.save();
  }

  /** The flag's counts exactly, when Claude's process ends (noteWaits moves them only every few). */
  closeWaits(job) {
    const waits = this.waitCounters.get(job);
    this.waitCounters.delete(job);
    const flag = waits && job.backgroundWaits ? waitsFlag(waits.counts()) : null;
    if (flag && (flag.tasks > job.backgroundWaits.tasks || flag.wakeUps > job.backgroundWaits.wakeUps)) this.update(job, { backgroundWaits: flag });
  }

  /**
   * The safety net for a Claude left waiting after its turn: once its turn ended with a result, Claude did nothing
   * after it for idleAfterResultMs, and no background command it started is still running (none was, or the last one
   * ended without waking it; see BackgroundWaits.idle), its process is ended the way "Stop" ends it. The job then
   * wraps up as unfinished, saying it was left waiting on a background command (see finish), unless its final message
   * handed a command over, which is run as usual (see afterClaude). A job whose background command still runs keeps
   * waiting for it. Called on each event of Claude's stream.
   */
  noteIdle(job) {
    const child = this.children.get(job.branch);
    if (!child) return;
    clearTimeout(child.idleTimer);
    child.idleTimer = null;
    const waits = this.waitCounters.get(job);
    // (Not when stopping, nor after the usage limit: that has its own wait, see watchUsageLimit in claude.js.)
    if (!waits?.idle || job.stopRequested || job.usageLimit || child.endedIdle) return;
    if (child.exitCode !== null || child.signalCode !== null) return; // already ending by itself
    child.idleTimer = setTimeout(() => this.endIdle(job, child), this.idleAfterResultMs);
    child.idleTimer.unref?.();
  }

  /** Ends a Claude left waiting after its turn (see noteIdle): politely, and for sure a little later, as stop() does. */
  endIdle(job, child) {
    child.idleTimer = null;
    if (this.children.get(job.branch) !== child || job.stopRequested || child.exitCode !== null || child.signalCode !== null) return;
    if (!this.waitCounters.get(job)?.idle) return;
    child.endedIdle = true;
    this.update(job, { activity: 'Claude was left waiting on a background command; ending it to wrap up…' });
    child.kill('SIGTERM');
    const force = setTimeout(() => {
      if (this.children.get(job.branch) === child) child.kill('SIGKILL');
    }, 5000);
    force.unref?.();
  }

  onEvent(job, line) {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    this.notePlan(job);
    this.noteWaits(job, ev);
    this.noteIdle(job);
    // Where the time goes: running totals on the job (see buildTime.js).
    job.timer?.event(ev);
    // The console: what Claude ran and its output (tool_result events come in `user` messages).
    const con = this.consoles.get(job.branch);
    if (con?.jobId === job.id) {
      const changed = con.steps.add(ev);
      if (changed.length) this.emit('console', { branch: job.branch, jobId: job.id, steps: changed, dropped: con.steps.dropped });
    }
    if (ev.type === 'assistant') {
      job.gotWork = true;
      for (const part of ev.message?.content ?? []) {
        if (part.type === 'text' && part.text.trim()) {
          this.update(job, { activity: part.text.trim().slice(0, 400) });
        } else if (part.type === 'tool_use') {
          this.noteOwnFolder(job, part);
          this.update(job, { activity: plainToolActivity(part) });
        }
      }
    } else if (ev.type === 'system' && ev.subtype === 'init') {
      // The session id lets a chat about the branch continue this conversation later.
      this.update(job, { authSource: ev.apiKeySource ?? null, sessionId: ev.session_id ?? job.sessionId ?? null, modelUsed: ev.model ?? job.modelUsed ?? undefined });
    } else if (ev.type === 'result') {
      this.update(job, {
        summary: (ev.is_error ? plainClaudeError(ev.result) : ev.result) ?? null,
        costUsd: ev.total_cost_usd ?? null,
        usage: usageOf(ev),
        claudeError: ev.is_error || undefined,
        // Its account isn't signed in (any more): the job ends as 'signedout' (see finish).
        signedOut: signedOutOf(ev) ? { at: Date.now(), account: job.account ?? null } : undefined,
      });
    }
    // Claude's usage limit stopped it: noted at once, not only when its process ends (it may stay open, see claude.js).
    const hit = usageLimitOf(ev);
    if (hit) this.noteUsageLimit(job, hit);
    else if (ev.type === 'assistant' && job.usageLimit && !job.usageLimit.final) this.update(job, { usageLimit: undefined, activity: 'Working…' });
  }

  /**
   * Claude said its usage limit stopped it (`hit`, see usageLimitOf): the job notes it at once ({ at, final, resetsAt,
   * account }, with the account the run used), says so as what Claude is doing, and emits 'usage-limit' once it is
   * Claude's last word, so autopilot starts nothing more on that account meanwhile. The job ends as 'limit' when Claude's process ends (see finish).
   */
  noteUsageLimit(job, hit) {
    const before = job.usageLimit;
    const usageLimit = {
      at: before?.at ?? Date.now(),
      final: hit.final || !!before?.final,
      resetsAt: hit.resetsAt ?? before?.resetsAt ?? null,
      account: job.account ?? null,
    };
    this.update(job, { usageLimit, activity: `Claude ran out of usage${usageLimit.account?.name ? ` on ${usageLimit.account.name}` : ''} · wrapping up` });
    this.save();
    if (usageLimit.final && !before?.final) this.emit('usage-limit', job);
  }

  /**
   * Why Branch Space itself counts `job`'s work as unfinished, or null: Claude was left waiting on a background command
   * after its final message and had to be ended (see noteIdle; a timer it set is named), or it handed over a command past the limit, which was
   * not run (see afterClaude). Said once in the app log; the passing flags are cleared.
   */
  unfinishedByBranchSpace(job) {
    const { leftWaiting, handOverRefused } = job;
    job.leftWaiting = undefined;
    job.handOverRefused = undefined;
    if (handOverRefused) {
      const shown = handOverRefused.length > 200 ? `${handOverRefused.slice(0, 199)}…` : handOverRefused;
      appendLog({ source: 'jobs', level: 'warn', text: `Claude on ${job.branch} handed over a command after its turn a ${ordinal(this.maxHandOvers + 1)} time (\`${shown}\`); a job runs at most ${this.maxHandOvers}, so it was not run and the work is marked unfinished.` });
      return `Claude asked Branch Space to run \`${shown}\` after its turn, but a job runs at most ${this.maxHandOvers} such commands, so it was not run. Run it yourself, or continue the task.`;
    }
    if (leftWaiting) {
      appendLog({ source: 'jobs', level: 'warn', text: `Claude on ${job.branch} was left waiting on a background command after its final message, with nothing running that would wake it; Branch Space ended it after ${took(this.idleAfterResultMs)} and marked the work unfinished.` });
      const timers = job.backgroundWaits?.timers ?? [];
      const timer = timers.length ? ` It had set a timer to wake itself later (${timers.join(' and ')}).` : '';
      return `Claude was left waiting on a background command after its final message (nothing would wake it again), so Branch Space ended it after ${took(this.idleAfterResultMs)}.${timer} Check what it did, or continue the task.`;
    }
    return null;
  }

  async finish(job, code, stderr) {
    // (Normally done when Claude's process closes; this catches a job stopped while starting over.)
    const con = this.consoles.get(job.branch);
    if (con?.jobId === job.id && con.tail) this.unfollowRunFolder(job, con.tail);
    this.notePlan(job); // the last ticks, before the folder goes
    job.planSeen = undefined;
    // Conflicts Claude didn't get to: the work is still saved below, but the job counts as unfinished, so the
    // branch isn't merged as if it were done (its leftover conflict markers also block merging, see mergeCheck).
    const { stdout: unmerged } = await git(['diff', '--name-only', '--diff-filter=U'], { cwd: job.worktree, allowFail: true });
    const unresolved = unmerged.split('\n').filter(Boolean);
    // What was brought along from the project folder goes first (shared items lose only their links), so it is never
    // saved into the branch below, nor kept as a result; what the run changed in a copied item is left (see bringAlong.js).
    let released = { left: [] };
    try {
      released = releaseBroughtAlong(job.worktree);
    } catch {
      /* nothing brought along */
    }
    // (Only those git would see: naming an ignored one, even to leave it out, makes git add refuse.)
    const notSaved = [];
    for (const rel of released.left) {
      const { code } = await git(['check-ignore', '-q', '--', rel], { cwd: job.worktree, allowFail: true });
      if (code !== 0) notSaved.push(`:(exclude,literal)${rel}`);
    }
    // Safety net: commit anything Claude left uncommitted so the work is not lost.
    const { stdout: dirty } = await git(['status', '--porcelain', '--', '.', ...notSaved], { cwd: job.worktree });
    const { code: midMerge } = await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: job.worktree, allowFail: true });
    if (dirty.trim() || midMerge === 0) {
      await git(['add', '-A', '--', '.', ...notSaved], { cwd: job.worktree });
      await commitLeftovers(job.worktree, `WIP: uncommitted changes left by Claude\n\nTask: ${job.prompt.slice(0, 500)}`);
    }
    // Code Space: fresh fingerprints on the descriptions Claude wrote or changed, as a small follow-up commit.
    // Only after work was committed: a job that changed nothing (skipped, or stopped at once) gets no commit either.
    const { stdout: workHead } = await git(['rev-parse', 'HEAD'], { cwd: job.worktree, allowFail: true });
    if (unresolved.length === 0 && workHead.trim() && workHead.trim() !== (job.startSha ?? job.baseSha)) {
      const stamped = await stampFingerprints({ cwd: job.worktree, from: job.startSha ?? job.baseSha }).catch(() => null);
      if (stamped?.committed) job.stampedFingerprints = stamped.stamped;
    }
    // Results Claude's runs left in the folder that git doesn't keep (an ignored output folder, say) would go with it:
    // move them to the branch's results folder first (see outputs.js).
    const kept = await keepOutputs(job.worktree, outputsDir(this.dataDir, job.branch)).catch(() => null);
    if (kept?.files) this.update(job, { keptOutputs: { files: kept.files, bytes: kept.bytes, paths: kept.paths.slice(0, 20) } });
    await this.repo.run(['worktree', 'remove', '--force', job.worktree], { allowFail: true });
    // The other projects' copies: save what Claude left there too, and note where their branches are now.
    if (job.deps?.length) {
      const tagAs = this.tagsOn ? this.projectName() : null;
      job.deps = await closeCopies(job.deps, { branch: job.branch, project: tagAs, message: `WIP: uncommitted changes left by Claude\n\nTask on ${job.branch}: ${job.prompt.slice(0, 300)}` });
      // (Also the branches Claude made there itself, or that its changes were put on.)
      await markMadeFor(job.deps, { from: this.repo.path, fromName: this.projectName(), branch: job.branch, prompt: job.originalPrompt ?? job.prompt });
    }

    const headSha = await this.repo.resolve(job.branch);
    if (job.stopRequested) {
      // The person stopped Claude: the work so far stays on the branch, to be continued or started over elsewhere.
      this.update(job, {
        status: 'stopped',
        stopRequested: undefined,
        endedAt: Date.now(),
        activity: 'Stopped',
        summary: headSha === (job.startSha ?? job.baseSha)
          ? 'You stopped Claude before it had saved any work.'
          : 'You stopped Claude before it finished. The work it had done so far is kept on this branch.',
      });
      this.save();
      return;
    }
    const ok = code === 0 && !job.claudeError && unresolved.length === 0;
    // Claude's usage limit stopped it (also when its process had to be ended): its own state, not a failure. The work
    // so far is saved above; it can be continued (now on another account, or once the limit resets).
    if (job.usageLimit && (job.usageLimit.final || !ok)) {
      const limitedTo = limitedModel(job.summary);
      this.update(job, {
        status: 'limit',
        endedAt: Date.now(),
        activity: 'Out of usage',
        usageLimit: { ...job.usageLimit, resetsAt: job.usageLimit.resetsAt ?? limitResetsAt(job.summary), final: undefined },
        ...(limitedTo ? { limitedModel: limitedTo } : {}),
      });
      this.save();
      return;
    }
    // Its Claude account was signed out: not a failure either. The work so far is saved, and the same conversation can
    // carry on once the account is signed in again.
    if (job.signedOut && !ok) {
      this.update(job, { status: 'signedout', endedAt: Date.now(), activity: 'Signed out' });
      this.save();
      return;
    }
    // Other tasks Claude suggested along the way: they go on the task list, waiting for the person (see project.js).
    const suggestions = ok && job.kind === 'task' ? suggestedTasks(job.summary) : [];
    if (suggestions.length) job.suggestions = suggestions;
    const nothingCommitted = headSha === (job.startSha ?? job.baseSha);
    // Work that was committed anyway counts as done: nothing is thrown away.
    // Claude stopped to ask something: the work so far stays on the branch, and it carries on once answered.
    const asked = ok && job.kind === 'task' ? questionFrom(job.summary) : null;
    if (asked) {
      // Screenshots Claude put in its question (`![…](file.png)`) are shown with it, if it really saved them.
      const { text: question, pictures } = questionPictures(asked, storedFiles(this.dataDir, job.branch));
      const now = Date.now();
      this.update(job, {
        status: 'question',
        endedAt: now,
        askedAt: now,
        activity: 'Waiting for your answer',
        question: question || asked,
        questionPictures: pictures.length ? pictures : undefined,
      });
      this.save();
      return;
    }
    const skipped = ok && nothingCommitted && skippable(job) ? skipReason(job.summary) : null;
    if (skipped) {
      // Branches made in the other projects for this task, still empty, go too.
      job.deps = await dropUnused(job.deps);
      this.update(job, { status: 'skipped', endedAt: Date.now(), activity: 'Skipped', skipReason: skipped, belongsIn: belongsIn(job.summary, job.otherProjects) ?? undefined });
      this.save();
      return;
    }
    // Branch Space ended Claude, left waiting after its turn (see noteIdle), or didn't run a command it handed over
    // past the limit (see afterClaude): unfinished, so the branch isn't merged as if it were done and can be continued.
    const leftBy = this.unfinishedByBranchSpace(job);
    // Claude said the work isn't done (a bug it couldn't fix, parts it didn't get to): unfinished, like a usage limit.
    const flagged = ok ? leftBy ?? unfinishedReason(job.summary) : null;
    if (flagged) {
      this.update(job, { status: 'failed', endedAt: Date.now(), activity: 'Not finished', unfinishedReason: flagged });
      this.save();
      return;
    }
    const leftNote = unresolved.length
      ? `Claude stopped before sorting out every conflict. Still unresolved: ${unresolved.join(', ')}.`
      : null;
    const summary = leftNote
      ? [leftNote, job.summary].filter(Boolean).join('\n\n')
      : job.summary || (ok ? null : stderr.trim() || `Claude exited with code ${code}`);
    // A usage limit that applies to one model only: "Continue with another model…" says which one ran out.
    const limited = ok ? null : limitedModel(summary);
    // Failed before Claude did anything (not installed, signed out, a bad setting): nothing was changed, and the
    // summary says what to fix. Shown as "Claude didn't start" rather than as work that failed part-way.
    const notStarted = !ok && !job.gotWork && nothingCommitted && !unresolved.length;
    this.update(job, {
      status: ok ? 'done' : 'failed',
      notStarted: notStarted || undefined,
      endedAt: Date.now(),
      activity: ok ? (nothingCommitted ? 'Finished without committing anything' : 'Finished') : 'Failed',
      summary,
      ...(limited ? { limitedModel: limited } : {}),
    });
    this.save();
  }
}

/** When the file `file` was last written to (ms), if it is there and that was after `since`; else null. */
function lastWritten(file, since = null) {
  try {
    const at = Math.round(fs.statSync(file).mtimeMs);
    return since == null || at >= since ? at : null;
  } catch {
    return null;
  }
}

/** "2nd", "3rd", "4th"… */
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;

/** The tokens a run used, from Claude's final `result` event: { input, cacheWrite, cacheRead, output, turns }, or null. */
export function usageOf(ev) {
  const u = ev?.usage;
  if (!u || typeof u !== 'object') return null;
  const n = (v) => (Number.isFinite(v) ? v : 0);
  return {
    input: n(u.input_tokens),
    cacheWrite: n(u.cache_creation_input_tokens),
    cacheRead: n(u.cache_read_input_tokens),
    output: n(u.output_tokens),
    turns: Number.isFinite(ev.num_turns) ? ev.num_turns : null,
  };
}

/**
 * Claude may turn down a fresh, plain task (not a conflict fix, not a continued attempt, and not one it carries on
 * after asking a question: that branch may already have work on it).
 */
export function skippable(job) {
  return job.kind === 'task' && !job.attempts?.length && !job.questions?.length;
}

/**
 * Why Claude skipped the task, from its final message: the text after a `SKIPPED:` line (Claude's own markdown,
 * like **SKIPPED:** or a leading "- ", is allowed), or null when it didn't skip it.
 */
export function skipReason(summary) {
  return markedReason(summary, 'SKIPPED');
}

/**
 * What Claude says is not done, from its final message: the text after an `UNFINISHED:` line (markdown allowed, as
 * for skipReason), or null when it didn't flag the work as unfinished.
 */
export function unfinishedReason(summary) {
  return markedReason(summary, 'UNFINISHED');
}

/** The text after the last `<word>:` line of `summary` (it may go on over the next lines), or null. */
function markedReason(summary, word) {
  if (!summary) return null;
  const lines = String(summary).split('\n');
  const mark = new RegExp(`^[\\s>*_\`#-]*${word}[*_\`]*\\s*:[*_\`]*\\s*(.*)$`);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(mark);
    if (!m) continue;
    const after = lines.slice(i + 1).filter((l) => !l.includes(SUGGEST_MARK));
    const reason = [m[1], ...after].join(' ').replace(/[*_`]+$/, '').replace(/\s+/g, ' ').trim();
    return reason || 'Claude didn\'t say why.';
  }
  return null;
}

/**
 * What Claude has done so far in a job's log: its latest steps, oldest first, as plain lines ("Said: …" for what
 * it wrote, a plain sentence like "Changing a.css" for what it did). Only the end of a long log is read; at most `max` steps.
 */
export function progressFromLog(file, { max = 40, tail = 512 * 1024 } = {}) {
  let text = '';
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - tail);
    const buf = Buffer.alloc(size - start);
    text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, start));
    if (start > 0) text = text.slice(text.indexOf('\n') + 1); // (the first line may be cut)
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  const steps = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type !== 'assistant') continue;
    for (const part of ev.message?.content ?? []) {
      if (part.type === 'text' && part.text?.trim()) {
        const said = part.text.trim().replace(/\s+/g, ' ');
        steps.push(`Said: ${said.length > 400 ? `${said.slice(0, 400)}…` : said}`);
      } else if (part.type === 'tool_use') {
        steps.push(plainToolActivity(part));
      }
    }
  }
  return steps.slice(-max);
}

/** The Claude session id in a job's log (the first event that names one), or null. */
/** The Claude account `job` last ran on ({ id, name }), as its runs noted it; null when not known (older jobs). */
const ranOn = (job) => job?.account ?? job?.usageLimit?.account ?? null;

export function sessionFromLog(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
    return text.match(/"session_id"\s*:\s*"([^"]+)"/)?.[1] ?? null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
