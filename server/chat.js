import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { spawnClaude, eachLine, describeTool } from './claude.js';
import { extractObject } from './tasks.js';
import { allAttachments, attachmentsDir, attachmentsPrompt } from './attachments.js';

// Claude may look at the project (and the web) while chatting, but never change anything.
const CHAT_TOOLS = 'Read,Glob,Grep,WebSearch,WebFetch';
// Claude Code's own to-do tools are blocked too: they are not Branch Space's task list (see taskHowTo).
const BLOCKED_TOOLS = 'Bash,Edit,Write,NotebookEdit,MultiEdit,Task,TodoWrite,TaskCreate,TaskUpdate,TaskList,TaskGet,TaskStop';
const MAX_MESSAGE = 20000;
// When a conversation can't be continued directly, at most this much of it is repeated to Claude.
const MAX_TRANSCRIPT = 30000;
const MAX_CONTEXT = 6000;
// How many closed conversations are kept to look back at.
const MAX_ARCHIVE = 50;

/**
 * How Claude puts a task on Branch Space's task list from the chat: a ```task block in its reply, which the app
 * takes out and adds (see takeTasks).
 */
export function taskHowTo(branch) {
  return [
    'Branch Space has a task list: each task is later built by a separate Claude session, on a new branch made from',
    `\`${branch}\`, and that session will NOT see this chat. When the person asks you to create, start or add a task (or`,
    'clearly agrees to your offer to add one), add it by putting this block in your reply, one block per task:',
    '\n```task\nTitle: <a short title, under 60 characters>\n<the task: a clear, self-contained description of what',
    'to build or change, including the decisions made in this chat that matter, written so someone who has not seen',
    'the chat can do it; leave out the chit-chat and ideas that were dropped>\n```\n',
    'The app takes the block out of your reply and puts the task on the list, so also say in a sentence what you added.',
    'This works in every chat, about any branch, even though you cannot change files here.',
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
    'about Branch Space) is not for this: offer to add a task instead.',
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

/** Standing instructions for every turn of the chat (`asking`: the question the work is paused on, if any). */
export function chatSystemPrompt({ branch, defaultBranch, asking = null }) {
  return [
    'You are chatting with the owner of this software project inside Branch Space, an app where Claude builds each',
    'feature on its own branch. In this chat nothing gets built: the person wants to talk about this branch, toy',
    'around with ideas, think out loud and hear your honest opinion before (or instead of) asking for any work.',
    `The current folder holds the project as it is on branch \`${branch}\`${branch === defaultBranch ? ' (the main line)' : ''}.`,
    'Read files when it helps you give a grounded answer, but do not change anything and do not offer to make changes',
    'yourself: if an idea is worth building, say so and describe it in a sentence or two.',
    taskHowTo(branch),
    issueHowTo(),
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
 * Take the tasks Claude asked to add (```task blocks: a "Title: …" line, then the description; or JSON with
 * title/description) out of a reply. Returns { text: the reply without them, tasks: [{ title, prompt }] }.
 */
export function takeTasks(reply) {
  const tasks = [];
  const text = String(reply ?? '').replace(/```task[^\n]*\n([\s\S]*?)(?:```|$)/g, (whole, body) => {
    let title = '';
    let prompt = '';
    const json = body.trim().startsWith('{') ? extractObject(body) : null;
    if (json) {
      title = String(json.title ?? '').trim();
      prompt = String(json.description ?? json.prompt ?? json.task ?? '').trim();
    } else {
      const lines = body.split('\n');
      const at = lines.findIndex((l) => /^\s*\**title\**\s*:/i.test(l));
      if (at >= 0) {
        title = lines[at].replace(/^\s*\**title\**\s*:\s*/i, '').replace(/\*\*/g, '').trim();
        lines.splice(at, 1);
      }
      prompt = lines.join('\n').replace(/^\s*(description|task)\s*:\s*/i, '').trim();
    }
    if (!prompt) return whole; // not a usable task: leave it in the reply for the person to see
    tasks.push({ title, prompt });
    return '';
  });
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), tasks };
}

/**
 * Take the issues for Branch Space Claude wrote (```issue blocks: a "Title: …" line, then the text) out of a reply.
 * Returns { text: the reply without them, issues: [{ title, body }] }.
 */
export function takeIssues(reply) {
  const issues = [];
  const text = String(reply ?? '').replace(/```issue[^\n]*\n([\s\S]*?)(?:```|$)/g, (whole, inner) => {
    const lines = inner.split('\n');
    const at = lines.findIndex((l) => /^\s*\**title\**\s*:/i.test(l));
    let title = '';
    if (at >= 0) {
      title = lines[at].replace(/^\s*\**title\**\s*:\s*/i, '').replace(/\*\*/g, '').trim();
      lines.splice(at, 1);
    }
    const body = lines.join('\n').replace(/^\s*(body|description)\s*:\s*/i, '').trim();
    if (!body && !title) return whole;
    issues.push({ title: title.slice(0, 200), body });
    return '';
  });
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), issues };
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * The text sent to Claude for one turn.
 * - `fromBuild`: this is the first message, continuing the Claude session that built the branch.
 * - `build`: what Claude was asked to do on the branch and what it reported, for when that session can't be continued.
 * - `history`: the conversation so far, repeated when it can't be continued directly.
 * - `asking`: the question the work is paused on ({ question }), if any: the first message then says the person
 *   wants to talk it over before answering (the standing instructions say the rest, see askingNote).
 * - `continuesBuild`: the conversation goes on in the Claude session that built the branch. That session remembers
 *   working as a builder, so each message repeats how tasks are added from the chat; without this, Claude there
 *   tends to answer that it can't add tasks.
 */
export function turnPrompt({ text, branch, fromBuild = false, build = null, history = [], continuesBuild = fromBuild, attached = '', asking = null }) {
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
    parts.push(`(We are now in Branch Space's chat about this branch. ${taskHowTo(branch)} ${issueHowTo()})\n`);
  }
  // (A continued build session already knows what was built.)
  if (!fromBuild && build?.task) {
    const lines = [`Some background: Claude built branch \`${branch}\` earlier. It was asked to:\n${clip(build.task, MAX_CONTEXT)}`];
    if (build.summary) lines.push(`When it finished it reported:\n${clip(build.summary, MAX_CONTEXT)}`);
    parts.push(`${lines.join('\n\n')}\n\n---\n`);
  }
  if (history.length) {
    const said = (m) => {
      if (m.role === 'task') return `(${m.text})`;
      if (m.role === 'issue') return `(Wrote an issue for Branch Space, for the person to check and send: "${m.title}")`;
      if (m.role === 'question') {
        const answer = m.answeredAt ? (m.decided ? ' (The person let Claude decide.)' : ` (The person answered: ${m.answer})`) : '';
        return `[Claude, working on the branch, stopped to ask:] ${m.text}${answer}`;
      }
      const files = m.attachments?.length ? ` (attached: ${m.attachments.map((a) => a.name).join(', ')})` : '';
      return `${m.text}${files}`;
    };
    let transcript = history.map((m) => `${m.role === 'user' ? 'Person' : m.role === 'question' ? 'Builder' : 'You'}: ${said(m)}`).join('\n\n');
    if (transcript.length > MAX_TRANSCRIPT) transcript = `…${transcript.slice(-MAX_TRANSCRIPT)}`;
    parts.push(`Our conversation so far:\n\n${transcript}\n\n---\n`);
  }
  if (attached) parts.push(`(${attached})\n`);
  parts.push(text || '(See the attached files.)');
  return parts.join('\n');
}

const emptyChat = (branch) => ({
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
 * work, and later ones continue the conversation.
 *
 * Options:
 * - `buildSession(branch)`: `{ sessionId, folder, task, summary }` for the Claude work that made the branch, or null.
 * - `folderFor(branch)`: the folder to chat in when there is no such session.
 * - `busy(branch)`: a reason the branch can't be chatted about right now (Claude is building it), or null.
 * - `addTask({ title, prompt, base })`: put a task Claude was asked to add on the task list; returns the task.
 * - `asking(branch)`: `{ question }` while the work on the branch is paused on a question Claude asked, or null.
 *   The question is a message in the chat (see askQuestion); the person may talk it over there, and their messages
 *   never count as the answer (that goes through Jobs.answer, with questionTalk).
 *
 * Emits 'chat' with (branch, view) whenever a conversation changes, and 'archive' with the list of closed
 * conversations (see archiveView) when that changes.
 */
export class Chats extends EventEmitter {
  constructor(repo, dataDir, { bin, buildSession = () => null, folderFor, busy = () => null, addTask = null, asking = () => null } = {}) {
    super();
    this.repo = repo;
    this.dataDir = dataDir;
    this.bin = bin;
    this.buildSession = buildSession;
    this.folderFor = folderFor ?? ((branch) => path.join(dataDir, 'worktrees', `chat-${branch.replace(/[^\w.-]+/g, '_')}`));
    this.busy = busy;
    this.addTask = addTask;
    this.asking = asking;
    this.file = path.join(dataDir, 'chats.json');
    this.archiveFile = path.join(dataDir, 'chat-archive.json');
    this.chats = new Map(); // branch -> state
    this.archive = []; // closed conversations ("New chat"), newest first: { id, closedAt, ...state }
    this.children = new Map(); // branch -> running claude
    fs.mkdirSync(path.join(dataDir, 'worktrees'), { recursive: true });
    this.load();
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
      if (chat.status === 'thinking') {
        Object.assign(chat, { status: 'idle', activity: null, error: 'Interrupted when the app restarted. Send your message again.' });
      }
      this.chats.set(branch, chat);
    }
    try {
      const archive = JSON.parse(fs.readFileSync(this.archiveFile, 'utf8'));
      if (Array.isArray(archive)) this.archive = archive.filter((c) => c?.id && c.branch && c.messages?.length);
    } catch {
      /* none yet */
    }
  }

  save() {
    const all = {};
    for (const [branch, chat] of this.chats) if (chat.messages.length || chat.sessionId) all[branch] = chat;
    fs.writeFileSync(this.file, JSON.stringify(all, null, 2));
  }

  saveArchive() {
    fs.writeFileSync(this.archiveFile, JSON.stringify(this.archive, null, 2));
    this.emit('archive', this.archiveView());
  }

  /**
   * The closed conversations, newest first, as the browser lists them: which branch, when it was closed, how it
   * started and how many messages it has (the messages themselves come back when one is reopened).
   */
  archiveView() {
    return this.archive.map((c) => {
      const first = c.messages.find((m) => m.role === 'user');
      return {
        id: c.id,
        branch: c.branch,
        closedAt: c.closedAt,
        startedAt: c.messages[0]?.at ?? null,
        preview: clip(String(first?.text ?? c.messages[0]?.text ?? ''), 140),
        count: c.messages.filter((m) => m.role !== 'task' && m.role !== 'issue').length,
        tasks: c.messages.filter((m) => m.role === 'task' && !m.error).length,
      };
    });
  }

  /** Put the conversation about `branch` (if it has any messages) among the closed ones. */
  close(branch) {
    const chat = this.chats.get(branch);
    if (!chat?.messages.length) return;
    const { status, activity, ...rest } = chat;
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.archive = [{ ...rest, id, closedAt: Date.now() }, ...this.archive].slice(0, MAX_ARCHIVE);
  }

  /** What the browser gets for one branch (the Claude session id stays on the server). */
  viewOf(branch) {
    const { sessionId, folder, buildUnavailable, ...rest } = this.chats.get(branch) ?? emptyChat(branch);
    return rest;
  }

  /** Every branch's conversation, by branch. */
  view() {
    return Object.fromEntries([...this.chats.keys()].map((b) => [b, this.viewOf(b)]));
  }

  isThinking(branch) {
    return this.chats.get(branch)?.status === 'thinking';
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

  /** Start over with an empty conversation about `branch`; the old one is kept among the closed ones. */
  reset(branch) {
    if (this.isThinking(branch)) throw new Error('Wait for Claude to finish replying, or stop it first');
    // A question Claude still waits on comes along into the new chat, so it can be answered there.
    const waiting = this.waitingQuestion(branch);
    this.close(branch);
    this.chats.delete(branch);
    if (waiting) this.chats.set(branch, { ...emptyChat(branch), messages: [{ ...waiting }] });
    this.save();
    this.saveArchive();
    this.emit('chat', branch, this.viewOf(branch));
  }

  /**
   * Go back to a closed conversation: it becomes its branch's chat again, and Claude carries on from where it was.
   * The branch's current conversation, if it has messages, is closed in its place. Returns the branch.
   */
  reopen(id) {
    const at = this.archive.findIndex((c) => c.id === id);
    if (at < 0) throw new Error('That conversation isn\'t there any more');
    const { id: _id, closedAt, ...saved } = this.archive[at];
    const { branch } = saved;
    if (this.isThinking(branch)) throw new Error('Claude is replying in the chat about this branch. Wait for it to finish, or stop it first.');
    this.archive.splice(at, 1);
    const waiting = this.waitingQuestion(branch);
    this.close(branch);
    const chat = { ...emptyChat(branch), ...saved, status: 'idle', activity: null };
    // A question Claude still waits on stays in the chat on show, so it can be answered there.
    if (waiting && !chat.messages.some((m) => m.role === 'question' && m.askedAt === waiting.askedAt)) {
      chat.messages = [...chat.messages, { ...waiting }];
    }
    this.chats.set(branch, chat);
    this.save();
    this.saveArchive();
    this.emit('chat', branch, this.viewOf(branch));
    return branch;
  }

  /** Delete a closed conversation for good. */
  removeClosed(id) {
    this.archive = this.archive.filter((c) => c.id !== id);
    this.saveArchive();
  }

  /** Stop Claude mid-reply. */
  stop(branch) {
    this.children.get(branch)?.kill('SIGTERM');
  }

  /** Drop the conversation about `branch` (the branch was removed). Returns it, for undo. */
  forget(branch) {
    const chat = this.chats.get(branch);
    if (!chat) return null;
    this.stop(branch);
    this.chats.delete(branch);
    this.save();
    return chat;
  }

  /** Put back a conversation dropped with forget(). */
  restore(chat) {
    if (!chat || this.chats.has(chat.branch)) return;
    this.chats.set(chat.branch, { ...chat, status: 'idle', activity: null });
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
      await this.repo.run(['worktree', 'remove', '--force', folder], { allowFail: true });
      fs.rmSync(folder, { recursive: true, force: true });
    }
    await this.repo.run(['worktree', 'prune'], { allowFail: true });
  }

  /** Send a message about `branch`. Resolves once Claude has started; listen for 'chat' events for the reply. */
  async send(text, branch, { defaultBranch, attachments = [] } = {}) {
    text = String(text ?? '').trim();
    if (!text && !attachments.length) throw new Error('Type a message first');
    if (text.length > MAX_MESSAGE) throw new Error('That message is too long');
    if (this.isThinking(branch)) throw new Error('Claude is still replying to your last message');
    const busy = this.busy(branch);
    if (busy) throw new Error(busy);

    const sha = await this.repo.resolve(branch);
    const chat = this.get(branch);
    const earlier = chat.messages.filter((m) => m.role === 'user' || m.role === 'claude' || m.role === 'task' || m.role === 'issue' || m.role === 'question');
    // The work on the branch may be paused on a question Claude asked: the person talks it over here.
    let asking = null;
    try {
      asking = (await this.asking(branch)) ?? null;
    } catch {
      /* treat as not asking */
    }
    this.update(branch, {
      status: 'thinking',
      activity: 'Starting Claude…',
      error: null,
      messages: [...chat.messages, { role: 'user', text, branch, at: Date.now(), ...(attachments.length ? { attachments } : {}) }],
    });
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
    else if (build?.sessionId && build.folder && !chat.buildUnavailable && !earlier.some((m) => m.role !== 'question')) {
      plan.push({ resume: build.sessionId, fork: true, folder: build.folder });
    }
    // If that can't be continued, start afresh with the conversation (and what was built) repeated.
    plan.push({ folder: chat.folder ?? build?.folder ?? this.folderFor(branch), history: earlier });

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
        '--output-format', 'stream-json',
        '--verbose',
        '--allowedTools', CHAT_TOOLS,
        '--disallowedTools', BLOCKED_TOOLS,
        '--append-system-prompt', chatSystemPrompt({ branch, defaultBranch, asking }),
      ];
      if (step.resume) args.push('--resume', step.resume);
      if (step.fork) args.push('--fork-session');
      const continuesBuild = !!step.fork || (!!step.resume && !!this.get(branch).fromBuild);
      const input = turnPrompt({ text, branch, fromBuild: !!step.fork, continuesBuild, build: step.resume ? null : build, history: step.history ?? [], attached, asking });
      this.run(branch, args, step.folder, input, {
        resumed: step.resume,
        onDone: async (outcome) => {
          await this.removeFolder(step.folder).catch(() => {});
          if (!this.chats.has(branch)) return; // forgotten meanwhile
          if (outcome.ok) {
            const { text: withoutIssues, issues } = takeIssues(outcome.text);
            const { text: replyText, tasks: asked } = this.addTask ? takeTasks(withoutIssues) : { text: withoutIssues, tasks: [] };
            const added = [
              ...asked.map((t) => this.taskMessage(branch, t)),
              ...issues.map((it) => ({ role: 'issue', title: it.title, body: it.body, text: `Wrote an issue for Branch Space: "${it.title}"`, branch, at: Date.now() })),
            ];
            this.update(branch, {
              status: 'idle',
              activity: null,
              error: null,
              sessionId: outcome.sessionId ?? step.resume ?? null,
              folder: step.folder,
              fromBuild: step.fork ? true : step.resume ? this.get(branch).fromBuild : false,
              messages: [
                ...this.get(branch).messages,
                ...(replyText || !added.length ? [{ role: 'claude', text: replyText, branch, at: Date.now() }] : []),
                ...added,
              ],
            });
            return this.save();
          }
          if (outcome.stopped) return this.fail(branch, 'Stopped.');
          if (step.resume && fallBack) {
            // The earlier session can't be found any more: don't try it again.
            if (step.fork) this.get(branch).buildUnavailable = true;
            else Object.assign(this.get(branch), { sessionId: null, fromBuild: false });
            this.update(branch, { activity: 'Starting a fresh conversation…' });
            return attempt(i + 1);
          }
          return this.fail(branch, outcome.error);
        },
      });
    };
    attempt(0).catch((err) => this.fail(branch, err.message));
    return this.viewOf(branch);
  }

  /** Put a task Claude was asked to add on the task list; the chat message that says how it went. */
  taskMessage(branch, { title, prompt }) {
    try {
      // The files attached in the conversation go with the task, so the Claude that builds it can see them too.
      const files = allAttachments(...(this.chats.get(branch)?.messages ?? []).map((m) => m.attachments ?? []));
      const task = this.addTask({ title, prompt, base: branch, ...(files.length ? { attachments: files } : {}) });
      return { role: 'task', taskId: task.id, title: task.title, prompt: task.prompt, text: `Added the task "${task.title}" to the task list`, branch, at: Date.now() };
    } catch (err) {
      return { role: 'task', error: err.message, title, prompt, text: `Could not add the task "${title || 'Task'}": ${err.message}`, branch, at: Date.now() };
    }
  }

  fail(branch, error) {
    this.children.delete(branch);
    if (!this.chats.has(branch)) return; // forgotten meanwhile
    this.update(branch, { status: 'idle', activity: null, error });
    this.save();
  }

  /** Run one `claude -p` turn; calls `onDone({ ok, text, sessionId } | { stopped } | { error })`. */
  run(branch, args, cwd, input, { resumed, onDone }) {
    let child;
    try {
      child = spawnClaude(args, { cwd, input, bin: this.bin, use: 'chat', project: this.repo?.path ?? null });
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
