import { spawn } from 'node:child_process';
import { git } from './git.js';
import { accountEnv, projectAccount } from './accounts.js';
import { scrubCredentials } from './remote.js';
import { branchNameFor } from './suggest.js';

/**
 * Trial: building one waiting task in Claude's cloud (Claude Code on the web) instead of on this computer, so Branch
 * Space can run on a small always-on machine. See docs/cloud-builds.md for what was found out and what this can't do.
 *
 * - "Build in Claude cloud" (a waiting task, projects on GitHub only) starts a cloud session with
 *   `claude --cloud "<task>"` in the project's folder. The session clones the project from GitHub, and is told to start
 *   from the task's starting branch and to push its work, once finished, as the branch Branch Space would have made
 *   for the task (`feature/…`).
 * - Claude Code has no official way to ask a cloud session how it is doing, so Branch Space watches GitHub for that
 *   branch instead (every minute). Once it is there and hasn't changed for a minute, it is downloaded as a branch of
 *   its own, the task is done (ready for review, like any other), and the person is told.
 * - When starting fails, or nothing is pushed within a few hours (or the person stops waiting), the task "didn't
 *   finish" and can go to the cloud again or be built here.
 *
 * The task keeps its state on the task list (status 'cloud', and `cloud`: { url, sessionId, branch, startedAt,
 * seenSha, seenAt, checkedAt, failed }), so it survives a restart. All of this lives here, so the trial is easy to
 * remove: the task list only knows the 'cloud' status (server/tasks.js).
 */

/** How often GitHub is checked for the branches of tasks in the cloud. */
export const CLOUD_CHECK_SECONDS = Number(process.env.CLOUD_CHECK_SECONDS ?? 60);
/** How long a cloud session may take before Branch Space stops waiting for its branch. */
export const CLOUD_GIVE_UP_MS = Number(process.env.CLOUD_GIVE_UP_HOURS ?? 4) * 60 * 60 * 1000;
/** The branch counts as finished once it has stayed the same for this long (Claude may push more than once). */
export const CLOUD_STEADY_MS = 50 * 1000;
/** How long starting a cloud session may take before it counts as failed. */
const START_TIMEOUT_MS = 3 * 60 * 1000;

/** Why a project can't use Claude's cloud (plain words), or null when it can: it has to be on GitHub. */
export function cloudUnavailable({ github }) {
  if (!github) {
    return "Claude's cloud gets the project from GitHub, and this project isn't on GitHub. Put it on GitHub first to use this.";
  }
  return null;
}

/** What the cloud session is asked to do: the task, where to start from, and the branch to push the result to. */
export function cloudPrompt({ title, prompt, branch, base }) {
  return [
    `Task: ${title}`,
    '',
    String(prompt).trim(),
    '',
    '---',
    'How to work on this task (it was sent here by Branch Space, which watches GitHub for the result):',
    `1. Start from the branch \`${base}\`: run \`git fetch origin ${base}\` and \`git checkout -B ${branch} FETCH_HEAD\`.`,
    `2. Build the task on the new branch \`${branch}\`, with tests where the project has them, and commit your work with clear messages.`,
    `3. Only when the work is completely finished, push it to GitHub under exactly this name: \`git push -u origin ${branch}\`.`,
    '   Push it once, at the end: Branch Space treats the branch appearing on GitHub as the sign that you are done.',
    '   Do not push it to any other branch, do not merge it into anything, and do not open a pull request.',
    "4. Files that aren't in git (data, large files) are not here. If the task needs them, the task above says how to",
    '   get them (for example a link to download them from). If it does not, and you cannot do without them, say so in',
    '   a short note in the commit message.',
  ].join('\n');
}

/** The cloud session's address and id from what `claude --cloud` printed, or null when it printed none. */
export function parseCloudStart(text) {
  const s = String(text ?? '');
  const url = s.match(/https:\/\/claude\.ai\/code\/[^\s?"']+(?:\?[^\s"']*)?/)?.[0] ?? null;
  const sessionId = s.match(/Session ID:\s*(\S+)/)?.[1] ?? url?.match(/\/code\/((?:session|cse)_[A-Za-z0-9_-]+)/)?.[1] ?? s.match(/\b((?:session|cse)_[A-Za-z0-9]{6,})\b/)?.[1] ?? null;
  if (!url && !sessionId) return null;
  return { url: url ?? `https://claude.ai/code/${sessionId}`, sessionId };
}

/** The last few lines of what a failed `claude --cloud` printed, as a plain reason. */
export function startFailure(text, code) {
  const lines = scrubCredentials(String(text ?? ''))
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const last = lines.slice(-3).join(' ').slice(0, 400);
  return last ? `Claude's cloud didn't start the work: ${last}` : `Claude's cloud didn't start the work (the claude command stopped with code ${code}).`;
}

/**
 * What to do with a task in the cloud, given what GitHub has for its branch now (`remoteSha`, null when the branch
 * isn't there): 'wait' (nothing yet, or it changed just now), 'done' (there and unchanged for a while), or 'give-up'
 * (nothing pushed in time). Also says what to remember about the branch: { action, seenSha, seenAt }.
 */
export function cloudStep(cloud, remoteSha, { now = Date.now(), giveUpMs = CLOUD_GIVE_UP_MS, steadyMs = CLOUD_STEADY_MS } = {}) {
  if (!remoteSha) {
    if (now - (cloud.startedAt ?? now) > giveUpMs) return { action: 'give-up', seenSha: null, seenAt: null };
    return { action: 'wait', seenSha: null, seenAt: null };
  }
  if (cloud.seenSha !== remoteSha) return { action: 'wait', seenSha: remoteSha, seenAt: now };
  if (now - (cloud.seenAt ?? now) >= steadyMs) return { action: 'done', seenSha: remoteSha, seenAt: cloud.seenAt };
  return { action: 'wait', seenSha: remoteSha, seenAt: cloud.seenAt };
}

/**
 * Start `claude --cloud <prompt>` in `cwd` (with the Claude account chosen for the project), and resolve with
 * { url, sessionId } once it has said which session it made. Rejects with a plain reason when it fails.
 */
export function launchCloud({ prompt, name, cwd, bin = process.env.CLAUDE_BIN || 'claude', timeoutMs = START_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...accountEnv(projectAccount(cwd)) };
    // Cloud sessions run on the person's Claude plan, never on API credits.
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    // No input at all: `claude --cloud <description>` refuses piped input.
    const child = spawn(bin, ['--cloud', prompt, '--name', name], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let settled = false;
    let grace = null;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(() => reject(new Error("Claude's cloud didn't answer within a few minutes, so nothing was started here. Try again later.")));
    }, timeoutMs);
    const look = (chunk) => {
      out += chunk;
      const found = parseCloudStart(out);
      // Once it has said which session it made, the session runs in the cloud by itself: if the command stays open
      // (to follow along in a terminal), it is closed after a moment.
      if (found && !grace) {
        grace = setTimeout(() => {
          finish(() => resolve(parseCloudStart(out)));
          if (child.exitCode === null) child.kill();
        }, 3000);
      }
    };
    child.stdout.on('data', look);
    child.stderr.on('data', look);
    child.on('error', (err) => finish(() => reject(new Error(err.code === 'ENOENT' ? "Claude Code isn't installed on this computer (the claude command wasn't found)." : err.message))));
    child.on('close', (code) => {
      clearTimeout(grace);
      const found = parseCloudStart(out);
      if (found) finish(() => resolve(found));
      else finish(() => reject(new Error(startFailure(out, code))));
    });
  });
}

export class CloudBuilds {
  /**
   * `repo`: the project's Repo; `tasks`: its task list (Tasks); `project`: { id, name } for notifications;
   * `notify(event)` tells the person (see notify.js); `onBranch()` redraws the picture once a branch came in.
   * `launch` and `run` (git in the project's folder) can be swapped for tests.
   */
  constructor({ repo, tasks, project, github = async () => null, notify = () => {}, onBranch = () => {}, log = console, launch = launchCloud, run = null, now = () => Date.now(), giveUpMs = CLOUD_GIVE_UP_MS, steadyMs = CLOUD_STEADY_MS }) {
    Object.assign(this, { repo, tasks, project, github, notify, onBranch, log, launch, now, giveUpMs, steadyMs });
    this.run = run ?? ((args) => git(args, { cwd: repo.path, allowFail: true }));
    this.checking = null;
    this.timer = null;
  }

  /** Check GitHub every `seconds` for the branches of tasks in the cloud (also once right away). */
  watch(seconds = CLOUD_CHECK_SECONDS) {
    if (seconds > 0) this.timer = setInterval(() => this.check(), seconds * 1000);
    setTimeout(() => this.check(), 0);
    return this;
  }

  close() {
    clearInterval(this.timer);
  }

  /** The commit GitHub has for `branch`, or null when it has no such branch (or GitHub couldn't be reached: `offline`). */
  async remoteSha(branch) {
    const r = await this.run(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]);
    if (r.code !== 0) return { offline: true, sha: null };
    return { offline: false, sha: r.stdout.trim().split(/\s+/)[0] || null };
  }

  /**
   * "Build in Claude cloud" for the task `id` (waiting, or one whose last cloud attempt didn't finish). Resolves with
   * the task once the cloud session has started; rejects with a plain reason (the task is then as it was).
   */
  async start(id) {
    let task = this.tasks.get(id);
    const why = cloudUnavailable({ github: await this.github() });
    if (why) throw new Error(why);
    if (task.status === 'failed' && task.cloud) task = this.tasks.retry(id);
    if (task.status !== 'waiting') throw new Error('Only a task that is waiting can be sent to the cloud');
    if (task.resumeFrom) throw new Error('Claude has already started on this task here, so it carries on here. Use "Continue this task" instead.');
    const base = task.base;
    await this.checkBase(base);
    const branch = await this.freeName(task.title);
    task.status = 'cloud'; // claimed, so autopilot doesn't start it meanwhile
    task.cloud = { starting: true, branch };
    this.tasks.changed();
    let session;
    try {
      session = await this.launch({ prompt: cloudPrompt({ title: task.title, prompt: task.prompt, branch, base }), name: task.title, cwd: this.repo.path });
    } catch (err) {
      Object.assign(task, { status: 'waiting', cloud: null });
      this.tasks.changed();
      throw err;
    }
    this.tasks.dropMergeProposal(task);
    Object.assign(task, {
      branch,
      startedFrom: base,
      startedAt: this.now(),
      endedAt: null,
      note: null,
      gatherInto: null,
      cloud: { url: session.url, sessionId: session.sessionId, branch, startedAt: this.now(), seenSha: null, seenAt: null, checkedAt: null, failed: false },
    });
    this.tasks.changed();
    return task;
  }

  /** The cloud starts from GitHub's copy of `base`: it has to be there, with all of this computer's work on it. */
  async checkBase(base) {
    const r = await this.run(['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]);
    if (r.code !== 0) {
      const there = await this.remoteSha(base);
      if (there.offline) throw new Error("Couldn't reach GitHub just now. Check the internet connection and try again.");
      throw new Error(`The task starts from ${base}, which isn't on GitHub, so Claude's cloud can't start from it. Send ${base} to GitHub first, or change the task to start from another branch.`);
    }
    const local = await this.run(['rev-parse', '--verify', '--quiet', `refs/heads/${base}`]);
    if (local.code !== 0) return; // only on GitHub: fine
    const pushed = await this.run(['merge-base', '--is-ancestor', `refs/heads/${base}`, `refs/remotes/origin/${base}`]);
    if (pushed.code !== 0) {
      throw new Error(`${base} has work on this computer that isn't on GitHub yet, and Claude's cloud only sees GitHub's copy. Send ${base} to GitHub first, or build the task here.`);
    }
  }

  /** The branch name Branch Space would give the task, not used here or on GitHub. */
  async freeName(title) {
    const taken = new Set((await this.repo.branches()).map((b) => b.name));
    for (const t of this.tasks.tasks) if (t.cloud?.branch) taken.add(t.cloud.branch);
    for (;;) {
      const name = branchNameFor('feature', title, taken);
      const there = await this.remoteSha(name);
      if (!there.sha) return name;
      taken.add(name);
    }
  }

  /** "Stop waiting": Branch Space no longer watches for the task's branch; the task can be tried again or built here. */
  stopWaiting(id) {
    const task = this.tasks.get(id);
    if (task.status !== 'cloud') throw new Error("This task isn't being built in the cloud");
    if (task.cloud?.starting) throw new Error("The cloud session is still starting. Wait a moment, then try again.");
    this.fail(task, 'You stopped waiting for the cloud. If the cloud session still finishes, its work is on GitHub as ' + task.branch + '.', { tell: false });
    return task;
  }

  fail(task, note, { tell = true } = {}) {
    Object.assign(task, { status: 'failed', note, endedAt: this.now(), branch: null, cloud: { ...task.cloud, failed: true } });
    this.tasks.changed();
    if (tell) {
      this.notify({
        kind: 'unfinished',
        key: `cloud:${this.project.id}:${task.id}:${task.cloud.startedAt}:failed`,
        project: this.project,
        title: task.title,
        what: "Claude's cloud didn't finish this task",
        open: { place: 'tasks' },
      });
    }
  }

  /** Look on GitHub for the branches of every task in the cloud (one check at a time). */
  check() {
    this.checking ??= (async () => {
      for (const task of this.tasks.tasks.filter((t) => t.status === 'cloud' && !t.cloud?.starting)) {
        try {
          await this.checkOne(task);
        } catch (err) {
          this.log.error(`branch-space: couldn't check the cloud's work on ${task.cloud?.branch}: ${err.message}`);
        }
      }
    })().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  async checkOne(task) {
    const cloud = task.cloud ?? {};
    const there = await this.remoteSha(cloud.branch);
    if (there.offline) return; // try again next time; the clock to give up still runs
    const step = cloudStep(cloud, there.sha, { now: this.now(), giveUpMs: this.giveUpMs, steadyMs: this.steadyMs });
    if (step.action === 'give-up') {
      const hours = Math.round(this.giveUpMs / 3600000);
      return this.fail(task, `Nothing came back from Claude's cloud within ${hours} ${hours === 1 ? 'hour' : 'hours'}. The cloud session may have stopped or got stuck: open it to see what happened, then try again or build the task here.`);
    }
    task.cloud = { ...cloud, seenSha: step.seenSha, seenAt: step.seenAt, checkedAt: this.now() };
    if (step.action === 'wait') {
      this.tasks.changed();
      return;
    }
    await this.bringIn(task);
  }

  /** The cloud's branch is on GitHub and finished: download it as a branch here, and mark the task done. */
  async bringIn(task) {
    const branch = task.cloud.branch;
    const fetched = await this.run(['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
    if (fetched.code !== 0) return; // next time
    if (!(await this.repo.branchExists(branch))) {
      const made = await this.run(['branch', '--no-track', branch, `refs/remotes/origin/${branch}`]);
      if (made.code !== 0) throw new Error(made.stderr.trim() || `couldn't make the branch ${branch}`);
    }
    Object.assign(task, { status: 'done', branch, endedAt: this.now(), note: null });
    this.tasks.changed();
    this.onBranch(branch);
    this.notify({
      kind: 'done',
      key: `cloud:${this.project.id}:${task.id}:${task.cloud.startedAt}:done`,
      project: this.project,
      title: task.title,
      what: "Claude finished this task in the cloud. It's ready for you to review",
      open: { branch, place: 'branch' },
    });
  }
}
