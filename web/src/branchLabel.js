/**
 * What a branch's label in the picture says (the name, the notes after it and the small text under it) and about how
 * much room it takes, so the layout can keep other lines and badges off it. The picture (App.jsx) draws from these
 * same pieces, so what is measured here is what is drawn there.
 */
import { textWidth, newerRemoteCopy } from './layout.js';
import { unfinishedWork } from './unfinished.js';
import { detailsHint } from './touch.js';
import { branchSuggestion, branchTag } from './suggestions.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Branch names longer than this (characters) are drawn shortened in the picture, ending in "…". */
export const SHORT_NAME = 30;
/** However long the part before a name's last "/" is, the part after it keeps at least this many characters. */
const MIN_REST = 14;
/** The part before the last "/" (e.g. `origin/suggestion/`) is itself cut when longer than this. */
const MAX_PREFIX = 20;

/** A word cut at the end may run on by up to this many characters to finish the word, rather than lose it. */
const WORD_RUN_ON = 3;

/**
 * `text` cut to about `room` characters, ending in "…", at a word (-, _ or .) boundary: the word the cut falls in is
 * finished when it ends within a few characters, else dropped (cut mid-word only when no boundary is near).
 */
function cutWords(text, room) {
  if (text.length <= room) return text;
  const keep = Math.max(1, room - 1);
  const isSep = (ch) => ch === '-' || ch === '_' || ch === '.';
  let after = -1; // the first boundary at or just past the cut
  for (let i = keep; i <= keep + WORD_RUN_ON && i < text.length; i++) if (isSep(text[i])) { after = i; break; }
  const head = text.slice(0, keep);
  const before = Math.max(head.lastIndexOf('-'), head.lastIndexOf('_'), head.lastIndexOf('.'));
  const at = after >= 0 && after < text.length - 1 ? after : before >= Math.ceil(keep * 0.55) ? before : -1;
  const cut = at >= 0 ? text.slice(0, at) : head;
  return `${cut.replace(/[-_.]+$/, '')}…`;
}

/**
 * How a branch's name is drawn in the picture: as it is when it is at most about `max` characters, otherwise
 * shortened with "…". The start is kept, and for names like `suggestion/…` (or `origin/suggestion/…`) the part after
 * the last "/" keeps enough to stay readable, cut at a word boundary where possible.
 */
export function shortBranchName(name, max = SHORT_NAME) {
  const text = String(name ?? '');
  if (text.length <= max) return text;
  const slash = text.lastIndexOf('/');
  if (slash <= 0 || slash === text.length - 1) return cutWords(text, max);
  let prefix = text.slice(0, slash + 1);
  const rest = text.slice(slash + 1);
  if (prefix.length > MAX_PREFIX) prefix = `${prefix.slice(0, MAX_PREFIX - 2)}…/`;
  const shown = prefix + cutWords(rest, Math.max(max - prefix.length, MIN_REST));
  return shown.length < text.length ? shown : text;
}

/**
 * How each of `names` is drawn (a Map from name to drawn text): shortened (see shortBranchName), but never so that two
 * different branches look the same. Names whose short forms would match are given more room, up to in full.
 */
export function shortBranchNames(names, max = SHORT_NAME) {
  const all = [...new Set((names ?? []).filter((n) => n != null).map(String))];
  const room = new Map(all.map((n) => [n, max]));
  const shown = new Map(all.map((n) => [n, shortBranchName(n, max)]));
  for (;;) {
    const byText = new Map();
    for (const [n, t] of shown) byText.set(t, [...(byText.get(t) ?? []), n]);
    const clashing = [...byText.values()].filter((group) => group.length > 1).flat().filter((n) => shown.get(n) !== n);
    if (!clashing.length) return shown;
    for (const n of clashing) {
      const more = room.get(n) + 6;
      room.set(n, more);
      shown.set(n, more >= n.length ? n : shortBranchName(n, more));
    }
  }
}

/** The drawn names of the branches in the picture, worked out once for each set of branches the app is sent. */
const shownCache = new WeakMap();

/** How the branch `name` is drawn in the picture: shortened when long, yet told apart from the other branches there. */
export function shownBranchName(name, state) {
  if (name == null) return '';
  const branches = state?.branches ?? [];
  const remotes = state?.remoteBranches ?? [];
  let cached = state && typeof state === 'object' ? shownCache.get(state) : null;
  if (!cached || cached.branches !== branches || cached.remotes !== remotes) {
    cached = { branches, remotes, names: shortBranchNames([...branches.map((b) => b.name), ...remotes.map((r) => r.name)]) };
    if (state && typeof state === 'object') shownCache.set(state, cached);
  }
  if (cached.names.has(name)) return cached.names.get(name);
  // A name the app wasn't told about: shortened only when no listed branch would then look the same.
  const short = shortBranchName(name);
  return [...cached.names.values()].includes(short) ? String(name) : short;
}

/** Short label next to a branch name: how many commits it has (or adds, for non-main branches). */
export function commitCountText(count, isDefault) {
  if (isDefault) return plural(count, 'commit', 'commits');
  return count ? plural(count, 'new commit', 'new commits') : 'no new commits';
}

/** Next to a branch here: how it compares with the same branch on GitHub (null if it isn't there). */
export function remoteSyncText(name, state) {
  const r = (state.remoteBranches ?? []).filter((x) => x.branch === name).sort((a, b) => (a.remote === 'origin' ? -1 : b.remote === 'origin' ? 1 : 0))[0];
  const cmp = r && state.remoteVsLocal?.[r.name];
  if (!cmp) return null;
  const { ahead, behind } = cmp;
  if (!ahead && !behind) return { text: `· same on GitHub`, title: `${r.name} on GitHub is exactly the same as ${name} here` };
  if (behind && !ahead) {
    return { text: `· ${behind} not on GitHub`, title: `${name} here has ${plural(behind, 'commit', 'commits')} that ${r.name} on GitHub doesn't have` };
  }
  if (ahead && !behind) {
    return { text: `· GitHub has ${ahead} newer`, title: `${r.name} on GitHub has ${plural(ahead, 'commit', 'commits')} that ${name} here doesn't have yet` };
  }
  return {
    text: `· differs from GitHub`,
    title: `${name} here and ${r.name} on GitHub have both changed: ${plural(behind, 'commit', 'commits')} only here, ${plural(ahead, 'commit', 'commits')} only on GitHub`,
  };
}

/** Under a remote branch's name: how it relates to the branch of the same name here. */
export function remoteSubText(name, state) {
  const cmp = state.remoteVsLocal?.[name];
  if (!cmp?.local) return 'only on GitHub';
  if (cmp.ahead && !cmp.behind) return `${plural(cmp.ahead, 'commit', 'commits')} not in ${cmp.local} here yet`;
  if (cmp.ahead) return `differs from ${cmp.local} here`;
  return `behind ${cmp.local} here`;
}

/**
 * An open PR of this branch that can no longer be accepted as it is (null when it still fits, or there is no open PR).
 * (Not for a branch here that is only behind GitHub's copy: the check is of the older version here, while the PR on
 * GitHub has newer changes, for example the clash already fixed from another copy of the project.)
 */
export function prClashOf(name, state) {
  return state?.prVsBase?.[name]?.status === 'conflict' && !newerRemoteCopy(name, state.remoteVsLocal) ? state.prVsBase[name] : null;
}

/**
 * Whether the branch's panel already offers to fix a clash through its open PR (so the separate "Resolve with Claude"
 * under "Into <main>", which makes a branch the PR can't use, should not be offered). Only on GitHub projects, only
 * for an open PR, and only when the PR section really shows the clash fix.
 */
export function prOffersClashFix(name, state) {
  return !!state?.repo?.github && state.prs?.[name]?.state === 'open' && !!prClashOf(name, state);
}

/**
 * The small note under a branch's name saying its PR clashes, e.g. "PR #12 clashes with main — click for details"
 * ("tap" on a touch screen, see detailsHint).
 */
export function prClashText(clash) {
  return `PR #${clash.number} clashes with ${clash.against} — ${detailsHint()}`;
}

/** The small note under a branch's name about its unfinished work: "Out of usage · … — click for details" (or "tap"). */
export const unfinishedSubText = (unfinished) => `${unfinished.text} — ${detailsHint()}`;

/** The room between a branch's name row and its chips (px; see BranchChips in Linked.jsx). */
export const CHIPS_GAP = 10;

/** The longest text "Claude working · …" under a name can show (its activity is cut to 48 characters). */
const WORKING_LONGEST = `Claude working · ${'x'.repeat(48)}`;

/**
 * Every line of small text drawn under a branch's name (they share one row), mirroring the heads + labels part of the
 * picture. While Claude is working that text keeps changing, so the longest version stands in, to keep the picture
 * from jumping around.
 */
export function labelSubTexts(name, remote, state) {
  const job = state.jobs?.[name];
  const unfinished = remote ? null : unfinishedWork(job);
  const clash = prClashOf(name, state);
  const out = [];
  if (remote) out.push(remoteSubText(name, state));
  if (job?.status === 'running') out.push(WORKING_LONGEST);
  if (unfinished) out.push(unfinishedSubText(unfinished));
  if (job?.status !== 'running' && !unfinished && clash) out.push(prClashText(clash));
  if (job?.status !== 'running' && !unfinished && !clash && state.suggestions?.[name]?.status === 'thinking') out.push('Claude is thinking of ideas…');
  return out;
}

/**
 * About how wide a branch's label is on screen (px), so the layout can keep other lines out from under it: the wider of
 * its name row and the small text under it (including the note that its PR clashes). A long name counts as drawn,
 * shortened (see shownBranchName).
 * `nameRow`: only the first row (the name and the notes after it), which is what an open PR's dashed line, running
 * on along the branch's lane, has to get past; the small text under it sits below that line.
 * `chips`: how wide the chips after the name for other projects' branches are (px, see chipRow() in linked.js), so
 * the layout leaves room for them too.
 */
export function labelWidth(name, remote, state, { nameRow = false, chips = 0 } = {}) {
  let main = textWidth(shownBranchName(name, state), 13.5);
  const count = remote ? null : state.commitCounts?.[name];
  if (count != null) main += 8 + textWidth(commitCountText(count, name === state.defaultBranch), 11.5);
  const sync = remote ? null : remoteSyncText(name, state);
  if (sync) main += 8 + textWidth(sync.text, 11.5);
  const suggestion = !remote && state.customisation?.isCustomisation ? branchTag(branchSuggestion(state.customisation, name)) : null;
  if (suggestion) main += 8 + textWidth(suggestion, 11);
  if (chips > 0) main += CHIPS_GAP + chips;
  if (nameRow) return main;
  return Math.max(main, ...labelSubTexts(name, remote, state).map((t) => textWidth(t, 11.5)));
}

/** How wide the small text under a branch's name is (px; 0 when there is none), for keeping PR lines off it. */
export const labelSubWidth = (name, remote, state) => Math.max(0, ...labelSubTexts(name, remote, state).map((t) => textWidth(t, 11.5)));

/**
 * About what the small text under a branch's name says (or null), for keeping PR badges off it: the longest of the
 * lines drawn there.
 */
export function labelSubText(name, remote, state) {
  const texts = labelSubTexts(name, remote, state);
  return texts.length ? texts.reduce((a, b) => (b.length > a.length ? b : a)) : null;
}
