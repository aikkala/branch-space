import { runCommand, githubRepoFromUrl } from './prs.js';
import { scrubCredentials } from './remote.js';

/**
 * What is waiting on GitHub: the project's open pull requests ("PRs") and open issues, all of them (not only the
 * PRs made from this app). Read with the GitHub CLI (`gh`); nothing is changed on GitHub.
 *
 * Each PR gets a `stage`, the one thing it is waiting for, so the page can group and colour them:
 *   draft     – still being written (marked as a draft)
 *   conflict  – clashes with the branch it should go into
 *   failing   – GitHub's automatic checks failed
 *   changes   – a reviewer asked for changes
 *   ready     – approved, can be accepted
 *   review    – waiting for someone to look at it
 * Issues get `stage` 'assigned' (someone is on it) or 'unassigned'.
 */

const PR_FIELDS = 'number,title,url,author,headRefName,baseRefName,isDraft,createdAt,updatedAt,reviewDecision,mergeable,labels,comments,statusCheckRollup,isCrossRepository';
const ISSUE_FIELDS = 'number,title,url,author,createdAt,updatedAt,labels,comments,assignees';
const LIMIT = 100;

const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
const PENDING = new Set(['PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED']);

/** 'failing' | 'pending' | 'passing' | null (no checks) from `gh`'s statusCheckRollup list. */
export function checksSummary(rollup) {
  if (!Array.isArray(rollup) || rollup.length === 0) return null;
  let pending = false;
  for (const c of rollup) {
    const result = String(c.conclusion || c.state || '').toUpperCase();
    if (FAILED.has(result)) return 'failing';
    if (PENDING.has(result) || (c.status && String(c.status).toUpperCase() !== 'COMPLETED')) pending = true;
  }
  return pending ? 'pending' : 'passing';
}

/** The one thing a PR is waiting for (see the list at the top). */
export function prStage(pr) {
  if (pr.isDraft) return 'draft';
  if (String(pr.mergeable).toUpperCase() === 'CONFLICTING') return 'conflict';
  if (checksSummary(pr.statusCheckRollup) === 'failing') return 'failing';
  const review = String(pr.reviewDecision ?? '').toUpperCase();
  if (review === 'CHANGES_REQUESTED') return 'changes';
  if (review === 'APPROVED') return 'ready';
  return 'review';
}

const who = (a) => a?.login ?? a?.name ?? null;
const labels = (list) => (list ?? []).map((l) => ({ name: l.name, color: l.color ?? null }));
const count = (v) => (Array.isArray(v) ? v.length : typeof v?.totalCount === 'number' ? v.totalCount : 0);

/** The page's view of one PR from `gh pr list --json …`. */
export function shapePr(pr) {
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: who(pr.author),
    branch: pr.headRefName ?? null,
    base: pr.baseRefName ?? null,
    fromFork: !!pr.isCrossRepository,
    createdAt: pr.createdAt ?? null,
    updatedAt: pr.updatedAt ?? null,
    labels: labels(pr.labels),
    comments: count(pr.comments),
    checks: checksSummary(pr.statusCheckRollup),
    stage: prStage(pr),
  };
}

/** The page's view of one issue from `gh issue list --json …`. */
export function shapeIssue(issue) {
  const assignees = (issue.assignees ?? []).map(who).filter(Boolean);
  return {
    number: issue.number,
    title: issue.title,
    url: issue.url,
    author: who(issue.author),
    createdAt: issue.createdAt ?? null,
    updatedAt: issue.updatedAt ?? null,
    labels: labels(issue.labels),
    comments: count(issue.comments),
    assignees,
    stage: assignees.length ? 'assigned' : 'unassigned',
  };
}

const oldestFirst = (a, b) => String(a.createdAt).localeCompare(String(b.createdAt));

const ISSUE_DETAIL_FIELDS = 'number,title,url,body,author,labels,comments,state';
const MAX_BODY = 6000;
const MAX_COMMENT = 1500;
const MAX_COMMENTS = 10;

const clip = (text, max) => {
  const s = String(text ?? '').trim();
  return s.length > max ? `${s.slice(0, max).trimEnd()}\n[…cut short]` : s;
};

/** The task list's title for a task made from an issue. */
export function issueTaskTitle(issue) {
  return `Issue #${issue.number}: ${String(issue.title ?? '').trim()}`.slice(0, 120);
}

/**
 * What Claude is asked to do for a task made from a GitHub issue (from `gh issue view --json …`): the issue's
 * title, text and the latest comments, and a reminder to mention the issue so GitHub links the work to it.
 */
export function issueTaskPrompt(issue, github) {
  const lines = [
    `Resolve GitHub issue #${issue.number}${github ? ` in ${github}` : ''}: ${String(issue.title ?? '').trim()}`,
    '',
  ];
  if (issue.url) lines.push(`Issue: ${issue.url}`);
  const author = who(issue.author);
  if (author) lines.push(`Opened by: ${author}`);
  const names = labels(issue.labels).map((l) => l.name);
  if (names.length) lines.push(`Labels: ${names.join(', ')}`);
  lines.push('', 'What the issue says:', clip(issue.body, MAX_BODY) || '(The issue has no description beyond its title.)');
  const comments = Array.isArray(issue.comments) ? issue.comments.filter((c) => String(c?.body ?? '').trim()) : [];
  if (comments.length) {
    const shown = comments.slice(-MAX_COMMENTS);
    lines.push('', comments.length > shown.length ? `Latest ${shown.length} of ${comments.length} comments:` : 'Comments:');
    for (const c of shown) lines.push('', `${who(c.author) ?? 'someone'} wrote:`, clip(c.body, MAX_COMMENT));
  }
  lines.push('', `When you commit, mention "#${issue.number}" in the commit message so the work is linked to the issue.`);
  return lines.join('\n');
}

/**
 * Reads and briefly remembers what is open on GitHub for one project.
 * `repo` is a Repo; `run(cmd, args, { cwd })` runs `gh` (replaceable in tests).
 */
export class GithubOverview {
  constructor(repo, { run = runCommand, gh = process.env.GH_BIN || 'gh', maxAgeMs = 60_000, now = Date.now } = {}) {
    this.repo = repo;
    this.runCmd = run;
    this.ghBin = gh;
    this.maxAgeMs = maxAgeMs;
    this.now = now;
    this.last = null;
    this.loading = null;
  }

  async gh(args) {
    const r = await this.runCmd(this.ghBin, args, { cwd: this.repo.path });
    if (r.code === 'ENOENT') {
      throw new Error('Seeing PRs and issues needs the GitHub command-line tool. Install it from https://cli.github.com and sign in by running "gh auth login" in a terminal.');
    }
    if (r.code !== 0) {
      const msg = scrubCredentials((r.stderr || r.stdout).trim());
      throw new Error(/auth login|not logged in|authenticat/i.test(msg) ? `GitHub doesn't know who you are yet. Run "gh auth login" in a terminal, then try again. (${msg})` : msg || 'GitHub did not answer');
    }
    return r.stdout;
  }

  async githubRepo() {
    const { code, stdout } = await this.repo.run(['config', '--get', 'remote.origin.url'], { allowFail: true });
    return code === 0 ? githubRepoFromUrl(stdout.trim()) : null;
  }

  /**
   * Resolves to { github, prs, issues, fetchedAt, error? }. `github` is "owner/name", or null when the project
   * isn't on GitHub (then the lists are empty). Asks GitHub again when the last answer is older than `maxAgeMs`,
   * or when `fresh` is set.
   */
  async view({ fresh = false } = {}) {
    if (!fresh && this.last && this.now() - this.last.fetchedAt < this.maxAgeMs) return this.last;
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /**
   * One issue in full (its text and comments), ready to become a task:
   * resolves to { number, title, url, prompt, taskTitle }.
   */
  async issueForTask(number) {
    const n = Number(number);
    if (!Number.isInteger(n) || n <= 0) throw new Error('That is not an issue number');
    const github = await this.githubRepo();
    if (!github) throw new Error("This project isn't on GitHub, so it has no issues");
    const issue = JSON.parse(await this.gh(['issue', 'view', String(n), '--repo', github, '--json', ISSUE_DETAIL_FIELDS]));
    return {
      number: issue.number,
      title: issue.title,
      url: issue.url ?? null,
      prompt: issueTaskPrompt(issue, github),
      taskTitle: issueTaskTitle(issue),
    };
  }

  async load() {
    const github = await this.githubRepo();
    if (!github) {
      this.last = { github: null, prs: [], issues: [], fetchedAt: this.now() };
      return this.last;
    }
    try {
      const [prs, issues] = await Promise.all([
        this.gh(['pr', 'list', '--repo', github, '--state', 'open', '--limit', String(LIMIT), '--json', PR_FIELDS]),
        this.gh(['issue', 'list', '--repo', github, '--state', 'open', '--limit', String(LIMIT), '--json', ISSUE_FIELDS]),
      ]);
      this.last = {
        github,
        prs: JSON.parse(prs || '[]').map(shapePr).sort(oldestFirst),
        issues: JSON.parse(issues || '[]').map(shapeIssue).sort(oldestFirst),
        fetchedAt: this.now(),
      };
    } catch (err) {
      // Keep showing what we had before, with the reason it couldn't be refreshed.
      this.last = { github, prs: this.last?.prs ?? [], issues: this.last?.issues ?? [], fetchedAt: this.now(), error: err.message };
    }
    return this.last;
  }
}
