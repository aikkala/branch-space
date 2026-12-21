// Projects this one uses ("this project uses project B"): each branch whose work used B says which branch of B it
// used (and at which version) in its side panel. A faint line drifting in from space to that branch is drawn only
// when that is worth seeing in the picture: B's branch is not its main line (work spread over both projects, which
// has to go in together), or something needs a look (see depDrawsLine()) (see server/deps.js for what
// the server sends as `depStatus`: branch -> [{ path, name, branch, from, created, state, newCommits, unmerged, … }]).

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
 * The words for one branch of B used by a branch here: { label, note, warn, notice, title, done }. `notice` (or null):
 * B's own folder had unsaved edits Claude didn't see when the work started, and/or Claude's commands used B's own
 * folder rather than its copy. `label` is "bike-fit:
 * fix-saddle-search"; `note` (or null) says it is out of step: moved on, merged, removed. `branch`: the branch here.
 * `done`: the branch here is in this project's main line already (`dep.finished`), so its work is finished: no note
 * or warning then, and its line is drawn faded. When the branch used is B's main line (`dep.mainLine`), B moving on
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

/**
 * Whether the use of another project's branch gets a line in the picture: when it isn't that project's main line
 * (the work goes with a branch there, which has to be merged too), or when the words for it warn or point something
 * out (see depText()). Using the main line, as most tasks do, shows only in the branch's side panel.
 */
export function depDrawsLine(dep) {
  const mainLine = dep.mainLine ?? (!!dep.defaultBranch && dep.branch === dep.defaultBranch);
  if (!mainLine) return true;
  const { warn, notice } = depText(dep);
  return warn || !!notice;
}

/**
 * One faint line per branch here and project it used (only the uses worth a line, see depDrawsLine()); also one for
 * each branch here made for another project's branch (entries with `madeFor`, see withMadeFor()), always drawn. `lines`: the layout's lines ({ name, remote, tip: { x, y } });
 * `depStatus`: see above. Returns [{ key, branch, tip, dep, slot, group, groups }]: `slot` is the dep's place among
 * the branch's own (so two lines to one branch don't overlap); lines for the same branch of the same project share
 * a `group` (0, 1, …), so they come from the same place in space; `groups` is how many there are.
 */
export function depLines(lines, depStatus = {}) {
  const out = [];
  const groups = [];
  for (const l of lines) {
    if (!l.name || l.remote || !l.tip) continue;
    (depStatus[l.name] ?? []).filter((d) => d.madeFor || depDrawsLine(d)).forEach((dep, slot) => {
      const key = `${dep.path}\u0000${dep.branch}`;
      let group = groups.indexOf(key);
      if (group < 0) group = groups.push(key) - 1;
      out.push({ key: `${l.name}\u0000${dep.path}`, branch: l.name, tip: l.tip, dep, slot, group });
    });
  }
  return out.map((d) => ({ ...d, groups: groups.length }));
}

/** How many colours linked projects' lines take turns with (`--c-dep-1` … in styles.css). */
export const DEP_COLOURS = 6;

/**
 * Which colour (1 … DEP_COLOURS) a linked project's lines and name get, so each project has its own. It follows the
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

/**
 * Where a group's lines come from, in screen coordinates: high up, to the right of the branches they go to
 * (`touches`: their touch points). Groups are spread out sideways.
 */
export function depOrigin(touches, group = 0) {
  const x = Math.max(...touches.map((t) => t.x));
  return { x: x + 220 + group * 130, y: -20 };
}

/** The point near a branch's end dot where the `slot`-th line touches it (screen coordinates). */
export function depTouch(tip, slot = 0) {
  return { x: tip.x, y: tip.y - 24 - slot * 7 };
}

/** The point `t` (0 to 1) of the way along a curve from `p0` to `p3` with handles `p1`, `p2`. */
function along(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

/**
 * The shape of one line: from `origin` (in space) curving down to `touch`, where it ends.
 * Returns { d, label, near } (`label`: a point high on the curve; `near`: a point on it close to the branch, where
 * its words go, beside the line rather than far up in space).
 */
export function depGeometry(origin, touch) {
  const c1 = { x: origin.x - 10, y: Math.max(origin.y + 40, touch.y - 140) };
  const c2 = { x: touch.x + 90, y: touch.y };
  const d = `M${origin.x},${origin.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${touch.x},${touch.y}`;
  return { d, label: along(origin, c1, c2, touch, 0.3), near: along(origin, c1, c2, touch, 0.72) };
}

/**
 * Where one line's words ("bike-fit: fix-saddle-search") go: just right of the line near the branch it goes to.
 * Several lines to one branch (`slot`) get their words one above the other. `top`: keep them below it (the top bar).
 */
export function depWordsAt(geo, slot = 0, top = 72) {
  return { x: geo.near.x + 8, y: Math.max(geo.near.y - 4 - slot * 14, top) };
}

/**
 * What clicking a line offers (see the menu in App.jsx): `dep` the other project's branch, `branch` the branch here,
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
    label: 'Hide these lines',
    hint: 'Stops drawing the lines from other projects. You can turn them back on in Settings, under Project.',
  });
  if (!madeFor && dep.state !== 'in-use') {
    choices.push({
      id: 'unuse',
      label: `${branch} doesn't use ${dep.name}`,
      hint: `Takes this line away. Claude's work on ${branch} and on ${dep.name} stays as it is.`,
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

const SHOW_LINES_EVENT = 'branch-space-show-dep-lines';
const showLinesKey = (projectId) => `branch-space:show-dep-lines:${projectId ?? ''}`;

/** Whether the lines to linked projects are drawn in a project (on unless turned off; kept in this browser, per project). */
export function loadShowDepLines(projectId) {
  try {
    return globalThis.localStorage?.getItem(showLinesKey(projectId)) !== '0';
  } catch {
    return true;
  }
}

export function saveShowDepLines(projectId, on) {
  try {
    globalThis.localStorage?.setItem(showLinesKey(projectId), on ? '1' : '0');
  } catch {
    /* private mode etc.: only this page */
  }
  globalThis.window?.dispatchEvent(new CustomEvent(SHOW_LINES_EVENT, { detail: { projectId, on: !!on } }));
}

export { SHOW_LINES_EVENT as SHOW_DEP_LINES_EVENT };

/*
 * "Made for": the other way round. A branch here that a task in another project made (see markMadeFor() in
 * server/deps.js) says which project and branch it was made for, so the person knows why it is here and that the two
 * go in together. `mark`: { path, name, branch, task, state, merged, defaultBranch, openId } (state's `madeFor`).
 */

/**
 * The words for a branch here made for a task in another project: { tag, label, note, warn, title }. `tag` is the
 * short one beside the branch's name in the picture ("made for bike-fit"); `label` the side panel's
 * ("bike-fit · fix-saddle-height"). `merged`: the branch here is in this project's main line already.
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
  return { tag: `made for ${name}`, label: `${name} · ${mark.branch}`, line: `for ${name}: ${mark.branch}`, note, warn, done, title: title.join('\n') };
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
 * that branch, marked `madeFor: true`, so the picture draws its line like the others (see depLines()). Once both are
 * in their main lines (`finishedHere` from the server, or `mergedHere(branch)`), there is nothing left to do together,
 * so that line is left out; the side panel still says what the branch was made for.
 */
export function withMadeFor(depStatus = {}, madeFor = {}, { mergedHere = () => false } = {}) {
  const out = { ...depStatus };
  for (const [branch, mark] of Object.entries(madeFor ?? {})) {
    if (mark.merged && (mark.finishedHere || mergedHere(branch))) continue;
    out[branch] = [...(out[branch] ?? []), { ...mark, madeFor: true }];
  }
  return out;
}
