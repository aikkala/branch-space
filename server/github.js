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
