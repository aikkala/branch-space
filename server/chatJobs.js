import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PtySession, keepEnd, plainText, ptyEnv, ptySize, ptyUnavailable } from './pty.js';
import { blankSecrets } from './secrets.js';
import { RUNNING_CHARS, RUNNING_LINES, outputSoFar, startCommand } from './chatRuns.js';
import { asType, consoleTypeOf, findMadeFiles, findOutsidePictures, withRemoved } from './consoles.js';
import { readSkipFolders, skipRule } from './skipFolders.js';
import { JobFiles, overlaps } from './jobFiles.js';
import { cleanSlot, spotWords } from './runQueue.js';
import { NO_SCREEN_WARNING, withScreen } from './desktopEnv.js';
import { ranChoice, usedNote, withoutDep } from './runDeps.js';
import { ownVarsWords, publicVars } from './projectVars.js';
import { prepareTerminal, readHistory } from './terminal.js';

// Jobs: each command the person approves in a chat runs as a job of its own, shown as a card in the chat (the command,
// its live output, whether it still runs and how it ended), unless it was moved to the shared Console (or started
// there: see consoleTabs.js), where it is a tab. Each job remembers the exact version of the code it ran on: its
// branch, the commit its folder was at and whether that folder had changes not yet committed when it started. A job runs in a pseudo-terminal of its own behind the
// scenes (see pty.js), so progress bars, colours and programs that ask questions (sudo's password, "continue? y/n")
// work as in a terminal; the person never sees a shell, only the job's output, and can type to a running job through
// its card, which offers an answer box when the job seems to wait for one (see seemsWaiting). Nothing they type is ever
// saved or given to Claude: it goes to the job only, and the terminal's echo of it (a password's every copy, for a few
// seconds) is taken out of what the job prints back (see scrubStream).
//
// Each job's full output is saved with it (in the project's data folder, `chat-jobs/<id>.log`, as the terminal showed
// it), with its command, branch, folder, start and end time and exit code (`chat-jobs.json`). Claude is told each of
// the chat's jobs with every message the person sends (see jobsNote), and may read a job's whole output from a plain
// text copy (`chat-jobs/text/<id>.txt`, obvious secrets blanked) when asked, for example to compare two runs. Claude
// hears of them with the person's next message, or, when a command approved in the chat finished quickly, in a reply
// Branch Space has it give by itself (see Chats.replyByItself); `told` says it has heard how a job ended.
//
// The files each run makes in its folder are noted with it (see jobFiles.js), for when the person removes its Console tab
// for good and wants them deleted too. Forgetting a job never touches them.
//
// Where the computer has no pseudo-terminals (Windows, or no Python 3; see ptyUnavailable), a job runs with plain pipes
// instead: its output still shows live and it can still be typed to, but programs see no terminal.

/** A job's pseudo-terminal: wide enough for most progress bars, and the height programs are told. */
export const JOB_COLS = 100;
export const JOB_ROWS = 30;
/** How much of a job's latest output the page gets when it shows the card (the rest is in its saved output). */
export const SCREEN_KEEP = 256 * 1024;
/** The most of one job's output that is saved (its end is still shown live beyond that). */
export const MAX_LOG = 50 * 1024 * 1024;
/** The most typed (or pasted) to a running job at once. */
export const MAX_INPUT = 10_000;
/** Finished jobs kept, and for how long. */
export const MAX_KEPT = 200;
export const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** How often new output goes to the page at most, and how long what the person typed is looked for in what a job prints back. */
export const FLUSH_MS = 80;
export const HIDE_MS = 5000;
/** How long after a key of a password typed in a Terminal view what the job prints is dropped at most (see ChatJobs.keys). */
export const HUSH_MS = 60_000;
/**
 * How often a running job is looked at to tell whether it waits for an answer, and how long it must be quiet first: when
 * the computer says it reads from its terminal, and when that is guessed from an unfinished last line.
 */
export const WATCH_MS = 500;
export const READ_QUIET_MS = 300;
export const GUESS_QUIET_MS = 1500;
/**
 * How long a job must keep waiting for an answer before the person is told (Settings → Notifications), so a quick
 * question they answer at once, or a pause mistaken for one, sends nothing.
 */
export const TELL_WAIT_MS = 15_000;
/** The last line of a job's output when it asks for a password (sudo, ssh, su): its card then hides what is typed. */
export const ASKS_PASSWORD = /(\[sudo\][^\n]*|[Pp]assword[^\n]{0,60}|[Pp]assphrase[^\n]{0,60}):\s*$/;
/** How many of a chat's latest jobs Claude is told about in full with each message (older ones get a line each). */
export const NOTE_JOBS = 12;
export const NOTE_OLDER = 20;
/** The end of a job's output Claude is shown: a job that ended since Claude last heard, and one it heard about already. */
export const FRESH_LINES = 150;
export const FRESH_CHARS = 12_000;
export const SEEN_LINES = 15;
export const SEEN_CHARS = 1500;

/**
 * What a job keeps about the other projects it ran with (see runDeps.js): only when there are any. (`eco`: how each
 * was found, Python, Node, Go or Cargo; `setups`: the folders pointing the job at a chosen branch's copy, kept while it
 * runs, see runDepAdapters.js.)
 */
function depFields(deps, depWarning, paths = null) {
  return {
    // (`paths`: relative path dependencies pointed elsewhere for it, see pathDeps.js; `setups` kept while it runs.)
    paths: paths?.fixes?.length ? { fixes: paths.fixes.map(({ rel, kind, name, spec, target, via }) => ({ rel, kind, name, spec, target, via: via ?? null })), setups: paths.setups ?? [] } : undefined,
    ...(deps?.length ? { deps: deps.map(({ path: p, name, use, chosen, sha, on, unsaved, copy, eco, setups }) => ({ path: p, name, use: use ?? null, chosen: chosen ?? null, sha: sha ?? null, ...(eco?.length ? { eco } : {}), ...(use ? { copy: copy ?? null, ...(setups?.length ? { setups } : {}) } : { on: on ?? null, unsaved: unsaved ?? 0 }) })) } : {}),
    ...(depWarning ? { depWarning } : {}),
  };
}

/**
 * Job `j` started with `deps` (what it runs with, from RunDeps.prepare): its `depChoice` becomes the choice it really
 * runs with (see ranChoice), whether made for it only or saved for its branch, so running it again keeps it.
 */
function noteRanChoice(j, deps) {
  if (!Array.isArray(deps)) return;
  const choice = ranChoice(deps);
  if (choice) j.depChoice = choice;
  else delete j.depChoice;
}

const newId = () => `j-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
// What is kept of a job in chat-jobs.json (the rest lives only while it runs).
// (`sha`, `dirty`: the version it ran on; `tab`: its Console tab, if any; `source`: who started it, 'chat' (a command
// approved in a chat, or one set up there to run later: `laterId`) or 'person' (typed or re-run in the Console).)
// (`queue`: it came through the project's queue, see runQueue.js; `queuedAt`: when it was added there (or to the slot it
// was last moved to); `slot`: the slot of the queue it waits or ran in (1 when missing). A job waiting
// there has status 'queued' and hasn't started: no folder, version or start time yet.)
// (`recorded`: it ran since the files a run makes are noted, see jobFiles.js; older jobs don't have it.)
// (`codeWarning`: run in a branch's copy, Python may still load the project's package from the project folder, see
// ownImports.js, or the command or its variables name the project folder or another branch's copy by an absolute path,
// see mainPaths.js; its card and Claude are told, both when both apply.)
// (`deps`: the other projects it ran with, which branch and commit of each, see runDeps.js; `depWarning`: when Python
// may not have loaded a chosen branch of one; `depChoice`: before it starts, the choice made for this command only,
// used when it does; once started, the choice it really ran with (see ranChoice in runDeps.js: also one saved for its
// branch), which running it again keeps.)
// (`jobVars`: the environment variables the person set for this job only, see projectVars.js, used again when it runs
// again; `ranWith`: what it ran with, its project environment and the names of its variables, without secret values.)
// (`terminal`: it is a terminal, the person's own shell ('bash', 'zsh' or 'sh') typed to directly, see terminal.js; its
// command is that shell's name.)
const SAVED = ['id', 'terminal', 'chat', 'branch', 'runId', 'laterId', 'name', 'command', 'folder', 'where', 'mismatch', 'codeWarning', 'screenWarning', 'deps', 'depWarning', 'paths', 'depChoice', 'type', 'sha', 'dirty', 'tab', 'source', 'queue', 'queuedAt', 'slot', 'jobVars', 'ranWith',
  'status', 'startedAt', 'endedAt', 'exitCode', 'error', 'note', 'size', 'truncated', 'pictures', 'otherFiles', 'otherFilesMore', 'madeFilesStopped', 'madeIn', 'outsidePictures', 'outsideMore', 'pty', 'told', 'passwordAsks', 'waitAsks', 'dropping', 'aside', 'recorded'];

/**
 * Take what the person typed (`secrets`, still looked for) out of a job's output as it comes: `held` is what was held
 * back from before, `chunk` the new output. A secret is a string or { text, all }: with `all` (a password, or anything
 * long) every copy of it goes; otherwise only the terminal's echo of it (the first copy followed by a line end), so a
 * short answer such as "y" doesn't take every y out of the output; with `mask`, what each copy is replaced by (a secret
 * value of the project's settings shows as dots). Returns { out: what may be shown and saved, held: an
 * end that may be the start of a secret, held back until more comes (or shown as it is a moment later), used: the
 * indexes of the echo-only secrets that were found (each is taken out once) }.
 */
export function scrubStream(held, chunk, secrets = []) {
  let text = `${held ?? ''}${chunk ?? ''}`;
  const list = secrets.map((s, i) => (typeof s === 'string' ? { text: s, all: true, i } : { ...s, i })).filter((s) => typeof s.text === 'string' && s.text);
  const used = [];
  if (!list.length) return { out: text, held: '', used };
  for (const s of list) {
    if (s.all) {
      text = text.split(s.text).join(s.mask ?? '');
      continue;
    }
    let from = 0;
    for (;;) {
      const at = text.indexOf(s.text, from);
      if (at < 0) break;
      const next = text[at + s.text.length];
      if (next === '\r' || next === '\n') {
        text = text.slice(0, at) + text.slice(at + s.text.length);
        used.push(s.i);
        break;
      }
      from = at + 1;
    }
  }
  let keep = 0;
  for (const s of list) {
    if (!s.all && used.includes(s.i)) continue;
    // (An echo is only known once its line end comes, so all of it may be held back; a password up to its last character.)
    for (let n = Math.min(s.all ? s.text.length - 1 : s.text.length, text.length); n > keep; n--) {
      if (text.endsWith(s.text.slice(0, n))) {
        keep = n;
        break;
      }
    }
  }
  return { out: text.slice(0, text.length - keep), held: text.slice(text.length - keep), used };
}

/** From how long the person's typing is taken out wherever it shows up in a job's output (shorter: only its echo). */
export const SCRUB_ALL_FROM = 8;

/**
 * The question a job seems to ask: the last line of its output that has something on it, as plain text (`raw`: the end
 * of its output as the terminal showed it).
 */
export function lastLine(raw) {
  const lines = plainText(String(raw ?? '').slice(-2000)).split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines.at(-1) ?? '').slice(0, 200);
}

/**
 * Whether a job seems to wait for something to be typed: `reads` is what the computer says (see readsTerminal: true,
 * false, or null when it can't tell); `quietMs` how long nothing has come from it (nor been typed to it); `midLine`
 * whether its output ended partway through a line. Where the computer can tell, that decides (after a short quiet, so a
 * quick read doesn't flash the answer box); otherwise a line left unfinished with nothing more for a while counts.
 */
export function seemsWaiting({ reads = null, quietMs = 0, midLine = false } = {}) {
  if (reads === true) return quietMs >= READ_QUIET_MS;
  if (reads === false) return false;
  return midLine && quietMs >= GUESS_QUIET_MS;
}

/**
 * Keys pressed in a job's Terminal view, followed as a line being typed: `line` is what was typed on the line so far,
 * `keys` what came now (as a terminal sends them: Enter as a carriage return, Backspace as DEL, arrows and the like as
 * escape sequences, which are left out). Returns { line: the line now, done: the lines Enter finished }. Used only to
 * hide a password typed there from what the job prints back (see ChatJobs.keys); nothing of it is kept.
 */
export function typedLines(line = '', keys = '') {
  let now = String(line ?? '');
  const done = [];
  const text = String(keys ?? '').replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|[^[O])/g, '');
  for (const ch of text) {
    if (ch === '\r' || ch === '\n') {
      done.push(now);
      now = '';
    } else if (ch === '\x7f' || ch === '\b') now = Array.from(now).slice(0, -1).join('');
    else if (ch === '\x15' || ch === '\x03') now = ''; // (Ctrl+U clears the line, Ctrl+C gives it up)
    else if (ch >= ' ') now += ch;
  }
  return { line: now.slice(-MAX_INPUT), done };
}

/** How many Terminal views of one job are followed at most (the latest win). */
export const MAX_VIEWERS = 20;
/**
 * How long a Terminal view counts as open without being heard from (an open one says so every 20 seconds, see
 * JobTerminal.jsx), so one whose page went away without saying so doesn't keep the job's terminal at its size.
 */
export const VIEWER_MS = 60_000;

/**
 * The size a job's terminal should have (see ChatJobs.terminalSize): that of the Terminal view that set its size last,
 * of those still open (`viewers`: viewer -> { cols, rows, n }, `n` counting up), or the usual JOB_COLS × JOB_ROWS
 * when none is open, so the Log view reads as before.
 */
export function viewSize(viewers) {
  let best = null;
  for (const v of viewers?.values?.() ?? []) if (!best || v.n > best.n) best = v;
  return best ? { cols: best.cols, rows: best.rows } : { cols: JOB_COLS, rows: JOB_ROWS };
}

/** The shell a job's command runs through (bash where there is one, as the chat's commands always did). */
export function jobShell() {
  return fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
}

/**
 * The settings a job runs with: `env` as a real, colourful terminal's (see ptyEnv: without Branch Space's own), with
 * Python printing its output at once.
 */
export function jobEnv(env = process.env) {
  return { ...ptyEnv(env), PYTHONUNBUFFERED: '1' };
}

/** How long something took, in words for Claude ("3 min"). */
const took = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};

/** A time of day for Claude ("14:05"). */
const clock = (t) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** How a job stands, in words for Claude. */
export function jobState(j, now = Date.now()) {
  if (j.status === 'queued') return `WAITING IN THE QUEUE${j.place ? ` (${spotWords({ slot: j.slot ?? 1, place: j.place }, j.slots ?? 1)})` : ''}, not started yet${j.paused ? ' (the queue is paused, so it waits until the person resumes it)' : ''}`;
  if (j.queuedAt && !j.startedAt && j.status === 'stopped') return `was taken out of the queue before it started${j.note ? ` (${j.note})` : ''}`;
  const time = took((j.endedAt ?? now) - (j.startedAt ?? now));
  if (j.status === 'running') {
    return `STILL RUNNING (for ${time})${j.stopping ? ', the person asked it to stop and it is finishing up' : ''}${j.password ? ', waiting for the person to type the password it asked for' : j.waiting ? ', and seems to be waiting for the person to type an answer' : ''}`;
  }
  if (j.status === 'done') return `finished OK (exit code 0) after ${time}`;
  if (j.status === 'stopped') return `was stopped after ${time}${j.note ? ` (${j.note})` : ' by the person'}${j.exitCode != null ? `, exit code ${j.exitCode}` : ''}`;
  if (j.exitCode == null) return `could not be started${j.error ? `: ${j.error}` : ''}`;
  return `FAILED with exit code ${j.exitCode} after ${time}`;
}

/**
 * The version of the code job `j` ran on, in words for Claude: "on branch `x` at commit abc1234 plus changes not
 * committed yet", and whether that is still the branch's latest (`head`: the branch's commit now; left out when not
 * known). '' when the job doesn't say.
 */
export function versionNote(j, head = undefined) {
  if (!j?.branch) return '';
  if (!j.sha) return `on branch \`${j.branch}\``;
  const now = head === undefined ? '' : head === j.sha ? ', still the branch\'s latest' : head ? `; the branch is at ${head.slice(0, 7)} now` : '';
  return `on branch \`${j.branch}\` at commit ${j.sha.slice(0, 7)}${j.dirty ? ' plus changes not committed yet' : ''}${now}`;
}

/**
 * What Claude is told about how a job came to run, after its command: the person changed it from what Claude suggested
 * (`suggested`), it ran without asking (`auto`: always allowed), or in a folder on another branch (`mismatch`), or Python
 * may have loaded the project folder's code instead of the branch's, or the command or its variables named the project
 * folder or another branch's copy by an absolute path (`codeWarning`, see ownImports.js and mainPaths.js).
 */
function jobAside(j) {
  const parts = [];
  if (j.suggested && j.suggested !== j.command) parts.push(`the person changed it from your \`${blankSecrets(j.suggested)}\``);
  if (j.auto) parts.push('always allowed, so it ran without asking');
  // (Left unapproved when the person wrote a new message, so you heard it was skipped; then they ran it after all.)
  if (j.afterAll) parts.push('the person ran it after all: it was left unapproved when they wrote a new message, so you may have been told it was skipped');
  if (j.mismatch) parts.push(`it ran in a folder on ${j.mismatch.folderBranch ? `branch \`${j.mismatch.folderBranch}\`` : `commit ${String(j.mismatch.sha ?? '').slice(0, 7)} (on no branch)`}, not on this chat's branch`);
  if (j.codeWarning) parts.push(`careful, it may have used other code than this branch's (the project folder's, say): ${j.codeWarning}`);
  if (j.deps?.length) parts.push(`it ran ${usedNote(j.deps)}`);
  if (j.depWarning) parts.push(`careful: ${j.depWarning}`);
  if (j.paths?.fixes?.length) parts.push(`its relative path dependencies were pointed where they lead from the project folder (${j.paths.fixes.map((f) => `${f.spec} in ${f.rel} → ${f.via ? `${f.via.name}'s branch ${f.via.use}` : f.target}`).join('; ')})`);
  // (Its own environment variables, set for it only: names, and values only of those that aren't secret.)
  const own = ownVarsWords(j.ranWith);
  if (own) parts.push(`with environment variables set for it only: ${own}`);
  return parts.length ? ` (${parts.join('; ')})` : '';
}

/**
 * What Claude is told with a message about the chat's jobs (`jobs`, oldest first, each { command, name, status,
 * exitCode, error, note, startedAt, endedAt, stopping, password, text: its output as plain text, file: where its full
 * output is, fresh: it ended since Claude last heard; and suggested, auto, mismatch, see jobAside }): each one's command, how it stands and the end of its output
 * (more of it for one running or just ended), with obvious secrets blanked. '' when the chat has no jobs.
 */
export function jobsNote(jobs = [], now = Date.now()) {
  if (!jobs.length) return '';
  const older = jobs.slice(0, -NOTE_JOBS);
  const latest = jobs.slice(-NOTE_JOBS);
  const each = latest.map((j, i) => {
    const n = j.n ?? older.length + i + 1;
    const limits = j.status === 'running' ? { lines: RUNNING_LINES, chars: RUNNING_CHARS } : j.fresh ? { lines: FRESH_LINES, chars: FRESH_CHARS } : { lines: SEEN_LINES, chars: SEEN_CHARS };
    const so = outputSoFar(j.text, limits);
    const name = j.name ? ` (named "${j.name}")` : '';
    const version = versionNote(j, j.head);
    if (j.status === 'queued') return `Command ${n}${name}: \`${blankSecrets(j.command)}\`${jobAside(j)}, added to the queue ${clock(j.queuedAt ?? now)}: ${jobState(j, now)}.`;
    const queued = j.queue ? ', from the queue' : '';
    const head = `Command ${n}${name}: \`${blankSecrets(j.command)}\`${jobAside(j)}${version ? ` (${version})` : ''}, started ${clock(j.startedAt ?? now)}${queued}: ${jobState(j, now)}.${j.fresh ? ' (This is new to you.)' : ''}`;
    const file = j.file ? ` Its full output (${so.total} ${so.total === 1 ? 'line' : 'lines'}) is in ${j.file}.` : '';
    if (!so.text) return `${head}${file} ${j.status === 'running' ? 'It has printed nothing yet.' : 'It printed nothing.'}`;
    const which = so.cut ? `The last ${so.shown} ${so.shown === 1 ? 'line' : 'lines'} of its output${j.status === 'running' ? ' so far' : ''}:` : `Its output${j.status === 'running' ? ' so far' : ''}:`;
    return `${head}${file}\n${which}\n\`\`\`\n${blankSecrets(so.text).replace(/```/g, "'''")}\n\`\`\``;
  });
  const earlier = older.slice(-NOTE_OLDER).map((j) => `\`${blankSecrets(j.command)}\` (${clock(j.startedAt ?? j.queuedAt ?? now)}): ${jobState(j, now)}${j.file ? `; full output in ${j.file}` : ''}`);
  return [
    '(The commands of this chat: each command the person approved runs on its own card in the chat, with its live',
    'output. This is how each stands at the moment of this message, oldest first; you are not told when one changes, only with',
    'the person\'s next message (or, when one the person approved finishes within a minute, in a reply you are asked for by',
    'itself). A running one may still print more, so judge from its output so far whether it looks healthy',
    '(errors, warnings, numbers going wrong, no progress) when asked. The person can type to a running command from its card;',
    'nothing they type is ever shown to you or kept in its output (not even the terminal\'s echo of it), so an answer they gave',
    'shows only in what the command did next. Each command\'s whole output is saved in the file named: read it with the',
    'Read tool when you need more than the end shown here, for example to compare two runs. Do not ask to run a command again',
    `while it still runs.\n\n${older.length ? `Earlier commands: ${earlier.join('; ')}${older.length > NOTE_OLDER ? '; and older ones' : ''}.\n\n` : ''}${each.join('\n\n')})\n`,
  ].join(' ');
}

/**
 * What a job made in `folder` since `since` (see findMadeFiles), as kept on the job: its pictures and pages, and the
 * other files ("Other files" on its card and Console tab) with how many more there were than listed, and
 * `madeFilesStopped` when the folder was too big to look through whole (null otherwise). `skip`: the project's rule for
 * folders not looked in (see skipFolders.js).
 */
function madeFields(folder, since, skip) {
  const { pictures, others, othersMore, stopped } = findMadeFiles(folder, since, { skip });
  return { pictures, otherFiles: others, otherFilesMore: othersMore, madeFilesStopped: stopped };
}

/**
 * Where the files a job made were looked for, as the page says it: { project: true, folder } when the job ran in the
 * project's own folder (`projectFolder`), otherwise { branch, folder } for the branch's copy. Null without a folder.
 */
export function madeInOf(j, projectFolder) {
  if (!j.folder) return null;
  const here = projectFolder && path.resolve(j.folder) === path.resolve(projectFolder);
  return here || !j.branch ? { project: true, folder: j.folder } : { branch: j.branch, folder: j.folder };
}

// How much of a job's output is read for the paths it names (pictures it saved outside its folder).
const OUTSIDE_TEXT = 1024 * 1024;

/**
 * The pictures a job saved outside its folder since `since` (see findOutsidePictures), as kept on the job: those its
 * command or `output` names, or that sit in folders they name, and those in the project's main folder `projectFolder`.
 */
function outsideFields(j, output, projectFolder, since, skip) {
  if (!j.folder) return { outsidePictures: [], outsideMore: 0 };
  const { pictures, more } = findOutsidePictures({ folder: j.folder, projectFolder, texts: [j.command, output], since, skip });
  return { outsidePictures: pictures, outsideMore: more };
}

/**
 * The jobs of one project: each a command approved in a chat, run in a pseudo-terminal of its own.
 *
 * Emits 'job' with a job's view whenever it changes (it was queued, started, asks for a password, is stopping, ended), 'queued' when it was put in the queue, 'output'
 * with { id, at, data } as it prints (`at`: how much it had printed before, so the page can tell it missed some),
 * 'started' and 'ended' with its view, 'password' when it asks for a password, and 'waiting' when it has seemed to
 * wait for an answer for TELL_WAIT_MS (once each time it starts waiting; not while it asks for a password).
 *
 * Options: `now` (for tests), `tellWaitMs` (how long before 'waiting', for tests), `pty`: makes a job's pseudo-terminal as PtySession does (for tests), or false for plain
 * pipes even where pseudo-terminals work; `files`: the options of JobFiles (`claudeIn(folder)`: whether Claude is at work
 * in that folder; the rest for tests); `projectFolder`: the project's main folder, where a job's pictures are also looked
 * for when it ran in a branch's copy (see findOutsidePictures); `skipFolders()`: the project's setting of folders not looked
 * in for the files a job made (by default read from `dataDir`, see skipFolders.js).
 */
export class ChatJobs extends EventEmitter {
  constructor(dataDir, { now = () => Date.now(), pty = null, tellWaitMs = TELL_WAIT_MS, files = {}, screen = withScreen, projectFolder = null, skipFolders = () => readSkipFolders(dataDir) } = {}) {
    super();
    this.projectFolder = projectFolder;
    this.skipFolders = skipFolders;
    this.screen = screen; // (finds the screen a desktop command opens its window on; see desktopEnv.js withScreen)
    this.now = now;
    this.tellWaitMs = tellWaitMs;
    this.dir = dataDir ? path.join(dataDir, 'chat-jobs') : null;
    this.textDir = this.dir ? path.join(this.dir, 'text') : null;
    this.file = dataDir ? path.join(dataDir, 'chat-jobs.json') : null;
    this.makePty = pty === false ? null : pty ?? ((opts) => new PtySession(opts));
    this.ptyOk = pty === false ? false : pty ? true : undefined; // (looked at once, when first needed)
    this.items = new Map(); // id -> job
    // id -> a finished job set aside with its removed branch's chat, until the removal is undone (see setAside). Saved, so
    // that the next start, when no undo is possible any more, drops them for good.
    this.aside = new Map();
    this.files = new JobFiles(this.dir, files); // what each run made (see jobFiles.js)
    // Finished jobs kept however old they are (those in the Console's open tabs, see ConsoleTabs).
    this.keeps = () => false;
    // id -> what only a running job has: { handle, pending, held, secrets, buffer, timer, heldTimer, fd, logBytes,
    // watch: the timer that looks whether it waits for an answer, lastAt: when it last printed or was typed to,
    // viewers: its open Terminal views and their sizes (see terminalSize), typing, hush: until when a password is being typed in one (see keys) }
    this.live = new Map();
    this.load();
  }

  load() {
    if (!this.file) return;
    let saved = [];
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return;
    }
    // (Set aside with a removed branch, or still ending to be: that removal can't be undone any more since the app
    // started again, so they go for good.)
    const aside = (Array.isArray(saved?.aside) ? saved.aside : []).filter((j) => j?.id);
    for (const j of Array.isArray(saved?.jobs) ? saved.jobs : []) {
      if (!j?.id || typeof j.command !== 'string') continue;
      if (j.aside) {
        aside.push(j);
        continue;
      }
      // (A job that ran when the app stopped was stopped with it; one waiting in the queue keeps waiting.)
      this.items.set(j.id, j.status === 'running' ? { ...j, status: 'stopped', note: 'the app stopped while it ran', endedAt: j.endedAt ?? this.now() } : j);
    }
    for (const j of aside) if (!this.items.has(j.id)) this.dropFiles(j.id);
    if (aside.length) this.save();
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const saved = (list) => list.map((j) => Object.fromEntries(SAVED.filter((k) => j[k] !== undefined).map((k) => [k, j[k]])));
      const jobs = saved([...this.items.values()]);
      const aside = saved([...this.aside.values()]);
      fs.writeFileSync(this.file, JSON.stringify(aside.length ? { jobs, aside } : { jobs }, null, 1));
    } catch {
      /* kept in memory; saved next time */
    }
  }

  /**
   * A job as the page and the chat see it (secret values of its own variables left out, see publicVars), with the files
   * it made that are gone since marked `removed` (see withRemoved).
   */
  view(j) {
    if (!j) return null;
    const out = Object.fromEntries(SAVED.filter((k) => j[k] !== undefined).map((k) => [k, j[k]]));
    if (out.jobVars) out.jobVars = publicVars(out.jobVars);
    if (out.pictures?.length || out.otherFiles?.length || out.outsidePictures?.length) Object.assign(out, withRemoved(out));
    return {
      ...out, stopping: !!j.stopping, password: j.password ? { prompt: j.password.prompt } : null,
      waiting: j.waiting && j.status === 'running' ? { question: j.waiting.question } : null, logFile: this.logFile(j.id),
    };
  }

  get(id) {
    return this.view(this.items.get(id));
  }

  /** Every job, newest first. */
  list() {
    return [...this.items.values()].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)).map((j) => this.view(j));
  }

  /** The jobs of chat `chatId` (its id), oldest first: those still shown as cards there, not moved to the Console. */
  forChat(chatId) {
    if (!chatId) return [];
    return [...this.items.values()].filter((j) => j.chat?.id === chatId && !j.tab).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)).map((j) => this.view(j));
  }

  byRun(runId) {
    if (!runId) return null;
    return this.view([...this.items.values()].find((j) => j.runId === runId));
  }

  /** The job of the command set up to run later `laterId`. */
  byLater(laterId) {
    if (!laterId) return null;
    return this.view([...this.items.values()].find((j) => j.laterId === laterId));
  }

  /** Job `id` now belongs to Console tab `tab` (it was moved there from its chat's card). */
  setTab(id, tab) {
    const j = this.mustGet(id);
    j.tab = tab;
    this.save();
    this.emit('job', this.view(j));
    return this.view(j);
  }

  mustGet(id) {
    const j = this.items.get(id);
    if (!j) throw new Error('That job isn\'t there any more');
    return j;
  }

  logFile(id) {
    return this.dir ? path.join(this.dir, `${id}.log`) : null;
  }

  textFile(id) {
    return this.textDir ? path.join(this.textDir, `${id}.txt`) : null;
  }

  /**
   * How many jobs run right now. Terminals don't count: one open for a while is no work going on, and so doesn't hold
   * up an update of the app (which ends it; see restartWaitsFor in update.js).
   */
  get runningCount() {
    let n = 0;
    for (const j of this.items.values()) if (j.status === 'running' && !j.terminal) n++;
    return n;
  }

  /** The jobs running for `branch`. */
  runningFor(branch) {
    return [...this.items.values()].filter((j) => j.status === 'running' && j.branch === branch).map((j) => this.view(j));
  }

  /** Whether a job runs in `folder` right now. */
  runningIn(folder) {
    return this.runningJobsIn(folder).length > 0;
  }

  /** The jobs running in `folder` right now (chat commands, Console tabs, queued ones that have started). */
  runningJobsIn(folder) {
    if (!folder) return [];
    const want = path.resolve(folder);
    return [...this.items.values()].filter((j) => j.status === 'running' && j.folder && path.resolve(j.folder) === want).map((j) => this.view(j));
  }

  /**
   * How many jobs of chat `chatId` still run or wait in the queue (not counting those moved to the Console: they no
   * longer belong to it).
   */
  chatBusy(chatId) {
    let n = 0;
    for (const j of this.items.values()) if ((j.status === 'running' || j.status === 'queued') && chatId && j.chat?.id === chatId && !j.tab) n++;
    return n;
  }

  /** Whether jobs run in pseudo-terminals here (see ptyUnavailable). */
  usesPty() {
    if (this.ptyOk === undefined) this.ptyOk = !ptyUnavailable();
    return this.ptyOk;
  }

  /**
   * Start `command` as a job in `folder`, with `env`. `chat`: { id, branch } of the chat it was approved in; `runId`:
   * its card there (`laterId`: that of a command set up to run later); `name`: what Claude called it, if anything;
   * `type`: where Claude said it runs ('desktop', 'container' or 'terminal'), else guessed from the command; `where`,
   * `mismatch`, `codeWarning`: where it runs, as its card says; `sha`, `dirty`: the version it runs on (see Chats.versionOf); `tab`: its
   * Console tab, if it starts there; `source`: 'chat' or 'person' (see SAVED); `deps`, `depWarning`: the other projects
   * it runs with (see runDeps.js); `prepare(write, env)`: what is got ready first, inside the job (its output, through
   * `write`, is the job's), resolving with changes to its environment, or null (see Chats.branchEnvPrep). Returns its view.
   */
  start({ command, folder, env = process.env, branch = null, chat = null, runId = null, laterId = null, name = null, type = null, where = null, mismatch = null, codeWarning = null, sha = null, dirty = false, tab = null, source = 'chat', deps = null, depWarning = null, paths = null, jobVars = null, ranWith = null, secrets = [], terminal = null, prepare = null }) {
    const j = this.make({ command: terminal ? terminal.name : command, branch, chat, runId, laterId, name, type, tab, source, jobVars });
    // (A terminal: the person's shell, `terminal` { path, name } (see terminalShell), started interactive, see spawn.)
    if (terminal) Object.assign(j, { terminal: terminal.name, shellPath: terminal.path, type: 'terminal' });
    Object.assign(j, { folder, where, mismatch, codeWarning: codeWarning || null, sha: sha || null, dirty: !!dirty, status: 'running', startedAt: this.now() }, depFields(deps, depWarning, paths), ranWith ? { ranWith } : {});
    noteRanChoice(j, deps);
    this.items.set(j.id, j);
    return this.launch(j, env, secrets, prepare);
  }

  /** The project in `depPath` is ignored now (see RunDeps.ignore): jobs drop the choice made for it for them only. */
  dropDepChoice(depPath) {
    let changed = false;
    for (const j of [...this.items.values(), ...this.aside.values()]) {
      const choice = withoutDep(j.depChoice, depPath);
      if (choice === j.depChoice) continue;
      if (choice) j.depChoice = choice;
      else delete j.depChoice;
      changed = true;
    }
    if (changed) this.save();
  }

  /** A new job's record, not started yet (see start and enqueue). */
  make({ command, branch = null, chat = null, runId = null, laterId = null, name = null, type = null, tab = null, source = 'chat', depChoice = null, jobVars = null }) {
    return {
      ...(depChoice && Object.keys(depChoice).length ? { depChoice } : {}),
      ...(jobVars?.length ? { jobVars } : {}),
      id: newId(), chat, branch, runId, laterId, name: name || null, command, folder: null, where: null, mismatch: null, codeWarning: null, screenWarning: null, type: asType(type) ?? consoleTypeOf(command) ?? 'terminal',
      sha: null, dirty: false, tab: tab || null, source,
      status: 'running', startedAt: null, endedAt: null, exitCode: null, error: null, note: null, size: 0, truncated: false,
      pictures: [], otherFiles: [], otherFilesMore: 0, madeFilesStopped: null, outsidePictures: [], outsideMore: 0, pty: false, told: false, passwordAsks: 0, waitAsks: 0, stopping: false, password: null, waiting: null,
    };
  }

  /**
   * Put `command` in the project's queue (see runQueue.js), in slot `slot` (1 by default): a job that waits, with status
   * 'queued', until its turn comes (see Chats.kickQueue), when `begin` starts it. Takes what `start` takes, except where and on what it runs:
   * that is only known when it starts. Returns its view.
   */
  enqueue(opts) {
    const j = this.make(opts);
    Object.assign(j, { status: 'queued', queue: true, queuedAt: this.now(), slot: cleanSlot(opts?.slot) ?? 1 });
    this.items.set(j.id, j);
    this.save();
    this.emit('job', this.view(j));
    this.emit('queued', this.view(j));
    return this.view(j);
  }

  /**
   * Start queued job `id` now (its turn came, or the person pressed "Start now"), in `folder` with `env`; `where`,
   * `mismatch`, `codeWarning`, `sha`, `dirty` as for start. Returns its view.
   */
  begin(id, { folder, env = process.env, where = null, mismatch = null, codeWarning = null, sha = null, dirty = false, deps = null, depWarning = null, paths = null, ranWith = null, secrets = [], prepare = null }) {
    const j = this.mustGet(id);
    if (j.status !== 'queued') throw new Error('That command isn\'t waiting in the queue any more');
    Object.assign(j, { folder, where, mismatch, codeWarning: codeWarning || null, sha: sha || null, dirty: !!dirty, status: 'running', startedAt: this.now() }, depFields(deps, depWarning, paths), ranWith ? { ranWith } : {});
    noteRanChoice(j, deps);
    return this.launch(j, env, secrets, prepare);
  }

  /** The variables job `id` was given for itself only, with their values (secret ones too): to run it again with them. */
  ownVars(id) {
    return this.items.get(id)?.jobVars ?? [];
  }

  /** Queued job `id` no longer holds the queue up (the person pressed "Start now": it runs as if run straight away). */
  leaveQueue(id) {
    const j = this.mustGet(id);
    j.queue = false;
    this.emit('job', this.view(j));
  }

  /**
   * Take queued job `id` out of the queue without running it: `note` says why ('taken out of the queue' by default);
   * with `error` it couldn't be started (it failed). It ends like any job ('ended'), so its card or tab says so.
   */
  unqueue(id, { note = null, error = null } = {}) {
    const j = this.items.get(id);
    if (!j || j.status !== 'queued') return this.view(j);
    Object.assign(j, { status: error ? 'failed' : 'stopped', exitCode: null, error: error ?? null, note: note ?? (error ? null : 'taken out of the queue'), endedAt: this.now() });
    this.save();
    this.emit('job', this.view(j));
    this.emit('ended', this.view(j));
    this.settle(id);
    return this.view(j);
  }

  /** Give queued job `id` the time `at` in the line (the queue is ordered by it; see runQueue.js queueMove). */
  setQueuedAt(id, at) {
    const j = this.items.get(id);
    if (!j || j.status !== 'queued') return;
    j.queuedAt = at;
    this.save();
    this.emit('job', this.view(j));
  }

  /**
   * Move queued job `id` to slot `slot`, with the time `at` in that slot's line (the end of it, see Chats.moveToSlot).
   */
  setSlot(id, slot, at) {
    const j = this.items.get(id);
    if (!j || j.status !== 'queued') return;
    Object.assign(j, { slot, queuedAt: at });
    this.save();
    this.emit('job', this.view(j));
  }

  /** The jobs waiting in the queue (views). */
  queued() {
    return [...this.items.values()].filter((x) => x.status === 'queued').map((x) => this.view(x));
  }

  /**
   * Run job `j` (already in the list, marked running) with `env`. Its folder's files are listed first (see jobFiles.js),
   * which takes a moment at most; then its program starts (see spawn). `secrets`: the secret values of its settings,
   * shown as dots wherever they come up in its output (see scrubStream). `prepare`: see start.
   */
  launch(j, env, secrets = [], prepare = null) {
    const { id, command, folder } = j;
    const hidden = (secrets ?? []).filter(Boolean).map((text) => ({ text, all: true, mask: '••••••', until: Infinity }));
    const live = { handle: null, pending: '', held: '', secrets: hidden, buffer: '', timer: null, heldTimer: null, fd: null, logBytes: 0, watch: null, lastAt: this.now(), viewers: new Map(), typing: '', hush: 0 };
    this.live.set(id, live);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      live.fd = fs.openSync(this.logFile(id), 'a', 0o600);
    } catch {
      live.fd = null; // (shown live all the same; only its saved copy is missing)
    }
    // (Stopped before its program has started: it ends without having run.)
    const cancel = () => queueMicrotask(() => this.finish(id));
    live.handle = { send: () => false, keys: () => false, resize: () => {}, stop: cancel, force: cancel, end: cancel, reads: () => null };
    j.pty = this.usesPty();
    j.recorded = true;
    const listed = this.files.before(id, { folder, earlier: this.earlierRuns(j) });
    for (const o of this.items.values()) {
      if (o.id === id || o.status !== 'running' || !overlaps(o.folder, folder)) continue;
      this.files.alongside(id, o.command);
      this.files.alongside(o.id, command);
    }
    // (A command that opens a window gets the desktop's screen settings if this one has none; with no screen to be found
    // its card says so, since such a command often ends well without any window showing.)
    // (What is got ready first, such as the branch's own environment, writes into the job's output as it goes.)
    const prepared = !prepare ? listed.then(() => env) : listed
      .then(() => prepare((text) => this.live.get(id) === live && this.onOutput(id, j.pty ? String(text).replace(/\r?\n/g, '\r\n') : String(text)), env, (packages) => {
        // (The branch's own packages were used: its card's "Runs in" line says so.)
        j.ranWith = { ...(j.ranWith ?? { env: null, vars: [] }), overlay: packages?.length ? packages : true };
        this.save();
        this.emit('job', this.view(j));
      }))
      .then((extra) => (extra ? { ...env, ...extra } : env), () => env);
    const ready = prepared.then((e) => (j.type === 'desktop' ? this.screen(e).catch(() => ({ env: e, screen: true })) : { env: e, screen: true }));
    ready.then((got) => {
      if (j.status !== 'running' || j.stopping || this.live.get(id) !== live) return;
      if (!got.screen) {
        j.screenWarning = NO_SCREEN_WARNING;
        this.save();
        this.emit('job', this.view(j));
      }
      this.spawn(j, live, got.env);
    });
    return this.started(j);
  }

  /** The ids of the runs of job `j`'s Console tab before it, oldest first. */
  earlierRuns(j) {
    if (!j.tab) return [];
    return [...this.items.values()].filter((o) => o.tab === j.tab && o.id !== j.id && o.recorded && o.status !== 'running' && o.status !== 'queued')
      .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)).map((o) => o.id);
  }

  /** Start the program of job `j`, in a pseudo-terminal where there is one. */
  spawn(j, live, env) {
    const { id, command, folder } = j;
    if (j.pty) {
      let session;
      try {
        // (A terminal: the person's shell with its own start-up file and history, see terminal.js; otherwise the command.)
        const shell = j.terminal ? prepareTerminal(this.terminalDir(id), { path: j.shellPath ?? '/bin/sh', name: j.terminal }, env) : null;
        const argv = shell ? shell.argv : [jobShell(), '-c', command];
        // (A Terminal view open before it started: its size from the start.)
        session = this.makePty({ argv, cwd: folder, env: { ...jobEnv(env), ...(shell?.env ?? {}) }, ...viewSize(live.viewers) });
      } catch (err) {
        this.finish(id, { exitCode: null, error: err.message });
        return;
      }
      session.on('data', (data) => this.onOutput(id, data));
      session.on('exit', ({ code }) => this.finish(id, { exitCode: code ?? null, error: code == null ? 'It could not be started.' : null }));
      live.handle = {
        send: (text) => !session.exited && (session.write(`${text}\r`), true),
        // (The Terminal view: keys exactly as pressed, and its size.)
        keys: (data) => !session.exited && (session.write(data), true),
        resize: (cols, rows) => session.resize(cols, rows),
        // (Ctrl+C, as in a terminal: what runs there may finish up first.)
        stop: () => session.write('\x03'),
        force: () => session.signalAll('KILL'),
        end: () => {
          session.signalAll('HUP');
          session.signalAll('TERM');
          setTimeout(() => {
            session.signalAll('KILL');
            session.end();
          }, 3000).unref?.();
        },
        reads: () => session.readsInput?.() ?? null,
        busy: () => session.runsSomething?.() ?? null,
      };
      this.files.started(id, session.child?.pid ?? null);
    } else {
      const run = startCommand(command, folder, {
        env,
        input: true,
        onOutput: (chunk) => this.onOutput(id, chunk),
        onDone: ({ exitCode, signal, error }) => this.finish(id, { exitCode, signal, error }),
      });
      live.handle = { send: (text) => run.write(`${text}\n`), keys: (data) => run.write(data), resize: () => {}, stop: run.stop, force: run.force, end: run.end, reads: () => null, busy: () => null };
      this.files.started(id, run.pid ?? null);
    }
    live.lastAt = this.now();
    live.watch = setInterval(() => this.noteWaiting(id), WATCH_MS);
    live.watch.unref?.();
  }

  started(j) {
    this.tidy();
    this.save();
    this.emit('job', this.view(j));
    this.emit('started', this.view(j));
    return this.view(j);
  }

  /** New output from job `id`: what the person typed is taken out of it, and it goes to the page and the saved output shortly. */
  onOutput(id, data) {
    const live = this.live.get(id);
    if (!live) return;
    const now = this.now();
    live.lastAt = now;
    // (A password being typed in the Terminal view: see keys.)
    if (live.hush > now) return;
    live.secrets = live.secrets.filter((s) => s.until > now);
    const { out, held, used } = scrubStream(live.held, data, live.secrets);
    if (used.length) live.secrets = live.secrets.filter((_, i) => !used.includes(i));
    live.held = held;
    live.pending += out;
    clearTimeout(live.heldTimer);
    // (What was held back in case it was the start of a password is shown as it is when nothing more comes.)
    if (held) {
      live.heldTimer = setTimeout(() => {
        live.pending += live.held;
        live.held = '';
        this.flush(id);
      }, 300);
      live.heldTimer.unref?.();
    }
    if (!live.timer) {
      live.timer = setTimeout(() => this.flush(id), FLUSH_MS);
      live.timer.unref?.();
    }
  }

  /** Send job `id`'s new output on: to its saved output, what the page is shown, and the page. */
  flush(id) {
    const live = this.live.get(id);
    const j = this.items.get(id);
    if (!live || !j) return;
    clearTimeout(live.timer);
    live.timer = null;
    const text = live.pending;
    live.pending = '';
    if (!text) return;
    const at = j.size ?? 0;
    if (live.fd != null && !j.truncated) {
      const bytes = Buffer.byteLength(text);
      if (live.logBytes + bytes > MAX_LOG) j.truncated = true;
      else {
        try {
          fs.writeSync(live.fd, text);
          live.logBytes += bytes;
        } catch {
          j.truncated = true;
        }
      }
    }
    j.size = at + text.length;
    live.buffer = keepEnd(live.buffer + text, SCREEN_KEEP);
    this.emit('output', { id, at, data: text });
    this.notePassword(j, live);
  }

  /** Whether job `j` now asks for a password (its last line says so): its card then hides what is typed. */
  notePassword(j, live) {
    const last = plainText(live.buffer.slice(-400)).split('\n').at(-1) ?? '';
    const m = ASKS_PASSWORD.exec(last);
    if (m && !j.password) {
      j.passwordAsks = (j.passwordAsks ?? 0) + 1;
      j.password = { prompt: m[1].replace(/\s+/g, ' ').trim().slice(0, 200), since: this.now() };
      this.emit('job', this.view(j));
      this.emit('password', this.view(j));
    } else if (!m && j.password && last.trim()) {
      j.password = null;
      this.emit('job', this.view(j));
    }
  }

  /**
   * Whether running job `id` seems to wait for something to be typed now (see seemsWaiting): its card then shows the
   * answer box with the question (its last line). Looked at every WATCH_MS while it runs. Once it has waited
   * `tellWaitMs` (and isn't asking for a password, told separately), 'waiting' is emitted, once for that wait.
   */
  noteWaiting(id) {
    const j = this.items.get(id);
    const live = this.live.get(id);
    if (!j || !live || j.status !== 'running' || !live.handle) return;
    this.dropStaleViewers(id);
    // (A terminal's shell always waits for the next command: nothing to point out, nor to tell the person.)
    if (j.terminal) return;
    let reads = null;
    try {
      reads = live.handle.reads?.() ?? null;
    } catch {
      reads = null;
    }
    const tail = live.buffer.slice(-2000);
    const end = plainText(tail);
    const midLine = !!end && !end.endsWith('\n') && !!end.split('\n').at(-1).trim();
    const waiting = seemsWaiting({ reads, quietMs: this.now() - live.lastAt, midLine });
    const question = waiting ? lastLine(tail) : null;
    if (waiting && !j.waiting) j.waitAsks = (j.waitAsks ?? 0) + 1;
    const since = waiting ? j.waiting?.since ?? this.now() : null;
    const told = !!j.waiting?.told;
    const changed = !!j.waiting !== waiting || (j.waiting?.question ?? null) !== question;
    j.waiting = waiting ? { question, since, told } : null;
    if (changed) this.emit('job', this.view(j));
    // (Not while a Terminal view of it is open: the person is at its screen, where a program such as vim always waits.)
    if (waiting && !told && !j.password && !live.viewers?.size && this.now() - since >= this.tellWaitMs) {
      j.waiting.told = true;
      this.emit('waiting', this.view(j));
    }
  }

  finish(id, { exitCode = null, signal = null, error = null } = {}) {
    const j = this.items.get(id);
    const live = this.live.get(id);
    if (!j || j.status !== 'running') return;
    this.files.finish(id);
    if (live) {
      clearInterval(live.watch);
      live.watch = null;
      clearTimeout(live.heldTimer);
      live.pending += live.held;
      live.held = '';
      this.flush(id);
      live.secrets = [];
      if (live.fd != null) {
        try {
          fs.closeSync(live.fd);
        } catch {
          /* closed already */
        }
        live.fd = null;
      }
    }
    const status = j.stopping ? 'stopped' : error && exitCode == null ? 'failed' : signal ? 'stopped' : exitCode === 0 ? 'done' : 'failed';
    // (The project's folders not looked in for its files, as the setting is now.)
    let skip;
    try {
      skip = skipRule(this.skipFolders());
    } catch {
      skip = skipRule();
    }
    Object.assign(j, {
      status,
      stopping: false,
      password: null,
      waiting: null,
      exitCode: exitCode ?? null,
      error: exitCode == null ? error ?? null : null,
      note: signal && !j.stopping && !j.note ? `it was ended from outside (${signal})` : j.note,
      endedAt: this.now(),
      ...madeFields(j.folder, j.startedAt ?? 0, skip),
      madeIn: madeInOf(j, this.projectFolder),
      ...outsideFields(j, plainText(this.savedTail(id, OUTSIDE_TEXT)), this.projectFolder, (j.startedAt ?? 0) - 1000, skip),
    });
    // (Kept for the page until it is shown again: what it printed last.)
    if (live) live.handle = null;
    this.writeText(id);
    this.save();
    this.emit('job', this.view(j));
    this.emit('ended', this.view(j));
    this.settle(id);
  }

  /**
   * The end of job `id`'s output as the terminal showed it (at most `max` characters), for the page: { text, end }
   * (`end`: how much it had printed in all by then, so live output that follows can be added on).
   */
  output(id, { max = SCREEN_KEEP } = {}) {
    const j = this.mustGet(id);
    const live = this.live.get(id);
    if (live) {
      const text = live.buffer.length > max ? live.buffer.slice(-max) : live.buffer;
      return { text, end: j.size ?? 0, truncated: !!j.truncated };
    }
    return { text: this.savedTail(id, max), end: j.size ?? 0, truncated: !!j.truncated };
  }

  /** The end of job `id`'s saved output, `max` characters at most. */
  savedTail(id, max) {
    const file = this.logFile(id);
    if (!file) return '';
    let fd = null;
    try {
      fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size;
      const want = Math.min(size, max * 2);
      const buf = Buffer.alloc(want);
      fs.readSync(fd, buf, 0, want, size - want);
      let text = buf.toString('utf8');
      // (A character cut in two at the start is dropped.)
      if (want < size) text = text.replace(/^[^\n]*\n/, '');
      return text.length > max ? text.slice(-max) : text;
    } catch {
      return '';
    } finally {
      if (fd != null) fs.closeSync(fd);
    }
  }

  /** Job `id`'s output so far as plain text (what Claude reads), its last `chars` characters at most. */
  tailText(id, chars = 60_000) {
    return plainText(this.output(id, { max: chars * 2 }).text).replace(/^\n+/, '');
  }

  /**
   * Write job `id`'s whole output as plain text, obvious secrets blanked, for Claude to read (see jobsNote). Returns
   * the file, or null when there is nothing saved. Written again only when the job printed more since.
   */
  writeText(id) {
    const j = this.items.get(id);
    const file = this.textFile(id);
    if (!j || !file) return null;
    if (j.textSize === j.size && fs.existsSync(file)) return file;
    let raw = '';
    try {
      raw = fs.readFileSync(this.logFile(id), 'utf8');
    } catch {
      /* nothing saved */
    }
    try {
      fs.mkdirSync(this.textDir, { recursive: true });
      const text = blankSecrets(plainText(raw).replace(/^\n+/, ''));
      fs.writeFileSync(file, `${j.truncated ? `(Only the first ${Math.round(MAX_LOG / 1024 / 1024)} MB of its output were saved.)\n` : ''}${text}`, { mode: 0o600 });
      Object.defineProperty(j, 'textSize', { value: j.size, writable: true, enumerable: false, configurable: true });
      return file;
    } catch {
      return null;
    }
  }

  /**
   * The person typed `text` to running job `id` (answering its question), as if typed in a terminal and then Enter. It
   * goes to the job only: it is never saved or given to Claude, and the terminal's echo of it is taken out of what the
   * job prints back (every copy of it, for a few seconds, when it is a password or anything long: see scrubStream).
   */
  send(id, text) {
    const j = this.mustGet(id);
    const live = this.live.get(id);
    if (j.status !== 'running' || !live?.handle) throw new Error('That job has finished.');
    const line = String(text ?? '').replace(/\r\n?/g, '\n');
    if (line.length > MAX_INPUT) throw new Error('That is too much to type at once');
    const typed = j.pty ? line.replace(/\n/g, '\r') : line;
    const until = this.now() + HIDE_MS;
    // (Plain pipes echo nothing: there only a password or anything long is looked for.)
    for (const part of line.split('\n')) {
      const all = !!j.password || part.length >= SCRUB_ALL_FROM;
      if (part && (all || j.pty)) live.secrets.push({ text: part, all, until });
    }
    if (!live.handle.send(typed)) throw new Error('That job isn\'t taking any more typing.');
    // (With plain pipes nothing is shown back, and nothing is added: what was typed is never kept.)
    live.lastAt = this.now();
    if (j.password || j.waiting) {
      j.password = null;
      j.waiting = null;
      this.emit('job', this.view(j));
    }
    return this.view(j);
  }

  /**
   * Keys the person pressed in running job `id`'s Terminal view (see web/src/JobTerminal.jsx): they go straight to its
   * program, exactly as a terminal sends them (arrows, Tab, Ctrl+C), so full-screen programs and prompts that redraw
   * work. Branch Space keeps none of it; what the program shows back is its output, as in any terminal. While the job
   * asks for a password, the line typed there is still taken out of what it prints back for a few seconds (as with send),
   * though such prompts show nothing typed anyway.
   */
  keys(id, data) {
    const j = this.mustGet(id);
    const live = this.live.get(id);
    if (j.status !== 'running' || !live?.handle) throw new Error('That job has finished.');
    const text = typeof data === 'string' ? data : '';
    if (text.length > MAX_INPUT) throw new Error('That is too much to type at once');
    if (!text) return this.view(j);
    if (j.password) {
      // (A password typed here: what the job prints while it is typed is dropped (the terminal's echo of it, when the
      // program shows it at all), and the whole line, and the echo of what was typed with the Enter, once it is entered.)
      const { line, done } = typedLines(live.typing, text);
      const until = this.now() + HIDE_MS;
      for (const typed of done) if (typed) live.secrets.push({ text: typed, all: true, until });
      const now = done.length ? typedLines('', text.slice(0, text.search(/[\r\n]/))).line : '';
      if (now) live.secrets.push({ text: now, all: false, until });
      live.typing = done.length ? '' : line;
      live.hush = !done.length && line ? this.now() + HUSH_MS : 0;
    } else {
      live.typing = '';
      live.hush = 0;
    }
    if (!live.handle.keys?.(text)) throw new Error('That job isn\'t taking any more typing.');
    live.lastAt = this.now();
    if (j.password && /[\r\n]/.test(text)) {
      j.password = null;
      this.emit('job', this.view(j));
    }
    return this.view(j);
  }

  /**
   * A Terminal view of running job `id` (`viewer`: its own id, made by the page) is open with `size` ({ cols, rows }),
   * or closed (`size` null): the job's terminal takes the size of the one that set it last, and goes back to the usual
   * JOB_COLS × JOB_ROWS once none is open (so the Log view reads as before). Programs in it redraw for the new size.
   * Returns the size it has now, or null for a job that doesn't run (nothing to resize).
   */
  terminalSize(id, viewer, size = null) {
    const j = this.mustGet(id);
    const live = this.live.get(id);
    if (j.status !== 'running' || !live) return null;
    const key = String(viewer ?? '').slice(0, 100);
    if (!key) throw new Error('Which view is it?');
    const was = live.viewers.get(key);
    live.viewers.delete(key);
    if (size) {
      const now = ptySize(size.cols, size.rows);
      // (The same size again, as an open view says every so often: it doesn't count as the latest.)
      const same = was && was.cols === now.cols && was.rows === now.rows;
      if (!same) this.viewerCount = (this.viewerCount ?? 0) + 1;
      live.viewers.set(key, { ...now, n: same ? was.n : this.viewerCount, at: this.now() });
      // (A page that went away without saying so: the oldest are forgotten.)
      while (live.viewers.size > MAX_VIEWERS) live.viewers.delete(live.viewers.keys().next().value);
    }
    const want = viewSize(live.viewers);
    live.handle?.resize?.(want.cols, want.rows);
    return want;
  }

  /** Forget job `id`'s Terminal views not heard from for VIEWER_MS (see terminalSize), resizing its terminal if any went. */
  dropStaleViewers(id) {
    const live = this.live.get(id);
    if (!live?.viewers?.size) return;
    const before = live.viewers.size;
    for (const [key, v] of [...live.viewers]) if (this.now() - (v.at ?? 0) > VIEWER_MS) live.viewers.delete(key);
    if (live.viewers.size === before) return;
    const want = viewSize(live.viewers);
    live.handle?.resize?.(want.cols, want.rows);
  }

  /** Stop job `id` as Ctrl+C would (it may take a while to finish up); force ends it at once. */
  stop(id) {
    const j = this.mustGet(id);
    if (j.status === 'queued') return this.unqueue(id);
    if (j.status !== 'running') return this.view(j);
    j.stopping = true;
    this.live.get(id)?.handle?.stop();
    this.emit('job', this.view(j));
    return this.view(j);
  }

  force(id) {
    const j = this.mustGet(id);
    if (j.status === 'queued') return this.unqueue(id);
    if (j.status !== 'running') return this.view(j);
    j.stopping = true;
    this.live.get(id)?.handle?.force();
    this.emit('job', this.view(j));
    return this.view(j);
  }

  /** End job `id` because nobody is left to stop it (`note`: why): hung up, then ended at once after a moment. */
  end(id, note = null) {
    const j = this.items.get(id);
    if (j?.status === 'queued') {
      this.unqueue(id, { note });
      return;
    }
    if (!j || j.status !== 'running') return;
    if (note) j.note = note;
    j.stopping = true;
    this.live.get(id)?.handle?.end();
  }

  /** End every job running for `branch` (its branch was removed). */
  endFor(branch, note = 'its branch was removed') {
    for (const j of [...this.items.values()]) if ((j.status === 'running' || j.status === 'queued') && j.branch === branch) this.end(j.id, note);
  }

  /**
   * Chat `chatId` was removed for good: its running jobs are ended, and its jobs go once they have. Those moved to the
   * Console stay there.
   */
  endChat(chatId, note = 'its chat was removed') {
    if (!chatId) return;
    for (const j of [...this.items.values()]) {
      if (j.chat?.id !== chatId || j.tab) continue;
      if (j.status === 'running' || j.status === 'queued') {
        j.dropping = true;
        this.end(j.id, note);
      } else this.drop(j.id);
    }
    this.save();
  }

  /**
   * The branch of chats `chatIds` (its open chat and its closed ones) was removed: their jobs still shown as cards there
   * (not those moved to the Console) go with it, as with endChat, but are kept aside so that undoing the removal can bring
   * them back (see bringBack); their saved output stays until then. Running and queued ones are ended first (`note`: why),
   * and set aside once they have. They go for good with dropAside, or when the app starts again. Returns their ids.
   */
  setAside(chatIds, note = 'its branch was removed') {
    const ids = new Set((chatIds ?? []).filter(Boolean));
    const taken = [];
    for (const j of [...this.items.values()]) {
      if (!ids.has(j.chat?.id) || j.tab) continue;
      taken.push(j.id);
      j.aside = true;
      if (j.status === 'running' || j.status === 'queued') this.end(j.id, note);
      else this.moveAside(j.id);
    }
    this.save();
    return taken;
  }

  /** Finished job `id`, marked to be set aside, leaves the list for the aside one (the page hears that it went). */
  moveAside(id) {
    const j = this.items.get(id);
    if (!j || j.status === 'running' || j.status === 'queued') return;
    delete j.aside;
    this.items.delete(id);
    this.live.delete(id);
    this.aside.set(id, j);
    this.save();
    this.emit('gone', id);
  }

  /** Job `id` has ended: it goes now if it was to go with its chat, or is set aside with its removed branch's chat. */
  settle(id) {
    const j = this.items.get(id);
    if (j?.dropping) this.drop(id);
    else if (j?.aside) this.moveAside(id);
  }

  /** The removal of a branch was undone: its chats' jobs set aside with it (`ids`, see setAside) are back. */
  bringBack(ids = []) {
    for (const id of ids) {
      const j = this.aside.get(id);
      if (j) {
        this.aside.delete(id);
        this.items.set(id, j);
        this.emit('job', this.view(j));
      } else if (this.items.get(id)?.aside) delete this.items.get(id).aside; // (still ending: it stays)
    }
    this.save();
  }

  /** The jobs set aside with a removed branch (`ids`) can't be brought back any more: they go for good, with their output. */
  dropAside(ids = []) {
    let changed = false;
    for (const id of ids) {
      if (this.aside.delete(id)) {
        this.dropFiles(id);
        changed = true;
      } else {
        const j = this.items.get(id);
        if (j?.aside) Object.assign(j, { aside: false, dropping: true }); // (still ending: it goes once it has)
      }
    }
    if (changed) this.save();
  }

  /**
   * End every running job (the project is closed). Those waiting in the queue keep waiting, for when it is open again
   * (see Chats.holdQueue: nothing more starts meanwhile).
   */
  endAll() {
    for (const j of this.items.values()) if (j.status === 'running') this.end(j.id, 'the project was closed');
  }

  /** Claude was told how jobs `ids` ended. */
  markTold(ids = []) {
    let changed = false;
    for (const id of ids) {
      const j = this.items.get(id);
      if (j && j.status !== 'running' && j.status !== 'queued' && !j.told) {
        j.told = true;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /** Runs `ids` (oldest first) as JobFiles takes them. */
  runsFor(ids) {
    return ids.map((id) => this.items.get(id)).filter(Boolean).map((j) => ({ id: j.id, startedAt: j.startedAt ?? null, recorded: !!j.recorded }));
  }

  /** The files runs `ids` made that may be deleted with them (see JobFiles.offer). */
  async madeFiles(ids) {
    return this.files.offer(this.runsFor(ids));
  }

  /** Why no files may be deleted in `folder` right now (a job runs there, or Claude is at work there), or null. */
  folderBusy(folder) {
    const j = [...this.items.values()].find((o) => o.status === 'running' && overlaps(o.folder, folder));
    if (j) return 'A job is running in the folder these files are in. Wait for it to finish, or stop it first.';
    return this.files.claudeIn(folder) ? 'Claude is working in the folder these files are in. Wait for it to finish, or stop it first.' : null;
  }

  /** Move the files `keys` that runs `ids` made (as madeFiles named them) to the computer's bin (see JobFiles.remove). */
  async removeFiles(ids, keys) {
    return this.files.remove(this.runsFor(ids), keys, { busy: (folder) => this.folderBusy(folder) });
  }

  /** Forget finished job `id`, with its saved output. */
  drop(id) {
    const j = this.items.get(id);
    if (!j || j.status === 'running' || j.status === 'queued') return;
    this.items.delete(id);
    this.live.delete(id);
    this.dropFiles(id);
    this.emit('gone', id);
  }

  /**
   * Delete job `id`'s saved output (and a terminal's start-up files and history). Only the record of the files it made:
   * the files themselves are never touched here, see removeFiles.
   */
  dropFiles(id) {
    for (const f of [this.logFile(id), this.textFile(id)]) if (f) fs.rm(f, { force: true }, () => {});
    if (this.dir) fs.rm(this.terminalDir(id), { recursive: true, force: true }, () => {});
    this.files.drop(id);
  }

  /** The folder of terminal `id`'s start-up files and history (see terminal.js). */
  terminalDir(id) {
    return path.join(this.dir ?? path.join(os.tmpdir(), 'branch-space-terminals'), 'terminals', id);
  }

  /**
   * The commands typed in terminal `id`, newest first, each once (see readHistory): for "Make a job from a command here".
   * [] for a job that is no terminal.
   */
  history(id) {
    const j = this.mustGet(id);
    if (!j.terminal) return [];
    return readHistory(path.join(this.terminalDir(id), 'history'));
  }

  /**
   * Whether something runs in terminal `id` besides its shell (a command typed there, or one left running in the
   * background): true or false, or null where that can't be told. False once it has ended.
   */
  shellBusy(id) {
    const j = this.mustGet(id);
    if (j.status !== 'running') return false;
    try {
      return this.live.get(id)?.handle?.busy?.() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * End running job `id` as closing a terminal window would (hung up, ended at once after a moment), resolving once it
   * has ended (at most `ms` later). `note`: why, on its tab.
   */
  endAndWait(id, { note = null, ms = 5000 } = {}) {
    const j = this.items.get(id);
    if (!j || j.status !== 'running') return Promise.resolve(this.view(j));
    return new Promise((resolve) => {
      const done = (v) => {
        if (v.id !== id) return;
        clearTimeout(timer);
        this.off('ended', done);
        resolve(v);
      };
      const timer = setTimeout(() => {
        this.off('ended', done);
        resolve(this.get(id));
      }, ms);
      timer.unref?.();
      this.on('ended', done);
      this.end(id, note);
    });
  }

  /**
   * Forget finished jobs over the limits: older than KEEP_MS, or beyond the newest MAX_KEPT. Those in the Console's open
   * tabs stay (see keeps).
   */
  tidy() {
    const now = this.now();
    const finished = [...this.items.values()].filter((j) => j.status !== 'running' && j.status !== 'queued' && !this.keeps(j)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    finished.forEach((j, i) => {
      if (i >= MAX_KEPT || now - (j.endedAt ?? now) > KEEP_MS) this.drop(j.id);
    });
    // (Only running jobs keep what they printed last in memory.)
    for (const id of this.live.keys()) if (this.items.get(id)?.status !== 'running') this.live.delete(id);
  }
}
