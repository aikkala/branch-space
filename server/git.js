import { execFile } from 'node:child_process';

/**
 * Run git and resolve with { code, stdout, stderr }.
 * Throws on non-zero exit unless `allowFail` is set. `env`: extra environment variables for git (e.g. GIT_INDEX_FILE).
 */
export function git(args, { cwd, allowFail = false, input, env = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      {
        cwd,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', ...(env ?? {}) },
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

/**
 * Extra git options that borrow the GitHub CLI's sign-in for https downloads from github.com (what
 * `gh auth setup-git` would set up), for private projects when a plain download is refused.
 */
export const GH_CREDENTIALS = ['-c', 'credential.https://github.com.helper=', '-c', `credential.https://github.com.helper=!${process.env.GH_BIN || 'gh'} auth git-credential`];

/** Does this git error look like the download was refused for want of a sign-in? */
export const needsSignIn = (stderr) => /username|authenticat|credential|403|401/i.test(String(stderr ?? ''));
