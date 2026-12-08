import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { PROJECT_FILE_CHAT_RULE } from './projectRules.js';
import { spawnClaude, eachLine, describeTool } from './claude.js';
import { extractObject } from './tasks.js';
import { allAttachments, attachmentsDir, attachmentsPrompt } from './attachments.js';
import { AllowedCommands, changedNote, checkCommand, consolesNote, ownNote, editedCommand, folderHead, folderMismatch, folderNote, mayRunUnasked, RUN_BLOCKS, runHowTo, runningNote, sameMismatch, runReport, sameCommand, sawRunning } from './chatRuns.js';
import { Consoles, consoleTypeOf, endedSession } from './consoles.js';
import { ChatJobs, NOTE_JOBS, jobsNote } from './chatJobs.js';
import { LATER_BLOCKS, SETTLE_MS, laterCheck, laterHowTo, laterLive, laterSaid } from './chatLater.js';
import { QUOTE_BLOCK_NOTE, takeBlocks } from './chatBlocks.js';
import { CHAT_SETTINGS_DEFAULTS, DAY_MS, cleanChatSettings } from './chatSettings.js';
import { keepOutputs, outputsDir } from './outputs.js';
import { bringAlong, readBringAlong, releaseBroughtAlong } from './bringAlong.js';
import { envProcess, withoutEnvFolder } from './projectEnv.js';

// Claude may look at the project (and the web) while chatting, but never change anything. It may ask to run the
// project's existing scripts, which the app runs only once the person approves (see chatRuns.js); Bash stays blocked.
const CHAT_TOOLS = 'Read,Glob,Grep,WebSearch,WebFetch';
// Claude Code's own to-do tools are blocked too: they are not Branch Space's task list (see taskHowTo).
const BLOCKED_TOOLS = 'Bash,Edit,Write,NotebookEdit,MultiEdit,Task,TodoWrite,TaskCreate,TaskUpdate,TaskList,TaskGet,TaskStop';
const MAX_MESSAGE = 20000;
// How much of a job's output its chat message keeps (the job itself keeps all of it, see chatJobs.js).
const KEPT_OUTPUT = 20_000;
// When a conversation can't be continued directly, at most this much of it is repeated to Claude.
const MAX_TRANSCRIPT = 30000;
const MAX_CONTEXT = 6000;
// How many closed conversations are kept to look back at, and how many days unused make a chat old, come from
// Settings → Chats (see chatSettings.js and Chats' `settings`).

// What the chat shows while Claude replies. While it thinks (no tool in use) the activity is THINKING, and the chat
// view shows changing "thinking" words of its own (web/src/thinkingWords.js); while a tool is in use it says which
// ("Looking at …", see run). Only a reply to a command's output says so, so the person knows what Claude reacts to.
export const THINKING = null;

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
 * says a task is for one of them, a "Project:" line in the block puts it on that project's list instead.
 */
export function taskHowTo(branch, others = []) {
  return [
    'Branch Space has a task list: each task is later built by a separate Claude session, on a new branch made from',
    `\`${branch}\`, and that session will NOT see this chat. When the person asks you to create, start or add a task (or`,
    'clearly agrees to your offer to add one), add it by putting this block in your reply, one block per task:',
    '\n```task\nTitle: <a short title, under 60 characters>\n<the task: a clear, self-contained description of what',
    'to build or change, including the decisions made in this chat that matter, written so someone who has not seen',
    'the chat can do it; leave out the chit-chat and ideas that were dropped>\n```\n',
    'The app takes the block out of your reply and puts the task on the list, so also say in a sentence what you added.',
    'This works in every chat, about any branch, even though you cannot change files here.',
    ...(others.length ? [otherProjectHowTo(others)] : []),
    taskEditHowTo(),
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
    'The app takes the block out of your reply and changes the task, so also say in a sentence what you changed.',
    'Use a task block, not a task-edit block, for new work. If the task asked for has already been started or',
    'finished, say so and offer to add a new task instead.',
  ].join(' ');
}

const TASK_STATUS_WORDS = {
  building: 'Claude is building it',
  question: 'Claude is waiting for an answer',
  done: 'finished',
  failed: "didn't finish",
  skipped: 'skipped by Claude',
  suggested: 'suggested by Claude, waiting for the person to accept it',
  waiting: 'carrying on after a usage limit',
};

/**
 * What Claude in the chat is told about this project's task list (`tasks`, as Tasks keeps them) with each message:
 * the waiting tasks it may change (see taskEditHowTo) with their descriptions, and the latest others, which it may
 * not. '' when the list is empty.
 */
export function taskListNote(tasks = []) {
  const list = (tasks ?? []).filter((t) => t?.id);
  if (!list.length) return '';
  const editable = list.filter((t) => t.status === 'waiting' && !t.resumeFrom);
  const fixed = list.filter((t) => !editable.includes(t));
  const lines = ['(This project\'s task list right now.'];
  if (editable.length) {
    lines.push('Still waiting, so you may change these with a task-edit block when the person asks:');
    for (const t of editable.slice(0, 30)) lines.push(`- Task ${t.id}: "${t.title}"\n  ${clip(String(t.prompt ?? ''), 2000).replace(/\n/g, '\n  ')}`);
    if (editable.length > 30) lines.push(`- …and ${editable.length - 30} more waiting tasks`);
  } else {
    lines.push('No task is waiting, so none can be changed.');
  }
  if (fixed.length) {
    lines.push('Already started or finished, so these can NOT be changed:');
    for (const t of fixed.slice(-15)) lines.push(`- Task ${t.id}: "${t.title}" (${TASK_STATUS_WORDS[t.status] ?? t.status})`);
  }
  return `${lines.join('\n')})\n`;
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
 * Standing instructions for every turn of the chat (`asking`: the question the work is paused on, if any; `env`: how
 * the project's code runs, see effectiveEnv() in projectEnv.js, so commands Claude asks to run use it).
 */
export function chatSystemPrompt({ branch, defaultBranch, asking = null, runWhere = null, github = null, others = [], issueOthers = others, working = false, env = null }) {
  return [
    'You are chatting with the owner of this software project inside Branch Space, an app where Claude builds each',
    'feature on its own branch. In this chat nothing gets built: the person wants to talk about this branch, toy',
    'around with ideas, think out loud and hear your honest opinion before (or instead of) asking for any work.',
    `The current folder holds the project as it is on branch \`${branch}\`${branch === defaultBranch ? ' (the main line)' : ''}.`,
    'Read files when it helps you give a grounded answer, but do not change anything and do not offer to make changes',
    'yourself: if an idea is worth building, say so and describe it in a sentence or two.',
    PROJECT_FILE_CHAT_RULE,
    taskHowTo(branch, others),
    issueHowTo(),
    projectIssueHowTo(github, issueOthers),
    runHowTo({ where: runWhere ?? runPlace(branch, defaultBranch), env }),
    laterHowTo({ working }),
    QUOTE_BLOCK_NOTE,
    'Your own to-do or task tools are not this list: never use them for it, and never tell the person you cannot add tasks.',
    'Only add tasks the person asked for or agreed to. But do offer: whenever the person hints they would like',
    'something done, or asks about a feature, a bug fix, an improvement or a change that could be built, end your reply',
    'with a short offer to put it on the task list (for example "Want me to add this as a task?"). The app has no',
    'other way to turn this chat into a task, so do not leave it to the person to ask. Do not offer again for',
    'something already added or declined.',
    'The person does not read code. Reply in plain, friendly language without jargon, keep answers short unless asked',
    'for detail, give a clear opinion with your reasons, and mention trade-offs or risks you see. Use short Markdown',
    'lists only when they really help.',
    ...(asking ? [askingNote(asking)] : []),
  ].join(' ');
}

/**
 * Standing instructions for the side chat while Claude is still building the branch: a separate, read-only Claude
 * that answers questions about the work in progress (the builder's folder is `folder`). It can't change anything,
 * can't run commands, and can't pass messages to the builder.
 */
export function duringBuildSystemPrompt({ branch, folder, github = null, others = [], issueOthers = others }) {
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
    PROJECT_FILE_CHAT_RULE,
    taskHowTo(branch, others),
    issueHowTo(),
    projectIssueHowTo(github, issueOthers),
    laterHowTo({ working: true, building: true }),
    QUOTE_BLOCK_NOTE,
    'Your own to-do or task tools are not this list: never use them for it. Only add tasks the person asked for or agreed to.',
    'The person does not read code. Reply in plain, friendly language without jargon, keep answers short unless asked',
    'for detail, give a clear opinion with your reasons, and mention trade-offs or risks you see.',
  ].join(' ');
}

/**
 * The text sent to the side chat for one turn while Claude is still building: the latest state of the work
 * (`live`, see Jobs.liveWork), the conversation so far (`history`, when the side session is new) and the message.
 */
export function duringBuildPrompt({ text, branch, live, history = [], attached = '', taskList = [], issues = '', own = '', running = '' }) {
  const parts = [`(Claude is still working on branch \`${branch}\`; this is how the work stands right now.)`];
  if (live?.task) parts.push(`The builder was asked to:\n"""\n${clip(String(live.task), MAX_CONTEXT)}\n"""`);
  if (live?.activity) parts.push(`What it is doing now: ${clip(String(live.activity), 600)}`);
  if (live?.steps?.length) {
    let steps = live.steps.join('\n');
    if (steps.length > MAX_CONTEXT) steps = `…${steps.slice(-MAX_CONTEXT)}`;
    parts.push(`Its latest steps, oldest first:\n${steps}`);
  }
  parts.push(live?.commits ? `What it has saved so far (newest first):\n${live.commits}` : 'It has not saved (committed) anything yet.');
  parts.push(live?.changed ? `Files changed since its last save (git status):\n${clip(live.changed, 4000)}` : 'No files changed since its last save.');
  if (history.length) {
    let transcript = history.map((m) => `${m.role === 'user' ? 'Person' : 'Claude'}: ${m.text}`).join('\n\n');
    if (transcript.length > MAX_TRANSCRIPT) transcript = `…${transcript.slice(-MAX_TRANSCRIPT)}`;
    parts.push(`Earlier in this chat about the branch:\n\n${transcript}`);
  }
  const listed = taskListNote(taskList);
  if (listed) parts.push(listed.trim());
  if (issues) parts.push(issues.trim());
  if (running) parts.push(running.trim());
  if (own) parts.push(own.trim());
  parts.push('---');
  if (attached) parts.push(`(${attached})`);
  parts.push(text || '(See the attached files.)');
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
 * Take the "Project: <name>" line out of a block's `lines` (in place) and return the name, or ''. The line sits right
 * next to the title (`at`: where the title line was, -1 without one) or first, so a text that mentions "Project:"
 * further down stays whole.
 */
function takeProjectLine(lines, at) {
  const near = at >= 0 ? [at, at - 1] : [lines.findIndex((l) => l.trim())];
  const pat = near.find((i) => i >= 0 && /^\s*\**project\**\s*:/i.test(lines[i] ?? ''));
  if (pat === undefined) return '';
  const project = lines[pat].replace(/^\s*\**project\**\s*:\s*/i, '').replace(/\*\*/g, '').trim().replace(/^["'`]|["'`]$/g, '').trim();
  lines.splice(pat, 1);
  return project;
}

/**
 * A ```task block Claude wrote (a "Title: …" line, then the description; or JSON with title/description), read into
 * { title, prompt }, or null when it isn't a usable task. A task for another open project (a "Project: …" line among
 * the first lines, or "project" in JSON) also has `project`, the name Claude wrote.
 */
export function taskBlock({ body }) {
  let title = '';
  let prompt = '';
  let project = '';
  const json = body.trim().startsWith('{') ? extractObject(body) : null;
  if (json) {
    title = String(json.title ?? '').trim();
    prompt = String(json.description ?? json.prompt ?? json.task ?? '').trim();
    project = String(json.project ?? '').trim();
  } else {
    const lines = body.split('\n');
    const at = lines.findIndex((l) => /^\s*\**title\**\s*:/i.test(l));
    if (at >= 0) {
      title = lines[at].replace(/^\s*\**title\**\s*:\s*/i, '').replace(/\*\*/g, '').trim();
      lines.splice(at, 1);
    }
    project = takeProjectLine(lines, at);
    prompt = lines.join('\n').replace(/^\s*(description|task)\s*:\s*/i, '').trim();
  }
  if (!prompt) return null; // not a usable task: left in the reply for the person to see
  return project ? { title, prompt, project } : { title, prompt };
}

/**
 * Take the tasks Claude asked to add (```task blocks, see taskBlock) out of a reply. Returns { text: the reply
 * without them, tasks: [{ title, prompt, project? }] }.
 */
export function takeTasks(reply) {
  const { text, found } = takeBlocks(reply, { task: taskBlock });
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
  const prompt = lines.join('\n').replace(/^\s*(description|task)\s*:\s*/i, '').trim();
  if (!prompt && !title) return null;
  return { id, title, prompt };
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
 * The text sent to Claude for one turn.
 * - `fromBuild`: this is the first message, continuing the Claude session that built the branch.
 * - `build`: what Claude was asked to do on the branch and what it reported, for when that session can't be continued.
 * - `history`: the conversation so far, repeated when it can't be continued directly.
 * - `asking`: the question the work is paused on ({ question }), if any: the first message then says the person
 *   wants to talk it over before answering (the standing instructions say the rest, see askingNote).
 * - `github`: the project's "owner/name" on GitHub, or null (see projectIssueHowTo).
 * - `issues`: what Claude is told about the project's GitHub issues with this message (see GithubOverview.issueNote), or ''.
 * - `sideTalk`: what was said in the side chat while Claude was still building ([{ role, text }]), which the
 *   session continued here never saw (see sideTalkNote).
 * - `continuesBuild`: the conversation goes on in the Claude session that built the branch. That session remembers
 *   working as a builder, so each message repeats how tasks are added from the chat; without this, Claude there
 *   tends to answer that it can't add tasks.
 */
export function turnPrompt({ text, branch, fromBuild = false, build = null, history = [], continuesBuild = fromBuild, attached = '', asking = null, runWhere = null, ran = '', github = null, others = [], issueOthers = others, sideTalk = [], working = false, taskList = [], env = null, issues = '', running = '' }) {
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
  if (continuesBuild) {
    parts.push(`(We are now in Branch Space's chat about this branch. ${taskHowTo(branch, others)} ${issueHowTo()} ${projectIssueHowTo(github, issueOthers)} ${runHowTo({ where: runWhere ?? runPlace(branch, null), env })} ${laterHowTo({ working })} ${QUOTE_BLOCK_NOTE})\n`);
  }
  // (A continued build session already knows what was built.)
  if (!fromBuild && build?.task) {
    const lines = [`Some background: Claude built branch \`${branch}\` earlier. It was asked to:\n${clip(build.task, MAX_CONTEXT)}`];
    if (build.summary) lines.push(`When it finished it reported:\n${clip(build.summary, MAX_CONTEXT)}`);
    parts.push(`${lines.join('\n\n')}\n\n---\n`);
  }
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
      if (m.role === 'issue') return `(Wrote an issue for Branch Space, for the person to check and send: "${m.title}")`;
      if (m.role === 'project-issue') return `(Drafted an issue for ${m.project?.name ? `${m.project.name}'s` : "this project's"} GitHub page, for the person to check and send: "${m.title}")`;
      if (m.role === 'question') {
        const answer = m.answeredAt ? (m.decided ? ' (The person let Claude decide.)' : ` (The person answered: ${m.answer})`) : '';
        return `[Claude, working on the branch, stopped to ask:] ${m.text}${answer}`;
      }
      const files = m.attachments?.length ? ` (attached: ${m.attachments.map((a) => a.name).join(', ')})` : '';
      return `${m.text}${files}`;
    };
    // (What was said while Claude was still building came from a separate helper that saw the work half-done.)
    const who = (m) => (m.role === 'user' ? 'Person' : m.role === 'question' ? 'Builder' : m.duringBuild ? 'Helper' : 'You') + (m.duringBuild ? ' (while the work was still going on)' : '');
    let transcript = history.map((m) => `${who(m)}: ${said(m)}`).join('\n\n');
    if (transcript.length > MAX_TRANSCRIPT) transcript = `…${transcript.slice(-MAX_TRANSCRIPT)}`;
    parts.push(`Our conversation so far:\n\n${transcript}\n\n---\n`);
  }
  const listed = taskListNote(taskList);
  if (listed) parts.push(listed);
  if (issues) parts.push(issues);
  if (ran) parts.push(`(About the commands you asked to run: ${ran})\n`);
  if (running) parts.push(running);
  if (attached) parts.push(`(${attached})\n`);
  parts.push(text || '(See the attached files.)');
  return parts.join('\n');
}

/** Where a command seems to run, when that isn't an ordinary terminal (see consoleTypeOf), else undefined. */
const guessedType = (command) => consoleTypeOf(command) ?? undefined;

/** A new id for a chat, a console or a command. */
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** What the page asks before removing a chat where a program still runs in a console (and the server's refusal). */
export const RUNNING_QUESTION = 'A program is still running in this chat. Stop it and remove the chat?';

const emptyChat = (branch) => ({
  id: newId(), // stays with the conversation when it is closed and reopened; a console says which chat started it
  branch,
  status: 'idle',
  sessionId: null,
  folder: null, // where the session runs: Claude finds an earlier session only from the same folder
  fromBuild: false, // the conversation continues the Claude session that built the branch
  buildUnavailable: false, // that session couldn't be continued, so don't try again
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
 * - `buildSession(branch)`: `{ sessionId, folder, task, summary }` for the Claude work that made the branch, or null.
 * - `folderFor(branch)`: the folder to chat in when there is no such session.
 * - `building(branch)`: while Claude is building the branch, what the side chat may know about the work in progress
 *   (`{ folder, task, activity, steps, commits, changed }`, see Jobs.liveWork), else null. Messages then go to a
 *   separate read-only Claude (see sendDuringBuild), never to the builder; once it has finished, the next message
 *   continues the builder's conversation and is given what was said meanwhile.
 * - `addTask({ title, prompt, base })`: put a task Claude was asked to add on the task list; returns the task.
 * - `listTasks()`: the tasks on this project's list now, as Tasks keeps them; each message tells Claude about them
 *   (see taskListNote).
 * - `editTask(id, { title, prompt })`: change a waiting task Claude was asked to change (see Tasks.edit); returns
 *   the task.
 * - `otherProjects()`: the other projects open in the app, [{ id, name }]; Claude may put a task on one's list when
 *   the person says it is for that project (see otherProjectHowTo).
 * - `sendTask({ to, title, prompt, attachments })`: put a task on the list of the open project `to` ({ id, name });
 *   resolves with the task.
 * - `name`: this project's own name (a task Claude says is for it just goes on this list).
 * - `runFolder(branch, defaultBranch)`: where the chat's commands run (see Chats.runFolder); for tests.
 * - `github()`: the project's "owner/name" on GitHub, or null when it isn't there; Claude may draft issues for the
 *   project's own code only when it is (see projectIssueHowTo).
 * - `issues(text)`: what Claude is told about the project's GitHub issues with a message (the ones it mentions in
 *   full, the open ones by title; see GithubOverview.issueNote), or ''. Read only; never needed for the chat to work.
 * - `workStatus(branch)`: the status of Claude's work on the branch (running, question, done, failed, stopped, …), or
 *   null; a command set up to run once that work has finished waits on it (see checkLater).
 * - `busyEverywhere()`: how many things are running in Branch Space, in every open project (Claude's work, commands,
 *   reviews; not Claude replying in a chat); a command set up to run once everything is done waits until it is 0.
 * - `settleMs`: how long that must stay 0 first (see SETTLE_MS).
 * - `projectEnv()`: how the project's code runs, as tasks go by (see effectiveEnv() in projectEnv.js), or null: the
 *   chat's Claude is told it and the commands run from the chat get its environment, as a task's would (see envFor).
 * - `jobs`: where the commands the person approves run, each a job of its own shown as a card in the chat (see
 *   chatJobs.js), shared with the page; by default the chat makes its own.
 * - `consoles`: the chat's consoles, where the person types commands of their own and where commands set up to run
 *   later run (see consoles.js), shared with the page; by default the chat makes its own. Each chat has consoles of its own (by its id), which stay with it when it is closed with "New
 *   chat" (what runs there goes on) and go when it is removed for good (what runs there is stopped, after asking).
 * - `asking(branch)`: `{ question }` while the work on the branch is paused on a question Claude asked, or null.
 *   The question is a message in the chat (see askQuestion); the person may talk it over there, and their messages
 *   never count as the answer (that goes through Jobs.answer, with questionTalk).
 *
 * Emits 'chat' with (branch, view) whenever a conversation changes, and 'archive' with the list of closed
 * conversations (see archiveView) when that changes.
 */
/** The running ones of a chat's jobs (see Chats.jobsFor), as sawRunning takes them. */
const runningJobs = (jobs) => jobs.filter((j) => j.status === 'running').map((j) => ({ command: j.command, output: j.text }));

export class Chats extends EventEmitter {
  constructor(repo, dataDir, { bin, buildSession = () => null, folderFor, building = () => null, addTask = null, listTasks = () => [], editTask = null, asking = () => null, runFolder = null, github = () => null, otherProjects = () => [], sendTask = null, name = null, workStatus = () => null, busyEverywhere = () => 0, settleMs = SETTLE_MS, settings = () => CHAT_SETTINGS_DEFAULTS, projectEnv = () => null, issues = null, consoles = null, jobs = null } = {}) {
    super();
    // The commands the person approved run in consoles of their own, which outlive the chat that started them.
    this.consoles = consoles ?? new Consoles(dataDir);
    // (The person's own commands belong to no chat: nothing to tell it.)
    this.consoles.on('ended', (c) => (c.kind === 'own' ? this.ownMade(c) : c.kind === 'later' ? this.laterEnded(c) : this.runEnded(c)));
    // Each command the person approves runs as a job of its own, shown as a card in the chat (see chatJobs.js).
    this.jobs = jobs ?? new ChatJobs(dataDir);
    this.jobs.on('ended', (j) => this.jobEnded(j));
    this.issuesOpt = issues;
    this.projectEnvOpt = projectEnv;
    this.settingsOpt = settings;
    this.workStatus = workStatus;
    this.busyEverywhere = busyEverywhere;
    this.settleMs = settleMs;
    this.laters = new Map(); // id -> { branch, consoleId } of a command set up to run later, while it runs
    this.repo = repo;
    this.dataDir = dataDir;
    this.bin = bin;
    this.buildSession = buildSession;
    this.folderFor = folderFor ?? ((branch) => path.join(dataDir, 'worktrees', `chat-${branch.replace(/[^\w.-]+/g, '_')}`));
    this.building = building;
    this.addTask = addTask;
    this.listTasks = listTasks;
    this.editTask = editTask;
    this.otherProjects = otherProjects;
    this.sendTask = sendTask;
    this.name = name;
    this.asking = asking;
    this.github = github;
    this.file = path.join(dataDir, 'chats.json');
    this.archiveFile = path.join(dataDir, 'chat-archive.json');
    this.chats = new Map(); // branch -> state
    this.archive = []; // closed conversations ("New chat"), newest first: { id, closedAt, ...state }
    this.children = new Map(); // branch -> running claude
    this.runFolderOpt = runFolder;
    this.allowed = new AllowedCommands(dataDir); // commands the person chose to "Always allow"
    fs.mkdirSync(path.join(dataDir, 'worktrees'), { recursive: true });
    this.load();
    // Each chat has consoles of its own. Those of chats no longer known (one that never had a message isn't saved)
    // and those from before consoles were per chat go to their branch's chat.
    this.consoles.forgetChats(this.knownChatIds(), { adopt: true });
    for (const [branch, chat] of this.chats) this.consoles.adopt(branch, chat.id);
  }

  /** The ids of every chat there is, open and closed, whose consoles are kept. */
  knownChatIds() {
    return new Set([...[...this.chats.values()].map((c) => c.id), ...this.archive.map((c) => c.id)].filter(Boolean));
  }

  /** The consoles of chats deleted or trimmed off the closed ones go (those where something still runs stay). */
  tidyConsoles() {
    this.consoles.forgetChats(this.knownChatIds());
  }

  /**
   * The id of the chat about `branch` whose consoles the page shows, made when there is none yet (the page then hears
   * of it, so it can show the consoles made for it).
   */
  consoleChat(branch) {
    const fresh = !this.chats.has(branch);
    const chat = this.get(branch);
    if (fresh) this.emit('chat', branch, this.viewOf(branch));
    return chat.id;
  }

  /**
   * What still runs from the chat `id`: its jobs and what runs in its consoles (see Consoles.chatBusy), as { commands,
   * terminals, total }.
   */
  chatBusy(id) {
    const busy = this.consoles.chatBusy(id);
    const jobs = this.jobs.chatBusy(id);
    return { ...busy, commands: busy.commands + jobs, total: busy.total + jobs };
  }

  /** Whether something the chats started (a job, or a command in a console) runs in `folder` right now. */
  folderInUse(folder) {
    return this.consoles.runningIn(folder) || this.jobs.runningIn(folder);
  }

  /**
   * What still runs in the consoles of the chat `id` (see Consoles.chatBusy): a chat where something runs is removed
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
    // (A chat with consoles but no message yet is kept too, so its consoles stay its own after a restart.)
    for (const [branch, chat] of this.chats) if (chat.messages.length || chat.sessionId || this.consoles.chatTerminals(chat.id).length) all[branch] = chat;
    fs.writeFileSync(this.file, JSON.stringify(all, null, 2));
  }

  /** Settings → Chats as they are now: `keepClosed` (closed chats kept) and `oldDays` (days unused that make a chat old). */
  get settings() {
    try {
      return cleanChatSettings(this.settingsOpt());
    } catch {
      return { ...CHAT_SETTINGS_DEFAULTS };
    }
  }

  /** How long unused makes a chat old, for "Close …" and "Delete … older than …" (Settings → Chats). */
  get oldMs() {
    return this.settings.oldDays * DAY_MS;
  }

  /**
   * Keep only the newest closed conversations, as many as Settings → Chats says to show (after that setting was
   * lowered). Saves and tells the page when any went; returns how many.
   */
  trimClosed() {
    const keep = this.settings.keepClosed;
    if (this.archive.length <= keep) return 0;
    const gone = this.archive.length - keep;
    this.archive = this.archive.slice(0, keep);
    this.saveArchive();
    this.tidyConsoles();
    return gone;
  }

  saveArchive() {
    fs.writeFileSync(this.archiveFile, JSON.stringify(this.archive, null, 2));
    this.emit('archive', this.archiveView());
  }

  /**
   * The closed conversations, newest first, as the browser lists them: which branch, when it was closed, when its
   * last message was sent (`lastAt`), how it ended (`preview`: the last thing said, which recalls the talk best) and how
   * many messages it has (the messages themselves come back when one is reopened).
   */
  archiveView() {
    return this.archive.map((c) => {
      return {
        id: c.id,
        branch: c.branch,
        closedAt: c.closedAt,
        startedAt: c.messages[0]?.at ?? null,
        lastAt: lastSaidAt(c),
        preview: clip(chatPreview(c.messages), 140),
        count: c.messages.filter((m) => m.role !== 'task' && m.role !== 'issue' && m.role !== 'project-issue' && m.role !== 'run' && m.role !== 'later').length,
        tasks: c.messages.filter((m) => m.role === 'task' && !m.error).length,
      };
    });
  }

  /** Put the conversation about `branch` (if it has any messages, or a program still runs in its consoles) among the closed ones. */
  close(branch) {
    const chat = this.chats.get(branch);
    // (A chat with no messages is kept too while a program still runs in its consoles, so it can still be found.)
    if (!chat || (!chat.messages.length && !(chat.id && this.chatBusy(chat.id).total))) return;
    const { status, activity, ...rest } = chat;
    // (The same id as while it was open, so a console it started still knows it.)
    const id = rest.id && !this.archive.some((c) => c.id === rest.id) ? rest.id : newId();
    this.archive = [{ ...rest, id, closedAt: Date.now() }, ...this.archive].slice(0, this.settings.keepClosed);
    // (Its consoles stay with it, by the same id; those of a closed chat trimmed off the list go.)
    if (id !== rest.id) for (const t of this.consoles.chatTerminals(rest.id)) t.chat = id;
  }

  /** What the browser gets for one branch (the Claude session id stays on the server). */
  viewOf(branch) {
    const { sessionId, folder, buildUnavailable, defaultBranch, sideSessionId, sideFolder, ...rest } = this.chats.get(branch) ?? emptyChat(branch);
    // (A command shows whether it is on the "always allowed" list now, so the page can offer to ask again.)
    const messages = rest.messages.map((m) => (m.role === 'run' ? { ...m, allowed: this.allowed.has(m.command) } : m));
    return { ...rest, messages };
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
   * How many commands run right now: jobs, those in consoles, and those set up to run later whose folder is being made ready
   * (they count as work going on, see workCount in project.js).
   */
  get commandCount() {
    let n = this.consoles.runningCount + this.jobs.runningCount;
    for (const chat of this.chats.values()) n += chat.messages.filter((m) => m.role === 'later' && m.status === 'running' && !m.consoleId).length;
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
    if (!this.chats.has(branch)) {
      const chat = emptyChat(branch);
      this.chats.set(branch, chat);
      // (Consoles of the branch no chat has taken yet become this chat's.)
      this.consoles.adopt(branch, chat.id);
    }
    return this.chats.get(branch);
  }

  update(branch, patch) {
    Object.assign(this.get(branch), patch);
    this.emit('chat', branch, this.viewOf(branch));
  }

  /**
   * Start over with an empty conversation about `branch`; the old one is kept among the closed ones. A command still
   * running from it keeps running in its console, but isn't shown in the new chat (its console says which chat
   * started it, and the closed chat shows how it ended).
   */
  reset(branch) {
    if (this.isThinking(branch)) throw new Error('Wait for Claude to finish replying, or stop it first');
    this.dropPendingRuns(branch, 'the chat was closed first', { approved: true });
    // A question Claude still waits on comes along into the new chat, so it can be answered there, and so do the
    // commands set up to run later that haven't finished yet: they go on there.
    const waiting = this.waitingQuestion(branch);
    const laters = this.takeLiveLaters(branch);
    this.close(branch);
    this.chats.delete(branch);
    const carried = [...(waiting ? [{ ...waiting }] : []), ...laters];
    if (carried.length) this.chats.set(branch, { ...emptyChat(branch), messages: carried });
    this.save();
    this.saveArchive();
    this.tidyConsoles();
    this.emit('chat', branch, this.viewOf(branch));
  }

  /**
   * Why the chat about `branch` can't be closed from "Earlier chats" right now, or null when it can: Claude is
   * replying in it, a command set up to run later waits or runs there, or Claude's work on the branch waits on a
   * question (asked in the chat or by the job). A command running in a console doesn't matter: it goes on by itself.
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
   * among the closed ones (only "New chat" keeps a chat there), with its consoles. The branch then starts with an
   * empty chat. Refused while the chat is busy (see whyNotClose), and while a program runs in its consoles unless the
   * person said to stop it (`stop`; see checkRunning). Saves and tells the page.
   */
  async closeChat(branch, { stop = false } = {}) {
    const chat = this.chats.get(branch);
    if (!chat?.messages.length && !this.consoles.chatTerminals(chat?.id).length) return;
    const why = await this.whyNotClose(branch);
    if (why) throw new Error(why);
    this.checkRunning(chat.id, { stop });
    this.dropPendingRuns(branch, 'the chat was closed first', { approved: true });
    this.dropChat(branch);
    this.consoles.endChat(chat.id);
    this.jobs.endChat(chat.id);
    this.save();
    this.emit('chat', branch, this.viewOf(branch));
  }

  /**
   * "Close N chats older than …": delete for good every conversation whose last message is older than `olderThan`
   * (Settings → Chats' "Old chats are older than", a day unless changed there), as closeChat does one. Left alone:
   * the chat about `except` (the one on show), chats on branches not in `branches` (when given), busy chats (see
   * whyNotClose), and chats where a program still runs in a console unless the person said to stop them (`stop`).
   * Saves and tells the page once; returns the branches closed.
   */
  async closeOlderThan({ olderThan = this.oldMs, now = null, except = null, branches = null, stop = false } = {}) {
    const cutOff = (now ?? Date.now()) - olderThan;
    const known = branches ? new Set(branches) : null;
    const closed = [];
    for (const [branch, chat] of [...this.chats]) {
      if (!chat.messages.length || branch === except || (known && !known.has(branch))) continue;
      if ((chat.messages.at(-1)?.at ?? 0) >= cutOff) continue;
      if (await this.whyNotClose(branch)) continue;
      if (!stop && this.chatBusy(chat.id).total) continue;
      this.dropPendingRuns(branch, 'the chat was closed first', { approved: true });
      this.dropChat(branch);
      this.consoles.endChat(chat.id);
      this.jobs.endChat(chat.id);
      closed.push(branch);
    }
    if (!closed.length) return closed;
    this.save();
    this.emit('chats', Object.fromEntries(closed.map((b) => [b, this.viewOf(b)])));
    return closed;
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
    this.dropPendingRuns(branch, 'the chat was closed first', { approved: true });
    this.archive.splice(at, 1);
    const waiting = this.waitingQuestion(branch);
    const laters = this.takeLiveLaters(branch);
    this.close(branch);
    const chat = { ...emptyChat(branch), ...saved, id, status: 'idle', activity: null };
    // A command of this chat still running in its console is still running here; one waiting for the person is skipped.
    chat.messages = chat.messages.map((m) => (m.role === 'run' ? this.settledRun(m) : m));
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
    this.tidyConsoles();
    this.emit('chat', branch, this.viewOf(branch));
    return branch;
  }

  /**
   * Delete a closed conversation for good, with its consoles. While a program still runs in them, only when the
   * person said to stop it (`stop`; see checkRunning): it is then stopped.
   */
  removeClosed(id, { stop = false } = {}) {
    if (!this.archive.some((c) => c.id === id)) return;
    this.checkRunning(id, { stop });
    this.archive = this.archive.filter((c) => c.id !== id);
    this.consoles.endChat(id);
    this.jobs.endChat(id);
    this.saveArchive();
  }

  /**
   * "Delete N closed chats older than …": delete for good, in one go, every closed conversation closed more than
   * `olderThan` ago (Settings → Chats' "Old chats are older than", see closedOlderThan), with its consoles. Those where
   * a program still runs are left, unless the person said to stop them (`stop`). Saves and tells the page once;
   * returns how many went.
   */
  removeClosedOlderThan({ olderThan = this.oldMs, now = null, stop = false } = {}) {
    const old = new Set(closedOlderThan(this.archive, { olderThan, now: now ?? Date.now() })
      .filter((c) => stop || !this.chatBusy(c.id).total)
      .map((c) => c.id));
    if (!old.size) return 0;
    this.archive = this.archive.filter((c) => !old.has(c.id));
    for (const id of old) {
      this.consoles.endChat(id);
      this.jobs.endChat(id);
    }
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
      if (this.isThinking(branch) || this.consoles.runningFor(branch).length || this.jobs.runningFor(branch).length || chat.messages.some((m) => m.role === 'later' && m.status === 'running')) continue;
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
    if (dropped.length || closed) this.tidyConsoles();
    return { chats: dropped, closed };
  }

  /** Stop Claude mid-reply. */
  stop(branch) {
    this.children.get(branch)?.kill('SIGTERM');
  }

  /**
   * Drop the conversation about `branch` and its closed chats (the branch was removed). Returns them, for undo
   * (see restore).
   */
  forget(branch) {
    const chat = this.chats.get(branch);
    const closedChats = this.archive.filter((c) => c.branch === branch);
    if (closedChats.length) {
      this.archive = this.archive.filter((c) => c.branch !== branch);
      this.saveArchive();
    }
    // (The branch is gone: so are the commands still running for it, in its folders.)
    this.consoles.endFor(branch);
    this.jobs.endFor(branch);
    if (!chat) return closedChats.length ? { branch, messages: [], closedChats, onlyClosed: true } : null;
    this.dropChat(branch);
    this.save();
    return { ...chat, closedChats };
  }

  /**
   * Stop Claude replying in the chat about `branch` and drop it with its folders (for forget, dropGone and closing
   * it). Commands running in consoles go on (forget ends them first); the branch's own run folder then stays.
   */
  dropChat(branch) {
    this.stop(branch);
    for (const [id, later] of this.laters) if (later.branch === branch) this.laters.delete(id);
    this.chats.delete(branch);
    if (!this.folderInUse(this.ownRunFolder(branch))) {
      this.keepRunOutputs(branch).then(() => this.removeFolder(this.ownRunFolder(branch))).catch(() => {});
    }
    fs.rmSync(this.sideFolderFor(branch), { recursive: true, force: true });
  }

  /** Put back a conversation, and its closed chats, dropped with forget(). */
  restore(saved) {
    if (!saved) return;
    const { closedChats = [], onlyClosed = false, ...chat } = saved;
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
    chat.messages = chat.messages.slice(0, -1);
    try {
      return await this.send(text, branch, { defaultBranch, attachments });
    } catch (err) {
      chat.messages = [...chat.messages, last];
      throw err;
    }
  }

  /** Send a message about `branch`. Resolves once Claude has started; listen for 'chat' events for the reply. */
  async send(text, branch, { defaultBranch, attachments = [] } = {}) {
    text = String(text ?? '').trim();
    if (!text && !attachments.length) throw new Error('Type a message first');
    if (text.length > MAX_MESSAGE) throw new Error('That message is too long');
    if (this.isThinking(branch)) throw new Error('Claude is still replying to your last message');
    // (A command running in a console doesn't hold the chat up: Claude is told it still runs, see runningNote.)
    // Claude is still building the branch: a separate, read-only Claude answers instead, and the build goes on undisturbed.
    const live = await this.liveWork(branch);
    if (live) return this.sendDuringBuild(text, branch, { defaultBranch, attachments, live });

    const sha = await this.repo.resolve(branch);
    if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
    defaultBranch = defaultBranch ?? this.get(branch).defaultBranch ?? null;
    // Commands Claude asked to run that the person hasn't approved: writing instead means not running them.
    this.dropPendingRuns(branch, 'the person wrote a new message instead');
    const chat = this.get(branch);
    const earlier = chat.messages.filter((m) => m.role === 'user' || m.role === 'claude' || m.role === 'task' || m.role === 'issue' || m.role === 'project-issue' || m.role === 'question' || m.role === 'run' || m.role === 'later');
    // What happened to the commands Claude asked to run that never became jobs (skipped, or their folder couldn't be
    // opened) and that it hasn't heard about yet; the jobs are told below.
    const unreported = chat.messages.filter((m) => m.role === 'run' && !m.reported && ['done', 'failed', 'stopped', 'skipped'].includes(m.status));
    const ran = runReport(unreported.filter((m) => !m.jobId));
    // Each of this chat's jobs: its command, how it stands and the end of its output as of now (Claude is never woken
    // up by a job: it only hears of them with a message).
    // …and the commands set up in this chat to run later that still run in a console, with their output so far.
    // …and the chat's consoles by name, with what runs in each, so the person can say which one to use.
    // …and the commands the person typed themselves, from the consoles where they let Claude see them.
    // (Only this chat's: each chat has its own.)
    const jobs = this.jobsFor(branch);
    const stillRunning = this.runningConsoles(branch);
    const running = jobsNote(jobs) + runningNote(stillRunning) + consolesNote(this.consolesFor(branch)) + ownNote(this.consoles.ownFor(branch, { chat: this.get(branch).id }));
    this.jobs.markTold(jobs.filter((j) => j.fresh).map((j) => j.id));
    const mainFolder = defaultBranch && branch === defaultBranch && !this.runFolderOpt ? this.repo.path : null;
    // (Which branch that folder is on right now: it may not be the one this chat is about, see folderNote.)
    const runWhere = runPlace(branch, defaultBranch, mainFolder, { here: mainFolder ? await folderHead(mainFolder) : null, sha });
    // The work on the branch may be paused on a question Claude asked: the person talks it over here.
    let asking = null;
    try {
      asking = (await this.asking(branch)) ?? null;
    } catch {
      /* treat as not asking */
    }
    // What Claude is told about the project's GitHub issues with this message (it can't open private ones itself).
    const issues = await this.issueNote(text);
    // Whether Claude may draft issues for the project's own code (only when the project is on GitHub).
    let github = null;
    try {
      github = (await this.github()) ?? null;
    } catch {
      /* treat as not on GitHub */
    }
    // The other open projects Claude may put a task on, when the person says it is for one (and they can be reached),
    // or draft an issue for (the "New issue" window then opens with that project chosen).
    const issueOthers = this.openOthers().map((p) => p.name);
    const others = this.addTask && this.sendTask ? issueOthers : [];
    // Whether Claude's work on the branch is still going on (paused on a question), so a command can wait for its end.
    const working = await this.isWorking(branch);
    // How the project's code runs (uv, a conda environment, …), as for tasks: so the commands Claude asks to run use it.
    const env = this.projectEnv();
    // Files attached to this message: Claude is told where they are. Claude may read the attachments folder in every
    // turn of a chat that has any, so it can look at earlier ones again.
    const attached = attachmentsPrompt(this.dataDir, attachments, { intro: 'I attached these files to this message' });
    const hasFiles = attachments.length || earlier.some((m) => m.attachments?.length);

    // Which Claude session to continue, if any: this chat's own, else the one that built the branch.
    let build = null;
    try {
      build = await this.buildSession(branch);
    } catch {
      /* treat as unknown */
    }
    const plan = [];
    if (chat.sessionId && chat.folder) plan.push({ resume: chat.sessionId, folder: chat.folder });
    // (A question Claude asked is in the chat already; the builder's session knows it, so it may still be continued.)
    // (Nor does the side chat held while it was still building: that is given to it as background, see sideTalk.)
    else if (build?.sessionId && build.folder && !chat.buildUnavailable && !earlier.some((m) => m.role !== 'question' && !m.duringBuild)) {
      plan.push({ resume: build.sessionId, fork: true, folder: build.folder });
    }
    // If that can't be continued, start afresh with the conversation (and what was built) repeated.
    plan.push({ folder: chat.folder ?? build?.folder ?? this.folderFor(branch), history: earlier });

    this.update(branch, {
      status: 'thinking',
      sideTurn: false,
      activity: THINKING,
      error: null,
      messages: [
        // (Claude hears about these now, with the person's message.)
        ...chat.messages.map((m) => (m.role === 'run' && !m.reported && ['done', 'failed', 'stopped', 'skipped'].includes(m.status) ? { ...m, reported: true } : m)),
        // (Under the person's message, the page says Claude was shown the output so far of the commands still running.)
        { role: 'user', text, branch, at: Date.now(), ...(attachments.length ? { attachments } : {}), ...sawRunning([...runningJobs(jobs), ...stillRunning]) },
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
      try {
        await this.checkout(step.folder, sha);
      } catch (err) {
        return this.fail(branch, `Couldn't open branch ${branch}: ${err.message}`);
      }
      const args = [
        '-p',
        ...(hasFiles ? ['--add-dir', attachmentsDir(this.dataDir)] : []),
        // (The main line's own folder, where its commands run, may hold files not saved on the branch: Claude may read them.)
        ...(mainFolder ? ['--add-dir', mainFolder] : []),
        // (The jobs' whole output, which Claude may read when asked, see jobsNote.)
        ...(jobs.length && this.jobs.textDir ? ['--add-dir', this.jobs.textDir] : []),
        '--output-format', 'stream-json',
        '--verbose',
        '--allowedTools', CHAT_TOOLS,
        '--disallowedTools', BLOCKED_TOOLS,
        '--append-system-prompt', chatSystemPrompt({ branch, defaultBranch, asking, runWhere, github, others, issueOthers, working, env }),
      ];
      if (step.resume) args.push('--resume', step.resume);
      if (step.fork) args.push('--fork-session');
      const continuesBuild = !!step.fork || (!!step.resume && !!this.get(branch).fromBuild);
      // (A conversation told afresh has the side chat in its history already.)
      const input = turnPrompt({ text, branch, fromBuild: !!step.fork, continuesBuild, build: step.resume ? null : build, history: step.history ?? [], attached, asking, runWhere, ran, github, others, issueOthers, sideTalk: step.resume ? sideTalk : [], working, taskList: this.taskList(), env, issues, running });
      this.run(branch, args, step.folder, input, {
        resumed: step.resume,
        onDone: async (outcome) => {
          await this.removeFolder(step.folder).catch(() => {});
          if (!this.chats.has(branch)) return; // forgotten meanwhile
          if (outcome.ok) {
            const { replyText, added, commands } = await this.replyParts(branch, outcome.text, { github, issueOthers });
            if (!this.chats.has(branch)) return; // forgotten meanwhile
            // The side chat has now been handed over: it was given to this conversation (or is in its history).
            const sideOver = this.get(branch).sideFolder;
            if (sideOver) fs.rmSync(sideOver, { recursive: true, force: true });
            this.update(branch, {
              sideSessionId: null,
              sideFolder: null,
              status: 'idle',
              activity: null,
              error: null,
              sessionId: outcome.sessionId ?? step.resume ?? null,
              folder: step.folder,
              fromBuild: step.fork ? true : step.resume ? this.get(branch).fromBuild : false,
              messages: [
                ...this.get(branch).messages.map((m) => (m.duringBuild && !m.handedOver ? { ...m, handedOver: true } : m)),
                ...(replyText || !added.length ? [{ role: 'claude', text: replyText, branch, at: Date.now() }] : []),
                ...added,
              ],
            });
            this.save();
            this.checkLater();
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
   * later and (`runs`) commands to run now. Returns { replyText, added: the messages for them, commands }.
   */
  async replyParts(branch, reply, { github = null, issueOthers = [], runs = true } = {}) {
    // (All in one pass, so a block written inside another one, such as a run block quoted in a task, stays its text.)
    const { text: replyText, found } = takeBlocks(reply, {
      ...LATER_BLOCKS,
      ...(runs ? RUN_BLOCKS : {}),
      ...(github || issueOthers.length ? { 'project-issue': projectIssueBlock } : {}),
      issue: issueBlock,
      ...(this.editTask ? { 'task-edit': taskEditBlock } : {}),
      ...(this.addTask ? { task: taskBlock } : {}),
    });
    const of = (...names) => found.filter((f) => names.includes(f.name)).map((f) => f.value);
    const laters = of(...Object.keys(LATER_BLOCKS));
    const runBlocks = of(...Object.keys(RUN_BLOCKS));
    const commands = runBlocks.map((r) => r.command);
    const projectIssues = of('project-issue');
    const issues = of('issue');
    const edits = of('task-edit');
    const asked = of('task');
    const taskMessages = [
      ...edits.map((e) => this.taskEditMessage(branch, e)),
      ...(await Promise.all(asked.map((t) => this.taskMessage(branch, t)))),
    ];
    // (The commands of one reply run one after another; those of different replies may run side by side.)
    const turn = newId();
    const runMessages = runBlocks.map((r) => this.runMessage(branch, r.command, turn, r.console, r.type));
    const laterMessages = [];
    for (const later of laters) laterMessages.push(await this.laterMessage(branch, later, { newRuns: runMessages }));
    const added = [
      ...taskMessages,
      ...runMessages,
      ...laterMessages,
      ...issues.map((it) => ({ role: 'issue', title: it.title, body: it.body, text: `Wrote an issue for Branch Space: "${it.title}"`, branch, at: Date.now() })),
      ...projectIssues.map((it) => this.projectIssueMessage(branch, it, { github })).filter(Boolean),
    ];
    return { replyText, added, commands };
  }

  /** The empty folder the side chat runs in while Claude builds `branch` (never the builder's own folder). */
  sideFolderFor(branch) {
    return path.join(this.dataDir, 'worktrees', `side-${branch.replace(/[^\w.-]+/g, '_')}`);
  }

  /**
   * A message while Claude is still building `branch` (`live`: the work so far, see Jobs.liveWork). It goes to a
   * separate, read-only Claude conversation of its own (kept across messages of the same build), never to the
   * builder, whose session can't be resumed while it runs. That Claude runs in an empty folder of its own and may
   * only read the builder's folder, so nothing there changes (not even git's own files) and the build goes on
   * undisturbed; it can't run commands. Its messages are marked `duringBuild`, and are handed to the builder's
   * conversation with the first message after the work finished (see send).
   */
  async sendDuringBuild(text, branch, { defaultBranch = null, attachments = [], live }) {
    if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
    this.dropPendingRuns(branch, 'the person wrote a new message instead');
    const chat = this.get(branch);
    // A new side session repeats the chat so far (the conversation before this build, and an earlier side session's).
    const earlier = chat.messages.filter((m) => m.role === 'user' || m.role === 'claude' || m.role === 'question');
    const issues = await this.issueNote(text);
    let github = null;
    try {
      github = (await this.github()) ?? null;
    } catch {
      /* treat as not on GitHub */
    }
    const issueOthers = this.openOthers().map((p) => p.name);
    const others = this.addTask && this.sendTask ? issueOthers : [];
    // The jobs of this chat (one started before this build, say), and the commands set up in it to run later still
    // running in their consoles, with their output so far.
    const jobs = this.jobsFor(branch);
    const running = this.runningConsoles(branch);
    this.jobs.markTold(jobs.filter((j) => j.fresh).map((j) => j.id));
    this.update(branch, {
      status: 'thinking',
      sideTurn: true,
      activity: THINKING,
      error: null,
      messages: [...chat.messages, { role: 'user', text, branch, at: Date.now(), duringBuild: true, ...(attachments.length ? { attachments } : {}), ...sawRunning([...runningJobs(jobs), ...running]) }],
    });
    const attached = attachmentsPrompt(this.dataDir, attachments, { intro: 'I attached these files to this message' });
    const hasFiles = attachments.length || earlier.some((m) => m.attachments?.length);
    const folder = chat.sideFolder ?? this.sideFolderFor(branch);
    fs.mkdirSync(folder, { recursive: true });

    const plan = [];
    if (chat.sideSessionId) plan.push({ resume: chat.sideSessionId });
    plan.push({ history: earlier.map((m) => (m.role === 'question' ? { role: 'claude', text: `[The builder asked earlier:] ${m.text}` } : m)) });
    const attempt = (i) => {
      const step = plan[i];
      const args = [
        '-p',
        '--add-dir', live.folder,
        ...(hasFiles ? ['--add-dir', attachmentsDir(this.dataDir)] : []),
        ...(jobs.length && this.jobs.textDir ? ['--add-dir', this.jobs.textDir] : []),
        '--output-format', 'stream-json',
        '--verbose',
        '--allowedTools', CHAT_TOOLS,
        '--disallowedTools', BLOCKED_TOOLS,
        '--append-system-prompt', duringBuildSystemPrompt({ branch, folder: live.folder, github, others, issueOthers }),
      ];
      if (step.resume) args.push('--resume', step.resume);
      const input = duringBuildPrompt({ text, branch, live, history: step.history ?? [], attached, taskList: this.taskList(), issues, own: ownNote(this.consoles.ownFor(branch, { chat: this.get(branch).id })), running: jobsNote(jobs) + runningNote(running) });
      this.run(branch, args, folder, input, {
        resumed: step.resume,
        onDone: async (outcome) => {
          if (!this.chats.has(branch)) return; // forgotten meanwhile
          if (outcome.ok) {
            // (No commands from here: they would run in the builder's folder.)
            const { replyText, added } = await this.replyParts(branch, outcome.text, { github, issueOthers, runs: false });
            if (!this.chats.has(branch)) return;
            this.update(branch, {
              status: 'idle',
              sideTurn: false,
              activity: null,
              error: null,
              sideSessionId: outcome.sessionId ?? step.resume ?? null,
              sideFolder: folder,
              messages: [
                ...this.get(branch).messages,
                ...(replyText || !added.length ? [{ role: 'claude', text: replyText, branch, at: Date.now(), duringBuild: true }] : []),
                ...added.map((m) => ({ ...m, duringBuild: true })),
              ],
            });
            this.save();
            this.checkLater();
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

  // ---- commands Claude asked to run (see chatRuns.js) ---------------------------------------------------------

  /** The chat message for a command Claude asked to run: it waits for the person (or runs, if always allowed). */
  runMessage(branch, command, turn = null, console = null, type = null) {
    // (`type`: where Claude said it runs; else guessed from the command, so the card can say it uses the desktop.)
    const kind = type ?? consoleTypeOf(command);
    return { role: 'run', id: newId(), command, status: 'asking', checking: true, output: '', branch, at: Date.now(), ...(turn ? { turn } : {}), ...(console ? { console } : {}), ...(kind && kind !== 'terminal' ? { consoleType: kind } : {}) };
  }

  /** The consoles of the chat about `branch` (its first one even before it is made), each with what runs in it, for Claude. */
  consolesFor(branch) {
    const open = this.consoles.terminalsOf(branch, { chat: this.get(branch).id });
    const list = open.length ? open : [{ id: null, name: 'Console' }];
    return list.map((t) => {
      const r = t.id ? this.consoles.busyTerminal(t.id) : null;
      // (A command the person typed themselves is named only where they let Claude see that console, and only when it
      // started while they did and they haven't switched it off since; see Consoles.setShare.)
      const running = r?.kind === 'own' ? (t.share && r.shared === true ? { ...r, own: true } : { hidden: true, startedAt: r.startedAt }) : r;
      return { name: t.name, running };
    });
  }

  /**
   * The console of the chat about `branch` a command goes to (see Consoles.pickTerminal; `named`: the one Claude
   * named): the chat's console on show, else a free one of the chat or a new one. And what its card says about it:
   * { terminal, fields }.
   */
  consoleFor(branch, named = null) {
    const { terminal, wanted, moved } = this.consoles.pickTerminal(branch, { named, chat: this.get(branch).id });
    return { terminal, fields: { terminal: terminal.id, consoleName: terminal.name, ...(moved && wanted ? { busyConsole: wanted.name } : {}) } };
  }

  /** The folder kept for running commands about a branch that isn't open anywhere. */
  ownRunFolder(branch) {
    return path.join(this.dataDir, 'worktrees', `run-${branch.replace(/[^\w.-]+/g, '_')}`);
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
   * environment left active from where Branch Space was started for uv, pixi and poetry.
   */
  envFor(folder) {
    const own = !!folder && !!this.repo?.path && path.resolve(folder) === path.resolve(this.repo.path);
    return envProcess(this.projectEnv(), process.env, { ownFolder: own });
  }

  async runFolder(branch) {
    const defaultBranch = this.get(branch).defaultBranch ?? null;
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
      if (head) await this.keepRunOutputs(branch);
      await this.checkout(folder, sha);
    }
    // The files and folders git doesn't keep that the person chose to bring along (.env, data/, …), so scripts work
    // here as in the project folder; what is there already is never overwritten (see bringAlong.js).
    // (Without the folder uv, pixi or poetry builds its own environment in, as for tasks: see withoutEnvFolder.)
    await bringAlong({ projectPath: this.repo.path, folder, items: withoutEnvFolder(readBringAlong(this.dataDir), this.projectEnv()) }).catch(() => null);
    return folder;
  }

  /**
   * Which folder the chat's commands would run in, like runFolder but without making or updating the branch's copy
   * (for saying where a command will run before it does).
   */
  async plannedRunFolder(branch) {
    const defaultBranch = this.get(branch).defaultBranch ?? null;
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
    const real = (p) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return path.resolve(p);
      }
    };
    return real(folder) === real(this.repo.path) ? 'project' : 'copy';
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

  /**
   * A command the person typed into a console's real terminal ended having made pictures (a plot, say): they show in
   * the chat the console belongs to (the terminal itself only names them). Claude isn't told of them this way.
   */
  ownMade(c) {
    const images = (c?.pictures ?? []).filter((p) => p.kind === 'image');
    if (!c?.inTerminal || !images.length || !c.branch) return;
    const t = this.consoles.terminal(c.terminal);
    const chat = this.chats.get(c.branch);
    if (!chat || !t || (t.chat ?? null) !== (chat.id ?? null)) return;
    chat.messages.push({ role: 'made', id: newId(), at: Date.now(), consoleId: c.id, terminal: t.id, consoleName: t.name, command: c.command, pictures: images });
    this.save();
    this.emit('chat', c.branch, this.viewOf(c.branch));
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
   * The consoles still running a command from `branch`'s chat as it is now (not a closed one's): one Claude asked for
   * and the person approved, or one set up there to run by itself. Their output is as of now (see runningNote).
   */
  runningConsoles(branch) {
    const chat = this.chats.get(branch);
    if (!chat) return [];
    // (Commands approved in the chat, and those set up in it to run by themselves once some work finished.)
    const ids = new Set(chat.messages.filter((m) => (m.role === 'run' || m.role === 'later') && m.status === 'running' && m.consoleId).map((m) => m.consoleId));
    const running = this.consoles.runningFor(branch).filter((c) => ids.has(c.id));
    // (A command in a real terminal: its output as of now, not as of the page's last update.)
    for (const c of running) if (c.inTerminal) this.consoles.syncRaw?.(c.id);
    return running;
  }

  /**
   * A command message from a chat that was closed, as it is now: one still running in its console stays running,
   * one that ended meanwhile says how (when the closed chat didn't hear it), one waiting for the person is skipped.
   */
  settledRun(m) {
    if (m.status === 'asking' || m.status === 'approved') return { ...m, status: 'skipped', checking: false, note: 'the chat was closed first', reported: false };
    if (m.status !== 'running') return m;
    if (m.jobId) {
      const j = this.jobs.get(m.jobId);
      if (j?.status === 'running') return m;
      if (j) return { ...m, ...this.jobFields(j), reported: true };
    }
    const c = m.consoleId ? this.consoles.items.get(m.consoleId) : null;
    if (c?.status === 'running') return m;
    if (c) return { ...m, ...this.endedFields(c), reported: true };
    return { ...m, status: 'stopped', stopping: false, note: 'the app stopped while it ran', endedAt: m.endedAt ?? Date.now(), reported: true };
  }

  /**
   * Commands still waiting for the person become skipped (the chat goes on without them). `approved`: also those
   * approved but waiting for the command before them (the chat is being closed).
   */
  dropPendingRuns(branch, note = 'the chat went on without it', { approved = false } = {}) {
    for (const m of this.runs(branch)) {
      if (m.status === 'asking' || (approved && m.status === 'approved')) this.patchRun(branch, m.id, { status: 'skipped', checking: false, note, reported: false }, { quiet: true });
    }
  }

  /**
   * Move the chat's commands along, in the order Claude asked for them: look at new ones (may they be always allowed?
   * are they?) and start each approved one whose earlier commands from the same reply have finished. Claude hears how
   * they went with the person's next message (see jobsNote), never by itself.
   */
  async nextRun(branch) {
    if (!this.chats.has(branch)) return;
    const pending = this.runs(branch).filter((m) => m.status === 'asking' || m.status === 'approved');
    let folder = null;
    if (pending.some((m) => m.checking)) {
      try {
        folder = await this.runFolder(branch);
      } catch (err) {
        for (const m of pending) this.patchRun(branch, m.id, { status: 'failed', checking: false, error: `Couldn't open the branch to run it: ${err.message}`, endedAt: Date.now() }, { quiet: true });
        this.emit('chat', branch, this.viewOf(branch));
        this.save();
        return;
      }
      // (When the folder is on another branch than the chat, even an always allowed command asks first.)
      const mismatch = await this.folderMismatchFor(branch, folder);
      for (const m of pending.filter((p) => p.checking)) {
        const check = checkCommand(m.command, folder);
        const auto = check.simple && this.allowed.has(m.command) && !mismatch;
        this.patchRun(branch, m.id, { checking: false, canAlways: check.simple, why: check.why, mismatch, where: this.runWhereOf(folder), ...(auto ? { status: 'approved', auto: true } : {}) }, { quiet: true });
      }
      this.emit('chat', branch, this.viewOf(branch));
      this.save();
    }
    // The first command of each reply that hasn't finished: started when approved (and not starting already).
    const firsts = new Map();
    for (const m of this.runs(branch)) {
      const turn = m.turn ?? '';
      if (!firsts.has(turn) && ['asking', 'approved', 'running'].includes(m.status)) firsts.set(turn, m);
    }
    for (const m of firsts.values()) {
      if (m.status === 'approved' && !m.starting) await this.startRun(branch, m, folder);
    }
  }

  /** The person approved a command (`always`: and wants that exact command to run without asking from now on). */
  async approveRun(branch, id, { always = false } = {}) {
    const m = this.runs(branch).find((r) => r.id === id);
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (m.status !== 'asking') throw new Error('That command was already dealt with');
    if (m.checking) throw new Error('Still getting it ready, try again in a moment');
    // (It would run in the folder Claude is building in.)
    if (await this.liveWork(branch)) throw new Error('Claude is working on this branch right now. Commands can run again once it has finished.');
    // The folder may have moved to another branch since the card was shown: then the person is asked again.
    let folder = null;
    try {
      folder = await this.runFolder(branch);
    } catch {
      /* startRun says so */
    }
    const mismatch = folder ? await this.folderMismatchFor(branch, folder) : null;
    if (!sameMismatch(mismatch, m.mismatch)) {
      this.patchRun(branch, id, { mismatch, ...(folder ? { where: this.runWhereOf(folder) } : {}) });
      this.save();
      if (mismatch) throw new Error('The project folder has just been moved to another branch. Read the warning on the card and choose again.');
    }
    if (always) {
      if (!m.canAlways) throw new Error(`This command can't be always allowed: ${m.why ?? 'it is asked about every time'}`);
      this.allowed.add(m.command);
    }
    this.patchRun(branch, id, { status: 'approved', always: !!always });
    this.save();
    await this.nextRun(branch);
    return this.viewOf(branch);
  }

  /**
   * The person changed a command Claude asked to run, before running it. The new command is looked at again (may it
   * be always allowed? where does the folder stand?) and still waits for the person; Claude later hears what it was
   * changed from (`suggested`: Claude's own, kept through several changes).
   */
  async editRun(branch, id, text) {
    const command = editedCommand(text);
    const find = () => this.runs(branch).find((r) => r.id === id);
    const m = find();
    if (!m) throw new Error('That command isn\'t in the chat any more');
    if (m.status !== 'asking') throw new Error('That command was already dealt with');
    if (m.checking) throw new Error('Still getting it ready, try again in a moment');
    if (command === m.command) return this.viewOf(branch);
    let folder = null;
    try {
      folder = await this.runFolder(branch);
    } catch {
      /* startRun says so when it runs */
    }
    const mismatch = folder ? await this.folderMismatchFor(branch, folder) : m.mismatch ?? null;
    const check = folder ? checkCommand(command, folder) : { simple: false, why: 'the folder it runs in couldn\'t be looked at' };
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
    this.patchRun(branch, id, { status: 'skipped', checking: false, reported: false });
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

  /** The consoles of the commands `id` names in `branch`'s chat (a command or its console), else all running there. */
  consolesOf(branch, id = null) {
    const runs = this.runs(branch).filter((m) => m.status === 'running' && m.consoleId);
    const picked = id ? runs.filter((m) => m.id === id || m.consoleId === id) : runs;
    return picked.map((m) => m.consoleId);
  }

  /**
   * Stop a command running from `branch`'s chat (`id`: the command or its console; all of them when left out) as
   * Ctrl+C would: it may take its time to finish up, and is shown as stopping until it ends. See forceStopRun.
   */
  stopRun(branch, id = null) {
    for (const j of this.jobsOf(branch, id)) this.jobs.stop(j);
    for (const c of this.consolesOf(branch, id)) this.consoles.stop(c);
  }

  /** End a command running from `branch`'s chat at once, for when it doesn't stop by itself after Stop. */
  forceStopRun(branch, id = null) {
    for (const j of this.jobsOf(branch, id)) this.jobs.force(j);
    for (const c of this.consolesOf(branch, id)) this.consoles.force(c);
  }

  /** The person no longer wants `command` to run without asking. */
  forgetAllowed(command) {
    this.allowed.remove(command);
    for (const [branch, chat] of this.chats) {
      if (chat.messages.some((m) => m.role === 'run' && m.auto && sameCommand(m.command) === sameCommand(command))) this.emit('chat', branch, this.viewOf(branch));
    }
  }

  /**
   * The person typed `command` into one of the consoles of the chat about `branch` (`terminal`, or the chat's first
   * when left out): run it there as their own (see Consoles.runOwn), in the branch's folder as the chat's commands are
   * (the project's folder for the main line, `defaultBranch`). Claude hears of it unless the person switched that off
   * for the console.
   */
  async runOwn(branch, { terminal = null, command, defaultBranch = null } = {}) {
    if (!branch) throw new Error('Which branch is the console for?');
    const t = terminal ? this.consoles.mustTerminal(terminal) : this.consoles.firstTerminal(branch, { chat: this.consoleChat(branch) });
    if (t.branch !== branch) throw new Error('That console belongs to another branch');
    if (!String(command ?? '').trim()) throw new Error('Type a command first');
    if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
    // (While something runs in the branch's own copy, it isn't made afresh under it: see runFolder.)
    let folder;
    try {
      folder = await this.runFolder(branch);
    } catch (err) {
      throw new Error(`Couldn't open the branch to run it: ${err.message}`);
    }
    return this.consoles.runOwn({ terminal: t.id, command, folder, env: { ...process.env, ...this.envFor(folder) } });
  }

  /**
   * Open the full terminal of a console of `branch` (`terminal`, or its chat's first), or find the one open there already
   * (see Consoles.openFull): the person's shell in a real terminal of `cols` × `rows`, in the branch's folder as their
   * own commands are (the project's folder for the main line). Resolves with { session, fresh, terminal }.
   */
  async fullTerminal(branch, { terminal = null, cols, rows, defaultBranch = null } = {}) {
    if (!branch) throw new Error('Which branch is the console for?');
    const t = terminal ? this.consoles.mustTerminal(terminal) : this.consoles.firstTerminal(branch, { chat: this.consoleChat(branch) });
    if (t.branch !== branch) throw new Error('That console belongs to another branch');
    if (this.consoles.usesShell(t)) return this.consoleShell(branch, t, { cols, rows, defaultBranch });
    const open = this.consoles.fullOf(t.id);
    if (open) return { session: open, fresh: false, terminal: t.id };
    const why = this.consoles.fullUnavailable();
    if (why) throw new Error(why);
    if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
    let folder;
    try {
      folder = await this.runFolder(branch);
    } catch (err) {
      throw new Error(`Couldn't open the branch for the terminal: ${err.message}`);
    }
    const opened = this.consoles.openFull({ terminal: t.id, folder, env: { ...process.env, ...this.envFor(folder) }, cols, rows });
    return { ...opened, terminal: t.id };
  }

  /**
   * Console `t`'s real terminal (where consoles are real terminals, see Consoles.openShell), opened when it isn't yet:
   * the person's shell in the branch's folder (the project's folder for the main line), shared with Claude's commands.
   * A console of a closed branch shows what its terminal showed last. Resolves with { session, fresh, terminal, live }.
   */
  async consoleShell(branch, t, { cols, rows, defaultBranch = null } = {}) {
    const open = this.consoles.shellOf(t.id);
    if (open) return { session: open, fresh: false, terminal: t.id, live: true };
    const last = this.consoles.endedShell(t.id);
    if (t.gone) return { session: endedSession(last), fresh: false, terminal: t.id, live: true };
    if (defaultBranch) this.get(branch).defaultBranch = defaultBranch;
    let folder;
    try {
      folder = await this.runFolder(branch);
    } catch (err) {
      throw new Error(`Couldn't open the branch for the console: ${err.message}`);
    }
    const opened = this.consoles.openShell({ terminal: t.id, folder, env: { ...process.env, ...this.envFor(folder) }, cols, rows });
    return { ...opened, terminal: t.id, live: true };
  }

  /**
   * Start an approved command as a job of its own (see chatJobs.js): the chat's card shows it, with its live output,
   * and the person can type to it there.
   */
  async startRun(branch, m, folder = null) {
    this.patchRun(branch, m.id, { starting: true }, { quiet: true });
    try {
      folder = folder ?? (await this.runFolder(branch));
    } catch (err) {
      this.patchRun(branch, m.id, { status: 'failed', starting: false, error: `Couldn't open the branch to run it: ${err.message}`, endedAt: Date.now() });
      this.save();
      return this.nextRun(branch);
    }
    const mismatch = await this.folderMismatchFor(branch, folder);
    const now = this.runs(branch).find((r) => r.id === m.id);
    if (!now || now.status !== 'approved') return;
    const where = this.runWhereOf(folder);
    const chat = this.get(branch);
    // (Marked as running with its job at once: a job that can't start ends straight after, see jobEnded.)
    const j = this.jobs.start({
      command: now.command,
      folder,
      env: { ...process.env, ...this.envFor(folder) },
      branch,
      chat: { id: chat.id, branch },
      runId: m.id,
      name: now.console ?? null,
      type: now.consoleType ?? null,
      where,
      mismatch,
    });
    this.patchRun(branch, m.id, { status: 'running', starting: false, jobId: j.id, startedAt: j.startedAt, folder, where, mismatch, output: '', truncated: false, consoleType: j.type, ...(j.name ? { jobName: j.name } : {}) });
    this.save();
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
      startedAt: j.startedAt,
      endedAt: j.endedAt,
    };
  }

  /**
   * A job of a chat has ended (`j`). Its chat, if still open, says how on the card, and the next command from the same
   * reply may start; Claude hears of it with the person's next message (see jobsNote). A chat closed meanwhile only
   * notes it, so it shows when reopened.
   */
  jobEnded(j) {
    const branch = j.chat?.branch ?? j.branch;
    const chat = branch ? this.chats.get(branch) : null;
    const m = chat?.messages.find((x) => x.role === 'run' && x.id === j.runId);
    if (m && (!j.chat?.id || chat.id === j.chat.id)) {
      this.patchRun(branch, m.id, { ...this.jobFields(j), reported: false });
      this.save();
      this.nextRun(branch).catch((err) => this.update(branch, { error: err.message }));
      return;
    }
    const closed = this.archive.find((a) => a.id === j.chat?.id);
    if (!closed) return;
    closed.messages = closed.messages.map((x) => (x.role === 'run' && x.id === j.runId ? { ...x, ...this.jobFields(j), reported: true } : x));
    this.saveArchive();
  }

  /**
   * The jobs of the chat about `branch`, oldest first, as jobsNote takes them: with their output as of now (only the
   * latest ones'), the file with all of it, and whether Claude has heard how they ended.
   */
  jobsFor(branch) {
    const list = this.jobs.forChat(this.chats.get(branch)?.id);
    const runs = this.runs(branch);
    return list.map((j, i) => {
      const latest = i >= list.length - NOTE_JOBS;
      // (How its card came to run it: changed by the person, or always allowed.)
      const m = runs.find((r) => r.jobId === j.id);
      return {
        ...j, text: latest ? this.jobs.tailText(j.id) : '', file: this.jobs.writeText(j.id), fresh: j.status !== 'running' && !j.told,
        suggested: m?.suggested ?? null, auto: !!m?.auto,
      };
    });
  }

  /** How a console's command ended, for its chat message. */
  endedFields(c) {
    return {
      status: c.status,
      stopping: false,
      starting: false,
      consoleId: c.id,
      exitCode: c.exitCode ?? null,
      ...(c.error ? { error: c.error } : {}),
      ...(c.note ? { note: c.note } : {}),
      output: c.output ?? '',
      truncated: !!c.truncated,
      pictures: c.pictures ?? [],
      ...(c.passwordCancelled ? { passwordCancelled: true } : {}),
      startedAt: c.startedAt,
      endedAt: c.endedAt,
    };
  }

  /**
   * A command Claude asked for has ended in its console (`c`). Its chat, if still open, hears how, and Claude gets the
   * results once nothing from the same reply waits or runs (after its reply, if it is replying). A chat closed
   * meanwhile only notes it, so it shows when reopened.
   */
  runEnded(c) {
    const branch = c.chat?.branch ?? c.branch;
    const chat = branch ? this.chats.get(branch) : null;
    const m = chat?.messages.find((x) => x.role === 'run' && x.id === c.runId);
    if (m && (!c.chat?.id || chat.id === c.chat.id)) {
      this.patchRun(branch, m.id, { ...this.endedFields(c), reported: false });
      this.save();
      this.nextRun(branch).catch((err) => this.update(branch, { error: err.message }));
      return;
    }
    const closed = this.archive.find((a) => a.id === c.chat?.id);
    if (!closed) return;
    closed.messages = closed.messages.map((x) => (x.role === 'run' && x.id === c.runId ? { ...x, ...this.endedFields(c), reported: true } : x));
    this.saveArchive();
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
    }
    const cannot = (error) => ({ ...base, status: 'failed', exitCode: null, error });
    if (!wait) return cannot('Claude didn\'t say what it should wait for, so it can\'t be set up. Ask Claude again.');
    if (wait === 'work' && !(await this.isWorking(branch))) {
      return cannot('Claude isn\'t working on this branch right now, so there is no work to wait for.');
    }
    if (wait === 'command') {
      const run = newRuns.at(-1) ?? this.runs(branch).filter((m) => ['asking', 'approved', 'running'].includes(m.status)).at(-1);
      if (!run) return cannot('No command is running or waiting in this chat, so there is nothing to wait for.');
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

  /** Stop a queued command that is running (in its console), as Ctrl+C would; forceStopLater ends it at once. */
  stopLater(branch, id) {
    const run = this.laters.get(id);
    if (!run || run.branch !== branch) return this.viewOf(branch);
    this.consoles.stop(run.consoleId);
    return this.viewOf(branch);
  }

  forceStopLater(branch, id) {
    const run = this.laters.get(id);
    if (!run || run.branch !== branch) return this.viewOf(branch);
    this.consoles.force(run.consoleId);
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
        // (The command it waits for may have been in a chat closed since: its console still says how it went.)
        const run = m.wait === 'command' ? this.runs(branch).find((r) => r.id === m.afterRun) ?? this.consoles.byRun(m.afterRun) : null;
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

  /** Run a queued command whose time has come, in the chat's folder, in a console of its own. */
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
    const { terminal, fields } = this.consoleFor(branch);
    this.patchLater(branch, id, { folder, where, mismatch, ...fields });
    const c = await this.consoles.start({
      command: m.command,
      folder,
      env: { ...process.env, ...this.envFor(folder) },
      branch,
      chat: { id: this.get(branch).id, branch },
      kind: 'later',
      laterId: id,
      where,
      mismatch,
      terminal: terminal.id,
      type: m.consoleType ?? null,
    });
    if (this.findLaterOrNull(branch, id)?.status === 'running' && c.status === 'running') {
      this.laters.set(id, { branch, consoleId: c.id });
      this.patchLater(branch, id, { consoleId: c.id, startedAt: c.startedAt });
      this.save();
    }
  }

  findLaterOrNull(branch, id) {
    return (this.chats.get(branch)?.messages ?? []).find((x) => x.role === 'later' && x.id === id) ?? null;
  }

  /** A command set up to run later has ended in its console (`c`): its card in the chat says how. */
  laterEnded(c) {
    this.laters.delete(c.laterId);
    const branch = c.chat?.branch ?? c.branch;
    if (!branch || !this.findLaterOrNull(branch, c.laterId)) return;
    const { output, truncated, pictures, passwordCancelled, ...how } = this.endedFields(c);
    this.patchLater(branch, c.laterId, { ...how, output, truncated, pictures });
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
   * What Claude in the chat is told about the project's GitHub issues with a message (see GithubOverview.issueNote):
   * '' when that isn't set up or can't be found out, so the chat works as before.
   */
  async issueNote(text) {
    if (!this.issuesOpt) return '';
    try {
      return String((await this.issuesOpt(String(text ?? ''))) ?? '');
    } catch {
      return '';
    }
  }

  /** This project's task list as Claude in the chat is told about it (none when it can't be read or edited). */
  taskList() {
    if (!this.editTask) return [];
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
  taskEditMessage(branch, { id, title = '', prompt = '' }) {
    const before = this.taskList().find((t) => t.id === String(id));
    const name = title || before?.title || `Task ${id}`;
    try {
      if (!before) throw new Error('There is no such task on the task list.');
      // (A new description alone would otherwise give the task a new title made from it.)
      const task = this.editTask(String(id), { ...(prompt ? { prompt } : {}), title: title || before.title });
      return { role: 'task', edited: true, taskId: task.id, title: task.title, prompt: task.prompt, text: `Changed the task "${task.title}" on the task list`, branch, at: Date.now() };
    } catch (err) {
      return { role: 'task', edited: true, error: err.message, taskId: before?.id, title: name, prompt, text: `Could not change the task "${name}": ${err.message}`, branch, at: Date.now() };
    }
  }

  /**
   * Put a task Claude was asked to add on the task list, or on another open project's list when Claude named one
   * (`project`, as the person asked); the chat message that says how it went, and where it went.
   */
  async taskMessage(branch, { title, prompt, project = '' }) {
    const wanted = String(project ?? '').trim();
    const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
    let to = null;
    try {
      // The files attached in the conversation go with the task, so the Claude that builds it can see them too.
      const files = allAttachments(...(this.chats.get(branch)?.messages ?? []).map((m) => m.attachments ?? []));
      if (wanted && !(this.name && same(wanted, this.name))) {
        to = this.openOthers().find((p) => same(p.name, wanted)) ?? null;
        if (!to || !this.sendTask) throw new Error(`${wanted} isn't open in Branch Space. Open it first, then ask again.`);
        const task = await this.sendTask({ to, title, prompt, attachments: files });
        const project = { id: to.id, name: to.name };
        return { role: 'task', taskId: task.id, title: task.title, prompt: task.prompt, project, text: `Added the task "${task.title}" to ${to.name}'s task list`, branch, at: Date.now() };
      }
      const task = this.addTask({ title, prompt, base: branch, ...(files.length ? { attachments: files } : {}) });
      return { role: 'task', taskId: task.id, title: task.title, prompt: task.prompt, text: `Added the task "${task.title}" to the task list`, branch, at: Date.now() };
    } catch (err) {
      const where = to ? ` to ${to.name}'s task list` : '';
      return { role: 'task', error: err.message, title, prompt, ...(to ? { project: { id: to.id, name: to.name } } : {}), text: `Could not add the task "${title || 'Task'}"${where}: ${err.message}`, branch, at: Date.now() };
    }
  }

  fail(branch, error) {
    this.children.delete(branch);
    if (!this.chats.has(branch)) return; // forgotten meanwhile
    this.update(branch, { status: 'idle', sideTurn: false, activity: null, error });
    this.save();
  }

  /** Run one `claude -p` turn; calls `onDone({ ok, text, sessionId } | { stopped } | { error })`. */
  run(branch, args, cwd, input, { resumed, onDone }) {
    let child;
    try {
      child = spawnClaude(args, { cwd, input, env: this.envFor(cwd), bin: this.bin, use: 'chat', project: this.repo?.path ?? null });
    } catch (err) {
      return onDone({ error: `Could not start Claude: ${err.message}` });
    }
    this.children.set(branch, child);

    let result = null;
    let isError = false;
    let sessionId = null;
    let stderr = '';
    let startError = null;
    eachLine(child.stdout, (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.session_id) sessionId = ev.session_id;
      if (ev.type === 'assistant') {
        for (const part of ev.message?.content ?? []) {
          if (part.type === 'tool_use' && this.chats.has(branch)) this.update(branch, { activity: `Looking at ${describeTool(part)}` });
        }
      } else if (ev.type === 'user') {
        // A step finished (its result came back): Claude thinks again, so the chat shows its thinking words.
        const content = ev.message?.content;
        const finished = Array.isArray(content) && content.some((part) => part?.type === 'tool_result');
        if (finished && this.chats.has(branch) && this.get(branch).activity !== THINKING) this.update(branch, { activity: THINKING });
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
    child.on('close', (code, signal) => {
      this.children.delete(branch);
      if (startError) return onDone({ error: `Could not start Claude: ${startError.message}` });
      if (signal && result == null) return onDone({ stopped: true });
      if (result == null || isError || code !== 0) {
        return onDone({ error: (isError && result) || stderr.trim() || `Claude stopped unexpectedly (exit code ${code})`, resumed });
      }
      onDone({ ok: true, text: String(result).trim(), sessionId });
    });
  }
}
