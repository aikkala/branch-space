import { spawn } from 'node:child_process';

/**
 * Start the Claude Code CLI with `args` in `cwd`, feeding `input` on stdin.
 * Uses the CLI's claude.ai login (subscription), never API credits, unless BRANCH_SPACE_USE_API_KEY=1.
 */
export function spawnClaude(args, { cwd, input, bin = process.env.CLAUDE_BIN || 'claude' }) {
  const fullArgs = [...args];
  if (process.env.CLAUDE_MODEL) fullArgs.push('--model', process.env.CLAUDE_MODEL);
  const env = { ...process.env };
  if (process.env.BRANCH_SPACE_USE_API_KEY !== '1') {
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
  }
  const child = spawn(bin, fullArgs, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {}); // the process may exit before reading its input
  child.stdin.end(input);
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
