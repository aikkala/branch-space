import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';

const ALLOWED_TOOLS = process.env.CLAUDE_ALLOWED_TOOLS || 'Bash,Read,Edit,Write,Glob,Grep,TodoWrite';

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
  if (job.kind === 'resolve') {
    lines.push(
      '',
      `A merge of \`${job.mergeSource}\` into this branch is in progress and has conflicts.`,
      'Resolve every conflict so that both sides\' intentions are kept, run the tests, then complete the merge with git commit.',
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

  update(job, patch) {
    Object.assign(job, patch);
    this.emit('job', job);
  }

  /**
   * Create `branch` from `base` and let Claude work on it.
   * kind 'task': plain task. kind 'resolve': start a merge of `mergeSource` first and resolve conflicts.
   */
  async start({ branch, base, prompt, kind = 'task', mergeSource }) {
    const repo = this.repo;
    if (!(await repo.validBranchName(branch))) throw new Error(`'${branch}' is not a valid branch name`);
    if (await repo.branchExists(branch)) throw new Error(`Branch '${branch}' already exists`);

    const baseSha = await repo.resolve(base);
    const worktree = path.join(this.dataDir, 'worktrees', branch.replace(/[^\w.-]+/g, '_'));
    await repo.run(['branch', branch, baseSha]);
    await repo.run(['worktree', 'add', '--force', worktree, branch]);

    if (kind === 'resolve') {
      await git(['merge', '--no-ff', '--no-commit', mergeSource], { cwd: worktree, allowFail: true });
    }

    const job = {
      id: `${Date.now().toString(36)}`,
      branch,
      base,
      baseSha,
      kind,
      mergeSource,
      prompt,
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
    if (process.env.CLAUDE_MODEL) args.push('--model', process.env.CLAUDE_MODEL);

    // Use the CLI's claude.ai login (subscription), never API credits, unless explicitly allowed.
    const env = { ...process.env };
    if (process.env.BRANCH_SPACE_USE_API_KEY !== '1') {
      delete env.ANTHROPIC_API_KEY;
      delete env.ANTHROPIC_AUTH_TOKEN;
    }
    const child = spawn(process.env.CLAUDE_BIN || 'claude', args, {
      cwd: job.worktree,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.end(job.prompt);
    const log = fs.createWriteStream(job.log);

    let buf = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      log.write(chunk);
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.trim()) this.onEvent(job, line);
      }
    });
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
      this.update(job, { authSource: ev.apiKeySource ?? null });
    } else if (ev.type === 'result') {
      this.update(job, {
        summary: ev.result ?? null,
        costUsd: ev.total_cost_usd ?? null,
        claudeError: ev.is_error || undefined,
      });
    }
  }

  async finish(job, code, stderr) {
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
    const ok = code === 0 && !job.claudeError;
    this.update(job, {
      status: ok ? 'done' : 'failed',
      endedAt: Date.now(),
      activity: ok ? (headSha === job.baseSha ? 'Finished without committing anything' : 'Finished') : 'Failed',
      summary: job.summary || (ok ? null : stderr.trim() || `Claude exited with code ${code}`),
    });
    this.save();
  }
}

function describeTool(part) {
  const input = part.input ?? {};
  const target = input.file_path ?? input.path ?? input.pattern ?? input.command ?? input.description ?? '';
  const short = String(target).replace(/\s+/g, ' ').slice(0, 120);
  return `${part.name}${short ? `: ${short}` : ''}`;
}
