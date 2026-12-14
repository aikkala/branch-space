import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Background details for "Report an issue", for a problem the person has chosen to report: the branch and commit
 * where it went wrong (that branch's recent commits, what changed in the commit and a copy of the files it changed,
 * for Claude to open), what Claude last said while working on that branch, and the computer and version. Cleaned of
 * private details. It is only put together when the person has said yes (see report.js); ideas never need it.
 */

export const MAX_BUNDLE = 8_000;
const MAX_HISTORY = 20;
const MAX_DIFF = 3_000;
const MAX_JOB_TEXT = 1_200;
const MAX_FILES = 40; // files copied for Claude to open
const MAX_FILE_BYTES = 300_000; // bigger files are left out

// ---- cleaning -----------------------------------------------------------------------------------------------

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `text` with private details taken out: home-folder paths become `~`, email addresses and anything that looks
 * like a token, key or password are removed.
 */
export function cleanDetails(text, { home = os.homedir() } = {}) {
  let s = String(text ?? '');
  // Home folders: this computer's own first, then anyone's (/home/x, /Users/x, C:\Users\x).
  if (home && home.length > 1) s = s.replace(new RegExp(escape(home), 'g'), '~');
  s = s.replace(/\/(?:home|Users)\/[^/\s'"`:]+/g, '~');
  s = s.replace(/[A-Za-z]:\\Users\\[^\\\s'"`:]+/gi, '~');
  // Addresses with a name and password in them (https://user:pass@host).
  s = s.replace(/(\b[a-z][\w+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[removed]@');
  // Email addresses.
  s = s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email removed]');
  // Things given after a word like token, key, secret or password.
  s = s.replace(/\b(bearer)\s+[A-Za-z0-9+/_.=-]{8,}/gi, '$1 [removed]');
  s = s.replace(/\b([\w-]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|auth))(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi,
    (_m, word, sep) => `${word}${sep}[removed]`);
  // Well-known token shapes (GitHub, Anthropic and other API keys, AWS, Slack, JWTs).
  s = s.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})/g, '[removed]');
  // Any other long run of letters and digits that isn't a commit id: likely a key.
  s = s.replace(/[A-Za-z0-9+/_=-]{32,}/g, (m) => {
    if (/^[0-9a-f]{32,40}$/.test(m)) return m; // commit ids
    if (!/\d/.test(m) || !/[A-Za-z]/.test(m)) return m; // plain words joined up, or numbers
    if (/^[\w/-]+$/.test(m) && /[-_/]/.test(m) && !/[A-Z].*\d|\d.*[A-Z]/.test(m)) return m; // e-g-branch-names-1
    return '[removed]';
  });
  return s;
}

// ---- where it went wrong ------------------------------------------------------------------------------------

const short = (s, n) => {
  const t = String(s ?? '').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const indent = (s) => s.split('\n').map((l) => `    ${l}`).join('\n');
const SEP = '\x1f';

/** The newest Claude job on `branch` (whatever became of it), or null. */
export function jobOnBranch(jobs, branch) {
  if (!branch) return null;
  const list = Object.values(jobs ?? {}).filter((j) => j && j.branch === branch);
  return list.sort((a, b) => (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0))[0] ?? null;
}

/** A branch's commits to choose from, newest first: the ones not on the main line, or its latest ones. */
async function branchCommits(repo, branch, defaultBranch) {
  const read = async (range, n) => {
    const { code, stdout } = await repo.run(['log', range, `-n${n}`, `--format=%H${SEP}%ar${SEP}%s`, '--'], { allowFail: true });
    if (code !== 0) return [];
    return stdout.split('\n').filter(Boolean).map((l) => {
      const [sha, when, subject] = l.split(SEP);
      return { sha, when, subject };
    });
  };
  const own = defaultBranch && branch !== defaultBranch ? await read(`refs/heads/${defaultBranch}..refs/heads/${branch}`, MAX_HISTORY) : [];
  return own.length ? own : read(`refs/heads/${branch}`, 10);
}

/**
 * What the page offers to choose from for "where did it go wrong?": { branches: [{ name, time }] (newest first),
 * defaultBranch, branch (the one chosen, or the one in view, or the main line), commits: [{ sha, when, subject }] }.
 */
export async function listPlaces(repo, { branch = null } = {}) {
  const all = await repo.branches();
  const defaultBranch = await repo.defaultBranch(all);
  const names = new Set(all.map((b) => b.name));
  const chosen = branch && names.has(branch) ? branch : defaultBranch;
  const branches = [...all].sort((a, b) => b.time - a.time).map((b) => ({ name: b.name, time: b.time }));
  return { branches, defaultBranch, branch: chosen, commits: chosen ? await branchCommits(repo, chosen, defaultBranch) : [] };
}

/**
 * What happened at the place the person chose: { branch, history, commit } where `commit` (the chosen one, or the
 * branch's latest) has its message, when it was made, the files it changed and the changes themselves (shortened).
 */
export async function branchPlace(repo, { branch, commit = null, defaultBranch = null }) {
  if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}' any more`);
  const sha = await repo.resolve(commit || `refs/heads/${branch}`);
  const [info, history, names, diff] = await Promise.all([
    repo.commitInfo(sha),
    branchCommits(repo, branch, defaultBranch),
    repo.run(['show', '--format=', '--name-only', '--first-parent', sha], { allowFail: true }),
    repo.run(['show', '--format=', '--first-parent', '--no-color', '-U2', sha], { allowFail: true }),
  ]);
  const files = names.stdout.split('\n').map((f) => f.trim()).filter(Boolean);
  return {
    branch,
    history,
    commit: { sha: info.sha, subject: info.subject, body: info.body, when: info.when, diffstat: info.diffstat, files, diff: diff.stdout },
  };
}

/**
 * Copy the files `sha` changed, as they were in it, into `dir` (so Claude can open them there). Leaves out deleted
 * and very big files, and stops at a few dozen. Returns the paths copied.
 */
export async function copyCommitFiles(repo, sha, files, dir) {
  const copied = [];
  const root = path.resolve(dir);
  for (const file of files) {
    if (copied.length >= MAX_FILES) break;
    const target = path.resolve(root, file);
    if (!target.startsWith(root + path.sep)) continue;
    const { code: sizeCode, stdout: size } = await repo.run(['cat-file', '-s', `${sha}:${file}`], { allowFail: true });
    if (sizeCode !== 0 || Number(size.trim()) > MAX_FILE_BYTES) continue; // deleted in this commit, or too big
    const { code, stdout } = await repo.run(['show', `${sha}:${file}`], { allowFail: true });
    if (code !== 0 || stdout.includes('\u0000')) continue; // pictures and other non-text files are no use to Claude here
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, stdout);
    copied.push(file);
  }
  return copied;
}

function describeJob(job) {
  const what = {
    failed: job.unfinishedReason ? 'not finished' : 'failed',
    interrupted: 'stopped when Branch Space closed',
    running: 'still working',
  }[job.status] ?? job.status;
  const lines = [`- ${what}${job.endedAt ? ` (${new Date(job.endedAt).toISOString()})` : ''}`];
  if (job.kind && job.kind !== 'task') lines.push(`- Kind of work: ${job.kind}`);
  if (job.unfinishedReason) lines.push(`- Claude said: ${short(job.unfinishedReason, 400)}`);
  if (job.activity) lines.push(`- Last thing it was doing: ${short(job.activity, 300)}`);
  if (job.summary) lines.push(`- Its final message or error:\n${indent(short(job.summary, MAX_JOB_TEXT))}`);
  return lines.join('\n');
}

/**
 * The bundle as plain text, cleaned and capped. `project` is { name } for the project that was open (or null),
 * `place` what branchPlace found (or null when the problem isn't about one branch), `job` Claude's last job on that
 * branch, `files` the files copied for Claude to open, `version` the version running.
 */
export function buildBundle({ project = null, place = null, job = null, files = [], version = null, system = systemInfo(), home } = {}) {
  const parts = [];
  parts.push(`Branch Space version: ${version ? String(version).slice(0, 7) : 'unknown'}`);
  parts.push(`Computer: ${system}`);
  parts.push(project ? `Project open: ${project.name ?? 'unknown'}` : 'Project open: none (the start screen)');
  if (place) {
    const c = place.commit;
    parts.push(`Where it went wrong: branch ${place.branch}, commit ${c.sha.slice(0, 7)} (${c.when}): ${c.subject}`);
    if (c.body) parts.push(`Commit message:\n${indent(short(c.body, 800))}`);
    if (place.history?.length) {
      parts.push(`Recent commits on the branch (newest first):\n${place.history.map((h) => `- ${h.sha.slice(0, 7)} ${h.when}: ${short(h.subject, 120)}${h.sha === c.sha ? '  <- the one chosen' : ''}`).join('\n')}`);
    }
    if (c.diffstat) parts.push(`Files the commit changed:\n${c.diffstat}`);
    if (c.diff?.trim()) parts.push(`The changes (shortened):\n${short(c.diff, MAX_DIFF)}`);
    if (files.length) parts.push(`Copies of these files as they were in that commit can be opened: ${files.join(', ')}`);
    parts.push(job ? `Claude's last task on this branch:\n${describeJob(job)}` : 'Claude\'s last task on this branch: none');
  } else if (project) {
    parts.push('Where it went wrong: not about a particular branch');
  }
  let text = cleanDetails(parts.join('\n'), { home });
  if (text.length > MAX_BUNDLE) text = `${text.slice(0, MAX_BUNDLE)}\n…(shortened)`;
  return text;
}

/**
 * Everything for one report, for a person who said yes: { text, dir, files }. With a `repo` and `branch`, the
 * commit's files are copied into a new folder `dir` (under `tmpRoot`) for Claude to open; whoever asked removes it.
 */
export async function gatherDetails({ repo = null, name = null, jobs = {}, branch = null, commit = null, version = null, tmpRoot = os.tmpdir(), system, home } = {}) {
  if (!repo) return { text: buildBundle({ version, system, home }), dir: null, files: [] };
  if (!branch) return { text: buildBundle({ version, system, home, project: { name } }), dir: null, files: [] };
  const defaultBranch = await repo.defaultBranch(await repo.branches());
  const place = await branchPlace(repo, { branch, commit, defaultBranch });
  let dir = null;
  let files = [];
  if (place.commit.files.length) {
    dir = fs.mkdtempSync(path.join(tmpRoot, 'branch-space-report-'));
    try {
      files = await copyCommitFiles(repo, place.commit.sha, place.commit.files, dir);
    } catch {
      files = [];
    }
    if (!files.length) {
      fs.rmSync(dir, { recursive: true, force: true });
      dir = null;
    }
  }
  const text = buildBundle({ version, system, home, project: { name }, place, job: jobOnBranch(jobs, branch), files });
  return { text, dir, files };
}

/** The operating system and platform, in a line. */
export function systemInfo() {
  return `${os.type()} ${os.release()} (${process.platform}, ${process.arch}), Node ${process.version}`;
}
