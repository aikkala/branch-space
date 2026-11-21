import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { spawnClaude, eachLine, describeTool } from './claude.js';

// Claude may look at the project (and the web) while chatting, but never change anything.
const CHAT_TOOLS = 'Read,Glob,Grep,WebSearch,WebFetch';
const BLOCKED_TOOLS = 'Bash,Edit,Write,NotebookEdit,MultiEdit,Task';
const MAX_MESSAGE = 20000;
// When a conversation can't be continued directly, at most this much of it is repeated to Claude.
const MAX_TRANSCRIPT = 30000;

/** Standing instructions for every turn of the chat. */
export function chatSystemPrompt({ branch, defaultBranch }) {
  return [
    'You are chatting with the owner of this software project inside Branch Space, an app where Claude builds each',
    'feature on its own branch. In this chat nothing gets built: the person wants to toy around with ideas, think',
    'out loud and hear your honest opinion before (or instead of) asking for any work.',
    `The current folder holds the project as it is on branch \`${branch}\`${branch === defaultBranch ? ' (the main line)' : ''}.`,
    'Read files when it helps you give a grounded answer, but do not change anything and do not offer to make changes',
    'yourself: if an idea is worth building, say so and describe it in a sentence or two; the person can turn it into',
    'a branch with one click.',
    'The person does not read code. Reply in plain, friendly language without jargon, keep answers short unless asked',
    'for detail, give a clear opinion with your reasons, and mention trade-offs or risks you see. Use short Markdown',
    'lists only when they really help.',
  ].join(' ');
}

/** The text sent to Claude for one turn. `history` is used only when the earlier conversation can't be resumed. */
export function turnPrompt({ text, branch, previousBranch, history = [] }) {
  const parts = [];
  if (history.length) {
    let transcript = history.map((m) => `${m.role === 'user' ? 'Person' : 'You'}: ${m.text}`).join('\n\n');
    if (transcript.length > MAX_TRANSCRIPT) transcript = `…${transcript.slice(-MAX_TRANSCRIPT)}`;
    parts.push(`Our conversation so far:\n\n${transcript}\n\n---\n`);
  }
  if (previousBranch && previousBranch !== branch) {
    parts.push(`(I'm now looking at branch \`${branch}\` instead of \`${previousBranch}\`; the folder shows that branch.)\n`);
  }
  parts.push(text);
  return parts.join('\n');
}

/**
 * One ongoing conversation with Claude about the project. Each message runs `claude -p` (read-only) in a
 * checkout of the chosen branch; later messages continue the same Claude session so it remembers the chat.
 * Emits 'chat' with the whole conversation whenever it changes.
 */
export class Chat extends EventEmitter {
  constructor(repo, dataDir, { bin } = {}) {
    super();
    this.repo = repo;
    this.dataDir = dataDir;
    this.bin = bin;
    this.file = path.join(dataDir, 'chat.json');
    // Always the same folder, so Claude can find its earlier session when the chat continues.
    this.worktree = path.join(dataDir, 'worktrees', 'chat');
    this.child = null;
    this.state = { branch: null, status: 'idle', sessionId: null, messages: [], activity: null, error: null };
    fs.mkdirSync(path.join(dataDir, 'worktrees'), { recursive: true });
    try {
      Object.assign(this.state, JSON.parse(fs.readFileSync(this.file, 'utf8')));
      if (this.state.status === 'thinking') {
        Object.assign(this.state, { status: 'idle', activity: null, error: 'Interrupted when the app restarted. Send your message again.' });
      }
    } catch {
      /* first run */
    }
  }

  /** What the browser gets (the Claude session id stays on the server). */
  view() {
    const { sessionId, ...rest } = this.state;
    return rest;
  }

  get thinking() {
    return this.state.status === 'thinking';
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2));
  }

  update(patch) {
    Object.assign(this.state, patch);
    this.emit('chat', this.view());
  }

  /** Start over with an empty conversation. */
  reset() {
    if (this.thinking) throw new Error('Wait for Claude to finish replying, or stop it first');
    this.update({ sessionId: null, messages: [], activity: null, error: null });
    this.save();
  }

  /** Stop Claude mid-reply. */
  stop() {
    this.child?.kill('SIGTERM');
  }

  /** A checkout of `sha` in the chat's folder, made or moved there as needed. */
  async checkout(sha) {
    if (fs.existsSync(path.join(this.worktree, '.git'))) {
      const moved = await git(['checkout', '--detach', '--force', sha], { cwd: this.worktree, allowFail: true });
      if (moved.code === 0) {
        await git(['clean', '-fdxq'], { cwd: this.worktree, allowFail: true });
        return;
      }
      await this.repo.run(['worktree', 'remove', '--force', this.worktree], { allowFail: true });
      fs.rmSync(this.worktree, { recursive: true, force: true });
    }
    await this.repo.run(['worktree', 'prune'], { allowFail: true });
    await this.repo.run(['worktree', 'add', '--detach', '--force', this.worktree, sha]);
  }

  /** Send a message about `branch`. Resolves once Claude has started; listen for 'chat' events for the reply. */
  async send(text, branch, { defaultBranch } = {}) {
    text = String(text ?? '').trim();
    if (!text) throw new Error('Type a message first');
    if (text.length > MAX_MESSAGE) throw new Error('That message is too long');
    if (this.thinking) throw new Error('Claude is still replying to your last message');

    const sha = await this.repo.resolve(branch);
    const previousBranch = this.state.branch;
    const history = this.state.sessionId ? [] : this.state.messages.filter((m) => m.role === 'user' || m.role === 'claude');
    this.update({
      branch,
      status: 'thinking',
      activity: 'Starting Claude…',
      error: null,
      messages: [...this.state.messages, { role: 'user', text, branch, at: Date.now() }],
    });

    const fail = (error) => {
      this.child = null;
      this.update({ status: 'idle', activity: null, error });
      this.save();
    };

    try {
      await this.checkout(sha);
    } catch (err) {
      fail(`Couldn't open branch ${branch}: ${err.message}`);
      return this.view();
    }

    const resumeId = this.state.sessionId;
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--allowedTools', CHAT_TOOLS,
      '--disallowedTools', BLOCKED_TOOLS,
      '--append-system-prompt', chatSystemPrompt({ branch, defaultBranch }),
    ];
    if (resumeId) args.push('--resume', resumeId);
    const input = turnPrompt({ text, branch, previousBranch, history });

    let child;
    try {
      child = spawnClaude(args, { cwd: this.worktree, input, bin: this.bin });
    } catch (err) {
      fail(`Could not start Claude: ${err.message}`);
      return this.view();
    }
    this.child = child;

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
          if (part.type === 'tool_use') this.update({ activity: `Looking at ${describeTool(part)}` });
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
      this.child = null;
      if (startError) return fail(`Could not start Claude: ${startError.message}`);
      if (signal && result == null) return fail('Stopped.');
      if (result == null || isError || code !== 0) {
        // A conversation Claude can't find any more: start a fresh one next time (with the chat repeated to it).
        if (resumeId) this.state.sessionId = null;
        return fail((isError && result) || stderr.trim() || `Claude stopped unexpectedly (exit code ${code})`);
      }
      this.update({
        status: 'idle',
        activity: null,
        error: null,
        sessionId: sessionId ?? resumeId,
        messages: [...this.state.messages, { role: 'claude', text: String(result).trim(), branch, at: Date.now() }],
      });
      this.save();
    });
    return this.view();
  }
}
