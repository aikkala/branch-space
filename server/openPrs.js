import { fetchPr, prRef } from './review.js';

/**
 * The project's open PRs on GitHub, for the picture. PRs from someone else's copy of the project (a fork) have a
 * branch that isn't here, so their code is downloaded into the hidden PR refs (`prRef`, as for reviews) and each is
 * drawn as a row of its own, out of the commit its work started from (`from`) to an end placed by when its newest commit
 * was made (`headTime`). PRs whose branch is in the project's own GitHub copy are already drawn (as
 * `origin/…` lines or local branches), so for those only the PR number is passed on, for a small tag.
 *
 * `view()` is what the project state sends as `openPrs`: { forks: [...], own: [...] }, both empty when the
 * project isn't on GitHub or GitHub can't be reached.
 */

export const OPEN_PR_FIELDS = 'number,title,headRefName,baseRefName,isCrossRepository,headRepositoryOwner,headRefOid,url,author,createdAt';

const EMPTY = Object.freeze({ forks: [], own: [] });

/**
 * How many open PRs are asked for: enough for every open PR of all but the busiest projects, as each PR from someone
 * else's copy gets its own row in the picture (the "Hide all PR lines" setting is how to turn them off).
 */
export const OPEN_PR_LIMIT = 100;

/** Turn `gh pr list` output into { forks, own } (newest first, at most `limit`). */
export function sortOpenPrs(list, limit = OPEN_PR_LIMIT) {
  const prs = (Array.isArray(list) ? list : [])
    .filter((p) => Number.isInteger(p?.number))
    .sort((a, b) => b.number - a.number)
    .slice(0, limit);
  const forks = [];
  const own = [];
  for (const p of prs) {
    const common = { number: p.number, title: String(p.title ?? ''), branch: p.headRefName ?? null, base: p.baseRefName ?? null, url: p.url ?? null };
    if (p.isCrossRepository) {
      forks.push({
        ...common,
        owner: p.headRepositoryOwner?.login ?? p.author?.login ?? null,
        author: p.author?.login ?? null,
        headSha: p.headRefOid ?? null,
      });
    } else own.push(common);
  }
  return { forks, own };
}

export class OpenPullRequests {
  /**
   * `prs`: the project's PullRequests (for `githubRepo()` and `gh`). `fetch`: downloads one PR's code (fetchPr;
   * replaceable in tests).
   */
  constructor(repo, prs, { fetch = fetchPr, limit = OPEN_PR_LIMIT } = {}) {
    this.repo = repo;
    this.prs = prs;
    this.fetch = fetch;
    this.limit = limit;
    this.state = EMPTY;
    this.running = null;
  }

  view() {
    return this.state;
  }

  /** Ask GitHub again (one check at a time). Resolves to true when what is shown changed. */
  refresh() {
    this.running ??= this.load()
      .catch(() => EMPTY) // offline, `gh` missing or not signed in: show nothing rather than complain
      .then((next) => {
        const changed = JSON.stringify(next) !== JSON.stringify(this.state);
        this.state = next;
        return changed;
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  async load() {
    const github = await this.prs.githubRepo();
    if (!github) return EMPTY;
    const out = await this.prs.gh(['pr', 'list', '--repo', github, '--state', 'open', '--limit', String(this.limit), '--json', OPEN_PR_FIELDS]);
    const { forks, own } = sortOpenPrs(JSON.parse(out || '[]'), this.limit);
    if (!forks.length) return { forks, own };
    const defaultBranch = await this.repo.defaultBranch(await this.repo.branches());
    const drawn = [];
    for (const pr of forks) {
      const sha = await this.download(pr);
      if (!sha) continue; // couldn't get its code: nothing to connect it to
      // Where its work started: the last commit it shares with the main line here.
      const base = (await this.repo.run(['merge-base', sha, `refs/heads/${defaultBranch}`], { allowFail: true })).stdout.trim() || null;
      // When its newest commit was made (seconds, like the commits' `time`), so its row ends where that falls.
      const time = Number((await this.repo.run(['log', '-1', '--format=%ct', sha], { allowFail: true })).stdout.trim());
      const { headSha, ...rest } = pr;
      drawn.push({ ...rest, sha, from: base, headTime: Number.isFinite(time) && time > 0 ? time : null });
    }
    return { forks: drawn, own };
  }

  /** The PR's code, downloaded into its hidden ref when it isn't there yet. Resolves to its tip, or null. */
  async download(pr) {
    const have = async () => (await this.repo.run(['rev-parse', '--verify', '-q', `${prRef(pr.number)}^{commit}`], { allowFail: true })).stdout.trim() || null;
    const now = await have();
    if (now && pr.headSha && now === pr.headSha) return now;
    try {
      await this.fetch(this.repo, pr.number);
    } catch {
      /* offline for this one: use what was downloaded before, if anything */
    }
    return have();
  }
}
