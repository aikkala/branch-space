import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { runCommand, githubRepoFromUrl, findPrUrl } from './prs.js';
import { askClaude, parsePrText, withSignature } from './prText.js';
import { scrubCredentials } from './remote.js';
import { STATE_DIR } from './projects.js';

/**
 * "Suggest this to Branch Space": send the person's customisation (see customise.js) to the official repository as a
 * GitHub pull request, then follow it until it is accepted or turned down.
 *
 * What is sent is the main line of the customised copy, compared with the official main line. It goes to a branch in
 * the person's own GitHub copy of the official repository (their "fork", made with `gh repo fork` if they don't have
 * one yet; the official repository's owner sends from the official repository itself), and the pull request asks the
 * official repository to take it into its main branch.
 *
 * Nothing is sent without the person pressing the button and confirming (`send()` refuses without `confirmed`).
 *
 * The suggestion is remembered in <state dir>/suggestion.json, apart from the customisation's own record, so it keeps
 * being followed even if the person starts another customisation while it waits:
 *   { github, number, url, title, base, head, fork, sentSha, customisationPath, sentAt, updatedAt, state, checkedAt,
 *     checkError }
 * where `state` is 'waiting' | 'accepted' | 'turned-down'.
 */

/** The official repository on GitHub, when the customised copy doesn't say otherwise. */
export const OFFICIAL_GITHUB = 'aikkala/branch-space';
const RECORD = 'suggestion.json';
const CHECK_EVERY_MS = 10 * 60_000;
const MAX_DIFF = 60_000;
const MAX_POST = 60_000;

// ---- plain-language help when GitHub can't be used -------------------------------------------------------------

/** What to do when the GitHub helper program isn't installed. */
export const NO_GH_TEXT =
  'To send a suggestion, Branch Space uses GitHub\'s own helper program, and it isn\'t installed on this computer yet. ' +
  'Install it from https://cli.github.com (it\'s free). Then open a terminal, type  gh auth login  and follow the steps ' +
  'to sign in to your GitHub account. When that\'s done, come back here and press the button again.';

/** What to do when nobody is signed in to GitHub on this computer. */
export const SIGNED_OUT_TEXT =
  'You aren\'t signed in to GitHub on this computer yet. Open a terminal, type  gh auth login  and follow the steps ' +
  '(choose GitHub.com, and sign in with your web browser). If you don\'t have a GitHub account, you can make one for ' +
  'free at https://github.com/signup first. When that\'s done, come back here and press the button again.';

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
  if (/could not resolve host|network|timed out|unable to access/i.test(msg)) {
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

/** A branch name for the suggestion made from its title, like "suggestion/show-a-clock". */
export function headBranchName(title, now = Date.now()) {
  const slug = String(title ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return `suggestion/${slug || `customisation-${new Date(now).toISOString().slice(0, 10)}`}`;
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
export function suggestionPrompt({ github, base, commits = [], diffstat = '', diff = '' }) {
  return [
    `Write the title and description of a GitHub pull request that suggests a change to Branch Space (${github}),`,
    `proposing to add it to \`${base}\`. Someone using Branch Space customised it for themselves and wants to offer the`,
    'change to the official version. The maintainer decides whether to accept it. Say in plain language what the change',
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

// ---- the suggestion --------------------------------------------------------------------------------------------

/**
 * Sends and follows the suggestion. Everything that talks to GitHub or git goes through `run(cmd, args, { cwd })`
 * (replaceable in tests); `ask(prompt)` asks Claude for the text (by default `claude -p` with no tools);
 * `repoUrl(fullName)` is where git sends to and fetches from ("owner/name" on GitHub by default).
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
    this.checking = null;
    this.sending = null;
  }

  get file() {
    return path.join(this.stateDir, RECORD);
  }

  /** The suggestion sent last, or null. */
  current() {
    try {
      const record = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return record && typeof record.number === 'number' ? record : null;
    } catch {
      return null;
    }
  }

  save(record) {
    fs.mkdirSync(this.stateDir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(record, null, 2));
    return record;
  }

  /** Stop following the suggestion (after it was accepted or turned down, and the person moved on). */
  forget() {
    fs.rmSync(this.file, { force: true });
    this.emit('change', null);
  }

  /** Whether a suggestion is waiting for review (the "Customise" button warns then). */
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
   * What the customisation changes compared with the official main line: { github, base, baseRef, sha, commits,
   * diffstat, diff }. Asks GitHub for the latest official version first (if that fails, uses what the copy knows).
   */
  async changes(custom) {
    const github = await this.officialFor(custom);
    const base = custom.branch || 'main';
    const latest = `refs/branch-space/official/${base}`;
    await this.git(custom.path, ['fetch', '--quiet', '--no-tags', this.repoUrl(github), `+refs/heads/${base}:${latest}`], { allowFail: true });
    let baseRef = null;
    for (const ref of [latest, `refs/remotes/origin/${base}`, custom.fromVersion]) {
      if (ref && (await this.out(custom.path, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]))) {
        baseRef = ref;
        break;
      }
    }
    const sha = await this.out(custom.path, ['rev-parse', '--verify', '-q', `refs/heads/${base}^{commit}`]);
    if (!sha) throw new Error(`Your customised copy has no ${base} line to send.`);
    if (!baseRef) return { github, base, baseRef: null, sha, commits: [], diffstat: '', diff: '' };
    const [log, stat, diff] = await Promise.all([
      this.out(custom.path, ['log', '--no-merges', '--reverse', '-n100', '--format=%s%n%b%x1e', `${baseRef}..${sha}`]),
      this.out(custom.path, ['diff', '--stat=100', `${baseRef}...${sha}`]),
      this.out(custom.path, ['diff', '--no-color', '--no-ext-diff', `${baseRef}...${sha}`]),
    ]);
    return {
      github,
      base,
      baseRef,
      sha,
      commits: log.split('\x1e').map((c) => c.trim()).filter(Boolean),
      diffstat: stat,
      diff: clip(diff, MAX_DIFF, '[…the rest of the changes are cut short; see the list of changed files above]'),
    };
  }

  /**
   * Everything the "Suggest" dialog needs before anything is sent: { signedIn, changes: { count, list, files },
   * github, base, suggestion }. When GitHub can't be used, `signedIn` is { ok: false, problem, help }.
   */
  async prepare(custom) {
    if (!custom) throw new Error('There is no customisation to suggest. Press "Customise Branch Space…" to start one.');
    const [signedIn, changes] = await Promise.all([this.signedIn(), this.changes(custom)]);
    const files = changes.diffstat.split('\n').filter((l) => l.includes('|')).length;
    const suggestion = this.current();
    return {
      signedIn,
      github: changes.github,
      base: changes.base,
      changes: { count: changes.commits.length, list: changes.commits.map((c) => c.split('\n')[0]), files },
      // Changes made since the waiting suggestion was sent (they can be added to it).
      unsent: suggestion?.state === 'waiting' && suggestion.customisationPath === custom.path && suggestion.sentSha !== changes.sha,
      suggestion,
    };
  }

  /** Claude's title and description for the suggestion: { title, body } (the person can edit both). */
  async draft(custom) {
    const changes = await this.changes(custom);
    if (!changes.commits.length && !changes.diffstat) throw new Error('Your customised copy has no changes to suggest yet.');
    const prompt = suggestionPrompt({ github: changes.github, base: changes.base, ...changes });
    const reply = await (this.ask ?? ((p) => askClaude(p, { cwd: custom.path })))(prompt);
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
   * Send the customisation: { title, body, confirmed }. Without `confirmed: true` nothing is sent. If a suggestion
   * from this customisation is waiting already, its newest changes are added to it instead of making a new one.
   * Resolves with the suggestion record.
   */
  async send(custom, { title, body, confirmed } = {}) {
    if (confirmed !== true) throw new Error('Nothing was sent: please confirm first.');
    if (!custom) throw new Error('There is no customisation to suggest.');
    if (this.sending) throw new Error('Your suggestion is already being sent.');
    this.sending = this.doSend(custom, { title, body }).finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  async doSend(custom, { title, body }) {
    const signedIn = await this.signedIn();
    if (!signedIn.ok) throw Object.assign(new Error(signedIn.help), { problem: signedIn.problem });
    const changes = await this.changes(custom);
    if (!changes.commits.length && !changes.diffstat) throw new Error('Your customised copy has no changes to suggest yet.');

    const previous = this.current();
    const adding = previous?.state === 'waiting' && previous.customisationPath === custom.path;
    if (adding) {
      // Same suggestion, newer changes: GitHub shows them on the waiting suggestion.
      await this.push(custom.path, previous.fork, changes.sha, previous.head);
      return this.changed(this.save({ ...previous, sentSha: changes.sha, updatedAt: this.now() }));
    }

    const cleanTitle = String(title ?? '').replace(/\s+/g, ' ').trim();
    const text = String(body ?? '').trim();
    if (!cleanTitle) throw new Error('Give your suggestion a title first.');
    if (text.length > MAX_POST) throw new Error(`The description is too long for GitHub (${text.length} characters; at most ${MAX_POST}).`);

    const fork = await this.ensureFork(changes.github, signedIn.login);
    const head = headBranchName(cleanTitle, this.now());
    await this.push(custom.path, fork, changes.sha, head);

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
      sentSha: changes.sha,
      customisationPath: custom.path,
      sentAt: at,
      updatedAt: at,
      state: 'waiting',
      checkedAt: at,
      checkError: null,
    }));
  }

  changed(record) {
    this.emit('change', record);
    return record;
  }

  /** Ask GitHub how the suggestion stands, and remember it. Resolves with the record (or null if there is none). */
  async check() {
    const record = this.current();
    if (!record) return null;
    this.checking ??= (async () => {
      try {
        const pr = JSON.parse(await this.gh(['pr', 'view', String(record.number), '--repo', record.github, '--json', 'state,url,title']));
        const state = suggestionState(pr.state);
        const saved = this.save({ ...this.current(), state, url: pr.url || record.url, checkedAt: this.now(), checkError: null });
        if (state !== record.state) this.emit('change', saved);
        return saved;
      } catch (err) {
        return this.save({ ...this.current(), checkedAt: this.now(), checkError: err.message });
      }
    })().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  /** The record as it is, asking GitHub again in the background now and then while it waits. */
  view() {
    const record = this.current();
    if (record?.state === 'waiting' && this.now() - (record.checkedAt ?? 0) >= this.checkEveryMs && !this.checking) {
      this.check().catch(() => {});
    }
    return record;
  }
}
