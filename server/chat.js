import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { unsavedError } from './repo.js';
import { PROJECT_FILE_CHAT_RULE } from './projectRules.js';
import { spawnClaude, eachLine, plainToolActivity, accountFor, accountById, NO_TIMER_TOOLS, claudeStartError, plainClaudeError } from './claude.js';
import { carryToAccount } from './carryConversation.js';
import { extractObject, modelRules, removeRefusal, taskIssues } from './tasks.js';
import { EFFORTS, MODELS, cleanPlanModels, cleanTaskModel, mayPlanModel } from './models.js';
import { allAttachments, attachmentsDir, attachmentsPrompt } from './attachments.js';
import { AllowedCommands, ENV_WHY, OTHER_BRANCH_WHY, busyBuildingWords, busyFolderWords, changedNote, checkCommand, editedCommand, folderHead, folderMismatch, folderNote, openElsewhereWords, otherBranchesNote, unsavedFolderWords, mayRunUnasked, RUN_BLOCKS, JOB_BLOCKS, commandNumbers, runHowTo, sameMismatch, runReport, sameCommand } from './chatRuns.js';
import { consoleTypeOf, withRemoved } from './consoles.js';
import { ConsoleTabs, consoleNote, runChatWhere } from './consoleTabs.js';
import { ChatJobs, NOTE_JOBS, jobsNote } from './chatJobs.js';
import { terminalShell } from './terminal.js';
import { ptyUnavailable } from './pty.js';
import { resourcesLine } from './resources.js';
import { MAX_ALL_SLOTS, cleanSlot, newSlotNumber, pickSlot, queueMove, queueNote, queueOrder, queuePlace, queueStarts, readQueuePaused, readSlotCount, saveQueuePaused, saveSlotCount, slotOf, slotTotal } from './runQueue.js';
import { actionProblem, describeTarget, doneWords, findTarget, jobActionReport, jobActionSaid } from './chatJobActions.js';
import { LATER_BLOCKS, SETTLE_MS, laterCheck, laterHowTo, laterLive, laterSaid } from './chatLater.js';
import { QUOTE_BLOCK_NOTE, takeBlocks } from './chatBlocks.js';
import { Deliverables } from './deliverables.js';
import { MAKE_BLOCKS, filesEndedText, madeNote, makeHowTo } from './makeFiles.js';
import { CHAT_SETTINGS_DEFAULTS, DAY_MS, cleanChatSettings } from './chatSettings.js';
import { keepOutputs, outputsDir } from './outputs.js';
import { bringAlong, readBringAlong, releaseBroughtAlong } from './bringAlong.js';
import { chatEnvNote, envPrefixes, envProcess, withOverlay, withoutEnvFolder } from './projectEnv.js';
import { packageWords } from './branchEnvs.js';
import { RUN_ASK_RULE, cleanRunAsks, runAskLabel, runAskNote } from './runAsk.js';
import { ownImports, importEnv, importNote } from './ownImports.js';
import { pathsLines, pathsNote, pythonUnfixable } from './pathDeps.js';
import { mainPaths, mainPathsNote, mainPathsWarning } from './mainPaths.js';
import { ranChoice, sameDeps, withoutDep } from './runDeps.js';
import { withDepEnv } from './runDepAdapters.js';
import { withoutInternalEnv } from './internalEnv.js';
import { cleanVars, publicVars, ranWith, secretValues, varsNote, withVars } from './projectVars.js';
import { cleanTopic, firstAsked, hasFirstExchange, saidMessages, topicPrompt } from './chatTopic.js';
import { BROWSER_RULE } from './evidence.js';
import { jobLogNote } from './jobLogNote.js';
import { branchLogsNote, jobLogFiles, jobLogsDir, namedBranches, readChatJobLogs } from './chatJobLogs.js';
import { copiesInstallPrep, nodeInstallPrep, parkNodeModules, unparkNodeModules, withoutNodeModules } from './nodeInstall.js';
import { missingDeps, missingDepsNote, missingDepsPrep } from './missingDeps.js';
import { projectTools } from './toolchains.js';
import { chatGuardArgs, readFetchRule, siteAsk } from './chatGuard.js';
import { changeReadFolders, readFolderAsk, readReadFolders, saveReadFolders, usableReadFolders } from './chatReadFolders.js';
import { branchSlug } from './branchFolder.js';
import { chatContext, prepTimer, replyStats } from './chatStats.js';
import { howToTold, taskListTold, toldSections, unchangedLine } from './chatTold.js';

// Claude may look at the project (and the web) while chatting, but never change anything. It may ask to run the
// project's existing scripts, which the app runs only once the person approves (see chatRuns.js); Bash stays blocked.
// It reads only in the folders it is given and opens web pages only on the sites allowed in Settings → What chat Claude may open, so text
// in an issue or a page can't have it send a file elsewhere (see chatGuard.js: chatGuardArgs gives the allowed tools).
// Claude Code's own to-do tools are blocked too: they are not Branch Space's task list (see taskHowTo).
// (Nor timers to wake itself later, which would keep it open after its reply: see NO_TIMER_TOOLS.)
const BLOCKED_TOOLS = `Bash,Edit,Write,NotebookEdit,MultiEdit,Task,TodoWrite,TaskCreate,TaskUpdate,TaskList,TaskGet,TaskStop,${NO_TIMER_TOOLS}`;
const MAX_MESSAGE = 20000;

/** The runs a person's message asked about (its chips, see runAsk.js), as the conversation repeats it: '' for none. */
const askChip = (a) => ({ job: a.j.id, tab: a.tab?.id ?? null, label: a.label });
export const askedAbout = (m) => (m?.runs?.length ? ` (asked about ${m.runs.length === 1 ? 'a Console run' : 'Console runs'}: ${m.runs.map((r) => r.label).join(', ')})` : '');
// How much of a job's output its chat message keeps (the job itself keeps all of it, see chatJobs.js).
const KEPT_OUTPUT = 20_000;
// When a conversation can't be continued directly, at most this much of it is repeated to Claude.
const MAX_TRANSCRIPT = 30000;
const MAX_CONTEXT = 6000;
// Told in the system prompt when the chat is about a branch with a Claude job (see jobLogNote.js).
export const JOB_LOG_RULE =
  'When the person asks why the job on this branch is stuck, slow or still open, or what it is doing, look first at the job state and the compacted end of its log that Branch Space gives you with the message (whether it already emitted its final result, a pending wakeup or timer, background commands still running), and read its whole stream log at the path given (search it, or read its end) when you need more.';
// How many closed conversations are kept to look back at, and how many days unused make a chat old, come from
// Settings → Chats and Console (see chatSettings.js and Chats' `settings`).

// What the chat shows while Claude replies. While it thinks (no tool in use) the activity is THINKING, and the chat
// view shows changing "thinking" words of its own (web/src/thinkingWords.js); while a tool is in use it says which
// (a plain sentence like "Reading Settings.jsx", see plainToolActivity). Only a reply to a command's output says so, so the person knows what Claude reacts to.
export const THINKING = null;

/**
 * A command the person approved in a chat that finishes within this long of starting gets Claude to reply by itself
 * (see Chats.replyByItself), so the person needn't ask how it went. Longer ones (servers, watchers) never do.
 */
export const QUICK_JOB_MS = 60_000;

/**
 * Past this share of the model's context, a chat conversation is told everything in full again with each message
 * (see chatTold.js): Claude Code may soon compact it, which would summarise away what "unchanged" points back to.
 */
export const TOLD_UNTIL = 0.6;

/** How a request to stop, close or take a job off the queue (```job) may end up, each told to Claude once. */
const ACTION_TOLD = ['done', 'failed', 'skipped', 'unclear'];
/**
 * Why Claude is told a command or request it asked for wasn't run when the person wrote a new message instead of
 * approving it (see Chats.dropPendingRuns). Such a card is marked `dropped`; the page tells it apart by that, not this.
 */
export const DROPPED_NOTE = 'the person wrote a new message instead';
/** How long to wait after such a command (or files being made) ends for others from the chat to end too, so one reply tells them all. */
export const GATHER_MS = 2000;
/** What Claude is told in place of the person's message when it replies by itself after commands finished. */
export const AUTO_REPLY_TEXT =
  '(This is not a message from the person. The commands you asked to run that the person approved have just finished ' +
  '(see the commands above marked as new to you), and Branch Space asked you to reply by itself so the person hears how it went ' +
  'without having to ask. Tell them briefly what happened and what it means, and what you suggest doing next, if anything. ' +
  'If another command should run, ask for it with a run block as usual: the person approves it first.)';

/**
 * The chat cards where Claude asks for access it needs (a folder to read, see Chats.readFolderMessage; a site to open,
 * see Chats.openSiteMessage). Once the person has answered every such card of one reply, Claude replies by itself (see
 * Chats.noteAccessAnswered). Another kind of access is one more role here, with its words in accessSaid.
 */
const ACCESS_ROLES = new Set(['read-folder', 'open-site']);

/** What the person's answer to access card `m` (see ACCESS_ROLES) means for Claude, in a sentence. */
function accessSaid(m) {
  if (m.role === 'read-folder') {
    if (m.status === 'added') return `They allowed the folder ${m.folder}: you may read it now (read-only).`;
    if (m.status === 'already') return `They allowed the folder ${m.folder}, which this project's chats may read already: you may read it now (read-only).`;
    if (m.status === 'refused') return `They allowed the folder ${m.folder}, but it could not be added (${m.reason ?? 'refused'}): carry on without it.`;
    if (m.status === 'declined') return `They chose not to allow the folder ${m.folder} (Not now): carry on without it, and do not ask for it again unless they bring it up.`;
  }
  if (m.role === 'open-site') {
    if (m.status === 'added') return `They allowed the site ${m.site}: you may open its pages (and its subdomains') with WebFetch now.`;
    if (m.status === 'already') return `They allowed the site ${m.site}, which chats may open already: you may open its pages with WebFetch now.`;
    if (m.status === 'refused') return `They allowed the site ${m.site}, but it could not be added (${m.reason ?? 'refused'}): carry on without it (WebSearch still works).`;
    if (m.status === 'declined') return `They chose not to allow the site ${m.site} (Not now): carry on without it (WebSearch still works), and do not ask for it again unless they bring it up.`;
  }
  return '';
}

/**
 * What Claude is told in place of the person's message when it replies by itself because the person answered every card
 * of one reply where it asked for access (`cards`, see ACCESS_ROLES): which access was granted, so it may use it now, and
 * which was declined.
 */
export function accessAnsweredText(cards = []) {
  const said = cards.map(accessSaid).filter(Boolean);
  if (!said.length) return '';
  return '(This is not a message from the person. They have just answered what you asked for access to. ' + said.join(' ') +
    ' Branch Space asked you to reply by itself so you can carry on with what you needed it for, without the person having to ask. ' +
    'Carry on with their request now, using what was allowed and without what was declined.)';
}

/**
 * What Claude is told when it replies by itself after the commands `ids` and the runs that made `files` ended, or the
 * person answered the access cards `access` (see Chats.replyByItself).
 */
const byItselfText = ({ ids, files, access = [] }) => [ids.length ? AUTO_REPLY_TEXT : '', files.length ? filesEndedText(files) : '', accessAnsweredText(access)].filter(Boolean).join('\n\n');

/**
 * How a reply Claude gives by itself is marked: how many commands and how many files it is about (`unfinished`: files
 * that didn't get finished), and how many access cards the person answered (`declined`: how many of those didn't give it).
 */
const byItselfMark = ({ ids, files, access = [] }) => {
  const unfinished = files.filter((f) => f.status !== 'done').length;
  const declined = access.filter((m) => m.status === 'declined' || m.status === 'refused').length;
  return {
    autoReply: {
      ...(ids.length ? { commands: ids.length } : {}), ...(files.length ? { files: files.length } : {}), ...(unfinished ? { unfinished } : {}),
      ...(access.length ? { access: access.length } : {}), ...(declined ? { declined } : {}),
    },
  };
};

/**
 * The closed conversations (`archive`, as kept or as archiveView lists them) that "Delete N closed chats older than
 * …" deletes: last message sent more than `olderThan` ago (the time the list shows). The page lists the same ones
 * (see oldClosedChats in chatHistory.js).
 */
export function closedOlderThan(archive = [], { olderThan = DAY_MS, now = Date.now() } = {}) {
  const cutOff = now - olderThan;
  return archive.filter((c) => lastSaidAt(c) < cutOff);
}

/** When a conversation (kept or as archiveView lists it) was last used: its last message, else when it was closed. */
export function lastSaidAt(c) {
  if (Number.isFinite(c?.lastAt)) return c.lastAt;
  return c?.messages?.at(-1)?.at ?? c?.closedAt ?? 0;
}

/**
 * The words "Earlier chats" shows for a conversation: the last thing the person or Claude said (it recalls what the
 * talk was about better than how it began), on one line; else the last message of any kind.
 */
export function chatPreview(messages = []) {
  const said = messages.findLast((m) => (m.role === 'user' || m.role === 'claude') && String(m.text ?? '').trim()) ?? messages.at(-1);
  return String(said?.text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * How Claude puts a task on Branch Space's task list from the chat: a ```task block in its reply, which the app
 * takes out and adds (see takeTasks). `others` are the names of the other projects open in the app: when the person
 * says a task is for one of them, a "Project:" line in the block puts it on that project's list instead. `models`
 * ({ planModels, buildDefault }, see taskModelHowTo): when Settings lets Claude choose a model for each task, it may
 * also suggest the model and reasoning level in the block.
 */
export function taskHowTo(branch, others = [], models = null) {
  return [
    'Branch Space has a task list: each task is later built by a separate Claude session, on a new branch made from',
    `\`${branch}\`, and that session will NOT see this chat. When the person asks you to create, start or add a task (or`,
    'clearly agrees to your offer to add one), add it by putting this block in your reply, one block per task:',
    '\n```task\nTitle: <a short title, under 60 characters>\n<the task: a clear, self-contained description of what',
    'to build or change, including the decisions made in this chat that matter, written so someone who has not seen',
    'the chat can do it; leave out the chit-chat and ideas that were dropped>\n```\n',
    'The app takes the block out of your reply and puts the task on the list, so also say in a sentence what you added.',
    TASK_FILES_HOWTO,
    discussedHowTo(),
    issueLineHowTo(),
    branchLineHowTo(branch),
    suggestionStartHowTo(),
    'This works in every chat, about any branch, even though you cannot change files here.',
    ...(chatSuggestsModels(models) ? [taskModelHowTo(models)] : []),
    ...(others.length ? [otherProjectHowTo(others)] : []),
    taskEditHowTo(),
    taskRemoveHowTo(),
  ].join(' ');
}

/** Files attached in a chat go along with every task added from it (see Chats.taskMessage), also one sent elsewhere. */
const TASK_FILES_HOWTO =
  'Files attached anywhere in this chat go along with every task added from it (also one sent to another project), so its Claude can see them; when this chat has any, you are told their names with each message, so say which go along when you add a task.';

/**
 * What Claude is told with each message of a chat that has attached files (`names`): they go along with any task added
 * from it, and the person can untick one on the task's card. '' for none.
 */
export function chatFilesNote(names = []) {
  if (!names.length) return '';
  return `(Files attached in this chat, which go along with any task you add from it, also one sent to another project: ${names.join(', ')}. The person can untick one on the task's card to leave it out.)\n`;
}

/**
 * How Claude adds an optional "Discussed:" line to a task block: one or two plain sentences on what was talked about
 * that led to the task. It never goes into the task itself; it is kept for the handoff note that starts the chat on
 * the task's branch when the person opens it from this chat (see handoffMessage).
 */
export function discussedHowTo() {
  return [
    'You may also add a line "Discussed: <one or two plain sentences on what the person and you talked about that led to',
    'this task, such as why they want it>" straight after the Title line. It is not part of the task: it is shown to the',
    'person and to Claude in the chat on the task\'s branch, if the person continues there. Leave it out when the',
    'description already says it all.',
  ].join(' ');
}

/**
 * How Claude has a task built right on the chat's own branch `branch` instead of a new branch from it: an optional
 * "Branch: this" line in the task block (read by taskBlock, applied by Chats.taskMessage), only for a direct follow-up
 * to the unmerged work on that branch, when the person wants it there. Only the chat's own branch, never the main line
 * or a merged branch (the line is then ignored and the card says so).
 */
export function branchLineHowTo(branch) {
  return [
    `A task is normally built on a new branch made from \`${branch}\`. When it is a direct follow-up to the unmerged work on`,
    `\`${branch}\` itself (for example fixing or extending what was just built there) and the person wants it done on that`,
    'branch, add a line "Branch: this" straight after the Title line: the task is then built right on this branch,',
    'committing there, with no new branch. Give the reason in the "Discussed:" line. It only works for this chat\'s own',
    'branch, not the main line or a branch already merged into it (the app then ignores the line and builds it on a new',
    'branch as usual); leave it out otherwise.',
  ].join(' ');
}

/**
 * What Claude in the chat knows about where tasks start: a task Claude suggested while building starts from the main
 * line unless it is a follow-up to that work (see Tasks.addSuggestions), and the person can change where any
 * suggestion or waiting task starts on its card, so merging just to let a task build on a branch is never needed.
 */
export function suggestionStartHowTo() {
  return [
    'Tasks Claude suggested while building another task (on the list as suggested) start from the main line, except',
    'follow-ups to that task\'s work, which start on top of it (from the main line once that work is merged). The person',
    'can change where a suggested or waiting task starts with the Branch row on its card (a new branch from any branch,',
    'or continuing one), so never advise merging a branch into the main line just so a task can build on its work.',
  ].join(' ');
}

/**
 * How Claude links a task to the project's own GitHub issues it comes from: an optional "Issue:" line in the task block
 * (read by taskBlock), so the work's merge says "Fixes #N" and GitHub closes the issue by itself (see withFixesLines
 * in repo.js).
 */
export function issueLineHowTo() {
  return [
    'When the task comes from a specific issue (or issues) on this project\'s own GitHub page, for example the person',
    'asked to fix issue #20 or you are turning an issue into a task, always add a line "Issue: <its number>" straight',
    'after the Title line (and the Model, Reasoning or Why lines, if any), such as "Issue: 20", or "Issue: 20, 23" for',
    'several. The app links the task to that issue, and once the work is merged and sent to GitHub the issue closes by',
    'itself. Leave the line out when the task does not come from an issue; never guess a number.',
  ].join(' ');
}

/** Whether Claude in the chat may suggest a task's model (`models`: { planModels }, see taskModelHowTo). */
const chatSuggestsModels = (models) => !!models && cleanPlanModels(models.planModels).suggest;

/**
 * How Claude in the chat suggests the model and reasoning level a task is built with: optional "Model:" and
 * "Reasoning:" lines (and a "Why:" line) straight after the Title line of the task block, read by taskBlock. The same
 * rules and choices as planning (modelRules in tasks.js): `models.planModels` (see cleanPlanModels, with the models
 * whose usage limit is used up) and `models.buildDefault` (Settings' "Building branches"). Only used while Settings
 * lets Claude choose a model for each task.
 */
export function taskModelHowTo({ planModels = null, buildDefault = null } = {}) {
  const pm = cleanPlanModels(planModels);
  return [
    'You have just talked the task through, so you can also say which Claude model and reasoning level should build it,',
    'with two optional lines straight after the Title line: "Model: <model id>" and "Reasoning: <level>". You may add',
    '"Why: <one plain sentence on why>" after them. The rules:',
    ...modelRules(pm, buildDefault).map((l) => l.trim().replace(/^Use "" to keep/, 'Leave the line out to keep').replace(/use "" for the model/, 'leave the Model line out')),
    'For example:\n```task\nTitle: Fix the typo on the start screen\nModel: <a model id from the list>\nReasoning: low\nWhy: a one-word text fix\n<the task>\n```\n',
  ].join(' ');
}

/**
 * How Claude changes a task already on this project's task list from the chat: a ```task-edit block naming the task
 * by its number (from the list each message carries, see taskListNote), which the app takes out (see takeTaskEdits)
 * and applies. Only tasks still waiting can be changed, and only when the person asks.
 */
export function taskEditHowTo() {
  return [
    'You can also change a task that is already on this project\'s task list, but only when the person asks you to',
    '(for example "change that task to …", "make the dark mode task also cover the menu" or "rename task 4"). With each',
    'message the app tells you the tasks on the list and their numbers; only tasks still waiting can be changed, not',
    'ones Claude has started or finished. To change one, put this block in your reply, one block per task:',
    '\n```task-edit\nTask: <its number>\nTitle: <the title, changed or as it was>\n<the whole new description, written',
    'like a new task\'s: it replaces the old one completely, so keep what still holds; leave it out to change only the',
    'title>\n```\n',
    'The list shows only the first 2,000 characters of a description; when it says one was cut, read the task\'s full text',
    'from the tasks.json file it names (the "tasks" array, the task with that id, its "prompt") before rewriting it, and',
    'keep everything in it that still holds: never rewrite from the cut text alone.',
    'The GitHub issues a task is linked to stay as they are. Only to change them, add a line "Issue: <number(s)>" after',
    'the Title line ("Issue: none" unlinks them).',
    'The app takes the block out of your reply and changes the task, so also say in a sentence what you changed.',
    'Use a task block, not a task-edit block, for new work. If the task asked for has already been started or',
    'finished, say so and offer to add a new task instead.',
  ].join(' ');
}

/**
 * How Claude removes a task from this project's task list from the chat: a ```task-remove block naming the task by its
 * number, which the app turns into a card; the task goes only when the person presses its button, and they can undo it.
 * Same rules as for changing one: only when the person asks (or agrees), only tasks still waiting, one block per task.
 */
export function taskRemoveHowTo() {
  return [
    'You can also remove a task from this project\'s task list, but only when the person asks you to or clearly agrees to',
    'your offer (for example "drop task 12", "remove the dark mode task", or when two tasks are folded into one). Only',
    'tasks still waiting (or saved drafts) can be removed, not ones Claude has started, is building or has finished. To',
    'remove one, put this block in your reply, one block per task:',
    '\n```task-remove\nTask: <its number>\nWhy: <one sentence on why it can go, for example "folded into task 544">\n```\n',
    'The "Why:" line is optional. The app does not remove anything by itself: it shows the person a card with the task and',
    'your reason, and the task is removed only when they press "Remove task" (they can undo it afterwards). So say in a',
    'sentence which task you suggest removing, not that it is gone. A GitHub issue linked to the task stays as it is.',
    'If a block holds any other block inside it, its outer fence must be longer than any fence inside it.',
  ].join(' ');
}

// ' [Issue: 20, 23]' after a task linked to GitHub issues, in the task list Claude in the chat is told about.
const fixesNote = (task) => {
  const numbers = taskIssues(task).map((i) => i.number);
  return numbers.length ? ` [Issue: ${numbers.join(', ')}]` : '';
};

// '; a follow-up that builds on task 3' or '; starts from main' after a task Claude suggested, in the task list note.
const suggestedStart = (t) => {
  if (t.status !== 'suggested') return '';
  if (t.suggestedBy?.followUp && t.dependsOn) return `; a follow-up that builds on task ${t.dependsOn}'s work`;
  return t.base ? `; starts from ${t.base}` : '';
};

// What Claude is told happened to a task-remove card, after its text (see Chats.taskRemoveMessage).
const TASK_REMOVE_SAID = {
  asking: '; waiting for the person to press "Remove task"',
  declined: '; the person chose not to remove it',
  removed: '; the person approved it and the task was removed',
  restored: '; the task was removed, then the person put it back',
  refused: '; nothing was removed',
};

const TASK_STATUS_WORDS = {
  building: 'Claude is building it',
  question: 'Claude is waiting for an answer',
  done: 'finished',
  failed: "didn't finish",
  skipped: 'skipped by Claude',
  suggested: 'suggested by Claude, waiting for the person to accept it',
  waiting: 'carrying on after a usage limit',
};

// How much of a waiting task's description each message carries (the rest is in tasks.json, see taskListNote).
const TASK_NOTE_LIMIT = 2000;

/** The tasks the task list note shows, by kind: waiting ones Claude may change, drafts, and the latest others. */
function listedTasks(tasks = []) {
  const list = (tasks ?? []).filter((t) => t?.id);
  const editable = list.filter((t) => t.status === 'waiting' && !t.resumeFrom);
  const drafts = list.filter((t) => t.status === 'draft');
  const fixed = list.filter((t) => !editable.includes(t) && !drafts.includes(t));
  return { list, editable, drafts, fixed, shown: [...editable.slice(0, 30), ...drafts.slice(0, 30), ...fixed.slice(-15)] };
}

/** A waiting task as the task list note shows it: its title and (cut) description. */
function editableTaskLines(t, tasksFile) {
  const full = String(t.prompt ?? '');
  const cut = full.length > TASK_NOTE_LIMIT ? `\n  (cut at ${TASK_NOTE_LIMIT.toLocaleString('en-US')} characters: the full text is task ${t.id}${tasksFile ? ` in ${tasksFile}` : ' in the project\'s tasks.json'}; read it there before rewriting this task)` : '';
  return `- Task ${t.id}: "${t.title}"${fixesNote(t)}${t.onBase ? ` (continues ${t.base})` : ''}\n  ${clip(full, TASK_NOTE_LIMIT).replace(/\n/g, '\n  ')}${cut}`;
}

/**
 * One task as it stands, said on its own (for the changes Claude is told, see taskListTold): what kind it is, so
 * whether it may be changed, with the description of a waiting one.
 */
export function taskEntry(t, { tasksFile = null } = {}) {
  if (t.status === 'waiting' && !t.resumeFrom) return `${editableTaskLines(t, tasksFile).replace(/^- /, '- (still waiting, so you may change it with a task-edit block or remove it with a task-remove block when the person asks) ')}`;
  if (t.status === 'draft') return `- (a saved draft: you may remove it with a task-remove block when the person asks, but not change it) Task ${t.id}: "${t.title}"${fixesNote(t)}`;
  return `- (already started or finished, so it can NOT be changed or removed) Task ${t.id}: "${t.title}"${fixesNote(t)} (${TASK_STATUS_WORDS[t.status] ?? t.status}${suggestedStart(t)})`;
}

/**
 * What Claude in the chat is told about this project's task list (`tasks`, as Tasks keeps them): the waiting tasks
 * it may change (see taskEditHowTo) with their descriptions, and the latest others, which it may not. '' when the
 * list is empty. A description longer than TASK_NOTE_LIMIT is cut, and says so with where the full text is (task id
 * and `tasksFile`, the file Tasks saves to, which chat Claude may read: see chatGuardArgs `files`). Sent in full the
 * first time in a conversation and otherwise only what changed (see taskListTurn).
 */
export function taskListNote(tasks = [], { tasksFile = null } = {}) {
  const { list, editable, drafts, fixed } = listedTasks(tasks);
  if (!list.length) return '';
  const lines = ['(This project\'s task list right now.'];
  if (editable.length) {
    lines.push('Still waiting, so you may change these with a task-edit block, or remove them with a task-remove block, when the person asks:');
    for (const t of editable.slice(0, 30)) lines.push(editableTaskLines(t, tasksFile));
    if (editable.length > 30) lines.push(`- …and ${editable.length - 30} more waiting tasks`);
  } else {
    lines.push('No task is waiting, so none can be changed.');
  }
  if (drafts.length) {
    lines.push('Saved drafts the person has not put on the list yet, which you may remove with a task-remove block when the person asks, but not change:');
    for (const t of drafts.slice(0, 30)) lines.push(`- Task ${t.id}: "${t.title}"${fixesNote(t)}`);
  }
  if (fixed.length) {
    lines.push('Already started or finished, so these can NOT be changed or removed:');
    for (const t of fixed.slice(-15)) lines.push(`- Task ${t.id}: "${t.title}"${fixesNote(t)} (${TASK_STATUS_WORDS[t.status] ?? t.status}${suggestedStart(t)})`);
  }
  return `${lines.join('\n')})\n`;
}

/**
 * The task list as Claude is told it in one turn (`before`: the per-task keys told earlier in this conversation, or
 * null for a conversation told afresh): { text, keys, same }, see taskListTold.
 */
export function taskListTurn(tasks = [], { tasksFile = null, before = null } = {}) {
  const { list, shown } = listedTasks(tasks);
  return taskListTold({ full: taskListNote(tasks, { tasksFile }), tasks: shown, all: list, entry: (t) => taskEntry(t, { tasksFile }), before });
}

/**
 * How Claude puts a task on another open project's task list (`others`: their names): a "Project:" line in the task
 * block, only when the person says the task is for that project.
 */
export function otherProjectHowTo(others) {
  const names = others.map((n) => `"${n}"`).join(', ');
  return [
    `The person also has these other projects open in Branch Space: ${names}. Tasks normally go on this project's own`,
    'list. Only when the person says a task is for one of those projects (for example "add this to',
    `${others[0]}" or "this is for ${others[0]}"), put it on that project's list instead, by adding a line`,
    '"Project: <its name, exactly as written above>" straight after the Title line of the task block. That task then',
    'starts from that project\'s main line, so write it for that project. Never pick another project yourself because a',
    'task seems to fit it better: if you think it might be meant for one, ask first, and leave the Project line out',
    'unless the person says so. In your sentence about what you added, say which project\'s list it went on.',
  ].join(' ');
}

/**
 * How Claude writes an issue for Branch Space itself (a problem with the app, or an idea for it) from the chat of
 * any project: an ```issue block in its reply, which the app takes out (see takeIssues) and shows with a button that
 * opens the "Report an issue" window filled in, where the person checks it and sends it to Branch Space's GitHub page.
 */
export function issueHowTo() {
  return [
    'You can also help the person report a problem with Branch Space itself, or an idea for it, to the people who make',
    'Branch Space: it goes on Branch Space\'s own GitHub project as an issue, whichever project this chat is about. When',
    'the person asks you to create, file, write or send an issue (or a bug report or feature request) about Branch Space,',
    'or clearly agrees to your offer to write one, ask what you need to know (for a problem: what they did, what they',
    'expected and what happened instead; for an idea: what they would like and why) and then write it by putting this',
    'block in your reply:',
    '\n```issue\nTitle: <one short line, under 80 characters>\n<the issue in plain Markdown: what happened or what is',
    'wanted, the steps or the reason, written so someone who has not seen this chat understands it; leave out private',
    'details such as names, email addresses, file contents and folder paths>\n```\n',
    'The app takes the block out of your reply and shows it with a button that opens the "Report an issue" window filled',
    'in, where the person checks it and sends it themselves; so say in a sentence that it is ready to check and send.',
    'Never say you cannot create issues, and do not try to send it yourself. An issue about this project\'s own code (not',
    'about Branch Space) is not for this block: it is a project-issue, described next.',
  ].join(' ');
}

/**
 * How Claude drafts an issue for the project's own code (not Branch Space) from the chat: a ```project-issue block,
 * which the app takes out (see takeProjectIssues) and shows with a button that opens the "New issue" window filled in,
 * where the person checks it and sends it to the project's GitHub repository. `github` is the project's
 * "owner/name" on GitHub, or null when it isn't there: then Claude explains that and offers a task instead.
 */
export function projectIssueHowTo(github, others = []) {
  const first = [
    'When the person wants something done in this project\'s own code (a feature, a fix, a change), first offer to add it',
    'as a task, as described above: that is still the usual way to get work done.',
  ];
  if (!github) {
    return [
      ...first,
      'If the person asks you to create, draft, file or write an issue for this project, explain that the project is not',
      'on GitHub, so it has nowhere to put issues, and offer to add a task instead. Do not write a project-issue block',
      'for this project.',
      ...(others.length ? [otherProjectIssueHowTo(others, { only: true })] : []),
    ].join(' ');
  }
  return [
    ...first,
    `But if the person asks you to create, draft, file or write an issue for this project (its GitHub repository is ${github}),`,
    'or clearly agrees to your offer to write one, draft it by putting this block in your reply (note the name',
    '"project-issue": the plain "issue" block is only for Branch Space itself):',
    '\n```project-issue\nTitle: <one short line, under 80 characters>\n<the issue in plain Markdown: what is wrong or',
    'what is wanted, and why, written so someone who has not seen this chat understands it; leave out private details>\n```\n',
    'The app takes the block out of your reply and shows it with a button that opens the "New issue" window filled in,',
    'where the person checks it and posts it to the project\'s GitHub page themselves (on a public project anyone can',
    'see it); nothing is posted before they do. So say in a sentence that it is ready to check and send, and do not try',
    'to post it yourself.',
    ...(others.length ? [otherProjectIssueHowTo(others)] : []),
  ].join(' ');
}

/**
 * How Claude drafts an issue for another open project's GitHub page (`others`: their names): a "Project:" line in
 * the project-issue block, only when the person says the issue is for that project. The "New issue" window then
 * opens with that project chosen; the person still checks it and sends it. `only`: this project isn't on GitHub, so
 * the block itself is described here.
 */
export function otherProjectIssueHowTo(others, { only = false } = {}) {
  const names = others.map((n) => `"${n}"`).join(', ');
  return [
    `The other projects open in Branch Space are ${names}. Only when the person says an issue is for one of them, draft`,
    only
      ? 'it in this block, with a line "Project: <its name, exactly as written above>" straight after the Title line:\n```project-issue\nTitle: <one short line>\nProject: <the project>\n<the issue in plain Markdown>\n```\n'
      : 'it in the same project-issue block, with a line "Project: <its name, exactly as written above>" straight after the Title line.',
    'The "New issue" window then opens with that project chosen, and the person checks it and sends it to that',
    'project\'s GitHub page themselves (if that project is not on GitHub, the window says so). Write it for that project.',
    'Never pick another project yourself because an issue seems to fit it better: ask first, and leave the Project line',
    'out unless the person says so.',
  ].join(' ');
}

/**
 * What Claude in the chat is told while the work on the branch is paused on a question Claude asked (`asking`:
 * { question }): the person is talking it over, and nothing they write here is the answer.
 */
export function askingNote(asking) {
  if (!asking) return '';
  return [
    'The work on this branch is paused: the Claude that builds it stopped to ask the person a question, which is shown',
    `in this chat:\n"""\n${clip(String(asking.question ?? ''), MAX_CONTEXT)}\n"""\n`,
    'The person may talk it over with you first, for example to understand the options. Help them decide: explain',
    'plainly, give your opinion if asked, but do not change anything. What they write in this chat is NOT their answer',
    'and does not restart the work; never say the question is answered. When they are ready they press "Answer and',
    'carry on" (or "Let Claude decide") on the question, and the work carries on with their answer and this conversation.',
  ].join(' ');
}

/**
 * Standing instructions for every turn of the chat: the same text in every turn of a conversation, so Claude Code's
 * prompt cache (this prompt and the conversation after it) holds from one reply to the next. It depends only on what
 * stays put for a chat: its `branch` and `defaultBranch`, `runWhere` (where its commands run, without which branch
 * that folder has open right now, see runPlace), the project's `github`, the allowed `sites`, the folders outside
 * the project it may read (`readFolders`, Settings → Project) and the project's job logs folder when chats may read it
 * (`jobLogs`, see chatJobLogs.js). Everything that can
 * change between turns (the question the work is paused on, whether Claude is working, the environment, the other
 * open projects, which models a task may suggest, …) goes in the turn message instead, see chatStandingSections.
 */
export function chatSystemPrompt({ branch, defaultBranch, runWhere = null, github = null, sites = CHAT_SETTINGS_DEFAULTS.webSites, readFolders = [], jobLogs = null }) {
  return [
    'You are chatting with the owner of this software project inside Branch Space, an app where Claude builds each',
    'feature on its own branch. In this chat nothing gets built: the person wants to talk about this branch, toy',
    'around with ideas, think out loud and hear your honest opinion before (or instead of) asking for any work.',
    `The current folder holds the project as it is on branch \`${branch}\`${branch === defaultBranch ? ' (the main line)' : ''}.`,
    'Read files when it helps you give a grounded answer, but do not change anything and do not offer to make changes',
    'yourself: if an idea is worth building, say so and describe it in a sentence or two.',
    readFetchRule(sites, readFolders, { jobLogs }),
    PROJECT_FILE_CHAT_RULE,
    taskHowTo(branch, [], null),
    issueHowTo(),
    projectIssueHowTo(github, []),
    runHowTo({ where: runWhere ?? runPlace(branch, defaultBranch) }),
    RUN_ASK_RULE,
    BROWSER_RULE.replace(/^- /, '').replace(/\n\s+/g, ' '),
    laterHowTo({ working: null }),
    makeHowTo(),
    QUOTE_BLOCK_NOTE,
    'Your own to-do or task tools are not this list: never use them for it, and never tell the person you cannot add tasks.',
    'Only add tasks the person asked for or agreed to. But do offer: whenever the person hints they would like',
    'something done, or asks about a feature, a bug fix, an improvement or a change that could be built, end your reply',
    'with a short offer to put it on the task list (for example "Want me to add this as a task?"). The app has no',
    'other way to turn this chat into a task, so do not leave it to the person to ask. Do not offer again for',
    'something already added or declined.',
    'The person is a developer who may not read every change themselves. Reply concisely, technical terms are fine, keep',
    'answers short unless asked for detail, give a clear opinion with your reasons, and mention trade-offs or risks you see. Use short Markdown',
    'lists only when they really help.',
    'Each message from the person may start with notes from Branch Space in parentheses (the task list, where commands',
    'run, the other branches and projects, …). Parts that have not changed since an earlier message are not repeated: a',
    'line says which, and what you were told about them then still holds.',
  ].join(' ');
}

/** Whether Claude is working on the branch right now, for when-done blocks (`wait: work`, see laterHowTo). */
export function workingNote(working) {
  return working
    ? '(Claude is working on this branch right now, so a when-done block may use `wait: work`.)\n'
    : '(Claude is not working on this branch right now, so a when-done block can\'t use `wait: work`.)\n';
}

/**
 * The parts of what Claude in the chat is told that can change between turns, kept out of the system prompt (see
 * chatSystemPrompt) and sent with the message when they are new or changed (see toldSections in chatTold.js):
 * `asking` (the question the work is paused on, see askingNote), `working`, where and how commands run (`here`: the
 * folder's branch right now, see folderNote; `env`, `tools`, `missing`, `vars`, `code`, see runHowTo), the other open
 * projects (`others`, `issueOthers`), the models a task may suggest (`models`, see taskModelHowTo), whether the
 * branch has a Claude job to look into (`jobLog`) and the project's other branches (`branches`, names).
 */
export function chatStandingSections({ branch, github = null, asking = null, working = false, here = '', env = null, tools = [], missing = '', vars = '', code = '', others = [], issueOthers = others, models = null, jobLog = false, branches = [] }) {
  const howEnv = chatEnvNote(env, tools);
  const runs = [here, howEnv, missing, vars, code].filter(Boolean).join(' ');
  const otherBranches = (branches ?? []).filter((n) => n && n !== branch);
  const [projects, suggest, log] = sharedStandingSections({ github, others, issueOthers, models, jobLog });
  return [
    { name: 'asking', text: asking ? `(${askingNote(asking)})\n` : '', key: asking ? String(asking.question ?? '') : '', label: 'the question the work is paused on (still not answered: what the person writes here is not the answer)', gone: '(The work on this branch is no longer paused on a question.)\n' },
    { name: 'working', text: workingNote(working), label: `whether Claude is working on this branch: ${working ? 'it is' : 'it is not'}` },
    { name: 'runs', text: runs ? `(About the commands you ask to run: ${runs})\n` : '', label: 'where and how the commands you ask to run run', gone: '(The earlier notes about where and how your commands run no longer apply.)\n' },
    projects,
    suggest,
    log,
    // (Only which branches there are counts as a change, not their order.)
    { name: 'branches', text: otherBranchesNote(otherBranches, branch), key: otherBranches.slice().sort().join('\n'), label: 'the project\'s other branches', gone: '(This project has no other branches now.)\n' },
  ];
}

/**
 * The told-with-the-message sections both chats share (see chatStandingSections and duringBuildStandingSections):
 * the other open projects (`others` for tasks, `issueOthers` for issues; `github`: whether this project is on GitHub),
 * the models a task may suggest (`models`) and whether there is a Claude job on the branch to look into (`jobLog`).
 */
function sharedStandingSections({ github = null, others = [], issueOthers = others, models = null, jobLog = false }) {
  const projects = [...(others.length ? [otherProjectHowTo(others)] : []), ...(issueOthers.length ? [otherProjectIssueHowTo(issueOthers, { only: !github })] : [])].join(' ');
  return [
    { name: 'projects', text: projects ? `(${projects})\n` : '', label: 'the other open projects', gone: '(No other project is open in Branch Space now: tasks and issues are for this project only.)\n' },
    { name: 'models', text: chatSuggestsModels(models) ? `(${taskModelHowTo(models)})\n` : '', label: 'the models a task may suggest', gone: '(You may no longer suggest a model or reasoning level for a task: leave those lines out.)\n' },
    { name: 'jobLog', text: jobLog ? `(${JOB_LOG_RULE})\n` : '', label: 'how to look into the job on this branch' },
  ];
}

/** What the builder was asked to do (`task`), as the side chat is told it (see duringBuildStandingSections). */
export function builderTaskNote(task) {
  return task ? `The builder was asked to:\n"""\n${clip(String(task), MAX_CONTEXT)}\n"""\n` : '';
}

/**
 * The parts of what the side chat (while Claude is still building) is told that can change between turns, kept out of
 * its system prompt (see duringBuildSystemPrompt) and sent with the message when they are new or changed (see
 * toldSections in chatTold.js): what the builder was asked (`task`), the other open projects (`others`,
 * `issueOthers`), the models a task may suggest (`models`) and whether the branch has a Claude job to look into
 * (`jobLog`).
 */
export function duringBuildStandingSections({ task = null, github = null, others = [], issueOthers = others, models = null, jobLog = false }) {
  return [
    { name: 'buildTask', text: builderTaskNote(task), label: 'what the builder was asked to do' },
    ...sharedStandingSections({ github, others, issueOthers, models, jobLog }),
  ];
}

/**
 * Standing instructions for the side chat while Claude is still building the branch: a separate, read-only Claude
 * that answers questions about the work in progress (the builder's folder is `folder`). It can't change anything,
 * can't run commands, and can't pass messages to the builder. Like chatSystemPrompt, the same text in every turn of
 * the side conversation, so its prompt cache holds: it depends only on the `branch`, the builder's `folder`, the
 * project's `github`, the allowed `sites`, the extra `readFolders` and the job logs folder (`jobLogs`). What can change between turns (the other open projects, the models a
 * task may suggest, whether there is a job to look into, what the builder was asked) goes in the turn message
 * instead, see duringBuildStandingSections.
 */
export function duringBuildSystemPrompt({ branch, folder, github = null, sites = CHAT_SETTINGS_DEFAULTS.webSites, readFolders = [], jobLogs = null }) {
  return [
    'You are chatting with the owner of this software project inside Branch Space, an app where Claude builds each',
    `feature on its own branch. Right now another Claude (the builder) is still working on branch \`${branch}\`: the work`,
    'is NOT finished yet. You are a separate helper the person can ask about the work in progress while it goes on.',
    `The builder's working folder is ${folder}: it holds the half-finished work as it is right now, including changes`,
    'not committed yet, and it may change while you look. You are told what the builder was asked and its latest steps.',
    'Read files when it helps you give a grounded answer. You can NOT change anything: never try to edit, write or',
    'delete files, and you cannot run commands or scripts here. You also cannot pass messages or instructions to the',
    'builder, and nothing said here reaches it while it works: if the person wants to change direction, tell them',
    'plainly that they can wait for the work to finish and then ask for changes in this chat, or stop the work.',
    'Never say the work is done or that something definitely works: say what you see so far, and that it may still change.',
    'When the work finishes, this conversation is shown to the builder as background for the next chat message.',
    readFetchRule(sites, readFolders, { jobLogs }),
    PROJECT_FILE_CHAT_RULE,
    taskHowTo(branch, [], null),
    issueHowTo(),
    projectIssueHowTo(github, []),
    laterHowTo({ working: true, building: true }),
    makeHowTo(),
    QUOTE_BLOCK_NOTE,
    'Your own to-do or task tools are not this list: never use them for it. Only add tasks the person asked for or agreed to.',
    'The person is a developer who may not read every change themselves. Reply concisely, technical terms are fine, keep',
    'answers short unless asked for detail, give a clear opinion with your reasons, and mention trade-offs or risks you see.',
    'Each message from the person starts with notes from Branch Space (how the work stands, what the builder was asked,',
    'the task list, the other projects, …). Parts that have not changed since an earlier message are not repeated: a',
    'line says which, and what you were told about them then still holds.',
  ].join(' ');
}

/**
 * The text sent to the side chat for one turn while Claude is still building: the latest state of the work
 * (`live`, see Jobs.liveWork), the conversation so far (`history`, when the side session is new) and the message.
 * - `standing`: what can change between turns (see duringBuildStandingSections), as told in this turn; without it,
 *   what the builder was asked (`live.task`) is told in full.
 * - `taskNote`: the task list as told in this turn (see taskListTurn), instead of the whole `taskList`.
 */
export function duringBuildPrompt({ text, branch, live, history = [], attached = '', taskList = [], tasksFile = null, taskNote = null, standing = null, issues = '', running = '', chatFiles = [], asked = '' }) {
  const parts = [`(Claude is still working on branch \`${branch}\`; this is how the work stands right now.)`];
  const told = standing ?? builderTaskNote(live?.task);
  if (told) parts.push(told.trim());
  if (live?.activity) parts.push(`What it is doing now: ${clip(String(live.activity), 600)}`);
  if (live?.steps?.length) {
    let steps = live.steps.join('\n');
    if (steps.length > MAX_CONTEXT) steps = `…${steps.slice(-MAX_CONTEXT)}`;
    parts.push(`Its latest steps, oldest first:\n${steps}`);
  }
  parts.push(live?.commits ? `What it has saved so far (newest first):\n${live.commits}` : 'It has not saved (committed) anything yet.');
  parts.push(live?.changed ? `Files changed since its last save (git status):\n${clip(live.changed, 4000)}` : 'No files changed since its last save.');
  if (history.length) {
    let transcript = history.map((m) => `${m.role === 'user' ? 'Person' : m.role === 'handoff' ? 'Branch Space' : 'Claude'}: ${m.text}${m.role === 'user' ? askedAbout(m) : ''}`).join('\n\n');
    if (transcript.length > MAX_TRANSCRIPT) transcript = `…${transcript.slice(-MAX_TRANSCRIPT)}`;
    parts.push(`Earlier in this chat about the branch:\n\n${transcript}`);
  }
  const listed = taskNote ?? taskListNote(taskList, { tasksFile });
  if (listed) parts.push(listed.trim());
  if (issues) parts.push(issues.trim());
  if (running) parts.push(running.trim());
  const goAlong = chatFilesNote(chatFiles);
  if (goAlong) parts.push(goAlong.trim());
  parts.push('---');
  if (attached) parts.push(`(${attached})`);
  if (asked) parts.push(asked);
  parts.push(text || (asked && !attached ? '(See the run I asked about.)' : '(See the attached files.)'));
  return parts.join('\n\n');
}

/**
 * What the Claude that built the branch is told about the side chat held while it was still working (`talk`: those
 * messages), as background for the first message once it has finished.
 */
export function sideTalkNote(talk) {
  if (!talk?.length) return '';
  let transcript = talk.map((m) => `${m.role === 'user' ? 'Person' : 'Helper'}: ${m.text}`).join('\n\n');
  if (transcript.length > MAX_TRANSCRIPT) transcript = `…${transcript.slice(-MAX_TRANSCRIPT)}`;
  return [
    '(While you were still working on the branch, I asked about it in this chat. A separate helper Claude answered,',
    'which could only look at the half-finished work; you did not see this then. It was:\n\n',
    `${transcript}\n\nKeep it in mind, but the work may have changed since.)\n`,
  ].join(' ');
}

/**
 * The note that starts the chat on a task's branch when the person opens it from the chat where the task was added
 * (`from`: that chat's branch, `fromName`: how the person knows it): what the task is and, when Claude summed it up
 * there (see discussedHowTo), what was talked about. Not the conversation itself. Null without a task title or
 * description.
 */
export function handoffMessage(branch, { from = null, fromName = null, taskId = null, title = '', prompt = '', discussed = '' } = {}) {
  title = String(title ?? '').trim();
  prompt = String(prompt ?? '').trim();
  if (!title && !prompt) return null;
  discussed = String(discussed ?? '').trim();
  const where = fromName || (from ? `the chat about ${from}` : 'another chat');
  return {
    role: 'handoff',
    branch,
    ...(from ? { from } : {}),
    ...(fromName ? { fromName } : {}),
    ...(taskId ? { taskId: String(taskId) } : {}),
    title,
    prompt,
    ...(discussed ? { discussed } : {}),
    text: `Opened from ${where}, where the task "${title || 'Task'}" was added.${discussed ? ` ${discussed}` : ''}`,
    at: Date.now(),
  };
}

/** What Claude in the branch's chat is told about a handoff note (see handoffMessage). */
export function handoffNote(m) {
  const lines = [
    `(The person opened this chat from ${m.fromName ?? (m.from ? `the chat about \`${m.from}\`` : 'another chat')}, where the task this branch was made for`,
    'was added. Branch Space started this chat with a short note about it, so you know what the work is for without',
    `the person explaining it again. The task: "${m.title || 'Task'}"\n${clip(String(m.prompt ?? ''), MAX_CONTEXT)}`,
  ];
  if (m.discussed) lines.push(`\nWhat was talked about there: ${m.discussed}`);
  return `${lines.join(' ')})`;
}

/**
 * Take the "Project: <name>" line out of a block's `lines` (in place) and return the name, or ''. The line sits right
 * next to the title (`at`: where the title line was, -1 without one) or first, so a text that mentions "Project:"
 * further down stays whole.
 */
function takeProjectLine(lines, at) {
  return takeHeaderLines(lines, at, ['project']).project ?? '';
}

/**
 * Take the "<name>: <value>" lines (`names`, lower case) that sit together right next to the title out of a block's
 * `lines` (in place), as takeProjectLine does for one: { name: value } for those found, each name once. `at` is where
 * the title line was (-1 without one: then they are the first lines). A line further down stays in the text.
 */
function takeHeaderLines(lines, at, names) {
  const pat = new RegExp(`^\\s*\\**(${names.join('|')})\\**\\s*:\\s*`, 'i');
  const found = {};
  let pos = at >= 0 ? at : lines.findIndex((l) => l.trim());
  const nameOf = (i) => (i >= 0 && i < lines.length ? pat.exec(lines[i] ?? '')?.[1]?.toLowerCase() : undefined);
  for (;;) {
    const i = (at >= 0 ? [pos, pos - 1] : [pos]).find((j) => nameOf(j) && !(nameOf(j) in found));
    if (i === undefined) break;
    found[nameOf(i)] = lines[i].replace(pat, '').replace(/\*\*/g, '').trim().replace(/^["'`]|["'`]$/g, '').trim();
    lines.splice(i, 1);
    if (i < pos) pos -= 1;
  }
  return found;
}

/** The id in `list` (MODELS or EFFORTS) that Claude's words name ("opus", "Opus", "extra high", "High reasoning"), or ''. */
function idNamed(list, words) {
  const w = String(words ?? '').toLowerCase().replace(/\breasoning\b/g, '').replace(/[.\s]+$/, '').trim();
  if (!w) return '';
  const exact = list.find((x) => x.id && (x.id === w || x.name.toLowerCase() === w || x.name.toLowerCase().split(' (')[0] === w));
  if (exact) return exact.id;
  const tokens = w.split(/[^a-z]+/);
  return list.find((x) => x.id && tokens.includes(x.id))?.id ?? '';
}

/**
 * Claude's suggested model and reasoning level for a task from the chat ({ model, effort, why } as Claude wrote them),
 * kept only as allowed right now by `planModels` (see cleanPlanModels; null: Claude may not suggest at all): a model
 * Claude may not use, or an unknown level, is dropped quietly. { model, effort, by: 'chat', why? }, or null.
 */
function chatTaskModel({ model, effort, why }, planModels) {
  if (!planModels) return null;
  const pm = cleanPlanModels(planModels);
  if (!pm.suggest) return null;
  const m = idNamed(MODELS, model);
  return cleanTaskModel({ model: mayPlanModel(m, pm) ? m : '', effort: idNamed(EFFORTS, effort), why: String(why ?? '') }, { by: 'chat', strict: false });
}

/**
 * A ```task block Claude wrote (a "Title: …" line, then the description; or JSON with title/description), read into
 * { title, prompt }, or null when it isn't a usable task. A task for another open project (a "Project: …" line among
 * the first lines, or "project" in JSON) also has `project`, the name Claude wrote.
 * "Model: …", "Reasoning: …" and "Why: …" lines next to the title (or model / effort / why in JSON) are Claude's
 * suggestion of how to build it: always taken out of the description, and kept as `model` ({ model, effort,
 * by: 'chat', why? }) only when `planModels` (see cleanPlanModels; null: not at all) allows them right now; a model or
 * level that isn't allowed is dropped quietly. A task for another project never keeps one (its settings may differ).
 * A "Discussed: …" line (next to the title or last; "discussed" in JSON) is Claude's short summary of the talk that led
 * to the task, kept as `discussed` for the handoff note (see discussedHowTo) and never part of the description.
 * A "Branch: …" line ("branch" in JSON) asks for the task to be built right on the chat's own branch ("Branch: this",
 * see branchLineHowTo): kept as `branch`, what Claude wrote, for Chats.taskMessage to check; never part of the description.
 */
export function taskBlock({ body }, { planModels = null } = {}) {
  let title = '';
  let prompt = '';
  let project = '';
  let wanted = {};
  let discussed = '';
  let issues = null;
  let branch = '';
  const json = body.trim().startsWith('{') ? extractObject(body) : null;
  if (json) {
    title = String(json.title ?? '').trim();
    prompt = String(json.description ?? json.prompt ?? json.task ?? '').trim();
    project = String(json.project ?? '').trim();
    discussed = String(json.discussed ?? '').trim();
    branch = String(json.branch ?? '').trim();
    issues = issueNumbers(json.issue ?? json.issues);
    wanted = { model: json.model, effort: json.effort ?? json.reasoning, why: json.why ?? json.modelWhy };
  } else {
    const lines = body.split('\n');
    const at = lines.findIndex((l) => /^\s*\**title\**\s*:/i.test(l));
    if (at >= 0) {
      title = lines[at].replace(/^\s*\**title\**\s*:\s*/i, '').replace(/\*\*/g, '').trim();
      lines.splice(at, 1);
    }
    const head = takeHeaderLines(lines, at, ['project', 'model', 'reasoning', 'effort', 'why', 'discussed', 'issues', 'issue', 'fixes', 'branch']);
    issues = issueNumbers(head.issue ?? head.issues ?? head.fixes);
    project = head.project ?? '';
    branch = head.branch ?? '';
    wanted = { model: head.model, effort: head.reasoning ?? head.effort, why: head.why };
    discussed = head.discussed ?? '';
    // (Claude may also have put the "Discussed:" line last instead.)
    const last = lines.findLastIndex((l) => l.trim());
    if (!discussed && last >= 0 && DISCUSSED_LINE.test(lines[last])) discussed = lines.splice(last, 1)[0].replace(DISCUSSED_LINE, '').replace(/\*\*/g, '').trim();
    prompt = lines.join('\n').replace(/^\s*(description|task)\s*:\s*/i, '').trim();
  }
  if (!prompt) return null; // not a usable task: left in the reply for the person to see
  // (Issue numbers are of this project's GitHub repository: a task for another project doesn't keep them.)
  if (project) return { title, prompt, project };
  const model = chatTaskModel(wanted, planModels);
  discussed = clip(String(discussed ?? '').replace(/\s+/g, ' ').trim(), MAX_DISCUSSED);
  return { title, prompt, ...(model ? { model } : {}), ...(discussed ? { discussed } : {}), ...(issues?.length ? { issues } : {}), ...(branch ? { branch: clip(branch, 200) } : {}) };
}

/**
 * Whether what Claude wrote on a task block's "Branch:" line (`said`) asks to build the task right on the chat's own
 * branch `branch`: "this" ("this branch", "here") or that branch's own name. Anything else names another branch, which
 * isn't allowed.
 */
export function meansThisBranch(said, branch) {
  const w = String(said ?? '').trim().replace(/^[`"']|[`"'.]$/g, '').trim();
  return /^(this|this branch|here|this one)$/i.test(w) || (!!branch && w === branch);
}

/** The GitHub issues `task` is linked to, for its message in the chat: { issues: [{ number, url, title }] } or {}. */
/**
 * Which of another project's copies (`copies`, as its receiveTask made them, in order, skipping files that were gone)
 * is which of this chat's `files`: { [this chat's file id]: that project's record }.
 */
export function matchCopies(files = [], copies = []) {
  const out = {};
  let j = 0;
  for (const a of files) {
    const c = copies[j];
    if (c && c.name === a.name && (a.size == null || c.size == null || c.size === a.size)) {
      out[a.id] = c;
      j += 1;
    }
  }
  return out;
}

const linkedIssues = (task) => (taskIssues(task).length ? { issues: taskIssues(task) } : {});

/**
 * The GitHub issue numbers in what Claude wrote on an "Issue:" line ("20", "#20", "#20, #21", "#20 and #21", an
 * issue's web address; or a number or list in JSON), smallest first; [] for "none" (or nothing usable), null when
 * there was no such line.
 */
export function issueNumbers(value) {
  if (value == null) return null;
  const text = (Array.isArray(value) ? value.join(', ') : String(value)).trim();
  if (!text) return null;
  const found = [...text.matchAll(/\/issues\/(\d+)|(?:^|[^\w/.-])#?(\d+)(?![\w.])/g)].map((m) => Number(m[1] ?? m[2]));
  return [...new Set(found.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
}

const DISCUSSED_LINE = /^\s*\**discussed\**\s*:\s*/i;
// (A summary in a sentence or two; anything longer is cut.)
const MAX_DISCUSSED = 600;

/**
 * Take the tasks Claude asked to add (```task blocks, see taskBlock) out of a reply. Returns { text: the reply
 * without them, tasks: [{ title, prompt, project?, model? }] }. `planModels`: which models Claude may suggest (see
 * taskBlock; null: none).
 */
export function takeTasks(reply, { planModels = null } = {}) {
  const { text, found } = takeBlocks(reply, { task: (block) => taskBlock(block, { planModels }) });
  return { text, tasks: found.map((f) => f.value) };
}

/**
 * A ```task-edit block Claude wrote (a "Task: <number>" line, an optional "Title: …" line, then the new description,
 * if any), read into { id, title, prompt } (title and prompt '' when left out), or null when it names no task or
 * changes nothing.
 */
export function taskEditBlock({ body }) {
  const lines = body.split('\n');
  const idAt = lines.findIndex((l) => /^\s*\**(task|id)\**\s*:\s*\**\s*#?\s*\d+\s*\**\s*$/i.test(l));
  if (idAt < 0) return null; // no task named: left in the reply for the person to see
  const id = lines[idAt].match(/(\d+)/)[1];
  lines.splice(idAt, 1);
  const at = lines.findIndex((l) => /^\s*\**title\**\s*:/i.test(l));
  let title = '';
  if (at >= 0) {
    title = lines[at].replace(/^\s*\**title\**\s*:\s*/i, '').replace(/\*\*/g, '').trim();
    lines.splice(at, 1);
  }
  // An "Issue:" line (next to the Title or Task line) changes the issues the task is linked to; "none" unlinks them.
  const head = takeHeaderLines(lines, at >= 0 ? at : Math.min(idAt, lines.length), ['issues', 'issue', 'fixes']);
  const issues = issueNumbers(head.issue ?? head.issues ?? head.fixes);
  const prompt = lines.join('\n').replace(/^\s*(description|task)\s*:\s*/i, '').trim();
  if (!prompt && !title && !issues) return null;
  return { id, title, prompt, ...(issues ? { issues } : {}) };
}

/**
 * Take the task changes Claude wrote (```task-edit blocks, see taskEditBlock) out of a reply. Returns { text: the
 * reply without them, edits: [{ id, title, prompt }] }.
 */
export function takeTaskEdits(reply) {
  const { text, found } = takeBlocks(reply, { 'task-edit': taskEditBlock });
  return { text, edits: found.map((f) => f.value) };
}

/**
 * A ```task-remove block Claude wrote (a "Task: <number>" line and an optional "Why: <one sentence>" line), read into
 * { id, why } (`why` '' when left out), or null when it names no task, or (`known`: the numbers on the task list)
 * names one that isn't there, so the person sees that it couldn't be read.
 */
export function taskRemoveBlock({ body }, { known = null } = {}) {
  const lines = body.split('\n');
  const idAt = lines.findIndex((l) => /^\s*\**(task|id)\**\s*:\s*\**\s*#?\s*\d+\s*\**\s*$/i.test(l));
  if (idAt < 0) return null;
  const id = lines[idAt].match(/(\d+)/)[1];
  if (known && !known.has(id)) return null;
  const why = lines.find((l) => /^\s*\**(why|reason)\**\s*:/i.test(l))?.replace(/^\s*\**(why|reason)\**\s*:\s*/i, '').replace(/\*\*/g, '').trim() ?? '';
  return { id, why: clip(why, 300) };
}

/**
 * A ```read-folder block Claude wrote (see READ_FOLDER_ASK in chatGuard.js: a "folder: <absolute path>" line and a
 * "why: <one sentence>" line), read into { folder: as written, why } (`why` '' when left out), or null when it names
 * no folder (or a path too long to be one), so the person sees that it couldn't be read. The folder is checked when
 * its card is made (see Chats.readFolderMessage), not here.
 */
export function readFolderBlock({ body }) {
  const field = (names) => {
    const re = new RegExp(`^\\s*\\**(?:${names})\\**\\s*:\\s*`, 'i');
    const line = body.split('\n').find((l) => re.test(l));
    return line == null ? null : line.replace(re, '').replace(/\*\*/g, '').trim();
  };
  // (A path may come in backticks or quotes; those aren't part of it.)
  const folder = (field('folder|path|dir|directory') ?? '').replace(/^([`'"])(.*)\1$/, '$2').trim();
  if (!folder || folder.length > 4096) return null;
  return { folder, why: clip(field('why|reason') ?? '', 300) };
}

/**
 * Take the folders Claude asked to read (```read-folder blocks, see readFolderBlock) out of a reply. Returns
 * { text: the reply without them, asks: [{ folder, why }] }. Nothing is allowed by this: each becomes a card.
 */
export function takeReadFolders(reply) {
  const { text, found } = takeBlocks(reply, { 'read-folder': readFolderBlock });
  return { text, asks: found.map((f) => f.value) };
}

// What Claude is told happened to a read-folder card, after its text (see Chats.readFolderMessage): in the history of a
// new session (see chatPrompt), and once with the next message (see readFolderReport).
const READ_FOLDER_SAID = {
  asking: '; waiting for the person to press "Allow for this project"',
  added: '; the person allowed it, so this project\'s chats may read it from the message after that on',
  declined: '; the person chose "Not now": do not ask for it again unless they bring it up',
};

/**
 * What came of the folders Claude asked to read since it last heard (`messages`: read-folder cards the person allowed
 * or turned down), told with the next message; '' for none. A folder allowed is also in the list of folders it may
 * read (see readFetchRule), this says it was the one it asked for.
 */
export function readFolderReport(messages = []) {
  const said = messages.map((m) => (m.status === 'added'
    ? `The person allowed ${m.folder}: you may read it now (read-only).`
    : m.status === 'declined' ? `The person chose not to allow ${m.folder} (Not now): do not ask for it again unless they bring it up.`
      : m.status === 'already' ? `The person allowed ${m.folder}, which this project's chats may read already: you may read it now (read-only).`
        : m.status === 'refused' ? `The person allowed ${m.folder}, but it could not be added: ${m.reason ?? 'refused'}` : '')).filter(Boolean);
  return said.length ? `(About the folders you asked to read: ${said.join(' ')})\n` : '';
}

/**
 * A read-folder card whose outcome Claude hasn't been told yet (see readFolderReport): allowed or turned down, or one
 * the person pressed Allow on that turned out to be on the list already or couldn't be added (`answeredAt`).
 */
const folderAskNews = (m) => m.role === 'read-folder' && !m.reported && (m.status === 'added' || m.status === 'declined' || (!!m.answeredAt && (m.status === 'already' || m.status === 'refused')));

/**
 * An ```open-site block Claude wrote (see OPEN_SITE_ASK in chatGuard.js: a "site: <host>" line and a "why: <one
 * sentence>" line), read into { site: as written, why } (`why` '' when left out), or null when it names no site (or
 * text too long to be one), so the person sees that it couldn't be read. The site is checked when its card is made
 * (see Chats.openSiteMessage), not here.
 */
export function openSiteBlock({ body }) {
  const field = (names) => {
    const re = new RegExp(`^\\s*\\**(?:${names})\\**\\s*:\\s*`, 'i');
    const line = body.split('\n').find((l) => re.test(l));
    return line == null ? null : line.replace(re, '').replace(/\*\*/g, '').trim();
  };
  // (A site may come in backticks, quotes or <>; those aren't part of it.)
  const site = (field('site|host|domain|url|address') ?? '').replace(/^([`'"])(.*)\1$/, '$2').replace(/^<(.*)>$/, '$1').trim();
  if (!site || site.length > 2048) return null;
  return { site, why: clip(field('why|reason') ?? '', 300) };
}

/**
 * Take the sites Claude asked to open (```open-site blocks, see openSiteBlock) out of a reply. Returns
 * { text: the reply without them, asks: [{ site, why }] }. Nothing is allowed by this: each becomes a card.
 */
export function takeOpenSites(reply) {
  const { text, found } = takeBlocks(reply, { 'open-site': openSiteBlock });
  return { text, asks: found.map((f) => f.value) };
}

// What Claude is told happened to an open-site card, after its text (see Chats.openSiteMessage): in the history of a
// new session (see chatPrompt), and once with the next message (see openSiteReport).
const OPEN_SITE_SAID = {
  asking: '; waiting for the person to press "Allow"',
  added: '; the person allowed it, so chats may open it from the message after that on',
  declined: '; the person chose "Not now": do not ask for it again unless they bring it up',
};

/**
 * What came of the sites Claude asked to open since it last heard (`messages`: open-site cards the person answered),
 * told with the next message; '' for none. A site allowed is also in the list of sites it may open (see
 * readFetchRule), this says it was the one it asked for.
 */
export function openSiteReport(messages = []) {
  const said = messages.map((m) => (m.status === 'added'
    ? `The person allowed ${m.site}: you may open its pages with WebFetch now.`
    : m.status === 'declined' ? `The person chose not to allow ${m.site} (Not now): do not ask for it again unless they bring it up.`
      : m.status === 'already' ? `The person allowed ${m.site}, which chats may open already: you may open its pages with WebFetch now.`
        : m.status === 'refused' ? `The person allowed ${m.site}, but it could not be added: ${m.reason ?? 'refused'}` : '')).filter(Boolean);
  return said.length ? `(About the sites you asked to open: ${said.join(' ')})\n` : '';
}

/** An open-site card whose outcome Claude hasn't been told yet (see openSiteReport), as folderAskNews for folders. */
const siteAskNews = (m) => m.role === 'open-site' && !m.reported && (m.status === 'added' || m.status === 'declined' || (!!m.answeredAt && (m.status === 'already' || m.status === 'refused')));

/** An access card (see ACCESS_ROLES) whose outcome Claude hasn't been told yet: told with the next turn, then marked. */
const accessNews = (m) => folderAskNews(m) || siteAskNews(m);

/** What came of the access cards Claude asked for since it last heard (`messages`, see accessNews), for the next turn. */
const accessReport = (messages) => readFolderReport(messages.filter(folderAskNews)) + openSiteReport(messages.filter(siteAskNews));

/**
 * Take the task removals Claude asked for (```task-remove blocks, see taskRemoveBlock) out of a reply. Returns
 * { text: the reply without them, removals: [{ id, why }] }. Nothing is removed by this: each becomes a card.
 */
export function takeTaskRemovals(reply, { known = null } = {}) {
  const { text, found } = takeBlocks(reply, { 'task-remove': (block) => taskRemoveBlock(block, { known }) });
  return { text, removals: found.map((f) => f.value) };
}

/**
 * A titled block (```issue or ```project-issue: a "Title: …" line, then the text), read into { title, body }, or null
 * when it has neither. With `withProject`, a "Project: …" line next to the title also gives `project`.
 */
function titledBlock(inner, { project: withProject = false } = {}) {
  const lines = inner.split('\n');
  const at = lines.findIndex((l) => /^\s*\**title\**\s*:/i.test(l));
  let title = '';
  if (at >= 0) {
    title = lines[at].replace(/^\s*\**title\**\s*:\s*/i, '').replace(/\*\*/g, '').trim();
    lines.splice(at, 1);
  }
  const project = withProject ? takeProjectLine(lines, at) : '';
  const body = lines.join('\n').replace(/^\s*(body|description)\s*:\s*/i, '').trim();
  if (!body && !title) return null;
  return project ? { title: title.slice(0, 200), body, project } : { title: title.slice(0, 200), body };
}

/** An ```issue block Claude wrote for Branch Space itself, read into { title, body }, or null (see titledBlock). */
export const issueBlock = ({ body }) => titledBlock(body);

/** A ```project-issue block, read into { title, body, project? }, or null (see titledBlock). */
export const projectIssueBlock = ({ body }) => titledBlock(body, { project: true });

/**
 * Take the issues for Branch Space Claude wrote (```issue blocks: a "Title: …" line, then the text) out of a reply.
 * Returns { text: the reply without them, issues: [{ title, body }] }. The name must match exactly, so it never
 * takes a ```project-issue block, nor takeProjectIssues an ```issue one.
 */
export function takeIssues(reply) {
  const { text, found } = takeBlocks(reply, { issue: issueBlock });
  return { text, issues: found.map((f) => f.value) };
}

/**
 * Take the issues for the project's own code Claude drafted (```project-issue blocks, laid out like ```issue ones)
 * out of a reply. Returns { text: the reply without them, issues: [{ title, body }] }; an issue the person said is
 * for another open project (a "Project: …" line next to the title) also has `project`, the name Claude wrote.
 */
export function takeProjectIssues(reply) {
  const { text, found } = takeBlocks(reply, { 'project-issue': projectIssueBlock });
  return { text, issues: found.map((f) => f.value) };
}

/**
 * Where the chat's commands run, as Claude is told (see Chats.runFolder). For the project's own folder, `here` (what
 * it has open, see folderHead) and `sha` (where the branch points) say which branch it is on right now.
 */
export function runPlace(branch, defaultBranch, folder = null, { here = null, sha = null } = {}) {
  if (defaultBranch && branch === defaultBranch) {
    const note = folderNote(here, branch, sha);
    return `the project's own folder${folder ? ` (${folder})` : ''}, which may also hold files that are not saved on the branch yet (you can read them there)${note ? `. ${note}` : ''}`;
  }
  return `a copy of the project on branch \`${branch}\` (a temporary copy: files the commands write there that git doesn't keep, such as results, are moved to the branch's results folder kept by Branch Space, which its panel lists)`;
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * What Claude is told about its blocks that probably ended early at a longer fence inside them (see strayFenceAfter in
 * chatBlocks.js): they were acted on cut short (or not at all), so it should send them again. '' for none.
 */
export function cutShortNote(messages) {
  if (!messages.length) return '';
  const names = [...new Set(messages.filter((m) => !m.unclosed).map((m) => m.name ?? m.role))].map((n) => `\`${n}\``).join(', ');
  const open = messages.filter((m) => m.unclosed);
  const openNote = open.length
    ? `(About the blocks in your last reply: your ${[...new Set(open.map((m) => m.name ?? m.role))].map((n) => `\`${n}\``).join(', ')} block was never closed: the reply ended inside it, so the command may be cut off, and the app showed a warning. Send it again, complete, with its closing fence.)\n`
    : '';
  if (open.length === messages.length) return openNote;
  return openNote + (
    `(About the blocks in your last reply: your ${names} block was probably cut short. A longer fence inside it (a line of ` +
    'more backticks than the block opened with) ended it early, so it was acted on without the rest, and the app showed a ' +
    'warning. Send it again with the outer fence longer than any fence inside it, for example five backticks around a ' +
    'block that holds a line of four.)\n'
  );
}

/**
 * What a conversation that continues the build session is told on the turns between the whole how-to (see howToTold
 * in chatTold.js): that this is still the chat, and that tasks and the other blocks work as told before. Short, but it
 * names the task block, so the builder doesn't fall back to answering that it can't add tasks.
 */
export const BUILD_REMINDER =
  "(We are still in Branch Space's chat about this branch. Add tasks, issues, runs, later commands and files with the " +
  'blocks described earlier in this conversation and in your instructions (a ```task block for a task); never say you ' +
  "can't add tasks. Please do not change anything.)\n";

/**
 * The text sent to Claude for one turn.
 * - `fromBuild`: this is the first message, continuing the Claude session that built the branch.
 * - `build`: what Claude was asked to do on the branch and what it reported, for when that session can't be continued.
 * - `history`: the conversation so far, repeated when it can't be continued directly.
 * - `asking`: the question the work is paused on ({ question }), if any: the first message then says the person
 *   wants to talk it over before answering (the standing instructions say the rest, see askingNote).
 * - `github`: the project's "owner/name" on GitHub, or null (see projectIssueHowTo).
 * - `issues`: what Claude is told about the project's GitHub issues and pull requests (PRs) with this message (see GithubOverview.issueNote), or ''.
 * - `sideTalk`: what was said in the side chat while Claude was still building ([{ role, text }]), which the
 *   session continued here never saw (see sideTalkNote).
 * - `handoff`: the handoff notes the chat was started with (see handoffMessage), for a continued session that never
 *   saw them (see handoffNote).
 * - `continuesBuild`: the conversation goes on in the Claude session that built the branch. That session remembers
 *   working as a builder, so it is told how tasks (and issues, runs, …) are added from the chat; without this, Claude
 *   there tends to answer that it can't add tasks.
 * - `remindOnly`: with `continuesBuild`, this turn gets only the one-line reminder (see BUILD_REMINDER) instead of the
 *   whole how-to, which it was told a few turns ago (see howToTold in chatTold.js).
 * - `taskNote`: the task list as told in this turn (see taskListTurn), instead of the whole `taskList`.
 * - `standing`: what can change between turns (see chatStandingSections), as told in this turn.
 */
export function turnPrompt({ text, branch, fromBuild = false, build = null, history = [], continuesBuild = fromBuild, remindOnly = false, attached = '', asking = null, runWhere = null, ran = '', github = null, sideTalk = [], handoff = [], taskList = [], tasksFile = null, taskNote = null, standing = '', issues = '', running = '', folderNews: aboutFolder = '', chatFiles = [], asked = '' }) {
  const parts = [];
  if (fromBuild && asking) {
    parts.push(
      `(You stopped your work above on branch \`${branch}\` to ask me a question. Before I answer it, I would like to ` +
        'talk it over here; please do not change anything. What I write in this chat is not my answer yet: you will ' +
        'get my answer separately, once I press the answer button, and then carry on with the work.)\n',
    );
  } else if (fromBuild) {
    parts.push(
      `(Your work above is finished and saved on branch \`${branch}\`. The folder shows the branch as it is now, which ` +
        'may include later changes. I would like to talk about it; please do not change anything.)\n',
    );
  }
  if (continuesBuild && remindOnly) parts.push(BUILD_REMINDER);
  else if (continuesBuild) {
    // (The same texts as the system prompt's; what changes from turn to turn comes in `standing`.)
    parts.push(`(We are now in Branch Space's chat about this branch. ${taskHowTo(branch, [], null)} ${issueHowTo()} ${projectIssueHowTo(github, [])} ${runHowTo({ where: runWhere ?? runPlace(branch, null) })} ${laterHowTo({ working: null })} ${makeHowTo()} ${QUOTE_BLOCK_NOTE})\n`);
  }
  // (A continued build session already knows what was built.)
  if (!fromBuild && build?.task) {
    const lines = [`Some background: Claude built branch \`${branch}\` earlier. It was asked to:\n${clip(build.task, MAX_CONTEXT)}`];
    if (build.summary) lines.push(`When it finished it reported:\n${clip(build.summary, MAX_CONTEXT)}`);
    parts.push(`${lines.join('\n\n')}\n\n---\n`);
  }
  for (const h of handoff) parts.push(`${handoffNote(h)}\n`);
  if (sideTalk.length) parts.push(sideTalkNote(sideTalk));
  if (history.length) {
    const said = (m) => {
      if (m.role === 'task') return `(${m.text})`;
      if (m.role === 'run') {
        const out = String(m.output ?? '').trim();
        const end = out ? `; its output ended with:\n${clip(out.slice(-1500), 1500)}` : '';
        const cmd = `\`${m.command}\`${changedNote(m)}`;
        return m.status === 'skipped' ? `(Asked to run ${cmd}; the person chose not to run it)` : `(Asked to run ${cmd}: it ${m.status === 'done' ? `finished with exit code ${m.exitCode}` : m.status}${end})`;
      }
      if (m.role === 'later') return laterSaid(m);
      if (m.role === 'job-action') return jobActionSaid(m);
      if (m.role === 'task-remove') return `(${m.text}${TASK_REMOVE_SAID[m.status] ?? ''})`;
      if (m.role === 'read-folder') return `(${m.text}${READ_FOLDER_SAID[m.status] ?? ''})`;
      if (m.role === 'open-site') return `(${m.text}${OPEN_SITE_SAID[m.status] ?? ''})`;
      if (m.role === 'files') return `(${m.text}${m.status === 'declined' ? '; the person chose not to' : m.status === 'asking' ? '; waiting for the person to start it' : m.run ? `; started as run ${m.run}` : ''})`;
      if (m.role === 'handoff') return handoffNote(m);
      if (m.role === 'issue') return `(Wrote an issue for Branch Space, for the person to check and send: "${m.title}")`;
      if (m.role === 'project-issue') return `(Drafted an issue for ${m.project?.name ? `${m.project.name}'s` : "this project's"} GitHub page, for the person to check and send: "${m.title}")`;
      if (m.role === 'question') {
        const answer = m.answeredAt ? (m.decided ? ' (The person let Claude decide.)' : ` (The person answered: ${m.answer})`) : '';
        return `[Claude, working on the branch, stopped to ask:] ${m.text}${answer}`;
      }
      const files = m.attachments?.length ? ` (attached: ${m.attachments.map((a) => a.name).join(', ')})` : '';
      return `${m.text}${files}${askedAbout(m)}`;
    };
    // (What was said while Claude was still building came from a separate helper that saw the work half-done.)
    const byYourself = (a) => (a.access && !a.files && !a.commands ? 'after the person answered what you asked for access to' : `after ${a.files ? 'work you started' : 'commands'} finished`);
    const who = (m) => (m.role === 'user' ? 'Person' : m.role === 'question' ? 'Builder' : m.role === 'handoff' ? 'Branch Space' : m.duringBuild ? 'Helper' : 'You') + (m.duringBuild ? ' (while the work was still going on)' : m.autoReply ? ` (by yourself, ${byYourself(m.autoReply)})` : '');
    let transcript = history.map((m) => `${who(m)}: ${said(m)}`).join('\n\n');
    if (transcript.length > MAX_TRANSCRIPT) transcript = `…${transcript.slice(-MAX_TRANSCRIPT)}`;
    parts.push(`Our conversation so far:\n\n${transcript}\n\n---\n`);
  }
  const listed = taskNote ?? taskListNote(taskList, { tasksFile });
  if (listed) parts.push(listed);
  if (issues) parts.push(issues);
  if (ran) parts.push(`(About the commands you asked to run: ${ran})\n`);
  if (running) parts.push(running);
  // (What can change between turns and is kept out of the system prompt, see chatStandingSections.)
  if (standing) parts.push(standing);
  // (Whether the folder it reads in moved on since its last reply, or is behind the branch: see folderNews.)
  if (aboutFolder) parts.push(aboutFolder);
  const goAlong = chatFilesNote(chatFiles);
  if (goAlong) parts.push(goAlong);
  if (attached) parts.push(`(${attached})\n`);
  // (The Console runs the person asked about with this message, see runAskNote.)
  if (asked) parts.push(`${asked}\n`);
  parts.push(text || (asked && !attached ? '(See the run I asked about.)' : '(See the attached files.)'));
  return parts.join('\n');
}

const KEPT_WHY = {
  project: 'it is the project folder itself',
  job: 'a Claude job is working there',
  command: 'a command still runs there',
  changes: 'it has changes of its own',
};

/**
 * The line Claude is told when the folder it reads in has changed under it since its last reply (`seen` → `head`,
 * `count` commits, `ahead`: whether `seen` is in the new history), or, when it couldn't be updated (`kept`, see
 * Chats.prepareFolder), that it is at `head` while the branch is at `sha`; `projectFolder`: the project folder, when it
 * has the branch checked out (Claude can read the up-to-date code there). '' when there is nothing to say.
 */
export function folderNews({ branch, seen = null, head = null, sha = null, count = null, ahead = true, kept = null, projectFolder = null }) {
  const short = (s) => String(s ?? '').slice(0, 7);
  const commits = (n) => (n == null ? '' : `${n} commit${n === 1 ? '' : 's'}`);
  if (kept) {
    if (!head || !sha || head === sha) return '';
    const newer = ahead && count != null ? ` (${commits(count)} newer)` : '';
    const where = projectFolder ? ` The project folder ${projectFolder} has \`${branch}\` checked out: read the up-to-date code there.` : '';
    return `(Your folder is at ${short(head)} while \`${branch}\` is at ${short(sha)}${newer}; it wasn't updated because ${KEPT_WHY[kept] ?? kept}, so its files may be out of date.${where})\n`;
  }
  if (!seen || !head || seen === head) return '';
  const how = ahead ? (count != null ? ` (${commits(count)})` : '') : ' (its history was rewritten)';
  return `(\`${branch}\` moved from ${short(seen)} to ${short(head)} since your last reply${how}; your folder has the new version, so files you read before may have changed.)\n`;
}

/** Where a command seems to run, when that isn't an ordinary terminal (see consoleTypeOf), else undefined. */
const guessedType = (command) => consoleTypeOf(command) ?? undefined;

/** A new id for a chat or a command. */
/** A folder's real place (links followed), or the path as given when it isn't there. */
function realPath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** What the page asks before removing a chat where a program still runs as one of its jobs (and the server's refusal). */
export const RUNNING_QUESTION = 'A program is still running in this chat. Stop it and remove the chat?';

const emptyChat = (branch) => ({
  id: newId(), // stays with the conversation when it is closed and reopened; a job says which chat started it
  branch,
  status: 'idle',
  sessionId: null,
  folder: null, // where the session runs: Claude finds an earlier session only from the same folder
  seenSha: null, // the commit that folder was at in Claude's last reply (the next one is told when the branch moved on)
  fromBuild: false, // the conversation continues the Claude session that built the branch
  buildUnavailable: false, // that session couldn't be continued, so don't try again
  account: null, // the Claude account ({ id, name }) the session last ran on: its conversation is in that account's folder
  context: null, // how much context the conversation took in the latest reply ({ tokens, limit, model, at }, see chatContext)
  messages: [],
  activity: null,
  error: null,
});

/**
 * Conversations with Claude, one per branch. Each message runs `claude -p` (read-only) in a checkout of the
 * branch; the first one continues (a copy of) the Claude session that built the branch, so Claude remembers the
 * work, and later ones continue the conversation. While Claude is still building the branch, messages go to a
 * separate read-only conversation instead (see sendDuringBuild), handed over once the build has finished.
 *
 * Options:
 * - `buildSession(branch)`: `{ sessionId, folder, task, summary, account }` for the Claude work that made the branch
 *   (`account`: the Claude account it ran on, see Jobs.buildSession), or null.
 * - `folderFor(branch)`: the folder to chat in when there is no such session.
 * - `buildJob(branch)`: the Claude job on the branch, running or the latest that ended (`{ status, startedAt, endedAt,
 *   log, alive }`, `alive`: its process still runs), or null; the chat is told how it stands and the end of its log.
 * - `building(branch)`: while Claude is building the branch, what the side chat may know about the work in progress
 *   (`{ folder, task, activity, steps, commits, changed }`, see Jobs.liveWork), else null. Messages then go to a
 *   separate read-only Claude (see sendDuringBuild), never to the builder; once it has finished, the next message
 *   continues the builder's conversation and is given what was said meanwhile.
 * - `addTask({ title, prompt, base, model?, issues?, onBase? })`: put a task Claude was asked to add on the task list; returns
 *   the task (or a promise of it). `model` is Claude's suggestion from the task block ({ model, effort, by: 'chat',
 *   why? }, see taskBlock); `issues` the GitHub issue numbers of its "Issue:" line; `onBase` true for "Branch: this".
 * - `onBaseRefusal(branch)`: why a task can't be built right on `branch` (the main line, or merged), or null.
 * - `taskModels()`: { planModels, buildDefault } (Settings' "Let Claude choose a model for each task", the models it
 *   may use and those used up right now, and "Building branches"), so Claude may suggest a task's model in the task
 *   block (see taskModelHowTo); null (the default) when it may not.
 * - `listTasks()`: the tasks on this project's list now, as Tasks keeps them; each message tells Claude about them
 *   (see taskListNote).
 * - `editTask(id, { title, prompt, issues? })`: change a waiting task Claude was asked to change (see Tasks.edit);
 *   returns the task (or a promise of it). `issues` only when the task-edit block had an "Issue:" line.
 * - `removeTask(id)`: take a task off the list as the person approved on a ```task-remove card (see Tasks.removeKeeping);
 *   returns { task, undo }. `restoreTask(undo)`: bring it back exactly as it was (Tasks.putBack); returns the task.
 * - `otherProjects()`: the other projects open in the app, [{ id, name }]; Claude may put a task on one's list when
 *   the person says it is for that project (see otherProjectHowTo).
 * - `sendTask({ to, title, prompt, attachments })`: put a task on the list of the open project `to` ({ id, name });
 *   resolves with the task.
 * - `setTaskAttachment({ project, taskId, file, keep })`: add the attachment record `file` to a waiting task (`keep`) or
 *   take it off, on this project's list or, with `project` ({ id, name }), on that open project's; resolves with
 *   { task }, or { locked: why } when the task has been started or is gone (see Chats.setTaskFile).
 * - `name`: this project's own name (a task Claude says is for it just goes on this list).
 * - `runFolder(branch, defaultBranch)`: where the chat's commands run (see Chats.runFolder); for tests.
 * - `github()`: the project's "owner/name" on GitHub, or null when it isn't there; Claude may draft issues for the
 *   project's own code only when it is (see projectIssueHowTo).
 * - `issues(text)`: what Claude is told about the project's GitHub issues and PRs with a message (the ones it mentions in
 *   full, the open ones by title; see GithubOverview.issueNote), or ''. Read only; never needed for the chat to work.
 * - `workStatus(branch)`: the status of Claude's work on the branch (running, question, done, failed, stopped, …), or
 *   null; a command set up to run once that work has finished waits on it (see checkLater).
 * - `busyEverywhere()`: how many things are running in Branch Space, in every open project (Claude's work, commands,
 *   reviews; not Claude replying in a chat); a command set up to run once everything is done waits until it is 0.
 * - `settleMs`: how long that must stay 0 first (see SETTLE_MS).
 * - `quickJobMs`, `gatherMs`: a command approved in the chat that ends within `quickJobMs` of starting gets Claude to
 *   reply by itself, `gatherMs` after it ended (see replyByItself); 0 turns that off, also after files. For tests.
 * - `projectEnv()`: how the project's code runs, as tasks go by (see effectiveEnv() in projectEnv.js), or null: the
 *   chat's Claude is told it and the commands run from the chat get its environment, as a task's would (see envFor).
 * - `jobs`: where the commands the person approves run (and those set up to run later), each a job of its own shown as
 *   a card in the chat (see chatJobs.js), shared with the page; by default the chat makes its own. A chat's jobs stay
 *   with it when it is closed with "New chat" (they go on running) and go when it is removed for good (stopped first,
 *   after asking).
 * - `console`: the shared Console (see consoleTabs.js), one for the whole project, where jobs moved out of a chat,
 *   those Claude ran straight there and the person's own run as tabs; by default the chat makes its own.
 * - `made`: the files Claude makes for the person, with no branch (see deliverables.js), shown as a card in the chat or a
 *   Console tab; by default the chat makes its own.
 * - `asking(branch)`: `{ question }` while the work on the branch is paused on a question Claude asked, or null.
 *   The question is a message in the chat (see askQuestion); the person may talk it over there, and their messages
 *   never count as the answer (that goes through Jobs.answer, with questionTalk).
 * - `projectVars(jobVars)`: the person's own environment variables for the project, with `jobVars` (one job's own) on
 *   top (see varsFor in projectVars.js): every command run from the chat or the Console gets them, and Claude is told
 *   their names (and only the values that aren't secret).
 * - `branchEnvs`: each branch's own overlay environment for its extra packages (a BranchEnvs, see branchEnvs.js): a
 *   command on a branch gets it ready as it starts (see branchEnvPrep) and runs with it first on PATH.
 * - `nameTopic(prompt)`: resolves with Claude's reply to the request for a chat's short topic title (see nameChat; the
 *   project passes askTopic from chatTopic.js, a small, fast Claude with no tools). Without it chats get no titles.
 *
 * Emits 'chat' with (branch, view) whenever a conversation changes, and 'archive' with the list of closed
 * conversations (see archiveView) when that changes.
 */
/** How long after the app starts a command still waiting in the queue from before may start. */
export const QUEUE_RESUME_MS = 5000;

export class Chats extends EventEmitter {
  constructor(repo, dataDir, { bin, buildSession = () => null, folderFor, building = () => null, addTask = null, taskModels = () => null, listTasks = () => [], editTask = null, removeTask = null, restoreTask = null, asking = () => null, runFolder = null, github = () => null, otherProjects = () => [], sendTask = null, setTaskAttachment = null, name = null, workStatus = () => null, busyEverywhere = () => 0, settleMs = SETTLE_MS, settings = () => CHAT_SETTINGS_DEFAULTS, projectEnv = () => null, projectVars = () => [], issues = null, jobs = null, console: consoleTabs = null, made = null, resources = async () => null, quickJobMs = QUICK_JOB_MS, gatherMs = GATHER_MS, nameTopic = null, runDeps = null, branchEnvs = null, buildJob = () => null, onBaseRefusal = null, readFolders = null, readFolderChecks = {}, jobLogs = null, addSite = null } = {}) {
    super();
    // Which branch of each other project a command runs against (see runDeps.js); null: none are looked for.
    this.runDeps = runDeps;
    // Each branch's own overlay environment for its extra packages (see branchEnvs.js), for the commands run on it.
    this.branchEnvs = branchEnvs;
    // Each chat's short topic title, written in the background (see nameChat): the ids of chats being named right now,
    // and of those to name again once that is done (they changed meanwhile, such as being closed with "New chat").
    this.nameTopic = nameTopic;
    this.naming = new Set();
    this.nameAgain = new Set();
    // Replying by itself after quick commands and finished files (see replyByItself): how quick (0: never, also for files),
    // and how long to gather them.
    this.quickJobMs = quickJobMs;
    this.gatherMs = gatherMs;
    // branch -> { ids: the quick jobs that ended there and may get a reply, since: when the first did, files: likewise the
    // runs that made files ('<id>:<run>' -> { id, run }), access: the ids of the access cards the person answered (see
    // noteAccessAnswered), timer }
    this.autoPending = new Map();
    // branch -> { auto, cancelled } while a reply is being got ready to start (the person's message, or one by itself)
    this.sending = new Map();
    // Each command the person approves runs as a job of its own, shown as a card in the chat (see chatJobs.js); so does
    // one set up to run later, when its time comes.
    this.jobs = jobs ?? new ChatJobs(dataDir);
    this.resources = resources;
    this.jobs.on('ended', (j) => {
      if (j.laterId) this.laterEnded(j);
      else this.jobEnded(j);
      // (The next command in the project's queue may start now, see kickQueue.)
      if (j.queue) this.kickQueue();
    });
    // The project's queue (see runQueue.js): the ids of queued jobs being started right now, and whether nothing more
    // may start (the project is being closed, see holdQueue).
    this.queueStarting = new Set();
    this.queueHeld = false;
    // How many slots the queue has: lines that run side by side (a project setting, see runQueue.js and setSlotCount).
    this.slotCount = readSlotCount(dataDir);
    // Whether the person paused the queue: nothing new starts from it until they resume it (kept across restarts, see
    // setQueuePaused).
    this.queuePaused = readQueuePaused(dataDir);
    // branch -> the ids of the chat's jobs Claude was told with its latest message, so "Job 2" in its reply means that one.
    this.toldJobs = new Map();
    // The shared Console: jobs moved out of a chat, run straight there, or typed there by the person (see consoleTabs.js).
    // Files Claude makes for the person, with no branch (see deliverables.js): asked for here, shown here or in the Console.
    this.made = made ?? consoleTabs?.made ?? new Deliverables(repo, dataDir, { bin, projectEnv });
    this.console = consoleTabs ?? new ConsoleTabs(dataDir, this.jobs, { made: this.made });
    // (A card asking to stop, close or take a job off the queue shows how that job stands now: it may have ended.)
    this.jobs.on('job', () => this.actionTargetsChanged());
    this.console.on?.('tab', () => this.actionTargetsChanged());
    this.console.on?.('tabGone', () => this.actionTargetsChanged());
    this.made.on('ended', (d, r) => {
      this.rescueFiles();
      this.noteFiles(d.id, r.n);
    });
    this.issuesOpt = issues;
    this.projectEnvOpt = projectEnv;
    this.projectVarsOpt = projectVars;
    this.settingsOpt = settings;
    // (Settings → Project → Folders chat Claude may read: the folders outside the project its chats may read, see chatReadFolders.js.)
    // (`readFolderChecks`: what those checks go by, home and Branch Space's folder, for tests; see checkReadFolder.)
    this.readFolderChecks = { dataDir, project: repo?.path ?? null, ...readFolderChecks };
    this.readFoldersOpt = readFolders ?? (() => usableReadFolders(dataDir, this.readFolderChecks));
    // (Settings → Project → Chats may read this project's job logs: on unless the person turned it off, see chatJobLogs.js.)
    this.jobLogsOpt = jobLogs ?? (() => readChatJobLogs(dataDir));
    // (Adds a site chat Claude asked to open to Settings → What chat Claude may open, kept for the whole app: see
    // addWebSite in chatSettings.js and allowOpenSite. Null: sites can't be added from a card here.)
    this.addSite = addSite;
    this.workStatus = workStatus;
    this.busyEverywhere = busyEverywhere;
    this.settleMs = settleMs;
    this.repo = repo;
    this.dataDir = dataDir;
    this.bin = bin;
    this.buildSession = buildSession;
    this.buildJob = buildJob;
    this.folderFor = folderFor ?? ((branch) => path.join(dataDir, 'worktrees', `chat-${branchSlug(branch)}`));
    this.building = building;
    this.addTask = addTask;
    // Why a task from the chat can't be built right on the chat's branch ("Branch: this"), or null (see taskMessage).
    this.onBaseRefusal = onBaseRefusal;
    this.taskModelsOpt = taskModels;
    this.listTasks = listTasks;
    this.editTask = editTask;
    this.removeTask = removeTask;
    this.restoreTask = restoreTask;
    this.otherProjects = otherProjects;
    this.sendTask = sendTask;
    this.setTaskAttachment = setTaskAttachment;
    this.name = name;
    this.asking = asking;
    this.github = github;
    this.file = path.join(dataDir, 'chats.json');
    // folder -> the removal of a chat's own copy after a reply, still going on (see putAwayFolder).
    this.puttingAway = new Map();
    this.tasksFile = path.join(dataDir, 'tasks.json'); // where Tasks saves the list: chat Claude may read it (see taskListNote)
    this.archiveFile = path.join(dataDir, 'chat-archive.json');
    this.chats = new Map(); // branch -> state
    this.archive = []; // closed conversations ("New chat"), newest first: { id, closedAt, ...state }
    this.children = new Map(); // branch -> running claude
    this.runFolderOpt = runFolder;
    this.allowed = new AllowedCommands(dataDir); // commands the person chose to "Always allow"
    fs.mkdirSync(path.join(dataDir, 'worktrees'), { recursive: true });
    this.load();
    this.rescueFiles();
    // Cards still being looked at when the app stopped are looked at again, as when a closed chat is reopened (else
    // they would stay "still getting it ready" for good).
    for (const [branch, chat] of this.chats) {
      if (chat.messages.some((m) => m.role === 'run' && m.status === 'asking' && m.checking)) setTimeout(() => this.nextRun(branch).catch(() => {}), 0).unref?.();
    }
    // Commands still waiting in the queue when the app stopped keep waiting: the first starts a moment after it is back.
    if (this.jobs.queued().length) setTimeout(() => this.kickQueue(), QUEUE_RESUME_MS).unref?.();
  }

  /**
   * What still runs from the chat `id`: its jobs, and the files Claude is making (not those moved to the Console, which
   * no longer belong to it), as { commands, files, total }.
   */
  chatBusy(id) {
    const jobs = this.jobs.chatBusy(id);
    const files = this.made.chatBusy(id);
    return { commands: jobs, files, total: jobs + files };
  }

  /** Whether a job (of a chat or the Console) runs in `folder` right now. */
  folderInUse(folder) {
    return this.jobs.runningIn(folder);
  }

  /**
   * What still runs from the chat `id` (see chatBusy): a chat where something runs is removed
   * only when the person said to stop it (`stop`); else it is refused with the question the page asks.
   */
  checkRunning(id, { stop = false } = {}) {
    const busy = this.chatBusy(id);
    if (!busy.total || stop) return busy;
    const err = new Error(RUNNING_QUESTION);
    err.running = busy.total;
    throw err;
  }

  load() {
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      // Before chats were kept per branch there was one chat for the whole project: it becomes the chat of the
      // branch it last looked at. Its Claude session ran in another folder, so the conversation is repeated instead.
      try {
        const old = JSON.parse(fs.readFileSync(path.join(this.dataDir, 'chat.json'), 'utf8'));
        if (old.branch && old.messages?.length) saved = { [old.branch]: { ...old, sessionId: null, buildUnavailable: true } };
      } catch {
        /* first run */
      }
    }
    for (const [branch, state] of Object.entries(saved ?? {})) {
      const chat = { ...emptyChat(branch), ...state, branch };
      chat.id ??= newId();
      if (chat.status === 'thinking') {
        Object.assign(chat, { status: 'idle', sideTurn: false, activity: null, error: 'Interrupted when the app restarted. Send your message again.' });
      }
      // A command that ran when the app stopped was stopped with it; one approved but not started is asked again.
      chat.messages = chat.messages.map((m) => {
        // A command set up to run later keeps waiting across restarts (an app update may restart it meanwhile).
        if (m.role === 'later') {
          if (m.status === 'running') return { ...m, status: 'stopped', stopping: false, note: 'the app stopped while it ran', endedAt: m.endedAt ?? Date.now() };
          const { idleSince, ...rest } = m;
          return rest;
        }
        if (m.role !== 'run') return m;
        if (m.status === 'running') return { ...m, status: 'stopped', stopping: false, note: 'the app stopped while it ran', endedAt: m.endedAt ?? Date.now() };
        if (m.status === 'approved') return { ...m, status: 'asking', auto: false };
        // (One waiting in the queue keeps waiting with its job; one whose job isn't there any more says it didn't run.)
        if (m.status === 'queued') {
          const j = m.jobId ? this.jobs.get(m.jobId) : null;
          if (j?.status === 'queued') return m;
          return j ? { ...m, ...this.jobFields(j) } : { ...m, status: 'skipped', note: 'the app stopped before its turn in the queue came', reported: false };
        }
        return m;
      });
      this.chats.set(branch, chat);
    }
    try {
      const archive = JSON.parse(fs.readFileSync(this.archiveFile, 'utf8'));
      if (Array.isArray(archive)) this.archive = archive.filter((c) => c?.id && c.branch && c.messages?.length).slice(0, this.settings.keepClosed);
    } catch {
      /* none yet */
    }
  }

  save() {
    const all = {};
    for (const [branch, chat] of this.chats) if (chat.messages.length || chat.sessionId) all[branch] = chat;
    fs.writeFileSync(this.file, JSON.stringify(all, null, 2));
    this.rescueFiles();
  }

  /**
   * Files Claude made are never lost with a chat: those whose chat is gone, however it went (removed, its branch removed,
   * or too many closed ones), move to the Console, among its closed tabs (or an open one while Claude still works on them).
   * One that never finished any file has nothing to keep, and goes.
   */
  rescueFiles() {
    const here = new Set([...[...this.chats.values()].map((c) => c.id), ...this.archive.map((c) => c.id)]);
    for (const d of this.made.list()) {
      if (d.tab || here.has(d.chat?.id)) continue;
      const running = this.made.isRunning(d.id);
      if (!running && !d.runs.some((r) => r.status === 'done')) this.made.drop(this.made.mustGet(d.id)).catch(() => {});
      else if (!running || !this.made.mustGet(d.id).dropEmpty) this.console.openMade(d.id, { from: d.chat ? { chat: d.chat.id, branch: d.chat.branch } : null, closed: !running });
    }
  }

  /** Settings → Chats and Console as they are now: `keepClosed` (closed chats kept) and `oldDays` (days unused that make a chat old). */
  get settings() {
    try {
      return cleanChatSettings(this.settingsOpt());
    } catch {
      return { ...CHAT_SETTINGS_DEFAULTS };
    }
  }

  /** How long unused makes a chat old, for "Close …" and "Delete … older than …" (Settings → Chats and Console). */
  get oldMs() {
    return this.settings.oldDays * DAY_MS;
  }

  /** The sites chat Claude may open with WebFetch (Settings → What chat Claude may open; see chatGuard.js). */
  get webSites() {
    return this.settings.webSites;
  }

  /**
   * The folders outside the project this project's chats may read (Settings → Project → Folders chat Claude may read,
   * checked again now, see chatReadFolders.js): each one more --add-dir, so the guard allows reads there.
   */
  get readFolders() {
    try {
      return this.readFoldersOpt() ?? [];
    } catch {
      return [];
    }
  }

  /**
   * The project's job logs folder when its chats may read it (Settings → Project, on by default, see chatJobLogs.js) and
   * it is there, else null: one more --add-dir, so the guard allows reads in it (read-only, like every chat read).
   */
  get jobLogsFolder() {
    let on = true;
    try {
      on = this.jobLogsOpt() !== false;
    } catch {
      on = true;
    }
    const dir = jobLogsDir(this.dataDir);
    return on && fs.existsSync(dir) ? dir : null;
  }

  /**
   * What chat Claude is told about the job logs of the branches the person's message `text` names (of `branches`;
   * `skip`: those left out, such as the chat's own branch when its job is told anyway; `quiet`: those left out when they
   * have no job, such as the main line), see branchLogsNote; '' when chats can't read the logs (`logs`: the folder, see
   * jobLogsFolder) or the message names none.
   */
  branchLogsFor(text, branches = [], { skip = [], quiet = [], logs = null } = {}) {
    if (!logs) return '';
    const names = namedBranches(text, branches, { skip });
    if (!names.length) return '';
    return branchLogsNote(names.map((name) => {
      let job = null;
      try {
        job = this.buildJob?.(name) ?? null;
      } catch {
        job = null;
      }
      return { branch: name, job };
    }).filter((e) => e.job || !quiet.includes(e.branch)));
  }

  /**
   * Keep only the newest closed conversations, as many as Settings → Chats and Console says to show (after that setting was
   * lowered). Saves and tells the page when any went; returns how many.
   */
  trimClosed() {
    const keep = this.settings.keepClosed;
    if (this.archive.length <= keep) return 0;
    const gone = this.archive.length - keep;
    this.archive = this.archive.slice(0, keep);
    this.saveArchive();
    return gone;
  }

  saveArchive() {
    fs.writeFileSync(this.archiveFile, JSON.stringify(this.archive, null, 2));
    this.emit('archive', this.archiveView());
    this.rescueFiles();
  }

  /**
   * The closed conversations, newest first, as the browser lists them: which branch, when it was closed, when its
   * last message was sent (`lastAt`), what it was about (`topic`: its short title, see nameChat, or null while it has
   * none; `asked`: the first thing the person asked, shown until then), how it ended (`preview`: the last thing said)
   * and how many messages it has (the messages themselves come back when one is reopened). Old chats without a title
   * are never named here: they show `asked`.
   */
  archiveView() {
    return this.archive.map((c) => {
      return {
        id: c.id,
        branch: c.branch,
        closedAt: c.closedAt,
        startedAt: c.messages[0]?.at ?? null,
        lastAt: lastSaidAt(c),
        topic: c.topic || null,
        asked: clip(firstAsked(c.messages), 140),
        preview: clip(chatPreview(c.messages), 140),
        count: c.messages.filter((m) => m.role !== 'task' && m.role !== 'issue' && m.role !== 'project-issue' && m.role !== 'run' && m.role !== 'later' && m.role !== 'files' && m.role !== 'handoff' && m.role !== 'job-action' && m.role !== 'task-remove' && m.role !== 'read-folder' && m.role !== 'open-site' && m.role !== 'unreadable').length,
        tasks: c.messages.filter((m) => m.role === 'task' && !m.error).length,
      };
    });
  }

  /**
   * Put the conversation about `branch` (if it has any messages) among the closed ones. Returns its id there (null
   * when there was nothing to keep).
   */
  close(branch) {
    const chat = this.chats.get(branch);
    if (!chat || !chat.messages.length) return null;
    const { status, activity, ...rest } = chat;
    // (The same id as while it was open, so a job it started still knows it.)
    const id = rest.id && !this.archive.some((c) => c.id === rest.id) ? rest.id : newId();
    this.archive = [{ ...rest, id, closedAt: Date.now() }, ...this.archive].slice(0, this.settings.keepClosed);
    return id;
  }

  /** The conversation with id `id`, open (`open`: true, as its branch's chat) or closed, or null when it is gone. */
  chatById(id) {
    if (!id) return null;
    for (const chat of this.chats.values()) if (chat.id === id) return { chat, open: true };
    const closed = this.archive.find((c) => c.id === id);
    return closed ? { chat: closed, open: false } : null;
  }

  /**
   * Have a small, fast Claude write a short topic title for the conversation `id` (see chatTopic.js), in the
   * background: it never holds up a reply, and when it fails (no network, usage limit) the chat just stays without
   * a title until the next time it is asked for. Kept with the conversation (`topic`, and `topicFrom`: how many
   * messages the person and Claude had said when it was written), so it is not written again while nothing was said.
   * Called once a chat has its first exchange (see nameNew) and when it is closed ("New chat").
   */
  nameChat(id) {
    const found = this.chatById(id);
    if (!this.nameTopic || !found || !firstAsked(found.chat.messages)) return;
    if (this.naming.has(id)) {
      this.nameAgain.add(id);
      return;
    }
    const { messages } = found.chat;
    const said = saidMessages(messages).length;
    if (found.chat.topic && found.chat.topicFrom === said) return;
    this.naming.add(id);
    Promise.resolve()
      .then(() => this.nameTopic(topicPrompt(messages)))
      .then((reply) => {
        const topic = cleanTopic(reply);
        const now = this.chatById(id); // (it may have been closed, reopened or removed meanwhile)
        if (!topic || !now) return;
        Object.assign(now.chat, { topic, topicFrom: said });
        if (!now.open) return this.saveArchive();
        this.save();
        this.emit('chat', now.chat.branch, this.viewOf(now.chat.branch));
      })
      .catch(() => {}) // no title this time: tried again at the next chance
      .finally(() => {
        this.naming.delete(id);
        if (this.nameAgain.delete(id)) this.nameChat(id);
      });
  }

  /** After Claude replied in the chat about `branch`: a chat without a title gets one once it has its first exchange. */
  nameNew(branch) {
    const chat = this.chats.get(branch);
    if (chat && !chat.topic && hasFirstExchange(chat.messages)) this.nameChat(chat.id);
  }

  /** What the browser gets for one branch (the Claude session id stays on the server). */
  viewOf(branch) {
    const { sessionId, folder, buildUnavailable, defaultBranch, sideSessionId, sideTold, sideFolder, account, told, ...rest } = this.chats.get(branch) ?? emptyChat(branch);
    // (A command shows whether it is on the "always allowed" list now, so the page can offer to ask again.)
    // (A request to stop, close or take a job off the queue, still waiting for the person, shows how that job stands now.)
    // (A run's files that are gone since show as removed, see madeNow.)
    const messages = rest.messages.map((m) => (m.role === 'run' ? { ...m, allowed: this.allowed.has(m.command), jobVars: m.jobVars ? publicVars(m.jobVars) : undefined, ...this.madeNow(m) } : m.role === 'later' ? { ...m, ...this.madeNow(m) } : m.role === 'job-action' && m.status === 'asking' ? this.liveAction(m) : m.role === 'task-remove' && m.undo ? { ...m, undo: undefined, canUndo: true } : m));
    return { ...rest, messages };
  }

  /**
   * The lists of files the job of chat card `m` made, with those no longer there marked `removed` (see withRemoved):
   * looked for in the folder it ran in (its `madeIn`, or the job's own folder for older cards). Nothing for a card
   * without such lists.
   */
  madeNow(m) {
    if (!m.pictures?.length && !m.otherFiles?.length && !m.outsidePictures?.length) return {};
    const folder = m.madeIn?.folder ?? (m.jobId ? this.jobs?.items?.get(m.jobId)?.folder : null) ?? null;
    return withRemoved(m, { folder });
  }

  /** Every branch's conversation, by branch. */
  view() {
    return Object.fromEntries([...this.chats.keys()].map((b) => [b, this.viewOf(b)]));
  }

  isThinking(branch) {
    return this.chats.get(branch)?.status === 'thinking';
  }

  /**
   * Claude is replying in the chat about `branch` in the branch's own folder (a checkout of it). The side chat
   * while Claude is still building doesn't count: it only reads the builder's folder and never checks anything out.
   */
  usesFolder(branch) {
    const chat = this.chats.get(branch);
    return chat?.status === 'thinking' && !chat.sideTurn;
  }

  /** What the side chat may know about the work while Claude is still building `branch`, or null (see `building`). */
  async liveWork(branch) {
    try {
      return (await this.building(branch)) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The Claude job on `branch` (running, or the latest one that ended) for the chat: { note, files }, the note with
   * how it stands and the compacted end of its log (see jobLogNote.js) and its log files (its stream log and the logs of
   * the commands run after its turn), which Claude may read, each on its own, even with the project's logs folder
   * turned off (see chatJobLogs.js); null when there is no job, or for the main line (`defaultBranch`), whose chats
   * aren't about one.
   */
  async buildJobContext(branch, defaultBranch = null) {
    if (!branch || branch === (defaultBranch ?? this.get(branch).defaultBranch ?? null)) return null;
    let job = null;
    try {
      job = (await this.buildJob(branch)) ?? null;
    } catch {
      /* treat as no job */
    }
    if (!job) return null;
    const note = jobLogNote(job);
    return note ? { note, files: jobLogFiles(job) } : null;
  }

  /**
   * How many commands run right now: jobs (of the chats and the Console), and those set up to run later whose folder is
   * being made ready (they count as work going on, see workCount in project.js).
   */
  get commandCount() {
    let n = this.jobs.runningCount;
    for (const chat of this.chats.values()) n += chat.messages.filter((m) => m.role === 'later' && m.status === 'running' && !m.jobId).length;
    return n;
  }

  /** How many commands set up to run later are running right now (also while their folder is being made ready). */
  get laterRunningCount() {
    let n = 0;
    for (const chat of this.chats.values()) n += chat.messages.filter((m) => m.role === 'later' && m.status === 'running').length;
    return n;
  }

  /** How many conversations Claude is replying in right now. */
  get thinkingCount() {
    return [...this.chats.values()].filter((c) => c.status === 'thinking').length;
  }

  get(branch) {
    if (!this.chats.has(branch)) this.chats.set(branch, emptyChat(branch));
    return this.chats.get(branch);
  }

  update(branch, patch) {
    Object.assign(this.get(branch), patch);
    this.emit('chat', branch, this.viewOf(branch));
  }

  /**
   * Start over with an empty conversation about `branch`; the old one is kept among the closed ones. A job still
   * running from it keeps running, but isn't shown in the new chat (the closed chat shows how it ended).
   */
  reset(branch) {
    if (this.isThinking(branch)) throw new Error('Wait for Claude to finish replying, or stop it first');
    // (Commands and job requests still waiting for the person stay waiting in the closed chat: reopened, they can still be
    // approved, edited or skipped there, and Claude hears how they went only once the person decides.)
    // A question Claude still waits on comes along into the new chat, so it can be answered there, and so do the
    // commands set up to run later that haven't finished yet: they go on there.
    const waiting = this.waitingQuestion(branch);
    const laters = this.takeLiveLaters(branch);
    const closed = this.close(branch);
    this.chats.delete(branch);
    const carried = [...(waiting ? [{ ...waiting }] : []), ...laters];
    if (carried.length) this.chats.set(branch, { ...emptyChat(branch), messages: carried });
    this.save();
    this.saveArchive();
    this.emit('chat', branch, this.viewOf(branch));
    // (Its title is written again to cover what the chat ended up being about.)
    this.nameChat(closed);
  }

  /**
   * Why the chat about `branch` can't be closed from "Earlier chats" right now, or null when it can: Claude is
   * replying in it, a command set up to run later waits or runs there, or Claude's work on the branch waits on a
   * question (asked in the chat or by the job). A job still running doesn't matter here (see checkRunning).
   */
  async whyNotClose(branch) {
    const chat = this.chats.get(branch);
    if (!chat?.messages.length) return null;
    if (this.isThinking(branch)) return 'Claude is replying in this chat. Wait for it to finish, or stop it first.';
    if (chat.messages.some(laterLive)) return 'A command in this chat is set up to run later and is still waiting or running.';
    let asking = null;
    try {
      asking = await this.asking(branch);
    } catch {
      asking = null;
    }
    if (this.waitingQuestion(branch) || asking) return 'Claude is waiting for your answer in this chat.';
    return null;
  }

  /**
   * Close the chat about another branch from "Earlier chats" (its ×): the conversation is deleted for good, not put
   * among the closed ones (only "New chat" keeps a chat there), with its jobs. The branch then starts with an
   * empty chat. Refused while the chat is busy (see whyNotClose), and while one of its jobs runs unless the
   * person said to stop it (`stop`; see checkRunning). Saves and tells the page.
   */
  async closeChat(branch, { stop = false } = {}) {
    const chat = this.chats.get(branch);
    if (!chat?.messages.length) return;
    const why = await this.whyNotClose(branch);
    if (why) throw new Error(why);
    this.checkRunning(chat.id, { stop });
    this.dropChat(branch);
    this.endChat(chat.id);
    this.save();
    this.emit('chat', branch, this.viewOf(branch));
  }

  /**
   * "Close N chats older than …": delete for good every conversation whose last message is older than `olderThan`
   * (Settings → Chats and Console' "Offer to close chats unused for", a day unless changed there), as closeChat does one. Left alone:
   * the chat about `except` (the one on show), chats on branches not in `branches` (when given) or not in `only`
   * (when given: the branches "Earlier chats" counted in its "Branches" group, so the main line's chat stays), busy
   * chats (see whyNotClose), and chats where one of their jobs still runs unless the person said to stop them (`stop`).
   * Saves and tells the page once; returns the branches closed.
   */
  async closeOlderThan({ olderThan = this.oldMs, now = null, except = null, branches = null, only = null, stop = false } = {}) {
    const cutOff = (now ?? Date.now()) - olderThan;
    const known = branches ? new Set(branches) : null;
    const chosen = only ? new Set(only) : null;
    const closed = [];
    for (const [branch, chat] of [...this.chats]) {
      if (!chat.messages.length || branch === except || (known && !known.has(branch)) || (chosen && !chosen.has(branch))) continue;
      if ((chat.messages.at(-1)?.at ?? 0) >= cutOff) continue;
      if (await this.whyNotClose(branch)) continue;
      if (!stop && this.chatBusy(chat.id).total) continue;
      this.dropChat(branch);
      this.endChat(chat.id);
      closed.push(branch);
    }
    if (!closed.length) return closed;
    this.save();
    this.emit('chats', Object.fromEntries(closed.map((b) => [b, this.viewOf(b)])));
    return closed;
  }

  /** Chat `id` is removed for good: what still runs from it is stopped (see ChatJobs.endChat and Deliverables.endChat). */
  endChat(id) {
    this.jobs.endChat(id);
    this.made.endChat(id);
  }

  /**
   * Go back to a closed conversation: it becomes its branch's chat again, and Claude carries on from where it was.
   * The branch's current conversation, if it has messages, is closed in its place. Returns the branch.
   */
  reopen(id) {
    const at = this.archive.findIndex((c) => c.id === id);
    if (at < 0) throw new Error('That conversation isn\'t there any more');
    const { closedAt, ...saved } = this.archive[at];
    const { branch } = saved;
    if (this.isThinking(branch)) throw new Error('Claude is replying in the chat about this branch. Wait for it to finish, or stop it first.');
    this.archive.splice(at, 1);
    const waiting = this.waitingQuestion(branch);
    const laters = this.takeLiveLaters(branch);
    const closed = this.close(branch);
    const chat = { ...emptyChat(branch), ...saved, id, status: 'idle', activity: null };
    // A job of this chat still running is still running here; a command or job request waiting for the person still
    // waits, marked as asked in an earlier session (see settledRun).
    chat.messages = chat.messages.map((m) => (m.role === 'run' ? this.settledRun(m) : m.role === 'job-action' && m.status === 'asking' ? { ...m, earlier: true } : m));
    chat.messages = chat.messages.map((m) => (laterLive(m) ? { ...m, status: 'cancelled', note: 'the chat was closed first' } : m));
    // Those set up to run later in the chat that was on show keep waiting in this one.
    chat.messages = [...chat.messages, ...laters];
    // A question Claude still waits on stays in the chat on show, so it can be answered there.
    if (waiting && !chat.messages.some((m) => m.role === 'question' && m.askedAt === waiting.askedAt)) {
      chat.messages = [...chat.messages, { ...waiting }];
    }
    this.chats.set(branch, chat);
    this.save();
    this.saveArchive();
    this.emit('chat', branch, this.viewOf(branch));
    // (One that was still being looked at when its chat was closed is looked at again now.)
    if (chat.messages.some((m) => m.role === 'run' && m.status === 'asking' && m.checking)) this.nextRun(branch).catch(() => {});
    // (The chat that was on show went among the closed ones: its title is brought up to date, as with "New chat".)
    this.nameChat(closed);
    return branch;
  }

  /**
   * Delete a closed conversation for good, with its jobs. While one of them still runs, only when the
   * person said to stop it (`stop`; see checkRunning): it is then stopped.
   */
  removeClosed(id, { stop = false } = {}) {
    if (!this.archive.some((c) => c.id === id)) return;
    this.checkRunning(id, { stop });
    this.archive = this.archive.filter((c) => c.id !== id);
    this.endChat(id);
    this.saveArchive();
  }

  /**
   * "Delete N closed chats older than …": delete for good, in one go, every closed conversation closed more than
   * `olderThan` ago (Settings → Chats and Console' "Offer to close chats unused for", see closedOlderThan), with its jobs. Those where
   * a job still runs are left, unless the person said to stop them (`stop`). With `ids`, only those among them (the
   * ones a group of "Earlier chats" counted: the main line's, or the branches'). Saves and tells the page once;
   * returns how many went.
   */
  removeClosedOlderThan({ olderThan = this.oldMs, now = null, stop = false, ids = null } = {}) {
    const chosen = ids ? new Set(ids) : null;
    const old = new Set(closedOlderThan(this.archive, { olderThan, now: now ?? Date.now() })
      .filter((c) => !chosen || chosen.has(c.id))
      .filter((c) => stop || !this.chatBusy(c.id).total)
      .map((c) => c.id));
    if (!old.size) return 0;
    this.archive = this.archive.filter((c) => !old.has(c.id));
    for (const id of old) this.endChat(id);
    this.saveArchive();
    return old.size;
  }

  /**
   * Delete the conversations about branches that are no longer there (`branches`: the names there are now): each
   * such branch's current chat and its closed chats. Never the main line's (`defaultBranch`), nor a chat where Claude
   * is replying or a command runs. Called when Branch Space notices branches went, and once when the project opens.
   * Saves and tells the page once; returns { chats: branches whose chat went, closed: how many closed chats went }.
   */
  dropGone(branches, { defaultBranch = null } = {}) {
    const here = new Set(branches ?? []);
    const gone = (branch) => branch && branch !== defaultBranch && !here.has(branch);
    const dropped = [];
    for (const [branch, chat] of [...this.chats]) {
      if (!gone(branch)) continue;
      if (this.isThinking(branch) || this.jobs.runningFor(branch).length || chat.messages.some((m) => m.role === 'later' && m.status === 'running')) continue;
      this.dropChat(branch);
      dropped.push(branch);
    }
    const before = this.archive.length;
    this.archive = this.archive.filter((c) => !gone(c.branch));
    const closed = before - this.archive.length;
    if (dropped.length) {
      this.save();
      this.emit('chats', Object.fromEntries(dropped.map((b) => [b, this.viewOf(b)])));
    }
    if (closed) this.saveArchive();
    return { chats: dropped, closed };
  }

  /** Stop Claude mid-reply. */
  stop(branch) {
    this.children.get(branch)?.kill('SIGTERM');
  }

  /**
   * Drop the conversation about `branch` and its closed chats (the branch was removed), with the jobs still shown as
   * cards in them (those moved to the Console stay there; see ChatJobs.setAside). Returns them, for undo (see restore;
   * `jobs`: the ids of those jobs, set aside until then).
   */
  forget(branch) {
    const chat = this.chats.get(branch);
    const closedChats = this.archive.filter((c) => c.branch === branch);
    if (closedChats.length) {
      this.archive = this.archive.filter((c) => c.branch !== branch);
      this.saveArchive();
    }
    const jobs = this.jobs.setAside([chat?.id, ...closedChats.map((c) => c.id)]);
    // (The branch is gone: so are the jobs still running for it, in its folders.)
    this.jobs.endFor(branch);
    if (!chat) return closedChats.length || jobs.length ? { branch, messages: [], closedChats, jobs, onlyClosed: true } : null;
    this.dropChat(branch);
    this.save();
    return { ...chat, closedChats, jobs };
  }

  /** The removal a forget() was for can't be undone any more: the jobs it set aside go for good. */
  forgetForGood(saved) {
    this.jobs.dropAside(saved?.jobs ?? []);
  }

  /**
   * Stop Claude replying in the chat about `branch` and drop it with its folders (for forget, dropGone and closing
   * it). Jobs still running go on (forget ends them first); the branch's own run folder then stays.
   */
  dropChat(branch) {
    this.stop(branch);
    this.chats.delete(branch);
    if (!this.folderInUse(this.ownRunFolder(branch))) {
      this.keepRunOutputs(branch).then(() => this.removeFolder(this.ownRunFolder(branch))).catch(() => {});
    }
    fs.rmSync(this.sideFolderFor(branch), { recursive: true, force: true });
  }

  /** Put back a conversation, and its closed chats, dropped with forget(). */
  restore(saved) {
    if (!saved) return;
    const { closedChats = [], onlyClosed = false, jobs = [], ...chat } = saved;
    this.jobs.bringBack(jobs);
    if (closedChats.length) {
      const ids = new Set(this.archive.map((c) => c.id));
      this.archive = [...this.archive, ...closedChats.filter((c) => !ids.has(c.id))]
        .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
        .slice(0, this.settings.keepClosed);
      this.saveArchive();
    }
    if (onlyClosed || this.chats.has(chat.branch)) return;
    const messages = chat.messages.map((m) => ((m.role === 'later' || m.role === 'run') && m.status === 'running' ? { ...m, status: 'stopped', stopping: false, note: 'the branch was removed while it ran', endedAt: Date.now() } : m));
    this.chats.set(chat.branch, { ...chat, messages, status: 'idle', sideTurn: false, activity: null });
    this.save();
  }

  /**
   * Claude stopped its work on `branch` to ask something: the question becomes a message in the branch's chat
   * (`pictures`: screenshots it showed, [{ name, caption }]). Asked again for the same question (`askedAt`), nothing
   * changes, so it can be called whenever the job says it is waiting.
   */
  askQuestion(branch, { question, pictures = [], askedAt = null } = {}) {
    if (!question) return;
    const chat = this.get(branch);
    if (chat.messages.some((m) => m.role === 'question' && askedAt != null && m.askedAt === askedAt)) return;
    this.update(branch, {
      messages: [
        ...chat.messages,
        { role: 'question', text: String(question), ...(pictures?.length ? { pictures } : {}), askedAt, branch, at: Date.now() },
      ],
    });
    this.save();
  }

  /** The question on `branch` Claude still waits on, as a chat message, or null. */
  waitingQuestion(branch) {
    const messages = this.chats.get(branch)?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'question') return m.answeredAt ? null : m;
    }
    return null;
  }

  /**
   * What the person and Claude said in the chat since the question Claude waits on: [{ role, text }], to go to the
   * builder with the answer. Empty when there was no talk (or no question in the chat).
   */
  questionTalk(branch) {
    const messages = this.chats.get(branch)?.messages ?? [];
    const at = messages.findLastIndex((m) => m.role === 'question' && !m.answeredAt);
    if (at < 0) return [];
    return messages.slice(at + 1).filter((m) => m.role === 'user' || m.role === 'claude').map((m) => ({
      role: m.role,
      text: m.attachments?.length ? `${m.text} (attached: ${m.attachments.map((a) => a.name).join(', ')})` : m.text,
    }));
  }

  /** The person answered the question Claude waits on (or let it decide): the chat shows the answer under it. */
  questionAnswered(branch, { answer = '', decided = false } = {}) {
    const chat = this.chats.get(branch);
    const waiting = this.waitingQuestion(branch);
    if (!chat || !waiting) return;
    this.update(branch, {
      messages: chat.messages.map((m) => (m === waiting ? { ...m, answer: decided ? null : String(answer), decided: !!decided, answeredAt: Date.now() } : m)),
    });
    this.save();
  }

  /**
   * Gets the folder Claude reads in for a reply in the chat about `branch` ready: the one place that does. When its
   * HEAD isn't the branch's tip `sha`, it is checked out afresh there (see checkout), but only when it is the chat's own
   * scratch copy: never the project folder itself, a folder a Claude job is working in or a command (or terminal) runs
   * in, nor one with changes of its own, which are left as they are. Returns { head: the commit the folder is at now,
   * kept: why it was left behind the branch ('project', 'job', 'command', 'changes') or null, own: whether it is the
   * chat's own copy (removed again after the reply) }.
   */
  async prepareFolder(branch, folder, sha) {
    // (The copy of an earlier reply may still be being put away: wait for that first.)
    await this.puttingAway.get(folder);
    const head = fs.existsSync(folder) ? (await folderHead(folder))?.sha ?? null : null;
    let kept = null;
    if (realPath(folder) === realPath(this.repo.path)) kept = 'project';
    else if (fs.existsSync(folder)) {
      const live = await this.liveWork(branch);
      if (live?.folder && realPath(live.folder) === realPath(folder)) kept = 'job';
      else if (this.folderInUse(folder)) kept = 'command';
      else if (head) {
        const { code, stdout } = await git(['status', '--porcelain', '--untracked-files=normal'], { cwd: folder, allowFail: true });
        if (code === 0 && stdout.trim()) kept = 'changes';
      }
    }
    if (kept) return { head, kept, own: false };
    if (head !== sha) await this.checkout(folder, sha);
    return { head: sha, kept: null, own: true };
  }

  /**
   * What Claude is told about its folder in this turn: { note: the line (see folderNews), or '', readsProject: the
   * project folder it is pointed to instead, or null }. `seen`: the commit its folder was at in its last reply;
   * `prepared`: what prepareFolder did now; `sha`: the branch's tip.
   */
  async folderNewsFor(branch, { seen, prepared, sha }) {
    const between = async (from, to) => {
      const { code, stdout } = await this.repo.run(['rev-list', '--count', `${from}..${to}`], { allowFail: true });
      const count = code === 0 ? Number(stdout.trim()) : null;
      const ahead = (await this.repo.run(['merge-base', '--is-ancestor', from, to], { allowFail: true })).code === 0;
      return { count: Number.isFinite(count) ? count : null, ahead };
    };
    if (prepared.kept && prepared.head && prepared.head !== sha) {
      const here = prepared.kept === 'project' ? null : await folderHead(this.repo.path);
      const readsProject = here?.branch === branch ? this.repo.path : null;
      return { note: folderNews({ branch, kept: prepared.kept, head: prepared.head, sha, ...(await between(prepared.head, sha)), projectFolder: readsProject }), readsProject };
    }
    if (seen && prepared.head && seen !== prepared.head) return { note: folderNews({ branch, seen, head: prepared.head, ...(await between(seen, prepared.head)) }), readsProject: null };
    return { note: '', readsProject: null };
  }

  /**
   * Remove the chat's own copy `folder` after a reply (see removeFolder), noted so a next message waits for it before
   * making the copy again (see prepareFolder). Never rejects.
   */
  putAwayFolder(folder) {
    const done = this.removeFolder(folder).catch(() => {}).finally(() => {
      if (this.puttingAway.get(folder) === done) this.puttingAway.delete(folder);
    });
    this.puttingAway.set(folder, done);
    return done;
  }

  /** A checkout of `sha` in `folder`, made afresh (a folder left over from earlier is replaced). */
  async checkout(folder, sha) {
    await this.removeFolder(folder);
    await this.repo.run(['worktree', 'add', '--detach', '--force', folder, sha]);
  }

  async removeFolder(folder) {
    if (fs.existsSync(folder)) {
      // Shared items brought along from the project folder lose only their links (see bringAlong.js).
      try {
        releaseBroughtAlong(folder);
      } catch {
        /* removing doesn't follow links either */
      }
      await this.repo.run(['worktree', 'remove', '--force', folder], { allowFail: true });
      fs.rmSync(folder, { recursive: true, force: true });
    }
    await this.repo.run(['worktree', 'prune'], { allowFail: true });
  }

  /**
   * Send the person's last message again, when Claude's reply to it didn't come (a usage limit, a crash): the
   * unanswered message is taken out and sent afresh, with its pictures and files.
   */
  async resend(branch, { defaultBranch } = {}) {
    const chat = this.chats.get(branch);
    if (!chat) throw new Error('There is no chat to send again');
    if (this.isThinking(branch)) throw new Error('Claude is still replying to your last message');
    const last = chat.messages[chat.messages.length - 1];
    if (!chat.error || last?.role !== 'user') throw new Error('There is no unanswered message to send again');
    const { text = '', attachments = [] } = last;
    const runs = (last.runs ?? []).map((r) => r.job);
    chat.messages = chat.messages.slice(0, -1);
    try {
      return await this.send(text, branch, { defaultBranch, attachments, runs });
    } catch (err) {
      chat.messages = [...chat.messages, last];
      throw err;
    }
  }

  /**
   * Send a message about `branch`. Resolves once Claude has started; listen for 'chat' events for the reply. `runs`: the
   * ids of the Console runs the message asks about ("Ask Claude" on a job's tab: its chips), each told to Claude in a
   * note of its own (see runAsks and runAskNote) and shown on the message.
   */
  async send(text, branch, { defaultBranch, attachments = [], runs = [] } = {}) {
    text = String(text ?? '').trim();
    runs = cleanRunAsks(runs);
    if (!text && !attachments.length && !runs.length) throw new Error('Type a message first');
    if (text.length > MAX_MESSAGE) throw new Error('That message is too long');
    if (this.isThinking(branch) || this.sending.get(branch)?.auto === false) throw new Error('Claude is still replying to your last message');
    // (Each reply's timings count from here, see replyStats.)
    const at = Date.now();
    const asks = await this.runAsks(runs);
    // (A reply Claude was about to give by itself after commands finished gives way: they go with this message.)
    const before = this.sending.get(branch);
    if (before) before.cancelled = true;
    const me = { auto: false, cancelled: false };
    this.sending.set(branch, me);
    try {
      // (A job still running doesn't hold the chat up: Claude is told how it stands, see jobsNote.)
      // Claude is still building the branch: a separate, read-only Claude answers instead, and the build goes on undisturbed.
      const live = await this.liveWork(branch);
      if (live) return await this.sendDuringBuild(text, branch, { defaultBranch, attachments, live, asks, at });
      return await this.turn(branch, { text, defaultBranch, attachments, asks, at });
    } finally {
      if (this.sending.get(branch) === me) this.sending.delete(branch);
    }
  }

  /**
   * One turn of Claude in the chat about `branch`: the person's message (`text`, `attachments`), or (`auto`: { ids,
   * files, access, cancelled }) a reply Claude gives by itself after the quick commands `ids` or `files` finished, or the
   * person answered the access cards `access` (see replyByItself), which adds
   * no message of the person's and leaves the commands still waiting for them as they are. One by itself isn't started
   * when the person's message came first (`cancelled`), Claude is already replying or is building the branch. Resolves
   * once Claude has started (null when it didn't).
   */
  async turn(branch, { text = '', defaultBranch = null, attachments = [], auto = null, asks = [], at = Date.now() } = {}) {
    // (How long each part of the preparation before Claude starts takes, kept with the reply: see replyStats.)
    const { ms: prepMs, part } = prepTimer();
    if (auto && (await this.liveWork(branch))) return null;
    const sha = await part('resolve', this.repo.resolve(branch));
    if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
    defaultBranch = defaultBranch ?? this.get(branch).defaultBranch ?? null;
    // Commands Claude asked to run that the person hasn't approved: writing instead means not running them.
    if (!auto) this.dropPendingRuns(branch);
    const chat = this.get(branch);
    const earlier = chat.messages.filter((m) => m.role === 'user' || m.role === 'claude' || m.role === 'task' || m.role === 'issue' || m.role === 'project-issue' || m.role === 'question' || m.role === 'run' || m.role === 'later' || m.role === 'files' || m.role === 'handoff' || m.role === 'job-action' || m.role === 'task-remove' || m.role === 'read-folder' || m.role === 'open-site');
    // What happened to the commands Claude asked to run that never became jobs (skipped, or their folder couldn't be
    // opened) and that it hasn't heard about yet; the jobs are told below.
    const unreported = chat.messages.filter((m) => m.role === 'run' && !m.reported && ['done', 'failed', 'stopped', 'skipped'].includes(m.status));
    const ran = runReport(unreported.filter((m) => !m.jobId));
    // Each of this chat's jobs: its command, how it stands and the end of its output as of now (Claude hears of them
    // with a message, or in a reply by itself after quick ones, see replyByItself).
    // …and the shared Console's tabs (every chat sees them), each with its runs and the version each ran on.
    const mainFolder = defaultBranch && branch === defaultBranch && !this.runFolderOpt ? this.repo.path : null;
    // What Claude was told earlier in this conversation (see chatTold.js): the parts that repeat from message to message
    // are sent again only when they changed. Not after Claude Code compacted it, nor when it may be about to (a long
    // conversation), since what was told may then be summarised away.
    const toldBefore = chat.told?.session && !(chat.context?.limit && chat.context.tokens / chat.context.limit > TOLD_UNTIL) ? chat.told : null;
    // These don't depend on each other, so they are read at the same time (see prepMs in the reply's stats):
    // each of this chat's jobs (its command, how it stands and the end of its output as of now; Claude hears of them
    // with a message, or in a reply by itself after quick ones, see replyByItself), the shared Console's tabs (every chat
    // sees them, each with its runs and the version each ran on), the project's other branches (a command can run on
    // them, see runBranchOf), the Claude job that builds or built the branch (how it stands and the end of its log, see
    // jobLogNote.js), the computer's resources, which branch the project folder is on right now (it may not be the one
    // this chat is about, see folderNote), the question the work may be paused on (the person talks it over here), the
    // project's GitHub issues and PRs for this message (Claude can't open private ones itself), whether the project is
    // on GitHub (Claude may draft issues for its code only then), whether Claude's work on the branch still goes on (so
    // a command can wait for its end), the copy the commands will run in, and which Claude session to continue.
    const [jobs, consoleTabs, branchList, buildJob, machine, here, asking, gh, github, working, planned, build] = await Promise.all([
      part('jobs', this.jobsFor(branch)),
      part('console', this.consoleTabsFor()),
      part('branches', Promise.resolve(this.repo.branches?.()).catch(() => null)),
      part('buildJob', this.buildJobContext(branch, defaultBranch)),
      part('resources', this.resourcesNote()),
      part('folderHead', mainFolder ? folderHead(mainFolder) : null),
      part('asking', Promise.resolve().then(() => this.asking(branch)).catch(() => null)),
      part('issues', this.issueTurn(text, toldBefore?.github ?? null)),
      part('github', Promise.resolve().then(() => this.github()).catch(() => null)),
      part('working', this.isWorking(branch)),
      part('runFolder', mainFolder ? null : this.plannedRunFolder(branch).catch(() => null)),
      part('buildSession', Promise.resolve().then(() => this.buildSession(branch)).catch(() => null)),
    ]);
    const consoleRuns = consoleTabs.flatMap((t) => t.runs);
    // (…and the project's queue: what from it runs and what waits, in order.)
    // (…and the files it had made, by the numbers it can ask for a change with.)
    const files = this.filesFor(branch);
    // (…and what came of the jobs it asked to stop, close or take off the queue: done, declined, or naming no one job.)
    const cutShortTold = chat.messages.filter((m) => m.cutShort && !m.cutShortTold);
    const acted = jobActionReport(chat.messages.filter((m) => m.role === 'job-action' && !m.reported && ACTION_TOLD.includes(m.status)));
    const branchNames = (branchList ?? []).slice().sort((a, b) => (b.time ?? 0) - (a.time ?? 0)).map((b) => b.name);
    // (…and what came of the folders it asked to read and the sites it asked to open, see accessReport.)
    const running = cutShortNote(cutShortTold) + (acted ? `(About the jobs you asked to stop, close, remove or take off the queue: ${acted})\n` : '') + accessReport(chat.messages.filter(accessNews)) + (buildJob?.note ?? '') + jobsNote(jobs) + consoleNote(consoleTabs) + this.queueNote() + files.note + machine;
    // ("Job 2" in a job block Claude writes now means the second job it was told about here.)
    this.toldJobs.set(branch, jobs.map((j) => j.id));
    const readsJobs = jobs.length > 0 || consoleRuns.length > 0 || asks.length > 0;
    // (Checked once per message, so every attempt of this turn reads the same folders; see the readFolders getter.)
    const readFolders = this.readFolders;
    // (…and the project's job logs folder, when chats may read it; the logs of the branches the message names are told.)
    const jobLogs = this.jobLogsFolder;
    const namedLogs = this.branchLogsFor(text, branchNames, { skip: buildJob ? [branch] : [], quiet: [branch, defaultBranch], logs: jobLogs });
    // (Where the commands run, for the system prompt, which stays the same; which branch that folder is on now is told
    // with the message, see chatStandingSections.)
    const runWhere = runPlace(branch, defaultBranch, mainFolder);
    const hereNote = mainFolder ? folderNote(here, branch, sha) : '';
    // The other open projects Claude may put a task on, when the person says it is for one (and they can be reached),
    // or draft an issue for (the "New issue" window then opens with that project chosen).
    const issueOthers = this.openOthers().map((p) => p.name);
    const others = this.addTask && this.sendTask ? issueOthers : [];
    // How the project's code runs (uv, a conda environment, …), as for tasks: so the commands Claude asks to run use it.
    const env = this.projectEnv();
    // (And its other toolchains, npm, Cargo, Go, CMake, found in the folder its commands run in, see toolchains.js.)
    // (A copy not made yet goes by the project folder.)
    const found = projectTools(mainFolder ?? planned);
    const tools = found.length ? found : projectTools(this.repo?.path);
    // (When they run in the project's own folder, which dependencies there aren't installed, see missingDeps.js.)
    const runsIn = mainFolder ?? planned;
    const missing = runsIn && this.runWhereOf(runsIn) === 'project' ? missingDepsNote(missingDeps(runsIn, { setting: env })) : '';
    // The person's own environment variables: their names, and only the values that aren't secret (see projectVars.js).
    const vars = varsNote(this.varsOf(), { where: 'for the commands you ask to run' });
    // In a branch's copy, whether Python loads the branch's own code or the project folder's (see ownImports.js).
    // (And whether the person's variables name the project folder by an absolute path, see mainPaths.js.)
    // (And relative path dependencies the copy can't reach, pointed where they lead from the project folder: pathDeps.js.)
    const code = mainFolder ? '' : [importNote(this.importsFor(planned), { who: 'the commands run from this chat' }), mainPathsNote(this.pathsFor(planned), { who: 'the commands run from this chat' }), pathsNote(this.pathDepsFor(planned), { who: 'the commands run from this chat' })].filter(Boolean).join(' ');
    // Files attached to this message: Claude is told where they are. Claude may read the attachments folder in every
    // turn of a chat that has any, so it can look at earlier ones again.
    const attached = attachmentsPrompt(this.dataDir, attachments, { intro: 'I attached these files to this message' });
    const hasFiles = attachments.length || earlier.some((m) => m.attachments?.length);
    // (Every file attached in the chat, this message's too, goes along with a task added from it: Claude is told which.)
    const chatFiles = this.chatAttachments(branch, attachments).map((a) => a.name);

    // Which Claude session to continue, if any: this chat's own, else the one that built the branch (`build`, above).
    // (The commit the folder Claude read in was at in its last reply, see folderNewsFor.)
    const seen = chat.seenSha ?? null;
    const plan = [];
    // (`from`: the Claude account the conversation was last on; carried over first if the project uses another now.)
    if (chat.sessionId && chat.folder) plan.push({ resume: chat.sessionId, folder: chat.folder, from: chat.account ?? null });
    // (A question Claude asked is in the chat already; the builder's session knows it, so it may still be continued.)
    // (Nor does the side chat held while it was still building: that is given to it as background, see sideTalk; nor
    // the handoff note the chat was started with, which is given to it too, see handoffNote.)
    else if (build?.sessionId && build.folder && !chat.buildUnavailable && !earlier.some((m) => m.role !== 'question' && m.role !== 'handoff' && !m.duringBuild)) {
      plan.push({ resume: build.sessionId, fork: true, folder: build.folder, from: build.account ?? null });
    }
    // If that can't be continued, start afresh with the conversation (and what was built) repeated.
    plan.push({ folder: chat.folder ?? build?.folder ?? this.folderFor(branch), history: earlier });

    // (Not replying by itself after all: the person wrote meanwhile, Claude is replying already, or it builds the branch.)
    if (auto && (auto.cancelled || this.isThinking(branch))) return null;
    // Claude hears how these ended now, so none is told as new again (also one moved to a Console tab since closed).
    this.jobs.markTold([...jobs, ...consoleRuns].filter((j) => j.fresh).map((j) => j.id).concat(auto?.ids ?? []));
    this.filesTold(branch, files);
    // (Quick commands and files that ended and were waiting for a reply by itself are told now, with this one.)
    this.dropAutoPending(branch);
    this.update(branch, {
      status: 'thinking',
      sideTurn: false,
      activity: THINKING,
      error: null,
      messages: [
        // (Claude hears about these now, with the person's message.)
        ...this.get(branch).messages.map((m) => ((m.role === 'run' && !m.reported && ['done', 'failed', 'stopped', 'skipped'].includes(m.status)) || (m.role === 'job-action' && !m.reported && ACTION_TOLD.includes(m.status)) || accessNews(m) ? { ...m, reported: true } : m.cutShort && !m.cutShortTold ? { ...m, cutShortTold: true } : m)),
        // (Under the person's message, the page says Claude was shown the output so far of the commands still running.)
        ...(auto ? [] : [{ role: 'user', text, branch, at: Date.now(), ...(attachments.length ? { attachments } : {}), ...(asks.length ? { runs: asks.map(askChip) } : {}) }]),
      ],
    });

    // What was said in the side chat while Claude was still building, which a continued session hasn't seen yet.
    const sideTalk = earlier.filter((m) => m.duringBuild && !m.handedOver && (m.role === 'user' || m.role === 'claude')).map((m) => ({
      role: m.role,
      text: m.attachments?.length ? `${m.text} (attached: ${m.attachments.map((a) => a.name).join(', ')})` : m.text,
    }));

    const attempt = async (i) => {
      const step = plan[i];
      const fallBack = i + 1 < plan.length;
      // Its folder is moved to the branch's tip when it is the chat's own copy, else left as it is (see prepareFolder);
      // Claude is told either way when what it reads there isn't what it read in its last reply, or is behind the branch.
      let prepared;
      try {
        prepared = await part('folder', this.prepareFolder(branch, step.folder, sha));
      } catch (err) {
        return this.fail(branch, `Couldn't open branch ${branch}: ${err.message}`);
      }
      // (A folder left behind may be read in the project folder instead, when that has the branch checked out.)
      const { note: aboutFolder, readsProject } = await part('folderNews', this.folderNewsFor(branch, { seen, prepared, sha }).catch(() => ({ note: '', readsProject: null })));
      // (The Console runs asked about, each with whether the code in this folder is the code it used, see codeMatch.)
      const asked = asks.length ? await part('asked', this.askedNotes(asks, { folder: step.folder, prepared, branch })) : '';
      const args = [
        '-p',
        ...(hasFiles ? ['--add-dir', attachmentsDir(this.dataDir)] : []),
        // (The main line's own folder, where its commands run, may hold files not saved on the branch: Claude may read them.)
        ...(mainFolder ? ['--add-dir', mainFolder] : []),
        ...(readsProject && !mainFolder ? ['--add-dir', readsProject] : []),
        // (The jobs' whole output, which Claude may read when asked, see jobsNote and consoleNote.)
        ...(readsJobs && this.jobs.textDir ? ['--add-dir', this.jobs.textDir] : []),
        // (The project's job logs, unless the person turned that off, see chatJobLogs.js; the branch job's own logs are
        // given as single files below either way, see jobLogNote.)
        ...(jobLogs ? ['--add-dir', jobLogs] : []),
        // (The files it had made, to look at when asked about them.)
        ...files.folders.flatMap((f) => ['--add-dir', f]),
        // (Folders outside the project the person lets this project's chats read, see chatReadFolders.js.)
        ...readFolders.flatMap((f) => ['--add-dir', f]),
        '--output-format', 'stream-json',
        '--verbose',
        '--disallowedTools', BLOCKED_TOOLS,
        // (The same in every turn of the conversation, so its prompt cache holds: see chatSystemPrompt.)
        '--append-system-prompt', chatSystemPrompt({ branch, defaultBranch, runWhere, github, sites: this.webSites, readFolders, jobLogs }),
      ];
      // (What it may read and open: its folders above and the project folder, and the allowed sites; see chatGuard.js.)
      args.push(...chatGuardArgs(args, { cwd: step.folder, project: this.repo?.path ?? null, files: [this.tasksFile, ...(buildJob?.files ?? [])], sites: this.webSites }));
      if (step.resume) args.push('--resume', step.resume);
      if (step.fork) args.push('--fork-session');
      // The Claude account this turn uses. When the conversation to continue was on another one (the project's
      // account changed since), it is copied over first, so Claude finds it there (else the next step tells it afresh).
      const account = accountFor(this.repo?.path ?? null);
      if (step.resume) this.carryConversation(step, account);
      const continuesBuild = !!step.fork || (!!step.resume && !!this.get(branch).fromBuild);
      // (A conversation told afresh has the side chat in its history already.)
      // (The builder's session never saw the handoff note; a conversation told afresh has it in its history.)
      const handoff = step.fork ? earlier.filter((m) => m.role === 'handoff') : [];
      // What repeats from message to message goes in full only when this conversation hasn't been told it yet (a new or
      // forked session, the history told afresh) or it changed; otherwise one line says it is unchanged (see chatTold.js).
      const told = step.resume && !step.fork && toldBefore?.session === step.resume ? toldBefore : null;
      const tasks = taskListTurn(this.taskList(), { tasksFile: this.tasksFile, before: told?.tasks ?? null });
      const sections = toldSections(chatStandingSections({ branch, github, asking, working, here: hereNote, env, tools, missing, vars, code, others, issueOthers, models: this.taskModels(), jobLog: !!buildJob, branches: branchNames }), told?.keys ?? null);
      const unchanged = [...(tasks.same ? ['the task list'] : []), ...sections.unchanged];
      const standing = sections.parts.join('') + unchangedLine(unchanged);
      // (The builder's session is told the chat's how-to in full on its first turn and every few turns, else in one line.)
      const howTo = continuesBuild ? howToTold(told?.howTo ?? null) : null;
      const nowTold = { session: null, keys: sections.keys, tasks: tasks.keys, github: gh.told, ...(howTo ? { howTo: howTo.ago } : {}) };
      const input = turnPrompt({ text: auto ? byItselfText(auto) : text, branch, fromBuild: !!step.fork, continuesBuild, remindOnly: !!howTo && !howTo.full, build: step.resume ? null : build, history: step.history ?? [], attached, asking, runWhere: runPlace(branch, defaultBranch, mainFolder, { here, sha }), ran, github, sideTalk: step.resume ? sideTalk : [], handoff, taskNote: tasks.text, standing, issues: told ? gh.note : gh.full, running: running + namedLogs, folderNews: aboutFolder, chatFiles, asked });
      this.run(branch, args, step.folder, input, {
        resumed: step.resume,
        account,
        times: { at, prepMs: { ...prepMs } },
        onDone: async (outcome) => {
          // (Only the chat's own copy goes; one a job or command uses, or with changes of its own, stays. After a reply,
          // only once it is shown.)
          const putAway = () => (prepared.own && !this.folderInUse(step.folder) ? this.putAwayFolder(step.folder) : null);
          if (!outcome.ok) await putAway();
          if (!this.chats.has(branch)) return putAway(); // forgotten meanwhile
          if (outcome.ok) {
            const { replyText, added, commands } = await this.replyParts(branch, outcome.text, { github, issueOthers, fromAutoReply: !!auto });
            if (!this.chats.has(branch)) return putAway(); // forgotten meanwhile
            // The side chat has now been handed over: it was given to this conversation (or is in its history).
            const sideOver = this.get(branch).sideFolder;
            if (sideOver) fs.rmSync(sideOver, { recursive: true, force: true });
            this.update(branch, {
              sideSessionId: null,
              sideTold: null,
              sideFolder: null,
              status: 'idle',
              activity: null,
              error: null,
              sessionId: outcome.sessionId ?? step.resume ?? null,
              folder: step.folder,
              // (The commit its folder was at: the next reply tells Claude when the branch has moved on since.)
              seenSha: prepared.head ?? null,
              account: outcome.account ?? null,
              // (How much of the conversation Claude re-reads with each reply, shown by the message box: always the latest.)
              context: chatContext(outcome.stats) ?? this.get(branch).context ?? null,
              // (What this conversation has been told now; forgotten once Claude Code compacted it, see chatTold.js.)
              told: outcome.stats?.compacted || !outcome.sessionId ? null : { ...nowTold, session: outcome.sessionId },
              fromBuild: step.fork ? true : step.resume ? this.get(branch).fromBuild : false,
              messages: [
                ...this.get(branch).messages.map((m) => (m.duringBuild && !m.handedOver ? { ...m, handedOver: true } : m)),
                // (One Claude gave by itself says so, with what it was about.)
                ...(replyText || !added.length ? [{ role: 'claude', text: replyText, branch, at: Date.now(), ...(auto ? byItselfMark(auto) : {}), ...(outcome.stats ? { stats: outcome.stats } : {}) }] : []),
                ...added,
              ],
            });
            this.save();
            await putAway();
            this.checkLater();
            this.nameNew(branch);
            // (New commands are looked at; commands that ended while Claude replied are given to it now.)
            return this.nextRun(branch);
          }
          if (outcome.stopped) {
            this.fail(branch, 'Stopped.');
            return this.nextRun(branch);
          }
          if (step.resume && fallBack) {
            // The earlier session can't be found any more: don't try it again.
            if (step.fork) this.get(branch).buildUnavailable = true;
            else Object.assign(this.get(branch), { sessionId: null, fromBuild: false });
            this.update(branch, { activity: THINKING });
            return attempt(i + 1);
          }
          this.fail(branch, outcome.error);
          return this.nextRun(branch);
        },
      });
    };
    attempt(0).catch((err) => this.fail(branch, err.message));
    return this.viewOf(branch);
  }

  /**
   * Take what the app acts on out of Claude's reply: tasks to add, issues to check and send, commands set up to run
   * later and (`runs`) commands to run now (`fromAutoReply`: a reply Claude gave by itself, see quickJob). Returns
   * { replyText, added: the messages for them, commands }.
   */
  async replyParts(branch, reply, { github = null, issueOthers = [], runs = true, fromAutoReply = false } = {}) {
    // (All in one pass, so a block written inside another one, such as a run block quoted in a task, stays its text.)
    const { text: replyText, found, unreadable } = takeBlocks(reply, {
      ...LATER_BLOCKS,
      ...(runs ? RUN_BLOCKS : {}),
      ...(runs ? JOB_BLOCKS : {}),
      ...MAKE_BLOCKS,
      ...(github || issueOthers.length ? { 'project-issue': projectIssueBlock } : {}),
      issue: issueBlock,
      // (Both chats, the side chat while Claude builds too: allowing a folder changes nothing in the builder's work.)
      'read-folder': readFolderBlock,
      // (…and likewise a site to open: it is added to Settings → What chat Claude may open, for chats only.)
      'open-site': openSiteBlock,
      ...(this.editTask ? { 'task-edit': taskEditBlock } : {}),
      ...(this.removeTask ? { 'task-remove': (block) => taskRemoveBlock(block, { known: new Set(this.taskList().map((t) => String(t.id))) }) } : {}),
      ...(this.addTask ? { task: (block) => taskBlock(block, { planModels: this.taskModels()?.planModels ?? null }) } : {}),
    });
    const of = (...names) => found.filter((f) => names.includes(f.name)).map((f) => f.value);
    // (A block whose uneven code fences were repaired, see splitReply, gets a card that says to check where it ends.)
    const repaired = new Set(found.filter((f) => f.repaired).map((f) => f.value));
    // (…and one that probably ended early at a longer fence inside it gets a warning, with the cut-off text, and Claude is told.)
    const cut = new Map(found.filter((f) => f.cutShort != null).map((f) => [f.value, f.cutShort]));
    // (…and a command block the reply ended inside, never closed, is shown as cut off too, and Claude is told.)
    const unclosed = new Set(found.filter((f) => f.unclosed).map((f) => f.value));
    const mark = (value, message) => {
      if (!message) return message;
      const marked = repaired.has(value) ? { ...message, repaired: true } : message;
      if (unclosed.has(value)) return { ...marked, cutShort: true, unclosed: true };
      return cut.has(value) ? { ...marked, cutShort: true, cutOff: cut.get(value) } : marked;
    };
    const laters = of(...Object.keys(LATER_BLOCKS));
    // (A ```job block is either a job to run or a request to stop, close, remove or unqueue one, see anyJobBlock.)
    const jobBlocks = of(...Object.keys(JOB_BLOCKS));
    const runBlocks = found.filter((f) => Object.hasOwn(RUN_BLOCKS, f.name) || (Object.hasOwn(JOB_BLOCKS, f.name) && f.value.kind === 'job')).map((f) => f.value);
    const commands = runBlocks.map((r) => r.command);
    const projectIssues = of('project-issue');
    const issues = of('issue');
    const edits = of('task-edit');
    const removals = of('task-remove');
    const folderAsks = of('read-folder');
    const siteAsks = of('open-site');
    const asked = of('task');
    const taskMessages = [
      ...(await Promise.all(edits.map(async (e) => mark(e, await this.taskEditMessage(branch, e))))),
      ...removals.map((r) => mark(r, this.taskRemoveMessage(branch, r))),
      ...(await Promise.all(asked.map(async (t) => mark(t, await this.taskMessage(branch, t))))),
    ];
    // (The commands of one reply run one after another; those of different replies may run side by side.)
    const turn = newId();
    // (Those asked for in a reply Claude gave by itself are marked: one of them that runs without the person approving
    // it never gets another reply by itself, see quickJob.)
    const runMessages = runBlocks.map((r) => mark(r, { ...this.runMessage(branch, r.command, turn, r), ...(fromAutoReply ? { fromAutoReply: true } : {}) }));
    const laterMessages = [];
    for (const later of laters) laterMessages.push(mark(later, await this.laterMessage(branch, later, { newRuns: runMessages })));
    const actionMessages = jobBlocks.filter((b) => b.kind === 'action').map((a) => mark(a, this.jobActionMessage(branch, a)));
    const added = [
      ...taskMessages,
      ...runMessages,
      ...laterMessages,
      ...actionMessages,
      ...of(...Object.keys(MAKE_BLOCKS)).map((b) => mark(b, this.filesMessage(branch, b))),
      ...issues.map((it) => mark(it, { role: 'issue', title: it.title, body: it.body, text: `Wrote an issue for Branch Space: "${it.title}"`, branch, at: Date.now() })),
      ...projectIssues.map((it) => mark(it, this.projectIssueMessage(branch, it, { github }))).filter(Boolean),
      // (Each with its reply's `turn`: Claude replies by itself once every one of them is answered, see noteAccessAnswered.)
      ...folderAsks.map((f) => mark(f, { ...this.readFolderMessage(branch, f), turn })),
      ...siteAsks.map((a) => mark(a, { ...this.openSiteMessage(branch, a), turn })),
      // (A block the app couldn't read stays in the reply as text; a card says so, with the raw text to copy.)
      ...unreadable.map((u) => ({ role: 'unreadable', name: u.name, raw: u.raw, text: `Couldn't read a ${u.name} block`, ...(u.cutShort != null ? { cutShort: true, cutOff: u.cutShort } : u.unclosed ? { cutShort: true, unclosed: true } : {}), branch, at: Date.now() })),
    ];
    return { replyText, added, commands };
  }

  /** The empty folder the side chat runs in while Claude builds `branch` (never the builder's own folder). */
  sideFolderFor(branch) {
    return path.join(this.dataDir, 'worktrees', `side-${branchSlug(branch)}`);
  }

  /**
   * A message while Claude is still building `branch` (`live`: the work so far, see Jobs.liveWork). It goes to a
   * separate, read-only Claude conversation of its own (kept across messages of the same build), never to the
   * builder, whose session can't be resumed while it runs. That Claude runs in an empty folder of its own and may
   * only read the builder's folder, so nothing there changes (not even git's own files) and the build goes on
   * undisturbed; it can't run commands. Its messages are marked `duringBuild`, and are handed to the builder's
   * conversation with the first message after the work finished (see send). `auto`: a reply by itself about finished
   * files instead of a message (`text` is then what Claude is told), as in `turn`.
   */
  async sendDuringBuild(text, branch, { defaultBranch = null, attachments = [], live, auto = null, asks = [], at = Date.now() }) {
    if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
    if (!auto) this.dropPendingRuns(branch);
    const chat = this.get(branch);
    // A new side session repeats the chat so far (the conversation before this build, and an earlier side session's).
    const earlier = chat.messages.filter((m) => m.role === 'user' || m.role === 'claude' || m.role === 'question' || m.role === 'handoff');
    // What the side conversation was told earlier (see chatTold.js), as in send: what repeats is sent again only when
    // it changed. (Forgotten once Claude Code compacted it, or when it may be about to, see onDone below.)
    const toldBefore = chat.sideTold?.session && chat.sideTold.session === chat.sideSessionId ? chat.sideTold : null;
    const gh = await this.issueTurn(text, toldBefore?.github ?? null);
    let github = null;
    try {
      github = (await this.github()) ?? null;
    } catch {
      /* treat as not on GitHub */
    }
    const issueOthers = this.openOthers().map((p) => p.name);
    const others = this.addTask && this.sendTask ? issueOthers : [];
    // The jobs of this chat (one started before this build, say), and the shared Console's.
    const jobs = await this.jobsFor(branch);
    const consoleTabs = await this.consoleTabsFor();
    const consoleRuns = consoleTabs.flatMap((t) => t.runs);
    if (auto && (auto.cancelled || this.isThinking(branch))) return null;
    this.jobs.markTold([...jobs, ...consoleRuns].filter((j) => j.fresh).map((j) => j.id));
    const readsJobs = jobs.length > 0 || consoleRuns.length > 0 || asks.length > 0;
    // (Checked once per message, so every attempt of this turn reads the same folders; see the readFolders getter.)
    const readFolders = this.readFolders;
    // (…and the project's job logs folder, when chats may read it, as in send.)
    const jobLogs = this.jobLogsFolder;
    // (…and what came of the folders it asked to read and the sites it asked to open, told once, as in send.)
    const accessNote = accessReport(chat.messages.filter(accessNews));
    // (The Console runs asked about: this helper reads the builder's folder, never the run's own copy.)
    const asked = asks.length ? await this.askedNotes(asks, { building: true, branch }) : '';
    const files = this.filesFor(branch);
    this.filesTold(branch, files);
    this.dropAutoPending(branch);
    this.update(branch, {
      status: 'thinking',
      sideTurn: true,
      activity: THINKING,
      error: null,
      messages: (auto ? this.get(branch).messages : [...this.get(branch).messages, { role: 'user', text, branch, at: Date.now(), duringBuild: true, ...(attachments.length ? { attachments } : {}), ...(asks.length ? { runs: asks.map(askChip) } : {}) }]).map((m) => (accessNews(m) ? { ...m, reported: true } : m)),
    });
    const attached = attachmentsPrompt(this.dataDir, attachments, { intro: 'I attached these files to this message' });
    const hasFiles = attachments.length || earlier.some((m) => m.attachments?.length);
    const chatFiles = this.chatAttachments(branch, attachments).map((a) => a.name);
    const folder = chat.sideFolder ?? this.sideFolderFor(branch);
    fs.mkdirSync(folder, { recursive: true });

    const plan = [];
    if (chat.sideSessionId) plan.push({ resume: chat.sideSessionId });
    plan.push({ history: earlier.map((m) => (m.role === 'question' ? { role: 'claude', text: `[The builder asked earlier:] ${m.text}` } : m.role === 'handoff' ? { role: 'handoff', text: handoffNote(m) } : m)) });
    // (…and the computer's memory, CPU and graphics card right now.)
    const machine = await this.resourcesNote();
    // (…and the builder's job: whether it is still in its turn or done but kept open, and the end of its log.)
    const buildJob = await this.buildJobContext(branch, defaultBranch);
    // (…and the job logs of the branches the message names, as in send.)
    const branchList = jobLogs ? await Promise.resolve(this.repo.branches?.()).catch(() => null) : null;
    const namedLogs = this.branchLogsFor(text, (branchList ?? []).map((b) => b.name), { skip: buildJob ? [branch] : [], quiet: [branch, defaultBranch], logs: jobLogs });
    const attempt = (i) => {
      const step = plan[i];
      const args = [
        '-p',
        '--add-dir', live.folder,
        ...(hasFiles ? ['--add-dir', attachmentsDir(this.dataDir)] : []),
        ...(readsJobs && this.jobs.textDir ? ['--add-dir', this.jobs.textDir] : []),
        ...(jobLogs ? ['--add-dir', jobLogs] : []),
        ...files.folders.flatMap((f) => ['--add-dir', f]),
        ...readFolders.flatMap((f) => ['--add-dir', f]),
        '--output-format', 'stream-json',
        '--verbose',
        '--disallowedTools', BLOCKED_TOOLS,
        // (The same in every turn of the side conversation, so its prompt cache holds: see duringBuildSystemPrompt.)
        '--append-system-prompt', duringBuildSystemPrompt({ branch, folder: live.folder, github, sites: this.webSites, readFolders, jobLogs }),
      ];
      // (It reads the builder's folder and its other folders above, never the project folder: see chatGuard.js.)
      args.push(...chatGuardArgs(args, { cwd: folder, files: [this.tasksFile, ...(buildJob?.files ?? [])], sites: this.webSites }));
      if (step.resume) args.push('--resume', step.resume);
      // What repeats from message to message goes in full only when this side conversation hasn't been told it yet (a
      // new session, the history told afresh) or it changed; otherwise one line says it is unchanged.
      const told = step.resume && toldBefore?.session === step.resume ? toldBefore : null;
      const tasks = taskListTurn(this.taskList(), { tasksFile: this.tasksFile, before: told?.tasks ?? null });
      const sections = toldSections(duringBuildStandingSections({ task: live.task, github, others, issueOthers, models: this.taskModels(), jobLog: !!buildJob }), told?.keys ?? null);
      const standing = sections.parts.join('') + unchangedLine([...sections.unchanged, ...(tasks.same ? ['the task list'] : [])]);
      const nowTold = { keys: sections.keys, tasks: tasks.keys, github: gh.told };
      const input = duringBuildPrompt({ text, branch, live, history: step.history ?? [], attached, taskNote: tasks.text, standing, issues: told ? gh.note : gh.full, running: accessNote + (buildJob?.note ?? '') + namedLogs + jobsNote(jobs) + consoleNote(consoleTabs) + this.queueNote() + files.note + machine, chatFiles, asked });
      this.run(branch, args, folder, input, {
        resumed: step.resume,
        times: { at },
        onDone: async (outcome) => {
          if (!this.chats.has(branch)) return; // forgotten meanwhile
          if (outcome.ok) {
            // (No commands from here: they would run in the builder's folder.)
            const { replyText, added } = await this.replyParts(branch, outcome.text, { github, issueOthers, runs: false });
            if (!this.chats.has(branch)) return;
            const sideSessionId = outcome.sessionId ?? step.resume ?? null;
            // (What the side conversation has been told now: forgotten once Claude Code compacted it, or when it has
            // grown past TOLD_UNTIL of the model's context, so that what was told isn't summarised away.)
            const ctx = chatContext(outcome.stats);
            const nearFull = !!(ctx?.limit && ctx.tokens / ctx.limit > TOLD_UNTIL);
            this.update(branch, {
              status: 'idle',
              sideTurn: false,
              activity: null,
              error: null,
              sideSessionId,
              sideTold: outcome.stats?.compacted || nearFull || !sideSessionId ? null : { ...nowTold, session: sideSessionId },
              sideFolder: folder,
              messages: [
                ...this.get(branch).messages,
                ...(replyText || !added.length ? [{ role: 'claude', text: replyText, branch, at: Date.now(), duringBuild: true, ...(auto ? byItselfMark(auto) : {}), ...(outcome.stats ? { stats: outcome.stats } : {}) }] : []),
                ...added.map((m) => ({ ...m, duringBuild: true })),
              ],
            });
            this.save();
            this.checkLater();
            this.nameNew(branch);
            return;
          }
          if (outcome.stopped) return this.fail(branch, 'Stopped.');
          if (step.resume && i + 1 < plan.length) {
            this.get(branch).sideSessionId = null;
            this.update(branch, { activity: THINKING });
            return attempt(i + 1);
          }
          return this.fail(branch, outcome.error);
        },
      });
    };
    attempt(0);
    return this.viewOf(branch);
  }

  // ---- files Claude makes for the person (see deliverables.js and makeFiles.js) --------------------------------

  /**
   * What Claude in the chat about `branch` is told about the files made so far: those asked for in this chat and those in
   * the Console (every chat sees these). { note, folders: where they are, to read, told: the ended runs it names, [{ id, n }] }.
   */
  filesFor(branch) {
    const chat = this.chats.get(branch);
    const list = this.made.list().filter((d) => d.tab || (chat?.id && d.chat?.id === chat.id));
    const offered = (chat?.messages ?? []).filter((m) => m.role === 'files');
    const named = (ms) => ms.map((m) => m.change ? `a change to ${m.name}` : m.name);
    const note = madeNote(list.map((d) => {
      const tab = d.tab ? this.console.get(d.tab) : null;
      const fresh = this.made.mustGet(d.id).runs;
      return { ...d, where: tab ? `the Console, tab ${tab.n}` : 'this chat', closed: !!tab?.closed, runs: d.runs.map((r, i) => ({ ...r, fresh: r.status !== 'running' && !fresh[i].told })) };
    }), { waiting: named(offered.filter((m) => m.status === 'asking')), declined: named(offered.filter((m) => m.status === 'declined' && !m.reported)) });
    return { note, folders: list.map((d) => d.folder).filter((f) => fs.existsSync(f)), told: list.flatMap((d) => d.runs.filter((r) => r.status !== 'running').map((r) => ({ id: d.id, n: r.n }))) };
  }

  /** Claude is told `files` (see filesFor) now, so none of it is new the next time. */
  filesTold(branch, files) {
    this.made.markTold(files.told);
    const chat = this.chats.get(branch);
    if (chat) chat.messages = chat.messages.map((m) => (m.role === 'files' && m.status === 'declined' && !m.reported ? { ...m, reported: true } : m));
  }

  /**
   * The chat message for files Claude offers to make, or a change to ones it made (see makeBlock): a card that waits for
   * the person. Nothing runs before they press Start (see startFiles). A change to something that isn't there says so.
   */
  filesMessage(branch, { name, prompt, change = null, fromRun = null, toConsole = false }) {
    const base = { role: 'files', id: newId(), prompt, status: 'asking', branch, at: Date.now() };
    if (change === null) return { ...base, name, ...(toConsole ? { toConsole: true } : {}), text: `Offered to make "${name}"` };
    const d = this.made.byNumber(change);
    const chat = this.chats.get(branch);
    const text = `Offered to change ${d ? `"${d.name}"` : `number ${change}`}${fromRun ? `, starting from run ${fromRun}` : ''}`;
    // (One of another chat that isn't in the Console isn't shown here, so it can't be changed from here either.)
    if (!d || (!d.tab && d.chat?.id !== chat?.id)) return { ...base, name: name || `Number ${change}`, status: 'failed', error: 'Claude wanted to change files that aren\'t in this chat or the Console any more.', text };
    const from = fromRun === null ? null : d.runs.find((r) => r.n === fromRun && r.status === 'done') ?? null;
    if (fromRun !== null && !from) return { ...base, name: d.name, status: 'failed', error: `Claude wanted to start from run ${fromRun}, which has no finished files.`, text };
    return { ...base, name: d.name, change: { id: d.id, n: d.n, from: from?.n ?? null }, ...(toConsole && !d.tab ? { toConsole: true } : {}), text };
  }

  filesCard(branch, id) {
    const m = (this.chats.get(branch)?.messages ?? []).find((x) => x.role === 'files' && x.id === id);
    if (!m) throw new Error('That card isn\'t in the chat any more');
    if (m.status !== 'asking') throw new Error('That was already dealt with');
    return m;
  }

  patchFiles(branch, id, patch) {
    const chat = this.chats.get(branch);
    if (!chat) return;
    this.update(branch, { messages: chat.messages.map((m) => (m.role === 'files' && m.id === id ? { ...m, ...patch } : m)) });
    this.save();
  }

  /**
   * The person pressed Start on card `id` in `branch`'s chat: the one approval of this request. A new thing to make gets
   * its first run, a change the next run of what it is about. `inConsole`: it goes to a Console tab (null: as Claude
   * marked it). The files attached in the conversation go along. Returns the chat.
   */
  async startFiles(branch, id, { inConsole = null } = {}) {
    const m = this.filesCard(branch, id);
    const chat = this.get(branch);
    const attachments = allAttachments(...chat.messages.map((x) => x.attachments ?? []));
    const d = m.change
      ? this.made.change(m.change.id, { request: m.prompt, from: m.change.from, by: 'chat', attachments })
      : this.made.create({ name: m.name, prompt: m.prompt, branch, chat: { id: chat.id, branch }, attachments });
    if ((inConsole ?? !!m.toConsole) && !d.tab) this.console.openMade(d.id, { from: { chat: chat.id, branch } });
    this.patchFiles(branch, id, { status: 'started', made: d.id, run: d.runs.at(-1).n });
    return this.viewOf(branch);
  }

  /** The person doesn't want card `id` in `branch`'s chat: nothing is made. */
  async declineFiles(branch, id) {
    this.filesCard(branch, id);
    this.patchFiles(branch, id, { status: 'declined', reported: false });
    return this.viewOf(branch);
  }

  // ---- commands Claude asked to run (see chatRuns.js) ---------------------------------------------------------

  /**
   * The chat message for a command Claude asked to run: it waits for the person (or runs, if always allowed). `name`:
   * what Claude called it; `type`: where Claude said it runs, else guessed from the command, so the card can say it uses
   * the desktop; `branch` (as `on`): another branch whose code it runs on, kept as `runOn` (see runBranchOf). `job`: it
   * came from a ```job block, so once approved it goes to the Console (`toConsole`) and into the project's queue
   * (`queue`, see queueRun), unless the person starts it at once; a plain command (```run) runs on its card straight away.
   * (`inConsole` and `queue` on their own are what older run blocks asked for: they are kept only for saved chats.)
   * `slot`: the slot of the queue Claude suggested for a job (```job slot="2"```), kept as `slotAsked`: the card picks it
   * unless the person picks another. `env`: the environment variables Claude set for this run only (```run env="…"```,
   * see envAsked in chatRuns.js), kept as the command's own (`jobVars`, which the person may change on the card) and
   * marked `envAsked`, so it is asked about every time. `about`: Claude's one plain line on what the command does
   * (```run about="…"```), and `because`: why it suggested that slot (```job because="…"```, kept as `slotWhy`), both
   * shown on the card.
   */
  runMessage(branch, command, turn = null, { name = null, inConsole = false, type = null, queue = false, job = false, branch: on = null, slot = null, env = null, about = null, because = null } = {}) {
    const kind = type ?? consoleTypeOf(command);
    const toConsole = job || inConsole;
    const queued = job || queue;
    const vars = env?.length ? cleanVars(env) : [];
    return { role: 'run', id: newId(), command, status: 'asking', checking: true, output: '', branch, at: Date.now(), ...(turn ? { turn } : {}), ...(name ? { console: name } : {}), ...(job ? { job: true } : {}), ...(toConsole ? { toConsole: true } : {}), ...(kind && kind !== 'terminal' ? { consoleType: kind } : {}), ...(queued ? { queue: true } : {}), ...(on && on !== branch ? { runOn: on } : {}), ...(job && slot ? { slotAsked: slot } : {}), ...(vars.length ? { jobVars: vars, envAsked: true } : {}), ...(about ? { about } : {}), ...(job && slot && because ? { slotWhy: because } : {}) };
  }

  /**
   * The branch whose code the command message `m` of `branch`'s chat runs on: the one Claude named on its run block
   * (```run branch="…"```, kept as `runOn`), else the chat's own.
   */
  runBranchOf(branch, m) {
    return m?.runOn || branch;
  }

  /**
   * The folder the command message `m` of `branch`'s chat runs in (see runFolder): that of the branch it runs on (see
   * runBranchOf). Throws, in plain words, when that is another branch that doesn't exist (any more).
   */
  async folderOfRun(branch, m) {
    const on = this.runBranchOf(branch, m);
    if (on !== branch && this.repo?.branchExists && !(await this.repo.branchExists(on))) throw new Error(`there is no branch called '${on}'`);
    return this.runFolder(on);
  }

  /** The project's main line, as the chat about `branch` knows it (else any chat that knows it), or null. */
  defaultBranchOf(branch) {
    const own = this.chats.get(branch)?.defaultBranch;
    if (own) return own;
    for (const chat of this.chats.values()) if (chat.defaultBranch) return chat.defaultBranch;
    return null;
  }

  /** The folder kept for running commands about a branch that isn't open anywhere. */
  ownRunFolder(branch) {
    return path.join(this.dataDir, 'worktrees', `run-${branchSlug(branch)}`);
  }

  /**
   * Where the chat's commands run: the main line's chat in the project's own folder; another branch in the folder
   * where it is open (for example where Claude's paused work is), else in a copy of it kept for this, brought up to
   * date with the branch before each command.
   */
  /** How the project's code runs (see the `projectEnv` option), or null when unknown or it can't be read. */
  projectEnv() {
    try {
      return this.projectEnvOpt() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The extra environment for something the chat runs in `folder` (Claude, or a command the person approved), the
   * same as a task's (see envProcess in projectEnv.js): a conda environment's or venv's programs first on PATH, or no
   * environment left active from where Branch Space was started for uv, pixi and poetry. `depRoots`: the copies of
   * other projects' chosen branches (see runDeps.js), put on PYTHONPATH after this project's own code; `depEnv`: what
   * else points the command at them (NODE_OPTIONS, GOFLAGS, CARGO_HOME…, see withDepEnv in runDepAdapters.js).
   */
  envFor(folder, depRoots = [], { vars = null, claude = false, depEnv = null } = {}) {
    const own = !!folder && !!this.repo?.path && path.resolve(folder) === path.resolve(this.repo.path);
    const base = withoutInternalEnv();
    const env = envProcess(this.projectEnv(), base, { ownFolder: own });
    // In a branch's copy, a project installed editable from the project folder loads the copy's code (see ownImports.js).
    const roots = [...(own ? [] : this.importsFor(folder).roots), ...(depRoots ?? [])];
    // Then the person's own variables (see projectVars.js; `vars`: as found for this job, else the project's), which win,
    // except over what points the command at the other projects' chosen branches (flags in NODE_OPTIONS or GOFLAGS go
    // after the person's own there).
    return withDepEnv(withVars(roots.length ? { ...env, ...importEnv(roots, base) } : env, vars ?? this.varsOf(), { base, claude }), depEnv, base);
  }

  /**
   * The person's own environment variables for a command (see the `projectVars` option), with `jobVars` (that job's
   * own) on top: [{ name, value, secret, from }]. [] when they can't be read.
   */
  varsOf(jobVars = []) {
    try {
      return this.projectVarsOpt(jobVars) ?? [];
    } catch {
      return [];
    }
  }

  /**
   * The variables the person set for one job, from the page (`raw`, see cleanVars in projectVars.js); a secret not
   * shown again there (`keep`) takes its value from `old` (the job's earlier run's). Null when there are none.
   */
  jobVarsFrom(raw, old = []) {
    const list = cleanVars(raw, old);
    return list.length ? list : null;
  }

  /**
   * What a command on branch `on` would run with from the other projects it depends on (see RunDeps.view), for its
   * card before it runs; `override`: the choices made for this command only; `command`: its text (a bundler in it,
   * say, may not use a chosen branch). [] when there are none.
   */
  async depsView(on, override = null, { command = null } = {}) {
    if (!this.runDeps || !on) return [];
    try {
      // (Where it will run: whose files say which other projects it uses.)
      const folder = await this.plannedRunFolder(on).catch(() => null);
      return await this.runDeps.view(on, override, { folder, command });
    } catch {
      return [];
    }
  }

  /**
   * Get the other projects a command on branch `on` depends on ready (see RunDeps.prepare): { env: its whole extra
   * environment for `folder`, used: what it runs with, warning }. Throws in plain words (a chosen branch is gone).
   */
  async depsFor(on, folder, override = null, jobVars = null, { command = null } = {}) {
    // (With the person's variables: what it ran with, for its card, and the secret values to hide in its output.)
    const vars = this.varsOf(jobVars ?? []);
    const ran = { ranWith: ranWith(this.projectEnv(), vars), secrets: secretValues(vars), prepare: this.copyPrep(on, folder) };
    if (!this.runDeps || !on) return { env: this.envFor(folder, [], { vars }), used: [], warning: null, paths: null, ...ran };
    const prepared = await this.runDeps.prepare(on, override, { folder, command });
    // (Relative path dependencies pointed elsewhere for it, see pathDeps.js: said first in its output.)
    const said = pathsLines(prepared.paths);
    // (Then this copy's own packages and the copies of the other projects' chosen branches, each from its lock file.)
    const envPrep = ran.prepare;
    const depsInstall = copiesInstallPrep(prepared.used);
    const prepare = said.length || depsInstall ? async (write, env, used) => {
      for (const line of said) write(`${line}\n`);
      const extra = envPrep ? await envPrep(write, env, used) : null;
      if (depsInstall) await depsInstall(write, extra ? { ...env, ...extra } : env).catch(() => null);
      return extra;
    } : envPrep;
    return { env: this.envFor(folder, prepared.roots, { vars, depEnv: prepared.env }), used: prepared.used, warning: prepared.warning, paths: prepared.paths ?? null, ...ran, prepare };
  }

  /**
   * What is got ready in `folder` before a command on branch `on` starts there, in its output: the branch's own overlay
   * environment (see branchEnvPrep), then, in a branch's copy of a Node project, its packages installed from its lock
   * file when it has none or the lock file changed (see nodeInstall.js). In the project's own folder, where nothing is
   * installed, a line saying which of its dependencies aren't installed and how to install them (see missingDeps.js).
   * Null when there is nothing to do.
   */
  copyPrep(on, folder) {
    const envPrep = this.branchEnvPrep(on, folder);
    const nodePrep = nodeInstallPrep(folder, this.repo?.path) ?? missingDepsPrep(folder, this.repo?.path, { setting: () => this.projectEnv() });
    if (!nodePrep) return envPrep;
    return async (write, env, used) => {
      const extra = envPrep ? await envPrep(write, env, used).catch(() => null) : null;
      await nodePrep(write, extra ? { ...env, ...extra } : env).catch(() => null);
      return extra;
    };
  }

  /**
   * For a command on branch `on` in `folder`: what gets the branch's own overlay environment ready as the job starts
   * (see BranchEnvs.ensure: built or brought up to date when its dependency list changed, saying so in the job's
   * output), giving what changes in the job's environment to use it; null on the main line, in the project's own
   * folder, or without the `branchEnvs` option. If it can't be got ready, the job runs with the person's environment.
   */
  branchEnvPrep(on, folder) {
    const envs = this.branchEnvs;
    if (!envs || !on || !folder) return null;
    if (this.repo?.path && path.resolve(folder) === path.resolve(this.repo.path)) return null;
    const main = this.defaultBranchOf(on);
    if (main && on === main) return null;
    return async (write, env, used = () => {}) => {
      const line = (text) => write(`${text}\n`);
      const got = await envs.ensure(on, { say: line, output: write });
      if (!got?.overlay) return null;
      line(`Branch Space: using this branch's own environment, with ${packageWords(got.packages)}.`);
      used(got.packages);
      return withOverlay(env, got.overlay);
    };
  }

  /**
   * The person picked which branch of another project (`depPath`) the command `id` in `branch`'s chat runs against:
   * `use` (a branch, or null: its own folder as it is), for this command only, or with `remember` as the new choice
   * for every command on the branch it runs on (the other waiting cards for that branch show it at once).
   */
  async chooseRunDep(branch, id, { depPath, use = null, remember = false } = {}) {
    if (!this.runDeps) throw new Error('This project\'s commands don\'t use other projects');
    const m = this.runs(branch).find((r) => r.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (m.status !== 'asking') throw new Error('That command was already dealt with');
    const on = this.runBranchOf(branch, m);
    const p = path.resolve(String(depPath ?? ''));
    const known = this.runDeps.candidates().find((c) => path.resolve(c.path) === p);
    if (!known) throw new Error('That project isn\'t one this project\'s commands can use');
    if (this.runDeps.isIgnored?.(p)) throw new Error(`This project ignores ${known.name || path.basename(p)}: stop ignoring it first (in the branch panel)`);
    const want = use ? String(use) : null;
    if (want && !(await this.runDeps.tip(p, want))) throw new Error(`${known.name || path.basename(p)} has no branch called '${want}'`);
    // (A project whose branches can't be used for commands where this one runs takes only its own folder: see RunDeps.view.)
    const fixed = want ? (await this.depsView(on, { ...(m.depChoice ?? {}), [p]: want }, { command: m.command })).find((d) => d.path === p)?.fixed : null;
    if (fixed) throw new Error(fixed);
    if (remember) {
      this.runDeps.set(on, p, want);
      const rest = { ...(m.depChoice ?? {}) };
      delete rest[p];
      this.patchRun(branch, id, { depChoice: Object.keys(rest).length ? rest : undefined }, { quiet: true });
      await this.refreshDeps(on);
    } else {
      const choice = { ...(m.depChoice ?? {}), [p]: want };
      this.patchRun(branch, id, { depChoice: choice, deps: await this.depsView(on, choice, { command: m.command }) });
    }
    this.save();
    return this.viewOf(branch);
  }

  /**
   * Which other projects count changed for every branch (one is ignored now, or not any more, see RunDeps.ignore): the
   * cards still waiting to run show what they run with again. `ignored`: the folder of a project now ignored, whose
   * choices made for one command only are dropped from every card and queued job.
   */
  async refreshAllDeps({ ignored = null } = {}) {
    for (const [b, chat] of this.chats) {
      let changed = false;
      for (const m of chat.messages) {
        if (m.role !== 'run') continue;
        const choice = ignored ? withoutDep(m.depChoice, ignored) : m.depChoice;
        const asking = m.status === 'asking';
        if (choice === m.depChoice && !asking) continue;
        this.patchRun(b, m.id, { depChoice: choice, ...(asking ? { deps: await this.depsView(this.runBranchOf(b, m), choice, { command: m.command }) } : {}) }, { quiet: true });
        changed = true;
      }
      if (changed) this.emit('chat', b, this.viewOf(b));
    }
    if (ignored) this.jobs?.dropDepChoice?.(ignored);
    this.save();
  }

  /** The choices for branch `on`'s commands changed: every card still waiting to run there shows them again. */
  async refreshDeps(on) {
    for (const [b, chat] of this.chats) {
      let changed = false;
      for (const m of chat.messages) {
        if (m.role !== 'run' || m.status !== 'asking' || this.runBranchOf(b, m) !== on) continue;
        this.patchRun(b, m.id, { deps: await this.depsView(on, m.depChoice, { command: m.command }) }, { quiet: true });
        changed = true;
      }
      if (changed) this.emit('chat', b, this.viewOf(b));
    }
  }

  /**
   * Whether Python commands run in `folder` (a branch's copy) would load the project's package from the person's own
   * project folder, and the copy's folders that fix it (see ownImports.js): { roots, warning, names }.
   */
  importsFor(folder) {
    if (!folder || !this.repo?.path) return { roots: [], warning: null, names: [] };
    return ownImports({ env: this.projectEnv(), projectPath: this.repo.path, folder });
  }

  /**
   * The relative path dependencies of commands run in `folder` (a branch's copy) that Branch Space points where they
   * lead from the project folder (see pathDeps.js), as planned before one runs: { fixes } or null.
   */
  pathDepsFor(folder) {
    // (Not those that can't be pointed: its card's warning says so, see ownImports.js.)
    const unfixable = pythonUnfixable(this.projectEnv());
    const fixes = (folder && this.runDeps?.pathFixes ? this.runDeps.pathFixes(folder) : []).filter((f) => f.eco !== 'python' || !unfixable);
    return fixes.length ? { fixes } : null;
  }

  /**
   * The absolute paths in the variables a command in `folder` gets (the project's, with `jobVars` on top) and in its
   * text (`command`) that point into the project folder or another branch's copy instead of `folder` (see mainPaths.js).
   */
  pathsFor(folder, { command = null, jobVars = null } = {}) {
    if (!folder || !this.repo?.path) return [];
    return mainPaths({ command, vars: this.varsOf(jobVars ?? []), folder, projectPath: this.repo.path, dataDir: this.dataDir, envPrefixes: envPrefixes(this.projectEnv(), this.repo.path, { folder }) });
  }

  /**
   * The warning for a command's card when it may use other code than the branch's, or null: the project can't be made
   * to load the branch's own code (see importsFor), and/or the command or its variables name the project folder or
   * another branch's copy by an absolute path (see pathsFor). Both are shown when both apply.
   */
  codeWarningFor(folder, { command = null, jobVars = null } = {}) {
    const imports = this.importsFor(folder);
    const warnings = [imports.warning, imports.sources, mainPathsWarning(this.pathsFor(folder, { command, jobVars }))].filter(Boolean);
    return warnings.length ? warnings.join(' ') : null;
  }

  async runFolder(branch) {
    // (Also for a branch without a chat of its own, a command from another chat runs on: see folderOfRun.)
    const defaultBranch = this.defaultBranchOf(branch);
    if (this.runFolderOpt) return this.runFolderOpt(branch, defaultBranch);
    if (defaultBranch && branch === defaultBranch) return this.repo.path;
    const open = (await this.repo.worktrees().catch(() => [])).find((w) => w.branch === branch && fs.existsSync(w.path));
    if (open) return open.path;
    const folder = this.ownRunFolder(branch);
    // While a command (the person's own, or one of Claude's) still runs in the copy, it isn't made afresh under it,
    // even when the branch has moved on: the command goes on there, and the next one runs there as it is.
    if (this.folderInUse(folder) && fs.existsSync(folder)) return folder;
    const sha = await this.repo.resolve(branch);
    let head = null;
    try {
      head = (await git(['rev-parse', 'HEAD'], { cwd: folder })).stdout.trim();
    } catch {
      /* not there yet */
    }
    if (head !== sha) {
      // The copy is made afresh: what earlier commands wrote there that git doesn't keep is moved out first.
      // (Its installed Node packages wait aside and come back, so they are only installed again when the lock file
      // changed: see nodeInstall.js.)
      if (head) {
        try {
          parkNodeModules(folder);
        } catch {
          /* installed again */
        }
        await this.keepRunOutputs(branch);
      }
      await this.checkout(folder, sha);
      unparkNodeModules(folder);
    }
    // The files and folders git doesn't keep that the person chose to bring along (.env, data/, …), so scripts work
    // here as in the project folder; what is there already is never overwritten (see bringAlong.js).
    // (Without the folder uv, pixi or poetry builds its own environment in, nor node_modules where the copy installs its
    // own, as for tasks: see withoutEnvFolder and withoutNodeModules.)
    const items = withoutNodeModules(withoutEnvFolder(readBringAlong(this.dataDir), this.projectEnv()), this.repo.path);
    await bringAlong({ projectPath: this.repo.path, folder, items }).catch(() => null);
    return folder;
  }

  /**
   * Which folder the chat's commands would run in, like runFolder but without making or updating the branch's copy
   * (for saying where a command will run before it does).
   */
  async plannedRunFolder(branch) {
    const defaultBranch = this.defaultBranchOf(branch);
    if (this.runFolderOpt) return this.runFolderOpt(branch, defaultBranch);
    if (defaultBranch && branch === defaultBranch) return this.repo.path;
    const open = (await this.repo.worktrees().catch(() => [])).find((w) => w.branch === branch && fs.existsSync(w.path));
    return open ? open.path : this.ownRunFolder(branch);
  }

  /**
   * Where a command in the chat runs, for its card: 'project' in the person's own project folder (always for the main
   * line, and for another branch while that folder has it open), else 'copy' (the branch's own copy).
   */
  runWhereOf(folder) {
    if (!folder) return null;
    return realPath(folder) === realPath(this.repo.path) ? 'project' : 'copy';
  }

  /**
   * Move what the chat's commands left in the branch's own run folder that git doesn't keep (a script's results,
   * say) into the branch's results folder, before that copy is replaced or removed (see outputs.js).
   */
  async keepRunOutputs(branch) {
    const folder = this.ownRunFolder(branch);
    if (!fs.existsSync(folder)) return null;
    return keepOutputs(folder, outputsDir(this.dataDir, branch)).catch(() => null);
  }

  /**
   * Whether `folder`, where `branch`'s chat commands run, is on another branch than the chat right now (see
   * folderMismatch), or null.
   */
  async folderMismatchFor(branch, folder) {
    try {
      return folderMismatch(await folderHead(folder), branch, await this.repo.resolve(branch));
    } catch {
      return null;
    }
  }

  runs(branch) {
    return (this.chats.get(branch)?.messages ?? []).filter((m) => m.role === 'run');
  }

  /** Change the command message `id` in `branch`'s chat; `quiet` leaves telling the page to later. */
  patchRun(branch, id, patch, { quiet = false } = {}) {
    const chat = this.chats.get(branch);
    if (!chat) return null;
    let found = null;
    chat.messages = chat.messages.map((m) => (m.role === 'run' && m.id === id ? (found = { ...m, ...patch }) : m));
    if (found && !quiet) this.emit('chat', branch, this.viewOf(branch));
    return found;
  }

  /**
   * A command message from a chat that was closed, as it is now: one whose job still runs stays running,
   * one that ended meanwhile says how (when the closed chat didn't hear it). One waiting for the person still waits
   * (`earlier`: asked in an earlier session), as does one approved that hadn't started (it waited for the command before
   * it): it is asked about again, so the person can still approve, edit or skip it, and Claude hears only then.
   */
  settledRun(m) {
    if (m.status === 'approved' && m.jobId) {
      const j = this.jobs.get(m.jobId);
      if (j) return { ...m, ...this.jobFields(j), reported: true };
    }
    if (m.status === 'asking' || m.status === 'approved') {
      const { auto, always, starting, ...rest } = m;
      return { ...rest, status: 'asking', earlier: true };
    }
    // (One waiting in the queue keeps its place there, as a running one goes on running.)
    if (m.status === 'queued') {
      const j = m.jobId ? this.jobs.get(m.jobId) : null;
      if (j?.status === 'queued') return m;
      return j ? { ...m, ...this.jobFields(j), reported: true } : { ...m, status: 'skipped', note: 'it left the queue', reported: false };
    }
    if (m.status !== 'running') return m;
    if (m.jobId) {
      const j = this.jobs.get(m.jobId);
      if (j?.status === 'running') return m;
      if (j) return { ...m, ...this.jobFields(j), reported: true };
    }
    return { ...m, status: 'stopped', stopping: false, note: 'the app stopped while it ran', endedAt: m.endedAt ?? Date.now(), reported: true };
  }

  /**
   * Commands still waiting for the person become skipped (the person wrote a new message instead, so the chat goes on
   * without them), marked `dropped` so the card offers "Run it after all" (see restoreRun); Claude is told they were
   * skipped, with `note`. Closing the chat doesn't: those wait there until it is reopened (see settledRun). A card
   * brought back whose skip Claude already heard (`skipTold`) isn't told as skipped again.
   */
  dropPendingRuns(branch, note = DROPPED_NOTE) {
    for (const m of this.runs(branch)) {
      if (m.status === 'asking') this.patchRun(branch, m.id, { status: 'skipped', dropped: true, checking: false, note, reported: !!m.skipTold }, { quiet: true });
    }
    // (Likewise a request to stop, close or take a job off the queue that the person didn't approve.)
    for (const m of this.jobActions(branch)) {
      if (m.status === 'asking') this.patchAction(branch, m.id, { status: 'skipped', dropped: true, note, reported: !!m.skipTold }, { quiet: true });
    }
  }

  /**
   * "Run it after all": a command dropped when the person wrote a new message instead (see dropPendingRuns) waits for
   * them again, with all its details (branch, variables, type, slot, name). It is looked at afresh (where its folder
   * stands, may it be always allowed) but never runs without the person approving it again, even if always allowed
   * meanwhile. Refused for any other card: one the person skipped, one skipped for another reason, or one that ran.
   * Claude already heard it was skipped (`skipTold`): it hears how it went once it has run, as for any other (see
   * jobAside), and isn't told it was skipped a second time. It keeps its place among the commands of its reply.
   */
  async restoreRun(branch, id) {
    const m = this.runs(branch).find((r) => r.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (m.status !== 'skipped' || !m.dropped) throw new Error('Only a command left when the chat went on can be run after all');
    this.patchRun(branch, id, { status: 'asking', dropped: undefined, note: undefined, checking: true, restored: true, skipTold: !!m.skipTold || !!m.reported, reported: false, auto: undefined, always: undefined, starting: undefined });
    this.save();
    await this.nextRun(branch);
    return this.viewOf(branch);
  }

  /**
   * Move the chat's commands along, in the order Claude asked for them: look at new ones (may they be always allowed?
   * are they?) and start each approved one whose earlier commands from the same reply have finished. Claude hears how
   * they went with the person's next message (see jobsNote), or by itself when they were quick (see replyByItself).
   */
  async nextRun(branch) {
    if (!this.chats.has(branch)) return;
    const pending = this.runs(branch).filter((m) => m.status === 'asking' || m.status === 'approved');
    // (Each branch the commands run on: its folder, or why it couldn't be opened. Most run on the chat's own branch;
    // one Claude marked with ```run branch="…"``` runs on that branch's code.)
    const places = new Map();
    const placeOf = (m) => places.get(this.runBranchOf(branch, m)) ?? null;
    if (pending.some((m) => m.checking)) {
      for (const m of pending.filter((p) => p.checking)) {
        const on = this.runBranchOf(branch, m);
        if (places.has(on)) continue;
        try {
          const folder = await this.folderOfRun(branch, m);
          // (When the folder is on another branch than it should be, even an always allowed command asks first.)
          // (A project installed editable from the project folder that the copy can't be made to load: the card warns.)
          places.set(on, { folder, mismatch: await this.folderMismatchFor(on, folder) });
        } catch (err) {
          places.set(on, { error: `Couldn't open the branch to run it: ${err.message}` });
        }
      }
      for (const m of pending) {
        const place = placeOf(m);
        if (place?.error) this.patchRun(branch, m.id, { status: 'failed', checking: false, error: place.error, endedAt: Date.now() }, { quiet: true });
      }
      for (const m of pending.filter((p) => p.checking && !placeOf(p)?.error)) {
        const { folder, mismatch } = placeOf(m);
        // (Or the command or its variables name the project folder by an absolute path: the card warns too.)
        const codeWarning = this.codeWarningFor(folder, { command: m.command, jobVars: m.jobVars });
        // (One on another branch than the chat's is asked about every time, so the person always sees where it runs.)
        const other = this.runBranchOf(branch, m) !== branch;
        const check = checkCommand(m.command, folder);
        // (Which branch of each other project it runs against, see runDeps.js: one with a warning there asks first too.)
        const deps = await this.depsView(this.runBranchOf(branch, m), m.depChoice, { command: m.command });
        // (So is one Claude set environment variables for: "always allow" is for the command alone, see ENV_WHY.)
        const own = !!m.envAsked;
        // (One brought back with "Run it after all" always asks: the person said they'd approve it again.)
        const auto = check.simple && !other && !own && !m.restored && this.allowed.has(m.command) && !mismatch && !deps.some((d) => d.warning);
        this.patchRun(branch, m.id, { checking: false, canAlways: check.simple && !other && !own, why: other ? OTHER_BRANCH_WHY : !check.simple ? check.why : own ? ENV_WHY : check.why, mismatch, codeWarning, deps, where: this.runWhereOf(folder), ...(auto && !m.queue ? { status: 'approved', auto: true } : {}) }, { quiet: true });
        // (Always allowed and marked for the queue by Claude: it goes in the queue without asking.)
        if (auto && m.queue) this.queueRun(branch, m.id, { auto: true });
      }
      this.emit('chat', branch, this.viewOf(branch));
      this.save();
    }
    // The first command of each reply that hasn't finished: started when approved (and not starting already). (Those
    // that went through the project's queue keep to it instead, and hold up no other command of their reply.)
    const firsts = new Map();
    for (const m of this.runs(branch)) {
      if (m.queuedAt) continue;
      const turn = m.turn ?? '';
      if (!firsts.has(turn) && ['asking', 'approved', 'running'].includes(m.status)) firsts.set(turn, m);
    }
    for (const m of firsts.values()) {
      if (m.status === 'approved' && !m.starting) await this.startRun(branch, m, placeOf(m)?.folder ?? null);
    }
  }

  /**
   * The person approved a command (`always`: and wants that exact command to run without asking from now on). A
   * command (```run) runs now ("Run now"), on its card. A job (```job) goes to a Console job of its own: with `queue`
   * ("Add to queue") it waits in the project's queue for its turn, in slot `slot` (the person's pick on the card, which
   * wins over Claude's suggestion; 'new' for "+ New slot": a new temporary slot, see personSlot and queueRun), else it
   * starts at once ("Start now").
   * (`inConsole`: true or false sends an older card's job to the Console or not; null leaves it. Plain commands never
   * go to the Console or the queue from here: once finished, "Keep as a job" makes one a job, see keepAsJob.)
   */
  async approveRun(branch, id, { always = false, queue = false, inConsole = null, slot = null, vars = null } = {}) {
    const m = this.runs(branch).find((r) => r.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (m.status !== 'asking') throw new Error('That command was already dealt with');
    if (m.checking) throw new Error('Still getting it ready, try again in a moment');
    // (Variables the person set on the card for this command only, see projectVars.js: checked before anything happens.)
    const jobVars = vars == null ? null : this.jobVarsFrom(vars, m.jobVars ?? []);
    if (m.job) inConsole = true;
    else if (!m.toConsole && !m.queue) {
      queue = false;
      inConsole = null;
    }
    // (A slot that is gone, or a new one when there can't be more, is refused before anything else happens.)
    if (queue) this.personSlot(slot);
    const on = this.runBranchOf(branch, m);
    // (It would run in the folder Claude is building in.)
    if (await this.liveWork(on)) throw new Error(busyBuildingWords(branch, on));
    // The folder may have moved to another branch since the card was shown: then the person is asked again.
    let folder = null;
    try {
      folder = await this.folderOfRun(branch, m);
    } catch {
      /* startRun says so */
    }
    const mismatch = folder ? await this.folderMismatchFor(on, folder) : null;
    if (!sameMismatch(mismatch, m.mismatch)) {
      this.patchRun(branch, id, { mismatch, ...(folder ? { where: this.runWhereOf(folder) } : {}) });
      this.save();
      if (mismatch) throw new Error('The project folder has just been moved to another branch. Read the warning on the card and choose again.');
    }
    // Which branch of each other project it runs against: as the card shows it, or the person is asked again.
    const deps = await this.depsView(on, m.depChoice, { command: m.command });
    if (!sameDeps(deps, m.deps ?? [])) {
      this.patchRun(branch, id, { deps });
      this.save();
      throw new Error('What this command would run with from the other projects has just changed. Check it on the card and choose again.');
    }
    // (A chosen branch that is gone, or that can't be used for a command here: see RunDeps.view.)
    const gone = deps.find((d) => d.missing || d.blocked);
    if (gone) throw new Error(gone.warning);
    // (Approved again meanwhile, say in another tab: it runs or is queued once.)
    if (this.runs(branch).find((r) => r.id === id)?.status !== 'asking') throw new Error('That command was already dealt with');
    if (always) {
      if (!m.canAlways) throw new Error(`This command can't be always allowed: ${m.why ?? 'it is asked about every time'}`);
      this.allowed.add(m.command);
    }
    if (inConsole != null && !!inConsole !== !!m.toConsole) this.patchRun(branch, id, { toConsole: !!inConsole }, { quiet: true });
    // (Kept on the card only until its job is made, which keeps them; the page never gets a secret's value, see viewOf.)
    if (vars != null) this.patchRun(branch, id, { jobVars: jobVars ?? undefined }, { quiet: true });
    if (queue) {
      this.queueRun(branch, id, { always: !!always }, slot);
      return this.viewOf(branch);
    }
    this.patchRun(branch, id, { status: 'approved', always: !!always });
    this.save();
    await this.nextRun(branch);
    return this.viewOf(branch);
  }

  /**
   * "Switch the folder to <branch> and run" on the card of command `id` (shown when the project folder, where it runs,
   * has another branch open than the chat): the project folder is moved to the chat's branch, where it stays
   * afterwards, and the command then runs there as with "Run now" (`inConsole`: see approveRun). The folder isn't
   * switched (and the command doesn't run; the card keeps "Run anyway" and "Cancel") while files there have unsaved
   * changes, something runs there, or the branch is open in another folder: the error says why in plain words (for
   * unsaved changes it also carries the files, see unsavedError in repo.js, so the card offers the window that resolves
   * them). `unsaved` ({ how: 'discard' | 'keep', stamp }, from that window): what to do with those edits first (see
   * Repo.moveHere); the card then notes where kept edits went.
   */
  async switchFolderAndRun(branch, id, { inConsole = null, unsaved = null, vars = null } = {}) {
    const m = this.runs(branch).find((r) => r.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (m.status !== 'asking') throw new Error('That command was already dealt with');
    if (m.checking) throw new Error('Still getting it ready, try again in a moment');
    const on = this.runBranchOf(branch, m);
    if (await this.liveWork(on)) throw new Error(busyBuildingWords(branch, on));
    let folder;
    try {
      folder = await this.folderOfRun(branch, m);
    } catch (err) {
      throw new Error(`Couldn't open the branch to run it: ${err.message}`);
    }
    const mismatch = await this.folderMismatchFor(on, folder);
    // (Already on the branch, say because the person moved it meanwhile: nothing to switch, it just runs.)
    if (mismatch) {
      if (!this.repo?.path || realPath(folder) !== realPath(this.repo.path)) {
        throw new Error('This command doesn\'t run in your project folder, so there is no folder to switch.');
      }
      const saved = await this.switchProjectFolder(on, folder, mismatch, { defaultBranch: this.defaultBranchOf(branch), unsaved });
      this.patchRun(branch, id, { mismatch: null, switched: { folderBranch: mismatch.folderBranch, sha: mismatch.sha, ...(saved ? { saved } : {}) }, where: this.runWhereOf(folder) }, { quiet: true });
      // (The chat's other cards waiting for the person no longer need to warn, when they run in that folder.)
      for (const r of this.runs(branch)) {
        if (r.id !== id && r.status === 'asking' && r.mismatch) this.patchRun(branch, r.id, { mismatch: await this.folderMismatchFor(this.runBranchOf(branch, r), folder) }, { quiet: true });
      }
      this.save();
    }
    return this.approveRun(branch, id, { inConsole, vars });
  }

  /**
   * Move the project folder (`folder`, on `mismatch.folderBranch`) to `branch`, or refuse in plain words (see
   * switchFolderAndRun): with unsaved changes (unless `unsaved` says what to do with them: the error then carries the
   * files, see unsavedError), while a job runs there, or while the branch is open in another folder. Returns the new
   * branch the edits were kept on, if any.
   */
  async switchProjectFolder(branch, folder, mismatch, { defaultBranch = null, unsaved = null } = {}) {
    const busy = this.jobs.runningJobsIn(folder);
    if (busy.length) throw new Error(busyFolderWords(busy));
    let here = null;
    let files = [];
    try {
      files = await this.repo.unsavedFiles();
      if (files.length) here = await this.repo.checkout(defaultBranch ?? undefined);
    } catch {
      /* moveHere checks again */
    }
    if (files.length && !unsaved) throw unsavedError(files, here, unsavedFolderWords(files.length, mismatch.folderBranch));
    const open = (await this.repo.worktrees().catch(() => [])).find((w) => w.branch === branch && realPath(w.path) !== realPath(folder));
    if (open) {
      const ours = !!this.dataDir && realPath(open.path).startsWith(realPath(this.dataDir) + path.sep);
      throw new Error(openElsewhereWords(branch, open.path, ours));
    }
    try {
      const { saved } = await this.repo.moveHere({ branch, defaultBranch: defaultBranch ?? this.defaultBranchOf(branch) ?? undefined, unsaved });
      return saved ?? null;
    } catch (err) {
      const wrapped = new Error(`Your project folder wasn't switched to ${branch}: ${err.message} You can still run the command anyway, or cancel it.`);
      if (err.unsaved) wrapped.unsaved = err.unsaved;
      throw wrapped;
    }
  }

  // ---- the project's queue: heavy commands run one at a time (see runQueue.js) --------------------------------

  /**
   * Put the command `id` of `branch`'s chat in the project's queue, in slot `slot` (the person's pick, see personSlot;
   * else Claude's suggestion or the default, see slotFor) (`extra`: more to note
   * on its card, such as how it was approved). It becomes a job that waits its turn (see ChatJobs.enqueue), shown on its card, or, for one Claude
   * asked to run in the Console, in a Console tab of its own at once. It doesn't hold up the other commands of its reply.
   */
  queueRun(branch, id, extra = {}, slot = null) {
    const m = this.runs(branch).find((r) => r.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    const chat = this.get(branch);
    const tab = m.toConsole ? this.console.newId() : null;
    // (The slot the person picked on the card, maybe a new one; else the one Claude suggested, if there is such a slot
    // now; else the default.)
    const into = this.personSlot(slot) ?? this.slotFor(m.slotAsked ?? null);
    const j = this.jobs.enqueue({ command: m.command, branch: this.runBranchOf(branch, m), chat: { id: chat.id, branch }, runId: m.id, name: m.console ?? null, type: m.consoleType ?? null, tab, depChoice: m.depChoice ?? null, jobVars: m.jobVars ?? null, slot: into });
    const moved = tab ? this.console.open({ id: tab, jobId: j.id, name: m.console ?? null, from: { chat: chat.id, branch }, byClaude: true }) : null;
    this.patchRun(branch, id, {
      ...extra, status: 'queued', checking: false, jobId: j.id, queuedAt: j.queuedAt, queueSlot: j.slot, jobVars: undefined,
      ...(j.name ? { jobName: j.name } : {}), ...(moved ? { movedTo: moved.id, tabN: moved.n } : {}),
    });
    this.save();
    this.kickQueue();
    return j;
  }

  /** Nothing more from the queue starts (the project is being closed); those waiting keep waiting for next time. */
  holdQueue() {
    this.queueHeld = true;
  }

  /**
   * Start the next job of each slot of the project's queue whose turn it is (nothing from that slot runs or is starting,
   * see queueStarts): the slots run side by side, and within one jobs run one at a time, in order. Nothing starts while
   * the project is being closed or the person paused the queue.
   */
  kickQueue() {
    if (this.queueHeld || this.queuePaused) return;
    for (const next of queueStarts(this.jobs.list(), this.queueStarting)) this.startQueued(next.id).catch(() => null);
  }

  /**
   * "Pause the queue" / "Resume the queue": while paused nothing new starts from the queue in any slot (jobs running go
   * on to the end; new ones still join their slot's line and wait; "Start now" still starts a single one at once). On
   * resuming, each free slot starts its first waiting job. Kept in the project's data folder, so it survives a restart.
   * Only the person does this, from the page: Claude has no way to. Returns whether it is paused.
   */
  setQueuePaused(paused) {
    this.queuePaused = saveQueuePaused(this.dataDir, paused === true);
    this.emit('queuePaused', this.queuePaused);
    this.kickQueue();
    return this.queuePaused;
  }

  /**
   * The slot a new job goes to: `asked` when it is a slot there is now (temporary ones too), 'new' for a new temporary
   * slot (see newSlot), else the default (see pickSlot).
   */
  slotFor(asked = null) {
    if (asked === 'new') return this.newSlot();
    return pickSlot(this.jobs.list(), this.slotCount, asked);
  }

  /** How many slots there are now: the setting's and the temporary ones above it (see slotLines in runQueue.js). */
  slotsNow() {
    return slotTotal(this.jobs.list(), this.slotCount);
  }

  /**
   * "+ New slot" on a job's card: the number of a new temporary slot, after the last one there is now (with 3 slots,
   * 4). It exists once a job is in it and goes away by itself once it is empty (see runQueue.js). Only the person adds
   * one: Claude's suggestions and requests only name slots there are. Refused when there are MAX_ALL_SLOTS already.
   */
  newSlot() {
    const n = newSlotNumber(this.jobs.list(), this.slotCount);
    if (!n) throw new Error(`There are ${MAX_ALL_SLOTS} slots already, the most there can be at once. Add it to one of them instead.`);
    return n;
  }

  /**
   * The slot the person picked for a job (`asked`: a slot number, or 'new' for a new temporary slot, see newSlot), or
   * null when they picked none. A slot that isn't there (any more: a temporary slot goes away once it empties) is refused
   * in plain words rather than the job quietly going elsewhere.
   */
  personSlot(asked) {
    if (asked == null || asked === '') return null;
    if (asked === 'new') return this.newSlot();
    const n = cleanSlot(asked);
    const now = this.slotsNow();
    if (n == null || n > now) throw new Error(`There is no slot ${asked} any more (a temporary slot goes away once it is empty). There ${now === 1 ? 'is 1 slot' : `are ${now} slots`} now: pick one of them, or a new slot.`);
    return n;
  }

  /**
   * Settings → the number of slots (lines of the queue that run side by side). Lowering it never moves a job: a slot
   * above the new number that still has jobs becomes a temporary slot (see runQueue.js), which goes away once it is
   * empty. Returns the number.
   */
  setSlotCount(n) {
    this.slotCount = saveSlotCount(this.dataDir, n);
    this.emit('jobSlots', this.slotCount);
    // (A card asking to move a job to a slot the project now has, or no longer has, says so.)
    this.actionTargetsChanged();
    this.kickQueue();
    return this.slotCount;
  }

  /**
   * "Move to another slot" on waiting job `id`: it goes to the end of slot `slot`'s line (so it waits for what runs and
   * waits there, and no longer for what was before it in its old slot), and starts at once when that slot is free.
   */
  moveToSlot(id, slot) {
    const j = this.jobs.get(id);
    if (!j) throw new Error('That job isn\'t there any more');
    if (j.status !== 'queued') throw new Error('That job isn\'t waiting in the queue any more');
    if (this.queueStarting.has(id)) throw new Error('It is starting already');
    const to = Math.trunc(Number(slot));
    // (Any slot there is now, temporary ones too; never a new one.)
    const now = this.slotsNow();
    if (!(to >= 1 && to <= now)) throw new Error(`There is no slot ${slot}: the project has ${now === 1 ? '1 slot' : `${now} slots`}`);
    if (to === slotOf(j)) throw new Error(`It is in slot ${to} already`);
    const last = queueOrder(this.jobs.list(), to).at(-1);
    const at = Math.max(Date.now(), (last?.queuedAt ?? 0) + 1);
    this.jobs.setSlot(id, to, at);
    const m = this.runs(j.chat?.branch ?? j.branch).find((r) => r.jobId === id && r.status === 'queued');
    if (m) Object.assign(m, { queuedAt: at, queueSlot: to });
    this.save();
    this.kickQueue();
    return this.jobs.get(id);
  }

  /**
   * Start the queued job `id` (its turn came, or "Start now"): in its branch's folder, on the version that has now,
   * as a command approved in the chat or run in the Console starts. One that can't start (Claude is building on that
   * branch right now, or its folder couldn't be opened) fails with a plain reason, and the queue goes on. Its card in
   * the chat then shows it running. Returns the job, or null when it didn't start.
   */
  async startQueued(id) {
    const j = this.jobs.get(id);
    if (!j || j.status !== 'queued' || this.queueStarting.has(id)) return null;
    this.queueStarting.add(id);
    try {
      const fail = (error) => {
        if (this.jobs.get(id)?.status === 'queued') this.jobs.unqueue(id, { error });
        return null;
      };
      const branch = j.branch;
      if (!branch) return fail('It doesn\'t say which branch to run on.');
      if (await this.liveWork(branch)) return fail(`Claude was working on ${branch} when its turn came, so it didn't run there. Run it again once Claude has finished.`);
      let folder;
      try {
        folder = await this.runFolder(branch);
      } catch (err) {
        return fail(`Couldn't open the branch to run it: ${err.message}`);
      }
      const mismatch = await this.folderMismatchFor(branch, folder);
      const version = await this.versionOf(folder);
      let deps;
      try {
        deps = await this.depsFor(branch, folder, j.depChoice ?? null, this.jobs.ownVars(id), { command: j.command });
      } catch (err) {
        return fail(err.message);
      }
      // (Taken out of the queue meanwhile.)
      if (this.jobs.get(id)?.status !== 'queued') return null;
      const where = this.runWhereOf(folder);
      const started = this.jobs.begin(id, { folder, env: { ...withoutInternalEnv(), ...deps.env }, where, mismatch, codeWarning: this.codeWarningFor(folder, { command: j.command, jobVars: this.jobs.ownVars(id) }), ...version, deps: deps.used, depWarning: deps.warning, paths: deps.paths, ranWith: deps.ranWith, secrets: deps.secrets, prepare: deps.prepare });
      this.runDeps?.noteRan(branch, deps.used);
      if (started.runId) this.queuedRunStarted(started);
      return started;
    } finally {
      this.queueStarting.delete(id);
      this.kickQueue();
    }
  }

  /** Queued job `j` has started: its card in the chat it was approved in (if still open) shows it running. */
  queuedRunStarted(j) {
    const branch = j.chat?.branch ?? j.branch;
    const chat = branch ? this.chats.get(branch) : null;
    const m = chat?.messages.find((x) => x.role === 'run' && x.id === j.runId);
    if (!m || (j.chat?.id && chat.id !== j.chat.id) || m.status !== 'queued') return;
    this.patchRun(branch, m.id, {
      status: 'running', starting: false, startedAt: j.startedAt, folder: j.folder, where: j.where, mismatch: j.mismatch, codeWarning: j.codeWarning ?? null, output: '', truncated: false, consoleType: j.type,
      deps: j.deps ?? [], depWarning: j.depWarning ?? null, ranWith: j.ranWith ?? null,
    });
    this.save();
  }

  /** The person pressed "Start now" on queued job `id`: it leaves the line and starts at once, holding nothing up. */
  async startNow(id) {
    const j = this.jobs.get(id);
    if (!j) throw new Error('That command isn\'t there any more');
    if (j.status !== 'queued') throw new Error('That command isn\'t waiting in the queue any more');
    if (this.queueStarting.has(id)) throw new Error('It is starting already');
    this.jobs.leaveQueue(id);
    const started = await this.startQueued(id);
    if (!started) throw new Error(this.jobs.get(id)?.error ?? 'It couldn\'t be started');
    return started;
  }

  /** The person took queued job `id` out of the queue: it won't run (its card or tab says so). */
  unqueue(id) {
    const j = this.jobs.get(id);
    if (!j) throw new Error('That command isn\'t there any more');
    if (j.status !== 'queued') throw new Error('That command isn\'t waiting in the queue any more');
    if (this.queueStarting.has(id)) throw new Error('It is starting already: stop it instead');
    return this.jobs.unqueue(id);
  }

  /** The person moved queued job `id` in the line ('up', 'down' or 'first'): the others keep their order. */
  moveInQueue(id, to) {
    const j = this.jobs.get(id);
    if (!j) throw new Error('That command isn\'t there any more');
    if (j.status !== 'queued') throw new Error('That command isn\'t waiting in the queue any more');
    for (const [jid, at] of queueMove(this.jobs.list(), id, to)) {
      this.jobs.setQueuedAt(jid, at);
      const m = this.runs(this.jobs.get(jid)?.chat?.branch ?? this.jobs.get(jid)?.branch).find((r) => r.jobId === jid && r.status === 'queued');
      if (m) m.queuedAt = at;
    }
    this.save();
    return this.jobs.get(id);
  }

  /** The job of the command `id` in `branch`'s chat, while it waits in the queue. */
  queuedJobOf(branch, id) {
    const m = this.runs(branch).find((r) => r.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (m.status !== 'queued' || !m.jobId) throw new Error('That command isn\'t waiting in the queue any more');
    return m.jobId;
  }

  /** "Start now" on the card of the command `id` in `branch`'s chat, waiting in the queue. */
  async startRunNow(branch, id) {
    await this.startNow(this.queuedJobOf(branch, id));
    return this.viewOf(branch);
  }

  /** "Remove from queue" on the card of the command `id` in `branch`'s chat. */
  unqueueRun(branch, id) {
    this.unqueue(this.queuedJobOf(branch, id));
    return this.viewOf(branch);
  }

  /**
   * What Claude is told about the project's queue with each message (see queueNote): what from it runs now and what
   * waits, in order.
   */
  /**
   * The one line Claude is told about the computer's memory, CPU and graphics card with each message (see
   * resourcesLine in resources.js), or '' when they can't be read.
   */
  async resourcesNote() {
    try {
      return resourcesLine(await this.resources());
    } catch {
      return '';
    }
  }

  queueNote() {
    return queueNote(this.jobs.list(), { tabN: (tab) => (tab ? this.console.get(tab)?.n ?? null : null), slots: this.slotCount, paused: this.queuePaused });
  }

  /**
   * The person changed a command Claude asked to run, before running it. The new command is looked at again (may it
   * be always allowed? where does the folder stand?) and still waits for the person; Claude later hears what it was
   * changed from (`suggested`: Claude's own, kept through several changes).
   */
  async editRun(branch, id, text, on = null) {
    const command = editedCommand(text);
    const find = () => this.runs(branch).find((r) => r.id === id);
    const m = find();
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (m.status !== 'asking') throw new Error('That command was already dealt with');
    if (m.checking) throw new Error('Still getting it ready, try again in a moment');
    // (`on`: the person picked another branch to run it on, or the chat's own again; null leaves it as it is.)
    const newOn = on == null || on === '' ? this.runBranchOf(branch, m) : String(on);
    const moved = newOn !== this.runBranchOf(branch, m);
    if (moved && newOn !== branch && this.repo?.branchExists && !(await this.repo.branchExists(newOn))) throw new Error(`there is no branch called '${newOn}'`);
    if (command === m.command && !moved) return this.viewOf(branch);
    const target = moved ? { ...m, runOn: newOn !== branch ? newOn : undefined } : m;
    let folder = null;
    try {
      folder = await this.folderOfRun(branch, target);
    } catch {
      /* startRun says so when it runs */
    }
    const runOn = this.runBranchOf(branch, target);
    const mismatch = folder ? await this.folderMismatchFor(runOn, folder) : moved ? null : m.mismatch ?? null;
    const check = runOn !== branch ? { simple: false, why: OTHER_BRANCH_WHY }
      : folder ? checkCommand(command, folder) : { simple: false, why: 'the folder it runs in couldn\'t be looked at' };
    // (It may have been approved or skipped meanwhile.)
    const now = find();
    if (!now || now.status !== 'asking') throw new Error('That command was already dealt with');
    const suggested = now.suggested ?? now.command;
    // (A command set up to run once this one has finished names it on its card.)
    for (const l of this.get(branch).messages.filter((x) => x.role === 'later' && x.afterRun === id)) this.patchLater(branch, l.id, { afterCommand: command }, { quiet: true });
    this.patchRun(branch, id, {
      command,
      suggested: command === suggested ? undefined : suggested,
      canAlways: check.simple,
      why: check.why,
      mismatch,
      consoleType: guessedType(command),
      ...(moved ? { runOn: newOn !== branch ? newOn : undefined, deps: await this.depsView(runOn, m.depChoice, { command: m.command }) } : {}),
      // (The new command may name the project folder by an absolute path, or no longer do so.)
      ...(folder ? { codeWarning: this.codeWarningFor(folder, { command, jobVars: m.jobVars }) ?? undefined } : moved ? { codeWarning: undefined } : {}),
      ...(folder ? { where: this.runWhereOf(folder) } : {}),
    });
    this.save();
    return this.viewOf(branch);
  }

  /** The person chose not to run a command. */
  async skipRun(branch, id) {
    const m = this.runs(branch).find((r) => r.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (m.status !== 'asking' && m.status !== 'approved') throw new Error('That command was already dealt with');
    // (One brought back after the chat went on, whose skip Claude heard already, isn't told as skipped again.)
    this.patchRun(branch, id, { status: 'skipped', checking: false, reported: !!m.skipTold });
    this.save();
    await this.nextRun(branch);
    return this.viewOf(branch);
  }

  /** The jobs of the commands `id` names in `branch`'s chat (a command or its job), else all running there. */
  jobsOf(branch, id = null) {
    const runs = this.runs(branch).filter((m) => m.status === 'running' && m.jobId);
    const picked = id ? runs.filter((m) => m.id === id || m.jobId === id) : runs;
    return picked.map((m) => m.jobId);
  }

  /**
   * Stop a command running from `branch`'s chat (`id`: the command or its job; all of them when left out) as
   * Ctrl+C would: it may take its time to finish up, and is shown as stopping until it ends. See forceStopRun.
   */
  stopRun(branch, id = null) {
    for (const j of this.jobsOf(branch, id)) this.jobs.stop(j);
  }

  /** End a command running from `branch`'s chat at once, for when it doesn't stop by itself after Stop. */
  forceStopRun(branch, id = null) {
    for (const j of this.jobsOf(branch, id)) this.jobs.force(j);
  }

  /** The person no longer wants `command` to run without asking. */
  forgetAllowed(command) {
    this.allowed.remove(command);
    for (const [branch, chat] of this.chats) {
      if (chat.messages.some((m) => m.role === 'run' && m.auto && sameCommand(m.command) === sameCommand(command))) this.emit('chat', branch, this.viewOf(branch));
    }
  }

  /**
   * The version of the code in `folder`: { sha: the commit it is at, dirty: whether files git keeps were changed there
   * and not committed yet }. Changes to files git doesn't keep (results, data) don't count. Unknown parts are null.
   */
  async versionOf(folder) {
    const here = await folderHead(folder);
    if (!here?.sha) return { sha: null, dirty: false };
    let dirty = false;
    try {
      const { stdout } = await git(['status', '--porcelain', '--untracked-files=no'], { cwd: folder });
      dirty = stdout.trim().length > 0;
    } catch {
      /* treat as clean */
    }
    return { sha: here.sha, dirty };
  }

  /**
   * Start an approved command as a job of its own (see chatJobs.js): the chat's card shows it, with its live output,
   * and the person can type to it there. One Claude asked to run straight in the Console (`toConsole`) gets a Console
   * tab of its own instead, and its card says so in one line.
   */
  async startRun(branch, m, folder = null) {
    this.patchRun(branch, m.id, { starting: true }, { quiet: true });
    // (On the branch Claude named on its block, if another than the chat's: its output still comes back to this chat.)
    const on = this.runBranchOf(branch, m);
    try {
      folder = folder ?? (await this.folderOfRun(branch, m));
    } catch (err) {
      this.patchRun(branch, m.id, { status: 'failed', starting: false, error: `Couldn't open the branch to run it: ${err.message}`, endedAt: Date.now() });
      this.save();
      return this.nextRun(branch);
    }
    const mismatch = await this.folderMismatchFor(on, folder);
    const version = await this.versionOf(folder);
    // The other projects it depends on, on the branches its card shows (see runDeps.js).
    let deps;
    try {
      deps = await this.depsFor(on, folder, m.depChoice ?? null, m.jobVars ?? null, { command: m.command });
    } catch (err) {
      this.patchRun(branch, m.id, { status: 'failed', starting: false, error: err.message, endedAt: Date.now() });
      this.save();
      return this.nextRun(branch);
    }
    const now = this.runs(branch).find((r) => r.id === m.id);
    if (!now || now.status !== 'approved') return;
    const where = this.runWhereOf(folder);
    const codeWarning = this.codeWarningFor(folder, { command: now.command, jobVars: now.jobVars });
    const chat = this.get(branch);
    const tab = now.toConsole ? this.console.newId() : null;
    // (Marked as running with its job at once: a job that can't start ends straight after, see jobEnded.)
    const j = this.jobs.start({
      command: now.command,
      folder,
      env: { ...withoutInternalEnv(), ...deps.env },
      deps: deps.used,
      depWarning: deps.warning,
      paths: deps.paths,
      jobVars: now.jobVars ?? null,
      ranWith: deps.ranWith,
      secrets: deps.secrets,
      prepare: deps.prepare,
      branch: on,
      chat: { id: chat.id, branch },
      runId: m.id,
      name: now.console ?? null,
      type: now.consoleType ?? null,
      where,
      mismatch,
      codeWarning,
      ...version,
      tab,
    });
    this.runDeps?.noteRan(on, deps.used);
    const moved = tab ? this.console.open({ id: tab, jobId: j.id, name: now.console ?? null, from: { chat: chat.id, branch }, byClaude: true }) : null;
    this.patchRun(branch, m.id, {
      status: 'running', starting: false, jobId: j.id, startedAt: j.startedAt, folder, where, mismatch, codeWarning, output: '', truncated: false, consoleType: j.type,
      deps: j.deps ?? [], depWarning: j.depWarning ?? null, ranWith: j.ranWith ?? null, jobVars: undefined,
      ...(j.name ? { jobName: j.name } : {}), ...(moved ? { movedTo: moved.id, tabN: moved.n } : {}),
    });
    this.save();
  }

  /**
   * "Move to Console" on the card of the command `id` in `branch`'s chat: its job gets a Console tab of its own (it
   * goes on running there, or shows how it ended), and the card becomes one line saying which tab. Returns the tab.
   * One still waiting in the project's queue keeps its place there (it stays the same queued job): it waits in its
   * tab instead of on the card, and starts from there when its turn comes.
   */
  moveToConsole(branch, id) {
    const m = this.runs(branch).find((r) => r.id === id) ?? (this.chats.get(branch)?.messages ?? []).find((x) => x.role === 'later' && x.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (!m.jobId || !this.jobs.get(m.jobId)) throw new Error('That command hasn\'t run as a job, so there is nothing to move');
    const chat = this.get(branch);
    const tab = this.console.open({ jobId: m.jobId, name: m.console ?? null, from: { chat: chat.id, branch } });
    const patch = { movedTo: tab.id, tabN: tab.n };
    if (m.role === 'run') this.patchRun(branch, id, patch);
    else this.patchLater(branch, id, patch);
    this.save();
    return tab;
  }

  /**
   * "Keep as a job" on the card of the finished command (or one set up to run later) `id` in `branch`'s chat: it becomes a job in the Console (a tab
   * of its own holding the run it made, kept and run again from there), and the card becomes one line naming that job.
   * Only once it has ended: a command runs to its end on its card. Returns the tab.
   */
  keepAsJob(branch, id) {
    const m = this.runs(branch).find((r) => r.id === id) ?? (this.chats.get(branch)?.messages ?? []).find((x) => x.role === 'later' && x.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (m.movedTo) throw new Error('That command is a job in the Console already');
    const j = m.jobId ? this.jobs.get(m.jobId) : null;
    if (!j) throw new Error('That command hasn\'t run, so there is nothing to keep');
    if (j.status === 'running' || j.status === 'queued') throw new Error('It is still running. Once it has finished, it can be kept as a job.');
    const tab = this.moveToConsole(branch, id);
    if (m.role === 'run') this.patchRun(branch, id, { kept: true });
    else this.patchLater(branch, id, { kept: true });
    this.save();
    return tab;
  }

  /**
   * Run `command` in the Console, in `branch`'s folder (the project's folder for the main line, `defaultBranch`), on
   * the version that folder has: as a new tab, or as the next run of tab `tab`. Started by the person (`source`
   * 'person': they typed or confirmed it, so it isn't asked about). With `queue` it waits in the project's queue
   * instead, in slot `slot` (the default one when not given, see slotFor), and starts by itself when its turn comes.
   * Returns { tab, job }.
   */
  async consoleRun({ command, branch, defaultBranch = null, tab = null, name = null, queue = false, depChoice = null, slot = null, jobVars = null }) {
    const text = editedCommand(command);
    if (!branch) throw new Error('Pick the branch to run it on');
    if (!(await this.repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    if (tab) this.console.mustGet(tab);
    // "Add to queue": it waits in the project's queue, in its tab, until its turn (where and on what it runs is found then).
    if (queue) {
      if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
      const tabId = tab ?? this.console.newId();
      const j = this.jobs.enqueue({ command: text, branch, tab: tabId, source: 'person', depChoice, jobVars, slot: this.slotFor(slot) });
      const t = tab ? this.console.addRun(tab, j.id) : this.console.open({ id: tabId, jobId: j.id, name });
      this.kickQueue();
      return { tab: t, job: this.jobs.get(j.id) ?? j };
    }
    // (It would run in the folder Claude is building in.)
    if (await this.liveWork(branch)) throw new Error(`Claude is working on ${branch} right now. Wait for it to finish, or pick another branch.`);
    if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
    let folder;
    try {
      folder = await this.runFolder(branch);
    } catch (err) {
      throw new Error(`Couldn't open the branch to run it: ${err.message}`);
    }
    const version = await this.versionOf(folder);
    const mismatch = await this.folderMismatchFor(branch, folder);
    // The other projects it depends on, on the branches the person picked (see runDeps.js).
    const deps = await this.depsFor(branch, folder, depChoice, jobVars, { command: text });
    this.runDeps?.noteRan(branch, deps.used);
    const tabId = tab ?? this.console.newId();
    const j = this.jobs.start({
      command: text,
      folder,
      env: { ...withoutInternalEnv(), ...deps.env },
      deps: deps.used,
      depWarning: deps.warning,
      paths: deps.paths,
      jobVars,
      ranWith: deps.ranWith,
      secrets: deps.secrets,
      prepare: deps.prepare,
      branch,
      where: this.runWhereOf(folder),
      mismatch,
      codeWarning: this.codeWarningFor(folder, { command: text, jobVars }),
      ...version,
      tab: tabId,
      source: 'person',
    });
    const t = tab ? this.console.addRun(tab, j.id) : this.console.open({ id: tabId, jobId: j.id, name });
    return { tab: t, job: this.jobs.get(j.id) ?? j };
  }

  /**
   * "+ Terminal" in the Console (on the branch picked in its small picker): the person's own shell (see terminal.js), in
   * `branch`'s folder (the project's folder for the main line, `defaultBranch`) with exactly the environment a job there
   * gets (the project's environment and variables, secret values hidden in its output), as a new tab. It never goes in
   * the queue: it starts at once, beside whatever runs. `shell`: which shell (see terminalShell; the person's by default).
   * Returns { tab, job }.
   */
  async openTerminal({ branch, defaultBranch = null, shell = null }) {
    if (!branch) throw new Error('Pick the branch to open the terminal on');
    if (!(await this.repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    if (!this.jobs.usesPty()) throw new Error(`A terminal can't open on this computer. ${ptyUnavailable() ?? ''}`.trim());
    // (It would run in the folder Claude is building in.)
    if (await this.liveWork(branch)) throw new Error(`Claude is working on ${branch} right now. Wait for it to finish, or pick another branch.`);
    if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
    let folder;
    try {
      folder = await this.runFolder(branch);
    } catch (err) {
      throw new Error(`Couldn't open the branch for a terminal: ${err.message}`);
    }
    const version = await this.versionOf(folder);
    const mismatch = await this.folderMismatchFor(branch, folder);
    const deps = await this.depsFor(branch, folder, null, null);
    this.runDeps?.noteRan(branch, deps.used);
    const tabId = this.console.newId();
    const j = this.jobs.start({
      command: '',
      terminal: shell ?? terminalShell(),
      folder,
      env: { ...withoutInternalEnv(), ...deps.env },
      deps: deps.used,
      depWarning: deps.warning,
      paths: deps.paths,
      ranWith: deps.ranWith,
      secrets: deps.secrets,
      prepare: deps.prepare,
      branch,
      where: this.runWhereOf(folder),
      mismatch,
      codeWarning: this.codeWarningFor(folder),
      ...version,
      tab: tabId,
      source: 'person',
    });
    const t = this.console.open({ id: tabId, jobId: j.id });
    return { tab: t, job: this.jobs.get(j.id) ?? j };
  }

  /**
   * "Re-run" on Console tab `tab`: its command again (or `command`, changed by the person), on the latest version of
   * `branch` (by default the branch of its latest run), as the tab's next run. Refused while its latest run still runs.
   * One whose latest run came through the queue goes back into the queue, in the slot it ran in (`queue` false runs it
   * straight away instead; `slot` picks another), so it again waits for what runs there before it. It uses the same
   * branches of other projects as the latest run did (see rerunChoice), also on another branch of this project, unless
   * the person picked others (`depChoice`, the whole choice for this run: `{}` for none). Refused, saying which, when a
   * branch it would use is gone from that project (see rerunPlan), so it never quietly runs against other code.
   */
  async rerun(tab, { branch = null, command = null, defaultBranch = null, queue = null, depChoice = null, slot = null, vars = undefined } = {}) {
    const t = this.console.mustGet(tab);
    const last = this.console.latest(tab);
    if (!last) throw new Error('That Console tab has nothing to run again');
    if (this.console.busy(t)) throw new Error('It is still running. Stop it first, or wait for it to finish.');
    if (last.terminal) throw new Error('A terminal can\'t be run again. Open a new one with “+ Terminal”.');
    // (A run that went through the queue goes back to the slot it ran in, unless the person said otherwise.)
    const fromQueue = !!last.queuedAt && last.status !== 'queued';
    const wait = queue ?? fromQueue;
    // The variables it was given for itself go with it again, unless the person changed them (`vars`, see jobVarsFrom).
    const before = this.jobs.ownVars(last.id);
    const jobVars = vars === undefined ? (before.length ? before : null) : this.jobVarsFrom(vars, before);
    // So do the branches of other projects it ran with, unless the person picked others; never one that is gone.
    const choice = this.rerunChoice(last, depChoice);
    const missing = await this.missingDeps(choice);
    if (missing.length) {
      const err = new Error(`${missing.map((d) => `${d.name} has no branch called ${d.use} any more`).join('; ')}, and the last run used ${missing.length > 1 ? 'them' : 'it'}. Pick which commit of ${missing.map((d) => d.name).join(' and ')} to use, then run it again.`);
      err.missing = missing;
      throw err;
    }
    return this.consoleRun({ command: command ?? last.command, branch: branch || last.branch, defaultBranch, tab, queue: wait, depChoice: choice, slot: slot ?? (fromQueue ? slotOf(last) : null), jobVars });
  }

  /**
   * The branches of other projects a run again of job `last` uses ({ [depPath]: depBranch | null }, or null): those its
   * run really used by choice (see ranChoice in runDeps.js; for a run that never started, the choice made for it), so a
   * choice made for that command only, or saved for a branch it no longer runs on (merged into main, say), is kept.
   * `override`, when given, is the person's new choice and replaces it (`{}`: none). Ignored projects drop out.
   */
  rerunChoice(last, override = null) {
    const kept = override ?? (last?.deps?.length ? ranChoice(last.deps) : last?.depChoice ?? null);
    if (!kept || !this.runDeps) return null;
    return this.runDeps.clean(kept);
  }

  /** The branches in `choice` that are gone from their project: [{ path, name, use }]. */
  async missingDeps(choice) {
    if (!choice || !this.runDeps) return [];
    const out = [];
    for (const [p, use] of Object.entries(choice)) {
      if (!use || (await this.runDeps.tip(p, use))) continue;
      const known = this.runDeps.candidates().find((c) => path.resolve(c.path) === path.resolve(p));
      out.push({ path: p, name: known?.name || path.basename(p), use });
    }
    return out;
  }

  /**
   * What "Run again" on Console tab `tab` would use from other projects, for its hover text and a warning before it
   * runs: { branch, choice, deps, missing }. `branch`: where it would run (its latest run's by default); `choice`: what
   * rerun would use (see rerunChoice; `depChoice`: the person's new pick, as rerun takes it); `deps`: each project as
   * RunDeps.view shows it (with `missing` and a warning for a gone branch); `missing`: the gone ones (see missingDeps).
   */
  async rerunPlan(tab, { branch = null, depChoice = null } = {}) {
    this.console.mustGet(tab);
    const last = this.console.latest(tab);
    if (!last || last.terminal) return { branch: branch || last?.branch || null, choice: null, deps: [], missing: [] };
    const on = branch || last.branch;
    const choice = this.rerunChoice(last, depChoice);
    const exists = on ? await this.repo.branchExists(on).catch(() => false) : false;
    const deps = exists ? await this.depsView(on, choice, { command: last.command }) : [];
    return { branch: on, choice, deps, missing: await this.missingDeps(choice) };
  }

  /**
   * The Console runs a message asks about (`ids`: job ids, see cleanRunAsks), gathered for their notes (see runAskNote):
   * [{ j: the job with its branch's commit now (`head`) and where its chat is (`fromChat`), tab, runN, runs, label,
   * text: the end of its output, file: its whole output }]. Refused, saying so, when one isn't there any more.
   */
  async runAsks(ids = []) {
    const out = [];
    for (const id of ids) {
      const j = this.jobs.get(id);
      if (!j) throw new Error('A run this message asks about was removed meanwhile. Take its chip off and send again.');
      const tab = j.tab ? this.console.get(j.tab) : null;
      const runs = tab?.runs?.length ? tab.runs : [id];
      const runN = Math.max(1, runs.indexOf(id) + 1);
      const head = j.branch ? await this.repo.resolve(j.branch).catch(() => null) : null;
      out.push({ j: { ...j, head, fromChat: this.runChatOf(j) }, tab, runN, runs: runs.length, label: runAskLabel({ j, tab, runN }), text: this.jobs.tailText(id), file: this.jobs.writeText(id) });
    }
    return out;
  }

  /**
   * The notes for the runs `asks` (see runAsks), for this turn: each says whether the code Claude reads is the code the
   * run used. `folder`, `prepared`: the folder Claude reads in and what prepareFolder did (the project folder may have
   * any branch checked out); `building`: it reads the builder's folder instead (the side chat while Claude builds).
   */
  async askedNotes(asks, { folder = null, prepared = null, branch = null, building = false } = {}) {
    let reads = { branch, building: true };
    if (!building) {
      const project = prepared?.kept === 'project';
      const here = project ? await folderHead(folder).catch(() => null) : null;
      reads = { branch: project ? here?.branch ?? null : branch, sha: prepared?.head ?? here?.sha ?? null, project };
    }
    return asks.map((a) => runAskNote({ ...a, reads })).join('\n\n');
  }

  /**
   * The Console's tabs as Claude is told them (see consoleNote): the open ones and the latest closed ones, each with its
   * runs (the latest run of an open tab with the end of its output), the file with each run's whole output, whether
   * Claude has heard how it ended, and each branch's commit now (to say whether a run was on its latest version).
   */
  async consoleTabsFor() {
    const tabs = this.console.list();
    if (!tabs.length) return [];
    const heads = new Map();
    const headOf = async (b) => {
      if (!b) return null;
      if (!heads.has(b)) heads.set(b, await this.repo.resolve(b).catch(() => null));
      return heads.get(b);
    };
    const out = [];
    const all = this.jobs.list();
    for (const t of tabs) {
      const runs = [];
      for (const [i, id] of t.runs.entries()) {
        const j = this.jobs.get(id);
        if (!j) continue;
        const latest = !t.closed && i === t.runs.length - 1;
        runs.push({
          ...j, text: latest ? this.jobs.tailText(id) : '', file: this.jobs.writeText(id), fresh: j.status !== 'running' && j.status !== 'queued' && !j.told && !t.closed,
          head: await headOf(j.branch), fromChat: this.runChatOf(j), place: queuePlace(all, id), slots: this.slotsNow(), paused: this.queuePaused,
        });
      }
      if (runs.length) out.push({ ...t, runs });
    }
    return out;
  }

  /** Where the chat a Console run (job `j`) came from is now: open, closed with "New chat", or removed (see runChatWhere). */
  runChatOf(j) {
    return runChatWhere(j, this.chats.values(), this.archive);
  }

  /** How a job ended, for its chat message (with the end of its output, as plain text: the job keeps all of it). */
  jobFields(j) {
    const output = this.jobs.tailText(j.id, KEPT_OUTPUT);
    return {
      status: j.status,
      stopping: false,
      starting: false,
      jobId: j.id,
      exitCode: j.exitCode ?? null,
      ...(j.error ? { error: j.error } : {}),
      ...(j.note ? { note: j.note } : {}),
      output: output.length > KEPT_OUTPUT ? output.slice(-KEPT_OUTPUT) : output,
      truncated: output.length > KEPT_OUTPUT || (j.size ?? 0) > KEPT_OUTPUT,
      pictures: j.pictures ?? [],
      otherFiles: j.otherFiles ?? [],
      otherFilesMore: j.otherFilesMore ?? 0,
      madeFilesStopped: j.madeFilesStopped ?? null,
      madeIn: j.madeIn ?? null,
      outsidePictures: j.outsidePictures ?? [],
      outsideMore: j.outsideMore ?? 0,
      startedAt: j.startedAt,
      endedAt: j.endedAt,
    };
  }

  /**
   * A job has ended (`j`). The card of the chat that started it, if still open, says how, and the next command from the
   * same reply may start; Claude hears of it with the person's next message (see jobsNote), or replies by itself when it
   * was quick (see replyByItself). A chat closed meanwhile only
   * notes it, so it shows when reopened. (A job the person started in the Console belongs to no chat.)
   */
  jobEnded(j) {
    if (!j.runId) return;
    const branch = j.chat?.branch ?? j.branch;
    const chat = branch ? this.chats.get(branch) : null;
    const m = chat?.messages.find((x) => x.role === 'run' && x.id === j.runId);
    if (m && (!j.chat?.id || chat.id === j.chat.id)) {
      this.patchRun(branch, m.id, { ...this.jobFields(j), reported: false });
      this.save();
      this.nextRun(branch).catch((err) => this.update(branch, { error: err.message }));
      this.noteQuickJob(branch, j);
      return;
    }
    const closed = this.archive.find((a) => a.id === j.chat?.id);
    if (!closed) return;
    closed.messages = closed.messages.map((x) => (x.role === 'run' && x.id === j.runId ? { ...x, ...this.jobFields(j), reported: true } : x));
    this.saveArchive();
  }

  // ---- Claude replying by itself after quick commands and finished files ---------------------------------------

  /**
   * Whether job `j`'s end may get Claude to reply by itself (see replyByItself): `m` is its card in `chat`, the open chat
   * about its branch. Only a command approved in that chat (also one moved to the Console since, not one the person
   * typed there), that ended by itself within quickJobMs of starting (not stopped), and that Claude hasn't heard about yet.
   * One Claude asked for in a reply it gave by itself that then ran without the person approving it ("Always allow")
   * never does: so replies by themselves can't go on without the person.
   */
  quickJob(j, m, chat) {
    if (!this.quickJobMs || !j || !m || !chat) return false;
    if (j.laterId || j.source === 'person' || j.runId !== m.id || j.chat?.id !== chat.id) return false;
    if (j.status === 'running' || j.status === 'queued' || j.status === 'stopped' || j.told || !j.startedAt) return false;
    if ((j.endedAt ?? 0) - (j.startedAt ?? 0) > this.quickJobMs) return false;
    return !(m.fromAutoReply && m.auto);
  }

  /**
   * Job `j` of the chat about `branch` has ended: when it was quick (see quickJob) and Claude isn't replying there right
   * now, Claude replies by itself in a moment (see replyByItself), together with others that end meanwhile. While
   * Claude replies (or the person's message is on its way) it is told with the next message instead.
   */
  noteQuickJob(branch, j) {
    const chat = this.chats.get(branch);
    const m = this.runs(branch).find((r) => r.id === j.runId);
    if (!this.quickJob(this.jobs.get(j.id) ?? j, m, chat)) return;
    if (this.isThinking(branch) || this.sending.has(branch)) return;
    const p = this.pendingFor(branch);
    if (!p.ids.size) p.since = Date.now();
    p.ids.add(j.id);
    this.gatherLater(branch, p);
  }

  /** What waits for Claude to reply by itself in the chat about `branch`, made when there is nothing yet. */
  pendingFor(branch) {
    const p = this.autoPending.get(branch) ?? { ids: new Set(), files: new Map(), access: new Set(), since: Date.now(), timer: null };
    this.autoPending.set(branch, p);
    return p;
  }

  /**
   * Run `n` of the files `id` has ended: Claude writes a short note about it by itself (see replyByItself) in the open chat
   * it was asked for in: the one with the card that started it, or, for a change the person asked for on the card, the
   * chat that card is in. A change they asked for in the Console belongs to no chat, as their own commands there do. Unlike
   * commands there is no time limit, and when Claude is replying there right now, the note comes after that reply.
   */
  noteFiles(id, n) {
    if (!this.quickJobMs || !this.made.news(id, n)) return;
    const d = this.made.get(id);
    const asked = this.made.firstTry(id, n)?.n;
    const chats = [...this.chats.values()];
    const chat = chats.find((c) => c.messages.some((m) => m.role === 'files' && m.made === id && m.run === asked))
      ?? (d.tab ? null : chats.find((c) => c.id === d.chat?.id));
    if (!chat) return;
    const p = this.pendingFor(chat.branch);
    p.files.set(`${id}:${n}`, { id, run: n, chat: chat.id });
    this.gatherLater(chat.branch, p);
  }

  /**
   * The files waiting in `p` that Claude still has to tell about in `chat`, as filesEndedText takes them: not those it heard
   * of meanwhile, nor those removed, gone on with in another run, or no longer to be seen from this chat.
   */
  filesReady(p, chat) {
    return [...p.files.values()].flatMap(({ id, run, chat: chatId }) => {
      const d = this.made.get(id);
      const r = this.made.news(id, run);
      if (!r || chatId !== chat?.id || (!d.tab && d.chat?.id !== chat.id) || d.runs.at(-1).n !== run) return [];
      return [{ n: d.n, name: d.name, run, status: r.status }];
    });
  }

  /**
   * The access cards (see ACCESS_ROLES) of `chat` that Claude asked for in the same reply as card `m`, `m` among them
   * (by the reply's `turn`; a card without one, made before cards had it, stands alone).
   */
  accessGroup(chat, m) {
    return m.turn ? chat.messages.filter((x) => ACCESS_ROLES.has(x.role) && x.turn === m.turn) : [m];
  }

  /**
   * Whether access card `m` of `chat` may get Claude to reply by itself (see noteAccessAnswered): the person pressed one
   * of its buttons, Claude hasn't been told the answer yet, the person hasn't written in the chat since the card appeared
   * (their message then tells it), and no other card of the same reply still waits for an answer.
   */
  accessWaiting(chat, m) {
    if (!chat || !m || !ACCESS_ROLES.has(m.role) || !m.answeredAt || m.reported) return false;
    const at = chat.messages.indexOf(m);
    if (at < 0 || chat.messages.slice(at + 1).some((x) => x.role === 'user')) return false;
    return !this.accessGroup(chat, m).some((x) => x.status === 'asking');
  }

  /**
   * The person answered access card `id` in the chat about `branch` (allowed or declined a folder Claude asked to read
   * or a site it asked to open):
   * once every card of that reply is answered, Claude replies by itself in a moment (see replyByItself), told what was
   * allowed, so it may use it now, and what wasn't, so it carries on without it. Not when the person has written since the
   * card appeared: their message is the one Claude answers. While Claude replies, it comes after that reply (as for files),
   * unless that reply told it already.
   */
  noteAccessAnswered(branch, id) {
    if (!this.quickJobMs) return;
    const chat = this.chats.get(branch);
    const m = chat?.messages.find((x) => ACCESS_ROLES.has(x.role) && x.id === id);
    if (!this.accessWaiting(chat, m)) return;
    const p = this.pendingFor(branch);
    for (const x of this.accessGroup(chat, m)) if (x.answeredAt) p.access.add(x.id);
    this.gatherLater(branch, p);
  }

  /** The answered access cards waiting in `p` that may still get Claude to reply by itself in `chat` (see accessWaiting). */
  accessReady(p, chat) {
    return (chat?.messages ?? []).filter((m) => p.access?.has(m.id) && this.accessWaiting(chat, m));
  }

  /** Nothing gets Claude to reply by itself any more, in any chat here (the project is being closed). */
  cancelAutoReplies() {
    for (const p of this.autoPending.values()) clearTimeout(p.timer);
    this.autoPending.clear();
  }

  /** Look again in gatherMs whether Claude should reply by itself in the chat about `branch` (`p`: what waits for it). */
  gatherLater(branch, p) {
    clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      p.timer = null;
      this.replyByItself(branch).catch((err) => {
        // (Nothing is tried again and again: the next message tells Claude.)
        clearTimeout(p.timer);
        if (this.autoPending.get(branch) === p) this.autoPending.delete(branch);
        if (this.chats.has(branch)) this.update(branch, { error: err.message });
      });
    }, this.gatherMs);
    p.timer.unref?.();
  }

  /**
   * No command waits for Claude to reply by itself in the chat about `branch` any more (it was told, or won't be now). Files
   * and answered access cards it hasn't heard about yet keep waiting, for after the reply going on.
   */
  dropAutoPending(branch) {
    const p = this.autoPending.get(branch);
    if (!p) return;
    clearTimeout(p.timer);
    p.ids.clear();
    const chat = this.chats.get(branch);
    if (this.filesReady(p, chat).length || this.accessReady(p, chat).length) this.gatherLater(branch, p);
    else this.autoPending.delete(branch);
  }

  /**
   * Claude replies by itself in the chat about `branch` because commands approved there finished quickly (see
   * noteQuickJob), files it had made are finished (see noteFiles) or the person answered the cards where it asked for
   * access (see noteAccessAnswered), so the person needn't ask how they went or write "go on": one reply for all that ended close together. While another
   * command of the same reply is about to start or still runs within the time, it waits for that (up to quickJobMs).
   * Not when Claude is replying already or the person's message is on its way: commands are then told with that one, and files
   * it doesn't tell yet get their note after it. While Claude builds the branch, the separate Claude of the side chat writes
   * the note about files. Claude is told the jobs and files as with any message (see jobsNote and madeNote) and its reply is marked as given by itself (`autoReply`).
   */
  async replyByItself(branch) {
    const p = this.autoPending.get(branch);
    if (!p) return null;
    const chat = this.chats.get(branch);
    if (!chat || this.isThinking(branch) || this.sending.has(branch)) return this.dropAutoPending(branch) ?? null;
    const runs = this.runs(branch);
    const ready = [...p.ids].filter((id) => this.quickJob(this.jobs.get(id), runs.find((r) => r.jobId === id), chat));
    const files = this.filesReady(p, chat);
    const access = this.accessReady(p, chat);
    if (!ready.length && !files.length && !access.length) return this.dropAutoPending(branch) ?? null;
    const turns = new Set(runs.filter((r) => ready.includes(r.jobId)).map((r) => r.turn ?? ''));
    const now = Date.now();
    const more = runs.some((r) => turns.has(r.turn ?? '') && (r.status === 'approved' || r.status === 'queued' || (r.status === 'running' && !(r.fromAutoReply && r.auto) && now - (r.startedAt ?? now) < this.quickJobMs)));
    if (more && now - p.since < this.quickJobMs) return this.gatherLater(branch, p) ?? null;
    // (The access cards are told in this reply: none sets off another one.)
    for (const m of access) p.access.delete(m.id);
    this.dropAutoPending(branch);
    const me = { auto: true, cancelled: false, ids: ready, files, access };
    this.sending.set(branch, me);
    try {
      // (While Claude builds the branch, the side chat's Claude replies: it reads folders and opens sites too.)
      const live = files.length || access.length ? await this.liveWork(branch) : null;
      if (live) return await this.sendDuringBuild(byItselfText(me), branch, { live, auto: me });
      return await this.turn(branch, { auto: me });
    } finally {
      if (this.sending.get(branch) === me) this.sending.delete(branch);
    }
  }

  /**
   * The jobs of the chat about `branch` still shown as cards there (not moved to the Console), oldest first, as jobsNote
   * takes them: with their output as of now (only the latest ones'), the file with all of it, whether Claude has heard
   * how they ended, and their branch's commit now.
   */
  async jobsFor(branch) {
    const list = this.jobs.forChat(this.chats.get(branch)?.id);
    const all = list.some((j) => j.status === 'queued') ? this.jobs.list() : [];
    const runs = this.runs(branch);
    // (The number each command goes by in the chat, "Command 2", see commandNumbers.)
    const numbers = commandNumbers(this.chats.get(branch)?.messages ?? []);
    // (Each job's branch's commit now: a job may have run on another branch than the chat's, see runBranchOf.)
    const heads = new Map();
    for (const b of new Set(list.map((j) => j.branch).filter(Boolean))) heads.set(b, await this.repo.resolve(b).catch(() => null));
    return list.map((j, i) => {
      const latest = i >= list.length - NOTE_JOBS;
      // (How its card came to run it: changed by the person, or always allowed.)
      const m = runs.find((r) => r.jobId === j.id);
      return {
        ...j, text: latest ? this.jobs.tailText(j.id) : '', file: this.jobs.writeText(j.id), fresh: j.status !== 'running' && j.status !== 'queued' && !j.told, place: queuePlace(all, j.id), slots: this.slotsNow(), paused: this.queuePaused,
        suggested: m?.suggested ?? null, auto: !!m?.auto, afterAll: !!m?.restored, ...(heads.has(j.branch) ? { head: heads.get(j.branch) } : {}),
        ...(numbers.has(j.runId ?? j.laterId) ? { n: numbers.get(j.runId ?? j.laterId) } : {}),
      };
    });
  }

  // ---- stopping, closing or taking a job off the queue when Claude asks (```job blocks, see chatJobActions.js) ----

  /** The requests to stop, close, take a job off the queue or move it to another slot in `branch`'s chat. */
  jobActions(branch) {
    return (this.chats.get(branch)?.messages ?? []).filter((m) => m.role === 'job-action');
  }

  /** Change the request `id` in `branch`'s chat; `quiet` leaves telling the page to later. */
  patchAction(branch, id, patch, { quiet = false } = {}) {
    const chat = this.chats.get(branch);
    if (!chat) return null;
    let found = null;
    chat.messages = chat.messages.map((m) => (m.role === 'job-action' && m.id === id ? (found = { ...m, ...patch }) : m));
    if (found && !quiet) this.emit('chat', branch, this.viewOf(branch));
    return found;
  }

  /** The Console's tabs as a ```job block's target is looked for among them: each with its newest run and whether it is busy. */
  actionTabs() {
    return this.console.list().map((t) => ({ ...t, latest: t.made ? null : this.console.latest(t.id), busy: this.console.isBusy?.(t.id) ?? false }));
  }

  /**
   * The chat message for a ```job block Claude wrote (`action`, `force`, `want`, see jobActionBlock): the job it names,
   * found among the chat's jobs Claude was told about ("Job 2"), the Console's tabs ("Tab 3") and the queue ("queue 1"),
   * or by name. It waits for the person's approval; a name that matches nothing or several jobs is never guessed: the
   * card says so ('unclear') and Claude hears it with the next message, so it can ask.
   */
  jobActionMessage(branch, { action, force = false, want, to = null, dir = null }) {
    const told = this.toldJobs.get(branch);
    // (Each with the number Claude was told it by, "Command 3", see commandNumbers: not its place among the jobs.)
    const numbers = commandNumbers(this.chats.get(branch)?.messages ?? []);
    const numbered = (j) => (numbers.has(j.runId ?? j.laterId) ? { ...j, n: numbers.get(j.runId ?? j.laterId) } : j);
    const jobs = (told ? told.map((id) => this.jobs.get(id)).filter(Boolean) : this.jobs.forChat(this.chats.get(branch)?.id)).map(numbered);
    const found = findTarget(want, { action, jobs, tabs: this.actionTabs(), queue: queueOrder(this.jobs.list()), slots: this.slotsNow() });
    const base = { role: 'job-action', id: newId(), action, ...(force ? { force: true } : {}), ...(action === 'move' ? { to } : {}), ...(action === 'reorder' ? { dir } : {}), want, branch, at: Date.now() };
    if (!found.target) return { ...base, status: 'unclear', why: found.why, ...(found.matches ? { matches: found.matches } : {}), reported: false };
    return { ...base, status: 'asking', target: found.target };
  }

  /** The job request `m` names, as it stands now (see describeTarget), or null when it is gone. */
  actionTarget(m) {
    const t = m.target;
    if (!t) return null;
    const tabs = this.actionTabs();
    const all = this.jobs.list();
    const place = (j) => (j ? queuePlace(all, j.id) ?? null : null);
    // (How many wait in the job's slot's line, for a request to move it down.)
    const line = (j) => (j && place(j) ? queueOrder(all, slotOf(j)).length : null);
    const slots = this.slotsNow();
    if (t.kind === 'tab') {
      const tab = tabs.find((x) => x.id === t.tabId);
      return tab ? describeTarget({ kind: 'tab', n: tab.n, job: tab.latest, tab, place: place(tab.latest), line: line(tab.latest), slots }) : null;
    }
    const job = t.jobId ? this.jobs.get(t.jobId) : null;
    if (!job) return null;
    return describeTarget({ kind: t.kind, n: t.n, job, tab: job.tab ? tabs.find((x) => x.id === job.tab) ?? null : null, place: place(job), line: line(job), slots });
  }

  /** Request `m`, still waiting for the person, with its job as it stands now and what stands in the way, if anything. */
  liveAction(m) {
    const now = this.actionTarget(m);
    return { ...m, target: now ?? m.target, gone: !now, problem: actionProblem(m.action, now, this.actionOptions(m)) };
  }

  /** What request `m` asks for besides its action and target (see actionProblem): a force stop, the slot to move to, where in its line. */
  actionOptions(m) {
    return { force: !!m.force, to: m.to ?? null, dir: m.dir ?? null, slots: this.slotsNow() };
  }

  /** A job or Console tab changed: the cards asking to stop, close or take one off the queue show it. */
  actionTargetsChanged() {
    for (const [branch, chat] of this.chats) {
      if (chat.messages.some((m) => m.role === 'job-action' && m.status === 'asking')) this.emit('chat', branch, this.viewOf(branch));
    }
  }

  /**
   * The person approved request `id` in `branch`'s chat: it is done now, as the buttons would do it. Stop is Ctrl+C
   * (ChatJobs.stop), unless Claude asked for a force stop (shown on the card); close and remove only take Console tabs
   * that have ended (remove keeps the files their runs made); unqueue takes a waiting command off the queue; move puts a
   * waiting one at the end of another slot's line, as "Move to another slot" does (see moveToSlot). Refused,
   * in plain words, when it can't be done now (the card stays, so it can be tried again once, say, the job has stopped).
   */
  approveJobAction(branch, id) {
    const m = this.jobActions(branch).find((x) => x.id === id);
    if (!m) throw new Error('That request isn\'t in the chat any more');
    if (m.status !== 'asking') throw new Error('That request was already dealt with');
    const t = this.actionTarget(m);
    const problem = actionProblem(m.action, t, this.actionOptions(m));
    if (problem) throw new Error(problem);
    if (m.action === 'stop') {
      if (m.force) this.jobs.force(t.jobId);
      else this.jobs.stop(t.jobId);
    } else if (m.action === 'close') {
      this.console.close(t.tabId);
    } else if (m.action === 'remove') {
      if (!t.closed) this.console.close(t.tabId);
      this.console.remove(t.tabId);
    } else if (m.action === 'unqueue') {
      this.unqueue(t.jobId);
    } else if (m.action === 'move') {
      this.moveToSlot(t.jobId, m.to);
    } else if (m.action === 'reorder') {
      if (this.queueStarting.has(t.jobId)) throw new Error('It is starting already');
      this.moveInQueue(t.jobId, m.dir);
    }
    this.patchAction(branch, id, { status: 'done', target: t, result: doneWords(m.action, t, this.actionOptions(m)), doneAt: Date.now(), reported: false });
    this.save();
    return this.viewOf(branch);
  }

  /** The person said no to request `id` in `branch`'s chat: nothing happens to the job, and Claude hears so. */
  skipJobAction(branch, id) {
    const m = this.jobActions(branch).find((x) => x.id === id);
    if (!m) throw new Error('That request isn\'t in the chat any more');
    if (m.status !== 'asking') throw new Error('That request was already dealt with');
    this.patchAction(branch, id, { status: 'skipped', reported: !!m.skipTold });
    this.save();
    return this.viewOf(branch);
  }

  /**
   * "Do it after all": request `id`, dropped when the person wrote a new message instead (see dropPendingRuns), waits for
   * them again, as restoreRun does for a command; nothing happens until they say yes. Refused for any other request.
   */
  restoreJobAction(branch, id) {
    const m = this.jobActions(branch).find((x) => x.id === id);
    if (!m) throw new Error('That request isn\'t in the chat any more');
    if (m.status !== 'skipped' || !m.dropped) throw new Error('Only a request left when the chat went on can be done after all');
    this.patchAction(branch, id, { status: 'asking', dropped: undefined, note: undefined, restored: true, skipTold: !!m.skipTold || !!m.reported, reported: false });
    this.save();
    return this.viewOf(branch);
  }

  // ---- commands set up to run by themselves later, once some work has finished (see chatLater.js) -----------

  /** Whether Claude's work on `branch` is still going on (running, or paused on a question). */
  async isWorking(branch) {
    try {
      const status = await this.workStatus(branch);
      return status === 'running' || status === 'question';
    } catch {
      return false;
    }
  }

  /**
   * The chat message for a command Claude set up to run later (`later`: { command, wait, onlyIfOk }). It waits for the
   * person's approval; one that can't wait for anything (nothing to wait for, or it didn't say what) can't be approved.
   * `newRuns`: the commands asked for in the same reply, the latest of which `wait: command` waits for.
   */
  async laterMessage(branch, { command, wait, onlyIfOk = false }, { newRuns = [] } = {}) {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const base = { role: 'later', id, command, wait, onlyIfOk: wait !== 'everything' && !!onlyIfOk, status: 'asking', output: '', branch, at: Date.now(), ...(guessedType(command) ? { consoleType: guessedType(command) } : {}) };
    // (The card says where it will run. The project's own folder may be on another branch than the chat: it says so too.)
    const planned = await this.plannedRunFolder(branch).catch(() => null);
    base.where = this.runWhereOf(planned);
    if (planned && fs.existsSync(planned)) {
      const mismatch = await this.folderMismatchFor(branch, planned);
      if (mismatch) base.mismatch = mismatch;
      const codeWarning = this.codeWarningFor(planned, { command });
      if (codeWarning) base.codeWarning = codeWarning;
    }
    const cannot = (error) => ({ ...base, status: 'failed', exitCode: null, error });
    if (!wait) return cannot('Claude didn\'t say what it should wait for, so it can\'t be set up. Ask Claude again.');
    if (wait === 'work' && !(await this.isWorking(branch))) {
      return cannot('Claude isn\'t working on this branch right now, so there is no work to wait for.');
    }
    if (wait === 'command' || wait === 'job') {
      // (`wait: command` waits for the latest command of the chat, `wait: job` for the latest job asked for in it.)
      const job = wait === 'job';
      const kind = (m) => !!m.job === job;
      const run = newRuns.filter(kind).at(-1) ?? this.runs(branch).filter((m) => kind(m) && ['asking', 'approved', 'queued', 'running'].includes(m.status)).at(-1);
      if (!run) return cannot(job ? 'No job from this chat is running or waiting, so there is nothing to wait for.' : 'No command is running or waiting in this chat, so there is nothing to wait for.');
      return { ...base, afterRun: run.id, afterCommand: run.command };
    }
    return base;
  }

  /** Change the queued command `id` in `branch`'s chat. */
  patchLater(branch, id, patch, { quiet = false } = {}) {
    const chat = this.chats.get(branch);
    if (!chat) return null;
    let found = null;
    chat.messages = chat.messages.map((m) => (m.role === 'later' && m.id === id ? (found = { ...m, ...patch }) : m));
    if (found && !quiet) this.emit('chat', branch, this.viewOf(branch));
    return found;
  }

  /** Take out of `branch`'s chat the queued commands that haven't finished, to carry them into the next chat. */
  takeLiveLaters(branch) {
    const chat = this.chats.get(branch);
    if (!chat) return [];
    const live = chat.messages.filter(laterLive);
    if (live.length) chat.messages = chat.messages.filter((m) => !laterLive(m));
    return live;
  }

  findLater(branch, id) {
    const m = (this.chats.get(branch)?.messages ?? []).find((x) => x.role === 'later' && x.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    return m;
  }

  /** The person approved a command set up to run later: from now on Branch Space runs it by itself when the time comes. */
  async approveLater(branch, id) {
    const m = this.findLater(branch, id);
    if (m.status !== 'asking') throw new Error('That command was already dealt with');
    this.patchLater(branch, id, { status: 'waiting', approvedAt: Date.now() });
    this.save();
    await this.checkLater();
    return this.viewOf(branch);
  }

  /**
   * The person changed a command Claude set up to run later, before approving it; it still waits for their approval,
   * and Claude hears what it was changed from (see changedNote).
   */
  editLater(branch, id, text) {
    const command = editedCommand(text);
    const m = this.findLater(branch, id);
    if (m.status !== 'asking') throw new Error('That command was already dealt with');
    if (command === m.command) return this.viewOf(branch);
    const suggested = m.suggested ?? m.command;
    this.patchLater(branch, id, { command, suggested: command === suggested ? undefined : suggested, consoleType: guessedType(command) });
    this.save();
    return this.viewOf(branch);
  }

  /** The person doesn't want a command set up to run later (any more), before it started. */
  cancelLater(branch, id) {
    const m = this.findLater(branch, id);
    if (m.status !== 'asking' && m.status !== 'waiting') throw new Error('That command was already dealt with');
    this.patchLater(branch, id, { status: 'cancelled', note: m.status === 'asking' ? 'you chose not to set it up' : 'you cancelled it' });
    this.save();
    return this.viewOf(branch);
  }

  /** Stop a queued command that is running (as a job), as Ctrl+C would; forceStopLater ends it at once. */
  stopLater(branch, id) {
    const m = this.findLaterOrNull(branch, id);
    if (m?.jobId && this.jobs.get(m.jobId)?.status === 'running') this.jobs.stop(m.jobId);
    return this.viewOf(branch);
  }

  forceStopLater(branch, id) {
    const m = this.findLaterOrNull(branch, id);
    if (m?.jobId && this.jobs.get(m.jobId)?.status === 'running') this.jobs.force(m.jobId);
    return this.viewOf(branch);
  }

  /**
   * Look at every approved command waiting to run later: start those whose work has finished, and cancel those
   * whose work was stopped instead (or didn't work out, when it should run only if it did). Called now and then, and
   * whenever some work changes (`now`: the time, for tests).
   */
  checkLater({ now = null } = {}) {
    // (One look at a time: asked again meanwhile, it looks once more when that one is done.)
    this.laterAgain = { now };
    if (!this.laterLook) {
      this.laterLook = (async () => {
        try {
          while (this.laterAgain) {
            const { now: at } = this.laterAgain;
            this.laterAgain = null;
            await this.checkLaterOnce(at ?? Date.now());
          }
        } finally {
          this.laterLook = null;
        }
      })();
    }
    return this.laterLook;
  }

  async checkLaterOnce(now) {
    let changed = false;
    for (const [branch, chat] of [...this.chats]) {
      for (const m of chat.messages.filter((x) => x.role === 'later' && x.status === 'waiting')) {
        let work = null;
        let busy = 0;
        try {
          if (m.wait === 'work') work = (await this.workStatus(branch)) ?? null;
          if (m.wait === 'everything') busy = Number(await this.busyEverywhere()) || 0;
        } catch {
          continue; // (try again next time)
        }
        if (!this.chats.has(branch)) break;
        const current = this.chats.get(branch).messages.find((x) => x.role === 'later' && x.id === m.id);
        if (current?.status !== 'waiting') continue;
        // (The command it waits for may have been in a chat closed since: its job still says how it went.)
        const run = m.wait === 'command' || m.wait === 'job' ? this.runs(branch).find((r) => r.id === m.afterRun) ?? this.jobs.byRun(m.afterRun) : null;
        const check = laterCheck(current, { work, run, busy, now, settle: this.settleMs });
        if (check.go) {
          // (Marked as running at once, so a second look doesn't start it twice.)
          this.patchLater(branch, m.id, { status: 'running', startedAt: Date.now(), output: '', truncated: false, idleSince: null });
          this.startLater(branch, m.id).catch((err) => {
            this.patchLater(branch, m.id, { status: 'failed', exitCode: null, error: err.message, endedAt: Date.now() });
            this.save();
          });
          changed = true;
        } else if (check.cancel) {
          this.patchLater(branch, m.id, { status: 'cancelled', note: check.cancel, endedAt: Date.now() });
          changed = true;
        } else if ((check.idleSince ?? null) !== (current.idleSince ?? null)) {
          this.patchLater(branch, m.id, { idleSince: check.idleSince }, { quiet: true });
        }
      }
    }
    if (changed) this.save();
  }

  /** Run a queued command whose time has come, in the chat's folder, as a job of its own (its card shows it). */
  async startLater(branch, id) {
    const m = this.findLater(branch, id);
    let folder;
    try {
      folder = await this.runFolder(branch);
    } catch (err) {
      this.patchLater(branch, id, { status: 'failed', exitCode: null, error: `Couldn't open the branch to run it: ${err.message}`, endedAt: Date.now() });
      this.save();
      return;
    }
    if (!this.chats.has(branch)) return;
    const where = this.runWhereOf(folder);
    const mismatch = await this.folderMismatchFor(branch, folder);
    const version = await this.versionOf(folder);
    const laterWarning = this.codeWarningFor(folder, { command: m.command });
    let deps;
    try {
      deps = await this.depsFor(branch, folder, null, null, { command: m.command });
    } catch (err) {
      this.patchLater(branch, id, { status: 'failed', exitCode: null, error: err.message, endedAt: Date.now() });
      this.save();
      return;
    }
    if (this.findLaterOrNull(branch, id)?.status !== 'running') return;
    this.runDeps?.noteRan(branch, deps.used);
    const j = this.jobs.start({
      command: m.command,
      folder,
      env: { ...withoutInternalEnv(), ...deps.env },
      deps: deps.used,
      depWarning: deps.warning,
      paths: deps.paths,
      branch,
      chat: { id: this.get(branch).id, branch },
      laterId: id,
      ranWith: deps.ranWith,
      secrets: deps.secrets,
      prepare: deps.prepare,
      where,
      mismatch,
      codeWarning: laterWarning,
      type: m.consoleType ?? null,
      ...version,
    });
    if (this.findLaterOrNull(branch, id)?.status === 'running' && j.status === 'running') {
      this.patchLater(branch, id, { folder, where, mismatch, codeWarning: laterWarning, jobId: j.id, startedAt: j.startedAt, deps: j.deps ?? [], depWarning: j.depWarning ?? null, ranWith: j.ranWith ?? null });
      this.save();
    }
  }

  findLaterOrNull(branch, id) {
    return (this.chats.get(branch)?.messages ?? []).find((x) => x.role === 'later' && x.id === id) ?? null;
  }

  /** A command set up to run later has ended (its job `j`): its card in the chat says how. */
  laterEnded(j) {
    const branch = j.chat?.branch ?? j.branch;
    if (!branch || !this.findLaterOrNull(branch, j.laterId)) return;
    this.patchLater(branch, j.laterId, this.jobFields(j));
    this.save();
    // (Something else may have waited for this one to finish.)
    this.checkLater().catch(() => {});
  }

  /**
   * The chat card for an issue Claude drafted (`project`: the other open project the person said it is for, by name).
   * The card names that project ({ id, name }), so the "New issue" window opens with it chosen; a name that isn't
   * open is kept as `wanted`, for the window to say so. Without a project, and with this one not on GitHub, no card.
   */
  projectIssueMessage(branch, { title, body, project = '' }, { github = null } = {}) {
    const wanted = String(project ?? '').trim();
    const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
    const base = { role: 'project-issue', title, body, branch, at: Date.now() };
    if (!wanted || (this.name && same(wanted, this.name))) {
      return github ? { ...base, text: `Drafted an issue for this project: "${title}"` } : null;
    }
    const to = this.openOthers().find((p) => same(p.name, wanted));
    if (!to) return { ...base, wanted, text: `Drafted an issue for ${wanted}: "${title}"` };
    return { ...base, project: { id: to.id, name: to.name }, text: `Drafted an issue for ${to.name}: "${title}"` };
  }

  /** The other open projects, [{ id, name }] (none if they can't be listed). */
  openOthers() {
    try {
      return (this.otherProjects() ?? []).filter((p) => p?.id && p?.name && p.name !== this.name);
    } catch {
      return [];
    }
  }

  /**
   * What Claude in the chat is told about the project's GitHub issues and PRs with a message (see GithubOverview.issueNote):
   * '' when that isn't set up or can't be found out, so the chat works as before.
   */
  async issueNote(text) {
    return (await this.issueTurn(text)).full;
  }

  /**
   * issueNote for one turn of the conversation (`told`: the keys of the open lists told earlier in it, see
   * chatIssueNote in github.js): { note: with lists told before left out, full: with every list, told: the keys now }.
   * An `issues` option that gives plain text is taken as both.
   */
  async issueTurn(text, told = null) {
    const none = { note: '', full: '', told: {} };
    if (!this.issuesOpt) return none;
    try {
      const got = await this.issuesOpt(String(text ?? ''), told);
      if (got && typeof got === 'object') return { note: String(got.note ?? ''), full: String(got.full ?? got.note ?? ''), told: got.told ?? {} };
      return { note: String(got ?? ''), full: String(got ?? ''), told: {} };
    } catch {
      return none;
    }
  }

  /**
   * Whether Claude in the chat may suggest a task's model right now, and from which: { planModels, buildDefault } (see
   * taskModelHowTo), or null when it may not (suggesting off in Settings, no task list, or it can't be read).
   */
  taskModels() {
    if (!this.addTask) return null;
    try {
      const m = this.taskModelsOpt() ?? null;
      return m && cleanPlanModels(m.planModels).suggest ? { planModels: cleanPlanModels(m.planModels), buildDefault: m.buildDefault ?? null } : null;
    } catch {
      return null;
    }
  }

  /** This project's task list as Claude in the chat is told about it (none when it can't be read or edited). */
  taskList() {
    if (!this.editTask && !this.removeTask) return [];
    try {
      return this.listTasks() ?? [];
    } catch {
      return [];
    }
  }

  /**
   * Change a task on this project's list as Claude was asked to (`id`: its number; a `title` or `prompt` left out
   * stays as it was); the chat message that says how it went.
   */
  async taskEditMessage(branch, { id, title = '', prompt = '', issues }) {
    const before = this.taskList().find((t) => t.id === String(id));
    const name = title || before?.title || `Task ${id}`;
    try {
      if (!before) throw new Error('There is no such task on the task list.');
      // (A new description alone would otherwise give the task a new title made from it. The linked issues stay as
      // they were unless the block had an "Issue:" line.)
      const task = await this.editTask(String(id), { ...(prompt ? { prompt } : {}), title: title || before.title, ...(issues ? { issues } : {}) });
      return { role: 'task', edited: true, taskId: task.id, title: task.title, prompt: task.prompt, ...linkedIssues(task), text: `Changed the task "${task.title}" on the task list`, branch, at: Date.now() };
    } catch (err) {
      return { role: 'task', edited: true, error: err.message, taskId: before?.id, title: name, prompt, text: `Could not change the task "${name}": ${err.message}`, branch, at: Date.now() };
    }
  }

  /**
   * The chat card for a task Claude asked to remove (`id`: its number, `why`: its reason, see taskRemoveBlock): the task's
   * number, title and the start of its description, and the reason. It waits for the person (see approveTaskRemove):
   * nothing is removed here. A task that is not waiting (or a draft) gets a card that says why it can't go.
   */
  taskRemoveMessage(branch, { id, why = '' }) {
    const task = this.taskList().find((t) => String(t.id) === String(id));
    const title = task?.title || `Task ${id}`;
    const base = { role: 'task-remove', id: newId(), taskId: String(id), title, prompt: clip(String(task?.prompt ?? '').trim(), 400), ...(why ? { why } : {}), branch, at: Date.now() };
    const refusal = removeRefusal(task);
    if (refusal) return { ...base, status: 'refused', reason: `${refusal[0].toUpperCase()}${refusal.slice(1)}.`, text: `Asked to remove task ${id} "${title}", which can't be removed: ${refusal}` };
    return { ...base, status: 'asking', text: `Asked to remove task ${id} "${title}"` };
  }

  /** The ```task-remove card `id` of `branch`'s chat, found by its id (or throws in plain words). */
  taskRemoveCard(branch, id) {
    const m = (this.chats.get(branch)?.messages ?? []).find((x) => x.role === 'task-remove' && x.id === id);
    if (!m) throw new Error('That card isn\'t in the chat any more');
    return m;
  }

  patchTaskRemove(branch, id, patch) {
    this.update(branch, { messages: this.get(branch).messages.map((m) => (m.role === 'task-remove' && m.id === id ? { ...m, ...patch } : m)) });
    this.save();
  }

  /**
   * The person pressed "Remove task" on card `id`: the one approval. The task is looked at again first: one that has been
   * started (or is gone) meanwhile is not removed, and the card says why. Returns the chat.
   */
  async approveTaskRemove(branch, id) {
    const m = this.taskRemoveCard(branch, id);
    if (m.status !== 'asking') throw new Error('That was already dealt with');
    if (!this.removeTask) throw new Error('Tasks can\'t be removed from here');
    try {
      const refusal = removeRefusal(this.taskList().find((t) => String(t.id) === m.taskId));
      if (refusal) throw new Error(`${refusal[0].toUpperCase()}${refusal.slice(1)}.`);
      const { undo } = await this.removeTask(m.taskId);
      this.patchTaskRemove(branch, id, { status: 'removed', undo, removedAt: Date.now() });
    } catch (err) {
      this.patchTaskRemove(branch, id, { status: 'refused', reason: err.message, text: `Asked to remove task ${m.taskId} "${m.title}", which could not be removed: ${err.message}` });
    }
    return this.viewOf(branch);
  }

  /** The person doesn't want card `id` to remove its task: nothing is removed. */
  declineTaskRemove(branch, id) {
    const m = this.taskRemoveCard(branch, id);
    if (m.status !== 'asking') throw new Error('That was already dealt with');
    this.patchTaskRemove(branch, id, { status: 'declined' });
    return this.viewOf(branch);
  }

  /** The person pressed Undo on card `id`: the removed task is put back as it was (same number, description, links). */
  async undoTaskRemove(branch, id) {
    const m = this.taskRemoveCard(branch, id);
    if (m.status !== 'removed' || !m.undo) throw new Error('There is nothing to undo here');
    if (!this.restoreTask) throw new Error('Tasks can\'t be put back from here');
    await this.restoreTask(m.undo);
    this.patchTaskRemove(branch, id, { status: 'restored', undo: undefined });
    return this.viewOf(branch);
  }

  /**
   * The chat card for a folder Claude asked to read (a ```read-folder block, see readFolderBlock): the folder's full
   * path (~ expanded, links followed) and Claude's reason. It is checked now as Settings checks a folder being added
   * (see readFolderAsk): one that can't be allowed (missing, not a folder, /, the home folder, a secret folder or
   * Branch Space's own) gets a card saying why, one chats may read already says so. Nothing is added here: the person
   * presses "Allow for this project" (see allowReadFolder).
   */
  readFolderMessage(branch, { folder: asked, why = '' }) {
    const ask = readFolderAsk(asked, readReadFolders(this.dataDir), this.readFolderChecks);
    const base = { role: 'read-folder', id: newId(), folder: ask.folder, ...(ask.folder !== asked ? { asked } : {}), ...(why ? { why } : {}), branch, at: Date.now() };
    if (ask.status === 'refused') return { ...base, status: 'refused', reason: ask.problem, text: `Asked to read the folder ${ask.folder}, which can't be allowed: ${ask.problem}` };
    if (ask.status === 'already') return { ...base, status: 'already', ...(ask.holder ? { holder: ask.holder } : {}), text: `Asked to read the folder ${ask.folder}, which this project's chats may read already` };
    return { ...base, status: 'asking', text: `Asked to read the folder ${ask.folder}` };
  }

  /** The ```read-folder card `id` of `branch`'s chat, found by its id (or throws in plain words). */
  readFolderCard(branch, id) {
    const m = (this.chats.get(branch)?.messages ?? []).find((x) => x.role === 'read-folder' && x.id === id);
    if (!m) throw new Error('That card isn\'t in the chat any more');
    return m;
  }

  patchReadFolder(branch, id, patch) {
    this.update(branch, { messages: this.get(branch).messages.map((m) => (m.role === 'read-folder' && m.id === id ? { ...m, ...patch } : m)) });
    this.save();
  }

  /**
   * The person pressed "Allow for this project" on card `id`: the folder is added to the project's list (Settings →
   * Project → Folders chat Claude may read), checked again first exactly as Settings checks one (changeReadFolders),
   * so a folder swapped for a link to somewhere refused meanwhile isn't added; the card then says why. Chats read it
   * from the next turn on (see the readFolders getter), which Claude may take by itself (see noteAccessAnswered).
   * Returns the chat.
   */
  allowReadFolder(branch, id) {
    const m = this.readFolderCard(branch, id);
    if (m.status !== 'asking') throw new Error('That was already dealt with');
    const list = readReadFolders(this.dataDir);
    const ask = readFolderAsk(m.folder, list, this.readFolderChecks);
    // (Pressed: Claude is told how it went, see folderAskNews, and may carry on by itself.)
    const answered = { answeredAt: Date.now(), reported: false };
    if (ask.status === 'already') {
      this.patchReadFolder(branch, id, { status: 'already', text: `Asked to read the folder ${m.folder}, which this project's chats may read already`, ...answered });
    } else {
      try {
        saveReadFolders(this.dataDir, changeReadFolders(list, { add: m.folder }, this.readFolderChecks));
        this.patchReadFolder(branch, id, { status: 'added', addedAt: Date.now(), ...answered });
      } catch (err) {
        this.patchReadFolder(branch, id, { status: 'refused', reason: err.message, text: `Asked to read the folder ${m.folder}, which could not be allowed: ${err.message}`, ...answered });
      }
    }
    this.noteAccessAnswered(branch, id);
    return this.viewOf(branch);
  }

  /**
   * The person pressed "Not now" on card `id`: nothing is added, and Claude is told, by itself once the other cards of
   * its reply are answered too (see noteAccessAnswered), or with the next message.
   */
  declineReadFolder(branch, id) {
    const m = this.readFolderCard(branch, id);
    if (m.status !== 'asking') throw new Error('That was already dealt with');
    this.patchReadFolder(branch, id, { status: 'declined', answeredAt: Date.now(), reported: false });
    this.noteAccessAnswered(branch, id);
    return this.viewOf(branch);
  }

  /**
   * The chat card for a site Claude asked to open (an ```open-site block, see openSiteBlock): the site as the list of
   * sites keeps it (a web address becomes its host) and Claude's reason. It is checked now against Settings → What chat
   * Claude may open (see siteAsk): one that can't be added (not a site, *, an IP address, a whole country's domain, a
   * full list) gets a card saying why, one chats may open already says so. Nothing is added here: the person presses
   * "Allow" (see allowOpenSite).
   */
  openSiteMessage(branch, { site: asked, why = '' }) {
    const ask = siteAsk(asked, this.webSites);
    const base = { role: 'open-site', id: newId(), site: ask.site, ...(ask.site !== asked ? { asked: clip(asked, 300) } : {}), ...(why ? { why } : {}), branch, at: Date.now() };
    if (ask.status === 'refused') return { ...base, status: 'refused', reason: ask.problem, text: `Asked to open the site ${ask.site}, which can't be allowed: ${ask.problem}` };
    if (ask.status === 'already') return { ...base, status: 'already', ...(ask.holder ? { holder: ask.holder } : {}), text: `Asked to open the site ${ask.site}, which chats may open already` };
    return { ...base, status: 'asking', text: `Asked to open the site ${ask.site}` };
  }

  /** The ```open-site card `id` of `branch`'s chat, found by its id (or throws in plain words). */
  openSiteCard(branch, id) {
    const m = (this.chats.get(branch)?.messages ?? []).find((x) => x.role === 'open-site' && x.id === id);
    if (!m) throw new Error('That card isn\'t in the chat any more');
    return m;
  }

  patchOpenSite(branch, id, patch) {
    this.update(branch, { messages: this.get(branch).messages.map((m) => (m.role === 'open-site' && m.id === id ? { ...m, ...patch } : m)) });
    this.save();
  }

  /**
   * The person pressed "Allow" on open-site card `id`: the site is added to Settings → What chat Claude may open (for
   * every project), checked again first (see addWebSite); the card says why when it can't be. Chats open it from the
   * next turn on (see the webSites getter), which Claude may take by itself (see noteAccessAnswered). Returns the chat.
   */
  allowOpenSite(branch, id) {
    const m = this.openSiteCard(branch, id);
    if (m.status !== 'asking') throw new Error('That was already dealt with');
    // (Pressed: Claude is told how it went, see siteAskNews, and may carry on by itself.)
    const answered = { answeredAt: Date.now(), reported: false };
    try {
      if (!this.addSite) throw new Error('Sites can’t be added from here: add it in Settings → Claude → What chat Claude may open.');
      const r = this.addSite(m.site);
      if (r?.status === 'already') this.patchOpenSite(branch, id, { status: 'already', ...(r.holder ? { holder: r.holder } : {}), text: `Asked to open the site ${m.site}, which chats may open already`, ...answered });
      else this.patchOpenSite(branch, id, { status: 'added', addedAt: Date.now(), ...answered });
    } catch (err) {
      this.patchOpenSite(branch, id, { status: 'refused', reason: err.message, text: `Asked to open the site ${m.site}, which could not be allowed: ${err.message}`, ...answered });
    }
    this.noteAccessAnswered(branch, id);
    return this.viewOf(branch);
  }

  /**
   * The person pressed "Not now" on open-site card `id`: nothing is added, and Claude is told, by itself once the other
   * cards of its reply are answered too (see noteAccessAnswered), or with the next message.
   */
  declineOpenSite(branch, id) {
    const m = this.openSiteCard(branch, id);
    if (m.status !== 'asking') throw new Error('That was already dealt with');
    this.patchOpenSite(branch, id, { status: 'declined', answeredAt: Date.now(), reported: false });
    this.noteAccessAnswered(branch, id);
    return this.viewOf(branch);
  }

  /**
   * The person opened the chat about `branch` from the line under a task in the chat about `from` (the task `taskId`
   * was built on `branch`). When that chat is still empty, it starts with a short handoff note (see handoffMessage):
   * the task's title and description as they are on the list now, and what was talked about when Claude summed it up.
   * A chat that already has messages, or where Claude is replying, is left as it is. Returns whether a note was added.
   */
  handoff(branch, { from = null, taskId = null, defaultBranch = null } = {}) {
    branch = String(branch ?? '');
    from = from ? String(from) : null;
    if (!branch || branch === from) return false;
    if (this.chats.get(branch)?.messages.length || this.isThinking(branch)) return false;
    const id = taskId != null ? String(taskId) : null;
    if (!id) return false;
    const said = (this.chats.get(from)?.messages ?? []).findLast((m) => m.role === 'task' && !m.error && !m.project && String(m.taskId) === id) ?? null;
    let task = null;
    try {
      task = (this.listTasks() ?? []).find((t) => String(t.id) === id) ?? null;
    } catch {
      /* go by what the chat said */
    }
    // (A task built on another branch isn't this one's: nothing to hand over.)
    if (task?.branch && task.branch !== branch) return false;
    if (!task && !said) return false;
    defaultBranch = defaultBranch ?? this.chats.get(from)?.defaultBranch ?? null;
    const fromName = from && defaultBranch && from === defaultBranch ? 'the chat on the main line' : from ? `the chat about ${from}` : null;
    const note = handoffMessage(branch, { from, fromName, taskId: id, title: task?.title ?? said?.title, prompt: task?.prompt ?? said?.prompt, discussed: said?.discussed });
    if (!note) return false;
    if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
    this.update(branch, { messages: [note] });
    this.save();
    return true;
  }

  /**
   * Put a task Claude was asked to add on the task list, or on another open project's list when Claude named one
   * (`project`, as the person asked); the chat message that says how it went, and where it went.
   */
  async taskMessage(branch, { title, prompt, project = '', model = null, discussed = '', issues = [], branch: said = '' }) {
    const wanted = String(project ?? '').trim();
    const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
    let to = null;
    try {
      // The files attached in the conversation go with the task, so the Claude that builds it can see them too (the
      // person can untick one on the task's card while it waits, see setTaskFile).
      const files = this.chatAttachments(branch);
      if (wanted && !(this.name && same(wanted, this.name))) {
        to = this.openOthers().find((p) => same(p.name, wanted)) ?? null;
        if (!to || !this.sendTask) throw new Error(`${wanted} isn't open in Branch Space. Open it first, then ask again.`);
        const task = await this.sendTask({ to, title, prompt, attachments: files });
        const project = { id: to.id, name: to.name };
        // (That project keeps its own copies: which copy is which of this chat's files, to take one off there.)
        const copies = matchCopies(files, task.attachments ?? []);
        const sent = files.filter((a) => copies[a.id]);
        return { role: 'task', taskId: task.id, title: task.title, prompt: task.prompt, project, ...(sent.length ? { attachments: sent, copies } : {}), text: `Added the task "${task.title}" to ${to.name}'s task list`, branch, at: Date.now() };
      }
      // (Claude's suggested model goes only with a task for this project: another project's settings may differ.)
      // (An "Issue:" line links it to those issues of this project on GitHub.)
      // ("Branch: this": built right on this chat's branch, unless that is the main line or merged: then the line is
      // ignored, and the card says why. Another branch's name is never used.)
      let onBase = false;
      let onBaseIgnored = null;
      if (said) {
        if (!meansThisBranch(said, branch)) onBaseIgnored = `only this chat's own branch (${branch}) can be continued, not "${said}"`;
        else onBaseIgnored = (await this.onBaseRefusal?.(branch)) ?? null;
        onBase = !onBaseIgnored;
      }
      const task = await this.addTask({ title, prompt, base: branch, ...(files.length ? { attachments: files } : {}), ...(model ? { model } : {}), ...(issues?.length ? { issues } : {}), ...(onBase ? { onBase: true } : {}) });
      const how = task.onBase ? { onBase: true } : onBaseIgnored ? { onBaseIgnored } : {};
      // (What was talked about is kept for the note that starts the chat on the task's branch, see handoff.)
      return { role: 'task', taskId: task.id, title: task.title, prompt: task.prompt, base: task.base ?? branch, ...how, ...(task.model?.by === 'chat' ? { model: task.model } : {}), ...(discussed ? { discussed } : {}), ...(task.attachments?.length ? { attachments: task.attachments } : {}), ...linkedIssues(task), text: `Added the task "${task.title}" to the task list${task.onBase ? `, to be built right on ${branch}` : ''}`, branch, at: Date.now() };
    } catch (err) {
      const where = to ? ` to ${to.name}'s task list` : '';
      return { role: 'task', error: err.message, title, prompt, ...(to ? { project: { id: to.id, name: to.name } } : {}), text: `Could not add the task "${title || 'Task'}"${where}: ${err.message}`, branch, at: Date.now() };
    }
  }

  /** Every file attached in the chat about `branch` (and `extra`, the message being sent), each once, in order. */
  chatAttachments(branch, extra = []) {
    return allAttachments(...(this.chats.get(branch)?.messages ?? []).map((m) => m.attachments ?? []), extra);
  }

  /**
   * The person ticked (`keep`) or unticked file `fileId` on the card of task `taskId` added in the chat about `branch`
   * (on another open project's list when `project` is its id): the file goes along with that task again, or is taken
   * off it. Only while the task is still waiting (Tasks.edit refuses otherwise, and the card then stops offering it).
   * A task on another project's list changes its own copy of the file. Returns the chat.
   */
  async setTaskFile(branch, { taskId, project = null, fileId, keep }) {
    const id = String(taskId ?? '');
    const where = project ? String(project) : null;
    const m = (this.chats.get(branch)?.messages ?? []).findLast((x) => x.role === 'task' && !x.error && !x.edited && String(x.taskId) === id && (x.project?.id ?? null) === where);
    if (!m) throw new Error('That task isn\'t in the chat any more');
    const file = (m.attachments ?? []).find((a) => a.id === String(fileId ?? ''));
    if (!file) throw new Error('That file doesn\'t go with this task');
    if (!this.setTaskAttachment) throw new Error('Tasks can\'t be changed from here');
    const off = new Set(m.filesOff ?? []);
    if (keep ? !off.has(file.id) : off.has(file.id)) return this.viewOf(branch);
    const record = where ? m.copies?.[file.id] : file;
    if (!record) throw new Error(`${m.project?.name ?? 'That project'} has no copy of ${file.name}`);
    const same = (x) => x.role === 'task' && !x.error && !x.edited && String(x.taskId) === id && (x.project?.id ?? null) === where;
    const patch = (changes) => {
      this.update(branch, { messages: this.get(branch).messages.map((x) => (same(x) ? { ...x, ...changes } : x)) });
      this.save();
    };
    const done = await this.setTaskAttachment({ project: m.project ?? null, taskId: id, file: record, keep: !!keep });
    // (Started meanwhile, or gone: the card stops offering the ticks, and says why in their hover text.)
    if (done?.locked) {
      patch({ filesLocked: done.locked });
      throw new Error(done.locked);
    }
    if (keep) off.delete(file.id);
    else off.add(file.id);
    patch({ filesOff: off.size ? [...off] : undefined, filesLocked: undefined });
    return this.viewOf(branch);
  }

  fail(branch, error) {
    this.children.delete(branch);
    if (!this.chats.has(branch)) return; // forgotten meanwhile
    this.update(branch, { status: 'idle', sideTurn: false, activity: null, error });
    this.save();
  }

  /**
   * Before a chat turn continues the conversation `step.resume` (in `step.folder`) on `account`: when it was last on
   * another Claude account (`step.from`), copy it over from that account's settings folder (see carryConversation.js),
   * as for stopped work carrying on on another account. The app log says what happened; if it couldn't be copied,
   * resuming fails and the chat tells Claude the conversation afresh, as before.
   */
  carryConversation(step, account) {
    let carried = null;
    try {
      carried = carryToAccount({ sessionId: step.resume, cwd: step.folder, from: step.from, to: account, byId: accountById });
    } catch (err) {
      carried = { copied: false, text: `Could not bring the earlier conversation over to this account: ${err.message}.` };
    }
    if (carried) console.log(`Chat: ${carried.text}`);
    return carried;
  }

  /**
   * Run one `claude -p` turn (on `account`, when given: the Claude account looked up for it already); calls
   * `onDone({ ok, text, sessionId, account, stats } | { stopped } | { error })`, `account` being the one it ran on
   * ({ id, name }) and `stats` how long the reply took and what it used (see replyStats in chatStats.js), timed from
   * `times.at` (the person's message) and with `times.prepMs` (the preparation before it, see turn).
   */
  run(branch, args, cwd, input, { resumed, account: given = null, onDone, times = {} }) {
    const clock = { at: times.at ?? Date.now() };
    let child;
    try {
      child = spawnClaude(args, { cwd, input, env: this.envFor(cwd, [], { claude: true }), bin: this.bin, use: 'chat', project: this.repo?.path ?? null, account: given });
    } catch (err) {
      return onDone({ error: claudeStartError(err) });
    }
    clock.spawnedAt = Date.now();
    this.children.set(branch, child);

    let result = null;
    let resultEvent = null;
    let isError = false;
    let sessionId = null;
    let stderr = '';
    let startError = null;
    let lastUsage = null;
    let model = null;
    let compacted = false;
    eachLine(child.stdout, (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      clock.firstEventAt ??= Date.now();
      if (ev.session_id) sessionId = ev.session_id;
      // (Claude Code compacted the conversation: the chat's context size drops, and what was told before is summarised.)
      if (ev.type === 'system' && ev.subtype === 'compact_boundary') compacted = true;
      if (ev.type === 'assistant') {
        if (ev.message?.usage) lastUsage = ev.message.usage;
        if (ev.message?.model) model = ev.message.model;
        for (const part of ev.message?.content ?? []) {
          if (part.type === 'text' && String(part.text ?? '').trim()) clock.firstTextAt ??= Date.now();
          if (part.type === 'tool_use' && this.chats.has(branch)) this.update(branch, { activity: plainToolActivity(part) });
        }
      } else if (ev.type === 'user') {
        // A step finished (its result came back): Claude thinks again, so the chat shows its thinking words.
        const content = ev.message?.content;
        const finished = Array.isArray(content) && content.some((part) => part?.type === 'tool_result');
        if (finished && this.chats.has(branch) && this.get(branch).activity !== THINKING) this.update(branch, { activity: THINKING });
      } else if (ev.type === 'result') {
        result = ev.result ?? '';
        resultEvent = ev;
        isError = !!ev.is_error;
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    child.on('error', (err) => {
      startError = err;
    });
    child.on('close', (code, signal) => {
      this.children.delete(branch);
      if (startError) return onDone({ error: claudeStartError(startError) });
      if (signal && result == null) return onDone({ stopped: true });
      if (result == null || isError || code !== 0) {
        return onDone({ error: plainClaudeError((isError && result) || stderr.trim() || `Claude stopped unexpectedly (exit code ${code})`), resumed });
      }
      const stats = replyStats(resultEvent, { times: { ...clock, endedAt: Date.now() }, lastUsage, model, compacted, prepMs: times.prepMs ?? null, resumed: !!resumed });
      onDone({ ok: true, text: String(result).trim(), sessionId, account: child.account ?? null, stats });
    });
  }
}
