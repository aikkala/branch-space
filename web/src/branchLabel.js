/**
 * What a branch's label in the picture says (the name, the notes after it and the small text under it) and about how
 * much room it takes, so the layout can keep other lines and badges off it. The picture (App.jsx) draws from these
 * same pieces, so what is measured here is what is drawn there.
 */
import { textWidth, newerRemoteCopy } from './layout.js';
import { unfinishedWork } from './unfinished.js';
import { prTagFor } from './forkPrs.js';
import { branchSuggestion, branchTag } from './suggestions.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Short label next to a branch name: how many commits it has (or adds, for non-main branches). */
export function commitCountText(count, isDefault) {
  if (isDefault) return plural(count, 'change', 'changes');
  return count ? plural(count, 'new change', 'new changes') : 'no new changes';
}

/** Next to a branch here: how it compares with the same branch on GitHub (null if it isn't there). */
export function remoteSyncText(name, state) {
  const r = (state.remoteBranches ?? []).filter((x) => x.branch === name).sort((a, b) => (a.remote === 'origin' ? -1 : b.remote === 'origin' ? 1 : 0))[0];
  const cmp = r && state.remoteVsLocal?.[r.name];
  if (!cmp) return null;
  const { ahead, behind } = cmp;
  if (!ahead && !behind) return { text: `· same on GitHub`, title: `${r.name} on GitHub is exactly the same as ${name} here` };
  if (behind && !ahead) {
    return { text: `· ${behind} not on GitHub`, title: `${name} here has ${plural(behind, 'change', 'changes')} that ${r.name} on GitHub doesn't have` };
  }
  if (ahead && !behind) {
    return { text: `· GitHub has ${ahead} newer`, title: `${r.name} on GitHub has ${plural(ahead, 'change', 'changes')} that ${name} here doesn't have yet` };
  }
  return {
    text: `· differs from GitHub`,
    title: `${name} here and ${r.name} on GitHub have both changed: ${plural(behind, 'change', 'changes')} only here, ${plural(ahead, 'change', 'changes')} only on GitHub`,
  };
}

/** Under a remote branch's name: how it relates to the branch of the same name here. */
export function remoteSubText(name, state) {
  const cmp = state.remoteVsLocal?.[name];
  if (!cmp?.local) return 'only on GitHub';
  if (cmp.ahead && !cmp.behind) return `${plural(cmp.ahead, 'change', 'changes')} not in ${cmp.local} here yet`;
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

/** The small note under a branch's name saying its PR clashes, e.g. "PR #12 clashes with main — click for details". */
export function prClashText(clash) {
  return `PR #${clash.number} clashes with ${clash.against} — click for details`;
}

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
  if (unfinished) out.push(`${unfinished.text} — click for details`);
  if (job?.status !== 'running' && !unfinished && clash) out.push(prClashText(clash));
  if (job?.status !== 'running' && !unfinished && !clash && state.suggestions?.[name]?.status === 'thinking') out.push('Claude is thinking of ideas…');
  return out;
}

/**
 * About how wide a branch's label is on screen (px), so the layout can keep other lines out from under it: the wider of
 * its name row and the small text under it (including the note that its PR clashes).
 * `nameRow`: only the first row (the name and the notes after it), which is what an open PR's dashed line, running
 * on along the branch's lane, has to get past; the small text under it sits below that line.
 */
export function labelWidth(name, remote, state, { nameRow = false } = {}) {
  let main = textWidth(name, 13.5);
  const count = remote ? null : state.commitCounts?.[name];
  if (count != null) main += 8 + textWidth(commitCountText(count, name === state.defaultBranch), 11.5);
  const sync = remote ? null : remoteSyncText(name, state);
  if (sync) main += 8 + textWidth(sync.text, 11.5);
  const prTag = prTagFor(name, { openPrs: state.openPrs, prs: state.prs });
  if (prTag != null) main += 8 + textWidth(`PR #${prTag}`, 11);
  const suggestion = !remote && state.customisation?.isCustomisation ? branchTag(branchSuggestion(state.customisation, name)) : null;
  if (suggestion) main += 8 + textWidth(suggestion, 11);
  if (nameRow) return main;
  return Math.max(main, ...labelSubTexts(name, remote, state).map((t) => textWidth(t, 11.5)));
}

/**
 * About what the small text under a branch's name says (or null), for keeping PR badges off it: the longest of the
 * lines drawn there.
 */
export function labelSubText(name, remote, state) {
  const texts = labelSubTexts(name, remote, state);
  return texts.length ? texts.reduce((a, b) => (b.length > a.length ? b : a)) : null;
}
