import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { nodePrompt, withoutNodeModules } from './nodeInstall.js';
import { bringAlong, broughtPrompt, releaseBroughtAlong } from './bringAlong.js';
import { findLinks, linkLines, namesOwnFolder } from './depLinks.js';
import { depEnvLine } from './projectEnv.js';
import { depToolsPrompt, projectTools } from './toolchains.js';
import { branchSlug } from './branchFolder.js';

export { findLinks, linkLines, namesOwnFolder };

/**
 * Projects a task works against ("this project uses project B", see links.js), one copy per task.
 *
 * When a task is made, the person picks, for each project this one uses, which branch of it the task works against
 * (its main line unless they pick another): an existing branch or a new branch made from one (for tasks that change B too; it gets the
 * task's own branch name when the task starts). The choice is kept on the task as `deps`:
 *   [{ path, branch }]                   an existing branch of the project in folder `path`
 *   [{ path, from, create: true }]       a new branch, made from `from`
 *   [{ path, skip: true }]               the task doesn't use that project at all: Claude gets no copy of it
 *
 * When Claude starts, each one gets its own folder (a git worktree of B) under the job's data folder, so B's own
 * folder, the one the person uses, is never switched to another branch, and tasks running side by side never get in
 * each other's way. A branch can only be open in one folder at a time, so a branch that is already open somewhere
 * (e.g. main in B's own folder) gets a copy of its latest version that isn't on the branch ("detached"); Claude is
 * told to make a branch there first if it needs to change B. B's main line always gets a detached copy, open
 * elsewhere or not, so nothing is ever committed straight onto it: changes Claude makes there end up on a new branch
 * (named after the task's branch if Claude didn't make one), which the picture then shows like any branch made for
 * the work, to be merged in B along with the branch here. When Claude is done, anything left uncommitted there is
 * saved, the copy is removed, and the job remembers which branch of B it used and where that branch was, so the
 * picture can say when B has moved on since (see depStatus()).
 *
 * A job's `deps`: [{ path, name, branch, created, from, copy, detached, startSha, seenSha, hadOwn, ownUnsaved, links,
 * touchedOwn, env }]. `links`: what in this project points at B's own folder (see withLinks()); `touchedOwn`: how many
 * of Claude's commands named B's own folder instead of the copy; `env`: how B's code runs (see projectEnv.js).
 *
 * Like this project's own copy, each copy only holds what git keeps. Files and folders kept out of git on purpose
 * (.env, data folders, installed packages) are brought into it as chosen for that project (`bringAlongFor(path)`: its
 * own Branch Space list, else the one set for it in this project, see linkedBringAlong() in bringAlong.js), never
 * overwriting what is there, and taken out again before the copy is saved and removed, as for the main copy.
 *
 * The copies are made from B's saved history only, so edits in B's own folder that aren't saved (committed) yet are
 * not in them. When the task works from the branch that is open in B's own folder and that folder has such edits,
 * the person is told so (`ownUnsaved`: how many files; see ownFolder() and unsavedFor()). It is a warning only.
 */

/** Turn what the browser sent into a clean list of choices, only for linked projects (`linked`: their folders). */
export function cleanChoices(raw, linked) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const c of raw) {
    if (!c || typeof c.path !== 'string') continue;
    const p = path.resolve(c.path);
    if (!linked.includes(p) || out.some((o) => o.path === p)) continue;
    if (c.skip) {
      out.push({ path: p, skip: true });
    } else if (c.create) {
      const from = String(c.from ?? '').trim();
      if (from) out.push({ path: p, from, create: true });
    } else {
      const branch = String(c.branch ?? '').trim();
      if (branch) out.push({ path: p, branch });
    }
  }
  return out;
}

/**
 * The choices for the projects this one uses, for a task: the ones it made a choice for, and for a project it said
 * nothing about (a task added from a chat, an idea or an issue) that project's main line. Ticking a project as one
 * this one uses means tasks usually need it, so they get it unless they said they don't use it (`skip`). A project
 * whose folder can't be found, or that has no main line, is left out of the ones the task said nothing about.
 */
export async function choicesFor(choices, linked) {
  const out = [];
  for (const p of linked) {
    const own = (choices ?? []).find((c) => path.resolve(c.path) === p);
    if (own) {
      if (!own.skip) out.push(own);
      continue;
    }
    const repo = new Repo(p);
    if (!(await isProject(repo))) continue;
    const main = await mainOf(repo);
    if (main) out.push({ path: p, branch: main });
  }
  return out;
}

/**
 * What B's own folder has open: { open, unsaved }. `open`: the branch it is on (null when on a bare commit or not a
 * project); `unsaved`: how many tracked files there have edits that aren't committed yet (see Repo.unsavedCount()). New
 * files git doesn't track don't count: they are mostly output or data folders, and warning about them every time would
 * drown out the edits Claude really won't see.
 */
export async function ownFolder(folder) {
  const repo = new Repo(path.resolve(folder));
  if (!(await isProject(repo))) return { open: null, unsaved: 0 };
  const { stdout } = await repo.run(['symbolic-ref', '-q', '--short', 'HEAD'], { allowFail: true });
  const open = stdout.trim() || null;
  return { open, unsaved: open ? await repo.unsavedCount() : 0 };
}

/**
 * How many unsaved files in B's own folder Claude won't see for a task's `choice` of B (see cleanChoices()): only
 * when the task works from the branch open in that folder (a new branch counts as working from the one it is made
 * from). `own`: see ownFolder(). 0 when there is nothing to warn about.
 */
export function unsavedFor(choice, own) {
  if (!choice || choice.skip || !own?.open) return 0;
  const used = choice.create ? choice.from : choice.branch;
  return used === own.open ? own.unsaved || 0 : 0;
}

/** `repo`'s main line (null when it can't be told). */
async function mainOf(repo) {
  return repo.defaultBranch(await repo.branches()).catch(() => null);
}

async function isProject(repo) {
  if (!fs.existsSync(repo.path)) return false;
  const { code } = await repo.run(['rev-parse', '--git-dir'], { allowFail: true });
  return code === 0;
}

/** Where the copies of the projects a job on `branch` uses go. */
export function copiesFolder(dataDir, branch) {
  return path.join(dataDir, 'deps', branchSlug(branch));
}

/** A branch name in `repo` like `wanted` that isn't taken yet. */
async function freeName(repo, wanted) {
  let name = wanted;
  for (let i = 2; await repo.branchExists(name); i++) name = `${wanted}-${i}`;
  return name;
}

/**
 * Open a copy of `branch` of `repo` in `copy`: on the branch itself if it is free, else detached at its tip. `detach`:
 * always detached (for that project's main line, which only the person changes, by merging into it).
 */
async function openCopy(repo, branch, copy, { detach = false } = {}) {
  fs.rmSync(copy, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  await repo.run(['worktree', 'prune'], { allowFail: true }); // forget folders that were deleted by hand
  const busy = detach || (await repo.worktrees()).some((w) => w.branch === branch);
  if (!busy) {
    const { code } = await repo.run(['worktree', 'add', copy, branch], { allowFail: true });
    if (code === 0) return { detached: false };
  }
  await repo.run(['worktree', 'add', '--detach', copy, `refs/heads/${branch}`]);
  return { detached: true };
}

/**
 * Make the copies for a job on `branch` (this project's branch name, also used for new branches of the other
 * projects). `choices`: see choicesFor(). Returns the job's `deps`. If one can't be made, the ones made so far are
 * removed again and the error is thrown.
 */
/** Bring the chosen items for the project in `dep.path` into its copy (see bringAlong.js); never fails the job. */
async function bringInto(dep, bringAlongFor) {
  if (!bringAlongFor || !dep.copy) return;
  try {
    const items = withoutNodeModules(await bringAlongFor(dep.path), dep.path);
    if (items?.length) await bringAlong({ projectPath: dep.path, folder: dep.copy, items });
  } catch {
    /* the copy works without them */
  }
}

export async function openCopies({ choices, branch, dataDir, bringAlongFor = null }) {
  const made = [];
  const folder = copiesFolder(dataDir, branch);
  try {
    for (const c of choices) {
      const repo = new Repo(c.path);
      const name = path.basename(c.path);
      if (!(await isProject(repo))) throw new Error(`${name} (${c.path}) can't be found any more`);
      // (Before anything is made: the folder's own unsaved edits, which the copy won't have.)
      const ownUnsaved = unsavedFor(c, await ownFolder(c.path));
      let depBranch = c.branch;
      let created = false;
      if (c.create) {
        if (!(await repo.branchExists(c.from))) throw new Error(`${name} has no branch called '${c.from}' to start the new branch from`);
        depBranch = await freeName(repo, branch);
        await repo.run(['branch', depBranch, `refs/heads/${c.from}`]);
        created = true;
      } else if (!(await repo.branchExists(depBranch))) {
        throw new Error(`${name} has no branch called '${depBranch}' any more`);
      }
      const copy = path.join(folder, made.some((d) => d.name === name) ? `${name}-${made.length + 1}` : name);
      // The other project's main line: never committed to directly. Its copy is always detached, so what Claude
      // changes there goes on a new branch (see copiesPrompt() and closeCopies()), to be merged like any other.
      const mainLine = !created && depBranch === (await mainOf(repo));
      const dep = { path: c.path, name, branch: depBranch, created, from: c.create ? c.from : null, copy, ownUnsaved, mainLine };
      made.push(dep); // (so a new branch is removed again if the copy fails)
      const { detached } = await openCopy(repo, depBranch, copy, { detach: mainLine });
      const startSha = await repo.resolve(`refs/heads/${depBranch}`);
      Object.assign(dep, { detached, startSha, seenSha: startSha, hadOwn: await hasOwnWork(repo, depBranch) });
      await bringInto(dep, bringAlongFor);
    }
    return made;
  } catch (err) {
    await closeCopies(made, { save: false, dropCreated: true });
    throw err;
  }
}

/**
 * Carrying on with a job (continue, answer, catch up): open the copies again, on the branches the job used.
 * Projects whose folder or branch has gone since are left out.
 */
export async function reopenCopies({ deps, branch, dataDir, bringAlongFor = null }) {
  const out = [];
  const folder = copiesFolder(dataDir, branch);
  for (const d of deps ?? []) {
    const repo = new Repo(d.path);
    if (!(await isProject(repo)) || !(await repo.branchExists(d.branch))) continue;
    const copy = d.copy ?? path.join(folder, d.name);
    // A copy left behind (the app stopped while Claude worked) still has anything not yet committed: keep using it.
    const open = (await repo.worktrees()).find((w) => path.resolve(w.path) === path.resolve(copy));
    let detached = !!d.detached;
    const ownUnsaved = open ? d.ownUnsaved ?? 0 : unsavedFor({ branch: d.branch }, await ownFolder(d.path));
    const mainLine = !d.created && d.branch === (await mainOf(repo));
    if (!open) ({ detached } = await openCopy(repo, d.branch, copy, { detach: mainLine }));
    const dep = { ...d, copy, detached, ownUnsaved, mainLine };
    await bringInto(dep, bringAlongFor);
    out.push(dep);
  }
  return out;
}

/** Whether `branch` has work that isn't in `repo`'s main line. */
async function hasOwnWork(repo, branch) {
  const main = await repo.defaultBranch(await repo.branches()).catch(() => null);
  if (!main || main === branch) return false;
  return !(await repo.isAncestor(`refs/heads/${branch}`, `refs/heads/${main}`));
}

/**
 * Claude is done (or stopped): save what it left uncommitted in each copy (on the copy's branch; a detached copy gets
 * a new branch named after the job's `branch` first), remember the branch each copy ended on and where it was, and
 * remove the copies. Returns the job's updated `deps`. `save: false` just removes them; `dropCreated` also removes
 * branches made for the job (when starting it failed).
 */
export async function closeCopies(deps, { branch = null, project = null, save = true, dropCreated = false, message = 'WIP: uncommitted changes left by Claude' } = {}) {
  const out = [];
  for (const d of deps ?? []) {
    const repo = new Repo(d.path);
    const dep = { ...d, unsavedIn: undefined };
    const here = d.copy && fs.existsSync(d.copy);
    let keep = false;
    // What was brought along goes first (shared items lose only their links), so it is never saved into the branch;
    // what Claude changed in a copied item is left, and not saved either (see bringAlong.js).
    let released = { left: [] };
    try {
      if (here) released = releaseBroughtAlong(d.copy);
    } catch {
      /* nothing brought along */
    }
    try {
      if (here && save) {
        const run = (args, opts = {}) => git(args, { cwd: d.copy, allowFail: true, ...opts });
        // (Only those git would see: naming an ignored one, even to leave it out, makes git add refuse.)
        const notSaved = [];
        for (const rel of released.left) {
          if ((await run(['check-ignore', '-q', '--', rel])).code !== 0) notSaved.push(`:(exclude,literal)${rel}`);
        }
        const { stdout: head } = await run(['symbolic-ref', '-q', '--short', 'HEAD']);
        let onBranch = head.trim() || null;
        const { stdout: dirty } = await run(['status', '--porcelain', '--', '.', ...notSaved]);
        const { stdout: sha } = await run(['rev-parse', 'HEAD']);
        // Claude switched this copy onto the other project's main line itself (it was free): that line is never
        // changed here. What Claude did there goes on a new branch, and the main line goes back to where it was
        // (only when nothing but Claude's commits here moved it, which is so while this copy had it open).
        if (d.mainLine && onBranch === d.branch) {
          const tip = sha.trim();
          if (dirty.trim() || (tip && tip !== d.startSha)) {
            const name = await freeName(repo, branch ?? `${d.branch}-changes`);
            await run(['switch', '-c', name]);
            onBranch = name;
            if (tip && d.startSha && tip !== d.startSha && (await repo.isAncestor(d.startSha, tip))) {
              await repo.run(['update-ref', '-m', 'Branch Space: main line put back', `refs/heads/${d.branch}`, d.startSha, tip], { allowFail: true });
            }
          } else {
            onBranch = null; // nothing changed: the main line is as it was
          }
        }
        // Claude changed it without being on a branch: put that on a new branch so it isn't lost.
        if (!onBranch && (dirty.trim() || (sha.trim() && sha.trim() !== d.startSha))) {
          const name = await freeName(repo, branch ?? d.branch);
          await run(['switch', '-c', name]);
          onBranch = name;
        }
        if (dirty.trim()) {
          await run(['add', '-A', '--', '.', ...notSaved]);
          // (With the Branch Space tag, like Claude's own commits there, see copiesPrompt().)
          const text = project && branch ? `${message}\n\n${madeForTrailer(project, branch)}` : message;
          const { code } = await run(['commit', '--no-verify', '-m', text]);
          // Couldn't be saved (e.g. git doesn't know who is committing): keep the copy, so nothing is lost.
          if (code !== 0) keep = true;
        }
        if (onBranch && onBranch !== d.branch) Object.assign(dep, { branch: onBranch, created: true, from: d.branch, mainLine: false });
      }
    } finally {
      if (d.copy && !keep) {
        await repo.run(['worktree', 'remove', '--force', d.copy], { allowFail: true });
        fs.rmSync(d.copy, { recursive: true, force: true });
      }
    }
    if (keep) dep.unsavedIn = d.copy;
    if (dropCreated && d.created) {
      await repo.run(['branch', '-D', d.branch], { allowFail: true });
      continue;
    }
    if (await isProject(repo) && (await repo.branchExists(dep.branch))) {
      dep.seenSha = await repo.resolve(`refs/heads/${dep.branch}`);
      dep.hadOwn = dep.hadOwn || (await hasOwnWork(repo, dep.branch));
    }
    out.push(dep);
  }
  return out;
}

/**
 * What in the job's folder (`work`), the project's own folder (`own`) or its own environments (`envs`, e.g. its conda
 * environment, see envFolders() in projectEnv.js) points at the real folder of each project the job uses (npm link,
 * "file:" dependencies, editable Python installs, …; see depLinks.js): each dep gets `links`, for copiesPrompt().
 * Never changes anything.
 */
export function withLinks(deps, { work = null, own = null, envs = [] } = {}) {
  if (!deps?.length) return deps;
  let links = [];
  try {
    links = findLinks({ folders: [work, own], deps, base: [own], envs });
  } catch {
    /* Claude still gets the general hint */
  }
  return deps.map((d) => ({ ...d, links: links.filter((l) => l.dep === d.path).map(({ dep, ...l }) => l) }));
}

/**
 * The words added to Claude's instructions: where each copy is and what to do there. `work`: the job's own folder;
 * for each link found to another project's real folder (see withLinks()), Claude is told exactly how to use the copy
 * instead; when none was found, it gets a general hint. A dep with `env` (how that project runs, see projectEnv.js)
 * also gets how to run its own tests in its copy with it, and so do its other toolchains (`npm test`, `cargo test`,
 * `go test`, found from the copy's files by projectTools()).
 */
export function copiesPrompt(deps, { work = null, project = null, branch = null, pointed = [] } = {}) {
  if (!deps?.length) return [];
  const lines = ['', 'This project uses other projects. Each has its own copy for this task, which you may read, run and import:'];
  // Every commit in a copy says what it was made for, so the link travels with the branch (see TAGS_TRAILER).
  const tagLine = project && branch
    ? `End the message of every commit you make in these copies with this line, after a blank line, exactly: \`${madeForTrailer(project, branch)}\` ` +
      '(it tells anyone who gets that branch which project and branch the work was made for).'
    : null;
  const linked = [];
  for (const d of deps) {
    if (d.mainLine) {
      lines.push(
        `- ${d.name}: \`${d.copy}\`, a copy of its main line \`${d.branch}\` (not on that branch itself: only the person changes ` +
          `the main line, by merging into it). If this task needs changes to ${d.name}, make them: first run ` +
          `\`git switch -c <a new branch name>\` in that folder (name it like this task's own branch), then commit there.`,
      );
    } else if (d.detached) {
      lines.push(
        `- ${d.name}: \`${d.copy}\`, a copy of its branch \`${d.branch}\` (that branch is open in another folder, so this copy is not ` +
          `on it). If this task needs changes to ${d.name}, first run \`git switch -c <a new branch name>\` in that folder, then commit there.`,
      );
    } else {
      lines.push(`- ${d.name}: \`${d.copy}\`, on its branch \`${d.branch}\`. If this task needs changes to ${d.name}, commit them there, on that branch.`);
    }
    // How that project's own code runs (its environment, see projectEnv.js), so Claude can run its tests there.
    lines.push(...depEnvLine(d, { work }));
    // And its other toolchains (Node, Cargo, Go, CMake), found from the files in the copy.
    lines.push(...depToolsPrompt(projectTools(d.copy), { name: d.name, copy: d.copy }));
    // Files and folders git doesn't keep, brought in from that project's own folder.
    lines.push(...broughtPrompt(d.copy, { name: d.name }));
    // A Node project's copy has no node_modules: installed there from its lock file, never shared from its own folder.
    lines.push(...nodePrompt(d.copy, { name: d.name }));
    linked.push(...linkLines(d, { work, pointed }));
  }
  if (tagLine) lines.push(tagLine);
  lines.push('Use these copies, not any other folder of those projects: never switch branches or change files in their other folders.');
  if (linked.length) {
    lines.push(
      'Some of them are installed as packages for this project in a way that loads their own folder, not your copy. ' +
        'For each, make what you run load the copy, without changing the shared installation or that project\'s own folder:',
      ...linked,
    );
  } else {
    lines.push(
      'If one of them is installed as a package for this project (for example `pip install -e`, a path dependency or `npm link`), ' +
        'make sure what you run loads the copy above: PYTHONPATH already points at the copies; for anything else, point to the copy ' +
        'for your own commands only (an environment variable or command-line option), without changing the shared installation.',
    );
  }
  return lines;
}

/** Folders to put first on PYTHONPATH so a Python project that is installed as a package loads the task's copy. */
export function importRoots(deps) {
  const out = [];
  for (const d of deps ?? []) {
    if (!d.copy) continue;
    const src = path.join(d.copy, 'src');
    out.push(fs.existsSync(src) && fs.statSync(src).isDirectory() ? src : d.copy);
  }
  return out;
}

/** The environment for Claude's process: PYTHONPATH with the copies first. */
export function copiesEnv(deps, env = process.env) {
  const roots = importRoots(deps);
  if (!roots.length) return {};
  return { PYTHONPATH: [...roots, env.PYTHONPATH].filter(Boolean).join(path.delimiter) };
}

/**
 * How the branch of another project that a job used is doing now, for the branch's card:
 * { path, name, branch, from, created, state, newCommits, unmerged, defaultBranch, sha }
 * `sha`: where that branch was when Claude last worked with it (the exact version the work used).
 * state: 'ok', 'moved' (`newCommits` new since the task started, or since Claude last finished), 'merged' (its work
 * is in that project's main line now), 'gone' (the branch was removed), 'missing' (the project's folder is gone),
 * 'in-use' (Claude is working with it right now). `unmerged`: the branch has work that isn't in that project's
 * main line yet (so merging this branch alone may leave the two out of step). `ownUnsaved`: how many files in that
 * project's own folder had unsaved edits Claude didn't see when the job started (see ownFolder()). `touchedOwn`: how
 * many of Claude's commands named that project's own folder rather than its copy (see namesOwnFolder()).
 * `mainLine`: the branch used is that project's main line itself (not a branch made or picked for this work), so its
 * moving on is normal. `finished` (option and field): the branch here is in this project's main line already, so its
 * work is done and the card need not say the other project moved on (see depText() in web/src/linked.js).
 */
export async function depStatus(dep, { running = false, finished = false } = {}) {
  const base = { path: dep.path, name: dep.name, branch: dep.branch, from: dep.from ?? null, created: !!dep.created, newCommits: 0, unmerged: false, defaultBranch: null, mainLine: false, finished: !!finished && !running, unsavedIn: dep.unsavedIn ?? null, ownUnsaved: dep.ownUnsaved ?? 0, touchedOwn: dep.touchedOwn ?? 0, sha: dep.seenSha ?? dep.startSha ?? null };
  const repo = new Repo(dep.path);
  if (!(await isProject(repo))) return { ...base, state: 'missing' };
  const branches = await repo.branches();
  const main = await repo.defaultBranch(branches).catch(() => null);
  base.defaultBranch = main;
  base.mainLine = !!main && main === dep.branch;
  const tip = branches.find((b) => b.name === dep.branch)?.sha;
  if (!tip) return { ...base, state: 'gone' };
  const mainTip = branches.find((b) => b.name === main)?.sha;
  const inMain = main && main !== dep.branch && mainTip ? await repo.isAncestor(tip, mainTip) : main === dep.branch;
  base.unmerged = main !== dep.branch && !inMain;
  if (running) return { ...base, state: 'in-use' };
  if (main !== dep.branch && inMain && dep.hadOwn) return { ...base, state: 'merged' };
  const seen = dep.seenSha ?? dep.startSha;
  if (seen && seen !== tip) {
    const { code, stdout } = await repo.run(['rev-list', '--count', `${seen}..${tip}`], { allowFail: true });
    const n = code === 0 ? Number(stdout.trim()) : 0;
    if (n > 0 || code !== 0) return { ...base, state: 'moved', newCommits: n };
  }
  return { ...base, state: 'ok' };
}

/*
 * "Made for": a branch of B that a task here made (or that Claude's changes there were put on) is marked in B's own
 * git settings (`branch.<name>.branch-space-made-for`, which git drops with the branch), so B's own page can say
 * which project and branch it was made for, and remind the person that the two go in together.
 */
const MADE_FOR_KEY = 'branch-space-made-for';

/*
 * "Branch Space tags": the same link, written where it travels with the work. A commit Claude makes in another
 * project's copy ends with the line `Branch-Space-Tags: made-for=bike-fit:fix-saddle-height` (a git trailer: the
 * project the work was for, and its branch there), so whoever pulls that branch, with or without Branch Space, can
 * see what it belongs to. A PR's description ends with "Branch Space tags: …" the same way (see prTags()). Several
 * tags are separated by "; " (`uses=mujoco-cyclist:fix-saddle-height` says which branch of another project a PR's
 * work needs). Git branch names can't contain ":", so the last ":" splits a project's name from its branch.
 */
export const TAGS_TRAILER = 'Branch-Space-Tags';

/*
 * The tags name this project and branches of it in the other project's history and in PR descriptions, which may be
 * public on GitHub. A project can turn them off (Settings → Project → Branch Space tags), kept in its own git settings;
 * the "made for" marks in the other project's git settings stay on this computer and are kept either way.
 */
const TAGS_OFF_KEY = 'branchspace.tags';

/** Whether this project writes Branch Space tags into commits and PRs (on unless turned off). */
export async function tagsOn(repo) {
  const { stdout } = await repo.run(['config', '--get', TAGS_OFF_KEY], { allowFail: true });
  return stdout.trim() !== 'off';
}

/** Turn Branch Space tags on or off for this project. */
export async function setTagsOn(repo, on) {
  if (on) await repo.run(['config', '--unset', TAGS_OFF_KEY], { allowFail: true });
  else await repo.run(['config', TAGS_OFF_KEY, 'off']);
}

// Characters that would break a tag ("; " between tags, "=" after the kind, ":" before the branch, "%" itself and
// line breaks) are written as %XX in names and branches, so any project or branch name reads back as it was.
const tagPart = (s) => String(s).replace(/[%;=:\r\n]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
const fromTagPart = (s) => s.replace(/%(25|3B|3D|3A|0D|0A)/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

/** "made-for=bike-fit:fix-saddle-height; uses=…" for `tags`: [{ kind, name, branch }]. */
export function tagsValue(tags) {
  return tags.map((t) => `${t.kind}=${tagPart(t.name)}:${tagPart(t.branch)}`).join('; ');
}

/** The tags in a "Branch Space tags" value: [{ kind, name, branch }] (anything else is left out). */
export function parseTags(value) {
  const out = [];
  for (const part of String(value ?? '').split(';')) {
    const m = /^\s*([a-z-]+)=(.+)$/.exec(part.trim());
    if (!m) continue;
    const at = m[2].lastIndexOf(':');
    if (at <= 0 || at === m[2].length - 1) continue;
    out.push({ kind: m[1], name: fromTagPart(m[2].slice(0, at).trim()), branch: fromTagPart(m[2].slice(at + 1).trim()) });
  }
  return out;
}

/** The commit line for work made in another project for `branch` of the project called `name`. */
export function madeForTrailer(name, branch) {
  return `${TAGS_TRAILER}: ${tagsValue([{ kind: 'made-for', name, branch }])}`;
}

const tagCache = new Map(); // repo, main line's tip and every branch's tip -> what madeForInCommits() found
const MAX_TAGGED = 50; // tagged commits looked at, at most (each needs its own "which branches have it" question)

/**
 * The made-for tags in the branches' own commits (those not in the main line): { [branch]: { name, branch } }, the
 * newest tag each branch has. `branches`: [{ name, sha }]; `mainTip`: the main line's commit. One search through the
 * history of all of them together, which finds nothing (and costs little) in a project with no such commits; only
 * the few commits that do have a tag are then matched to the branches that have them. A result is kept for as long
 * as no branch and not the main line moved.
 */
export async function madeForInCommits(repo, branches, mainTip) {
  const look = branches.filter((b) => b.sha && b.sha !== mainTip);
  if (!look.length) return {};
  const key = [repo.path, mainTip ?? '', ...look.map((b) => `${b.name}\0${b.sha}`).sort()].join('\n');
  if (tagCache.has(key)) return tagCache.get(key);
  const range = [...new Set(look.map((b) => b.sha))];
  if (mainTip) range.push('--not', mainTip);
  else range.unshift('-n', '500');
  const { stdout, code } = await repo.run(
    ['log', '--topo-order', `--grep=^${TAGS_TRAILER}:`, `--format=%H%x1f%(trailers:key=${TAGS_TRAILER},valueonly,separator=%x1f)%x1e`, ...range],
    { allowFail: true },
  );
  const found = {};
  if (code === 0) {
    const wanted = new Set(look.map((b) => b.name));
    let asked = 0;
    // Newest first (later commits always before the ones they build on): each branch gets the newest tag it has.
    for (const entry of stdout.split('\x1e')) {
      if (!wanted.size || asked >= MAX_TAGGED) break;
      const [sha, ...values] = entry.trim().split('\x1f');
      const tag = values.flatMap((v) => parseTags(v)).find((t) => t.kind === 'made-for');
      if (!sha || !tag) continue;
      asked++;
      const { stdout: have } = await repo.run(['for-each-ref', '--format=%(refname)', `--contains=${sha}`, 'refs/heads/'], { allowFail: true });
      for (const name of have.split('\n').map((s) => s.trim().replace(/^refs\/heads\//, ''))) {
        if (!wanted.has(name)) continue;
        found[name] = { name: tag.name, branch: tag.branch };
        wanted.delete(name);
      }
    }
  }
  if (tagCache.size > 200) tagCache.clear();
  tagCache.set(key, found);
  return found;
}

/** The first line of a task, short, for the mark. */
export function taskLine(prompt) {
  const line = String(prompt ?? '').split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? '';
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/**
 * Mark each branch of another project that the job made (`created`) as made for `branch` of the project in `from`
 * (this one): { path, name, branch, task }. Never fails the job.
 */
export async function markMadeFor(deps, { from, fromName = null, branch, prompt }) {
  for (const d of deps ?? []) {
    if (!d.created || !d.branch) continue;
    const value = JSON.stringify({ path: path.resolve(from), name: fromName || path.basename(from), branch, task: taskLine(prompt) });
    await git(['config', `branch.${d.branch}.${MADE_FOR_KEY}`, value], { cwd: d.path, allowFail: true }).catch(() => {});
  }
}

/**
 * { [branch]: { path, name, branch, task } } for this project's branches made for a task in another project: from the
 * marks in this project's git settings, else from the Branch Space tags in the branch's own commits (a branch pulled
 * from elsewhere: `path` is then the folder of a project of that name on this computer, from `find(name)`, or null;
 * `find` may also answer { path, several } as projectNamed() does). `branches`: [{ name, sha }] to look through for
 * tags; `main`: the main line's name.
 */
export async function madeForBranches(repo, { branches = [], main = null, find = () => null } = {}) {
  const out = await madeForMarks(repo);
  const mainTip = branches.find((b) => b.name === main)?.sha ?? null;
  const look = branches.filter((b) => !out[b.name] && b.name !== main && b.sha);
  const tags = await madeForInCommits(repo, look, mainTip).catch(() => ({}));
  for (const [b, tag] of Object.entries(tags)) {
    const found = await find(tag.name);
    const where = found && typeof found === 'object' ? found : { path: found ?? null };
    out[b] = { path: where.path ?? null, name: tag.name, branch: tag.branch, task: '', fromCommits: true, ...(where.several ? { several: true } : {}) };
  }
  return out;
}

/**
 * The folder of the project called `name` (from a Branch Space tag, which names it only) among `candidates`
 * ([{ name, path }]: the projects on this computer Branch Space knows of): { path, several }. When more than one
 * has that name, the one that uses this project (`usesHere(path)`, see links.js) is taken if it is the only such
 * one; otherwise `path` is null and `several` true, so nothing is linked to the wrong project.
 */
export async function projectNamed(name, candidates = [], usesHere = () => false) {
  const paths = [...new Set(candidates.filter((c) => c?.name === name && c.path).map((c) => path.resolve(c.path)))];
  if (paths.length <= 1) return { path: paths[0] ?? null, several: false };
  const users = [];
  for (const p of paths) if (await usesHere(p)) users.push(p);
  return users.length === 1 ? { path: users[0], several: false } : { path: null, several: true };
}

/**
 * The branches here made for a task in another project, for the page: { [branch]: { path, name, branch, task, state,
 * merged, defaultBranch, openId, finishedHere } }, only for the branches in `names`. `finished`: the branches here
 * whose work is in this project's main line already (see finishedHere()), so the page can stay quiet once both are
 * in; `openIdFor(path)`: that project's id when it is open in Branch Space. See madeForBranches() for the rest.
 */
export async function madeForState(repo, { names = [], branches = [], main = null, find = () => null, finished = new Set(), openIdFor = () => null } = {}) {
  const marks = await madeForBranches(repo, { branches, main, find });
  const out = {};
  await Promise.all(
    Object.entries(marks)
      .filter(([b]) => names.includes(b))
      .map(async ([b, mark]) => {
        const status = await madeForStatus(mark).catch(() => ({ ...mark, state: 'missing', merged: false, defaultBranch: null }));
        out[b] = { ...status, openId: mark.path ? openIdFor(mark.path) ?? null : null, finishedHere: finished.has(b) };
      }),
  );
  return out;
}

/**
 * The Branch Space tags for a PR of `branch` ("made-for=…; uses=…", '' for none): the other project's branch it was
 * made for, and the branches of other projects its work needs (`deps`: the job's, see openCopies(); ones made or
 * picked for it, not their main lines).
 */
export async function prTagsFor(repo, { branch, main = null, deps = [] } = {}) {
  const tags = [];
  const branches = (await repo.branches()).filter((b) => b.name === branch || b.name === main);
  const mark = (await madeForBranches(repo, { branches, main }))[branch];
  if (mark) tags.push({ kind: 'made-for', name: mark.name, branch: mark.branch });
  for (const d of deps ?? []) {
    if (d.created || d.mainLine === false) tags.push({ kind: 'uses', name: d.name, branch: d.branch });
  }
  return tagsValue(tags);
}

/** The marks in this project's git settings (see markMadeFor()). */
async function madeForMarks(repo) {
  const { stdout } = await repo.run(['config', '--get-regexp', `^branch\\..*\\.${MADE_FOR_KEY}$`], { allowFail: true });
  const out = {};
  for (const line of stdout.split('\n')) {
    const m = new RegExp(`^branch\\.(.+)\\.${MADE_FOR_KEY} (.+)$`).exec(line.trim());
    if (!m) continue;
    try {
      const v = JSON.parse(m[2]);
      if (v && typeof v.path === 'string' && typeof v.branch === 'string') out[m[1]] = { path: v.path, name: v.name || path.basename(v.path), branch: v.branch, task: v.task ?? '' };
    } catch {
      /* not one of ours */
    }
  }
  return out;
}

/**
 * How the branch a branch here was made for is doing, in its own project: { ...mark, state, merged, defaultBranch }.
 * state: 'ok', 'gone' (that branch was removed) or 'missing' (that project's folder is gone). `merged`: that branch
 * is in its project's main line already.
 */
export async function madeForStatus(mark) {
  const base = { ...mark, state: 'ok', merged: false, defaultBranch: null };
  if (!mark.path) return { ...base, state: 'unknown' };
  const repo = new Repo(mark.path);
  if (!(await isProject(repo))) return { ...base, state: 'missing' };
  const branches = await repo.branches();
  const main = await repo.defaultBranch(branches).catch(() => null);
  base.defaultBranch = main;
  const tip = branches.find((b) => b.name === mark.branch)?.sha;
  if (!tip) return { ...base, state: 'gone' };
  const mainTip = branches.find((b) => b.name === main)?.sha;
  base.merged = !!mainTip && (await repo.isAncestor(tip, mainTip));
  return base;
}

/**
 * The branches here whose work is in this project's main line already, so what they used from other projects is
 * finished with (see depStatus()). `branches`: [{ name, sha }]; `vsDefault`: each branch's merge check against the
 * main line ({ status }); `merged`: findMerged()'s answer (also counts PRs accepted on GitHub), or null. A branch
 * exactly where the main line is has nothing of its own yet, so it doesn't count.
 */
export function finishedHere(branches, defaultBranch, vsDefault = {}, merged = null) {
  const mainSha = branches.find((b) => b.name === defaultBranch)?.sha ?? null;
  const out = new Set((merged?.local ?? []).map((b) => b.name));
  for (const b of branches) {
    if (b.name !== defaultBranch && b.sha !== mainSha && vsDefault[b.name]?.status === 'merged') out.add(b.name);
  }
  return out;
}

/** Remove the branches made in the other projects for a job that added nothing to them. Returns the deps left. */
export async function dropUnused(deps) {
  const out = [];
  for (const d of deps ?? []) {
    const repo = new Repo(d.path);
    if (d.created && d.startSha && d.seenSha === d.startSha && (await isProject(repo))) {
      const { code } = await repo.run(['branch', '-D', d.branch], { allowFail: true });
      if (code === 0) continue;
    }
    out.push(d);
  }
  return out;
}
