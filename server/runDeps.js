import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { git } from './git.js';
import { editableRecords, ownImports } from './ownImports.js';
import { envPrefixes } from './projectEnv.js';
import { prefixSitePackages } from './depLinks.js';
import { bringAlong, releaseBroughtAlong } from './bringAlong.js';

/**
 * Which branch of another project a command runs against ("dependencies" of a command).
 *
 * A Python project often has another project open in Branch Space installed into its environment "editable" (a
 * library in a sibling folder, `pip install -e ../library`): every command then imports whatever branch the library's
 * own folder has open. Here the person picks, for each branch of this project, which branch of each such project its
 * commands use instead (`use`), or leaves it at "its own folder as it is" (the default, `use: null`).
 *
 * A chosen branch is never switched to in the other project's own folder: Branch Space keeps a copy of that branch's
 * latest version for running only (a detached git worktree under this project's data folder, one per commit, so a
 * long run never sees its code change underfoot), and puts its source folder on PYTHONPATH for that command only,
 * after this project's own branch copy (see ownImports.js) and before anything else.
 *
 * What a command ran with is recorded on it (`used`, see prepare()): which branch and commit of each, or which branch
 * the other project's own folder had open and whether it had unsaved changes, so runs can be compared and repeated.
 * When a command is left at "its own folder as it is" and that folder has another branch open than the last time a
 * command of this branch ran, the card warns before running (see view()).
 *
 * The person can also ignore another project here ("Ignore this project", or "Not now" on the suggestion to link it,
 * see linkSuggest.js): it is then left out for every branch (no line on a card, nothing recorded, no warning, nothing
 * told to Claude), and choices saved for it are dropped. Ignoring never hides the package from Python: it stays
 * importable from the environment as installed (from that project's own folder) until it is uninstalled there.
 *
 * Saved in `<dataDir>/run-deps.json`: { branches: { [branch]: { [depPath]: depBranch } }, last: { [branch]: { [depPath]:
 * { on, sha } } }, ignored: [depPath] }. A choice "for this command only" lives on the command (`override`: { [depPath]:
 * depBranch | null }).
 */

/** How long a copy nothing used is kept before it is removed. */
export const COPY_DAYS = 3;
const COPY_MARK = '.branch-space-used';

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/**
 * The folders among `candidates` (other projects' folders) that the environments the commands of the project in
 * `projectPath` use (`env` from effectiveEnv(); see envPrefixes() in projectEnv.js, with the copy's own for a run in
 * `folder`) have installed straight from their folder (an editable install). Nothing when the project has no setting
 * or guess. `sites`: the site-packages folders to look in (by default the environments'). Never throws.
 */
export function installedFrom({ env = null, projectPath = null, folder = null, candidates = [], sites = null } = {}) {
  try {
    if (!candidates.length) return [];
    const searched = sites ?? envPrefixes(env, projectPath, { folder }).flatMap((p) => prefixSitePackages(p));
    if (!searched.length) return [];
    const targets = editableRecords(searched).map((r) => real(r.target));
    return candidates.filter((c) => {
      const root = real(c);
      return targets.some((t) => inside(t, root) && !t.split(path.sep).includes('site-packages'));
    });
  } catch {
    return [];
  }
}

/** A short, safe folder name for another project's copies. */
function slug(depPath) {
  const hash = crypto.createHash('sha1').update(path.resolve(depPath)).digest('hex').slice(0, 8);
  return `${path.basename(depPath).replace(/[^\w.-]+/g, '_')}-${hash}`;
}

/**
 * The words for one dependency on a card, for Claude: "mujoco-cyclist on its branch `x` at commit abc1234" or
 * "mujoco-cyclist from its own folder as it is (on branch `main` at commit abc1234, plus unsaved changes)".
 */
export function usedWords(d) {
  if (!d) return '';
  const at = d.sha ? ` at commit ${String(d.sha).slice(0, 7)}` : '';
  if (d.use) return `${d.name} on its branch \`${d.use}\`${at}`;
  const on = d.on ? `on branch \`${d.on}\`` : 'on no branch';
  return `${d.name} from its own folder as it is (${on}${at}${d.unsaved ? ', plus unsaved changes' : ''})`;
}

/**
 * `choice` ({ [depPath]: depBranch | null }, a choice for one command or task) without the project in `depPath`, or
 * undefined when nothing is left; the same object when it has nothing for that project.
 */
export function withoutDep(choice, depPath) {
  if (!choice || typeof choice !== 'object') return choice ?? undefined;
  const p = path.resolve(String(depPath));
  const keys = Object.keys(choice).filter((k) => path.resolve(k) !== p);
  if (keys.length === Object.keys(choice).length) return choice;
  return keys.length ? Object.fromEntries(keys.map((k) => [k, choice[k]])) : undefined;
}

/** One line for Claude about the other projects a command ran with, or ''. */
export function usedNote(used) {
  if (!used?.length) return '';
  return `with ${used.map(usedWords).join(' and ')}`;
}

/**
 * The lines in Claude's instructions for a task about the other projects installed in this project's environment
 * (`used` from prepare(), or plan() while it is still being looked at), and `warning` if any.
 */
export function runDepsPrompt(used, warning = null) {
  if (!used?.length && !warning) return [];
  const lines = ['', 'Other projects are installed in this project\'s Python environment straight from their own folders. For your commands here:'];
  for (const d of used ?? []) {
    if (d.use) {
      lines.push(
        `- ${d.name}: the person chose its branch \`${d.use}\`${d.sha ? ` (commit ${String(d.sha).slice(0, 7)})` : ''} for this work. A copy of it${d.copy ? ` at \`${d.copy}\`` : ''} is on ` +
          'PYTHONPATH after this project\'s own code, so Python loads that branch. That copy is for running only: don\'t change files there, ' +
          `and never switch branches in ${d.name}'s own folder. Don't unset or replace PYTHONPATH.`,
      );
    } else {
      lines.push(`- ${d.name}: loaded from its own folder as it is${d.on ? ` (on its branch \`${d.on}\`)` : ''}. Never switch branches or change files there.`);
    }
  }
  if (warning) lines.push(`Careful: ${warning} Tell the person plainly when a result may come from another version of it.`);
  return lines;
}

/**
 * Whether two lists of what a command runs with (from view()) say the same to the person: the same projects, each on
 * the same chosen branch, or its own folder on the same branch, with the same warning. (A chosen branch's new commits
 * don't count: the command always runs on its latest version.)
 */
export function sameDeps(a = [], b = []) {
  const key = (d) => `${d.path}\u0000${d.use ?? ''}\u0000${d.use ? '' : d.on ?? ''}\u0000${d.missing ? 1 : 0}\u0000${d.warning ?? ''}`;
  const ka = (a ?? []).map(key).sort();
  const kb = (b ?? []).map(key).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
}

export class RunDeps {
  /**
   * `candidates()`: the other projects that may be dependencies, [{ path, name, linked }] (the projects this one uses,
   * see links.js, and the other open projects); `projectEnv()`: how this project's code runs (effectiveEnv);
   * `projectPath`: this project's folder (where uv's, poetry's and pixi's environments are); `inUse()`: copy folders commands still run in (never removed);
   * `sites`: site-packages folders to look in instead of the environment's (for tests).
   */
  constructor(dataDir, { candidates = () => [], projectEnv = () => null, projectPath = null, inUse = () => [], sites = null, now = () => Date.now(), bringAlongFor = null } = {}) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'run-deps.json');
    this.copiesDir = path.join(dataDir, 'dep-copies');
    this.candidatesOpt = candidates;
    this.projectEnvOpt = projectEnv;
    this.projectPath = projectPath;
    this.inUse = inUse;
    this.bringAlongFor = bringAlongFor;
    this.sites = sites;
    this.now = now;
    this.making = new Map();
    this.data = { branches: {}, last: {}, ignored: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        const ignored = Array.isArray(raw.ignored) ? raw.ignored.filter((p) => typeof p === 'string').map((p) => path.resolve(p)) : [];
        this.data = { branches: raw.branches ?? {}, last: raw.last ?? {}, ignored, ...(raw.tookDismissed ? { tookDismissed: true } : {}) };
      }
    } catch {
      /* none yet */
    }
  }

  save() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    } catch {
      /* kept in memory */
    }
  }

  env() {
    try {
      return this.projectEnvOpt() ?? null;
    } catch {
      return null;
    }
  }

  candidates() {
    try {
      const seen = new Set();
      return (this.candidatesOpt() ?? []).filter((c) => c?.path && !seen.has(path.resolve(c.path)) && seen.add(path.resolve(c.path)));
    } catch {
      return [];
    }
  }

  /** Whether this project ignores the project in `depPath` (see ignore()). */
  isIgnored(depPath) {
    return !!depPath && this.data.ignored.includes(path.resolve(String(depPath)));
  }

  /**
   * "Ignore this project": the project in `depPath` is left out of every branch's commands from now on (see list()),
   * and the choices saved for it on any branch, and what its folder had open at the last command, are dropped
   * (ignoring wins). Returns the branches whose saved choice changed. Python still imports it as installed.
   */
  ignore(depPath) {
    if (!depPath) return [];
    const p = path.resolve(String(depPath));
    const changed = [];
    for (const [b, own] of Object.entries(this.data.branches)) {
      const rest = withoutDep(own, p);
      if (rest === own) continue;
      changed.push(b);
      if (rest) this.data.branches[b] = rest;
      else delete this.data.branches[b];
    }
    for (const [b, last] of Object.entries(this.data.last)) {
      const rest = withoutDep(last, p);
      if (rest === last) continue;
      if (rest) this.data.last[b] = rest;
      else delete this.data.last[b];
    }
    if (!this.data.ignored.includes(p)) this.data.ignored.push(p);
    this.save();
    return changed;
  }

  /** Stop ignoring the project in `depPath`: it counts again when it is installed in the environment (nothing is linked). */
  unignore(depPath) {
    if (!depPath) return;
    const p = path.resolve(String(depPath));
    if (!this.data.ignored.includes(p)) return;
    this.data.ignored = this.data.ignored.filter((x) => x !== p);
    this.save();
  }

  /**
   * Once, for projects from before ignoring existed: the ones the person said "Not now" to linking (`dismissed`, see
   * linkSuggest.js) are ignored too, unless a branch has a choice saved for one (it is used, then).
   */
  takeDismissed(dismissed = []) {
    if (this.data.tookDismissed) return;
    const chosen = new Set(Object.values(this.data.branches).flatMap((own) => Object.keys(own ?? {}).map((k) => path.resolve(k))));
    for (const d of dismissed ?? []) {
      const p = path.resolve(String(d));
      if (!chosen.has(p) && !this.data.ignored.includes(p)) this.data.ignored.push(p);
    }
    this.data.tookDismissed = true;
    this.save();
  }

  /**
   * The ignored projects worth showing (so ignoring can be undone): those among the candidates still installed straight
   * from their folder into the environment. [{ path, name }].
   */
  ignoredList() {
    const ignored = this.candidates().filter((c) => this.isIgnored(c.path));
    if (!ignored.length) return [];
    const found = new Set(installedFrom({ env: this.env(), projectPath: this.projectPath, candidates: ignored.map((c) => path.resolve(c.path)), sites: this.sites }));
    return ignored.filter((c) => found.has(path.resolve(c.path))).map((c) => ({ path: path.resolve(c.path), name: c.name || path.basename(c.path) }));
  }

  /**
   * A choice "for this command only" as the page sent it, cleaned: { [depPath]: depBranch | null } for known other
   * projects only (not ignored ones), or null when there is none.
   */
  clean(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const known = new Set(this.candidates().map((c) => path.resolve(c.path)).filter((p) => !this.isIgnored(p)));
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      const p = path.resolve(String(k));
      if (!known.has(p)) continue;
      out[p] = v ? String(v).trim() || null : null;
    }
    return Object.keys(out).length ? out : null;
  }

  /** The branch of each dependency that `branch`'s commands use, as saved: { [depPath]: depBranch }. */
  settingFor(branch) {
    return { ...(this.data.branches[branch] ?? {}) };
  }

  /** Save `use` (a branch of the project in `depPath`, or null: its own folder as it is) for `branch`'s commands. */
  set(branch, depPath, use) {
    if (!branch || !depPath) return;
    const p = path.resolve(depPath);
    if (use && this.isIgnored(p)) return;
    const own = { ...(this.data.branches[branch] ?? {}) };
    if (use) own[p] = String(use);
    else delete own[p];
    if (Object.keys(own).length) this.data.branches[branch] = own;
    else delete this.data.branches[branch];
    this.save();
  }

  /** A new branch made from `from` starts with `from`'s choices (when it has none of its own yet). */
  inherit(from, to) {
    if (!from || !to || from === to || this.data.branches[to] || !this.data.branches[from]) return;
    this.data.branches[to] = { ...this.data.branches[from] };
    this.save();
  }

  /** A branch was removed: its choices go too. */
  forget(branch) {
    if (!this.data.branches[branch] && !this.data.last[branch]) return null;
    const saved = { choice: this.data.branches[branch] ?? null, last: this.data.last[branch] ?? null };
    delete this.data.branches[branch];
    delete this.data.last[branch];
    this.save();
    return saved;
  }

  /** Put back what forget() returned (when the removal is undone), unless the name has new choices already. */
  restore(branch, saved) {
    if (!saved || this.data.branches[branch] || this.data.last[branch]) return;
    // (Not for a project ignored since: ignoring wins.)
    const choice = saved.choice ? this.data.ignored.reduce((c, p) => withoutDep(c, p), saved.choice) : null;
    if (choice) this.data.branches[branch] = choice;
    if (saved.last) this.data.last[branch] = saved.last;
    this.save();
  }

  /**
   * The dependencies of `branch`'s commands: the other projects installed straight from their folder into this
   * project's environment, and any other project a choice was saved or made for, leaving out ignored ones (even with a
   * choice). [{ path, name }].
   */
  list(branch, override = null) {
    const all = this.candidates().filter((c) => !this.isIgnored(c.path));
    const found = new Set(installedFrom({ env: this.env(), projectPath: this.projectPath, candidates: all.map((c) => path.resolve(c.path)), sites: this.sites }));
    const chosen = new Set([...Object.keys(this.settingFor(branch)), ...Object.keys(override ?? {}).filter((k) => override[k])].map((p) => path.resolve(p)));
    return all.filter((c) => found.has(path.resolve(c.path)) || chosen.has(path.resolve(c.path))).map((c) => ({ path: path.resolve(c.path), name: c.name || path.basename(c.path) }));
  }

  /**
   * Without looking at git: for each dependency of `branch`, the branch it would use (null: its own folder) and where
   * that choice comes from ('command' for this command only, 'branch' as saved, null for the default). `skip`: folders
   * left out (a task's own copy of them is used instead).
   */
  plan(branch, override = null, { skip = [] } = {}) {
    const saved = this.settingFor(branch);
    const left = new Set(skip.map((p) => path.resolve(p)));
    return this.list(branch, override)
      .filter((d) => !left.has(d.path))
      .map((d) => {
        const own = override && Object.prototype.hasOwnProperty.call(override, d.path);
        const use = own ? override[d.path] || null : saved[d.path] ?? null;
        return { ...d, use, chosen: own ? 'command' : saved[d.path] ? 'branch' : null };
      });
  }

  /** Whether any dependency of `branch` would use a branch copy (so getting ready takes a moment). */
  needsCopies(branch, override = null, opts = {}) {
    return this.plan(branch, override, opts).some((d) => d.use);
  }

  /** What another project's own folder has open: { on, sha, unsaved }. */
  async checkout(depPath) {
    const head = await git(['rev-parse', '--verify', 'HEAD'], { cwd: depPath, allowFail: true }).catch(() => ({ code: 1, stdout: '' }));
    if (head.code !== 0) return null;
    const on = await git(['symbolic-ref', '-q', '--short', 'HEAD'], { cwd: depPath, allowFail: true }).catch(() => ({ stdout: '' }));
    const st = await git(['status', '--porcelain', '--untracked-files=no'], { cwd: depPath, allowFail: true }).catch(() => ({ stdout: '' }));
    return { on: on.stdout.trim() || null, sha: head.stdout.trim(), unsaved: st.stdout.split('\n').filter(Boolean).length };
  }

  /** The latest commit of `branch` in the project in `depPath`, or null when it has no such branch. */
  async tip(depPath, branch) {
    const r = await git(['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`], { cwd: depPath, allowFail: true }).catch(() => ({ code: 1 }));
    return r.code === 0 ? r.stdout.trim() : null;
  }

  /** The branches of the project in `depPath` (for the picker), its main line's name and what its own folder has open. */
  async branchesOf(depPath) {
    const p = path.resolve(depPath);
    const known = this.candidates().find((c) => path.resolve(c.path) === p);
    if (!known) throw new Error('That project isn\'t one this project\'s commands can use');
    const r = await git(['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads/'], { cwd: p, allowFail: true });
    const own = await this.checkout(p);
    return { path: p, name: known.name || path.basename(p), branches: r.stdout.split('\n').filter(Boolean), checkout: own };
  }

  /**
   * What `branch`'s commands would run with now, for a card before it runs: plan() with, for each, its commit
   * (`sha`), what its own folder has open (`on`, `unsaved`, for "as it is"), `missing` when the chosen branch is gone,
   * and `warning` when "as it is" and its own folder has another branch open than when this branch's last command ran.
   */
  async view(branch, override = null, opts = {}) {
    const out = [];
    for (const d of this.plan(branch, override, opts)) {
      const own = await this.checkout(d.path);
      const item = { ...d, on: own?.on ?? null, sha: own?.sha ?? null, unsaved: own?.unsaved ?? 0, missing: false, warning: null };
      if (d.use) {
        item.sha = await this.tip(d.path, d.use);
        item.unsaved = 0;
        if (!item.sha) {
          item.missing = true;
          item.warning = `${d.name} has no branch called ${d.use} any more. Pick another one before running.`;
        }
      } else {
        const last = this.data.last[branch]?.[d.path];
        if (last && own && last.on !== own.on) {
          item.warning = `${d.name}'s own folder is on ${own.on ? `branch ${own.on}` : 'no branch'} now, but the last command here ran with it on ${last.on ? `branch ${last.on}` : 'no branch'}.`;
        }
      }
      out.push(item);
    }
    return out;
  }

  /**
   * Get `branch`'s dependencies ready for a command: a copy of each chosen branch's latest version, and what to put on
   * PYTHONPATH after this project's own code. Returns { roots, used, warning }: `used` is what the command runs with
   * (see the top of this file), `warning` a plain-language note when a copy can't be loaded instead of the other
   * project's own folder. Throws (in plain words) when a chosen branch is gone.
   */
  async prepare(branch, override = null, opts = {}) {
    const roots = [];
    const used = [];
    const warnings = [];
    const env = this.env();
    // (This project's environments, where the other project is installed: not the other project's own.)
    const prefixes = envPrefixes(env, this.projectPath);
    for (const d of this.plan(branch, override, opts)) {
      if (!d.use) {
        const own = await this.checkout(d.path);
        used.push({ path: d.path, name: d.name, use: null, chosen: d.chosen, on: own?.on ?? null, sha: own?.sha ?? null, unsaved: own?.unsaved ?? 0 });
        continue;
      }
      const sha = await this.tip(d.path, d.use);
      if (!sha) throw new Error(`${d.name} has no branch called ${d.use} any more, so this can't run against it. Pick another branch of ${d.name} first.`);
      const copy = await this.copyOf(d.path, sha);
      const info = ownImports({ env, projectPath: d.path, folder: copy, prefixes, sites: this.sites ?? undefined, checkSources: false });
      if (info.roots.length) roots.push(...info.roots);
      else if (!info.warning) {
        const src = path.join(copy, 'src');
        roots.push(fs.existsSync(src) && fs.statSync(src).isDirectory() ? src : copy);
      }
      if (info.warning) warnings.push(`Python may still load ${d.name} from its own folder rather than from its branch ${d.use}: Branch Space couldn't point Python at the copy of that branch.`);
      used.push({ path: d.path, name: d.name, use: d.use, chosen: d.chosen, sha, copy });
    }
    return { roots: [...new Set(roots)], used, warning: warnings.join(' ') || null };
  }

  /** A command of `branch` ran with `used` (from prepare()): remember what the other projects' own folders had open. */
  noteRan(branch, used) {
    if (!branch || !used?.length) return;
    const last = { ...(this.data.last[branch] ?? {}) };
    for (const u of used) {
      if (u.use) continue;
      last[u.path] = { on: u.on ?? null, sha: u.sha ?? null };
    }
    this.data.last[branch] = last;
    this.save();
  }

  /**
   * A copy of the project in `depPath` at commit `sha`, for running only: made once (a detached git worktree), then
   * reused. Copies nothing used for COPY_DAYS are removed now and then.
   */
  async copyOf(depPath, sha) {
    const dir = path.join(this.copiesDir, slug(depPath), sha.slice(0, 12));
    if (this.making.has(dir)) return this.making.get(dir);
    const job = (async () => {
      let head = null;
      if (fs.existsSync(dir)) {
        const r = await git(['rev-parse', 'HEAD'], { cwd: dir, allowFail: true }).catch(() => ({ code: 1 }));
        head = r.code === 0 ? r.stdout.trim() : null;
      }
      if (head !== sha) {
        await this.removeCopy(depPath, dir);
        fs.mkdirSync(path.dirname(dir), { recursive: true });
        await git(['worktree', 'prune'], { cwd: depPath, allowFail: true });
        await git(['worktree', 'add', '--detach', dir, sha], { cwd: depPath });
      }
      await this.bringInto(depPath, dir);
      this.touch(dir);
      await this.prune(depPath, dir).catch(() => null);
      return dir;
    })();
    this.making.set(dir, job);
    try {
      return await job;
    } finally {
      this.making.delete(dir);
    }
  }

  /**
   * Bring the files and folders that project keeps out of git (compiled parts, .env, data) into its copy `dir`, as chosen
   * for it (see bringAlong.js), the way a task's copy gets them. What is already there is left alone, so a copy used
   * again only gets what is new. Never fails: the copy works without them.
   */
  async bringInto(depPath, dir) {
    if (!this.bringAlongFor) return;
    try {
      const items = await this.bringAlongFor(depPath);
      if (items?.length) await bringAlong({ projectPath: depPath, folder: dir, items });
    } catch {
      /* the copy works without them */
    }
  }

  touch(dir) {
    try {
      // (Kept in git's own folder of the worktree's: never among the copy's files.)
      const mark = path.join(dir, '.git');
      const gitDir = fs.statSync(mark).isFile() ? fs.readFileSync(mark, 'utf8').replace(/^gitdir:\s*/, '').trim() : mark;
      fs.writeFileSync(path.join(gitDir, COPY_MARK), String(this.now()));
    } catch {
      /* the copy's age then goes by its folder */
    }
  }

  usedAt(dir) {
    try {
      const mark = path.join(dir, '.git');
      const gitDir = fs.statSync(mark).isFile() ? fs.readFileSync(mark, 'utf8').replace(/^gitdir:\s*/, '').trim() : mark;
      return Number(fs.readFileSync(path.join(gitDir, COPY_MARK), 'utf8')) || 0;
    } catch {
      try {
        return fs.statSync(dir).mtimeMs;
      } catch {
        return 0;
      }
    }
  }

  async removeCopy(depPath, dir) {
    if (!fs.existsSync(dir)) return;
    // (What was brought along comes out first: a shared item only loses its link, the real one is never touched.)
    try {
      releaseBroughtAlong(dir);
    } catch {
      /* the removal below never follows links either */
    }
    await git(['worktree', 'remove', '--force', dir], { cwd: depPath, allowFail: true }).catch(() => null);
    fs.rmSync(dir, { recursive: true, force: true });
    await git(['worktree', 'prune'], { cwd: depPath, allowFail: true }).catch(() => null);
  }

  /** Remove the copies of the project in `depPath` that nothing used for COPY_DAYS (never `keep`, nor one in use). */
  async prune(depPath, keep = null) {
    const folder = path.join(this.copiesDir, slug(depPath));
    let names = [];
    try {
      names = fs.readdirSync(folder);
    } catch {
      return;
    }
    const busy = new Set((this.inUse() ?? []).map((p) => path.resolve(p)));
    const old = this.now() - COPY_DAYS * 24 * 3600 * 1000;
    for (const n of names) {
      const dir = path.join(folder, n);
      if (dir === keep || busy.has(dir) || [...busy].some((b) => inside(b, dir))) continue;
      if (this.usedAt(dir) < old) await this.removeCopy(depPath, dir);
    }
  }
}
