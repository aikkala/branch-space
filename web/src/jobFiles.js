// The words and sums for "Also delete files" when a closed Console tab is removed for good (see RemoveTab.jsx, and
// server/jobFiles.js for how the files are found), kept apart so they can be tested.
import { formatBytes } from './diskUse.js';
import { shortCommand } from './consoleTabs.js';

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const files = (n) => count(n, 'file', 'files');

/** "Run 2", "Runs 1 and 3", "Runs 1, 2 and 4"; "It" when the tab has only one run. */
function runsName(ns, only) {
  if (only) return 'It';
  const list = ns.length > 1 ? `${ns.slice(0, -1).join(', ')} and ${ns.at(-1)}` : `${ns[0]}`;
  return `${ns.length > 1 ? 'Runs' : 'Run'} ${list}`;
}

/**
 * The same sentence for the window opened from a version's badge in the picture (see CommitRuns.jsx): there the person
 * clicked a command, not a tab, so it says "command" for the thing (never "tab" or "job"); each time it ran stays "run".
 */
export function commandWords(text) {
  return String(text ?? '')
    .replace(/\bjobs\b/g, 'commands').replace(/\bjob\b/g, 'command').replace(/\bJob\b/g, 'Command')
    .replace(/\btab\b/g, 'command').replace(/\bTab\b/g, 'Command');
}

/**
 * The same sentence for the window opened from a version's badge in the picture (see CommitRuns.jsx): every entry there is
 * a job of the Console, so it says "job" (never "tab" or "command"); each time it ran stays "run".
 */
export function jobWords(text) {
  return String(text ?? '').replace(/\btab\b/g, 'job').replace(/\bTab\b/g, 'Job');
}

/** All files the server offers (see offer in server/jobFiles.js), those made by the job first. */
export const offered = (offer) => [...(offer?.made ?? []), ...(offer?.appeared ?? [])];

/** Which files start ticked: the ones the job was seen writing, never the others. */
export const startTicked = (offer) => new Set((offer?.made ?? []).map((f) => f.key));

/** The ticked ones among `list`, how many and how big together: { n, bytes }. */
export function ticked(list, picked) {
  const on = list.filter((f) => picked.has(f.key));
  return { n: on.length, bytes: on.reduce((sum, f) => sum + f.size, 0) };
}

/** `picked` with every file of `list` ticked (`on`) or unticked. */
export function tickAll(picked, list, on) {
  const next = new Set(picked);
  for (const f of list) {
    if (on) next.add(f.key);
    else next.delete(f.key);
  }
  return next;
}

/** "3 files, 12 MB". */
export const filesAndSize = (n, bytes) => `${files(n)}, ${formatBytes(bytes)}`;

// Why a run's files can't be offered, after "Run 2" or "It".
const NOT_RECORDED = {
  old: () => 'ran before Branch Space kept track of the files jobs make',
  missing: (many) => `${many ? 'have' : 'has'} no complete record (Branch Space may have stopped before it was saved)`,
  big: () => 'ran in a folder with too many files to compare before and after',
  slow: () => 'ran in a folder that took too long to look through before and after',
  many: (many) => `left more new files than can be listed here${many ? ' each' : ''}`,
  birth: () => 'ran on a disk that doesn\'t say when files were made, so new files can\'t be told from old ones',
  gone: () => 'ran in a folder that was gone when it ended',
  error: () => 'ran in a folder that couldn\'t be looked through completely',
};

/** Why the files of some runs aren't offered, a sentence for each reason; empty when every record is complete. */
export function notRecorded(offer) {
  const runs = offer?.runs ?? [];
  const whys = new Map();
  for (const r of runs) if (r.why) whys.set(r.why, [...(whys.get(r.why) ?? []), r.n]);
  return [...whys].map(([why, ns]) => `${runsName(ns, runs.length === 1)} ${(NOT_RECORDED[why] ?? NOT_RECORDED.error)(ns.length > 1)}, so no files of ${runs.length === 1 ? 'it' : ns.length > 1 ? 'theirs' : 'that run'} can be offered.`);
}

/** Who else was at work in the folder during which runs, a sentence for each run where someone was. */
export function othersAtWork(offer) {
  const runs = offer?.runs ?? [];
  return runs.filter((r) => !r.why && (r.others?.claude || r.others?.jobs?.length)).map((r) => {
    const jobs = r.others.jobs ?? [];
    const named = jobs.slice(0, 2).map((c) => `“${shortCommand(c, 40)}”`).join(' and ');
    const job = !jobs.length ? null : jobs.length > 2 ? `${jobs.length} other jobs (${named}, …)` : `${jobs.length === 1 ? 'another job' : 'other jobs'} (${named})`;
    const who = [job, r.others.claude ? 'Claude' : null].filter(Boolean).join(' and ');
    const plural = jobs.length > 1 || (jobs.length && r.others.claude);
    return `${who[0].toUpperCase()}${who.slice(1)} ${plural ? 'were' : 'was'} working in the same folder ${runs.length === 1 ? 'while this job ran' : `during run ${r.n}`}, so look twice at which files are whose.`;
  });
}

/** What was left out of the list although a run made it, in a sentence, or null. */
export function leftOutWords(offer) {
  const { changed = 0, tracked = 0 } = offer?.leftOut ?? {};
  const parts = [];
  if (changed) parts.push(`${files(changed)} that changed after the run that made ${changed === 1 ? 'it' : 'them'}`);
  if (tracked) parts.push(`${files(tracked)} that ${tracked === 1 ? 'is' : 'are'} tracked by git`);
  return parts.length ? `Left out: ${parts.join(', and ')}.` : null;
}

/** When there is nothing to offer: the short note to show instead of "Also delete files", or null when there are files. */
export function nothingToDelete(offer) {
  if (!offer || offered(offer).length) return null;
  const runs = offer.runs ?? [];
  if (runs.length && runs.every((r) => r.why === 'old')) {
    return `${runs.length === 1 ? 'This job' : 'These runs'} ran before Branch Space kept track of the files jobs make, so only the tab can be removed. Any files ${runs.length === 1 ? 'it' : 'they'} made stay where they are.`;
  }
  const why = notRecorded(offer);
  if (why.length) return why.join(' ');
  // (Said as what happens to the project's files, as "Remove run…" says it: they stay, nothing is deleted from them.)
  return leftOutWords(offer) ?? `Files in the project stay as they are: Branch Space found no new files from ${runs.length === 1 ? 'this job' : 'these runs'} to offer for deleting.`;
}

/** What the button that removes the tab says, with `n` files ticked. */
export const removeLabel = (n) => (n ? `Remove tab and delete ${files(n)}` : 'Remove tab');

/** Why a file was not moved to the bin, in plain words. */
export function keptWords(why) {
  return {
    changed: 'it changed after the run that made it',
    tracked: 'git tracks it',
    unsure: 'it couldn\'t be checked whether git tracks it',
    link: 'it is now reached through a link to another place',
    busy: 'a job or Claude started working in its folder',
    locked: 'Branch Space isn\'t allowed to move it',
  }[why] ?? 'the computer couldn\'t move it to the bin';
}

/**
 * How removing a tab with files went (the server's answer, see removeWithFiles in server/consoleTabs.js), in sentences:
 * { title, moved: null or what went to the bin, gone: null or how many weren't there any more, kept: null or what stayed,
 * tab: what became of the tab }.
 */
export function removedWords(res) {
  const moved = res.moved ?? [];
  const kept = res.kept ?? [];
  const bytes = moved.reduce((sum, f) => sum + f.size, 0);
  const went = (res.removed ?? []).length > 0;
  return {
    title: went ? 'Tab removed' : kept.length ? 'Some files couldn\'t be deleted' : 'The tab is still there',
    moved: moved.length ? `${filesAndSize(moved.length, bytes)}, moved to your computer's bin. You can take ${moved.length === 1 ? 'it' : 'them'} back from there. The disk space is freed only when you empty the bin.` : null,
    gone: res.gone ? `${files(res.gone)} ${res.gone === 1 ? 'wasn\'t' : 'weren\'t'} there any more.` : null,
    kept: kept.length ? `${files(kept.length)} ${kept.length === 1 ? 'was' : 'were'} left where ${kept.length === 1 ? 'it is' : 'they are'}:` : null,
    tab: went ? null : kept.length ? 'The tab is kept, so you can try again.' : 'The tab was opened again meanwhile, so it was kept.',
  };
}

// ---- the same window for files Claude made for the person (see MadeCard.jsx): they lie in a folder of their own, not in the project ----

/** Where files that aren't moved to the bin stay, in a sentence. */
export function madeStayWords(offer) {
  const n = offered(offer).length;
  const folder = String(offer?.folders?.[0] ?? '').replace(/[\\/][^\\/]*$/, '');
  return `${n === 1 ? 'Its file stays' : `Its ${files(n)} stay`} on this computer${folder ? `, in ${folder}` : ''}, but Branch Space won't list ${n === 1 ? 'it' : 'them'} any more.`;
}

/** What the button that removes them says, with `n` files ticked. */
export const madeRemoveLabel = (n) => (n ? `Remove and move ${files(n)} to the bin` : 'Remove');

/** How removing them went, as removedWords says it for a tab (the server's answer, see Deliverables.remove). */
export function madeRemovedWords(res) {
  const words = removedWords(res);
  const went = (res.removed ?? []).length > 0;
  const left = went && res.left ? ` ${files(res.left)} ${res.left === 1 ? 'stays' : 'stay'} in ${res.folder}.` : '';
  return { ...words, title: went ? 'Removed' : words.title, gone: `${words.gone ?? ''}${left}`.trim() || null, tab: went ? null : 'It is kept in Branch Space, so you can try again.' };
}
