import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { spawnClaude, eachLine, describeTool } from './claude.js';

const ALLOWED_TOOLS = process.env.CLAUDE_ALLOWED_TOOLS || 'Bash,Read,Edit,Write,Glob,Grep,TodoWrite';

// Clash marks committed by an earlier attempt that stopped half way don't show up as a git conflict, so say so.
const LEFTOVER_MARKERS =
  'Earlier, unfinished attempts may also have left conflict markers committed in files (lines starting with ' +
  '<<<<<<<, ======= or >>>>>>>): fix those too. When you are done, no such lines may be left in the files you touched.';

function systemPrompt(job) {
  const lines = [
    `You are working inside a git worktree on branch \`${job.branch}\`, created from \`${job.base}\`.`,
    'The person who asked for this uses a no-code tool and will not read the code, so:',
    '- Implement the request completely; do not stop to ask questions, make sensible decisions and note them.',
    '- If the project has tests, run them, and add tests for what you build when that is practical.',
    '- Commit all of your work to this branch with clear commit messages (git add + git commit).',
    '- Never push, never switch branches, never modify other branches.',
    '- Finish with a short plain-language summary: what changed, how you checked it, anything left open.',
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
    );
  } else if (job.kind === 'resolve') {
    lines.push(
      '',
      `A merge of \`${job.mergeSource}\` into this branch is in progress and has conflicts.`,
      'Resolve every conflict so that both sides\' intentions are kept, run the tests, then complete the merge with git commit.',
      LEFTOVER_MARKERS,
    );
  }
  return lines.join('\n');
}

/** Runs one headless Claude Code session per branch, each in its own git worktree. */
export class Jobs extends EventEmitter {
  constructor(repo, dataDir) {
    super();
    this.repo = repo;
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'jobs.json');
    this.jobs = new Map(); // branch -> job
    // A reason Claude can't work in a branch's folder right now (set by the project: a chat about it is replying).
    this.folderBusy = () => null;
    fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'worktrees'), { recursive: true });
    this.load();
  }

  load() {
    try {
      for (const job of JSON.parse(fs.readFileSync(this.file, 'utf8'))) {
        if (job.status === 'running') job.status = 'interrupted';
        this.jobs.set(job.branch, job);
      }
    } catch {
      /* first run */
    }
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify([...this.jobs.values()], null, 2));
  }

  list() {
    return Object.fromEntries(this.jobs);
  }

  isRunning(branch) {
    return this.jobs.get(branch)?.status === 'running';
  }

  /** Claude's last job on `branch` failed or was interrupted, so the work there may be unfinished. */
  isUnfinished(branch) {
    const status = this.jobs.get(branch)?.status;
    return status === 'failed' || status === 'interrupted';
  }

  /**
   * The Claude session of the last (finished) work on `branch` and the folder it ran in, so a chat can continue it:
   * `{ sessionId, folder, task, summary }`, or null. Jobs from before session ids were kept have it in their log.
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
    return { sessionId, folder: job.worktree ?? this.worktreeFor(branch), task: job.originalPrompt ?? job.prompt, summary: job.summary };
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

  update(job, patch) {
    Object.assign(job, patch);
    this.emit('job', job);
  }

  /**
   * Create `branch` from `base` and let Claude work on it.
   * kind 'task': plain task. kind 'resolve': start a merge of `mergeSource` first and resolve conflicts.
   */
  async start({ branch, base, prompt, kind = 'task', mergeSource, originalPrompt, continuedFrom }) {
    const repo = this.repo;
    if (!(await repo.validBranchName(branch))) throw new Error(`'${branch}' is not a valid branch name`);
    if (await repo.branchExists(branch)) throw new Error(`Branch '${branch}' already exists`);

    const baseSha = await repo.resolve(base);
    const worktree = this.worktreeFor(branch);
    await repo.run(['branch', branch, baseSha]);
    await repo.run(['worktree', 'add', '--force', worktree, branch]);

    if (kind === 'resolve') {
      await git(['merge', '--no-ff', '--no-commit', mergeSource], { cwd: worktree, allowFail: true });
    }
    return this.launch({ branch, base, baseSha, startSha: baseSha, kind, mergeSource, prompt, originalPrompt, continuedFrom, worktree });
  }

  worktreeFor(branch) {
    return path.join(this.dataDir, 'worktrees', branch.replace(/[^\w.-]+/g, '_'));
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
    return this.launch({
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
      worktree,
    });
  }

  /** Note on an unfinished job that its task goes on, with Claude, on `newBranch` ("Continue this task"). */
  markContinued(branch, newBranch) {
    const job = this.jobs.get(branch);
    if (!job) return;
    this.update(job, { continuedOn: newBranch });
    this.save();
  }

  launch({ branch, base, baseSha, startSha, kind, mergeSource, purpose, prompt, originalPrompt, continuedFrom, worktree }) {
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
      continuedFrom, // …and the branch of that unfinished attempt
      status: 'running',
      startedAt: Date.now(),
      endedAt: null,
      activity: 'Starting Claude…',
      summary: null,
      costUsd: null,
      worktree,
      log: path.join(this.dataDir, 'logs', `${branch.replace(/[^\w.-]+/g, '_')}-${Date.now()}.jsonl`),
    };
    this.jobs.set(branch, job);
    this.save();
    this.emit('job', job);
    this.spawnClaude(job);
    return job;
  }

  spawnClaude(job) {
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', 'acceptEdits',
      '--allowedTools', ALLOWED_TOOLS,
      '--append-system-prompt', systemPrompt(job),
    ];
    const child = spawnClaude(args, { cwd: job.worktree, input: job.prompt });
    const log = fs.createWriteStream(job.log);

    let stderr = '';
    child.stdout.on('data', (chunk) => log.write(chunk));
    eachLine(child.stdout, (line) => this.onEvent(job, line));
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
      log.write(JSON.stringify({ type: 'stderr', text: String(chunk) }) + '\n');
    });
    child.on('error', (err) => {
      this.update(job, { activity: `Could not start Claude: ${err.message}` });
    });
    child.on('close', (code) => {
      log.end();
      this.finish(job, code, stderr).catch((err) => {
        this.update(job, { status: 'failed', summary: `${job.summary ?? ''}\n\n${err.message}`.trim() });
        this.save();
      });
    });
  }

  onEvent(job, line) {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev.type === 'assistant') {
      for (const part of ev.message?.content ?? []) {
        if (part.type === 'text' && part.text.trim()) {
          this.update(job, { activity: part.text.trim().slice(0, 400) });
        } else if (part.type === 'tool_use') {
          this.update(job, { activity: describeTool(part) });
        }
      }
    } else if (ev.type === 'system' && ev.subtype === 'init') {
      // The session id lets a chat about the branch continue this conversation later.
      this.update(job, { authSource: ev.apiKeySource ?? null, sessionId: ev.session_id ?? job.sessionId ?? null });
    } else if (ev.type === 'result') {
      this.update(job, {
        summary: ev.result ?? null,
        costUsd: ev.total_cost_usd ?? null,
        claudeError: ev.is_error || undefined,
      });
    }
  }

  async finish(job, code, stderr) {
    // Conflicts Claude didn't get to: the work is still saved below, but the job counts as unfinished, so the
    // branch isn't merged as if it were done (its leftover conflict markers also block merging, see mergeCheck).
    const { stdout: unmerged } = await git(['diff', '--name-only', '--diff-filter=U'], { cwd: job.worktree, allowFail: true });
    const unresolved = unmerged.split('\n').filter(Boolean);
    // Safety net: commit anything Claude left uncommitted so the work is not lost.
    const { stdout: dirty } = await git(['status', '--porcelain'], { cwd: job.worktree });
    const { code: midMerge } = await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: job.worktree, allowFail: true });
    if (dirty.trim() || midMerge === 0) {
      await git(['add', '-A'], { cwd: job.worktree });
      await git(['commit', '--no-verify', '-m', `WIP: uncommitted changes left by Claude\n\nTask: ${job.prompt.slice(0, 500)}`], {
        cwd: job.worktree,
        allowFail: true,
      });
    }
    await this.repo.run(['worktree', 'remove', '--force', job.worktree], { allowFail: true });

    const headSha = await this.repo.resolve(job.branch);
    const ok = code === 0 && !job.claudeError && unresolved.length === 0;
    const leftNote = unresolved.length
      ? `Claude stopped before sorting out every conflict. Still unresolved: ${unresolved.join(', ')}.`
      : null;
    this.update(job, {
      status: ok ? 'done' : 'failed',
      endedAt: Date.now(),
      activity: ok ? (headSha === (job.startSha ?? job.baseSha) ? 'Finished without committing anything' : 'Finished') : 'Failed',
      summary: leftNote
        ? [leftNote, job.summary].filter(Boolean).join('\n\n')
        : job.summary || (ok ? null : stderr.trim() || `Claude exited with code ${code}`),
    });
    this.save();
  }
}

/** The Claude session id in a job's log (the first event that names one), or null. */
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
