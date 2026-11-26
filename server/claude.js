import { spawn } from 'node:child_process';
import { rateLimits } from './limits.js';
import { modelArgs, readModelChoices } from './models.js';

let limits = rateLimits;
/** For tests: where spawnClaude reports usage limits. */
export function setLimitsStore(store) {
  limits = store;
}

let modelChoices = () => readModelChoices();
/** For tests: where spawnClaude reads the model and reasoning level chosen for each kind of work. */
export function setModelChoices(read) {
  modelChoices = read;
}

/**
 * Start the Claude Code CLI with `args` in `cwd`, feeding `input` on stdin.
 * Uses the CLI's claude.ai login (subscription), never API credits, unless BRANCH_SPACE_USE_API_KEY=1.
 * `use` says what kind of work this is (see MODEL_USES in models.js): it picks the model and reasoning level chosen
 * for it in Settings.
 */
export function spawnClaude(args, { cwd, input, env: extraEnv = {}, bin = process.env.CLAUDE_BIN || 'claude', use = null }) {
  const fullArgs = [...args, ...modelArgs(use, modelChoices())];
  const env = { ...process.env, ...extraEnv };
  if (process.env.BRANCH_SPACE_USE_API_KEY !== '1') {
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
  }
  const child = spawn(bin, fullArgs, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {}); // the process may exit before reading its input
  child.stdin.end(input);
  // Every Claude run says how much of the usage limits is used: keep the latest for the top bar.
  if (child.stdout) eachLine(child.stdout, (line) => limits.record(line));
  return child;
}

/** Call `onLine` for every complete line written to `stream`. */
export function eachLine(stream, onLine) {
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim()) onLine(line);
    }
  });
  stream.on('end', () => {
    if (buf.trim()) onLine(buf);
    buf = '';
  });
}

/** A one-line, human-readable description of a tool call, for "what is Claude doing" displays. */
export function describeTool(part) {
  const input = part.input ?? {};
  const target = input.file_path ?? input.path ?? input.pattern ?? input.command ?? input.description ?? '';
  const short = String(target).replace(/\s+/g, ' ').slice(0, 120);
  return `${part.name}${short ? `: ${short}` : ''}`;
}

/**
 * Run Claude read-only (it may look at files in `cwd`, and in the folders `addDirs`, but not change anything) on `prompt`.
 * Calls `onActivity(text)` with what it is doing. Resolves with Claude's final reply; rejects with a plain reason.
 * Returns { done: Promise<string>, stop() }.
 */
export function runReadOnlyClaude({ cwd, prompt, bin, onActivity = () => {}, tools = 'Read,Glob,Grep', addDirs = [], use = 'review' }) {
  const args = [
    '-p',
    // Folders besides `cwd` Claude may read (e.g. the copy of a commit's files for "Report an issue").
    ...addDirs.flatMap((d) => ['--add-dir', d]),
    '--output-format', 'stream-json',
    '--verbose',
    '--allowedTools', tools,
    '--disallowedTools', 'Bash,Edit,Write,NotebookEdit,MultiEdit,WebFetch,WebSearch,Task',
  ];
  let child;
  const done = new Promise((resolve, reject) => {
    try {
      child = spawnClaude(args, { cwd, input: prompt, bin, use });
    } catch (err) {
      reject(new Error(`Could not start Claude: ${err.message}`));
      return;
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
          if (part.type === 'tool_use') onActivity(`Looking around · ${describeTool(part)}`);
          else if (part.type === 'text' && part.text.trim() && !/^[[{`]/.test(part.text.trim())) onActivity(part.text.trim().slice(0, 200));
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
      if (startError) reject(new Error(`Could not start Claude: ${startError.message}`));
      else if (signal && result == null) reject(new Error('Stopped'));
      else if (result == null || isError || code !== 0) reject(new Error((isError && result) || stderr.trim() || `Claude stopped unexpectedly (exit code ${code})`));
      else resolve(result);
    });
  });
  return { done, stop: () => child?.kill('SIGTERM') };
}
