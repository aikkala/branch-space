import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { spawnClaude, eachLine, describeTool, runReadOnlyClaude } from './claude.js';
import { extractObject } from './tasks.js';

// Claude may look at the project (and the web) while chatting, but never change anything.
const CHAT_TOOLS = 'Read,Glob,Grep,WebSearch,WebFetch';
const BLOCKED_TOOLS = 'Bash,Edit,Write,NotebookEdit,MultiEdit,Task';
const MAX_MESSAGE = 20000;
// When a conversation can't be continued directly, at most this much of it is repeated to Claude.
const MAX_TRANSCRIPT = 30000;
const MAX_CONTEXT = 6000;

/** Standing instructions for every turn of the chat. */
export function chatSystemPrompt({ branch, defaultBranch }) {
  return [
    'You are chatting with the owner of this software project inside Branch Space, an app where Claude builds each',
    'feature on its own branch. In this chat nothing gets built: the person wants to talk about this branch, toy',
    'around with ideas, think out loud and hear your honest opinion before (or instead of) asking for any work.',
    `The current folder holds the project as it is on branch \`${branch}\`${branch === defaultBranch ? ' (the main line)' : ''}.`,
    'Read files when it helps you give a grounded answer, but do not change anything and do not offer to make changes',
    'yourself: if an idea is worth building, say so and describe it in a sentence or two.',
    'Branch Space has a task list: each task is later built by a separate Claude session, on a new branch made from',
    `\`${branch}\`, and that session will NOT see this chat. When the person asks you to create or add a task (or clearly`,
    'agrees to your offer to add one), add it by putting this block in your reply, one block per task:',
    '\n```task\nTitle: <a short title, under 60 characters>\n<the task: a clear, self-contained description of what',
    'to build or change, including the decisions made in this chat that matter, written so someone who has not seen',
    'the chat can do it; leave out the chit-chat and ideas that were dropped>\n```\n',
    'The app takes the block out of your reply and puts the task on the list, so also say in a sentence what you added.',
    'Only add tasks the person asked for or agreed to; you may offer to add one when an idea seems worth building.',
    'The person does not read code. Reply in plain, friendly language without jargon, keep answers short unless asked',
    'for detail, give a clear opinion with your reasons, and mention trade-offs or risks you see. Use short Markdown',
    'lists only when they really help.',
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

/** The request that has Claude re-word part of a chat (Claude's reply at `index` and what led to it) as a task. */
export function draftTaskPrompt({ messages, index, branch }) {
  const upTo = messages.slice(0, index + 1).filter((m) => m.role === 'user' || m.role === 'claude' || m.role === 'task');
  let transcript = upTo
    .map((m, i) => `${i === upTo.length - 1 ? '>>> ' : ''}${m.role === 'user' ? 'Person' : 'Claude'}: ${m.text}`)
    .join('\n\n');
  if (transcript.length > MAX_TRANSCRIPT) transcript = `…${transcript.slice(-MAX_TRANSCRIPT)}`;
  return [
    `Below is a chat between a person and Claude about their software project (branch \`${branch}\`). The person wants`,
    'to put what Claude said in the last message (marked >>>) on their task list. A separate Claude session will',
    'build the task later and will NOT see this chat, so re-word it as a short, clear, self-contained task:',
    '- say what should be built or changed, and the decisions from the chat that matter for it;',
    '- leave out the back-and-forth, greetings, opinions, alternatives that were dropped and unrelated topics;',
    '- write it as a request from the person ("Add …", "Make …"), usually two to six sentences or a short list;',
    '- do not invent requirements that were not discussed.',
    'Do not look at any files; everything you need is below.',
    '',
    'Reply with ONLY a JSON object, no other text: {"title": "short title, under 60 characters", "description": "the task"}',
    '',
    '--- the chat ---',
    '',
    transcript,
  ].join('\n');
}

/** Claude's re-worded task: { title, prompt }. A reply that isn't JSON is taken as the description itself. */
export function parseTaskDraft(reply) {
  const text = String(reply ?? '').trim();
  const raw = extractObject(text);
  const prompt = String(raw?.description ?? raw?.prompt ?? raw?.task ?? '').trim();
  if (raw && prompt) return { title: String(raw.title ?? '').trim().slice(0, 120), prompt };
  if (!text) throw new Error('Claude did not write the task');
  return { title: '', prompt: text };
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * The text sent to Claude for one turn.
 * - `fromBuild`: this is the first message, continuing the Claude session that built the branch.
 * - `build`: what Claude was asked to do on the branch and what it reported, for when that session can't be continued.
 * - `history`: the conversation so far, repeated when it can't be continued directly.
 */
export function turnPrompt({ text, branch, fromBuild = false, build = null, history = [] }) {
  const parts = [];
  if (fromBuild) {
    parts.push(
      `(Your work above is finished and saved on branch \`${branch}\`. The folder shows the branch as it is now, which ` +
        'may include later changes. I would like to talk about it; please do not change anything.)\n',
    );
  } else if (build?.task) {
    const lines = [`Some background: Claude built branch \`${branch}\` earlier. It was asked to:\n${clip(build.task, MAX_CONTEXT)}`];
    if (build.summary) lines.push(`When it finished it reported:\n${clip(build.summary, MAX_CONTEXT)}`);
    parts.push(`${lines.join('\n\n')}\n\n---\n`);
  }
  if (history.length) {
    let transcript = history.map((m) => `${m.role === 'user' ? 'Person' : 'You'}: ${m.role === 'task' ? `(${m.text})` : m.text}`).join('\n\n');
    if (transcript.length > MAX_TRANSCRIPT) transcript = `…${transcript.slice(-MAX_TRANSCRIPT)}`;
    parts.push(`Our conversation so far:\n\n${transcript}\n\n---\n`);
  }
  parts.push(text);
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
 * - `runOnce`: runs Claude once read-only (see runReadOnlyClaude), for re-wording part of a chat as a task.
 *
 * Emits 'chat' with (branch, view) whenever a conversation changes.
 */
export class Chats extends EventEmitter {
  constructor(repo, dataDir, { bin, buildSession = () => null, folderFor, busy = () => null, addTask = null, runOnce = runReadOnlyClaude } = {}) {
    super();
    this.repo = repo;
    this.dataDir = dataDir;
    this.bin = bin;
    this.buildSession = buildSession;
    this.folderFor = folderFor ?? ((branch) => path.join(dataDir, 'worktrees', `chat-${branch.replace(/[^\w.-]+/g, '_')}`));
    this.busy = busy;
    this.addTask = addTask;
    this.runOnce = runOnce;
    this.file = path.join(dataDir, 'chats.json');
    this.chats = new Map(); // branch -> state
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
  }

  save() {
    const all = {};
    for (const [branch, chat] of this.chats) if (chat.messages.length || chat.sessionId) all[branch] = chat;
    fs.writeFileSync(this.file, JSON.stringify(all, null, 2));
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

  /** Start over with an empty conversation about `branch`. */
  reset(branch) {
    if (this.isThinking(branch)) throw new Error('Wait for Claude to finish replying, or stop it first');
    this.chats.delete(branch);
    this.save();
    this.emit('chat', branch, this.viewOf(branch));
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
  async send(text, branch, { defaultBranch } = {}) {
    text = String(text ?? '').trim();
    if (!text) throw new Error('Type a message first');
    if (text.length > MAX_MESSAGE) throw new Error('That message is too long');
    if (this.isThinking(branch)) throw new Error('Claude is still replying to your last message');
    const busy = this.busy(branch);
    if (busy) throw new Error(busy);

    const sha = await this.repo.resolve(branch);
    const chat = this.get(branch);
    const earlier = chat.messages.filter((m) => m.role === 'user' || m.role === 'claude' || m.role === 'task');
    this.update(branch, {
      status: 'thinking',
      activity: 'Starting Claude…',
      error: null,
      messages: [...chat.messages, { role: 'user', text, branch, at: Date.now() }],
    });

    // Which Claude session to continue, if any: this chat's own, else the one that built the branch.
    let build = null;
    try {
      build = await this.buildSession(branch);
    } catch {
      /* treat as unknown */
    }
    const plan = [];
    if (chat.sessionId && chat.folder) plan.push({ resume: chat.sessionId, folder: chat.folder });
    else if (build?.sessionId && build.folder && !chat.buildUnavailable && !earlier.length) {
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
        '--output-format', 'stream-json',
        '--verbose',
        '--allowedTools', CHAT_TOOLS,
        '--disallowedTools', BLOCKED_TOOLS,
        '--append-system-prompt', chatSystemPrompt({ branch, defaultBranch }),
      ];
      if (step.resume) args.push('--resume', step.resume);
      if (step.fork) args.push('--fork-session');
      const input = turnPrompt({ text, branch, fromBuild: !!step.fork, build: step.resume ? null : build, history: step.history ?? [] });
      this.run(branch, args, step.folder, input, {
        resumed: step.resume,
        onDone: async (outcome) => {
          await this.removeFolder(step.folder).catch(() => {});
          if (!this.chats.has(branch)) return; // forgotten meanwhile
          if (outcome.ok) {
            const { text: replyText, tasks: asked } = this.addTask ? takeTasks(outcome.text) : { text: outcome.text, tasks: [] };
            const added = asked.map((t) => this.taskMessage(branch, t));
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
      const task = this.addTask({ title, prompt, base: branch });
      return { role: 'task', taskId: task.id, title: task.title, prompt: task.prompt, text: `Added the task "${task.title}" to the task list`, branch, at: Date.now() };
    } catch (err) {
      return { role: 'task', error: err.message, title, prompt, text: `Could not add the task "${title || 'Task'}": ${err.message}`, branch, at: Date.now() };
    }
  }

  /**
   * "Make a task from this": Claude re-words its reply at `index` (and what led to it) as a short task for the
   * task list. Resolves with { title, prompt }; nothing is added yet (the person checks it first).
   */
  async draftTask(branch, index) {
    const messages = this.chats.get(branch)?.messages ?? [];
    index = Number(index);
    if (!Number.isInteger(index) || messages[index]?.role !== 'claude') throw new Error('That message is not in the chat any more');
    const { done } = this.runOnce({ cwd: this.dataDir, prompt: draftTaskPrompt({ messages, index, branch }), bin: this.bin });
    return parseTaskDraft(await done);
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
      child = spawnClaude(args, { cwd, input, bin: this.bin });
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
