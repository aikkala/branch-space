import { spawnClaude, NO_TIMER_TOOLS } from './claude.js';
import { originalTask } from './continue.js';

/**
 * Writing a PR's title and description: when "Create a PR…" is opened, Claude reads what the branch actually
 * changes (its commits and the changes themselves, compared with the branch it goes into) plus the task it was
 * built from, and writes a title and description for the people who will look at the PR. The person can still edit
 * both before sending. Claude only reads what it is given here; it gets no tools and changes nothing.
 */

const MAX_DIFF = 60_000; // characters of the changes shown to Claude; bigger changes are cut short
const MAX_TASK = 6_000;
const MAX_SUMMARY = 4_000;
const MAX_TITLE = 100;
const TIMEOUT_MS = 4 * 60_000;

// No tools at all: everything Claude needs is in the request.
const BLOCKED_TOOLS = `Bash,Edit,Write,NotebookEdit,MultiEdit,Read,Glob,Grep,WebFetch,WebSearch,Task,${NO_TIMER_TOOLS}`;

const clip = (text, max, note = '[…cut short]') => {
  const s = String(text ?? '').trim();
  return s.length > max ? `${s.slice(0, max).trimEnd()}\n${note}` : s;
};

/**
 * What the branch changes, compared with `base`: { commits: [subjects with bodies], diffstat, diff }.
 * `diff` is cut short when it is very long (the diffstat still lists every file).
 */
export async function branchChanges(repo, branch, base) {
  const range = `refs/heads/${base}...refs/heads/${branch}`;
  const [log, stat, diff] = await Promise.all([
    repo.run(['log', '--no-merges', '--reverse', '-n100', '--format=%s%n%b%x1e', `refs/heads/${base}..refs/heads/${branch}`], { allowFail: true }),
    repo.run(['diff', '--stat=100', range], { allowFail: true }),
    repo.run(['diff', '--no-color', '--no-ext-diff', range], { allowFail: true }),
  ]);
  return {
    commits: log.stdout.split('\x1e').map((c) => c.trim()).filter(Boolean),
    diffstat: stat.stdout.trim(),
    diff: clip(diff.stdout, MAX_DIFF, '[…the rest of the changes are cut short; see the list of changed files above]'),
  };
}

/** The request sent to Claude. `job` is Claude's last job on the branch, if any; `issues` are issue numbers. */
export function prTextPrompt({ branch, base, commits = [], diffstat = '', diff = '', job = null, issues = [] }) {
  const task = job && job.kind !== 'resolve' && job.kind !== 'catch-up' ? originalTask(job) : null;
  const lines = [
    `Write the title and description of a GitHub pull request that proposes adding branch \`${branch}\` to \`${base}\`.`,
    'The people reading it decide whether to accept the change, and not all of them read every line: say concisely',
    'what the change does and why, then briefly how it works and how it was checked',
    "(only what the commits and changes show; don't invent testing that isn't there). Mention anything a reviewer",
    'should look at closely or that is left unfinished. Keep it short and concrete; use Markdown headings or bullet',
    'points where they help. Do not add a "Closes #N" line or a sign-off; those are added separately.',
    '',
  ];
  // Claude kept working on the branch with new requests ("Keep working on this branch"): the earlier ones too.
  const before = (job?.earlier ?? []).filter((e) => e.kind !== 'resolve' && e.kind !== 'catch-up' && e.prompt?.trim() && e.status !== 'skipped');
  if (before.length) {
    lines.push('Earlier tasks on the same branch (oldest first):', ...before.map((e) => `- ${clip(e.prompt, MAX_TASK).replace(/\n+/g, '\n  ')}`), '');
  }
  if (task) lines.push(before.length ? 'The latest task:' : 'The task the work was built from:', clip(task, MAX_TASK), '');
  if (job?.summary?.trim()) lines.push('What Claude said when it finished the work:', clip(job.summary, MAX_SUMMARY), '');
  if (issues.length) lines.push(`It resolves GitHub issue${issues.length > 1 ? 's' : ''} ${issues.map((n) => `#${n}`).join(', ')}.`, '');
  lines.push(
    'Commits on the branch (oldest first):',
    commits.length ? commits.map((c) => `- ${c.replace(/\n+/g, '\n  ')}`).join('\n') : '(none)',
    '',
    'Files changed:',
    diffstat || '(none)',
    '',
    'The changes:',
    '```diff',
    diff || '(no changes)',
    '```',
    '',
    'Reply with ONLY a JSON object, no other text, in this shape:',
    `{"title": "a short title, under 72 characters, saying what the change does", "body": "the description, in Markdown"}`,
  );
  return lines.join('\n');
}

/** Find the JSON object in Claude's reply: bare, inside a ```json fence, or surrounded by prose. */
function extractObject(text) {
  const candidates = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/g;
  for (let m; (m = fence.exec(text)); ) candidates.push(m[1]);
  candidates.push(text);
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    try {
      const value = JSON.parse(c.trim());
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/** Turn Claude's reply into { title, body }. Throws when the reply has no usable title. */
export function parsePrText(text) {
  const value = extractObject(String(text ?? ''));
  if (!value) throw new Error('Claude did not reply with a title and description');
  let title = String(value.title ?? '').replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '');
  if (!title) throw new Error('Claude did not write a title');
  if (title.length > MAX_TITLE) title = `${title.slice(0, MAX_TITLE - 1).trimEnd()}…`;
  return { title, body: String(value.body ?? '').trim() };
}

/**
 * `body` with "Branch Space tags: …" (see tagsValue() in deps.js) on the line after its "Made with Branch Space"
 * line, or at its end when it has none; `tags`: the value, or '' for none. A tags line already there is replaced.
 */
export function withTagsLine(body, tags) {
  const text = String(body ?? '').replace(/\n?Branch Space tags: [^\n]*/g, '');
  if (!tags) return text;
  const line = `Branch Space tags: ${tags}`;
  if (text.includes(SIGNATURE)) return text.replace(SIGNATURE, `${SIGNATURE}\n${line}`);
  return text.trim() ? `${text.trimEnd()}\n\n${line}` : line;
}

const SIGNATURE = '_Made with Branch Space._';

/** The description as it is sent: Claude's text with the "Made with Branch Space" line. */
export function withSignature(body) {
  const text = String(body ?? '').trim();
  return text ? `${text}\n\n_Made with Branch Space._` : '_Made with Branch Space._';
}

/**
 * Ask Claude (`claude -p`, no tools) to answer `prompt` and resolve with its final reply text. `project`: the folder
 * of the project it is for (its Claude account is used, see spawnClaude). `use` picks the Settings model for that
 * kind of work, unless `model` ({ model, effort }) names one; `tooLong` is the message when it takes too long.
 * Rejects when Claude can't be started, fails, or takes longer than `timeoutMs`.
 */
export function askClaude(prompt, { cwd, bin, timeoutMs = TIMEOUT_MS, spawn = spawnClaude, project = null, use = 'write', model = null, tooLong = 'Claude took too long to write the PR text' } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(['-p', '--output-format', 'json', '--disallowedTools', BLOCKED_TOOLS], { cwd, input: prompt, bin, use, project, ...(model ? { model } : {}) });
    } catch (err) {
      reject(new Error(`Could not start Claude: ${err.message}`));
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(new Error(tooLong));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    child.on('error', (err) => finish(new Error(`Could not start Claude: ${err.message}`)));
    child.on('close', (code) => {
      let out = null;
      try {
        out = JSON.parse(stdout);
      } catch {
        /* not the JSON summary */
      }
      if (out && !out.is_error && typeof out.result === 'string') finish(null, out.result);
      else finish(new Error((out?.is_error && out.result) || stderr.trim() || `Claude stopped unexpectedly (exit code ${code})`));
    });
  });
}

/**
 * Claude's title and description for a PR of `branch` into `base`: resolves to { title, body }, with the
 * signature and a "Closes #N" line for each of `issues` already in the body.
 * `ask(prompt)` answers the request (replaceable in tests); by default it runs Claude in the project folder.
 */
export async function writePrText(repo, { branch, base, job = null, issues = [], closingLines = (b) => b, ask } = {}) {
  if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
  if (branch === base) throw new Error(`'${branch}' is the main line itself; make a branch with your change first`);
  const changes = await branchChanges(repo, branch, base);
  if (!changes.commits.length && !changes.diffstat) throw new Error(`'${branch}' has no changes that aren't on '${base}' already`);
  const prompt = prTextPrompt({ branch, base, ...changes, job, issues });
  const reply = await (ask ?? ((p) => askClaude(p, { cwd: repo.path, project: repo.path })))(prompt);
  const { title, body } = parsePrText(reply);
  return { title, body: closingLines(withSignature(body), issues) };
}
