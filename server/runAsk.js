// "Ask Claude" on a Console job's tab (see web/src/Console.jsx and web/src/askClaude.js): the person's next message in
// a chat goes with a chip naming one run ("Job 3 · run 2 · failed (exit 1)"), and Claude gets a note about that run
// with the message: the job, the run, its command and variables, the branch and commit it used, how it ended, when,
// the end of its output and where its whole output is saved. The note also says which code Claude's own folder holds,
// and warns when that isn't the code the run used, so Claude doesn't debug the wrong version.
// These are the pure parts; Chats.runAsks (chat.js) gathers what they need.

import { jobState, versionNote } from './chatJobs.js';
import { outputSoFar } from './chatRuns.js';
import { whoRan } from './consoleTabs.js';
import { blankSecrets } from './secrets.js';

/** How many runs one message may ask about. */
export const MAX_RUN_ASKS = 5;
/** How much of a run's output goes in its note: its last lines, at most this many lines and characters. */
export const ASK_LINES = 80;
export const ASK_CHARS = 8000;

/** The job ids a message asks about, as the page sent them: strings, each once, at most MAX_RUN_ASKS. */
export function cleanRunAsks(list) {
  if (!Array.isArray(list)) return [];
  const ids = list.map((x) => (typeof x === 'object' && x ? x.job : x)).filter((x) => typeof x === 'string' && x.trim() && x.length < 200).map((x) => x.trim());
  return [...new Set(ids)].slice(0, MAX_RUN_ASKS);
}

/** How a run stands, in the few words of its chip: "failed (exit 1)", "finished OK", "stopped", "running". */
export function runAskStatus(j) {
  if (!j) return 'unknown';
  if (j.status === 'queued') return 'waiting in the queue';
  if (j.status === 'running') return 'running';
  if (j.status === 'done') return 'finished OK';
  if (j.status === 'stopped') return j.exitCode != null && j.exitCode !== 0 ? `stopped (exit ${j.exitCode})` : 'stopped';
  if (j.status === 'failed') return j.exitCode == null ? "couldn't start" : `failed (exit ${j.exitCode})`;
  return String(j.status ?? 'unknown');
}

/**
 * A run's chip, as the chat shows it and Claude is told it: the job's name, or "Job 3" without one, the run's number
 * in the job and how it stands ("Job 3 · run 2 · failed (exit 1)", "train · run 1 · finished OK").
 */
export function runAskLabel({ j, tab = null, runN = null }) {
  const job = tab?.name || (tab?.n ? `Job ${tab.n}` : j?.name || 'A job');
  return `${job} · run ${runN ?? 1} · ${runAskStatus(j)}`;
}

/** A moment as a date and time for Claude ("2026-12-22 14:05:03", local time). */
export function stamp(t) {
  if (!t) return null;
  const d = new Date(t);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** The variables in a run's `ranWith` from `from` ('job': set for it only; 'project'), in words; never a secret's value. */
function varsFrom(ran, from) {
  const list = (ran?.vars ?? []).filter((v) => (from === 'job' ? v.from === 'job' : v.from !== 'job'));
  return list.map((v) => (v.secret ? `${v.name} (secret, value not shown)` : `${v.name}=${String(v.value ?? '').slice(0, 200)}`)).join(', ');
}

/**
 * What Claude's folder holds this turn, in words (`reads`: { branch, sha, project: it is the project's own folder,
 * building: it is the builder's folder of work still going on }).
 */
function readsWords(reads) {
  if (!reads) return 'the files of this chat\'s branch';
  if (reads.building) return `the builder's folder on branch \`${reads.branch}\`, with its work so far (committed or not)`;
  const at = reads.sha ? ` at commit ${reads.sha.slice(0, 7)}` : '';
  const on = reads.branch ? `branch \`${reads.branch}\`${at}` : reads.sha ? `commit ${reads.sha.slice(0, 7)} (no branch checked out)` : 'an unknown version';
  return reads.project
    ? `the project's own folder, which has ${on} checked out (and may hold changes not committed yet)`
    : `a copy of ${on}`;
}

/**
 * Whether the code Claude reads (`reads`, see readsWords) is the code run `j` used, for its note: { same, words }.
 * Different commits (or branches) are said loudly, with how to read the run's own version with git.
 */
export function codeMatch(j, reads) {
  const here = `The files you read in your current folder are ${readsWords(reads)}.`;
  const sha = j?.sha ?? null;
  if (!sha) return { same: false, words: `${here} The run doesn't say which commit it used, so it may have used other code than the files you read.` };
  const short = sha.slice(0, 7);
  const git = `Read the run's own version with git instead of the files in your folder, for example \`git show ${short}:<path>\` for a file as the run had it, or \`git diff ${short} HEAD -- <path>\` for what changed since.`;
  if (!reads || reads.building || !reads.sha) {
    return { same: false, words: `${here} They may not be the code this run used (commit ${short}${j.dirty ? ' plus changes not committed yet' : ''}). ${git}` };
  }
  const sameCommit = reads.sha === sha || reads.sha.startsWith(sha) || sha.startsWith(reads.sha);
  const sameBranch = !j.branch || !reads.branch || reads.branch === j.branch;
  if (!sameCommit) {
    return {
      same: false,
      words: `${here} CAREFUL: that is NOT the code this run used: it ran on branch \`${j.branch ?? '?'}\` at commit ${short}${j.dirty ? ' plus changes not committed yet' : ''}, so do not debug it from the files in your folder alone. ${git}`,
    };
  }
  const branchWords = sameBranch ? '' : ` It ran on branch \`${j.branch}\`, not \`${reads.branch}\`, but both were at the same commit, so the committed code is the same.`;
  const dirty = j.dirty ? ' But the run\'s folder also had changes not committed yet, which git doesn\'t have, so some files it used may differ from yours.' : '';
  return { same: !branchWords && !dirty, words: `${here} That is the same commit the run used (${short}).${branchWords}${dirty}` };
}

/**
 * The note Claude gets for one run the person asked about with this message (`label`: its chip; `j`: the job, as
 * ChatJobs.view gives it, with `fromChat`, see runChatWhere; `tab`: its Console tab; `runN`: its number in the tab,
 * of `runs`; `text`: the end of its output as plain text; `file`: where its whole output is saved; `reads`: what
 * Claude's folder holds, see codeMatch). Secrets are blanked in the command and output.
 */
export function runAskNote({ label, j, tab = null, runN = 1, runs = 1, text = '', file = null, reads = null, now = Date.now() }) {
  const job = `Job ${tab?.n ?? '?'}${tab?.name ? ` (named "${tab.name}")` : ''}`;
  const lines = [`- Job: ${job}, run ${runN} of ${runs}${runN === runs ? ' (its latest)' : ''}.`];
  lines.push(`- Command: \`${blankSecrets(j.command ?? '')}\``);
  const own = varsFrom(j.ranWith, 'job');
  const project = varsFrom(j.ranWith, 'project');
  lines.push(`- Environment variables set for this job only: ${own || 'none'}.${project ? ` It also got the project's variables: ${project}.` : ''}${j.ranWith?.env ? ` It ran in ${j.ranWith.env}.` : ''}`);
  const version = versionNote(j, j.head);
  lines.push(`- Code it used: ${version || 'not known'}${j.sha ? ` (full commit ${j.sha})` : ''}.`);
  lines.push(`- Status: ${jobState(j, now)}.`);
  const started = stamp(j.startedAt);
  const ended = stamp(j.endedAt);
  lines.push(`- Started: ${started ?? 'not started'}${ended ? `; ended: ${ended}` : j.status === 'running' ? '; still running' : ''}.`);
  const who = whoRan(j);
  if (who) lines.push(`- Who started it: ${who}.`);
  const so = outputSoFar(text, { lines: ASK_LINES, chars: ASK_CHARS });
  lines.push(file ? `- Its whole saved output (${so.total} ${so.total === 1 ? 'line' : 'lines'}) is in ${file}: read it with the Read tool when the end below isn't enough.` : '- Its whole output is not saved any more.');
  const out = so.text
    ? `${so.cut ? `The last ${so.shown} ${so.shown === 1 ? 'line' : 'lines'} of its output` : 'Its output'}${j.status === 'running' ? ' so far' : ''}:\n\`\`\`\n${blankSecrets(so.text).replace(/```/g, "'''")}\n\`\`\``
    : j.status === 'running' ? 'It has printed nothing yet.' : 'It printed nothing.';
  const code = codeMatch(j, reads);
  return [
    `(The person asked this message about a run in the Console, shown as "${label}" on their message:`,
    lines.join('\n'),
    `- Which code: ${code.words}`,
    `${out})`,
  ].join('\n');
}

/** What Claude is told, in its standing instructions, about the notes runAskNote writes. */
export const RUN_ASK_RULE = [
  'The person can also ask you about one run of a Console job with "Ask Claude" on its tab: their message then shows a',
  'chip naming the run ("Job 3 · run 2 · failed (exit 1)"), and you get a note about that run with the message, starting',
  '"(The person asked this message about a run in the Console": its job and run number, command, environment variables,',
  'the branch and commit it used, how it ended and when, the end of its output and the file with its whole output. Their',
  'question is about that run: answer it from the note, read the whole output when the end isn\'t enough, and mind the',
  'note\'s "Which code" line: when the files in your folder aren\'t the code the run used, read the run\'s version with',
  'git (git show <commit>:<path>) rather than guessing from the files you have.',
].join(' ');
