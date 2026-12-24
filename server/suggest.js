import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { spawnClaude, eachLine, plainToolActivity, NO_TIMER_TOOLS, claudeStartError } from './claude.js';
import { branchSlug } from './branchFolder.js';

/** Kinds of suggestion Claude may make, and the branch-name prefix each one gets. */
export const KINDS = { feature: 'feature', fix: 'fix', test: 'test', cleanup: 'chore', docs: 'docs' };
const MAX_IDEAS = 6;

// Claude only looks around; it must not change anything while thinking of ideas.
const READ_TOOLS = 'Read,Glob,Grep';
const BLOCKED_TOOLS = `Bash,Edit,Write,NotebookEdit,MultiEdit,WebFetch,WebSearch,Task,${NO_TIMER_TOOLS}`;

/** The request sent to Claude. */
export function suggestPrompt({ branch, defaultBranch, branches = [], tasks = [], commits = [] }) {
  const list = (items, empty) => (items.length ? items.map((x) => `- ${x}`).join('\n') : empty);
  return [
    `The current folder holds the project as it is on branch \`${branch}\`${branch === defaultBranch ? ' (the main line)' : ''}.`,
    'Suggest what should be built next, each as its own new branch made from this one: new features, bug fixes,',
    'missing tests, clean-ups or documentation. Look at the README and the code to find real, specific opportunities',
    '(look for TODOs, "not done yet" lists, rough edges, bugs you can see in the code). Do not change any files.',
    '',
    'Branches that already exist (do not suggest work they already cover):',
    list(branches, '(none)'),
    '',
    'Tasks Claude has already been given:',
    list(tasks, '(none)'),
    '',
    `Recent changes on \`${branch}\`:`,
    list(commits, '(none)'),
    '',
    `Give between 3 and 5 suggestions, the most valuable first. Each one must be small enough for one focused branch.`,
    'The person choosing is a developer who may not read the code: write "title" and "why" concisely, technical terms are fine.',
    '"prompt" is the full task description another Claude session will be given to build it: be specific about',
    'what to change and how to check it works.',
    '',
    'Reply with ONLY a JSON array, no other text, in this shape:',
    '[{"kind": "feature" | "fix" | "test" | "cleanup" | "docs", "title": "short title, under 70 characters",',
    '  "name": "2 to 4 word kebab-case branch name, e.g. dark-mode-toggle",',
    '  "why": "one or two sentences on what it gives the user", "prompt": "the task description"}]',
  ].join('\n');
}

/** Find the JSON array in Claude's reply: bare, inside a ```json fence, or surrounded by prose. */
function extractJson(text) {
  const candidates = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/g;
  for (let m; (m = fence.exec(text)); ) candidates.push(m[1]);
  candidates.push(text);
  const first = text.indexOf('[');
  const last = text.lastIndexOf(']');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    try {
      const value = JSON.parse(c.trim());
      if (Array.isArray(value)) return value;
      if (Array.isArray(value?.suggestions)) return value.suggestions;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/** A branch name like `feature/dark-mode-toggle`, not clashing with `taken`. */
export function branchNameFor(kind, title, taken) {
  const words = String(title)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter((w) => w && !['a', 'an', 'the', 'to', 'of', 'for', 'and', 'in', 'on', 'with'].includes(w))
    .slice(0, 5);
  const base = `${KINDS[kind] ?? 'feature'}/${words.join('-') || 'idea'}`;
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  return name;
}

/**
 * Turn Claude's reply into a clean list of ideas: { id, kind, title, why, prompt, name }.
 * Throws if the reply holds no usable suggestions.
 */
export function parseSuggestions(text, existingBranches = []) {
  const raw = extractJson(String(text ?? ''));
  if (!raw) throw new Error('Claude did not reply with a list of ideas');
  const taken = new Set(existingBranches);
  const ideas = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const title = String(item.title ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
    if (!title) continue;
    const kind = Object.hasOwn(KINDS, String(item.kind).toLowerCase()) ? String(item.kind).toLowerCase() : 'feature';
    const hint = String(item.name ?? '').replace(/^.*\//, ''); // drop any prefix Claude added itself
    const name = branchNameFor(kind, hint.replace(/[^a-z0-9]/gi, '') ? hint : title, taken);
    taken.add(name);
    ideas.push({
      id: `${ideas.length + 1}`,
      kind,
      title,
      why: String(item.why ?? '').trim(),
      prompt: String(item.prompt ?? '').trim() || title,
      name,
    });
    if (ideas.length >= MAX_IDEAS) break;
  }
  if (!ideas.length) throw new Error('Claude did not suggest anything usable');
  return ideas;
}

/**
 * Asks Claude, read-only, for ideas for the next branches to make from a branch.
 * One request per branch at a time; results are kept (per branch) until replaced or used.
 */
export class Suggestions extends EventEmitter {
  constructor(repo, dataDir, { bin } = {}) {
    super();
    this.repo = repo;
    this.dataDir = dataDir;
    this.bin = bin;
    this.file = path.join(dataDir, 'suggestions.json');
    this.entries = new Map(); // branch -> { branch, sha, status, startedAt, endedAt, activity, ideas, error }
    fs.mkdirSync(path.join(dataDir, 'worktrees'), { recursive: true });
    try {
      for (const e of JSON.parse(fs.readFileSync(this.file, 'utf8'))) {
        if (e.status === 'thinking') Object.assign(e, { status: 'failed', error: 'Interrupted when the app restarted' });
        this.entries.set(e.branch, e);
      }
    } catch {
      /* first run */
    }
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify([...this.entries.values()], null, 2));
  }

  list() {
    return Object.fromEntries(this.entries);
  }

  update(entry, patch) {
    Object.assign(entry, patch);
    this.emit('suggestions', entry);
  }

  /** Remove one idea from a branch's list (it was used or dismissed). */
  remove(branch, id) {
    const entry = this.entries.get(branch);
    if (!entry?.ideas) return;
    this.update(entry, { ideas: entry.ideas.filter((i) => i.id !== id) });
    this.save();
  }

  /** Drop all ideas for `branch` (the branch was removed). Returns them, for undo. */
  forget(branch) {
    const entry = this.entries.get(branch);
    if (!entry) return null;
    this.entries.delete(branch);
    this.save();
    return entry;
  }

  /** Put back ideas dropped with forget(). */
  restore(entry) {
    if (!entry || this.entries.has(entry.branch)) return;
    this.entries.set(entry.branch, entry);
    this.save();
  }

  /**
   * Start thinking of ideas for `branch`. `context` holds what Claude should know about the
   * rest of the repository: { defaultBranch, branches: [names], tasks: [prompts], commits: [subjects] }.
   * Resolves once Claude has started; listen for 'suggestions' events for progress.
   */
  async start(branch, context) {
    const current = this.entries.get(branch);
    if (current?.status === 'thinking') return current;

    const sha = await this.repo.resolve(branch);
    const worktree = path.join(this.dataDir, 'worktrees', `ideas-${branchSlug(branch)}-${Date.now()}`);
    // A detached checkout: Claude reads the files as they are on the branch without touching the branch.
    await this.repo.run(['worktree', 'add', '--detach', '--force', worktree, sha]);

    const entry = {
      branch,
      sha,
      status: 'thinking',
      startedAt: Date.now(),
      endedAt: null,
      activity: 'Starting Claude…',
      ideas: current?.ideas ?? [],
      error: null,
    };
    this.entries.set(branch, entry);
    this.emit('suggestions', entry);

    const prompt = suggestPrompt({ branch, ...context });
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--allowedTools', READ_TOOLS,
      '--disallowedTools', BLOCKED_TOOLS,
    ];
    let child;
    try {
      child = spawnClaude(args, { cwd: worktree, input: prompt, bin: this.bin, use: 'plan', project: this.repo?.path ?? null });
    } catch (err) {
      await this.cleanup(worktree);
      this.update(entry, { status: 'failed', error: err.message, endedAt: Date.now() });
      this.save();
      return entry;
    }

    let result = null;
    let isError = false;
    let stderr = '';
    let startError = null;
    eachLine(child.stdout, (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === 'assistant') {
        for (const part of ev.message?.content ?? []) {
          if (part.type === 'tool_use') this.update(entry, { activity: plainToolActivity(part) });
          else if (part.type === 'text' && part.text.trim() && !part.text.trim().startsWith('[')) {
            this.update(entry, { activity: part.text.trim().slice(0, 200) });
          }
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
      const patch = { endedAt: Date.now(), activity: null };
      try {
        if (startError) throw new Error(claudeStartError(startError));
        if (result == null || isError || code !== 0) {
          throw new Error((isError && result) || stderr.trim() || `Claude stopped unexpectedly (exit code ${code})`);
        }
        Object.assign(patch, { status: 'done', ideas: parseSuggestions(result, context.branches ?? []), error: null });
      } catch (err) {
        Object.assign(patch, { status: 'failed', error: err.message });
      }
      this.update(entry, patch);
      this.save();
    });
    return entry;
  }

  async cleanup(worktree) {
    await this.repo.run(['worktree', 'remove', '--force', worktree], { allowFail: true });
    fs.rmSync(worktree, { recursive: true, force: true });
  }
}
