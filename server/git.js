import { execFile } from 'node:child_process';

/**
 * Run git and resolve with { code, stdout, stderr }.
 * Throws on non-zero exit unless `allowFail` is set.
 */
export function git(args, { cwd, allowFail = false, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      {
        cwd,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        if (code !== 0 && !allowFail) {
          reject(new Error(`git ${args.join(' ')} failed (${code}): ${(stderr || err?.message || '').trim()}`));
        } else {
          resolve({ code, stdout, stderr });
        }
      },
    );
    if (input !== undefined) child.stdin.end(input);
  });
}
