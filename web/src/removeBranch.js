// The words and choices of the window that asks before a branch is removed (see RemoveBranch.jsx, and
// server/branchRemoval.js for what the server does), kept apart so they can be tested. They say "command" for what ran
// on a chat's card, "job" for what is kept in the Console (Job 3), and "run" for each time it ran.
import { commandWords, filesAndSize, keptWords as jobKeptWords, offered, startTicked } from './jobFiles.js';

const keptWords = (why) => commandWords(jobKeptWords(why));
import { shortCommand } from './consoleTabs.js';

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** One of the branch's jobs as the window lists it: "Job 3 · server" (its name) or "Job 3 · npm test" (its latest command, shortened). */
export const branchTabTitle = (t) => `Job ${t.n} · ${t.name || shortCommand(t.command) || 'command'}`;

/** The heading over the branch's jobs, each with its own tick box: "Its job in the Console" / "Its 3 jobs in the Console". */
export const jobsHeading = (n) => (n === 1 ? 'Its job in the Console' : `Its ${n} jobs in the Console`);

/** What a job's line adds after its title: that it waits in the queue (it is taken off it if ticked) or still runs. */
export function jobLineNote(t) {
  if (t?.busy) return 'still running: it stays';
  if (t?.queued) return 'waiting in the queue';
  return '';
}

/**
 * What is said about the jobs still running (`busy`: their numbers): they stay, as a job can't be removed while it
 * runs. Null when none runs.
 */
export function busyTabsWords(busy = []) {
  if (!busy.length) return null;
  const which = busy.length === 1 ? `Job ${busy[0]} is` : `Jobs ${busy.slice(0, -1).join(', ')} and ${busy.at(-1)} are`;
  return `${which} still running, so ${busy.length === 1 ? 'it stays' : 'they stay'}: removing the branch stops ${busy.length === 1 ? 'it' : 'them'}, but keeps ${busy.length === 1 ? 'it' : 'them'} in the Console. To remove ${busy.length === 1 ? 'it' : 'them'} too, stop ${busy.length === 1 ? 'it' : 'them'} in the Console first.`;
}

/**
 * The warning when something that undo can't bring back is ticked (`tabs`: how many jobs go, `files`: how many files are
 * deleted), or null when nothing is.
 */
export function undoWarning({ tabs = 0, files = 0 } = {}) {
  const what = [tabs ? (tabs === 1 ? 'the removed job' : 'the removed jobs') : null, files ? (files === 1 ? 'the deleted file' : 'the deleted files') : null].filter(Boolean);
  if (!what.length) return null;
  return `${undoNote()} It doesn't bring back ${what.join(' or ')}.`;
}

/**
 * How long a message with a button (such as Undo after removing a branch) stays before it closes by itself; pointing
 * at it pauses it (see Toast in App.jsx).
 */
export const ACTION_TOAST_MS = 12000;

/** What undo after removing a branch does, and for how long it is offered. */
export const undoNote = () =>
  `Undo, on the message afterwards for about ${Math.round(ACTION_TOAST_MS / 1000)} seconds, restores the branch with all its commits and its chats.`;

/** What is said about the branch's commits not in the main line yet: they go with the branch, and undo restores them. */
export const unmergedWords = (n, main) =>
  `It has ${n === 1 ? '1 commit' : `${n} commits`} not in ${main} yet. ${n === 1 ? 'It is' : 'They are'} deleted with the branch unless you undo.`;

/** What goes with the branch besides its commits: Claude's notes and ideas, and its chats with the commands run from them. */
export const goesWithWords = (commands = 0) =>
  `along with Claude's notes and ideas for it${commands ? `, its chats, and the ${commands === 1 ? 'command' : `${commands} commands`} run from them with their output` : ''}.`;

/**
 * What the button says: "Remove branch", "Remove branch and 2 jobs", "Remove branch, 1 job and delete 3 files"; while
 * Claude still builds the branch (`stopClaude`), "Stop Claude and remove branch…".
 */
export function removeBranchLabel({ tabs = 0, files = 0, stopClaude = false } = {}) {
  const more = [tabs ? count(tabs, 'job', 'jobs') : null, files ? `delete ${count(files, 'file', 'files')}` : null].filter(Boolean);
  const verb = stopClaude ? 'Stop Claude and remove branch' : 'Remove branch';
  if (!more.length) return verb;
  if (more.length === 1) return `${verb} and ${more[0]}`;
  return `${verb}, ${more[0]} and ${more[1]}`;
}

/**
 * Which files are ticked when the list is looked up again (a job was ticked or unticked): those ticked before that
 * are still listed, and the ones new to the list as they start (made by a command, see startTicked).
 */
export function nextPicked(before, picked, offer) {
  const was = new Set(offered(before).map((f) => f.key));
  const fresh = startTicked(offer);
  return new Set(offered(offer).filter((f) => (was.has(f.key) ? picked.has(f.key) : fresh.has(f.key))).map((f) => f.key));
}

/**
 * The message after the branch went (the server's answer, see removeBranchWith in server/branchRemoval.js): { text, warn }
 * (warn: files that couldn't be deleted, or null).
 */
export function removedNote(branch, res = {}) {
  const tabs = res.tabs?.removed?.length ?? 0;
  const moved = res.files?.moved ?? [];
  const kept = res.files?.kept ?? [];
  const parts = [`Removed ${branch}`];
  if (tabs) parts.push(` and ${count(tabs, 'job', 'jobs')} from the Console`);
  if (moved.length) parts.push(`; ${filesAndSize(moved.length, moved.reduce((sum, f) => sum + f.size, 0))} moved to your computer's bin`);
  const stayed = res.tabs?.kept ? ` ${res.tabs.kept === 1 ? 'A job still running stays' : `${res.tabs.kept} jobs still running stay`} in the Console.` : '';
  const warn = kept.length ? `${count(kept.length, 'file', 'files')} couldn't be deleted and ${kept.length === 1 ? 'was' : 'were'} kept: ${kept.slice(0, 3).map((f) => `${f.path} (${keptWords(f.why)})`).join('; ')}${kept.length > 3 ? '; …' : ''}.` : null;
  return { text: `${parts.join('')}.${stayed}`, warn };
}
