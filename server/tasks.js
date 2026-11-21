import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { spawnClaude, eachLine, describeTool } from './claude.js';
import { branchNameFor } from './suggest.js';

/**
 * The task list: things the person wants built, each as its own new branch made from an existing branch.
 *
 * - Tasks wait in a queue until someone presses "Build it" or autopilot picks them up.
 * - "Plan" asks Claude (read-only) for a good order, and which tasks should build on another task's branch.
 * - Autopilot starts the waiting tasks by itself, in order, a few at a time, and pauses when Claude hits its
 *   usage limit or nothing more can be started.
 *
 * A task: { id, title, prompt, base, issue, dependsOn, why, status, branch, note, createdAt, startedAt, endedAt }
 * (`issue`: { number, url } when it was made from a GitHub issue, else null)
 * status: 'waiting' (in the queue), 'building' (Claude is working on its branch), 'done', 'failed'.
 */

const READ_TOOLS = 'Read,Glob,Grep';
const BLOCKED_TOOLS = 'Bash,Edit,Write,NotebookEdit,MultiEdit,WebFetch,WebSearch,Task';
export const MAX_PARALLEL = 3;
const ALL_DONE = 'All tasks are done.';

/** A short title for a task: the first line of its description. */
export function titleFor(prompt) {
  const line = String(prompt).split('\n').map((l) => l.trim()).find(Boolean) ?? 'Task';
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}

/** Does Claude's final message say it stopped because of a usage or rate limit? */
export function looksRateLimited(text) {
  return /rate.?limit|usage limit|limit (has been )?reached|reached your .*limit|too many requests|\b429\b|overloaded/i.test(String(text ?? ''));
}

/** The request sent to Claude when planning. */
export function planPrompt({ tasks, defaultBranch, branches = [], running = [], maxParallel = 1 }) {
  const list = (items, empty) => (items.length ? items.map((x) => `- ${x}`).join('\n') : empty);
  return [
    `The current folder holds the project as it is on branch \`${defaultBranch}\` (the main line).`,
    'Below is a list of tasks someone wants built. Each task becomes its own new branch, built by a separate Claude',
    'session that only sees its own task. Decide in which order they should be done. Look at the code (do not change',
    'any files) to understand which tasks touch the same parts of the project.',
    '',
    'Things to weigh:',
    '- Do tasks logically need another one first (for example a feature that uses something another task adds)?',
    '  Then it should come after it, and usually build on that task\'s branch: set "after" to that task\'s id.',
    '- Tasks that change the same files are better done one after the other, so their branches don\'t conflict.',
    '- Claude has usage limits: put the most valuable and the quick, low-risk tasks first, so the most gets done',
    '  before a limit is reached. Large or risky tasks go later.',
    `- Up to ${maxParallel} task${maxParallel === 1 ? '' : 's'} may run at the same time; independent tasks can run side by side.`,
    '',
    'Tasks (id: title, then the full description; "starts from" is the branch it is made from):',
    tasks
      .map((t) => `\n[${t.id}] ${t.title}\nstarts from: ${t.base}\n${String(t.prompt).slice(0, 1500)}`)
      .join('\n'),
    '',
    'Branches that already exist:',
    list(branches, '(none)'),
    '',
    'Tasks Claude is working on right now:',
    list(running, '(none)'),
    '',
    'The person reads no code: write "why" and "summary" in plain language without jargon.',
    'Reply with ONLY a JSON object, no other text, in this shape (every task id exactly once, first task first):',
    '{"summary": "two or three sentences on the overall order",',
    ' "order": [{"id": "task id", "why": "one short sentence on why it is here", "after": "id of the task it must wait',
    '   for and build on, or null"}]}',
  ].join('\n');
}

/** Find the JSON object in Claude's reply: bare, inside a ```json fence, or surrounded by prose. */
function extractObject(text) {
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
 * Turn Claude's plan into { summary, order: [{ id, why, after }] } covering exactly the ids in `ids`, in a usable
 * order: unknown ids are dropped, missing ones are added at the end (in their old order), and "after" may only
 * point at a task that comes earlier.
 */
export function parsePlan(text, ids) {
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
    order.push({ id, why: String(item?.why ?? '').trim(), after: after && seen.has(after) && after !== id ? after : null });
  }
  if (!order.length) throw new Error('Claude\'s plan did not mention any of the tasks');
  for (const id of ids.map(String)) if (!seen.has(id)) order.push({ id, why: '', after: null });
  return { summary: String(raw.summary ?? '').trim(), order };
}

/**
 * Which waiting tasks autopilot can start now, at most `slots` of them, in queue order. A task that builds on
 * another one waits until that one is done.
 */
export function startable(tasks, slots) {
  if (slots <= 0) return [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const out = [];
  for (const t of tasks) {
    if (t.status !== 'waiting') continue;
    const dep = t.dependsOn && byId.get(t.dependsOn);
    if (dep && dep.status !== 'done') continue;
    out.push(t);
    if (out.length >= slots) break;
  }
  return out;
}

export class Tasks extends EventEmitter {
  constructor(repo, dataDir, { bin } = {}) {
    super();
    this.repo = repo;
    this.dataDir = dataDir;
    this.bin = bin;
    this.file = path.join(dataDir, 'tasks.json');
    this.tasks = [];
    this.plan = { status: 'idle', summary: null, activity: null, error: null, endedAt: null };
    this.autopilot = { on: false, maxParallel: 1, note: null };
    this.nextId = 1;
    this.ticking = null;
    fs.mkdirSync(path.join(dataDir, 'worktrees'), { recursive: true });
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.tasks = saved.tasks ?? [];
      Object.assign(this.plan, saved.plan ?? {});
      Object.assign(this.autopilot, saved.autopilot ?? {});
      this.nextId = saved.nextId ?? this.tasks.length + 1;
      if (this.plan.status === 'thinking') Object.assign(this.plan, { status: 'failed', error: 'Interrupted when the app restarted', activity: null });
    } catch {
      /* first run */
    }
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify({ tasks: this.tasks, plan: this.plan, autopilot: this.autopilot, nextId: this.nextId }, null, 2));
  }

  /** What the page shows. */
  view() {
    return { tasks: this.tasks, plan: this.plan, autopilot: this.autopilot };
  }

  changed() {
    this.save();
    this.emit('tasks', this.view());
  }

  get(id) {
    const task = this.tasks.find((t) => t.id === String(id));
    if (!task) throw new Error('That task is not on the list any more');
    return task;
  }

  add({ prompt, base, title, issue }) {
    prompt = String(prompt ?? '').trim();
    if (!prompt) throw new Error('Describe what the task should do');
    if (!base) throw new Error('Pick the branch the task starts from');
    const issueNumber = Number(issue?.number);
    const task = {
      id: String(this.nextId++),
      title: String(title ?? '').trim().slice(0, 120) || titleFor(prompt),
      prompt,
      base: String(base),
      // Made from a GitHub issue: { number, url }, so the issue list can show it is being worked on.
      issue: Number.isInteger(issueNumber) && issueNumber > 0
        ? { number: issueNumber, url: typeof issue.url === 'string' ? issue.url : null }
        : null,
      dependsOn: null,
      why: null,
      status: 'waiting',
      branch: null,
      note: null,
      createdAt: Date.now(),
      startedAt: null,
      endedAt: null,
    };
    this.tasks.push(task);
    if (!this.autopilot.on && this.autopilot.note === ALL_DONE) this.autopilot.note = null; // not true any more
    this.changed();
    return task;
  }

  remove(id) {
    const task = this.get(id);
    if (task.status === 'building') throw new Error('Claude is working on this task. Wait for it to finish first.');
    this.tasks = this.tasks.filter((t) => t !== task);
    for (const t of this.tasks) if (t.dependsOn === task.id) t.dependsOn = null;
    this.changed();
    return task;
  }

  /** Drop every finished task from the list (their branches stay). */
  clearFinished() {
    const before = this.tasks.length;
    this.tasks = this.tasks.filter((t) => t.status !== 'done');
    if (this.tasks.length !== before) this.changed();
  }

  /** Put a failed task back in the queue (it gets a fresh branch when it starts again). */
  retry(id) {
    const task = this.get(id);
    if (task.status !== 'failed') throw new Error('Only a task that didn\'t finish can be tried again');
    Object.assign(task, { status: 'waiting', note: null, branch: null, startedAt: null, endedAt: null });
    this.changed();
    return task;
  }

  /**
   * Put the waiting tasks in the order of `ids` (others keep their place in front). Ids not mentioned keep their
   * relative order after the ones that are.
   */
  reorder(ids) {
    const want = ids.map(String);
    const waiting = this.tasks.filter((t) => t.status === 'waiting');
    const rank = (t) => (want.includes(t.id) ? want.indexOf(t.id) : want.length + waiting.indexOf(t));
    const ordered = [...waiting].sort((a, b) => rank(a) - rank(b));
    this.tasks = [...this.tasks.filter((t) => t.status !== 'waiting'), ...ordered];
    // A task can only wait for one that comes before it (or that has started already).
    const pos = new Map(this.tasks.map((t, i) => [t.id, i]));
    for (const t of this.tasks) {
      if (t.dependsOn && !(pos.get(t.dependsOn) < pos.get(t.id))) t.dependsOn = null;
    }
    this.changed();
  }

  /** Move one waiting task up (-1) or down (+1) in the queue. */
  move(id, delta) {
    const waiting = this.tasks.filter((t) => t.status === 'waiting').map((t) => t.id);
    const i = waiting.indexOf(String(id));
    if (i < 0) throw new Error('Only waiting tasks can be moved');
    const j = Math.max(0, Math.min(waiting.length - 1, i + delta));
    if (i === j) return;
    [waiting[i], waiting[j]] = [waiting[j], waiting[i]];
    this.reorder(waiting);
  }

  setAutopilot({ on, maxParallel }) {
    if (on !== undefined) this.autopilot.on = !!on;
    if (maxParallel !== undefined) this.autopilot.maxParallel = Math.max(1, Math.min(MAX_PARALLEL, Number(maxParallel) || 1));
    if (on) this.autopilot.note = null;
    this.changed();
  }

  /** The branch a task's work starts from: the branch of the task it builds on, once that is done. */
  baseFor(task) {
    const dep = task.dependsOn && this.tasks.find((t) => t.id === task.dependsOn);
    return dep?.status === 'done' && dep.branch ? dep.branch : task.base;
  }

  /**
   * Start Claude on a waiting task. `startJob({ branch, base, prompt })` makes the branch and starts Claude
   * (see Jobs.start); `taken` lists branch names already in use.
   */
  async start(id, { startJob, taken }) {
    const task = this.get(id);
    if (task.status !== 'waiting') throw new Error('This task has already been started');
    const base = this.baseFor(task);
    const branch = branchNameFor('feature', task.title, new Set(taken));
    task.status = 'building'; // claimed, so autopilot doesn't start it a second time meanwhile
    try {
      await startJob({ branch, base, prompt: task.prompt });
    } catch (err) {
      task.status = 'waiting';
      this.changed();
      throw err;
    }
    Object.assign(task, { branch, startedAt: Date.now(), endedAt: null, note: null, startedFrom: base });
    this.changed();
    return task;
  }

  /**
   * The GitHub issue numbers that the work on `branch` resolves: from the task built on that branch, and from the
   * tasks whose branches it was built on top of (their work is part of this branch too). Smallest number first.
   */
  issuesFor(branch) {
    const numbers = new Set();
    const seen = new Set();
    let current = branch;
    while (current && !seen.has(current)) {
      seen.add(current);
      const task = this.tasks.find((t) => t.branch === current && t.status !== 'waiting');
      if (!task) break;
      if (task.issue?.number) numbers.add(task.issue.number);
      current = task.startedFrom;
    }
    return [...numbers].sort((a, b) => a - b);
  }

  /** Claude stopped working on `job.branch`: mark its task done or failed. Returns the task, if there is one. */
  jobEnded(job) {
    const task = this.tasks.find((t) => t.status === 'building' && t.branch === job.branch);
    if (!task) return null;
    const ok = job.status === 'done';
    const limited = !ok && looksRateLimited(job.summary);
    Object.assign(task, {
      status: ok ? 'done' : 'failed',
      endedAt: Date.now(),
      note: ok ? null : limited ? 'Claude hit its usage limit before finishing' : job.status === 'interrupted' ? 'Interrupted when the app restarted' : 'Claude didn\'t finish this task',
    });
    if (limited && this.autopilot.on) {
      Object.assign(this.autopilot, { on: false, note: 'Paused: Claude hit its usage limit. Turn autopilot on again later.' });
    }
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

  /**
   * Autopilot: start as many waiting tasks as allowed. `isRunning(branch)` tells whether Claude still works on a
   * branch; `canStart()` throws (e.g. while the app waits to restart) to hold off; `startJob`/`taken()` as in
   * start(). Turns autopilot off when the list is finished or stuck. Safe to call often.
   */
  async tick({ startJob, taken, canStart = () => {}, log = console }) {
    if (this.ticking) {
      this.tickAgain = true;
      return this.ticking;
    }
    this.ticking = (async () => {
      do {
        this.tickAgain = false;
        if (!this.autopilot.on) return;
        try {
          canStart();
        } catch {
          return; // try again on the next tick
        }
        const building = this.tasks.filter((t) => t.status === 'building').length;
        const next = startable(this.tasks, this.autopilot.maxParallel - building);
        for (const task of next) {
          try {
            await this.start(task.id, { startJob, taken: await taken() });
          } catch (err) {
            log.error(`branch-space: autopilot could not start "${task.title}": ${err.message}`);
            Object.assign(task, { status: 'failed', note: `Couldn't start: ${err.message}`, endedAt: Date.now() });
            this.changed();
            this.tickAgain = true;
          }
        }
        if (!next.length && building === 0) {
          const waiting = this.tasks.filter((t) => t.status === 'waiting');
          this.autopilot.on = false;
          this.autopilot.note = waiting.length
            ? `Stopped: ${waiting.length === 1 ? 'the task left builds' : 'the tasks left build'} on a task that didn't finish.`
            : ALL_DONE;
          this.changed();
        }
      } while (this.tickAgain);
    })().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  /**
   * Ask Claude for a good order for the waiting tasks. `context`: { defaultBranch, branches, running }.
   * Resolves once Claude has started; listen for 'tasks' events.
   */
  async startPlan(context) {
    if (this.plan.status === 'thinking') return this.plan;
    const waiting = this.tasks.filter((t) => t.status === 'waiting');
    if (waiting.length < 2) throw new Error('Add at least two waiting tasks for Claude to put in order');

    const sha = await this.repo.resolve(context.defaultBranch);
    const worktree = path.join(this.dataDir, 'worktrees', `plan-${Date.now()}`);
    await this.repo.run(['worktree', 'add', '--detach', '--force', worktree, sha]);
    Object.assign(this.plan, { status: 'thinking', activity: 'Starting Claude…', error: null, startedAt: Date.now() });
    this.changed();

    const prompt = planPrompt({ ...context, tasks: waiting, maxParallel: this.autopilot.maxParallel });
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--allowedTools', READ_TOOLS, '--disallowedTools', BLOCKED_TOOLS];
    let child;
    try {
      child = spawnClaude(args, { cwd: worktree, input: prompt, bin: this.bin });
    } catch (err) {
      await this.cleanup(worktree);
      Object.assign(this.plan, { status: 'failed', error: err.message, activity: null, endedAt: Date.now() });
      this.changed();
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
          if (part.type === 'tool_use') activity(`Looking around · ${describeTool(part)}`);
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
        if (startError) throw new Error(`Could not start Claude: ${startError.message}`);
        if (result == null || isError || code !== 0) {
          throw new Error((isError && result) || stderr.trim() || `Claude stopped unexpectedly (exit code ${code})`);
        }
        this.applyPlan(parsePlan(result, waiting.map((t) => t.id)));
        Object.assign(this.plan, { status: 'done', error: null });
      } catch (err) {
        Object.assign(this.plan, { status: 'failed', error: err.message });
      }
      Object.assign(this.plan, { activity: null, endedAt: Date.now() });
      this.changed();
    });
    return this.plan;
  }

  /** Re-arrange the queue as planned. Tasks added or started while Claude was thinking are left as they are. */
  applyPlan({ summary, order }) {
    const still = new Set(this.tasks.filter((t) => t.status === 'waiting').map((t) => t.id));
    for (const step of order) {
      const task = this.tasks.find((t) => t.id === step.id);
      if (!task || !still.has(task.id)) continue;
      task.why = step.why || null;
      task.dependsOn = step.after && this.tasks.some((t) => t.id === step.after) ? step.after : null;
    }
    this.plan.summary = summary || null;
    this.reorder(order.map((s) => s.id).filter((id) => still.has(id)));
  }

  async cleanup(worktree) {
    await this.repo.run(['worktree', 'remove', '--force', worktree], { allowFail: true });
    fs.rmSync(worktree, { recursive: true, force: true });
  }
}
