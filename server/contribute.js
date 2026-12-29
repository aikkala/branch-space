import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { runCommand, githubRepoFromUrl, findPrUrl } from './prs.js';
import { askClaude, parsePrText, withSignature } from './prText.js';
import { scrubCredentials } from './remote.js';
import { STATE_DIR } from './projects.js';
import { newestReleaseWith } from './selfupdate.js';

/**
 * "Suggest this to Branch Space": send the person's work in their customised copy (see customise.js) to the official
 * repository as GitHub pull requests, then follow each until it is accepted or turned down.
 *
 * Two things can be suggested:
 * - a branch of the customised copy ("Suggest this to Branch Space" in its side panel): only that branch's own changes,
 *   compared with the official main line. When the branch starts from work on the customised copy's main line that the
 *   official version doesn't have, its own changes are put on top of the official main line as one commit, so nothing
 *   else goes with them. Several branches can be suggested and followed at the same time.
 * - the whole main line of the customised copy (the original way, kept for people who use it).
 *
 * Each suggestion goes to its own branch in the person's own GitHub copy of the official repository (their "fork",
 * made with `gh repo fork` if they don't have one yet; the official repository's owner sends from the official
 * repository itself), and its pull request asks the official repository to take it into its main branch.
 *
 * Nothing is sent without the person pressing the button and confirming (`send()` refuses without `confirmed`).
 *
 * The suggestions are remembered in <state dir>/suggestions.json (a list), apart from the customisation's own record,
 * so they keep being followed even if the person starts another customisation while they wait:
 *   { github, number, url, title, base, head, fork, branch, sentSha, pushedSha, customisationPath, sentAt, updatedAt,
 *     state, checkedAt, checkError, mergedSha }
 * where `branch` is null for the whole main line, `sentSha` is the tip of what was suggested when it was last sent (to
 * tell when it has new changes), `pushedSha` what was sent to GitHub, `state` is 'waiting' | 'accepted' |
 * 'turned-down' and `mergedSha` the commit the official repository took it in as (once accepted).
 * Older versions kept one suggestion in <state dir>/suggestion.json: it is moved into the list when first read.
 */

/** The official repository on GitHub, when the customised copy doesn't say otherwise. */
export const OFFICIAL_GITHUB = 'aikkala/branch-space';
const RECORDS = 'suggestions.json';
const OLD_RECORD = 'suggestion.json';
const CHECK_EVERY_MS = 10 * 60_000;
const MAX_DIFF = 60_000;
const MAX_POST = 60_000;

// ---- plain-language help when GitHub can't be used -------------------------------------------------------------

/** What to do when the GitHub helper program isn't installed. */
export const NO_GH_TEXT =
  'To send a suggestion, Branch Space uses GitHub\'s own helper program, and it isn\'t installed on this computer yet. ' +
  'Install it from https://cli.github.com (it\'s free). Then open a terminal, type  gh auth login  and follow the steps ' +
  'to sign in to your GitHub account. When that\'s done, come back here and try sending again.';

/** What to do when nobody is signed in to GitHub on this computer. */
export const SIGNED_OUT_TEXT =
  'You aren\'t signed in to GitHub on this computer yet. Open a terminal, type  gh auth login  and follow the steps ' +
  '(choose GitHub.com, and sign in with your web browser). If you don\'t have a GitHub account, you can make one for ' +
  'free at https://github.com/signup first. When that\'s done, come back here and try sending again.';

const looksSignedOut = (text) => /auth login|not logged in|logged in to no|authenticat|bad credentials|401|token/i.test(String(text));

/**
 * Whether GitHub can be used here: { ok: true } or { ok: false, problem: 'missing' | 'signed-out', help }.
 * `result` is what running `gh auth status` gave ({ code, stdout, stderr }).
 */
export function ghProblem(result) {
  if (result.code === 'ENOENT') return { ok: false, problem: 'missing', help: NO_GH_TEXT };
  if (result.code !== 0) return { ok: false, problem: 'signed-out', help: SIGNED_OUT_TEXT };
  return { ok: true };
}

/** A GitHub problem said plainly: being signed out turns into the sign-in help, the rest keeps GitHub's words. */
export function plainGithubError(text) {
  const msg = scrubCredentials(String(text ?? '').trim());
  if (looksSignedOut(msg)) return SIGNED_OUT_TEXT;
  if (/could not resolve host|network|timed out|unable to access|error connecting to|internet connection/i.test(msg)) {
    return `Couldn't reach GitHub. Check that this computer is online, then try again. (${msg.split('\n').pop()})`;
  }
  return msg || 'GitHub did not answer';
}

// ---- small helpers ---------------------------------------------------------------------------------------------

/** The suggestion's state from a pull request's state on GitHub (OPEN / MERGED / CLOSED). */
export function suggestionState(prState) {
  const s = String(prState ?? '').toUpperCase();
  if (s === 'MERGED') return 'accepted';
  if (s === 'CLOSED') return 'turned-down';
  return 'waiting';
}

/** How long (characters) the words from a suggestion's title may make its branch name, after "suggestion/". */
const SLUG_MAX = 30;

/**
 * A branch name for the suggestion made from its title, like "suggestion/show-a-clock": the title's words, cut to
 * about 30 characters between two words (one very long first word is cut itself).
 */
export function headBranchName(title, now = Date.now()) {
  const words = String(title ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  let slug = words;
  if (words.length > SLUG_MAX) {
    const end = words[SLUG_MAX] === '-' ? SLUG_MAX : words.lastIndexOf('-', SLUG_MAX);
    slug = end > 0 ? words.slice(0, end) : words.slice(0, SLUG_MAX);
  }
  slug = slug.replace(/-+$/, '');
  return `suggestion/${slug || `customisation-${new Date(now).toISOString().slice(0, 10)}`}`;
}

/** `name`, or `name-2`, `name-3`… when one of `taken` already has it. */
export function uniqueName(name, taken = []) {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  for (let i = 2; ; i++) if (!used.has(`${name}-${i}`)) return `${name}-${i}`;
}

/** Whether two suggestion records are for the same thing: the whole main line, or one branch of one customised copy. */
export function sameSlot(a, b) {
  if (!a || !b) return false;
  if ((a.branch ?? null) !== (b.branch ?? null)) return false;
  return !a.branch || a.customisationPath === b.customisationPath;
}

/** "owner/name" from `gh repo fork`'s words ("Created fork x/y", "x/y already exists"), or null. */
export function forkFromOutput(text) {
  const s = String(text ?? '');
  const m = s.match(/created fork\s+([\w.-]+\/[\w.-]+)/i)
    || s.match(/([\w.-]+\/[\w.-]+)\s+already exists/i)
    || s.match(/github\.com\/([\w.-]+\/[\w-]+(?:\.(?!git\b)[\w-]+)*)/);
  return m ? m[1] : null;
}

/** The request sent to Claude to write the suggestion's title and description. */
export function suggestionPrompt({ github, base, branch = null, commits = [], diffstat = '', diff = '' }) {
  return [
    `Write the title and description of a GitHub pull request that suggests a change to Branch Space (${github}),`,
    `proposing to add it to \`${base}\`. Someone using Branch Space customised it for themselves and wants to offer the`,
    `change to the official version${branch ? ` (it was built on their branch \`${branch}\`)` : ''}.`,
    'The maintainer decides whether to accept it. Say in plain language what the change',
    'does for someone using Branch Space and why it is useful, then briefly how it works and how it was checked (only',
    "what the commits and changes show; don't invent testing that isn't there). Mention anything a reviewer should look",
    'at closely or that is left unfinished. Keep it short and concrete; use Markdown headings or bullet points where',
    'they help. Do not add a sign-off; that is added separately.',
    '',
    'Commits (oldest first):',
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
    '{"title": "a short title, under 72 characters, saying what the change does", "body": "the description, in Markdown"}',
  ].join('\n');
}

const clip = (text, max, note) => {
  const s = String(text ?? '').trim();
  return s.length > max ? `${s.slice(0, max).trimEnd()}\n${note}` : s;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));


// ---- the suggestions -------------------------------------------------------------------------------------------

/**
 * Sends and follows the suggestions. Everything that talks to GitHub or git goes through `run(cmd, args, { cwd })`
 * (replaceable in tests); `ask(prompt)` asks Claude for the text (by default `claude -p` with no tools);
 * `repoUrl(fullName)` is where git sends to and fetches from ("owner/name" on GitHub by default).
 *
 * Methods that take `branch` work on that branch's suggestion; without it, on the whole main line's.
 */
export class Suggestions extends EventEmitter {
  constructor({
    stateDir = STATE_DIR,
    run = runCommand,
    gh = process.env.GH_BIN || 'gh',
    ask = null,
    repoUrl = (name) => `https://github.com/${name}.git`,
    now = Date.now,
    checkEveryMs = CHECK_EVERY_MS,
    wait = sleep,
  } = {}) {
    super();
    this.stateDir = stateDir;
    this.runCmd = run;
    this.ghBin = gh;
    this.ask = ask;
    this.repoUrl = repoUrl;
    this.now = now;
    this.checkEveryMs = checkEveryMs;
    this.wait = wait;
    this.checking = new Map(); // number → promise
    this.sending = new Map(); // what is being sent → promise
    this.included = new Map(); // what includedIn() found out lately
  }

  get file() {
    return path.join(this.stateDir, RECORDS);
  }

  /** Every suggestion being followed, oldest first. */
  list() {
    try {
      const records = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(records) ? records.filter((r) => r && typeof r.number === 'number') : [];
    } catch {
      return this.moveOldRecord();
    }
  }

  /** The one suggestion an older version remembered, moved into the list (it was always the whole main line). */
  moveOldRecord() {
    const old = path.join(this.stateDir, OLD_RECORD);
    let record = null;
    try {
      record = JSON.parse(fs.readFileSync(old, 'utf8'));
    } catch {
      return [];
    }
    const records = record && typeof record.number === 'number' ? [{ ...record, branch: null }] : [];
    this.write(records);
    fs.rmSync(old, { force: true });
    return records;
  }

  write(records) {
    fs.mkdirSync(this.stateDir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(records, null, 2));
    fs.renameSync(tmp, this.file);
    return records;
  }

  /** The whole main line's suggestion, or null. */
  current() {
    return this.list().findLast((r) => !r.branch) ?? null;
  }

  /** The suggestion of `branch` in the customised copy at `customisationPath`, or null. */
  forBranch(customisationPath, branch) {
    return this.list().findLast((r) => r.branch === branch && r.customisationPath === customisationPath) ?? null;
  }

  /** The suggestion with this pull request number, or null. */
  byNumber(number) {
    return this.list().find((r) => r.number === Number(number)) ?? null;
  }

  /** Remember `record`, in place of an earlier one for the same thing (or the same pull request). */
  save(record) {
    const records = this.list().filter((r) => !sameSlot(r, record) && !(r.number === record.number && r.github === record.github));
    this.write([...records, record]);
    return record;
  }

  /** Change the remembered suggestion `number` (if it is still remembered). */
  patch(number, changes) {
    const records = this.list();
    const i = records.findIndex((r) => r.number === number);
    if (i < 0) return null;
    records[i] = { ...records[i], ...changes };
    this.write(records);
    return records[i];
  }

  /**
   * Stop following a suggestion (after it was accepted or turned down, and the person moved on): the one with this
   * pull request `number`, or without one, the whole main line's.
   */
  forget(number = null) {
    const records = this.list();
    const kept = number == null ? records.filter((r) => r.branch) : records.filter((r) => r.number !== Number(number));
    if (kept.length !== records.length) this.write(kept);
    this.emit('change', null);
  }

  /** Whether the whole main line's suggestion is waiting for review (the "Customise" button warns then). */
  waiting() {
    return this.current()?.state === 'waiting';
  }

  async gh(args, cwd) {
    const r = await this.runCmd(this.ghBin, args, { cwd });
    if (r.code === 'ENOENT') throw Object.assign(new Error(NO_GH_TEXT), { problem: 'missing' });
    if (r.code !== 0) {
      const text = r.stderr || r.stdout;
      throw Object.assign(new Error(plainGithubError(text)), { raw: scrubCredentials(String(text)), problem: looksSignedOut(text) ? 'signed-out' : null });
    }
    return r.stdout;
  }

  async git(cwd, args, { allowFail = false } = {}) {
    const r = await this.runCmd('git', args, { cwd });
    if (r.code !== 0 && !allowFail) throw new Error(scrubCredentials((r.stderr || r.stdout).trim()) || `git ${args[0]} failed`);
    return r;
  }

  async out(cwd, args) {
    const r = await this.git(cwd, args, { allowFail: true });
    return r.code === 0 ? r.stdout.trim() : '';
  }

  async isAncestor(cwd, a, b) {
    return (await this.git(cwd, ['merge-base', '--is-ancestor', a, b], { allowFail: true })).code === 0;
  }

  /** Can GitHub be used here? { ok, login } or { ok: false, problem, help }. */
  async signedIn() {
    const status = ghProblem(await this.runCmd(this.ghBin, ['auth', 'status', '--hostname', 'github.com'], {}));
    if (!status.ok) return status;
    try {
      const login = (await this.gh(['api', 'user', '--jq', '.login'])).trim();
      if (!login) return { ok: false, problem: 'signed-out', help: SIGNED_OUT_TEXT };
      return { ok: true, login };
    } catch (err) {
      if (err.problem) return { ok: false, problem: err.problem, help: err.message };
      throw err;
    }
  }

  /** The official repository ("owner/name") for the customised copy: its origin if that's on GitHub. */
  async officialFor(custom) {
    return githubRepoFromUrl(await this.out(custom.path, ['remote', 'get-url', 'origin'])) || OFFICIAL_GITHUB;
  }

  /**
   * What would be sent, compared with the official main line: { github, base, baseRef, branch, sha, from, onTop,
   * commits, diffstat, diff }. `sha` is the tip of what is suggested (the branch, or the main line), `from` where its
   * own changes start, and `onTop` says they must be put on top of the official main line before sending (the branch
   * starts from work the official version doesn't have). Asks GitHub for the latest official version first (if that
   * fails, uses what the copy knows).
   */
  async changes(custom, { branch = null } = {}) {
    const github = await this.officialFor(custom);
    const base = custom.branch || 'main';
    if (branch === base) throw new Error(`${base} is your copy's main line. Suggest a branch, or the whole of your version from the top bar.`);
    const latest = `refs/branch-space/official/${base}`;
    await this.git(custom.path, ['fetch', '--quiet', '--no-tags', this.repoUrl(github), `+refs/heads/${base}:${latest}`], { allowFail: true });
    let baseRef = null;
    for (const ref of [latest, `refs/remotes/origin/${base}`, custom.fromVersion]) {
      if (ref && (await this.out(custom.path, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]))) {
        baseRef = ref;
        break;
      }
    }
    const sha = await this.out(custom.path, ['rev-parse', '--verify', '-q', `refs/heads/${branch ?? base}^{commit}`]);
    if (!sha) throw new Error(branch ? `There is no branch called ${branch} in your customised copy.` : `Your customised copy has no ${base} line to send.`);
    const empty = { github, base, baseRef, branch, sha, from: baseRef, onTop: false, behind: 0, clash: false, commits: [], diffstat: '', diff: '' };
    if (!baseRef) return empty;

    let from = baseRef;
    let onTop = false;
    if (branch) {
      // Only the branch's own changes: from where it left the customised copy's main line (or, once it is merged
      // there, from where it left the official one).
      const mainSha = await this.out(custom.path, ['rev-parse', '--verify', '-q', `refs/heads/${base}^{commit}`]);
      let start = mainSha ? await this.out(custom.path, ['merge-base', mainSha, sha]) : '';
      if (!start || start === sha) start = await this.out(custom.path, ['merge-base', baseRef, sha]);
      if (start && !(await this.isAncestor(custom.path, start, baseRef))) {
        from = start;
        onTop = true;
      }
    }
    // The main line is sent as it is: tell up front whether it merges cleanly into the official one, and how far behind it is.
    let behind = 0;
    let clash = false;
    if (!branch) {
      behind = Number(await this.out(custom.path, ['rev-list', '--count', `${sha}..${baseRef}`])) || 0;
      clash = (await this.mergeTree(custom.path, baseRef, sha)).code !== 0;
    }
    const [log, stat, diff] = await Promise.all([
      this.out(custom.path, ['log', '--no-merges', '--reverse', '-n100', '--format=%s%n%b%x1e', `${from}..${sha}`]),
      this.out(custom.path, ['diff', '--stat=100', `${from}...${sha}`]),
      this.out(custom.path, ['diff', '--no-color', '--no-ext-diff', `${from}...${sha}`]),
    ]);
    return {
      ...empty,
      from,
      onTop,
      behind,
      clash,
      commits: log.split('\x1e').map((c) => c.trim()).filter(Boolean),
      diffstat: stat,
      diff: clip(diff, MAX_DIFF, '[…the rest of the changes are cut short; see the list of changed files above]'),
    };
  }

  /** The suggestion `changes` belong to (the branch's or the main line's) for `custom`, or null. */
  recordFor(custom, branch) {
    return branch ? this.forBranch(custom.path, branch) : this.current();
  }

  /**
   * Everything the "Suggest" dialog needs before anything is sent: { signedIn, changes: { count, list, files },
   * github, base, branch, waitingHere, unsent, suggestion }. When GitHub can't be used, `signedIn` is { ok: false, problem, help }.
   */
  async prepare(custom, { branch = null } = {}) {
    if (!custom) throw new Error('There is no customisation to suggest. Press "Customise Branch Space…" to start one.');
    const [signedIn, changes] = await Promise.all([this.signedIn(), this.changes(custom, { branch })]);
    const files = changes.diffstat.split('\n').filter((l) => l.includes('|')).length;
    const suggestion = this.recordFor(custom, branch);
    const waitingHere = suggestion?.state === 'waiting' && suggestion.customisationPath === custom.path;
    return {
      signedIn,
      github: changes.github,
      base: changes.base,
      branch,
      changes: { count: changes.commits.length, list: changes.commits.map((c) => c.split('\n')[0]), files },
      // How many commits the official main line has that yours doesn't, and whether yours clashes with it (main line only).
      behind: changes.behind,
      clash: changes.clash,
      // Changes made since the waiting suggestion was sent (they can be added to it).
      // A suggestion of this slot from this customisation waits for review, and whether changes came after it was sent.
      waitingHere,
      unsent: waitingHere && suggestion.sentSha !== changes.sha,
      suggestion,
    };
  }

  /** Claude's title and description for the suggestion: { title, body } (the person can edit both). */
  async draft(custom, { branch = null } = {}) {
    const changes = await this.changes(custom, { branch });
    if (!changes.commits.length && !changes.diffstat) throw new Error(nothingText(branch));
    const prompt = suggestionPrompt(changes);
    const reply = await (this.ask ?? ((p) => askClaude(p, { cwd: custom.path, project: custom.path })))(prompt);
    const { title, body } = parsePrText(reply);
    return { title, body: withSignature(body) };
  }

  /** Make sure the person has a fork of `github` and resolve with its "owner/name". */
  async ensureFork(github, login) {
    const [owner, name] = github.split('/');
    if (owner.toLowerCase() === login.toLowerCase()) return github; // the official repository is theirs
    const r = await this.runCmd(this.ghBin, ['repo', 'fork', github, '--clone=false', '--remote=false'], {});
    const text = `${r.stdout}\n${r.stderr}`;
    if (r.code !== 0 && !/already exists/i.test(text)) {
      throw new Error(`Couldn't make your own copy of Branch Space on GitHub: ${plainGithubError(text)}`);
    }
    return forkFromOutput(text) || `${login}/${name}`;
  }

  /**
   * The commit to send for `changes`: the tip itself, or (when `onTop`) one new commit with the branch's own changes
   * on top of the official main line, made by the same person as the branch's last change.
   */
  async commitToSend(cwd, changes, title) {
    if (!changes.onTop) {
      // The main line goes as it is, but only if it merges cleanly into the freshly fetched official one (only the exit code matters).
      if (!changes.branch && changes.baseRef && (await this.mergeTree(cwd, changes.baseRef, changes.sha)).code !== 0) throw new Error(clashText(null));
      return changes.sha;
    }
    const merged = await this.mergeTree(cwd, changes.baseRef, changes.sha, changes.from);
    if (merged.code !== 0) throw new Error(clashText(changes.branch));
    const tree = merged.stdout.trim().split('\n')[0];
    const [name, email] = (await this.out(cwd, ['log', '-1', '--format=%an%x00%ae', changes.sha])).split('\0');
    const id = name && email ? ['-c', `user.name=${name}`, '-c', `user.email=${email}`] : [];
    const message = [title, '', ...changes.commits.map((c) => `- ${c.split('\n')[0]}`)].join('\n');
    return (await this.git(cwd, [...id, 'commit-tree', tree, '-p', changes.baseRef, '-m', message])).stdout.trim();
  }

  /** Try merging `sha` into `baseRef` without touching anything (from `mergeBase` when given): `code` 0 means no clash. */
  mergeTree(cwd, baseRef, sha, mergeBase = null) {
    return this.git(cwd, ['merge-tree', '--write-tree', '--no-messages', ...(mergeBase ? [`--merge-base=${mergeBase}`] : []), baseRef, sha], { allowFail: true });
  }

  /** Send `sha` to branch `head` of `fork`; a brand new fork can take a little while to be ready, so try a few times. */
  async push(cwd, fork, sha, head) {
    const args = [
      '-c', 'credential.helper=',
      '-c', `credential.helper=!${this.ghBin.includes(' ') ? `"${this.ghBin}"` : this.ghBin} auth git-credential`,
      'push', '--force', '--quiet', this.repoUrl(fork), `${sha}:refs/heads/${head}`,
    ];
    let last = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await this.wait(3000 * attempt);
      last = await this.git(cwd, args, { allowFail: true });
      if (last.code === 0) return;
      if (!/not found|does not exist|could not read from remote/i.test(last.stderr)) break;
    }
    throw new Error(`Couldn't send your changes to GitHub: ${plainGithubError(last.stderr || last.stdout)}`);
  }

  /**
   * Send a suggestion: { branch, title, body, confirmed }. Without `confirmed: true` nothing is sent. If the same
   * thing's suggestion (the branch's, or the main line's) from this customisation is waiting already, its newest
   * changes are added to it instead of making a new one. Resolves with the suggestion record.
   */
  async send(custom, { branch = null, title, body, confirmed } = {}) {
    if (confirmed !== true) throw new Error('Nothing was sent: please confirm first.');
    if (!custom) throw new Error('There is no customisation to suggest.');
    const key = branch ? `${custom.path}\n${branch}` : '';
    if (this.sending.has(key)) throw new Error('This suggestion is already being sent.');
    const sending = this.doSend(custom, { branch: branch || null, title, body }).finally(() => this.sending.delete(key));
    this.sending.set(key, sending);
    return sending;
  }

  async doSend(custom, { branch, title, body }) {
    const signedIn = await this.signedIn();
    if (!signedIn.ok) throw Object.assign(new Error(signedIn.help), { problem: signedIn.problem });
    const changes = await this.changes(custom, { branch });
    if (!changes.commits.length && !changes.diffstat) throw new Error(nothingText(branch));
    if (changes.clash) throw new Error(clashText(null)); // before anything is made or sent (main line only)

    const previous = this.recordFor(custom, branch);
    const adding = previous?.state === 'waiting' && previous.customisationPath === custom.path;
    if (adding) {
      // Same suggestion, newer changes: GitHub shows them on the waiting suggestion.
      const sha = await this.commitToSend(custom.path, changes, previous.title);
      await this.push(custom.path, previous.fork, sha, previous.head);
      return this.changed(this.save({ ...previous, sentSha: changes.sha, pushedSha: sha, updatedAt: this.now() }));
    }

    const cleanTitle = String(title ?? '').replace(/\s+/g, ' ').trim();
    const text = String(body ?? '').trim();
    if (!cleanTitle) throw new Error('Give your suggestion a title first.');
    if (text.length > MAX_POST) throw new Error(`The description is too long for GitHub (${text.length} characters; at most ${MAX_POST}).`);

    const fork = await this.ensureFork(changes.github, signedIn.login);
    // Each suggestion on its own branch on GitHub (a new one for a suggestion sent again after it was turned down).
    const taken = this.list().filter((r) => r.fork === fork && !sameSlot(r, { branch, customisationPath: custom.path })).map((r) => r.head);
    const head = uniqueName(headBranchName(cleanTitle, this.now()), taken);
    const sha = await this.commitToSend(custom.path, changes, cleanTitle);
    await this.push(custom.path, fork, sha, head);

    const forkOwner = fork.split('/')[0];
    const headRef = fork === changes.github ? head : `${forkOwner}:${head}`;
    const created = await this.runCmd(this.ghBin, [
      'pr', 'create', '--repo', changes.github, '--base', changes.base, '--head', headRef, '--title', cleanTitle, '--body', text || withSignature(''),
    ], { cwd: custom.path });
    const said = `${created.stdout}\n${created.stderr}`;
    const url = findPrUrl(said); // also there when a suggestion from this branch is open already
    if (!url) throw new Error(`Your changes were sent to GitHub, but the suggestion couldn't be made: ${plainGithubError(created.stderr || created.stdout)}`);
    const number = Number(url.match(/\/pull\/(\d+)/)[1]);
    const at = this.now();
    return this.changed(this.save({
      github: changes.github,
      number,
      url,
      title: cleanTitle,
      base: changes.base,
      head,
      fork,
      branch,
      sentSha: changes.sha,
      pushedSha: sha,
      customisationPath: custom.path,
      sentAt: at,
      updatedAt: at,
      state: 'waiting',
      checkedAt: at,
      checkError: null,
      mergedSha: null,
    }));
  }

  changed(record) {
    this.emit('change', record);
    return record;
  }

  /**
   * Ask GitHub how a suggestion stands (the one with this pull request `number`, or without one, the whole main
   * line's), and remember it. Resolves with the record (or null if there is none).
   */
  async check(number = null) {
    const record = number == null ? this.current() : this.byNumber(number);
    if (!record) return null;
    if (!this.checking.has(record.number)) {
      const checking = (async () => {
        try {
          const pr = JSON.parse(await this.gh(['pr', 'view', String(record.number), '--repo', record.github, '--json', 'state,url,title,mergeCommit']));
          const state = suggestionState(pr.state);
          const saved = this.patch(record.number, {
            state,
            url: pr.url || record.url,
            mergedSha: pr.mergeCommit?.oid ?? null,
            checkedAt: this.now(),
            checkError: null,
          });
          if (saved && state !== record.state) this.emit('change', saved);
          return saved;
        } catch (err) {
          return this.patch(record.number, { checkedAt: this.now(), checkError: err.message });
        }
      })().finally(() => this.checking.delete(record.number));
      this.checking.set(record.number, checking);
    }
    return this.checking.get(record.number);
  }

  /** Wait for the checks running now (for tests). */
  async settled() {
    await Promise.all([...this.checking.values()]);
  }

  /**
   * Every suggestion as it is, asking GitHub again in the background now and then while one waits (and once about an
   * accepted one sent by an older version, to learn how the official repository took it in).
   */
  viewAll() {
    const records = this.list();
    for (const r of records) {
      const due = r.state === 'waiting' ? this.now() - (r.checkedAt ?? 0) >= this.checkEveryMs : r.state === 'accepted' && r.mergedSha === undefined;
      if (due && !this.checking.has(r.number)) this.check(r.number).catch(() => {});
    }
    return records;
  }

  /** The whole main line's suggestion as it is (see viewAll). */
  view() {
    this.viewAll();
    return this.current();
  }

  /**
   * Whether an accepted suggestion has reached this computer's Branch Space (installed in `appDir`): 'running' when
   * the version running now (`running`) has it, 'update' when the official version downloaded for the next update
   * has it (at `officialRef`; with `releasesOnly`, the newest release there), else null.
   */
  async includedIn(record, { appDir, running = 'HEAD', officialRef = null, releasesOnly = false }) {
    const sha = record?.state === 'accepted' ? record.mergedSha : null;
    if (!sha || !appDir) return null;
    const key = `${appDir}\n${running}\n${sha}\n${releasesOnly}`;
    const known = this.included.get(key);
    if (known && (known.value === 'running' || this.now() - known.at < 60_000)) return known.value;
    let value = null;
    if ((await this.git(appDir, ['cat-file', '-e', `${sha}^{commit}`], { allowFail: true })).code === 0) {
      if (await this.isAncestor(appDir, sha, running || 'HEAD')) value = 'running';
      else {
        const next = officialRef && releasesOnly ? await this.newestReleaseSha(appDir, officialRef) : officialRef;
        if (next && (await this.isAncestor(appDir, sha, next))) value = 'update';
      }
    }
    this.included.set(key, { value, at: this.now() });
    return value;
  }

  /** The newest release in the history of `ref` in `appDir` (its commit), or null. */
  async newestReleaseSha(appDir, ref) {
    const run = async (args) => (await this.git(appDir, args, { allowFail: true })).stdout.trim();
    return (await newestReleaseWith(run, ref))?.sha ?? null;
  }
}

const nothingText = (branch) => (branch ? `${branch} has no changes to suggest yet.` : 'Your customised copy has no changes to suggest yet.');

/** Why a suggestion that clashes with the latest official Branch Space isn't sent (`branch` null: the whole main line). */
const clashText = (branch) =>
  branch
    ? `The changes on ${branch} clash with the latest official Branch Space, so they can't be sent by themselves. ` +
      'Ask Claude on this branch to bring in the latest official Branch Space and sort out where they clash, then try again.'
    : 'Your version clashes with the latest official Branch Space. Ask Claude in your customised copy to bring in the latest official Branch Space ' +
      'and sort out the clashes, merge that into the main line, then try again.';
