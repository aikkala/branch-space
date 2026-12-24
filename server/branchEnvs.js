import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { git } from './git.js';
import { branchSlug } from './branchFolder.js';
import { overlayCommand, overlayPython } from './projectEnv.js';

/**
 * Each branch's own extra Python packages, for projects that run in the person's own conda environment or venv (see
 * projectEnv.js). The person's environment is never changed: a branch whose dependency files (environment.yml,
 * requirements*.txt, pyproject.toml) add packages compared with the main line gets one overlay environment of its own
 * on top of it (`overlayCommand`), kept in the project's data folder (<dataDir>/envs/<branch>, outside every worktree,
 * so it outlasts the task's folder), with the branch's extra packages pip-installed there. Everything that runs the
 * branch's code uses it (Claude's tasks, the chat's commands and Console jobs, evidence checks: see `envProcess`'s
 * `overlay`), so a package a task added is still there for what runs on the branch afterwards.
 *
 * It is built or brought up to date lazily, before a run, when the branch's extra packages changed (a fingerprint of
 * them, kept in a small manifest next to it) or it is missing; the run's output says so. If that fails, the run goes on
 * with the person's environment alone, saying so. A package only available from conda can't go in (pip can't install
 * it): it is listed as not tried. The overlay goes when the branch is merged into the main line or removed; a branch made
 * from another one starts without one and builds its own when it needs it. uv, pixi and Poetry projects need none of
 * this: they build each folder's own environment from the branch's lock file.
 */

/** The folder (in the project's data folder) that holds the branches' overlays and their manifests. */
export const ENVS_DIR = 'envs';
/** The kinds of environment a branch's overlay goes on top of (the person's own). */
const OVERLAID = new Set(['conda', 'venv']);
/** How long building one may take at most (a big package can take a while to download). */
const BUILD_TIMEOUT_MS = 20 * 60 * 1000;

/**
 * The folder name overlays had before they used the shared rule (branchFolder.js): always with a hash, cut at 60
 * characters. Overlays built under it are removed with their branch, and rebuilt under the new name when needed.
 */
function legacyEnvSlug(branch) {
  const safe = String(branch).replace(/[^\w.-]+/g, '_').slice(0, 60);
  const hash = crypto.createHash('sha1').update(String(branch)).digest('hex').slice(0, 8);
  return `${safe}-${hash}`;
}

/** Where `branch`'s overlay environment goes: <dataDir>/envs/<branch-slug>. */
export function overlayDir(dataDir, branch) {
  return path.join(dataDir, ENVS_DIR, branchSlug(branch));
}

/** The manifest next to it: { branch, base, fingerprint, packages, untried, builtAt }. */
const manifestFile = (dataDir, branch) => `${overlayDir(dataDir, branch)}.json`;

/** Whether a branch overlay applies to a project that runs with `env` (from effectiveEnv()): the person's own conda environment or venv, found here. */
export function overlaysApply(env) {
  return !!env && OVERLAID.has(env.kind) && !!env.found && !!env.prefix;
}

// --- The packages a branch adds, from its dependency files ------------------------------------------------------

/** A package name as pip compares them (PEP 503). */
const norm = (name) => String(name).toLowerCase().replace(/[-_.]+/g, '-');

/** Is `file` (a path in the project) one of the dependency lists read here? */
export function isDepFile(file) {
  const base = path.posix.basename(String(file));
  return /^environment\.ya?ml$/i.test(base) || /^requirements.*\.(txt|in)$/i.test(base) || base === 'pyproject.toml';
}

/** A requirement line or string (`numpy>=2`, `rich[jupyter]==13.7 ; python_version>"3.8"`) as { name, spec }, or null. */
function pipReq(line) {
  const s = String(line ?? '').replace(/\s+#.*$/, '').trim();
  if (!s || s.startsWith('#') || s.startsWith('-') || /^(git\+|https?:|file:)/i.test(s)) return null;
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(s);
  return m ? { name: norm(m[1]), spec: s } : null;
}

/** A conda dependency (`conda-forge::numpy=1.26=py311_0`, `scipy >=1.11`) as a pip requirement, or null for python and pip themselves. */
function condaReq(item) {
  let s = String(item ?? '').replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '');
  s = s.replace(/^[^\s:]+::/, ''); // the channel
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(.*)$/.exec(s);
  if (!m) return null;
  const name = norm(m[1]);
  if (name === 'python' || name === 'pip') return null;
  let v = m[2].replace(/\s+/g, '');
  // conda's `=1.26` (or a bare `1.26`) means 1.26.*, `==1.26` exactly; a part after another `=` is the build, which
  // pip doesn't know.
  const fuzzy = (ver) => `==${ver.endsWith('*') ? ver : `${ver}.*`}`;
  if (/^=[^=]/.test(v)) v = fuzzy(v.slice(1).split('=')[0]);
  else if (/^\d/.test(v)) v = fuzzy(v.split('=')[0]);
  else if (v.startsWith('==')) v = `==${v.slice(2).split('=')[0]}`;
  return { name, spec: `${m[1]}${v}`, conda: true };
}

/** The dependencies in environment.yml's text: conda ones (`conda: true`) and those under `pip:`. */
function envYmlDeps(text) {
  const out = [];
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => /^dependencies\s*:/.test(l));
  if (start < 0) return out;
  let pipIndent = null;
  for (const l of lines.slice(start + 1)) {
    if (/^\S/.test(l)) break; // the next top-level key
    const m = /^(\s*)-\s*(.*)$/.exec(l);
    if (!m) continue;
    const indent = m[1].length;
    const item = m[2].trim();
    if (pipIndent != null && indent > pipIndent) {
      const r = pipReq(item.replace(/^["']|["']$/g, ''));
      if (r) out.push(r);
      continue;
    }
    pipIndent = null;
    if (/^pip\s*:/.test(item)) {
      pipIndent = indent;
      continue;
    }
    const r = condaReq(item);
    if (r) out.push(r);
  }
  return out;
}

/** The quoted strings in the TOML arrays assigned in `section` (all of them, or only key `only`). */
function tomlArrays(section, only = null) {
  const out = [];
  const re = /^\s*([\w.-]+|"[^"]+")\s*=\s*\[([\s\S]*?)\]/gm;
  for (const m of String(section ?? '').matchAll(re)) {
    if (only && m[1] !== only) continue;
    for (const q of m[2].matchAll(/"([^"]*)"|'([^']*)'/g)) out.push(q[1] ?? q[2]);
  }
  return out;
}

/** The text of TOML table `[name]` (up to the next table). */
function tomlTable(text, name) {
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `[${name}]`);
  if (start < 0) return '';
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s*\[/.test(l)) break;
    out.push(l);
  }
  return out.join('\n');
}

/** The dependencies in pyproject.toml's text: [project] dependencies, its optional ones and [dependency-groups]. */
function pyprojectDeps(text) {
  const reqs = [
    ...tomlArrays(tomlTable(text, 'project'), 'dependencies'),
    ...tomlArrays(tomlTable(text, 'project.optional-dependencies')),
    ...tomlArrays(tomlTable(text, 'dependency-groups')),
  ];
  return reqs.map(pipReq).filter(Boolean);
}

/** The dependencies listed in the file `file` with the text `text`: [{ name, spec, conda? }]. */
export function depsIn(file, text) {
  if (text == null) return [];
  const base = path.posix.basename(String(file));
  if (/^environment\.ya?ml$/i.test(base)) return envYmlDeps(text);
  if (base === 'pyproject.toml') return pyprojectDeps(text);
  return String(text).split(/\r?\n/).map(pipReq).filter(Boolean);
}

/**
 * What a branch adds, from its dependency files before (`files[f].old`) and now (`files[f].now`): the packages that are
 * new or whose requirement changed, each once ({ name, spec, file, conda? }; one listed for pip wins over a conda one).
 */
export function addedDeps(files) {
  const out = new Map();
  for (const [file, { old, now }] of Object.entries(files)) {
    const before = new Map(depsIn(file, old).map((d) => [d.name, d.spec.replace(/\s+/g, '')]));
    for (const d of depsIn(file, now)) {
      if (before.get(d.name) === d.spec.replace(/\s+/g, '')) continue;
      const had = out.get(d.name);
      if (had && !had.conda) continue;
      out.set(d.name, { ...d, file });
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The fingerprint of what a branch needs on top of `base` (the person's environment's folder). */
export function depsFingerprint(packages, base) {
  const key = JSON.stringify({ base: base ?? null, packages: (packages ?? []).map((p) => [p.spec, !!p.conda]) });
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/**
 * What to do with a branch's overlay before a run: 'none' (it needs nothing and has none), 'remove' (it needs nothing
 * any more), 'build' (none yet, or made on top of another environment: made afresh), 'update' (its packages changed:
 * installed into it) or 'ok'. `needs`: { packages, fingerprint }; `manifest`: what was last built (or null);
 * `exists`: its Python is there; `base`: the person's environment's folder now.
 */
export function overlayAction({ needs, manifest, exists, base, rebuild = false }) {
  if (!needs?.packages?.length) return exists || manifest ? 'remove' : 'none';
  if (rebuild || !exists) return 'build';
  if (manifest?.base && manifest.base !== base) return 'build';
  if (manifest?.fingerprint !== needs.fingerprint) return 'update';
  return 'ok';
}

/** Branch Space's own environment without PYTHONHOME (which would point the overlay's Python somewhere else). */
function withoutPythonHome() {
  const env = { ...process.env };
  delete env.PYTHONHOME;
  return env;
}

/** Run `command` through the shell, its output to `onOutput` as it comes: { code, output }. */
function runShell(command, { onOutput = () => {}, env = withoutPythonHome(), timeout = BUILD_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let output = '';
    let child;
    try {
      child = spawn('/bin/sh', ['-c', command], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: null, output: err.message });
      return;
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    timer.unref?.();
    const take = (chunk) => {
      const s = String(chunk);
      output = (output + s).slice(-20000);
      onOutput(s);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (err) => take(`${err.message}\n`));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

const sh = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/** The names of packages, for a line of text ("numpy, rich==13"). */
export const packageWords = (packages) => (packages ?? []).map((p) => p.spec).join(', ');

/**
 * The branches' overlay environments of one project. `repo`: its Repo; `projectEnv()`: how its code runs (see
 * effectiveEnv); `run`: runs a shell command (a stand-in in tests); `busy(branch)`: something runs that branch's code
 * now, so its overlay isn't taken away under it.
 */
export class BranchEnvs {
  constructor(dataDir, { repo = null, projectEnv = () => null, run = runShell, busy = () => false } = {}) {
    this.dataDir = dataDir;
    this.repo = repo;
    this.projectEnvOpt = projectEnv;
    this.run = run;
    this.busy = busy;
    this.pending = new Map(); // branch -> the build going on now (one at a time per branch)
    this.errors = new Map(); // branch -> why the last build failed
  }

  projectEnv() {
    try {
      return this.projectEnvOpt() ?? null;
    } catch {
      return null;
    }
  }

  /** Where `branch`'s overlay is (whether or not it is there yet). */
  dir(branch) {
    return overlayDir(this.dataDir, branch);
  }

  readManifest(branch) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestFile(this.dataDir, branch), 'utf8'));
      return m && typeof m === 'object' ? m : null;
    } catch {
      return null;
    }
  }

  writeManifest(branch, m) {
    fs.mkdirSync(path.join(this.dataDir, ENVS_DIR), { recursive: true });
    fs.writeFileSync(manifestFile(this.dataDir, branch), JSON.stringify({ branch, ...m }, null, 2));
  }

  /** Whether `branch` has an overlay with a Python in it. */
  exists(branch) {
    return fs.existsSync(overlayPython(this.dir(branch)));
  }

  /**
   * Note that a task on `branch` may make the overlay itself (see envPrompt), so it is known whose it is (and removed
   * with the branch) even before Branch Space built it.
   */
  claim(branch) {
    if (this.readManifest(branch)) return;
    try {
      this.writeManifest(branch, { fingerprint: null, packages: [] });
    } catch {
      /* it is still found by its folder's name when the branch goes */
    }
  }

  /** The project's main line (null when it can't be told). */
  async mainLine() {
    if (!this.repo) return null;
    try {
      return await this.repo.defaultBranch(await this.repo.branches());
    } catch {
      return null;
    }
  }

  /**
   * What `branch` needs on top of the person's environment, from its dependency files compared with where it left the
   * main line: { packages, fingerprint }, or null when that can't be told (or it is the main line).
   */
  async needs(branch, { main = undefined, base = null } = {}) {
    if (!this.repo?.path || !branch) return null;
    main = main === undefined ? await this.mainLine() : main;
    if (!main || main === branch) return null;
    const run = (args) => git(args, { cwd: this.repo.path, allowFail: true });
    const mb = await run(['merge-base', `refs/heads/${main}`, `refs/heads/${branch}`]);
    const from = mb.stdout.trim();
    if (mb.code !== 0 || !from) return null;
    const diff = await run(['diff', '--name-only', '--no-renames', from, `refs/heads/${branch}`]);
    const files = {};
    for (const f of diff.stdout.split('\n').map((s) => s.trim()).filter((f) => f && isDepFile(f))) {
      const show = async (at) => {
        const r = await run(['show', `${at}:${f}`]);
        return r.code === 0 ? r.stdout : null;
      };
      files[f] = { old: await show(from), now: await show(`refs/heads/${branch}`) };
    }
    const packages = addedDeps(files);
    return { packages, fingerprint: depsFingerprint(packages, base) };
  }

  /**
   * Get `branch`'s overlay ready before something runs its code: built or brought up to date when its packages changed
   * or it is missing, removed when it needs none any more. `say(text)`: a line about what is done (for the run's
   * output); `output(chunk)`: what the commands print. `rebuild`: make it afresh ("Rebuild"). Resolves with { overlay:
   * its folder or null (run with the person's environment alone), packages, untried, error }. Never rejects.
   */
  ensure(branch, opts = {}) {
    const say = opts.say ?? (() => {});
    const output = opts.output ?? (() => {});
    const rebuild = !!opts.rebuild;
    const going = this.pending.get(branch);
    if (going) return going.then(() => this.ensure(branch, { say, output, rebuild }));
    const p = this.doEnsure(branch, { say, output, rebuild })
      .catch((err) => ({ overlay: null, packages: [], untried: [], error: err.message }))
      .finally(() => this.pending.delete(branch));
    this.pending.set(branch, p);
    return p;
  }

  /** Whether `branch`'s overlay is being built right now. */
  building(branch) {
    return this.pending.has(branch);
  }

  async doEnsure(branch, { say, output, rebuild }) {
    const none = { overlay: null, packages: [], untried: [], error: null };
    const env = this.projectEnv();
    if (!overlaysApply(env)) return none;
    const needs = await this.needs(branch, { base: env.prefix });
    if (!needs) return none;
    const dir = this.dir(branch);
    const manifest = this.readManifest(branch);
    const exists = this.exists(branch);
    const action = overlayAction({ needs, manifest, exists, base: env.prefix, rebuild });
    if (action === 'none') return none;
    if (action === 'remove') {
      if (!this.busy(branch)) this.remove(branch);
      return none;
    }
    if (action === 'ok') return { overlay: dir, packages: needs.packages, untried: manifest?.untried ?? [], error: null };
    const words = packageWords(needs.packages);
    const where = env.kind === 'conda' ? `the conda environment \`${env.name}\`` : `the virtual environment \`${env.prefix}\``;
    if (action === 'build') {
      say(`Branch Space: making this branch's own environment for its extra packages (${words}), on top of ${where}, which stays as it is…`);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      const made = await this.run(overlayCommand(env, dir), { onOutput: output });
      if (made.code !== 0 || !this.exists(branch)) return this.failed(branch, `the environment couldn't be made (${lastLine(made.output)})`, say, where);
    } else {
      say(`Branch Space: this branch's packages changed, so its own environment gets them (${words})…`);
    }
    const opy = overlayPython(dir);
    const pip = (specs) => this.run(`${sh(opy)} -m pip install --disable-pip-version-check ${specs.map(sh).join(' ')}`, { onOutput: output });
    // Those listed for pip together; those from conda one by one, as one may not be on PyPI at all.
    const fromPip = needs.packages.filter((p) => !p.conda);
    const fromConda = needs.packages.filter((p) => p.conda);
    if (fromPip.length) {
      const r = await pip(fromPip.map((p) => p.spec));
      if (r.code !== 0) return this.failed(branch, `pip couldn't install ${packageWords(fromPip)} (${lastLine(r.output)})`, say, where);
    }
    const untried = [];
    for (const p of fromConda) {
      const r = await pip([p.spec]);
      if (r.code !== 0) untried.push(p.spec);
    }
    this.writeManifest(branch, { base: env.prefix, fingerprint: needs.fingerprint, packages: needs.packages, untried, builtAt: Date.now() });
    this.errors.delete(branch);
    if (untried.length) say(`Branch Space: ${untried.join(', ')} couldn't be installed with pip (perhaps only on conda), so it wasn't tried here.`);
    say(`Branch Space: this branch's own environment is ready (${dir}).`);
    return { overlay: dir, packages: needs.packages, untried, error: null };
  }

  failed(branch, why, say, where) {
    const error = `Couldn't get this branch's own packages ready: ${why}.`;
    this.errors.set(branch, error);
    say(`Branch Space: ${error} This run goes on with ${where} alone, so it may fail on a missing package. Nothing was installed into it.`);
    return { overlay: null, packages: [], untried: [], error };
  }

  /** Remove `branch`'s overlay and its manifest. */
  remove(branch) {
    fs.rmSync(this.dir(branch), { recursive: true, force: true });
    fs.rmSync(manifestFile(this.dataDir, branch), { force: true });
    const old = path.join(this.dataDir, ENVS_DIR, legacyEnvSlug(branch));
    fs.rmSync(old, { recursive: true, force: true });
    fs.rmSync(`${old}.json`, { force: true });
    this.errors.delete(branch);
  }

  /** The branches that have an overlay (or a manifest for one). */
  branches() {
    let files = [];
    try {
      files = fs.readdirSync(path.join(this.dataDir, ENVS_DIR)).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
    const out = [];
    for (const f of files) {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(this.dataDir, ENVS_DIR, f), 'utf8'));
        if (typeof m?.branch === 'string') out.push(m.branch);
      } catch {
        /* not one of ours */
      }
    }
    return out;
  }

  /**
   * Remove the overlays of branches that are gone (`branches`: the names there are now) or whose work is in the main
   * line (`finished`), unless something runs on them now. Returns the branches whose overlay went.
   */
  sweep(opts) {
    const there = new Set(opts.branches);
    const finished = opts.finished ?? new Set();
    const gone = [];
    for (const b of this.branches()) {
      if ((there.has(b) && !finished.has(b)) || this.busy(b) || this.building(b)) continue;
      this.remove(b);
      gone.push(b);
    }
    return gone;
  }

  /**
   * For the branch panel: { [branch]: { packages, untried, builtAt, building, error } } for the branches (of `names`)
   * that have their own packages, or are getting them.
   */
  view(names) {
    const out = {};
    for (const b of names) {
      const m = this.readManifest(b);
      const building = this.building(b);
      const error = this.errors.get(b) ?? null;
      if (!building && !error && !m?.packages?.length) continue;
      out[b] = { packages: (m?.packages ?? []).map((p) => p.spec), untried: m?.untried ?? [], builtAt: m?.builtAt ?? null, ready: this.exists(b) && !!m?.fingerprint, building, error };
    }
    return out;
  }
}

/** The last line of a command's output, for a short reason. */
function lastLine(text) {
  const lines = String(text ?? '').trim().split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines.at(-1) ?? 'no output').slice(0, 300);
}
