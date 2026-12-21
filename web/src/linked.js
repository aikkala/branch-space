// Projects this one uses ("this project uses project B"): each branch whose work used B says which branch of B it
// used (and at which version) in its side panel. A small chip beside the branch's name in the picture
// ("⇄ bike-fit: feature/x") shows only while there is something to act on: B's branch isn't in B's main line yet (the
// two go in together), or something needs a look (see depChipShows()) (see server/deps.js for what the server sends
// as `depStatus`: branch -> [{ path, name, branch, from, created, state, newCommits, unmerged, … }]).

const changes = (n) => (n === 1 ? '1 new commit' : `${n} new commits`);

const files = (n) => (n === 1 ? '1 file' : `${n} files`);

/**
 * How many unsaved files in B's own folder a task's choice of B (from the new-task form: { branch }, { create, from }
 * or { skip }) won't see: only when the task works from the branch open in that folder. `project`: B as the server
 * lists it for the form ({ open, unsaved }). 0 when there is nothing to say.
 */
export function unsavedForChoice(project, choice) {
  if (!project?.open || !project.unsaved || !choice || choice.skip) return 0;
  return (choice.create ? choice.from : choice.branch) === project.open ? project.unsaved : 0;
}

/** The notice in the new-task form when B's own folder has `count` files with changes that aren't saved yet. */
export function unsavedNotice(name, count) {
  return `${name} has changes that aren't saved yet (${files(count)}). Claude won't see them: save them in ${name} first if this task needs them.`;
}

/**
 * The words for one branch of B used by a branch here (its chip's hover text and its row in the side panel):
 * { label, note, warn, notice, title, done }. `notice` (or null):
 * B's own folder had unsaved edits Claude didn't see when the work started, and/or Claude's commands used B's own
 * folder rather than its copy. `label` is "bike-fit:
 * fix-saddle-search"; `note` (or null) says it is out of step: moved on, merged, removed. `branch`: the branch here.
 * `done`: the branch here is in this project's main line already (`dep.finished`), so its work is finished: no note
 * or warning then. When the branch used is B's main line (`dep.mainLine`), B moving on
 * is normal: it is only mentioned calmly in `title`, never as a warning.
 */
export function depText(dep, { branch = 'this branch', project = 'this project' } = {}) {
  const { name } = dep;
  const label = `${name}: ${dep.branch}`;
  const mainLine = dep.mainLine ?? (!!dep.defaultBranch && dep.branch === dep.defaultBranch);
  const done = !!dep.finished && dep.state !== 'in-use';
  const theirMain = dep.defaultBranch ?? 'main line';
  // The exact version used (where B's branch was when Claude last worked with it).
  const at = dep.sha ? `, as it was at version ${dep.sha.slice(0, 7)}` : '';
  const title = [
    dep.created
      ? `The task on ${branch} made a new branch of ${name}, ${dep.branch}${dep.from ? ` (from ${dep.from})` : ''}, and used it${at}.`
      : mainLine
        ? `The task on ${branch} used ${name}'s main line (${dep.branch})${at}.`
        : `The task on ${branch} used ${name}'s branch ${dep.branch}${at}.`,
    `Claude had its own copy of ${name} for it, so ${name}'s own folder was left as it was.`,
  ];
  if (done) title.push(`${branch} is in ${project}'s main line now, so its work with ${name} is finished.`);
  let note = null;
  let warn = false;
  switch (dep.state) {
    case 'in-use':
      title.push(`Claude is working with it right now.`);
      break;
    case 'moved':
      // Finished work won't be picked up again, so B moving on since doesn't matter.
      if (done) break;
      if (mainLine) {
        title.push(`${name}'s main line has ${dep.newCommits ? changes(dep.newCommits) : 'changed'} since Claude worked with it.`);
        break;
      }
      note = dep.newCommits ? `${changes(dep.newCommits)} since` : 'changed since';
      warn = true;
      title.push(
        `${dep.branch} has ${dep.newCommits ? changes(dep.newCommits) : 'changed'} since Claude last worked with it, so ${branch} may not fit what is in ${name} now.`,
      );
      break;
    case 'merged':
      if (!done) note = `in ${name}'s ${theirMain} now`;
      title.push(`Its work has been put into ${name}'s ${theirMain} since.`);
      break;
    case 'gone':
      if (!done) {
        note = 'branch removed';
        warn = true;
      }
      title.push(`${name} has no branch called ${dep.branch} any more.`);
      break;
    case 'missing':
      if (!done) {
        note = "can't be found";
        warn = true;
      }
      title.push(`${name} isn't in ${dep.path} any more.`);
      break;
    default:
      break;
  }
  if (dep.unsavedIn) {
    if (!done) {
      note ??= 'unsaved changes left';
      warn = true;
    }
    title.push(`Claude left changes to ${name} that couldn't be saved on a branch; they are still in ${dep.unsavedIn}.`);
  }
  // B's own folder had edits that weren't saved when the work started: the copy Claude got didn't have them.
  const notices = [];
  if (dep.ownUnsaved > 0) notices.push(`${name} had changes that weren't saved yet (${files(dep.ownUnsaved)}) when Claude started, so Claude didn't see them.`);
  // Claude's commands named B's own folder, not its copy (e.g. through a package installed from there).
  if (dep.touchedOwn > 0) {
    notices.push(
      `Claude ran ${dep.touchedOwn === 1 ? 'a command' : `${dep.touchedOwn} commands`} in or on ${name}'s own folder rather than its copy. ` +
        `Have a look at ${name} to check nothing there changed that you didn't expect.`,
    );
  }
  const notice = notices.length ? notices.join(' ') : null;
  if (notice) title.push(notice);
  if (dep.unmerged && dep.state !== 'gone' && dep.state !== 'missing') {
    title.push(
      done
        ? `${dep.branch} has work that isn't in ${name}'s ${theirMain} yet: bring it in there too, so ${project} and ${name} stay in step.`
        : `${dep.branch} has work that isn't in ${name}'s ${theirMain} yet: bring both in together, so ${project} and ${name} stay in step.`,
    );
  }
  return { label, note, warn, notice, title: title.join('\n'), done };
}

/**
 * Warnings for "Merge these branches?": `source` worked with a branch of another project that isn't in that
 * project's main line yet. Only when merging into this project's main line (`defaultBranch`).
 */
export function depMergeWarnings(source, target, { depStatus = {}, defaultBranch } = {}) {
  if (target !== defaultBranch) return [];
  return (depStatus[source] ?? [])
    .filter((d) => d.unmerged && d.state !== 'gone' && d.state !== 'missing')
    .map(
      (d) =>
        `${source} uses ${d.name}'s branch ${d.branch}, which isn't in ${d.name}'s ${d.defaultBranch ?? 'main line'} yet. ` +
        `Merge that one in ${d.name} too, or ${target} here may expect changes ${d.name}'s ${d.defaultBranch ?? 'main line'} doesn't have.`,
    );
}

/** How many colours linked projects take turns with (`--c-dep-1` … in styles.css). */
export const DEP_COLOURS = 6;

/**
 * Which colour (1 … DEP_COLOURS) a linked project's chips and name get, so each project has its own. It follows the
 * project's place in this project's list of linked ones (`links`: [{ path }]), so it stays the same from branch to
 * branch and from one visit to the next; a project not in the list (no longer linked) comes after the listed ones.
 */
export function depColour(path, links = [], others = []) {
  let i = links.findIndex((l) => l.path === path);
  if (i < 0) {
    const extra = [...new Set(others.filter((p) => !links.some((l) => l.path === p)))];
    i = links.length + Math.max(0, extra.indexOf(path));
  }
  return (i % DEP_COLOURS) + 1;
}

const isMainLine = (dep) => dep.mainLine ?? (!!dep.defaultBranch && dep.branch === dep.defaultBranch);

/**
 * Whether a branch's use of another project's branch gets a chip beside its name: only while there is something to
 * act on. That is while B's branch isn't in B's main line yet (`unmerged`: the two go in together), or while the words
 * for it warn or point something out (moved on, removed, missing, unsaved changes left, B's own folder touched; see
 * depText()). Once the branch here is finished (in this project's main line), only B's branch still waiting to go in
 * keeps the chip; when B's side is merged too, or was B's main line all along, the chip goes. Using B's main line, as
 * most tasks do, gets no chip unless something needs a look.
 */
export function depChipShows(dep) {
  const lost = dep.state === 'gone' || dep.state === 'missing';
  const waiting = !!dep.unmerged && !lost && !isMainLine(dep);
  const { warn, notice, done } = depText(dep);
  if (done) return waiting;
  return waiting || warn || !!notice;
}

/**
 * The chips beside branch `branch`'s name for the other projects' branches it goes together with: one for each use
 * worth a chip (see depChipShows()), then one if it was made for another project's branch (see withMadeFor(), which
 * leaves it out once both are in). `state`: the page's state ({ depStatus, madeFor, vsDefault, links, repo }).
 * Returns [{ key, branch, dep, label, note, warn, done, title, colour, openId }]: `dep` as DepLineMenu takes it (`madeFor:
 * true` for a made-for mark), `label` e.g. "⇄ bike-fit: feature/x" or "made for bike-fit: feature/x" ("⚠ …" when it
 * warns), `note` its short state or null ("3 new commits since"), `done` the branch here is in this project's main
 * line already (drawn quieter), `title` the hover text.
 */
export function depChips(branch, state = {}) {
  const mergedHere = (b) => state.vsDefault?.[b]?.status === 'merged';
  const all = withMadeFor(state.depStatus ?? {}, state.madeFor ?? {}, { mergedHere });
  const paths = Object.values(all).flat().map((d) => d.path);
  const project = state.repo?.name ?? 'this project';
  const links = state.links ?? [];
  return (all[branch] ?? []).filter((d) => d.madeFor || depChipShows(d)).map((dep) => {
    const colour = depColour(dep.path, links, paths);
    if (dep.madeFor) {
      const t = madeForText(dep, { branch, project, merged: mergedHere(branch) });
      const click = dep.state === 'unknown' ? 'Click to hide these chips.' : `Click to look at ${dep.branch} in ${dep.name}.`;
      return { key: `${branch}\u0000for\u0000${dep.path ?? dep.name}`, branch, dep, label: `${t.warn ? '⚠ ' : ''}made for ${dep.name}: ${dep.branch}`, note: t.note, warn: t.warn, done: mergedHere(branch) || !!dep.finishedHere, title: `${t.title}\n${click}`, colour, openId: dep.openId ?? null };
    }
    const t = depText(dep, { branch, project });
    return {
      key: `${branch}\u0000uses\u0000${dep.path}`,
      branch,
      dep,
      label: `${t.warn ? '⚠' : '⇄'} ${dep.name}: ${dep.branch}`,
      note: t.note,
      warn: t.warn,
      done: t.done,
      title: `${t.title}\nClick to look at ${dep.name}, or to say ${branch} doesn't use it.`,
      colour,
      openId: links.find((l) => l.path === dep.path)?.openId ?? null,
    };
  });
}

/** The size of the text in a chip (px), and the room around it. */
const CHIP_FONT = 10.5;
const CHIP_PAD = 14;
const CHIP_GAP = 6;
/** How wide (px) a branch's chips may be together before they fold into one chip with a count. */
export const CHIP_ROW_MAX = 440;
export const CHIP_ROW_MAX_PHONE = 170;

/**
 * About how wide one chip with these words is (px), estimated a little generously, like the branch labels (see
 * textWidth in layout.js); the chips drawn are measured (see BranchChips).
 */
export const chipWidth = (label) => String(label ?? '').length * CHIP_FONT * 0.62 + CHIP_PAD;
export { CHIP_PAD, CHIP_GAP };

/**
 * How a branch's chips are laid out beside its name: each chip with its `x` (from the start of the row) and `width`,
 * and the row's whole `width` (0 when there are none). Several chips wider together than `max` fold into one chip
 * with a count ("⇄ 3 linked branches", `collapsed: true`, with the chips in `chips`), a warning when one of them is,
 * in their colour when they all share one.
 */
export function chipRow(chips = [], { max = CHIP_ROW_MAX } = {}) {
  if (!chips.length) return { chips: [], width: 0 };
  let shown = chips;
  const whole = chips.reduce((w, c) => w + chipWidth(c.label), 0) + CHIP_GAP * (chips.length - 1);
  if (chips.length > 1 && whole > max) {
    const colours = new Set(chips.map((c) => c.colour));
    shown = [{
      key: `${chips[0].branch}\u0000all`,
      branch: chips[0].branch,
      collapsed: true,
      chips,
      label: `${chips.some((c) => c.warn) ? '⚠' : '⇄'} ${chips.length} linked branches`,
      warn: chips.some((c) => c.warn),
      colour: colours.size === 1 ? chips[0].colour : null,
      title: `${chips.map((c) => c.label.replace(/^[⇄⚠] /, '')).join('\n')}\nClick to pick one.`,
    }];
  }
  let x = 0;
  const placed = shown.map((c) => {
    const width = chipWidth(c.label);
    const out = { ...c, x, width };
    x += width + CHIP_GAP;
    return out;
  });
  return { chips: placed, width: x - CHIP_GAP };
}

/**
 * What clicking a chip offers (see DepLineMenu): `dep` the other project's branch, `branch` the branch here,
 * `openId` the other project's id if it is open in Branch Space. Returns { heading, choices: [{ id, label, hint }] }.
 */
export function depChoices(dep, { branch, openId = null } = {}) {
  const gone = dep.state === 'gone' || dep.state === 'missing';
  const madeFor = !!dep.madeFor;
  const where = openId ? 'in a new tab' : 'in Branch Space, in a new tab';
  const choices = [];
  if (dep.state !== 'missing' && dep.state !== 'unknown') {
    if (!gone) choices.push({ id: 'branch', label: `Look at ${dep.branch} in ${dep.name}`, hint: `Opens ${dep.name} ${where}, with its branch ${dep.branch} picked.` });
    choices.push({ id: 'project', label: `Open ${dep.name}`, hint: `Opens ${dep.name} ${where}.` });
  }
  choices.push({
    id: 'hide',
    label: 'Hide these chips',
    hint: "Stops showing the chips for other projects' branches beside branch names. You can turn them back on in Settings, under Project.",
  });
  if (!madeFor && dep.state !== 'in-use') {
    choices.push({
      id: 'unuse',
      label: `${branch} doesn't use ${dep.name}`,
      hint: `Takes this chip away. Claude's work on ${branch} and on ${dep.name} stays as it is.`,
    });
  }
  return { heading: madeFor ? `${branch} was made for ${dep.name}'s branch ${dep.branch}` : `${branch} used ${dep.name}'s branch ${dep.branch}`, choices };
}

/** The address of another project's page with one of its branches picked (see branchToShow). */
export function branchPage(page, branch) {
  return `${page}?branch=${encodeURIComponent(branch)}`;
}

/** The branch a page was asked to show (`?branch=…` in its address, see branchPage), or null. */
export function branchToShow(search = '') {
  const b = new URLSearchParams(search).get('branch');
  return b ? b : null;
}

// (Still stored under the name of the lines the chips replaced, so a choice made for those carries over.)
const SHOW_CHIPS_EVENT = 'branch-space-show-dep-lines';
const showChipsKey = (projectId) => `branch-space:show-dep-lines:${projectId ?? ''}`;

/** Whether the chips for other projects' branches are shown in a project (on unless turned off; kept in this browser, per project). */
export function loadShowDepChips(projectId) {
  try {
    return globalThis.localStorage?.getItem(showChipsKey(projectId)) !== '0';
  } catch {
    return true;
  }
}

export function saveShowDepChips(projectId, on) {
  try {
    globalThis.localStorage?.setItem(showChipsKey(projectId), on ? '1' : '0');
  } catch {
    /* private mode etc.: only this page */
  }
  globalThis.window?.dispatchEvent(new CustomEvent(SHOW_CHIPS_EVENT, { detail: { projectId, on: !!on } }));
}

export { SHOW_CHIPS_EVENT as SHOW_DEP_CHIPS_EVENT };

/*
 * "Made for": the other way round. A branch here that a task in another project made (see markMadeFor() in
 * server/deps.js) says which project and branch it was made for, so the person knows why it is here and that the two
 * go in together. `mark`: { path, name, branch, task, state, merged, defaultBranch, openId } (state's `madeFor`).
 */

/**
 * The words for a branch here made for a task in another project: { label, note, warn, done, title }. `label` is the
 * side panel's ("bike-fit · fix-saddle-height"); `title` is also its chip's hover text (see depChips()). `merged`: the branch here is in this project's main line already.
 */
export function madeForText(mark, { branch = 'this branch', project = 'this project', merged = false } = {}) {
  const { name } = mark;
  const theirMain = mark.defaultBranch ?? 'main line';
  // (The branch here counts as in once the server says so too, e.g. a PR accepted on GitHub.)
  const hereIn = merged || !!mark.finishedHere;
  const title = [`Claude made ${branch} while working on ${name}'s branch ${mark.branch}${mark.task ? `: “${mark.task}”` : '.'}`];
  let note = null;
  let warn = false;
  if (mark.state === 'unknown' && mark.several) {
    title.push(`More than one project on this computer is called ${name}, so Branch Space can't tell which one ${mark.branch} belongs to.`);
  } else if (mark.state === 'unknown') {
    title.push(`There is no project called ${name} on this computer that Branch Space knows of, so it can't say how ${mark.branch} is doing there. Open ${name} in Branch Space once to see it.`);
  } else if (mark.state === 'missing') {
    title.push(`${name} isn't in ${mark.path} any more.`);
  } else if (mark.state === 'gone') {
    note = `${mark.branch} removed in ${name}`;
    title.push(`${name} has no branch called ${mark.branch} any more.`);
  } else if (mark.merged) {
    note = `in ${name}'s ${theirMain}`;
    title.push(`${mark.branch} is in ${name}'s ${theirMain} now.`);
    if (!hereIn) {
      warn = true;
      note = `in ${name}'s ${theirMain}: merge this too`;
      title.push(`${name} may now expect these changes: merge ${branch} into ${project}'s main line too, so the two stay in step.`);
    }
  } else {
    title.push(`The two go in together: merge ${mark.branch} in ${name} along with ${branch} here.`);
  }
  const done = hereIn && !!mark.merged;
  return { label: `${name} · ${mark.branch}`, note, warn, done, title: title.join('\n') };
}

/**
 * Warnings for "Merge these branches?" for a branch made for another project's branch that isn't in that project's
 * main line yet. Only when merging into this project's main line (`defaultBranch`).
 */
export function madeForMergeWarnings(source, target, { madeFor = {}, defaultBranch } = {}) {
  const m = madeFor[source];
  if (target !== defaultBranch || !m || m.state !== 'ok' || m.merged) return [];
  return [
    `${source} was made for ${m.name}'s branch ${m.branch}, which isn't in ${m.name}'s ${m.defaultBranch ?? 'main line'} yet. ` +
      `Merge that one in ${m.name} too, so the two projects stay in step.`,
  ];
}

/**
 * `depStatus` with each branch made for another project's branch (`madeFor`, see above) added as one more entry of
 * that branch, marked `madeFor: true`, so it gets its chip like the others (see depChips()). Once both are in their
 * main lines (`finishedHere` from the server, or `mergedHere(branch)`), there is nothing left to do together, so it
 * is left out; the side panel still says what the branch was made for.
 */
export function withMadeFor(depStatus = {}, madeFor = {}, { mergedHere = () => false } = {}) {
  const out = { ...depStatus };
  for (const [branch, mark] of Object.entries(madeFor ?? {})) {
    if (mark.merged && (mark.finishedHere || mergedHere(branch))) continue;
    out[branch] = [...(out[branch] ?? []), { ...mark, madeFor: true }];
  }
  return out;
}
