import { GH_CREDENTIALS, needsSignIn } from './git.js';

/**
 * Remembering PRs that were accepted on GitHub's website with "Squash and merge": the branch's steps went in there as
 * one combined step, which git can't tell, so Branch Space keeps the same record for them as for branches combined here
 * (see Squashes in squash.js). PRs accepted in Branch Space are recorded as they are accepted (acceptPr in github.js).
 *
 * GitHub doesn't say how a PR was accepted, so that is worked out from the step it names for the PR (squashVerdict).
 */

/** PRs accepted longer ago than this are left alone (the first look after starting finds some). */
const RECENT_MS = 30 * 24 * 3600_000;
/** How often to ask again about a PR whose details GitHub can't give, before leaving it alone. */
const MAX_TRIES = 10;

/** The lines a change from `from` to `to` takes out and puts in, file by file, without where in the file they are. */
async function changedLines(repo, from, to) {
  const { stdout } = await repo.run(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--binary', '-U0', '--inter-hunk-context=0', from, to]);
  return stdout.split('\n').filter((l) => !l.startsWith('@@') && !l.startsWith('index ')).join('\n');
}

/**
 * Did a PR whose branch was at `head` go in as the one combined step `commit`? Resolves to 'squash', 'no' (or can't be
 * sure), or, when git doesn't have it yet, 'commit-missing' or 'head-missing'. It is a squash only when all of these hold:
 * - the step has one parent (a normal merge has two) and the branch's own steps aren't part of its history;
 * - the step isn't a copy of one of the branch's steps, which is what "Rebase and merge" makes: such a copy keeps its
 *   message word for word, while GitHub gives a combined step a message of its own (with the PR's number);
 * - the step alone changes exactly what the whole branch changed (the last step of a rebase holds only the last part).
 */
export async function squashVerdict(repo, { commit, head }) {
  const has = async (sha) => (await repo.run(['cat-file', '-e', `${sha}^{commit}`], { allowFail: true })).code === 0;
  if (!(await has(commit))) return 'commit-missing';
  if (!(await has(head))) return 'head-missing';
  const { stdout: shown } = await repo.run(['log', '-1', '--format=%P%n%B', commit]);
  const [parents, ...text] = shown.split('\n');
  const parent = parents.trim();
  if (!parent || parent.includes(' ') || (await repo.isAncestor(head, commit))) return 'no';
  const { code, stdout: base } = await repo.run(['merge-base', parent, head], { allowFail: true });
  if (code !== 0) return 'no';
  const { stdout: messages } = await repo.run(['log', '--format=%B%x00', `${parent}..${head}`]);
  const message = text.join('\n').trim();
  if (messages.split('\0').some((m) => m.trim() && m.trim() === message)) return 'no';
  const [whole, step] = await Promise.all([changedLines(repo, base.trim(), head), changedLines(repo, parent, commit)]);
  return whole && whole === step ? 'squash' : 'no';
}

/**
 * The record of a squashed PR (from combinedRecord in github.js) under the name its branch has here, when the PR is
 * followed on a branch here by another name (`prs`: PullRequests' list). That is also how a PR sent from the person's
 * own copy on GitHub, or someone else's PR brought in here, finds its branch; any other PR from someone else's copy
 * keeps its "owner:branch" name, which no branch here can have.
 */
export function followedHere(record, prs) {
  const here = Object.entries(prs ?? {}).find(([, pr]) => pr.number === record.pr)?.[0];
  if (!here || here === record.branch) return record;
  const also = record.branch.includes(':') ? [] : [{ branch: record.branch, head: record.head }];
  return { ...record, branch: here, also };
}

/** The PRs newly accepted on GitHub that are still being looked into, until each is recorded or turns out not squashed. */
export class GithubSquashes {
  /**
   * `details(number)` resolves to the PR's record as if it was squashed (mergedRecord in github.js), or null while
   * GitHub doesn't say; `followed()` gives the PRs followed here, by branch (PullRequests' list).
   */
  constructor(repo, squashes, { details, followed = () => ({}), now = Date.now }) {
    this.repo = repo;
    this.squashes = squashes;
    this.details = details;
    this.followed = followed;
    this.now = now;
    this.waiting = new Map(); // PR number -> { record, tries }
    this.checking = Promise.resolve(0); // the last look; the next one waits for it
  }

  known(number) {
    return this.squashes.list().some((r) => r.pr === number);
  }

  /** PRs just noticed as accepted ([{ number, mergedAt }]): look into them, except known ones and ones from long ago. */
  notice(prs) {
    for (const { number, mergedAt } of prs) {
      if (this.waiting.has(number) || this.known(number)) continue;
      if (mergedAt && this.now() - Date.parse(mergedAt) > RECENT_MS) continue;
      this.waiting.set(number, { record: null, tries: 0 });
    }
  }

  /**
   * Look into the waiting PRs, and record the squashed ones. A PR whose combined step isn't downloaded yet keeps
   * waiting; call this again after a download. With `online: false` GitHub isn't asked anything. Never rejects;
   * resolves to how many were recorded.
   */
  check({ online = true, stopped = () => false } = {}) {
    this.checking = this.checking.then(() => this.lookInto({ online, stopped }));
    return this.checking;
  }

  async lookInto({ online, stopped }) {
    let added = 0;
    for (const [number, pr] of [...this.waiting]) {
      if (stopped()) break;
      try {
        if (!pr.record && online) pr.record = await this.details(number);
        let verdict = pr.record ? await squashVerdict(this.repo, pr.record) : 'no-details';
        if (verdict === 'head-missing' && online) {
          await this.downloadSteps(number);
          verdict = await squashVerdict(this.repo, pr.record);
        }
        if (verdict === 'commit-missing') continue;
        if (verdict === 'no-details' || verdict === 'head-missing') {
          if (online) this.countTry(number, pr);
          continue;
        }
        this.waiting.delete(number);
        // (Accepted in Branch Space meanwhile: recorded there already.)
        if (verdict !== 'squash' || stopped() || this.known(number) || this.squashes.find(pr.record.commit)) continue;
        const base = await this.repo.resolve(`${pr.record.commit}^`);
        this.squashes.add({ ...followedHere(pr.record, this.followed()), base });
        added++;
      } catch {
        if (online) this.countTry(number, pr); // GitHub or git didn't answer
      }
    }
    return added;
  }

  countTry(number, pr) {
    if (++pr.tries >= MAX_TRIES) this.waiting.delete(number);
  }

  /**
   * Download a PR's own steps, for when its branch is gone (or was never here): GitHub keeps them under
   * refs/pull/N/head. Only the steps are wanted, so no branch or other name is made for them.
   */
  async downloadSteps(number) {
    const args = ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', `refs/pull/${number}/head`];
    const got = await this.repo.run(args, { allowFail: true });
    if (got.code !== 0 && needsSignIn(got.stderr)) await this.repo.run([...GH_CREDENTIALS, ...args], { allowFail: true });
  }
}
