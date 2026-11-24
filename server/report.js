import express from 'express';
import { runCommand } from './prs.js';
import { runReadOnlyClaude } from './claude.js';
import { OFFICIAL_GITHUB, ghProblem, plainGithubError } from './contribute.js';

/**
 * "Report an issue" (in Settings): tell the people who make Branch Space about a problem or an idea, as an issue on
 * Branch Space's GitHub project. The person writes it themselves, or chats with Claude, who asks what it needs to
 * know and writes the issue; nothing is sent until the person presses "Send" on the finished text.
 *
 * Sending uses GitHub's helper program (`gh issue create`). Without it (or when nobody is signed in), the page offers
 * GitHub's own "new issue" page with the text filled in instead (see newIssueUrl).
 */

/** Where issues go: Branch Space's own GitHub project (BRANCH_SPACE_ISSUES_REPO can point elsewhere, e.g. for testing). */
export const ISSUES_REPO = process.env.BRANCH_SPACE_ISSUES_REPO || OFFICIAL_GITHUB;

const MAX_TITLE = 200;
const MAX_BODY = 50_000;
const MAX_MESSAGES = 40;
const MAX_MESSAGE = 8_000;
// Browsers and GitHub cope with addresses up to about 8000 characters; keep the filled-in text below that.
const MAX_URL_BODY = 6_000;

/** The line added at the end of every issue, saying it came from Branch Space (and which version, when known). */
export function issueFooter(version) {
  const v = version ? ` (version ${String(version).slice(0, 7)})` : '';
  return `\n\n---\n_Reported from Branch Space${v}._`;
}

/** The issue text as sent: the person's text, trimmed and capped, with the footer. */
export function issueText({ title, body }, version) {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
  const b = String(body ?? '').trim().slice(0, MAX_BODY);
  return { title: t, body: `${b}${issueFooter(version)}`.trim() };
}

/** GitHub's "new issue" page for `repo` with the title and text filled in (shortened when very long). */
export function newIssueUrl(repo, { title = '', body = '' } = {}) {
  let text = String(body);
  if (text.length > MAX_URL_BODY) text = `${text.slice(0, MAX_URL_BODY)}\n\n…(shortened)`;
  const q = new URLSearchParams();
  if (title) q.set('title', String(title));
  if (text) q.set('body', text);
  const s = q.toString();
  return `https://github.com/${repo}/issues/new${s ? `?${s}` : ''}`;
}

/** The GitHub help from contribute.js, worded for sending an issue rather than a suggestion. */
const forIssues = (help) => String(help).replace('To send a suggestion,', 'To send an issue from here,');

/** The first https://github.com/<owner>/<name>/issues/N address in `text`, as { url, number }, or null. */
export function findIssue(text) {
  const m = String(text ?? '').match(/https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/issues\/(\d+)/);
  return m ? { url: m[0], number: Number(m[1]) } : null;
}

/** The conversation as given by the page, cleaned: [{ role: 'user' | 'claude', text }], newest last. */
export function cleanMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .map((m) => ({ role: m.role === 'claude' ? 'claude' : 'user', text: m.text.trim().slice(0, MAX_MESSAGE) }))
    .slice(-MAX_MESSAGES);
}

/**
 * What Claude is asked: help the person put their problem or idea into a good issue. `writeNow` asks for the issue
 * straight away, from whatever is known.
 */
export function reportPrompt(messages, { repo = ISSUES_REPO, version = null, writeNow = false } = {}) {
  const talk = messages.map((m) => `${m.role === 'claude' ? 'You' : 'Person'}: ${m.text}`).join('\n\n');
  return [
    `You help someone who uses Branch Space report a problem or suggest an idea to the people who make it, as an issue on Branch Space's GitHub project (${repo}).`,
    'Branch Space is an app that draws a project\'s git branches as lines flowing through space and has Claude Code build each branch. The folder you are in is Branch Space\'s own code' +
      (version ? ` (version ${String(version).slice(0, 7)})` : '') +
      '; you may look at it to understand what the person describes, but you don\'t have to, and you can\'t change anything.',
    'The person may not read code. Talk to them in plain, friendly language, keep replies short, and ask at most one or two questions at a time.',
    'To write a useful issue you usually need: for a problem, what they did, what they expected and what happened instead (and any message they saw); for an idea, what they would like and why it would help.',
    'When you know enough (or when asked to write it now), write the issue in a block exactly like this, after a short sentence saying it is ready for them to check:',
    '```issue',
    'Title: <one short line saying what it is about>',
    '',
    '<the issue in Markdown: a short summary, then the details — for a problem, steps to make it happen, what was expected and what happened; for an idea, what and why. Write it for the developers, but keep the person\'s own words where they help.>',
    '```',
    'Write only one such block in a reply. If the person asks for changes, write the whole block again with the changes. Never put names, email addresses, passwords, keys or other private details in the issue.',
    writeNow ? '\nThe person has asked you to write the issue now: reply with the block, from what you know so far (say briefly what is missing, if anything).' : '',
    '',
    'The conversation so far:',
    '',
    talk || '(nothing yet)',
    '',
    'Write your next reply to the person.',
  ].filter((l) => l !== '').join('\n');
}

/**
 * Claude's reply split into what is said to the person and the issue it wrote, if any: { reply, draft } where
 * draft is { title, body } or null.
 */
export function parseReply(text) {
  const s = String(text ?? '');
  const m = s.match(/```issue[^\n]*\n([\s\S]*?)(?:\n```|$)/);
  if (!m) return { reply: s.trim(), draft: null };
  const inner = m[1].replace(/^\s*\n/, '');
  const t = inner.match(/^\s*(?:\*\*)?title(?:\*\*)?\s*:\s*(.*)$/im);
  let title = '';
  let body = inner;
  if (t) {
    title = t[1].replace(/\*\*/g, '').trim();
    body = inner.slice(t.index + t[0].length);
  }
  const reply = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).trim();
  return { reply, draft: { title, body: body.trim() } };
}

/**
 * Reporting issues. `run(cmd, args, { cwd })` runs `gh` and `claude(options)` runs Claude read-only (both replaceable
 * in tests). `appDir` is Branch Space's own folder (Claude may look at its code), `version` the version running.
 */
export class IssueReports {
  constructor({ appDir, version = null, repo = ISSUES_REPO, run = runCommand, gh = process.env.GH_BIN || 'gh', claude = runReadOnlyClaude } = {}) {
    this.appDir = appDir;
    this.version = version;
    this.repo = repo;
    this.runCmd = run;
    this.ghBin = gh;
    this.claude = claude;
  }

  /** Where issues go and whether they can be sent from here: { repo, newIssueUrl, github: { ok, login? } | { ok: false, problem, help } }. */
  async status() {
    const found = ghProblem(await this.runCmd(this.ghBin, ['auth', 'status', '--hostname', 'github.com'], {}));
    const github = found.ok ? found : { ...found, help: forIssues(found.help) };
    return { repo: this.repo, newIssueUrl: newIssueUrl(this.repo), github };
  }

  /** GitHub's "new issue" page with this issue filled in (for when it can't be sent from here). */
  webUrl(issue) {
    return newIssueUrl(this.repo, issueText(issue, this.version));
  }

  /**
   * Claude's next reply in the conversation: { reply, draft }. `onStop` is given a function that stops Claude (when
   * the page goes away).
   */
  async chat(messages, { writeNow = false, onStop = () => {} } = {}) {
    const clean = cleanMessages(messages);
    if (!clean.length && !writeNow) throw new Error('Say what the problem or idea is first.');
    const job = this.claude({ cwd: this.appDir, prompt: reportPrompt(clean, { repo: this.repo, version: this.version, writeNow }) });
    onStop(job.stop);
    return parseReply(await job.done);
  }

  /** Sends the issue to GitHub: { url, number }. */
  async send(issue) {
    const { title, body } = issueText(issue, this.version);
    if (!title) throw new Error('The issue needs a title: one short line saying what it is about.');
    if (!String(issue?.body ?? '').trim()) throw new Error('Write a few words about the problem or idea first.');
    const r = await this.runCmd(this.ghBin, ['issue', 'create', '--repo', this.repo, '--title', title, '--body', body], {});
    if (r.code !== 0) {
      const message = r.code === 'ENOENT' ? forIssues(ghProblem(r).help) : plainGithubError(r.stderr || r.stdout);
      throw Object.assign(new Error(message), { webUrl: this.webUrl(issue) });
    }
    const found = findIssue(r.stdout) ?? findIssue(r.stderr);
    if (!found) throw new Error(`GitHub took the issue but didn't say where it is. Look for it on https://github.com/${this.repo}/issues`);
    return found;
  }
}

/** The routes under /api/report: GET status, POST chat ({ messages, writeNow }), POST send ({ title, body }). */
export function reportRouter(reports) {
  const router = express.Router();
  const wrap = (fn) => (req, res) =>
    fn(req, res).catch((err) => {
      if (!res.headersSent) res.status(400).json({ error: err.message, webUrl: err.webUrl ?? null });
    });
  router.get('/status', wrap(async (_req, res) => res.json(await reports.status())));
  router.post('/chat', wrap(async (req, res) => {
    let stop = null;
    res.on('close', () => {
      if (!res.writableEnded) stop?.();
    });
    const out = await reports.chat(req.body?.messages, { writeNow: !!req.body?.writeNow, onStop: (fn) => (stop = fn) });
    res.json(out);
  }));
  router.post('/send', wrap(async (req, res) => {
    res.json({ issue: await reports.send({ title: req.body?.title, body: req.body?.body }) });
  }));
  return router;
}
