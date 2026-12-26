import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, runWithGithubSignIn, githubSignInHelp } from './git.js';
import { scrubCredentials } from './remote.js';

/**
 * Proposing a branch's changes as a GitHub pull request ("PR"), and following the PR until it is accepted.
 *
 * Creating a PR pushes the branch to the shared copy on GitHub (`origin`) and opens the PR with the GitHub CLI
 * (`gh`). If pushing to `origin` is not allowed (someone without write access), the branch goes to the user's own
 * fork of the project instead (made with `gh repo fork` if needed), and the PR is opened from there.
 *
 * Records are kept in DATA_DIR/prs.json: { [branch]: { url, number, title, base, state, remote, headSha, runApp,
 * createdAt, checkedAt } } where state is 'open' | 'merged' | 'closed'. A PR made elsewhere and taken in here (see
 * `adopt`) also has `adopted`, `headBranch` (its branch's name on GitHub, when that differs from the one here) and
 * `fromFork` (it comes from someone else's copy, so nothing can be sent to it from here). `sendError` says why the
 * last try to send newer changes to the PR was refused. `mergeable` is GitHub's last word on whether the PR clashes,
 * `mergeableSha` the PR tip that word was about, and `sentAt` when newer changes were last sent to the PR.
 */

/**
 * How long after newer changes were sent to a PR GitHub's "it clashes" isn't trusted yet: GitHub works out whether
 * the new changes fit a little later, and until then may still answer about the older ones.
 */
export const SEND_SETTLE_MS = 30_000;

/** Run a command and resolve with { code, stdout, stderr }; `code` is 'ENOENT' when the command is not installed. */
export function runCommand(cmd, args, { cwd } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      const code = err ? (err.code === 'ENOENT' ? 'ENOENT' : typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? err?.message ?? '') });
    });
  });
}

/** "owner/name" of a GitHub repository from its remote URL, or null when it isn't on GitHub. */
export function githubRepoFromUrl(url) {
  const m = String(url ?? '').trim().match(/github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The first https://github.com/.../pull/N address in a piece of text. */
export function findPrUrl(text) {
  return String(text ?? '').match(/https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/\d+/)?.[0] ?? null;
}

/**
 * A PR description that tells GitHub to close `issues` (numbers) when the PR is accepted: a "Closes #N" line for
 * each issue the text doesn't already close (GitHub also understands "Fixes #N", "Resolves #N" and the like).
 */
export function withClosingLines(body, issues = []) {
  const text = String(body ?? '').trimEnd();
  const missing = [...new Set(issues)].filter((n) => {
    const closes = new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s*:?\\s+#${n}(?!\\d)`, 'i');
    return !closes.test(text);
  });
  if (!missing.length) return String(body ?? '');
  const lines = missing.map((n) => `Closes #${n}`).join('\n');
  return text ? `${text}\n\n${lines}` : lines;
}

/** Nothing can be sent to this PR from here: it is from someone else's copy, or GitHub refused the last try. */
export function cantSendTo(pr) {
  return !!pr && (!!pr.fromFork || !pr.remote || !!pr.sendError);
}

const looksLikeNoPermission = (text) => /permission|denied|403|not allowed|forbidden|protected branch/i.test(text);

export class PullRequests extends EventEmitter {
  /** `run(cmd, args, { cwd })` runs `gh` (replaceable in tests). */
  constructor(repo, dataDir, { run = runCommand, gh = process.env.GH_BIN || 'gh', now = Date.now } = {}) {
    super();
    this.repo = repo;
    this.now = now;
    this.file = path.join(dataDir, 'prs.json');
    this.runCmd = run;
    this.ghBin = gh;
    this.busy = new Set(); // branches being sent right now
    this.prs = {};
    try {
      this.prs = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      /* none yet */
    }
  }

  list() {
    return this.prs;
  }

  get(branch) {
    return this.prs[branch] ?? null;
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.prs, null, 2));
  }

  set(branch, pr) {
    this.prs[branch] = pr;
    this.save();
    this.emit('pr', { branch, ...pr });
  }

  forget(branch) {
    const pr = this.prs[branch];
    if (pr) {
      delete this.prs[branch];
      this.save();
    }
    return pr ? { branch, ...pr } : null;
  }

  restore(saved) {
    if (!saved) return;
    const { branch, ...pr } = saved;
    this.set(branch, pr);
  }

  async gh(args) {
    const r = await this.runCmd(this.ghBin, args, { cwd: this.repo.path });
    if (r.code === 'ENOENT') {
      throw new Error('Sending changes to GitHub needs the GitHub command-line tool. Install it from https://cli.github.com and sign in to GitHub from here.');
    }
    if (r.code !== 0) {
      const msg = scrubCredentials((r.stderr || r.stdout).trim());
      const e = new Error(/auth login|not logged in|authenticat/i.test(msg) ? `GitHub doesn't know who you are yet. Press "Sign in to GitHub" to sign in, then try again. (${msg})` : msg);
      e.output = `${r.stdout}\n${r.stderr}`;
      throw e;
    }
    return r.stdout.trim();
  }

  async remoteUrl(name) {
    // The address as configured (`git remote get-url` would apply url.*.insteadOf rewrites).
    const { code, stdout } = await this.repo.run(['config', '--get', `remote.${name}.url`], { allowFail: true });
    return code === 0 ? stdout.trim() : null;
  }

  /** "owner/name" of the project's shared copy on GitHub (`origin`), or null when it has none. */
  async githubRepo() {
    return githubRepoFromUrl(await this.remoteUrl('origin'));
  }

  /**
   * Push `branch` to `remote` (as `remoteBranch` there, normally the same name). Resolves to null, or to
   * { text, signIn } when the push was refused. A push to GitHub over https that git can't sign in for is tried once
   * more with the GitHub CLI's sign-in (runWithGithubSignIn); if that can't sign in either, `signIn` is true and
   * `text` says how to fix it (not git's own words).
   */
  async push(remote, branch, remoteBranch = branch) {
    const args = ['push', '--quiet', remote, `refs/heads/${branch}:refs/heads/${remoteBranch}`];
    const r = await runWithGithubSignIn((a) => this.repo.run(a, { allowFail: true }), args, remote);
    if (r.code === 0) return null;
    if (r.signIn) return { text: githubSignInHelp(`${branch} wasn't sent`), signIn: true };
    return { text: scrubCredentials((r.stderr || r.stdout || '').trim() || 'the push failed'), signIn: false };
  }

  /** Push to the user's own fork on GitHub (made if needed). Resolves to { remote, owner }. */
  async pushToFork(upstream, branch) {
    const owner = await this.gh(['api', 'user', '--jq', '.login']);
    if (!owner) throw new Error("Couldn't find out your GitHub user name");
    await this.gh(['repo', 'fork', upstream, '--clone=false']); // fine if it exists already
    const forkUrl = await this.gh(['repo', 'view', `${owner}/${upstream.split('/')[1]}`, '--json', 'url', '--jq', '.url']);
    const remote = 'fork';
    const existing = await this.remoteUrl(remote);
    if (!existing) await this.repo.run(['remote', 'add', remote, `${forkUrl}.git`]);
    else if (githubRepoFromUrl(existing)?.toLowerCase() !== githubRepoFromUrl(forkUrl)?.toLowerCase()) {
      throw new Error(`This project already has a remote called "fork" that points somewhere else (${scrubCredentials(existing)})`);
    }
    const refused = await this.push(remote, branch);
    if (refused?.signIn) throw new Error(refused.text);
    if (refused) throw new Error(`Couldn't send the branch to your copy on GitHub: ${refused.text}`);
    return { remote, owner };
  }

  /**
   * Send `branch` to GitHub and open a PR into `base`. Resolves to the stored record (with `branch`).
   * If the branch already has an open PR, its newest commits are sent instead (see `sendUpdate`), unless nothing can
   * be sent to that PR (it is from someone else's copy, or GitHub refused): then a new PR is made in its place.
   */
  async create({ branch, base, title, body, runApp = false }) {
    if (!(await this.repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    if (branch === base) throw new Error(`'${branch}' is the main line itself; make a branch with your change first`);
    if (!title?.trim()) throw new Error('Give the proposal a title');
    const existing = this.prs[branch];
    if (existing?.state === 'open' && !cantSendTo(existing)) return this.sendUpdate(branch);
    if (this.busy.has(branch)) throw new Error(`'${branch}' is being sent already`);
    this.busy.add(branch);
    try {
      const originUrl = await this.remoteUrl('origin');
      const upstream = githubRepoFromUrl(originUrl);
      if (!upstream) {
        throw new Error(
          originUrl
            ? "This project's shared copy is not on GitHub, so a PR can't be made from here"
            : 'This project has no shared copy on GitHub (no "origin" remote), so there is nowhere to send a PR',
        );
      }
      const headSha = await this.repo.resolve(`refs/heads/${branch}`);

      let remote = 'origin';
      let head = branch;
      const refused = await this.push('origin', branch);
      if (refused) {
        // Only a real "no permission" goes to a fork; git not being able to sign in is said as it is.
        if (refused.signIn) throw new Error(refused.text);
        if (!looksLikeNoPermission(refused.text)) throw new Error(`Couldn't send the branch to GitHub: ${refused.text}`);
        const fork = await this.pushToFork(upstream, branch);
        remote = fork.remote;
        head = `${fork.owner}:${branch}`;
      }

      let url;
      try {
        const out = await this.gh(['pr', 'create', '--repo', upstream, '--base', base, '--head', head, '--title', title.trim(), '--body', body ?? '']);
        url = findPrUrl(out);
      } catch (err) {
        // "a pull request for branch ... already exists: <url>": use that one.
        url = /already exists/i.test(err.output ?? err.message) ? findPrUrl(err.output ?? err.message) : null;
        if (!url) throw err;
      }
      if (!url) throw new Error('GitHub did not say where the new PR is');

      const pr = {
        url,
        number: Number(url.split('/').pop()),
        title: title.trim(),
        base,
        state: 'open',
        remote,
        headSha,
        runApp: !!runApp,
        createdAt: Date.now(),
        checkedAt: Date.now(),
      };
      this.set(branch, pr);
      return { branch, ...pr };
    } finally {
      this.busy.delete(branch);
    }
  }

  /**
   * Take in an open PR that was made elsewhere (on GitHub, or from someone else's copy of the project), whose work
   * is now on the local `branch`, so the app follows it like its own: { url, number, title, base, headSha (the PR's
   * newest commit on GitHub), headBranch (its branch's name there), fromFork }. Resolves to the record (with `branch`).
   */
  adopt(branch, { url, number, title, base, headSha, headBranch, fromFork = false }) {
    const pr = {
      url,
      number,
      title: title ?? '',
      base,
      state: 'open',
      remote: fromFork ? null : 'origin',
      headSha,
      runApp: false,
      adopted: true,
      fromFork: !!fromFork,
      createdAt: Date.now(),
      checkedAt: Date.now(),
    };
    if (headBranch && headBranch !== branch) pr.headBranch = headBranch;
    this.set(branch, pr);
    return { branch, ...pr };
  }

  /** Send commits made on `branch` since its PR was created (or last updated) to the PR. */
  async sendUpdate(branch) {
    const pr = this.prs[branch];
    if (!pr) throw new Error(`'${branch}' has no PR yet`);
    if (pr.state !== 'open') throw new Error(`The PR for '${branch}' is ${pr.state} and can't take new changes`);
    if (pr.fromFork || !pr.remote) {
      throw new Error(
        "This PR comes from someone else's copy of the project, so changes can't be sent to it from here. " +
          'You can make a new PR from this branch instead.',
      );
    }
    const headSha = await this.repo.resolve(`refs/heads/${branch}`);
    if (headSha === pr.headSha) return { branch, ...pr };
    const refused = await this.push(pr.remote, branch, pr.headBranch ?? branch);
    // Not signed in isn't GitHub refusing this PR: nothing is remembered, so the same PR takes the changes once signed in.
    if (refused?.signIn) throw new Error(refused.text);
    if (refused) {
      this.set(branch, { ...pr, sendError: refused.text });
      throw new Error(
        `GitHub didn't let the newest changes be sent to this PR (${refused.text}). ` +
          'You can make a new PR from this branch instead; the old one stays as it is on GitHub.',
      );
    }
    // GitHub's word on whether the PR clashes was about the older changes: it is unknown again until GitHub has
    // looked at the new ones.
    const next = { ...pr, headSha, sentAt: this.now() };
    delete next.sendError;
    delete next.mergeable;
    delete next.mergeableSha;
    this.set(branch, next);
    return { branch, ...this.prs[branch] };
  }

  /**
   * `branch` here just took the newest version of its copy on `remote` (see catchUpFromRemote), which is what its
   * open PR has on GitHub: nothing is waiting to be sent any more. Only for a PR whose branch there has the same name.
   */
  tookNewest(branch, headSha, remote = 'origin') {
    const pr = this.prs[branch];
    if (!pr || pr.state !== 'open' || pr.fromFork || pr.remote !== remote || (pr.headBranch ?? branch) !== branch) return;
    if (pr.headSha === headSha) return;
    const next = { ...pr, headSha };
    delete next.sendError;
    this.set(branch, next);
  }

  /** Mark whether the app should run from `branch` until its PR is accepted. */
  setRunApp(branch, runApp) {
    const pr = this.prs[branch];
    if (pr && pr.runApp !== !!runApp) this.set(branch, { ...pr, runApp: !!runApp });
  }

  /**
   * Ask GitHub how each open PR is doing. Emits 'merged' ({ branch, ...pr }) for every PR that has been accepted
   * since the last check. Resolves to the list of PRs whose state changed.
   */
  async refresh() {
    const changed = [];
    for (const [branch, pr] of Object.entries(this.prs)) {
      if (pr.state !== 'open') continue;
      let info;
      try {
        info = JSON.parse(await this.gh(['pr', 'view', pr.url, '--json', 'state,mergeable,headRefOid']));
      } catch (err) {
        if (this.prs[branch]) this.prs[branch] = { ...this.prs[branch], checkError: err.message, checkedAt: Date.now() };
        continue;
      }
      if (!this.prs[branch]) continue; // removed meanwhile
      const state = String(info.state ?? '').toLowerCase();
      const now = this.now();
      const next = { ...this.prs[branch], checkedAt: now };
      delete next.checkError;
      if (state === 'merged' || state === 'closed') next.state = state;
      // GitHub's own word on whether the PR can still be accepted as it is ('MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'),
      // and which changes it is about (`mergeableSha`, the PR's tip on GitHub). Right after newer changes were sent,
      // GitHub can still say "clashes" about the older ones for a few seconds: that counts as not known yet.
      if (info.mergeable) {
        let answer = String(info.mergeable).toUpperCase();
        if (answer === 'CONFLICTING' && next.sentAt && now - next.sentAt < SEND_SETTLE_MS) answer = 'UNKNOWN';
        next.mergeable = answer;
        next.mergeableSha = info.headRefOid ?? next.headSha ?? null;
      }
      this.prs[branch] = next;
      if ((next.mergeable !== pr.mergeable || next.mergeableSha !== pr.mergeableSha) && next.state === pr.state) this.emit('pr', { branch, ...next });
      if (next.state !== pr.state) {
        changed.push({ branch, ...next });
        this.emit('pr', { branch, ...next });
        if (next.state === 'merged') this.emit('merged', { branch, ...next });
      }
    }
    this.save();
    return changed;
  }

  /**
   * PRs accepted on GitHub that this check hasn't reported before, including ones made and accepted on GitHub
   * itself (not through the app). Asks GitHub for the `limit` most recently accepted PRs; the first call reports
   * all of them (so main lines that fell behind while the app was closed catch up too), later calls only new ones.
   * Resolves to [{ number, base, branch, mergedAt }]; an empty list when the project isn't on GitHub. Throws when
   * GitHub can't be asked (offline, `gh` missing); those PRs are then reported by a later call.
   */
  async newlyMergedOnGithub({ limit = 20 } = {}) {
    const github = await this.githubRepo();
    if (!github) return [];
    const out = await this.gh(['pr', 'list', '--repo', github, '--state', 'merged', '--limit', String(limit), '--json', 'number,baseRefName,headRefName,mergedAt']);
    this.seenMerged ??= new Set();
    const fresh = [];
    for (const pr of JSON.parse(out || '[]')) {
      if (!Number.isInteger(pr.number) || this.seenMerged.has(pr.number)) continue;
      this.seenMerged.add(pr.number);
      if (pr.baseRefName) fresh.push({ number: pr.number, base: pr.baseRefName, branch: pr.headRefName ?? null, mergedAt: pr.mergedAt ?? null });
    }
    return fresh;
  }
}

/**
 * Can each open PR still go into its base branch on GitHub? When one PR is accepted, the others may now clash with
 * it. Checked here against GitHub's copy of the base (`origin/<base>`, as last downloaded; the local base when there
 * is none), and GitHub's own answer from the last check is taken into account too.
 *
 * Resolves to { [branch]: { status: 'clean' | 'conflict' | 'merged', files, against, number } } for open PRs.
 * GitHub's answer only counts while it is about the branch's tip here (`mergeableSha`, and `headSha`: what was last
 * sent), since newer changes (for example Claude fixing the clash) may have sorted it out already.
 */
export async function prConflicts(repo, prs, branches, remote = 'origin') {
  const heads = new Map(branches.map((b) => [b.name, b.sha]));
  const out = {};
  // Each base looked up once (many PRs share one), and each branch compared by the commit id already read.
  const bases = new Map(); // base -> Promise of { code, sha }
  const baseTip = (base) => {
    if (!bases.has(base)) {
      bases.set(base, repo.run(['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${base}^{commit}`], { allowFail: true })
        .then(({ code, stdout }) => ({ code, sha: stdout.trim() })));
    }
    return bases.get(base);
  };
  await Promise.all(
    Object.entries(prs).map(async ([branch, pr]) => {
      if (pr.state !== 'open' || !heads.has(branch) || !pr.base) return;
      const { code, sha } = await baseTip(pr.base);
      const against = code === 0 && sha ? sha : `refs/heads/${pr.base}`;
      let check;
      try {
        check = await repo.mergeCheck(against, heads.get(branch));
      } catch {
        return; // base branch missing here: nothing to say
      }
      // Older records have no `mergeableSha`: their answer was about `headSha`.
      const answeredFor = pr.mergeableSha ?? pr.headSha;
      const githubSays = pr.mergeable === 'CONFLICTING' && answeredFor === heads.get(branch) && pr.headSha === heads.get(branch);
      const status = check.status === 'conflict' || githubSays ? 'conflict' : check.status;
      out[branch] = {
        status,
        files: check.files ?? [],
        against: code === 0 ? `${remote}/${pr.base}` : pr.base,
        number: pr.number,
      };
    }),
  );
  return out;
}

/**
 * Bring local `branch` up to date with `remote`'s copy when it is only behind (e.g. main after a PR was merged on
 * GitHub). Never loses anything: a branch with its own commits, or checked out with unsaved changes, is left alone.
 * Resolves to true when the branch moved.
 */
export async function fastForwardFromRemote(repoPath, branch, remote = 'origin') {
  return (await catchUpFromRemote(repoPath, branch, { remote })) === 'moved';
}

/**
 * Like fastForwardFromRemote, but says what happened, so callers know whether trying again later could help:
 * - 'moved': brought up to date; 'current': already up to date (or missing on one side);
 * - 'diverged': the local branch has changes of its own, so it can't simply catch up (trying again won't help);
 * - 'offline': couldn't download from `remote`; 'dirty': checked out with unsaved changes; 'busy': `skip(branch)`
 *   said not now; 'failed': git refused (e.g. an untracked file in the way). These may sort themselves out.
 */
export async function catchUpFromRemote(repoPath, branch, { remote = 'origin', skip = () => false } = {}) {
  const run = (args, opts = {}) => git(args, { cwd: repoPath, allowFail: true, ...opts });
  if ((await run(['fetch', '--quiet', remote, `refs/heads/${branch}:refs/remotes/${remote}/${branch}`])).code !== 0) return 'offline';
  const localSha = (await run(['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).stdout.trim();
  const remoteSha = (await run(['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${branch}`])).stdout.trim();
  if (!localSha || !remoteSha || localSha === remoteSha) return 'current';
  if ((await run(['merge-base', '--is-ancestor', localSha, remoteSha])).code !== 0) return 'diverged';
  if (skip(branch)) return 'busy';
  const { stdout } = await run(['worktree', 'list', '--porcelain']);
  let cur = null;
  let worktree = null;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('worktree ')) cur = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) worktree = cur;
  }
  if (worktree) {
    const dirty = (await git(['status', '--porcelain', '--untracked-files=no'], { cwd: worktree, allowFail: true })).stdout;
    if (dirty.trim()) return 'dirty';
    const r = await git(['merge', '--ff-only', '--quiet', remoteSha], { cwd: worktree, allowFail: true });
    return r.code === 0 ? 'moved' : 'failed';
  }
  return (await run(['update-ref', `refs/heads/${branch}`, remoteSha, localSha])).code === 0 ? 'moved' : 'failed';
}
