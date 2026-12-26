import { runCommand, githubRepoFromUrl } from './prs.js';
import { scrubCredentials } from './remote.js';
import { noteLines, notesBetween } from './releaseNotes.js';
import { toldKey } from './chatTold.js';

/**
 * What is waiting on GitHub: the project's open pull requests ("PRs") and open issues, all of them (not only the
 * PRs made from this app). Read with the GitHub CLI (`gh`). Only postReview(), acceptPr() and createIssue() change
 * anything on GitHub, each after the person confirmed it on the page (and closing/reopening the issues of merged work).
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

const PR_FIELDS = 'number,title,url,author,headRefName,baseRefName,isDraft,createdAt,updatedAt,reviewDecision,mergeable,headRefOid,labels,comments,statusCheckRollup,isCrossRepository';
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
    // GitHub's answer to "can it go in without clashes?" ('MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'), and the tip of the
    // PR's branch it was worked out for: once the branch moves on, the answer may be out of date.
    mergeable: pr.mergeable ? String(pr.mergeable).toUpperCase() : null,
    headSha: pr.headRefOid ?? null,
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

const CHAT_MAX_ISSUES = 3; // issues read in full for one chat message
const CHAT_BODY = 3000;
const CHAT_COMMENT = 800;
const CHAT_COMMENTS = 5;
const CHAT_LIST = 60; // open issues listed by number and title

/**
 * The numbers of the issues of `github` ("owner/name") a chat message mentions, in the order they appear, at most
 * CHAT_MAX_ISSUES: "#17", "issue 17", "issues 17 and 18", or a link to the project's own issue. A "#17" written as a
 * PR ("PR #17", "pull request 17") or a link to another project's issue is not taken.
 */
export function issueRefs(text, github = null) {
  const s = String(text ?? '');
  const found = [];
  const add = (n, at) => {
    const num = Number(n);
    if (Number.isInteger(num) && num > 0 && num < 1e7 && !found.some((f) => f.num === num)) found.push({ num, at });
  };
  for (const m of s.matchAll(/https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/gi)) {
    if (github && m[1].toLowerCase() === github.toLowerCase()) add(m[2], m.index);
  }
  // Links are handled above: blank them out so their number isn't read again as a bare one.
  const rest = s.replace(/https?:\/\/\S+/gi, (u) => ' '.repeat(u.length));
  for (const m of rest.matchAll(/(?<![\w/&])#(\d{1,7})\b/g)) {
    if (/\b(?:pr|prs|pull requests?|pull)\s*$/i.test(rest.slice(Math.max(0, m.index - 16), m.index))) continue;
    add(m[1], m.index);
  }
  for (const m of rest.matchAll(/\bissues?\s+#?(\d{1,7})\b((?:\s*(?:,|and|&)\s*#?\d{1,7}\b)*)/gi)) {
    add(m[1], m.index);
    for (const more of m[2].matchAll(/\d{1,7}/g)) add(more[0], m.index);
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.num).slice(0, CHAT_MAX_ISSUES);
}

/** One issue (from `gh issue view --json …`) as Claude in the chat is told it: title, labels, state, text, latest comments. */
export function chatIssueText(issue) {
  const lines = [`Issue #${issue.number}: ${String(issue.title ?? '').trim()}`];
  const state = String(issue.state ?? '').toLowerCase();
  if (state) lines.push(`State: ${state}`);
  const author = who(issue.author);
  if (author) lines.push(`Opened by: ${author}`);
  const names = labels(issue.labels).map((l) => l.name);
  if (names.length) lines.push(`Labels: ${names.join(', ')}`);
  if (issue.url) lines.push(`Link: ${issue.url}`);
  lines.push('Text:', clip(issue.body, CHAT_BODY) || '(No description beyond the title.)');
  const comments = Array.isArray(issue.comments) ? issue.comments.filter((c) => String(c?.body ?? '').trim()) : [];
  if (comments.length) {
    const shown = comments.slice(-CHAT_COMMENTS);
    lines.push(comments.length > shown.length ? `Latest ${shown.length} of ${comments.length} comments:` : 'Comments:');
    for (const c of shown) lines.push(`- ${who(c.author) ?? 'someone'}: ${clip(c.body, CHAT_COMMENT).replace(/\n/g, '\n  ')}`);
  } else {
    lines.push('No comments.');
  }
  return lines.join('\n');
}

/**
 * What Claude in the chat is told about the project's GitHub issues with a message. `open`: the open issues
 * ({ number, title }, as the issue list has them); `details`: the issues the message mentioned, each { number, issue }
 * (as `gh issue view` gave it) or { number, error }; `error`: why the issues couldn't be read at all, if so; `same`: the
 * open list is the one Claude was told earlier in this conversation, so it is not repeated (see chatIssueNote). No
 * open issue and none mentioned is one line. Read only: nothing on GitHub changes. '' when there is nothing to say.
 */
export function issuesNote({ github = null, open = [], details = [], error = null, same = false } = {}) {
  if (!github) {
    return details.length ? "(The person mentioned a GitHub issue, but this project isn't on GitHub, so it has no issues to read.)\n" : '';
  }
  if (error) {
    return `(Branch Space tried to read this project's GitHub issues (${github}) for this message but couldn't: ${clip(error, 300)} Don't say an issue doesn't exist because of this, and don't try to fetch the project's issues from the web: they may be private. Say you couldn't read them.)\n`;
  }
  // (Nothing to say beyond the list: one line when it is the same as told earlier in this conversation, or empty.)
  if (!details.length && same) return `(This project's open GitHub issues (${github}): unchanged since an earlier message in this conversation.)\n`;
  if (!details.length && !open.length) return `(This project's GitHub issues (${github}): none open.)\n`;
  const lines = [`(This project's GitHub issues (${github}), read by Branch Space with the person's own GitHub sign-in, read only. Use this instead of opening GitHub pages yourself: the project may be private.`];
  for (const d of details) {
    lines.push('', d.issue ? chatIssueText(d.issue) : `Issue #${d.number} couldn't be read: ${clip(d.error, 200)}`);
  }
  if (same) {
    lines.push('', 'Open issues: unchanged since an earlier message in this conversation.');
  } else if (open.length) {
    const shown = open.slice(-CHAT_LIST);
    lines.push('', `Open issues${open.length > shown.length ? ` (the newest ${shown.length} of ${open.length})` : ''}:`);
    for (const i of shown) lines.push(`- #${i.number}: ${String(i.title ?? '').trim().slice(0, 150)}`);
    lines.push("The text of one of them is only given above when the person mentioned it by number. If they ask about another, say you can see its title and that they can name its number to have it read.");
  } else {
    lines.push('', 'There are no open issues.');
  }
  return `${lines.join('\n')})\n`;
}

const CHAT_PR_LIST = 10; // open PRs listed by number and title
const CHAT_PR_FILES = 40; // changed files listed for one PR
const PR_CHAT_FIELDS = 'number,title,url,state,isDraft,author,headRefName,baseRefName,createdAt,mergedAt,closedAt,body,files,comments,additions,deletions,changedFiles';

/**
 * The numbers of the PRs of `github` ("owner/name") a chat message names as PRs, in the order they appear, at most
 * CHAT_MAX_ISSUES: "PR #16", "PR 16", "PRs 3 and 4", "pull request 16", or a link to the project's own PR. A bare
 * "#16" is not taken here: it may be an issue or a PR (see issueRefs and GithubOverview.issueNote).
 */
export function prRefs(text, github = null) {
  const s = String(text ?? '');
  const found = [];
  const add = (n, at) => {
    const num = Number(n);
    if (Number.isInteger(num) && num > 0 && num < 1e7 && !found.some((f) => f.num === num)) found.push({ num, at });
  };
  for (const m of s.matchAll(/https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/gi)) {
    if (github && m[1].toLowerCase() === github.toLowerCase()) add(m[2], m.index);
  }
  const rest = s.replace(/https?:\/\/\S+/gi, (u) => ' '.repeat(u.length));
  for (const m of rest.matchAll(/\b(?:prs?|pull\s+requests?)\s*#?(\d{1,7})\b((?:\s*(?:,|and|&)\s*#?\d{1,7}\b)*)/gi)) {
    add(m[1], m.index);
    for (const more of m[2].matchAll(/\d{1,7}/g)) add(more[0], m.index);
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.num).slice(0, CHAT_MAX_ISSUES);
}

const day = (at) => (at ? String(at).slice(0, 10) : null);

/**
 * One PR (from `gh pr view --json …`) as Claude in the chat is told it: title, status (and when it was merged or
 * closed), author, its branch and target, created date, description, the changed files with lines added and removed,
 * and the latest comments. Never the code changes themselves: they can be huge.
 */
export function chatPrText(pr) {
  const lines = [`PR #${pr.number}: ${String(pr.title ?? '').trim()}`];
  const state = String(pr.state ?? '').toLowerCase();
  if (state === 'merged') lines.push(`Status: merged${pr.mergedAt ? ` on ${day(pr.mergedAt)}` : ''}`);
  else if (state === 'closed') lines.push(`Status: closed without merging${pr.closedAt ? ` on ${day(pr.closedAt)}` : ''}`);
  else if (state) lines.push(`Status: open${pr.isDraft ? ' (draft)' : ''}`);
  const author = who(pr.author);
  if (author) lines.push(`Opened by: ${author}`);
  if (pr.headRefName || pr.baseRefName) lines.push(`Branch: ${pr.headRefName ?? '?'} → into ${pr.baseRefName ?? '?'}`);
  if (pr.createdAt) lines.push(`Created: ${day(pr.createdAt)}`);
  if (pr.url) lines.push(`Link: ${pr.url}`);
  lines.push('Description:', clip(pr.body, CHAT_BODY) || '(No description beyond the title.)');
  const files = Array.isArray(pr.files) ? pr.files : [];
  const total = Math.max(files.length, Number(pr.changedFiles) || 0);
  if (total) {
    const sums = pr.additions != null || pr.deletions != null ? ` (+${pr.additions ?? 0} −${pr.deletions ?? 0} lines)` : '';
    lines.push(`Changed files: ${total}${sums}`);
    for (const f of files.slice(0, CHAT_PR_FILES)) lines.push(`- ${f.path} (+${f.additions ?? 0} −${f.deletions ?? 0})`);
    if (total > Math.min(files.length, CHAT_PR_FILES)) lines.push(`- …and ${total - Math.min(files.length, CHAT_PR_FILES)} more`);
  } else {
    lines.push('No changed files.');
  }
  const comments = Array.isArray(pr.comments) ? pr.comments.filter((c) => String(c?.body ?? '').trim()) : [];
  if (comments.length) {
    const shown = comments.slice(-CHAT_COMMENTS);
    lines.push(comments.length > shown.length ? `Latest ${shown.length} of ${comments.length} comments:` : 'Comments:');
    for (const c of shown) lines.push(`- ${who(c.author) ?? 'someone'}: ${clip(c.body, CHAT_COMMENT).replace(/\n/g, '\n  ')}`);
  } else {
    lines.push('No comments.');
  }
  return lines.join('\n');
}

/**
 * What Claude in the chat is told about the project's pull requests with a message, laid out like issuesNote:
 * `open`: the open PRs ({ number, title }, oldest first, as the PR list has them; the newest few are named);
 * `details`: the PRs the message mentioned, each { number, pr } (as `gh pr view` gave it) or { number, error };
 * `error`: why the PRs couldn't be read at all, if so. Read only. '' when there is nothing to say.
 */
export function prsNote({ github = null, open = [], details = [], error = null, same = false } = {}) {
  if (!github) {
    return details.length ? "(The person mentioned a GitHub PR, but this project isn't on GitHub, so it has no PRs to read.)\n" : '';
  }
  if (error) {
    return `(Branch Space tried to read this project's GitHub pull requests (PRs, ${github}) for this message but couldn't: ${clip(error, 300)} Don't say a PR doesn't exist because of this, and don't try to fetch the project's PRs from the web: they may be private. Say you couldn't read them.)\n`;
  }
  if (!details.length && same) return `(This project's open GitHub PRs (${github}): unchanged since an earlier message in this conversation.)\n`;
  if (!details.length && !open.length) return `(This project's GitHub PRs (${github}): none open. A closed or merged PR's details are given only when the person mentions its number.)\n`;
  const lines = [`(This project's GitHub pull requests (PRs, ${github}), read by Branch Space with the person's own GitHub sign-in, read only, like the issues. Use this instead of opening GitHub pages yourself: the project may be private. Issues and PRs share their numbers, so "#16" may be either.`];
  for (const d of details) {
    lines.push('', d.pr ? chatPrText(d.pr) : `PR #${d.number} couldn't be read: ${clip(d.error, 200)}`);
  }
  if (same) {
    lines.push('', 'Open PRs: unchanged since an earlier message in this conversation.');
  } else if (open.length) {
    const shown = open.slice(-CHAT_PR_LIST);
    lines.push('', `Open PRs${open.length > shown.length ? ` (the newest ${shown.length} of ${open.length})` : ''}:`);
    for (const p of shown) lines.push(`- #${p.number}: ${String(p.title ?? '').trim().slice(0, 150)}`);
    lines.push('The details of a PR (status, branches, description, changed files, comments) are only given above when the person mentions its number. If they ask about another, say you can see its title (if listed) and that they can name its number to have it read.');
  } else {
    lines.push('', 'There are no open PRs. The details of a closed or merged PR are only given above when the person mentions its number.');
  }
  return `${lines.join('\n')})\n`;
}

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
 * The task for an issue just made from Branch Space (`created`: what createIssue resolved to), linked to it the same
 * way as a task made from an existing issue, so the issue closes by itself once the work is merged.
 */
export function newIssueTask(created) {
  return {
    title: issueTaskTitle(created),
    prompt: issueTaskPrompt(created, created.github),
    issue: { number: created.number, url: created.url ?? null, title: created.title },
  };
}

/**
 * The open projects a new issue can be posted on from `here` (an open project: { id, name, githubOverview }): this
 * one first, then the `others` that are on GitHub, each { id, name, github: "owner/name", current }. Projects that
 * aren't on GitHub (or can't say) are left out, this one too.
 */
export async function issueTargets(here, others = []) {
  const all = [here, ...others.filter((p) => p && p.id !== here.id)];
  const found = await Promise.all(all.map(async (p) => {
    try {
      return (await p.githubOverview?.githubRepo()) ?? null;
    } catch {
      return null;
    }
  }));
  return all.map((p, i) => (found[i] ? { id: p.id, name: p.name, github: found[i], current: p === here } : null)).filter(Boolean);
}

/**
 * Post a new issue on the GitHub page of the open project `to` ({ id, name, githubOverview }, `current` when it is
 * the one the person is in), and with `task`, put a task linked to it on that project's list with `to.addTask(task)`
 * (so the issue closes by itself once that work is merged there). Resolves to { issue, task, project } (and
 * `taskError` when the issue was posted but the task couldn't be added): `project` says where it went
 * ({ id, name, github, current }).
 */
export async function sendNewIssue({ to, title, body = '', task = false, current = false }) {
  const issue = await to.githubOverview.createIssue({ title, body });
  const project = { id: to.id, name: to.name, github: issue.github, current: !!current };
  if (!task) return { issue, task: null, project };
  // The issue is already on GitHub: if the task can't be added, say so rather than fail (sending again would post
  // the issue twice).
  try {
    return { issue, task: (await to.addTask(newIssueTask(issue))) ?? null, project };
  } catch (err) {
    return { issue, task: null, taskError: err.message, project };
  }
}

const REVIEW_PR_FIELDS = 'number,title,url,body,author,state,isDraft,headRefName,baseRefName,headRefOid,reviewDecision,mergeable,reviews,comments,additions,deletions,changedFiles,createdAt,statusCheckRollup,isCrossRepository,labels';
const MAX_POST = 60_000; // GitHub takes up to 65 536 characters per comment

/** What reviewers said about a PR, oldest first: its comments, reviews (approve / ask for changes) and line comments. */
export function prConversation(pr, lineComments = []) {
  const items = [];
  for (const c of pr.comments ?? []) {
    if (!String(c?.body ?? '').trim()) continue;
    items.push({ kind: 'comment', author: who(c.author), body: c.body, at: c.createdAt ?? null, url: c.url ?? null });
  }
  for (const r of pr.reviews ?? []) {
    const state = String(r.state ?? '').toUpperCase();
    // A "commented" review without text only holds line comments, which are listed on their own.
    if (!String(r.body ?? '').trim() && (state === 'COMMENTED' || state === 'PENDING' || !state)) continue;
    items.push({ kind: 'review', author: who(r.author), body: r.body ?? '', at: r.submittedAt ?? null, state });
  }
  for (const c of lineComments ?? []) {
    if (!String(c?.body ?? '').trim()) continue;
    items.push({
      kind: 'line',
      author: c.user?.login ?? null,
      body: c.body,
      at: c.created_at ?? null,
      url: c.html_url ?? null,
      path: c.path ?? null,
      line: c.line ?? c.original_line ?? null,
      reply: !!c.in_reply_to_id,
    });
  }
  return items.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** The review view's picture of one PR (from `gh pr view --json …`). */
export function shapeReviewPr(pr) {
  return {
    ...shapePr(pr),
    body: pr.body ?? '',
    state: String(pr.state ?? 'OPEN').toLowerCase(),
    headSha: pr.headRefOid ?? null,
    review: String(pr.reviewDecision ?? '').toUpperCase() || null,
    additions: pr.additions ?? null,
    deletions: pr.deletions ?? null,
    changedFiles: pr.changedFiles ?? null,
  };
}

/** A plain-language reason GitHub turned down a review or comment. */
export function reviewError(message, action) {
  const msg = String(message ?? '');
  if (/own pull request/i.test(msg)) {
    return action === 'approve'
      ? "GitHub doesn't let you approve your own PR. You can still leave a comment."
      : "GitHub doesn't let you ask for changes on your own PR. Leave a comment instead.";
  }
  if (/closed|merged/i.test(msg) && /pull request/i.test(msg)) return `This PR is no longer open. (${msg})`;
  return msg;
}

/** Whether GitHub refused a merge only because the project doesn't allow that way of merging. */
export function isMethodNotAllowed(message) {
  return /(merge commits|squash merges|rebase merges|merge method).{0,40}not (allowed|enabled)|not allowed.{0,40}(merge commits|squash|rebase)/i.test(String(message ?? ''));
}

/** A plain-language reason GitHub didn't accept (merge) a PR. */
export function acceptError(message) {
  const msg = String(message ?? '');
  if (/draft/i.test(msg)) return `This PR is still marked as a draft, so it can't be accepted yet. (${msg})`;
  if (/already (been )?merged|is closed|was closed|not open/i.test(msg)) return `This PR is no longer open. (${msg})`;
  if (/base branch policy|protected branch|required status check|review(s)? required|approving review/i.test(msg)) {
    return `The project's rules on GitHub don't allow accepting it yet (for example, it needs an approval or its checks must pass first). (${msg})`;
  }
  if (/conflict|not mergeable|merge commit cannot be cleanly created/i.test(msg)) {
    return `This PR clashes with the branch it should go into, so GitHub can't accept it until that is sorted out. (${msg})`;
  }
  if (/permission|not authorized|forbidden|403|must have (write|admin)/i.test(msg)) {
    return `You don't have permission to accept PRs in this project on GitHub. (${msg})`;
  }
  if (isMethodNotAllowed(msg)) return `The project on GitHub doesn't allow accepting PRs from here. (${msg})`;
  return msg || "GitHub didn't accept the PR";
}

/** How soon to ask GitHub again while it hasn't yet worked out whether a PR clashes. */
export const UNKNOWN_RETRY_MS = 15_000;

/**
 * The overview to keep when asking GitHub for repository `github` failed at `at` with `error`: the lists GitHub last
 * gave for that repository stay (a failed refresh says nothing about which PRs are open), with `goodAt` the time GitHub
 * gave them (null, and empty lists, when it never has) and `failedAt` the time it didn't answer. `fetchedAt` is `at`, so
 * the failure isn't retried at once.
 */
export function keptOverview(last, { github, at, error }) {
  const same = last && last.github === github && last.goodAt != null;
  return {
    github,
    prs: same ? last.prs : [],
    issues: same ? last.issues : [],
    fetchedAt: at,
    goodAt: same ? last.goodAt : null,
    failedAt: at,
    error,
  };
}

/** Does a GitHub overview (`{ prs }`) have a PR from this copy whose clashes GitHub hasn't worked out yet? */
export function hasUnknownPr(overview) {
  return !overview?.error && (overview?.prs ?? []).some((p) => !p.fromFork && p.mergeable === 'UNKNOWN');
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
      throw new Error('Seeing PRs and issues needs the GitHub command-line tool. Install it from https://cli.github.com and sign in to GitHub from here.');
    }
    if (r.code !== 0) {
      const msg = scrubCredentials((r.stderr || r.stdout).trim());
      throw new Error(/auth login|not logged in|authenticat/i.test(msg) ? `GitHub doesn't know who you are yet. Press "Sign in to GitHub" to sign in, then try again. (${msg})` : msg || 'GitHub did not answer');
    }
    return r.stdout;
  }

  async githubRepo() {
    const { code, stdout } = await this.repo.run(['config', '--get', 'remote.origin.url'], { allowFail: true });
    return code === 0 ? githubRepoFromUrl(stdout.trim()) : null;
  }

  /**
   * Make a GitHub Release for the release `name`, whose mark (tag) is already on GitHub, with `notes` on the
   * project's Releases page. `latest: false` keeps GitHub from calling it the latest one (a fix for an older
   * release); otherwise GitHub decides. Resolves to its web address.
   */
  async createRelease({ name, notes = '', latest = true }) {
    const github = await this.githubRepo();
    if (!github) throw new Error('This project is not on GitHub');
    const args = ['release', 'create', name, '--repo', github, '--verify-tag', '--title', name, '--notes', notes];
    if (!latest) args.push('--latest=false');
    return (await this.gh(args)).trim();
  }

  /** Remove the GitHub Release for `name` (its mark stays until removed separately). Fine when there is none. */
  async deleteRelease(name) {
    const github = await this.githubRepo();
    if (!github) return;
    try {
      await this.gh(['release', 'delete', name, '--repo', github, '--yes']);
    } catch (err) {
      if (!/not found|no release/i.test(err.message)) throw err;
    }
  }

  /**
   * How long the last answer is good for. GitHub works out whether a PR clashes lazily and often first answers
   * 'UNKNOWN'; while any PR from this copy is still unknown, the answer is kept only briefly so it is asked again.
   */
  maxAge() {
    return hasUnknownPr(this.last) ? Math.min(this.maxAgeMs, UNKNOWN_RETRY_MS) : this.maxAgeMs;
  }

  /**
   * Resolves to { github, prs, issues, fetchedAt, goodAt, failedAt?, error? }. `github` is "owner/name", or null when
   * the project isn't on GitHub (then the lists are empty). When GitHub didn't answer (`error`), the lists are the ones it
   * last gave, read at `goodAt` (see keptOverview). Asks GitHub again when the last answer is older than `maxAgeMs`,
   * or when `fresh` is set.
   */
  async view({ fresh = false } = {}) {
    if (!fresh && this.last && this.now() - this.last.fetchedAt < this.maxAge()) return this.last;
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /**
   * The issues `issues` (numbers, or { number, url?, title? }) of the project's GitHub repository with their titles
   * and web addresses filled in where they are missing: from the remembered list of open issues, else asked of GitHub
   * one by one. Never throws: an issue GitHub can't tell about keeps what it had (its address made from the
   * repository's name when that is known). For a task linked to an issue by number only (an "Issue:" line in the chat).
   */
  async issueBasics(issues = []) {
    const list = (issues ?? []).map((i) => (i && typeof i === 'object' ? i : { number: i }))
      .map((i) => ({ number: Number(i.number), url: i.url ?? null, title: i.title ?? null }))
      .filter((i) => Number.isInteger(i.number) && i.number > 0);
    if (!list.length || list.every((i) => i.url && i.title)) return list;
    let github = null;
    try {
      github = await this.githubRepo();
    } catch {
      return list;
    }
    if (!github) return list;
    const known = this.last?.github === github ? this.last.issues : [];
    return Promise.all(list.map(async (i) => {
      if (i.url && i.title) return i;
      let found = known.find((k) => k.number === i.number);
      if (!found) {
        try {
          found = JSON.parse(await this.gh(['issue', 'view', String(i.number), '--repo', github, '--json', 'number,title,url']));
        } catch {
          found = null;
        }
      }
      return { number: i.number, url: i.url ?? found?.url ?? `https://github.com/${github}/issues/${i.number}`, title: i.title ?? found?.title ?? null };
    }));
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

  /**
   * What Claude in the chat is told about the project's issues and pull requests with a message `text` (see
   * issuesNote and prsNote): the issues and PRs the message mentions in full and the open ones by number and title.
   * A bare "#16" is read as whichever of the two it is. Read only. Never throws: '' when the project isn't on GitHub
   * and nothing was mentioned, and a note saying they couldn't be read when `gh` is missing, not signed in or
   * doesn't answer.
   */
  async issueNote(text) {
    return (await this.chatIssueNote(text)).full;
  }

  /**
   * issueNote for one turn of a chat conversation: `told` ({ issues, prs }: the keys of the open lists told earlier in
   * it, or null when it is told afresh) leaves a list out when it is the same. Resolves to { note: this turn's text,
   * full: the text with every list (for a conversation told afresh after all), told: the keys of the lists now }.
   */
  async chatIssueNote(text, toldBefore = null) {
    let github = null;
    try {
      github = await this.githubRepo();
    } catch {
      return { note: '', full: '', told: {} };
    }
    const prNums = prRefs(text, github);
    const refs = issueRefs(text, github).filter((n) => !prNums.includes(n));
    const plain = (note) => ({ note, full: note, told: {} });
    if (!github) return plain(issuesNote({ details: refs.map((number) => ({ number })) }) + prsNote({ details: prNums.map((number) => ({ number })) }));
    // No gh, or not signed in, is for everything: let it through. Anything else is about this number only.
    const global = (err) => /command-line tool|doesn't know who you are/i.test(err.message);
    const missing = (err) => /could not resolve|not found|no (issue|pull request)/i.test(err.message);
    const readPr = async (number) => {
      const pr = JSON.parse(await this.gh(['pr', 'view', String(number), '--repo', github, '--json', PR_CHAT_FIELDS]));
      if (!pr || typeof pr !== 'object' || !pr.number) throw new Error('GitHub has no PR with that number');
      return pr;
    };
    try {
      const view = await this.view();
      const openPr = new Set((view.prs ?? []).map((p) => p.number));
      // A bare "#16" may be an issue or a PR (they share numbers): an open PR's number goes straight to the PR;
      // otherwise the issue is read, and if GitHub says it is a PR (or has no issue), the PR is read instead.
      const prDetail = async (number) => {
        try {
          return { kind: 'pr', number, pr: await readPr(number) };
        } catch (err) {
          if (global(err)) throw err;
          return { kind: 'pr', number, error: missing(err) ? 'GitHub has no PR with that number' : err.message };
        }
      };
      const looked = await Promise.all(refs.map(async (number) => {
        if (openPr.has(number)) return prDetail(number);
        try {
          const issue = JSON.parse(await this.gh(['issue', 'view', String(number), '--repo', github, '--json', ISSUE_DETAIL_FIELDS]));
          if (!/\/pull\/\d+/.test(String(issue?.url ?? ''))) return { kind: 'issue', number, issue };
        } catch (err) {
          if (global(err)) throw err;
          if (!missing(err)) return { kind: 'issue', number, error: err.message };
        }
        const asPr = await prDetail(number);
        return asPr.pr ? asPr : { kind: 'issue', number, error: 'GitHub has no issue or PR with that number' };
      }));
      const prDetails = [...await Promise.all(prNums.map(prDetail)), ...looked.filter((l) => l.kind === 'pr')];
      const issueDetails = looked.filter((l) => l.kind === 'issue');
      // (What counts as a change of the open lists: the numbers and titles listed.)
      const listKey = (list, n) => toldKey(list.slice(-n).map((i) => `${i.number} ${String(i.title ?? '').trim()}`).join('\n'));
      const keys = { issues: listKey(view.issues ?? [], CHAT_LIST), prs: listKey(view.prs ?? [], CHAT_PR_LIST) };
      const both = (same) => {
        const issues = view.error && !view.issues.length ? issuesNote({ github, error: view.error }) : issuesNote({ github, open: view.issues, details: issueDetails, same: same.issues });
        const prs = view.error && !view.prs.length ? prsNote({ github, error: view.error }) : prsNote({ github, open: view.prs, details: prDetails, same: same.prs });
        return issues + prs;
      };
      const told = view.error ? {} : keys;
      return { note: both({ issues: !view.error && !!told.issues && told.issues === toldBefore?.issues, prs: !view.error && !!told.prs && told.prs === toldBefore?.prs }), full: both({}), told };
    } catch (err) {
      return plain(issuesNote({ github, error: err.message }) + prsNote({ github, error: err.message }));
    }
  }

  /**
   * Make a new issue on the project's GitHub repository (visible to everyone who can see the project; the page asks
   * the person to check it first). The remembered list gets the new issue straight away, so it shows at once.
   * Resolves to { number, title, url, body, github }.
   */
  async createIssue({ title, body = '' } = {}) {
    const t = String(title ?? '').replace(/\s+/g, ' ').trim();
    const text = String(body ?? '').trim();
    if (!t) throw new Error('Give the issue a title first');
    if (t.length > 256) throw new Error('That title is too long for GitHub (at most 256 characters)');
    if (text.length > MAX_POST) throw new Error(`That is too long for GitHub (${text.length} characters; at most ${MAX_POST})`);
    const github = await this.githubRepo();
    if (!github) throw new Error("This project isn't on GitHub, so issues can't be made for it here");
    const out = (await this.gh(['issue', 'create', '--repo', github, '--title', t, '--body', text])).trim();
    // `gh issue create` prints the new issue's web address (the last line).
    const url = out.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
    const number = Number(url.match(/\/issues\/(\d+)\s*$/)?.[1]);
    if (!Number.isInteger(number) || number <= 0) throw new Error(`GitHub made the issue but didn't say its number (${out || 'no answer'})`);
    const created = { number, title: t, url, body: text, github };
    if (this.last && this.last.github === github && !this.last.issues.some((i) => i.number === number)) {
      const shaped = shapeIssue({ number, title: t, url, createdAt: new Date(this.now()).toISOString() });
      shaped.author = (await this.viewer()) ?? null;
      this.last = { ...this.last, issues: [...this.last.issues, shaped].sort(oldestFirst) };
    }
    return created;
  }

  /**
   * Close the issues `numbers` on GitHub, each with `comment` (work made from them was merged into the main line).
   * Issues that are already closed are left alone, so undoing never reopens one this didn't close. Resolves to
   * { closed, failed } (`failed`: { number, error }); nothing happens when the project isn't on GitHub.
   */
  async closeIssues(numbers, comment) {
    const { changed, failed } = await this.setIssuesState(numbers, 'close', comment);
    return { closed: changed, failed };
  }

  /** Reopen issues closed by closeIssues (when that merge was undone). Resolves to { reopened, failed }. */
  async reopenIssues(numbers, comment) {
    const { changed, failed } = await this.setIssuesState(numbers, 'reopen', comment);
    return { reopened: changed, failed };
  }

  async setIssuesState(numbers, action, comment) {
    const list = [...new Set((numbers ?? []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
    const changed = [];
    const failed = [];
    const github = list.length ? await this.githubRepo() : null;
    if (!github) return { changed, failed };
    for (const n of list) {
      try {
        const { state } = JSON.parse(await this.gh(['issue', 'view', String(n), '--repo', github, '--json', 'state']));
        const open = String(state ?? '').toUpperCase() === 'OPEN';
        if (action === 'close' ? !open : open) continue;
        const args = ['issue', action, String(n), '--repo', github];
        if (comment) args.push('--comment', comment);
        await this.gh(args);
        changed.push(n);
      } catch (err) {
        failed.push({ number: n, error: err.message });
      }
    }
    if (changed.length) this.last = null; // the issue list is different now
    return { changed, failed };
  }

  /** The project's "owner/name" on GitHub, or an error saying it isn't on GitHub. */
  async requireGithub() {
    const github = await this.githubRepo();
    if (!github) throw new Error("This project isn't on GitHub, so it has no PRs");
    return github;
  }

  /** The GitHub account `gh` is signed in as (remembered), or null if that can't be found out. */
  async viewer() {
    if (this.viewerLogin !== undefined) return this.viewerLogin;
    try {
      this.viewerLogin = (await this.gh(['api', 'user', '--jq', '.login'])).trim() || null;
    } catch {
      return null; // not remembered: maybe `gh` gets signed in later
    }
    return this.viewerLogin;
  }

  /**
   * One PR in full, for reviewing it: resolves to { github, viewer, pr, conversation }. `pr` is shapeReviewPr();
   * `conversation` is prConversation() (line comments are left out if GitHub won't give them).
   */
  async prForReview(number) {
    const n = Number(number);
    if (!Number.isInteger(n) || n <= 0) throw new Error('That is not a PR number');
    const github = await this.requireGithub();
    const [raw, lineComments, viewer] = await Promise.all([
      this.gh(['pr', 'view', String(n), '--repo', github, '--json', REVIEW_PR_FIELDS]).then((t) => JSON.parse(t)),
      this.gh(['api', `repos/${github}/pulls/${n}/comments`, '--paginate']).then((t) => JSON.parse(t || '[]')).catch(() => []),
      this.viewer(),
    ]);
    return { github, viewer, pr: shapeReviewPr(raw), conversation: prConversation(raw, Array.isArray(lineComments) ? lineComments : []) };
  }

  /**
   * How PR `number` stands, cheaply (for following a PR the app is trying): resolves to
   * { state: 'open' | 'merged' | 'closed', headSha, base }.
   */
  async prStatus(number) {
    const n = Number(number);
    if (!Number.isInteger(n) || n <= 0) throw new Error('That is not a PR number');
    const github = await this.requireGithub();
    const raw = JSON.parse(await this.gh(['pr', 'view', String(n), '--repo', github, '--json', 'state,headRefOid,baseRefName']));
    return { state: String(raw.state ?? 'OPEN').toLowerCase(), headSha: raw.headRefOid ?? null, base: raw.baseRefName ?? null };
  }

  /**
   * Post on a PR, visible to everyone on GitHub. `action`: 'comment' (a plain comment), 'approve', or 'changes'
   * (ask for changes; needs text). Resolves to { action, number }.
   */
  async postReview(number, { action = 'comment', body = '' } = {}) {
    const n = Number(number);
    if (!Number.isInteger(n) || n <= 0) throw new Error('That is not a PR number');
    const text = String(body ?? '').trim();
    if (text.length > MAX_POST) throw new Error(`That is too long for GitHub (${text.length} characters; at most ${MAX_POST})`);
    const github = await this.requireGithub();
    let args;
    if (action === 'comment') {
      if (!text) throw new Error('Write something to post first');
      args = ['pr', 'comment', String(n), '--repo', github, '--body', text];
    } else if (action === 'approve') {
      args = ['pr', 'review', String(n), '--repo', github, '--approve', ...(text ? ['--body', text] : [])];
    } else if (action === 'changes') {
      if (!text) throw new Error('Say what should be changed first');
      args = ['pr', 'review', String(n), '--repo', github, '--request-changes', '--body', text];
    } else {
      throw new Error('Unknown kind of review');
    }
    try {
      await this.gh(args);
    } catch (err) {
      throw new Error(reviewError(err.message, action));
    }
    this.last = null; // the PR list may show a different stage now
    return { action, number: n };
  }

  /**
   * Accept a PR on GitHub: its changes go into the branch it was made for. Visible to everyone and not easily taken
   * back, so the page asks "are you sure?" first. `method` ('merge' to keep all its steps, 'squash' to combine them
   * into one; or a function given the PR's { title, body, headRefName, headRefOid, baseRefName }, or null when GitHub
   * didn't say, that answers which) is tried first; if the project on GitHub doesn't allow that way, the others are
   * tried in turn (merge, squash, rebase). A combined step gets one plain message (see squashTexts), not GitHub's list
   * of the old steps. The PR's branch is kept. Resolves to { action, number, how, wanted, combined, branch, base, head },
   * where `combined` (when it was squashed) is the record for squash.js: { branch, head, commit, into, pr, steps }, and
   * `branch` / `base` / `head` are the PR's branch, the branch it went into and its last commit (null when GitHub
   * didn't say).
   */
  async acceptPr(number, { method = 'merge' } = {}) {
    const n = Number(number);
    if (!Number.isInteger(n) || n <= 0) throw new Error('That is not a PR number');
    const github = await this.requireGithub();
    const pr = await this.prBasics(n, github).catch(() => null);
    const wanted = (typeof method === 'function' ? await method(pr) : method) === 'squash' ? 'squash' : 'merge';
    const order = wanted === 'squash' ? ['squash', 'merge', 'rebase'] : ['merge', 'squash', 'rebase'];
    let lastErr = null;
    for (const how of order) {
      try {
        const texts = how === 'squash' && pr ? await this.squashTexts(n, pr) : [];
        await this.gh(['pr', 'merge', String(n), '--repo', github, `--${how}`, ...texts]);
        this.last = null; // the PR is no longer open
        const combined = how === 'squash' && pr ? await this.combinedRecord(n, github, pr).catch(() => null) : null;
        return { action: 'accept', number: n, how, wanted, combined, branch: pr?.headRefName ?? null, base: pr?.baseRefName ?? null, head: pr?.headRefOid ?? null };
      } catch (err) {
        lastErr = err;
        if (!isMethodNotAllowed(err.message)) break; // only another way of merging could help
      }
    }
    throw new Error(acceptError(lastErr?.message));
  }

  /** What acceptPr needs to know about PR `n` first: { title, body, headRefName, headRefOid, baseRefName, … }. */
  async prBasics(n, github) {
    const out = JSON.parse(await this.gh(['pr', 'view', String(n), '--repo', github, '--json', 'title,body,headRefName,headRefOid,baseRefName,isCrossRepository,headRepositoryOwner']));
    return out && typeof out === 'object' ? out : null;
  }

  /**
   * The message of the one step a PR is combined into: its title (with the PR's number, as GitHub does) and its
   * description, which already says in plain words what the work does, instead of GitHub's list of every old step;
   * plus the release notes written in its steps, when they are here, so a release still finds them.
   */
  async squashTexts(n, pr) {
    const body = String(pr.body ?? '').replace(/\n*_Made with Branch Space\._(\nBranch Space tags: [^\n]*)?\s*$/, '').trim();
    const clipped = body.length > 4000 ? `${body.slice(0, 4000).trimEnd()}\n[…]` : body;
    let notes = { notes: [], said: false };
    if (pr.headRefOid && pr.baseRefName) {
      const base = `refs/remotes/origin/${pr.baseRefName}`;
      notes = await notesBetween(this.repo, base, pr.headRefOid).catch(() => notes);
    }
    const message = [clipped, noteLines(notes).join('\n')].filter(Boolean).join('\n\n');
    return ['--subject', `${String(pr.title ?? '').trim() || pr.headRefName} (#${n})`, '--body', message];
  }

  /**
   * After PR `n` was combined into one step: the record squash.js keeps of it, or null when GitHub doesn't say. A
   * branch in someone else's copy of the project is called "owner:branch", as on GitHub, so it is never taken for a
   * branch here that happens to have the same name.
   */
  async combinedRecord(n, github, pr) {
    const out = JSON.parse(await this.gh(['pr', 'view', String(n), '--repo', github, '--json', 'mergeCommit,commits']));
    const commit = out?.mergeCommit?.oid;
    const owner = pr.isCrossRepository ? pr.headRepositoryOwner?.login : null;
    if (!commit || !pr.headRefName || !pr.headRefOid || (pr.isCrossRepository && !owner)) return null;
    return { branch: owner ? `${owner}:${pr.headRefName}` : pr.headRefName, head: pr.headRefOid, commit, into: pr.baseRefName ?? null, pr: n, steps: Array.isArray(out.commits) ? out.commits.length : null };
  }

  /**
   * combinedRecord for PR `number`, accepted earlier (for example on GitHub's website): what its record is if it was
   * combined into one step, which GitHub doesn't say (see githubSquashes.js).
   */
  async mergedRecord(number) {
    const github = await this.requireGithub();
    const pr = await this.prBasics(number, github);
    return pr ? this.combinedRecord(number, github, pr) : null;
  }

  async load() {
    const github = await this.githubRepo();
    if (!github) {
      const at = this.now();
      this.last = { github: null, prs: [], issues: [], fetchedAt: at, goodAt: at };
      return this.last;
    }
    try {
      const [prs, issues] = await Promise.all([
        this.gh(['pr', 'list', '--repo', github, '--state', 'open', '--limit', String(LIMIT), '--json', PR_FIELDS]),
        this.gh(['issue', 'list', '--repo', github, '--state', 'open', '--limit', String(LIMIT), '--json', ISSUE_FIELDS]),
      ]);
      const at = this.now();
      this.last = {
        github,
        prs: JSON.parse(prs || '[]').map(shapePr).sort(oldestFirst),
        issues: JSON.parse(issues || '[]').map(shapeIssue).sort(oldestFirst),
        fetchedAt: at,
        goodAt: at,
      };
    } catch (err) {
      this.last = keptOverview(this.last, { github, at: this.now(), error: err.message });
    }
    return this.last;
  }
}
