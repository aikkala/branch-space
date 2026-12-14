// The words and choices of the window that asks before a branch is removed (see RemoveBranch.jsx, and
// server/branchRemoval.js for what the server does), kept apart so they can be tested. They say "command" for the thing
// and "run" for each time it ran, never "job", and "version", never "commit".
import { commandWords, filesAndSize, keptWords as jobKeptWords, offered, startTicked } from './jobFiles.js';

const keptWords = (why) => commandWords(jobKeptWords(why));
import { shortCommand } from './consoleTabs.js';

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** A Console tab as the window lists it: "3 · server" (its name) or "3 · npm test" (its latest command, shortened). */
export const branchTabTitle = (t) => `${t.n} · ${t.name || shortCommand(t.command) || 'command'}`;

/** The box that also removes the branch's Console tabs: "Also remove its Console tab" / "Also remove its 3 Console tabs". */
export const tabsBoxLabel = (n) => (n === 1 ? 'Also remove its Console tab' : `Also remove its ${n} Console tabs`);

/**
 * What is said about the tabs still running a command (`busy`: their titles): they stay, as a tab can't be removed while
 * it runs. Null when none runs.
 */
export function busyTabsWords(busy = []) {
  if (!busy.length) return null;
  const which = busy.length === 1 ? `Tab ${busy[0]} is` : `Tabs ${busy.slice(0, -1).join(', ')} and ${busy.at(-1)} are`;
  return `${which} still running a command, so ${busy.length === 1 ? 'it stays' : 'they stay'}: removing the branch stops the command, but not ${busy.length === 1 ? 'its tab' : 'their tabs'}. To remove ${busy.length === 1 ? 'it' : 'them'} too, stop ${busy.length === 1 ? 'it' : 'them'} in the Console first.`;
}

/**
 * The warning when something that undo can't bring back is ticked (`tabs`: how many tabs go, `files`: how many files are
 * deleted), or null when nothing is.
 */
export function undoWarning({ tabs = 0, files = 0 } = {}) {
  const what = [tabs ? (tabs === 1 ? 'the removed Console tab' : 'the removed Console tabs') : null, files ? (files === 1 ? 'the deleted file' : 'the deleted files') : null].filter(Boolean);
  if (!what.length) return null;
  return `Undoing the removal afterwards brings back the branch and its chats, but not ${what.join(' or ')}.`;
}

/** What the button says: "Remove branch", "Remove branch and 2 tabs", "Remove branch, 1 tab and 3 files". */
export function removeBranchLabel({ tabs = 0, files = 0 } = {}) {
  const more = [tabs ? count(tabs, 'tab', 'tabs') : null, files ? `delete ${count(files, 'file', 'files')}` : null].filter(Boolean);
  if (!more.length) return 'Remove branch';
  if (more.length === 1) return `Remove branch and ${more[0]}`;
  return `Remove branch, ${more[0]} and ${more[1]}`;
}

/**
 * Which files are ticked when the list is looked up again (the tab box was ticked or unticked): those ticked before that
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
  if (tabs) parts.push(` and ${count(tabs, 'Console tab', 'Console tabs')}`);
  if (moved.length) parts.push(`; ${filesAndSize(moved.length, moved.reduce((sum, f) => sum + f.size, 0))} moved to your computer's bin`);
  const stayed = res.tabs?.kept ? ` ${res.tabs.kept === 1 ? 'A tab still running a command stays' : `${res.tabs.kept} tabs still running a command stay`} in the Console.` : '';
  const warn = kept.length ? `${count(kept.length, 'file', 'files')} couldn't be deleted and ${kept.length === 1 ? 'was' : 'were'} kept: ${kept.slice(0, 3).map((f) => `${f.path} (${keptWords(f.why)})`).join('; ')}${kept.length > 3 ? '; …' : ''}.` : null;
  return { text: `${parts.join('')}.${stayed}`, warn };
}
