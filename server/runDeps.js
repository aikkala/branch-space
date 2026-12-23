import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { git } from './git.js';
import { editableRecords } from './ownImports.js';
import { envPrefixes, envProcess } from './projectEnv.js';
import { findLinks, prefixSitePackages } from './depLinks.js';
import { bringAlong, releaseBroughtAlong } from './bringAlong.js';
import { withoutNodeModules } from './nodeInstall.js';
import { withoutInternalEnv } from './internalEnv.js';
import { sizeOf } from './diskUse.js';
import { ADAPTERS, KIND_ECOSYSTEM, ecosystemLabel, mergeDepEnv, pruneSetups, setupDir } from './runDepAdapters.js';
import { findPathDeps, fixWords, pathsWarning, pointAt, pythonToolsSetup } from './pathDeps.js';

/**
 * Which branch of another project a command runs against ("dependencies" of a command).
 *
 * A project often uses another project open in Branch Space straight from that project's own folder: a Python library
 * installed "editable" into its environment (`pip install -e ../library`), a Node package linked into node_modules or
 * taken from `file:../library` in package.json, a Cargo path dependency, a go.mod `replace` or a go.work `use` line.
 * Every command then loads whatever branch the library's own folder has open. Here the person picks, for each branch of
 * this project, which branch of each such project its commands use instead (`use`), or leaves it at "its own folder as
 * it is" (the default, `use: null`).
 *
 * A chosen branch is never switched to in the other project's own folder: Branch Space keeps a copy of that branch's
 * latest version for running only (a detached git worktree under this project's data folder, one per commit, so a
 * long run never sees its code change underfoot, shared by every ecosystem), and points that one command at it: how
 * depends on the ecosystem (see runDepAdapters.js): PYTHONPATH for Python (after this project's own branch copy, see
 * ownImports.js), a resolver preload in NODE_OPTIONS for Node, a private go.mod or go.work for Go, a private cargo
 * home, lock file and build folder for Cargo. Nothing of the project, its branch's folder or the other project
 * changes. Where an ecosystem can't be pointed at a copy for the folder a command runs in, only "its own folder as it
 * is" is offered, and why is said (`fixed`).
 *
 * What a command ran with is recorded on it (`used`, see prepare()): which branch and commit of each, or which branch
 * the other project's own folder had open and whether it had unsaved changes, so runs can be compared and repeated.
 * When a command is left at "its own folder as it is" and that folder has another branch open than the last time a
 * command of this branch ran, the card warns before running (see view()).
 *
 * The person can also ignore another project here ("Ignore this project", or "Not now" on the suggestion to link it,
 * see linkSuggest.js): it is then left out for every branch (no line on a card, nothing recorded, no warning, nothing
 * told to Claude), and choices saved for it are dropped. Ignoring never hides it from the project's own setup: it
 * still loads as installed (from that project's own folder) until that is undone there.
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
  // (Which ecosystem, when it isn't Python's environment: "lib (Node) on its branch …".)
  const others = (d.eco ?? []).filter((e) => e !== 'python');
  const name = others.length ? `${d.name} (${others.map(ecosystemLabel).join(', ')})` : d.name;
  if (d.use) return `${name} on its branch \`${d.use}\`${at}`;
  const on = d.on ? `on branch \`${d.on}\`` : 'on no branch';
  return `${name} from its own folder as it is (${on}${at}${d.unsaved ? ', plus uncommitted changes' : ''})`;
}

/** The ecosystems a recorded dependency `d` was pointed at a copy through (Python's for one found no other way). */
const ecosOf = (d) => (d?.eco?.length ? d.eco : ['python']).filter((id) => ADAPTERS[id]);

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

/**
 * The choice a command actually ran with, from what it recorded (`used` from prepare()): { [depPath]: depBranch | null }
 * for each other project whose version was chosen (for that command only, or saved for its branch), so running it
 * again uses the same versions wherever it runs. Projects it used only by default (its own folder, nothing chosen) are
 * left out: those follow the branch it runs on next. null when nothing was chosen.
 */
export function ranChoice(used) {
  const out = {};
  for (const u of used ?? []) if (u?.path && u.chosen) out[path.resolve(u.path)] = u.use || null;
  return Object.keys(out).length ? out : null;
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
  const pythonOnly = (used ?? []).every((d) => ecosOf(d).every((id) => id === 'python'));
  const lines = [
    '',
    pythonOnly
      ? 'Other projects are installed in this project\'s Python environment straight from their own folders. For your commands here:'
      : 'This project\'s commands use other projects straight from their own folders (through its Python environment, node_modules or package.json, go.mod or go.work, or Cargo.toml). For your commands here:',
  ];
  for (const d of used ?? []) {
    if (d.use) {
      const how = ecosOf(d).map((id) => ADAPTERS[id].prompt({ ...d, via: d.via?.[id] })).join(' ');
      lines.push(`- ${d.name}: the person chose its branch \`${d.use}\`${d.sha ? ` (commit ${String(d.sha).slice(0, 7)})` : ''} for this work. ${how}`);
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
   * `projectPath`: this project's folder (where uv's, poetry's and pixi's environments are, and where a command's files
   * are read when its own folder isn't there yet); `inUse()`: copy and setup folders commands still run with (never
   * removed); `sites`: site-packages folders to look in instead of the environment's (for tests); `cargoSupport(env)`:
   * whether Cargo can be pointed at a copy (null) or why not, instead of asking Cargo itself (for tests); `baseEnv`:
   * the environment commands start from (Branch Space's own by default).
   */
  constructor(dataDir, { candidates = () => [], projectEnv = () => null, projectPath = null, inUse = () => [], sites = null, now = () => Date.now(), bringAlongFor = null, cargoSupport = null, baseEnv = null } = {}) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'run-deps.json');
    this.copiesDir = path.join(dataDir, 'dep-copies');
    // (What each ecosystem needs to use a copy for one command: a preload, a private go.mod, a cargo home… see runDepAdapters.js.)
    this.setupsDir = path.join(dataDir, 'dep-setups');
    this.cargoSupport = cargoSupport;
    this.baseEnv = baseEnv;
    this.prunedAt = 0;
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
   * The ignored projects worth showing (so ignoring can be undone): those among the candidates a command in `folder`
   * would still use straight from their folder (see detect()). [{ path, name, eco }].
   */
  ignoredList({ folder = null } = {}) {
    const ignored = this.candidates().filter((c) => this.isIgnored(c.path));
    if (!ignored.length) return [];
    return this.detect({ folder, candidates: ignored }).map((d) => ({ path: d.path, name: d.name, eco: d.eco }));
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

  /** The folder whose files say which other projects a command uses: `folder` (where it runs) once it is there, else this project's own. */
  scanFolder(folder) {
    return folder && fs.existsSync(folder) ? path.resolve(folder) : this.projectPath ? path.resolve(this.projectPath) : null;
  }

  /**
   * The other projects among `candidates` (by default every one not ignored) that a command run in `folder` uses
   * straight from their own folder, with how: [{ path, name, eco: ['python' | 'node' | 'go' | 'cargo'], links }].
   * Python: installed editable into this project's environment (installedFrom). Node, Go and Cargo: a link in the
   * folder's own files, found by depLinks.js (node_modules, package.json, go.mod, go.work, Cargo.toml).
   */
  detect({ folder = null, candidates = null } = {}) {
    const all = (candidates ?? this.candidates().filter((c) => !this.isIgnored(c.path))).map((c) => ({ path: path.resolve(c.path), name: c.name || path.basename(c.path) }));
    if (!all.length) return [];
    const py = new Set(installedFrom({ env: this.env(), projectPath: this.projectPath, candidates: all.map((c) => c.path), sites: this.sites }));
    const scan = this.scanFolder(folder);
    let links = [];
    try {
      links = scan ? findLinks({ folders: [scan], deps: all.map((c) => ({ path: c.path })), base: [this.projectPath].filter(Boolean) }).filter((l) => KIND_ECOSYSTEM[l.kind]) : [];
    } catch {
      links = [];
    }
    return all
      .map((c) => {
        const own = links.filter((l) => path.resolve(l.dep) === c.path);
        return { ...c, eco: [...(py.has(c.path) ? ['python'] : []), ...new Set(own.map((l) => KIND_ECOSYSTEM[l.kind]))], links: own };
      })
      .filter((d) => d.eco.length);
  }

  /** How dependency `d` (from detect()) was found, in plain words for hover text: "Node: node_modules/lib is a link to …". */
  howOf(d) {
    if (!d?.eco?.length) return 'Not found in this project\'s setup now: it is here because a branch of it was chosen.';
    return d.eco
      .map((id) => {
        const a = ADAPTERS[id];
        return `${a.label}: ${a.how(d.links.filter((l) => a.kinds.includes(l.kind)))}`;
      })
      .join('. ');
  }

  /**
   * The dependencies of `branch`'s commands run in `folder`: the other projects they use straight from their folder
   * (see detect()), and any other project a choice was saved or made for, leaving out ignored ones (even with a
   * choice). [{ path, name, eco, how }] (with `links` when `links` is set, for getting them ready).
   */
  list(branch, override = null, { folder = null, links = false } = {}) {
    const all = this.candidates().filter((c) => !this.isIgnored(c.path));
    const found = new Map(this.detect({ folder, candidates: all }).map((d) => [d.path, d]));
    const chosen = new Set([...Object.keys(this.settingFor(branch)), ...Object.keys(override ?? {}).filter((k) => override[k])].map((p) => path.resolve(p)));
    return all
      .filter((c) => found.has(path.resolve(c.path)) || chosen.has(path.resolve(c.path)))
      .map((c) => {
        const p = path.resolve(c.path);
        const d = found.get(p) ?? { eco: [], links: [] };
        return { path: p, name: c.name || path.basename(c.path), eco: d.eco, how: this.howOf(d), ...(links ? { links: d.links } : {}) };
      });
  }

  /**
   * Without looking at git: for each dependency of `branch`, the branch it would use (null: its own folder) and where
   * that choice comes from ('command' for this command only, 'branch' as saved, null for the default). `skip`: folders
   * left out (a task's own copy of them is used instead); `folder`: where the command runs (see list()).
   */
  plan(branch, override = null, { skip = [], folder = null, links = false } = {}) {
    const saved = this.settingFor(branch);
    const left = new Set(skip.map((p) => path.resolve(p)));
    return this.list(branch, override, { folder, links })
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
   * The environment commands run with, as far as Branch Space can tell before running one (the person's, with this
   * project's environment first on PATH): what the ecosystems' checks look at (GOFLAGS, GOWORK, CARGO_HOME, PATH).
   */
  runEnv() {
    const base = this.baseEnv ?? process.env;
    const out = { ...withoutInternalEnv(base), ...envProcess(this.env(), base) };
    for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
    return out;
  }

  /** What the adapters are given (see runDepAdapters.js) for a command run in `folder` (`command`: its text, when known). */
  context({ folder = null, command = null } = {}) {
    const env = this.env();
    return {
      folder: this.scanFolder(folder),
      projectPath: this.projectPath,
      command,
      env,
      // (This project's environments, where the other project is installed: not the other project's own.)
      prefixes: envPrefixes(env, this.projectPath),
      sites: this.sites,
      runEnv: this.runEnv(),
      setups: this.setupsDir,
      bringAlongFor: this.bringAlongFor,
      cargoSupport: this.cargoSupport,
      now: this.now,
    };
  }

  /** The links of dependency `d` (from plan() with `links`) that the adapter for ecosystem `id` handles. */
  linksFor(d, id) {
    const kinds = ADAPTERS[id]?.kinds ?? [];
    return (d.links ?? []).filter((l) => kinds.includes(l.kind));
  }

  /** Why dependency `d` can't be pointed at a copy of a branch for a command with `ctx` (see context()), or null when it can. */
  async supportOf(d, ctx) {
    for (const id of d.eco ?? []) {
      let why = null;
      try {
        why = await ADAPTERS[id].support({ ...ctx, dep: d, links: this.linksFor(d, id) });
      } catch {
        why = `Branch Space couldn't check how ${ADAPTERS[id].label} would load it here.`;
      }
      if (why) return why;
    }
    return null;
  }

  /** What may still not use dependency `d`'s chosen branch at `sha` (copy `copy` once made): the adapters' warnings. */
  async checksOf(d, sha, copy, ctx) {
    const out = [];
    for (const id of d.eco ?? []) {
      try {
        out.push(...(await ADAPTERS[id].check({ dep: d, sha, copy, links: this.linksFor(d, id) }, ctx)));
      } catch {
        /* nothing to say */
      }
    }
    return out;
  }

  /** The words for a chosen branch that can't be used here (`why` from supportOf()). */
  fixedWords(d, why) {
    const labels = (d.eco ?? []).map(ecosystemLabel).join(' and ') || 'it';
    return `Branch Space can't point ${labels} at ${d.name}'s branch ${d.use} here: ${why} Pick its own folder as it is for it.`;
  }

  /**
   * What `branch`'s commands would run with now, for a card before it runs: plan() with, for each, its commit
   * (`sha`), what its own folder has open (`on`, `unsaved`, for "as it is"), `missing` when the chosen branch is gone,
   * `fixed` (why) when no branch of it can be used for a command in that folder (`blocked` when one is chosen
   * anyway), and `warning` when "as it is" and its own folder has another branch open than when this branch's last
   * command ran, or what may still not use a chosen branch (a bundler, a build step, see runDepAdapters.js). `folder`:
   * where the command runs; `command`: its text, when known.
   */
  async view(branch, override = null, opts = {}) {
    const out = [];
    const ctx = this.context(opts);
    for (const d of this.plan(branch, override, { ...opts, links: true })) {
      const own = await this.checkout(d.path);
      const { links, ...shown } = d;
      const item = { ...shown, on: own?.on ?? null, sha: own?.sha ?? null, unsaved: own?.unsaved ?? 0, missing: false, warning: null };
      const fixed = await this.supportOf(d, ctx);
      if (fixed) item.fixed = fixed;
      if (d.use) {
        item.sha = await this.tip(d.path, d.use);
        item.unsaved = 0;
        if (!item.sha) {
          item.missing = true;
          item.warning = `${d.name} has no branch called ${d.use} any more. Pick another one before running.`;
        } else if (fixed) {
          item.blocked = true;
          item.warning = this.fixedWords(d, fixed);
        } else {
          const said = await this.checksOf(d, item.sha, null, ctx);
          if (said.length) item.warning = said.join(' ');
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
   * The relative path dependencies in the project files of a branch's copy `folder` that lead elsewhere from there
   * than from the project folder (see pathDeps.js), each with the folder it leads to for a command: from the project
   * folder, or into `chosen` ([{ path, copy, name, use }], copies of other projects' picked branches). [] for the
   * project folder itself, or a folder that isn't there.
   */
  pathFixes(folder, chosen = []) {
    try {
      if (!folder || !this.projectPath || !fs.existsSync(folder) || real(folder) === real(this.projectPath)) return [];
      return pointAt(findPathDeps({ projectPath: this.projectPath, folder, env: this.env() }), chosen);
    } catch {
      return [];
    }
  }

  /**
   * For a card before it runs: the relative path dependencies in `folder` (a branch's copy) that Branch Space will point
   * where they lead from the project folder, as [{ text, to }]: `text` says which file takes what from which path, `to`
   * where it leads for this command: the folder, or "the copy of lib's branch x" when `deps` (view()'s items) chose a
   * branch of the project it is in. [] when none (or the command runs in the project folder).
   */
  pathsView(folder, deps = []) {
    const picked = (deps ?? []).filter((d) => d?.use && d.path && !d.missing && !d.blocked);
    return this.pathFixes(folder).map((f) => {
      const via = picked.find((d) => {
        const own = real(d.path);
        return f.from === own || f.from.startsWith(own.endsWith(path.sep) ? own : own + path.sep);
      });
      return { text: fixWords(f), to: via ? `${via.name}'s branch ${via.use}` : f.target };
    });
  }

  /**
   * Get `branch`'s dependencies ready for a command run in `folder` (`command`: its text, when known): a copy of each
   * chosen branch's latest version, and what points the command at it, from each ecosystem's adapter; and, in a
   * branch's copy, what points relative path dependencies at the folders they lead to from the project folder (see
   * pathDeps.js). Returns { roots, env, used, warning, paths }: `roots` the folders to put on PYTHONPATH after this
   * project's own code, `env` the other environment changes (see withDepEnv() in runDepAdapters.js), `used` what the
   * command runs with (see the top of this file), `warning` a plain-language note about what may still not use a copy
   * or a path that couldn't be pointed, `paths` ({ fixes, setups, via, warning }, or null) the path dependencies
   * pointed elsewhere for it. `copies`: a task's own copies of other projects ([{ path, copy, name, use }]), where
   * relative path dependencies into those projects lead instead. Throws (in plain words) when a chosen branch is gone,
   * or can't be used for a command there.
   */
  async prepare(branch, override = null, opts = {}) {
    const roots = [];
    const used = [];
    const warnings = [];
    let env = null;
    const ctx = this.context(opts);
    const groups = new Map();
    for (const d of this.plan(branch, override, { ...opts, links: true })) {
      const eco = d.eco?.length ? { eco: d.eco } : {};
      if (!d.use) {
        const own = await this.checkout(d.path);
        used.push({ path: d.path, name: d.name, use: null, chosen: d.chosen, on: own?.on ?? null, sha: own?.sha ?? null, unsaved: own?.unsaved ?? 0, ...eco });
        continue;
      }
      const sha = await this.tip(d.path, d.use);
      if (!sha) throw new Error(`${d.name} has no branch called ${d.use} any more, so this can't run against it. Pick another branch of ${d.name} first.`);
      const fixed = await this.supportOf(d, ctx);
      if (fixed) throw new Error(this.fixedWords(d, fixed));
      const copy = await this.copyOf(d.path, sha);
      const rec = { path: d.path, name: d.name, use: d.use, chosen: d.chosen, sha, copy, ...eco };
      used.push(rec);
      // (One found no other way, only because a branch was chosen for it, goes on PYTHONPATH, as it always did.)
      for (const id of d.eco?.length ? d.eco : ['python']) {
        groups.set(id, [...(groups.get(id) ?? []), { dep: d, sha, copy, links: this.linksFor(d, id), rec }]);
      }
    }
    // Relative path dependencies the branch's copy can't reach: to the chosen branches' copies, else where they lead
    // from the project folder. Go's and Cargo's go in the same private go.mod, go.work or cargo home as a chosen branch.
    const fixes = this.pathFixes(opts.folder ?? null, [...used.filter((u) => u.use && u.copy), ...(opts.copies ?? [])]);
    const fixesOf = (id) => fixes.filter((f) => f.eco === id);
    for (const id of ['go', 'cargo']) if (fixesOf(id).length && !groups.has(id)) groups.set(id, []);
    const paths = { fixes: [], setups: [], via: {}, unfixed: [] };
    for (const [id, items] of groups) {
      const r = await ADAPTERS[id].apply(items, { ...ctx, fixes: fixesOf(id) });
      roots.push(...(r.roots ?? []));
      env = mergeDepEnv(env, r.env);
      warnings.push(...(r.warnings ?? []));
      for (const it of items) {
        if (r.setups?.length) it.rec.setups = [...new Set([...(it.rec.setups ?? []), ...r.setups])];
        if (r.via) it.rec.via = { ...(it.rec.via ?? {}), [id]: r.via };
      }
      if (r.fixed?.length) {
        paths.fixes.push(...r.fixed);
        paths.setups.push(...(r.setups ?? []));
        if (r.via) paths.via[id] = r.via;
      }
      paths.unfixed.push(...(r.unfixed ?? []));
    }
    const py = fixesOf('python');
    if (py.length) {
      try {
        const dir = setupDir(this.setupsDir, 'python', { folder: real(ctx.folder), tool: py[0].tool, fixes: py.map((f) => [f.rel, f.spec, f.target]) }, this.now());
        const r = pythonToolsSetup(py, { folder: ctx.folder, projectPath: this.projectPath, tool: py[0].tool, dir, runPath: ctx.runEnv?.PATH, skip: [this.setupsDir] });
        env = mergeDepEnv(env, r.env);
        if (r.fixed.length) {
          paths.fixes.push(...r.fixed);
          paths.setups.push(dir);
          paths.via.python = r.via;
        }
        paths.unfixed.push(...r.unfixed);
      } catch (err) {
        paths.unfixed.push(...py.map((f) => ({ ...f, why: `setting up its private project files failed (${err.message})` })));
      }
    }
    const pathWarning = pathsWarning(paths.unfixed);
    if (pathWarning) warnings.push(pathWarning);
    this.pruneSetups();
    const pathsOut = paths.fixes.length || pathWarning
      ? { fixes: paths.fixes.map(({ eco, tool, kind, rel, name, spec, section, target, via }) => ({ eco, tool, kind, rel, name, spec, section, target, via })), setups: [...new Set(paths.setups)], via: paths.via, warning: pathWarning }
      : null;
    return { roots: [...new Set(roots)], used, warning: warnings.join(' ') || null, env, paths: pathsOut };
  }

  /**
   * prepare() for something that must run anyway (an evidence check's fresh copy, a scratch copy for one-off files):
   * when a chosen branch can't be used (gone, or not usable there), every other project comes from its own folder
   * as it is instead, relative path dependencies are still pointed where they lead, and the warning says why.
   * Never throws: with nothing at all to get ready, { roots: [], used: [], env: null, paths: null, warning }.
   */
  async prepareOrOwn(branch, opts = {}) {
    try {
      return await this.prepare(branch, null, opts);
    } catch (err) {
      let own = {};
      try {
        own = Object.fromEntries(this.plan(branch, null, opts).map((d) => [d.path, null]));
      } catch {
        own = {};
      }
      const said = `${err.message} The other projects' own folders were used as they are instead.`;
      try {
        const p = await this.prepare(branch, own, opts);
        return { ...p, warning: [said, p.warning].filter(Boolean).join(' ') };
      } catch (again) {
        return { roots: [], used: [], env: null, paths: null, warning: `${said} ${again.message}` };
      }
    }
  }

  /** Now and then: remove the ecosystems' setups nothing used for days (never one a command still runs with). */
  pruneSetups() {
    if (this.now() - this.prunedAt < 3600 * 1000) return;
    this.prunedAt = this.now();
    try {
      pruneSetups(this.setupsDir, { busy: this.inUse() ?? [], now: this.now() });
    } catch {
      /* next time */
    }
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
   * again only gets what is new. Never fails: the copy works without them. A node_modules with a lock file beside it is
   * left out: the copy installs its own from its lock file before a command runs against it (see installInCopies in
   * nodeInstall.js), so that project's own node_modules is never shared into it.
   */
  async bringInto(depPath, dir) {
    if (!this.bringAlongFor) return;
    try {
      const items = withoutNodeModules(await this.bringAlongFor(depPath), depPath);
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
    if (!depPath) {
      // (Its project is unknown: no git calls; the stale worktree entry is pruned the next time a copy is made.)
      try {
        releaseBroughtAlong(dir);
      } catch {
        /* the removal below never follows links either */
      }
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    }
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

  /**
   * Everything under the copies and setups folders nothing runs with right now (whatever its age), with its size, for
   * Settings → Disk use: [{ kind: 'copy' | 'setup', path, bytes }]. A copy being made, and any copy or setup a command or
   * Claude still runs with, is left out.
   */
  async idleParts() {
    const busy = (this.inUse() ?? []).filter(Boolean).map((p) => path.resolve(p));
    const free = (dir) => !this.making.has(dir) && !busy.some((b) => inside(b, dir) || inside(dir, b));
    const parts = [];
    const dirsIn = (folder) => {
      try {
        return fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(folder, e.name));
      } catch {
        return [];
      }
    };
    for (const project of dirsIn(this.copiesDir)) {
      for (const dir of dirsIn(project)) if (free(dir)) parts.push({ kind: 'copy', path: dir, bytes: await sizeOf(dir) });
    }
    for (const eco of dirsIn(this.setupsDir)) {
      for (const dir of dirsIn(eco)) if (free(dir)) parts.push({ kind: 'setup', path: dir, bytes: await sizeOf(dir) });
    }
    return parts;
  }

  /**
   * Removes what idleParts() finds (looked up again, so one that started to be used meanwhile stays). Returns `{ removed, bytes }`.
   * `sizes`: what each part frees by path (see exactCleanupSizes in diskUse.js), used instead of its own size where given.
   */
  async removeIdle(sizes = null) {
    let removed = 0;
    let bytes = 0;
    for (const part of await this.idleParts()) {
      try {
        if (part.kind === 'copy') await this.removeCopy(this.repoOfCopy(part.path), part.path);
        else fs.rmSync(part.path, { recursive: true, force: true });
      } catch {
        continue;
      }
      removed += 1;
      bytes += sizes?.get(part.path) ?? part.bytes;
    }
    return { removed, bytes };
  }

  /** The other project's own folder a copy was made from (read from the copy's link to it), or null. */
  repoOfCopy(dir) {
    try {
      const gitDir = fs.readFileSync(path.join(dir, '.git'), 'utf8').replace(/^gitdir:\s*/, '').trim();
      return path.dirname(path.dirname(path.dirname(gitDir)));
    } catch {
      return null;
    }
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
