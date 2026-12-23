import fs from 'node:fs';
import path from 'node:path';
import { parsePrText } from './prText.js';
import { noteLines, notesBetween } from './releaseNotes.js';

/**
 * How finished branches join the main line: 'merge' keeps all of the branch's steps (commits) and adds one joining
 * step, as git normally does; 'squash' combines the branch's steps into one new step on the main line ("Combine into
 * one step"). The project's usual way is a setting (Repo.mergeMethod); each merge into the main line can pick the
 * other way just for itself. Autopilot rounds always land on the main line with a normal merge, so the separate
 * features in a round are never combined into one step (each feature is combined, if at all, as it joins the round).
 *
 * Git doesn't see a combined branch as merged: its own steps never reach the main line, only a copy of their
 * changes does. So Branch Space keeps its own record of which branch went in as which combined step (Squashes,
 * kept in the project's data folder), and uses it wherever it asks whether a branch is finished (Repo.landedIn,
 * combinedLanded) and to mark the step in the picture with the branch's name.
 */

export const MERGE_METHODS = ['merge', 'squash'];

/** One of MERGE_METHODS: anything that isn't 'squash' means the usual merge. */
export const normalMethod = (method) => (method === 'squash' ? 'squash' : 'merge');

/**
 * The autopilot rounds: branches autopilot gathers finished tasks on (`autopilot/<date>`), from tasks.view(): the
 * one it uses now and every one a task went into. Keep in step with roundBranches in web/src/joinMethod.js.
 */
export function roundBranches(view) {
  const out = new Set();
  if (view?.autopilot?.gatherBranch) out.add(view.autopilot.gatherBranch);
  for (const t of view?.tasks ?? []) if (t.gatherInto) out.add(t.gatherInto);
  return out;
}

/**
 * How `source` joins `target`: 'merge' or 'squash'.
 * - Only work joining the main line (`defaultBranch`) or an autopilot round (`rounds`, a Set or list) can be
 *   combined; merges between other branches always keep all steps.
 * - An autopilot round itself always joins with a normal merge, so its separate features stay separate steps.
 * - GitHub's own copy of the target (`origin/main` into `main`; `remotes` are the remote names, 'origin' if not
 *   given) always keeps every step: combining them would make a new step GitHub doesn't have, so the line could no
 *   longer be sent there without overwriting GitHub's steps.
 * - Otherwise `choice` (picked just for this merge) wins over `setting` (the project's usual way).
 */
export function mergeMethodFor({ source, target, defaultBranch, setting = 'merge', choice = null, rounds = [], remotes = null }) {
  const has = (b) => (rounds instanceof Set ? rounds.has(b) : rounds.includes(b));
  // GitHub's copy of a round (origin/autopilot/…) is a round too.
  const isRound = (b) => has(b) || has(String(b).replace(/^[^/]+\/(?=autopilot\/)/, ''));
  if (!source || !target || source === target) return 'merge';
  if (isRound(source) || source === defaultBranch) return 'merge';
  if (isRemoteCopyOf(source, target, remotes)) return 'merge';
  if (target !== defaultBranch && !isRound(target)) return 'merge';
  return normalMethod(choice ?? setting);
}

/**
 * Whether `source` is a remote's copy of `target` (`origin/main` for `main`). `remotes`: the remote names (a Set or
 * list; 'origin' when not given). Keep in step with isRemoteCopyOf in web/src/joinMethod.js.
 */
export function isRemoteCopyOf(source, target, remotes = null) {
  const names = remotes == null ? ['origin'] : [...remotes];
  return names.some((r) => r && String(source) === `${r}/${target}`);
}

/** A branch name as plain words for a title: `feature/dark-mode_toggle` -> "Dark mode toggle". */
export function plainBranchTitle(branch) {
  const last = String(branch ?? '').replace(/^(feature|feat|fix|bugfix|hotfix|chore|task|resolve)\//i, '');
  const words = last.replace(/[\/_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : String(branch ?? '');
}

const MAX_LISTED = 8;

/**
 * The combined step's message when Claude can't write one: the branch's name as a title, then a short summary of
 * what its steps were (their first lines, at most a few, without the rest of each message). `title` (for example the
 * task's title) is used instead of the branch's name when given.
 */
export function fallbackSquashMessage({ branch, title = null, subjects = [] }) {
  const seen = new Set();
  const unique = subjects.map((s) => String(s ?? '').split('\n')[0].trim()).filter((s) => s && !seen.has(s) && seen.add(s));
  const heading = String(title ?? '').trim() || plainBranchTitle(branch);
  const lines = [heading, ''];
  if (unique.length === 1 && unique[0] !== heading) lines.push(unique[0], '');
  else if (unique.length > 1) {
    lines.push('What it did:', ...unique.slice(0, MAX_LISTED).map((s) => `- ${s}`));
    if (unique.length > MAX_LISTED) lines.push(`- …and ${unique.length - MAX_LISTED} more`);
    lines.push('');
  }
  return lines.join('\n').trim();
}

const clip = (text, max) => {
  const s = String(text ?? '').trim();
  return s.length > max ? `${s.slice(0, max).trimEnd()}\n[…cut short]` : s;
};

/** The request to Claude for the combined step's message (answered as JSON { title, body }). */
export function squashPrompt({ branch, target, commits = [], diffstat = '', task = null, summary = null }) {
  return [
    `Branch \`${branch}\` is joining \`${target}\` as ONE combined commit (its own commits are squashed together).`,
    'Write that commit\'s message: one plain summary of what the branch did as a whole, for someone reading the',
    'project\'s history later. Do not list the old commits one by one. Keep it short: a title under 72 characters',
    'saying what changed, and a body of one to four plain sentences (or a few bullet points) saying what it does and',
    'why. No sign-off, no "Release-note" lines (they are added separately).',
    '',
    ...(task ? ['The task the work was built from:', clip(task, 4000), ''] : []),
    ...(summary ? ['What Claude said when it finished the work:', clip(summary, 3000), ''] : []),
    'Its commits (oldest first):',
    commits.length ? commits.map((c) => `- ${clip(c, 600).replace(/\n+/g, '\n  ')}`).join('\n') : '(none)',
    '',
    'Files changed:',
    diffstat || '(none)',
    '',
    'Reply with ONLY a JSON object, no other text, in this shape:',
    '{"title": "the commit title", "body": "the rest of the message"}',
  ].join('\n');
}

/**
 * The message of the step `source` is combined into on `target` (which is at `before`): one plain summary of what the
 * branch did, from Claude (`ask(prompt)` resolves to its reply; left out or failing, the fallback is used), followed by
 * a line naming the branch and, at the end, the release notes written in its commits (see releaseNotes.js), so a release still
 * finds them. `title`/`task`/`summary`: what is known about the task the branch was built for.
 */
export async function writeSquashMessage(repo, { source, target, before, title = null, task = null, summary = null, ask = null }) {
  // A branch here, or one only on GitHub (e.g. origin/feature).
  const ref = (await repo.branchExists(source)) ? `refs/heads/${source}` : source;
  const range = `${before}..${ref}`;
  const [log, stat, notes] = await Promise.all([
    repo.run(['log', '--no-merges', '--reverse', '-n100', '--format=%s%n%b%x1e', range], { allowFail: true }),
    repo.run(['diff', '--stat=100', `${before}...${ref}`], { allowFail: true }),
    notesBetween(repo, before, ref),
  ]);
  const commits = log.stdout.split('\x1e').map((c) => c.trim()).filter(Boolean);
  const { stdout: count } = await repo.run(['rev-list', '--count', range], { allowFail: true });
  const steps = Number(count.trim()) || commits.length;

  let text = null;
  if (ask) {
    try {
      const reply = await ask(squashPrompt({ branch: source, target, commits, diffstat: stat.stdout.trim(), task, summary }));
      const parsed = parsePrText(reply);
      text = parsed.body ? `${parsed.title}\n\n${parsed.body}` : parsed.title;
    } catch {
      text = null; // Claude couldn't: the plain summary below
    }
  }
  text ??= fallbackSquashMessage({ branch: source, title, subjects: commits });
  const from = `Squashed from branch '${source}' (${steps === 1 ? '1 commit' : `${steps} commits`}).`;
  const message = [text.trim(), from, noteLines(notes).join('\n')].filter(Boolean).join('\n\n');
  return { message, steps };
}

/**
 * Branch Space's record of the branches that joined a line as one combined step, kept in `<dataDir>/squashes.json`.
 * Each record: { branch, head (where the branch was when it was combined), base (where the line it joined was
 * before), commit (the combined step), into (the line it joined), steps (how many steps were combined), pr (the PR's
 * number, when it went in on GitHub), also: [{ branch, head }] (branches whose work it also carried, e.g. the branch a
 * "Resolve with Claude" branch sorted out), time }.
 */
export class Squashes {
  constructor(dataDir, { now = Date.now, max = 2000 } = {}) {
    this.file = dataDir ? path.join(dataDir, 'squashes.json') : null;
    this.now = now;
    this.max = max;
    this.records = [];
    if (!this.file) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(data?.records)) this.records = data.records.filter((r) => r && r.branch && r.head && r.commit);
    } catch {
      /* none yet */
    }
  }

  list() {
    return this.records;
  }

  /** Remember that `branch` (at `head`) joined `into` as the step `commit`. Returns the record. */
  add({ branch, head, commit, into, base = null, steps = null, pr = null, also = [] }) {
    if (!branch || !head || !commit) throw new Error('A combined step needs its branch, where the branch was, and the step');
    const record = { branch, head, commit, into: into ?? null, base, steps, pr, also: also.filter((a) => a?.branch && a?.head), time: this.now() };
    this.records = [...this.records.filter((r) => r.commit !== commit), record].slice(-this.max);
    this.save();
    return record;
  }

  /** Forget the record of the step `commit` (the merge was undone). */
  forget(commit) {
    const before = this.records.length;
    this.records = this.records.filter((r) => r.commit !== commit);
    if (this.records.length !== before) this.save();
  }

  /** The record of the combined step `commit`, or null. */
  find(commit) {
    return this.records.find((r) => r.commit === commit) ?? null;
  }

  /** The records that say branch `name` went in while it was at `sha`, newest first. */
  matching(name, sha) {
    return matchingRecords(this.records, name, sha);
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ records: this.records }, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

/** The records (newest first) that say branch `name` went in as a combined step while it was at `sha`. */
export function matchingRecords(records, name, sha) {
  if (!name || !sha) return [];
  return [...(records ?? [])].reverse().filter(
    (r) => (r.branch === name && r.head === sha) || (r.also ?? []).some((a) => a.branch === name && a.head === sha),
  );
}

/**
 * Which of `branches` are finished because they went into the line at `intoSha` as one combined step:
 * { [name]: record }. `branches`: [{ name, sha, branch? }] (remote branches such as `origin/feature` give their own
 * name in `branch`). A branch counts only while it is still exactly where it was when it was combined (new work on
 * it since is unfinished again) and the combined step is part of that line (`contains(commit, intoSha)` says so; an
 * undone or rolled back step doesn't count).
 */
export async function combinedLanded(records, branches, intoSha, contains) {
  const out = {};
  if (!intoSha || !records?.length) return out;
  for (const b of branches ?? []) {
    for (const r of matchingRecords(records, b.branch ?? b.name, b.sha)) {
      if (await contains(r.commit, intoSha)) {
        out[b.name] = r;
        break;
      }
    }
  }
  return out;
}

/**
 * The combined steps for the picture: [{ commit, branch, steps, pr }] for each record whose step is among `commits`
 * (the ones drawn), so the step is drawn on the main line with the branch's name.
 */
export function combinedMarks(records, commits) {
  const drawn = new Set((commits ?? []).map((c) => c.sha));
  const out = new Map();
  for (const r of records ?? []) {
    if (drawn.has(r.commit)) out.set(r.commit, { commit: r.commit, branch: r.branch, head: r.head, base: r.base ?? null, steps: r.steps ?? null, pr: r.pr ?? null, into: r.into ?? null });
  }
  return [...out.values()];
}
