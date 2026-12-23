import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RUN_FOLDER } from './console.js';
import { prefixSitePackages } from './depLinks.js';
import { globalForms, projectTools, toolLabel, toolsHow, toolsNever, toolsPrompt, toolUpdateHints } from './toolchains.js';

/**
 * How a project's code runs: which Python environment tool (or environment) it uses, so Claude's jobs run things the
 * project's own way and never change an environment the person uses themselves.
 *
 * The person picks it in the project menu ("How the code runs…"), kept per project in <dataDir>/environment.json:
 *   { kind: 'uv' | 'pixi' | 'poetry' }   the tool makes a per-folder environment from the project's lock file
 *   { kind: 'conda', name }              a conda environment, by name (or its folder)
 *   { kind: 'venv', folder }             a plain virtual environment folder (relative to the project, or absolute)
 *   { kind: 'none' }                     none / don't know: Claude gets no instructions about it
 * When nothing is saved, guessEnv() guesses from the project's files (uv.lock, pixi.toml, poetry.lock,
 * environment.yml, a .venv folder), and jobs use the guess, saying it is one.
 *
 * Jobs (see jobs.js): uv, pixi and poetry build the task's own environment in the task's folder from the branch's lock
 * file (cheap thanks to their shared caches), so a new package is simply added with the tool. A conda environment or a
 * plain venv is the person's own and slow to rebuild, so a branch that needs a new package gets one overlay environment
 * of its own on top of it (`python -m venv --system-site-packages`, see overlayCommand), kept in the project's data
 * folder (<dataDir>/envs/<branch>, see branchEnvs.js) rather than the task's folder, with only the new packages
 * installed there. A task is told to make it (or finds it made) there; everything else that runs the branch's code
 * afterwards (the chat's commands, Console jobs, evidence checks, later tasks on the branch) gets it first on PATH
 * (envProcess's `overlay`), built or brought up to date from the branch's dependency files before it runs. It goes when
 * the branch is merged into the main line or removed. Either way the new package also goes into the project's own list
 * of dependencies, so it is part of the branch, and the summary says which ones the branch needs; after merging, the
 * person updates their own environment themselves.
 */

export const ENV_FILE = 'environment.json';
export const ENV_KINDS = ['uv', 'pixi', 'poetry', 'conda', 'venv', 'none'];
/** Tools that build a per-folder environment from the project's lock file. */
const PER_FOLDER = new Set(['uv', 'pixi', 'poetry']);
/**
 * Where a task makes an overlay environment for another project it uses (conda and venv), inside its run folder
 * (ignored by git, never kept); this project's own goes in the branch's overlay (see branchEnvs.js).
 */
export const OVERLAY = `${RUN_FOLDER}/env`;

const isWin = process.platform === 'win32';

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function list(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** A clean setting, or null when `raw` isn't one. */
export function cleanEnv(raw) {
  if (!raw || typeof raw !== 'object' || !ENV_KINDS.includes(raw.kind)) return null;
  const text = (v) => (typeof v === 'string' && !/[\r\n\0]/.test(v) ? v.trim() : '');
  if (raw.kind === 'conda') {
    const name = text(raw.name);
    return name ? { kind: 'conda', name } : null;
  }
  if (raw.kind === 'venv') {
    const folder = text(raw.folder);
    return folder ? { kind: 'venv', folder } : null;
  }
  return { kind: raw.kind };
}

/** The setting saved for the project whose data folder is `dataDir`, or null. */
export function readEnv(dataDir) {
  if (!dataDir) return null;
  try {
    return cleanEnv(JSON.parse(fs.readFileSync(path.join(dataDir, ENV_FILE), 'utf8')));
  } catch {
    return null;
  }
}

/**
 * Save the setting. `raw` null (or { kind: 'guess' }) forgets it, so jobs go by the guess again. Throws with a
 * plain-language message when it isn't complete. Returns what was saved (or null).
 */
export function saveEnv(dataDir, raw) {
  const file = path.join(dataDir, ENV_FILE);
  if (!raw || raw.kind === 'guess') {
    fs.rmSync(file, { force: true });
    return null;
  }
  const env = cleanEnv(raw);
  if (!env) {
    if (raw.kind === 'conda') throw new Error('Type the name of the conda environment');
    if (raw.kind === 'venv') throw new Error('Type the folder of the virtual environment');
    throw new Error('Pick how the code runs');
  }
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(env, null, 2));
  return env;
}

/** The lines of TOML section `[header]` in `text` (up to the next section), or null when it has none. */
function tomlSection(text, header) {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `[${header}]`);
  if (start < 0) return null;
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s*\[/.test(l)) break;
    out.push(l);
  }
  return out.join('\n');
}

const hasSection = (text, prefix) => !!text && new RegExp(`^\\s*\\[${prefix.replace(/\./g, '\\.')}[\\].]`, 'm').test(text);

/**
 * A guess at how the project in `folder` runs, from its files: { kind, name?, folder?, why } (`why`: the file it
 * went by), or { kind: 'none', why: null } when nothing gives it away.
 */
export function guessEnv(folder) {
  const has = (f) => !!folder && fs.existsSync(path.join(folder, f));
  const pyproject = folder ? readText(path.join(folder, 'pyproject.toml')) : null;
  if (has('uv.lock')) return { kind: 'uv', why: 'uv.lock' };
  if (has('pixi.lock')) return { kind: 'pixi', why: 'pixi.lock' };
  if (has('pixi.toml')) return { kind: 'pixi', why: 'pixi.toml' };
  if (has('poetry.lock')) return { kind: 'poetry', why: 'poetry.lock' };
  for (const f of ['environment.yml', 'environment.yaml']) {
    const m = /^name:\s*["']?([^\s"'#]+)/m.exec((folder && readText(path.join(folder, f))) ?? '');
    if (m) return { kind: 'conda', name: m[1], why: f };
  }
  if (hasSection(pyproject, 'tool.pixi')) return { kind: 'pixi', why: 'pyproject.toml' };
  for (const f of ['.venv', 'venv', 'env', '.env']) {
    if (fs.existsSync(path.join(folder ?? '', f, 'pyvenv.cfg'))) return { kind: 'venv', folder: f, why: f };
  }
  if (hasSection(pyproject, 'tool.poetry')) return { kind: 'poetry', why: 'pyproject.toml' };
  if (hasSection(pyproject, 'tool.uv')) return { kind: 'uv', why: 'pyproject.toml' };
  return { kind: 'none', why: null };
}

/** Folders where conda installations usually live (each may have envs/<name>). */
function condaRoots({ home, env }) {
  const roots = [];
  if (env.CONDA_EXE) roots.push(path.dirname(path.dirname(env.CONDA_EXE)));
  if (env.MAMBA_ROOT_PREFIX) roots.push(env.MAMBA_ROOT_PREFIX);
  if (env.CONDA_PREFIX) {
    // An active environment: its installation is the folder above envs/, or itself (base).
    const p = env.CONDA_PREFIX;
    roots.push(path.basename(path.dirname(p)) === 'envs' ? path.dirname(path.dirname(p)) : p);
  }
  for (const n of ['miniconda3', 'anaconda3', 'miniforge3', 'mambaforge', 'micromamba', 'miniconda', 'anaconda', '.conda']) roots.push(path.join(home, n));
  if (!isWin) roots.push('/opt/conda', '/opt/miniconda3', '/opt/anaconda3', '/opt/miniforge3', '/usr/local/miniconda3', '/usr/local/anaconda3');
  return [...new Set(roots)];
}

const isCondaEnv = (p) => !!p && isDir(path.join(p, 'conda-meta'));

/**
 * The folder of the conda environment called `name` (or at the folder `name`), or null when it can't be found on
 * this computer. Looks where conda keeps its list of environments (~/.conda/environments.txt) and in the usual places.
 */
export function condaPrefix(name, { home = os.homedir(), env = process.env } = {}) {
  if (!name) return null;
  if (path.isAbsolute(name) || name.startsWith('~')) {
    const p = name.startsWith('~') ? path.join(home, name.slice(1)) : name;
    return isCondaEnv(p) ? path.resolve(p) : null;
  }
  const roots = condaRoots({ home, env });
  if (name === 'base') return roots.find(isCondaEnv) ?? null;
  const known = (readText(path.join(home, '.conda', 'environments.txt')) ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const envDirs = [env.CONDA_ENVS_PATH, env.CONDA_ENVS_DIRS].filter(Boolean).flatMap((s) => s.split(path.delimiter));
  const candidates = [
    ...known.filter((p) => path.basename(p) === name),
    ...envDirs.map((d) => path.join(d, name)),
    ...roots.map((r) => path.join(r, 'envs', name)),
  ];
  return candidates.find(isCondaEnv) ?? null;
}

/** The Python of the environment at `prefix` (a conda environment or a venv), or null. */
export function prefixPython(prefix) {
  if (!prefix) return null;
  for (const p of isWin ? ['python.exe', 'Scripts/python.exe'] : ['bin/python', 'bin/python3']) {
    if (fs.existsSync(path.join(prefix, p))) return path.join(prefix, p);
  }
  return null;
}

/** The folder of the environment's programs (python, pip, …). */
const binOf = (prefix, kind) => (isWin ? (kind === 'venv' ? path.join(prefix, 'Scripts') : prefix) : path.join(prefix, 'bin'));

/**
 * `env` (a setting) with where it is on this computer: conda gets `prefix`, a venv `prefix` (its absolute folder;
 * relative ones are inside the project in `projectPath`); both get `python` and `found` (whether it is there).
 */
export function resolveEnv(env, projectPath, opts = {}) {
  if (!env) return null;
  if (env.kind === 'conda') {
    const prefix = condaPrefix(env.name, opts);
    return { ...env, prefix, python: prefixPython(prefix), found: !!prefix };
  }
  if (env.kind === 'venv') {
    const home = opts.home ?? os.homedir();
    const f = env.folder.startsWith('~') ? path.join(home, env.folder.slice(1)) : env.folder;
    const prefix = path.resolve(projectPath ?? '.', f);
    const python = prefixPython(prefix);
    return { ...env, prefix, python, found: !!python };
  }
  return { ...env };
}

/**
 * What jobs for the project in `projectPath` go by: the saved setting, else the guess (with `guessed: true` and
 * `why`), resolved (see resolveEnv()). Null when it is none / don't know.
 */
export function effectiveEnv({ dataDir, projectPath }, opts = {}) {
  const saved = readEnv(dataDir);
  const guess = saved ? null : guessEnv(projectPath);
  const env = saved ?? (guess?.kind && guess.kind !== 'none' ? { ...cleanEnv(guess), guessed: true, why: guess.why } : null);
  if (!env || env.kind === 'none') return null;
  return resolveEnv(env, projectPath, opts);
}

const PYTHON_FILES = new Set(['pyproject.toml', 'setup.py', 'setup.cfg', 'Pipfile', 'poetry.lock', 'uv.lock', 'pixi.toml', 'pixi.lock', 'tox.ini', 'environment.yml', 'environment.yaml']);
const NOT_SCANNED = new Set(['node_modules', 'venv', 'env', '__pycache__', 'site-packages']);

/**
 * Whether the project in `folder` looks like a Python project: a Python project file (pyproject.toml, a
 * requirements file, a lock file, …) or a .py file / notebook in it or one folder down (src/, the package). Used so the
 * window can say "not a Python project" instead of asking about an environment there is nothing to set for.
 */
export function looksLikePython(folder) {
  if (!folder) return false;
  const isCode = (name) => /\.(py|ipynb)$/i.test(name) || PYTHON_FILES.has(name) || /^requirements.*\.(txt|in)$/i.test(name);
  const top = list(folder);
  if (top.some((e) => e.isFile() && isCode(e.name))) return true;
  if (guessEnv(folder).kind !== 'none') return true;
  for (const d of top) {
    if (!d.isDirectory() || d.name.startsWith('.') || NOT_SCANNED.has(d.name)) continue;
    if (list(path.join(folder, d.name)).some((e) => e.isFile() && /\.(py|ipynb)$/i.test(e.name))) return true;
  }
  return false;
}

/**
 * For the project menu's window: { saved, guess, effective, python, tools } (see effectiveEnv(), looksLikePython();
 * `tools`: the other toolchains found in the project's files, [{ id, dir, why, label }], see projectTools()).
 */
export function envState({ dataDir, projectPath }, opts = {}) {
  const tools = projectTools(projectPath).map((t) => ({ id: t.id, dir: t.dir, why: t.why, label: toolLabel(t) }));
  return { saved: readEnv(dataDir), guess: guessEnv(projectPath), effective: effectiveEnv({ dataDir, projectPath }, opts), python: looksLikePython(projectPath), tools };
}

// --- Where the person's own environment keeps its packages (for depLinks.js) ----------------------------------

/** Poetry's own folder of virtual environments. */
function poetryVenvsDir({ home, env }) {
  if (env.POETRY_VIRTUALENVS_PATH) return env.POETRY_VIRTUALENVS_PATH;
  if (env.POETRY_CACHE_DIR) return path.join(env.POETRY_CACHE_DIR, 'virtualenvs');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Caches', 'pypoetry', 'virtualenvs');
  if (isWin) return path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'pypoetry', 'Cache', 'virtualenvs');
  return path.join(env.XDG_CACHE_HOME ?? path.join(home, '.cache'), 'pypoetry', 'virtualenvs');
}

/**
 * The folders of the environments poetry made for the project in `projectPath` in its own cache (named after the
 * project and a hash of its folder, the way poetry names them).
 */
export function poetryEnvs(projectPath, opts = {}) {
  const home = opts.home ?? os.homedir();
  const env = opts.env ?? process.env;
  const name = poetryProjectName(projectPath);
  if (!name) return [];
  let real;
  try {
    real = fs.realpathSync(projectPath);
  } catch {
    return [];
  }
  const prefix = `${poetryEnvName(name, real)}-py`;
  const dir = poetryVenvsDir({ home, env });
  return list(dir).filter((e) => e.name.startsWith(prefix)).map((e) => path.join(dir, e.name));
}

/**
 * The project's name in the pyproject.toml in `projectPath` (under [tool.poetry], else [project]), which poetry names
 * its environments for the project after; null when it has none.
 */
export function poetryProjectName(projectPath) {
  const text = projectPath ? readText(path.join(projectPath, 'pyproject.toml')) : null;
  const section = tomlSection(text, 'tool.poetry') ?? tomlSection(text, 'project');
  return /^\s*name\s*=\s*["']([^"']+)["']/m.exec(section ?? '')?.[1] ?? null;
}

/** The start of the name poetry gives the environments of project `name` in the folder `real` (without -py3.x). */
export function poetryEnvName(name, real) {
  const sanitized = name.toLowerCase().replace(/[ $`!*@"\\\r\n\t]/g, '_').slice(0, 42);
  const hash = crypto.createHash('sha256').update(isWin ? real.toLowerCase() : real).digest('base64url').slice(0, 8);
  return `${sanitized}-${hash}`;
}

/**
 * The Python version of the environment poetry uses for the project in `projectPath` when it was picked with
 * `poetry env use` (written in envs.toml in poetry's folder of environments, under the name poetry gives the project),
 * e.g. "3.11", or null.
 */
function poetryChosenMinor(projectPath, opts = {}) {
  const home = opts.home ?? os.homedir();
  const env = opts.env ?? process.env;
  const text = readText(path.join(poetryVenvsDir({ home, env }), 'envs.toml'));
  if (!text) return null;
  const name = poetryProjectName(projectPath);
  if (!name) return null;
  let real;
  try {
    real = fs.realpathSync(projectPath);
  } catch {
    return null;
  }
  const section = tomlSection(text, poetryEnvName(name, real));
  return /^\s*minor\s*=\s*["']([^"']+)["']/m.exec(section ?? '')?.[1] ?? null;
}

const isVenv = (p) => fs.existsSync(path.join(p, 'pyvenv.cfg'));

/**
 * The environments the person uses for the project in `projectPath`, per its setting `env` (see effectiveEnv()):
 * [{ path: its folder, name: how to call it, default? }]. The conda environment or venv from the setting; for uv the
 * project's `.venv`; for poetry its in-project `.venv` (poetry uses one that is there) and the ones it made in its own
 * cache; for pixi every environment in `.pixi/envs`. `default: true` marks the one the tool runs commands with, when
 * that can be told (pixi's `default`, poetry's `.venv` or the one picked with `poetry env use`).
 * Nothing for none / don't know: never the environment Branch Space itself was started in.
 */
export function envFolders(env, projectPath, opts = {}) {
  if (!env) return [];
  const out = [];
  if ((env.kind === 'conda' || env.kind === 'venv') && env.prefix && env.found) {
    out.push({ path: env.prefix, name: env.kind === 'conda' ? `conda environment \`${env.name}\`` : `virtual environment \`${env.folder}\`` });
  }
  if (!projectPath) return out;
  if (env.kind === 'uv') {
    const p = path.join(projectPath, '.venv');
    if (isVenv(p)) out.push({ path: p, name: 'uv environment `.venv`', default: true });
  }
  if (env.kind === 'pixi') {
    const dir = path.join(projectPath, '.pixi', 'envs');
    for (const e of list(dir)) if (e.isDirectory()) out.push({ path: path.join(dir, e.name), name: `pixi environment \`${e.name}\``, ...(e.name === 'default' ? { default: true } : {}) });
  }
  if (env.kind === 'poetry') {
    const inProject = path.join(projectPath, '.venv');
    if (isVenv(inProject)) out.push({ path: inProject, name: 'poetry environment `.venv`', default: true });
    const minor = isVenv(inProject) ? null : poetryChosenMinor(projectPath, opts);
    for (const p of poetryEnvs(projectPath, opts)) {
      out.push({ path: p, name: `poetry environment \`${path.basename(p)}\``, ...(minor && path.basename(p).endsWith(`-py${minor}`) ? { default: true } : {}) });
    }
  }
  return out;
}

/** The environments a tool that builds a folder's own environment (uv, poetry, pixi) has made in `folder`. */
function folderEnvs(kind, folder) {
  if (kind === 'uv' || kind === 'poetry') {
    const p = path.join(folder, '.venv');
    return isVenv(p) ? [p] : [];
  }
  if (kind === 'pixi') {
    const dir = path.join(folder, '.pixi', 'envs');
    const all = list(dir).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
    const def = all.filter((p) => path.basename(p) === 'default');
    return def.length ? def : all;
  }
  return [];
}

/**
 * The one place that says which Python environments a project's commands use (their folders, to look for editable
 * installs in, see ownImports.js and runDeps.js): from envFolders(), the default ones where the tool's default can be
 * told (else all of them), and for a run in another folder `folder` (a branch's copy) with uv, poetry or pixi also
 * the environment that tool made in that folder, if it is there. [] with no setting or guess (`env` null): Branch
 * Space's own VIRTUAL_ENV or CONDA_PREFIX is never used, since every project would share it.
 */
export function envPrefixes(env, projectPath, { folder = null, ...opts } = {}) {
  if (!env) return [];
  const all = envFolders(env, projectPath, opts);
  const defaults = all.filter((e) => e.default);
  const out = (defaults.length ? defaults : all).map((e) => e.path);
  if (folder && PER_FOLDER.has(env.kind)) out.push(...folderEnvs(env.kind, folder));
  const seen = new Set();
  return out.filter((p) => {
    let key;
    try {
      key = fs.realpathSync(p);
    } catch {
      key = path.resolve(p);
    }
    return !seen.has(key) && seen.add(key);
  });
}

// --- Jobs --------------------------------------------------------------------------------------------------------

const sh = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/** The words for where the setting came from. */
function source(env) {
  return env.guessed
    ? ` (Branch Space guessed this from the project's \`${env.why}\`; the person hasn't confirmed it, so if it turns out wrong, say so in your summary)`
    : ' (from the project\'s settings)';
}

/** How the person brings their own environment up to date after merging, for the summary. */
function updateHint(env) {
  switch (env.kind) {
    case 'uv':
      return '`uv sync`';
    case 'pixi':
      return '`pixi install`';
    case 'poetry':
      return '`poetry install`';
    case 'conda':
      return `\`conda env update -n ${env.name} -f environment.yml\` or \`conda install -n ${env.name} <package>\``;
    default:
      return `\`${env.python ? sh(env.python) : `${env.folder}/bin/python`} -m pip install <package>\``;
  }
}

/** The Python of an overlay environment in the folder `overlay`. */
export const overlayPython = (overlay) => (isWin ? path.join(overlay, 'Scripts', 'python.exe') : path.join(overlay, 'bin', 'python'));

/**
 * The command that makes an overlay environment in `overlay` on top of `env` (a resolved conda environment or venv).
 * A conda environment's Python is its own interpreter, so `--system-site-packages` sees its packages. A venv's isn't
 * (that would show the packages of the Python it was made from instead), so the overlay gets a .pth file listing the
 * venv's own package folders: they come after the overlay's own, so what is installed there wins.
 */
export function overlayCommand(env, overlay) {
  const python = env?.python ?? 'python';
  const sites = env?.kind === 'venv' && env.prefix ? prefixSitePackages(env.prefix) : [];
  if (!sites.length) return `${sh(python)} -m venv --system-site-packages ${sh(overlay)}`;
  const code = `import sysconfig, pathlib; pathlib.Path(sysconfig.get_path("purelib"), "branch-space-base.pth").write_text(${JSON.stringify(`${sites.join('\n')}\n`)})`;
  return `${sh(python)} -m venv ${sh(overlay)} && ${sh(overlayPython(overlay))} -c ${sh(code)}`;
}

/**
 * Overlay steps for an environment the person uses themselves (`env`: a resolved conda environment or venv).
 * `overlay`: the branch's own overlay (see branchEnvs.js), kept for everything that runs the branch afterwards;
 * `packages`: what is in it already (made by Branch Space before the task started), if anything.
 */
function overlaySteps(env, overlay, { listFile, packages = [] }) {
  const opy = overlayPython(overlay);
  const has = packages.length
    ? `  This branch already has its own overlay environment at \`${overlay}\`, with ${packages.join(', ')} installed, and it is first on your PATH. ` +
      `Use it, and install any further new package into it too (step 2 without making it again).`
    : null;
  return [
    ...(has ? [has] : []),
    `  1. Add it to the project's own list of dependencies (${listFile}), so it is part of the branch.`,
    `  2. Make the branch's own overlay environment on top of the person's, if it isn't there yet: \`${overlayCommand(env, overlay)}\` ` +
      `(once), then install only the new packages into it: \`${sh(opy)} -m pip install <package>\`. It is kept outside this folder for this branch ` +
      '(everything that runs the branch later uses it, and Branch Space rebuilds it from the dependency list when needed), and removed once the branch is merged or removed.',
    `  3. From then on run everything with the overlay's Python (\`${sh(opy)} -m pytest\`, \`${sh(opy)} script.py\`), which still sees all of the person's packages.`,
    `  4. Check it with \`${sh(opy)} -m pip check\`. If a new package needed a different version of something that is already in the person's ` +
      'environment (pip says so when installing, or pip check complains), say so in your summary: their own environment would need that change too.',
    '  If a package is only available from conda (not from PyPI), don\'t install it anywhere: add it to the list, and say in your summary that it couldn\'t be tried here.',
  ];
}

/**
 * The lines in Claude's instructions about how this project's code runs: `env` from effectiveEnv(), `work` the job's
 * folder, `overlay` the branch's own overlay environment for a conda environment or venv (see branchEnvs.js; without
 * one, an overlay in the job's run folder), `packages` what is installed there already, `tools` the project's other
 * toolchains (Node, Cargo, Go, CMake; projectTools() in toolchains.js on the job's folder). Nothing when there is
 * neither a Python setting nor another toolchain.
 */
export function envPrompt(env, { work = null, overlay = null, packages = [], tools = [] } = {}) {
  const py = pythonLines(env, { work, overlay, packages });
  const other = toolsPrompt(tools ?? []);
  if (!py.length && !other.length) return [];
  const head = !other.length ? 'How this project\'s code runs (its Python environment):' : py.length ? 'How this project\'s code runs (its Python environment and its other tools):' : 'How this project\'s code runs (found from its files):';
  const hints = [...(py.length ? [updateHint(env)] : []), ...toolUpdateHints(tools ?? [])];
  return [
    '',
    head,
    ...py,
    ...other,
    ...(py.length ? [`- ${PY_NEVER}`] : []),
    ...(other.length ? [`- ${toolsNever(tools)}`] : []),
    '- If you added any packages, say so clearly in your final summary, on a line of its own: `New packages this branch needs: <name and version, …>`, ' +
      `so the person can update their own ${py.length ? 'environment' : 'copy'} after merging (for example with ${hints.join(', ')}).`,
  ];
}

const PY_NEVER =
  'Never install anything into an environment the person uses themselves (no `pip install`, `conda install`, `uv pip install`, ' +
  '`pixi global install` or the like into it, whatever the tool): their environments stay exactly as they are.';

/** envPrompt()'s lines about the Python environment `env`, or [] without one. */
function pythonLines(env, { work, overlay, packages }) {
  if (!env) return [];
  const lines = [];
  switch (env.kind) {
    case 'uv':
      lines.push(
        `- It runs with uv${source(env)}. Run things with \`uv run <command>\` in this folder (for example \`uv run pytest\`). ` +
          'uv builds this folder\'s own environment (`.venv` here) from this branch\'s uv.lock; it is not the person\'s own, and it is removed together with this folder.',
        '- If the task needs a new package, add it with `uv add <package>`: it goes into pyproject.toml and uv.lock, so it is part of the branch.',
      );
      break;
    case 'pixi':
      lines.push(
        `- It runs with pixi${source(env)}. Run things with \`pixi run <command>\` in this folder (for example \`pixi run pytest\`, or a task from pixi.toml). ` +
          'pixi builds this folder\'s own environment (`.pixi` here) from this branch\'s lock file; it is not the person\'s own, and it is removed together with this folder.',
        '- If the task needs a new package, add it with `pixi add <package>` (`pixi add --pypi <package>` for one only on PyPI): it goes into the manifest and pixi.lock, so it is part of the branch.',
      );
      break;
    case 'poetry':
      lines.push(
        `- It runs with poetry${source(env)}. First \`poetry install\` in this folder, then run things with \`poetry run <command>\` (for example \`poetry run pytest\`). ` +
          'poetry builds this folder\'s own environment (`.venv` here) from this branch\'s poetry.lock; it is not the person\'s own, and it is removed together with this folder.',
        '- If the task needs a new package, add it with `poetry add <package>`: it goes into pyproject.toml and poetry.lock, so it is part of the branch.',
      );
      break;
    case 'conda': {
      const at = env.found ? ` (at \`${env.prefix}\`)` : '';
      lines.push(`- It runs in the conda environment \`${env.name}\`${at}${source(env)}. This is the person's own environment.`);
      if (env.found) {
        lines.push(
          `  Its programs come first on your PATH, so \`python\` here is that environment's. You can also use \`conda run -n ${sh(env.name)} --no-capture-output <command>\` ` +
            `or its Python directly (\`${sh(env.python ?? path.join(env.prefix, 'bin', 'python'))} -m pytest\`).`,
        );
      } else {
        lines.push(`  It wasn't found on this computer, so try \`conda run -n ${sh(env.name)} --no-capture-output <command>\`; if that fails too, say so in your summary.`);
      }
      lines.push('- Rebuilding it for this task would be slow, so if the task needs a new package:');
      lines.push(...overlaySteps(env, overlay ?? path.join(work ?? '.', OVERLAY), { listFile: 'environment.yml, requirements.txt or pyproject.toml, whichever it uses', packages }));
      break;
    }
    case 'venv': {
      lines.push(`- It runs in the virtual environment \`${env.prefix}\`${source(env)}. This is the person's own environment.`);
      if (env.found) {
        lines.push(`  Its programs come first on your PATH, so \`python\` here is that environment's; you can also use its Python directly (\`${sh(env.python)} -m pytest\`).`);
      } else {
        lines.push('  It wasn\'t found on this computer, so use the Python you have; say so in your summary.');
      }
      lines.push('- Rebuilding it for this task would be slow, so if the task needs a new package:');
      lines.push(...overlaySteps(env, overlay ?? path.join(work ?? '.', OVERLAY), { listFile: 'requirements.txt or pyproject.toml, whichever it uses', packages }));
      break;
    }
    default:
      return [];
  }
  return lines;
}

/**
 * How this project's code runs (`env` from effectiveEnv(), `tools` its other toolchains from projectTools() in
 * toolchains.js), in a sentence or two for Claude when it runs the project's scripts without building a branch (the
 * chat's commands, and files made for the person). '' when there is neither.
 */
export function envHow(env, tools = []) {
  const py = pythonHow(env);
  return [py, toolsHow(tools ?? [], { also: !!py })].filter(Boolean).join(' ');
}

/** envHow()'s sentence about the Python environment `env`, or ''. */
function pythonHow(env) {
  if (!env) return '';
  const guessed = env.guessed ? ` (Branch Space guessed this from the project's \`${env.why}\`; if it seems wrong, say so)` : '';
  let how;
  switch (env.kind) {
    case 'uv':
      how = `This project's code runs with uv${guessed}: run its scripts and tools through it, for example \`uv run python script.py\` or \`uv run pytest\`.`;
      break;
    case 'pixi':
      how = `This project's code runs with pixi${guessed}: run its scripts and tools through it, for example \`pixi run python script.py\`, or a task from pixi.toml with \`pixi run <task>\`.`;
      break;
    case 'poetry':
      how =
        `This project's code runs with poetry${guessed}: run its scripts and tools through it, for example \`poetry run python script.py\`. ` +
        'In a copy of the branch (not the project\'s own folder) that copy\'s own environment may need `poetry install` first.';
      break;
    case 'conda':
      how = env.found
        ? `This project's code runs in the person's conda environment \`${env.name}\`${guessed}: its programs come first on the PATH where commands run, so plain \`python script.py\` uses it.`
        : `This project's code runs in the person's conda environment \`${env.name}\`${guessed}, which wasn't found on this computer: try \`conda run -n ${sh(env.name)} --no-capture-output python script.py\`.`;
      break;
    case 'venv':
      how = env.found
        ? `This project's code runs in the person's virtual environment \`${env.prefix}\`${guessed}: its programs come first on the PATH where commands run, so plain \`python script.py\` uses it.`
        : `This project's code runs in the virtual environment \`${env.prefix}\`${guessed}, which wasn't found on this computer: commands get whatever Python is there, so say so if that seems to be why one fails.`;
      break;
    default:
      return '';
  }
  return how;
}

/**
 * What the chat's Claude is told about how this project's code runs (`env`, and `tools` as for envHow()), so the
 * commands it asks to run (see runHowTo in chatRuns.js) run the way a task would run them. '' when there is neither.
 */
export function chatEnvNote(env, tools = []) {
  const py = pythonHow(env);
  const other = toolsHow(tools ?? [], { also: !!py });
  if (!py && !other) return '';
  // (A branch whose dependency files add packages runs with its own overlay environment, see branchEnvs.js.)
  const own = py && (env.kind === 'conda' || env.kind === 'venv') && env.found
    ? ' On a branch whose dependency list (environment.yml, requirements.txt, pyproject.toml) adds packages, Branch Space runs commands with that ' +
      'branch\'s own overlay environment on top of it, with those packages installed, and builds it before the command runs when needed.'
    : '';
  const forms = [...(py ? ['pip install', 'conda install'] : []), ...(other ? globalForms(tools) : [])].map((f) => `\`${f}\``);
  const where = py && other ? 'into an environment the person uses themselves or globally' : py ? 'into an environment the person uses themselves' : 'globally or system-wide';
  return (
    `${[py + own, other].filter(Boolean).join(' ')} Never ask to install packages ${where} (no ${forms.join(', ')} or the like): ` +
    'if a package is missing, explain which and offer a task, which adds it to the branch\'s dependency list the safe way.'
  );
}

/**
 * The line about the environment of another project this one uses (`dep`: a job's dep with `env` and `copy`). `work`:
 * the job's folder, where an overlay for that project would go.
 */
export function depEnvLine(dep, { work = null } = {}) {
  const env = dep.env;
  if (!env || !dep.copy) return [];
  const cd = `cd ${sh(dep.copy)} && `;
  const n = dep.name;
  switch (env.kind) {
    case 'uv':
      return [`  ${n} runs with uv: run its own tests in its copy with \`${cd}uv run pytest\` (uv builds the copy's own environment from its uv.lock; a new package for ${n} goes in with \`uv add\` there).`];
    case 'pixi':
      return [`  ${n} runs with pixi: run its own tests in its copy with \`${cd}pixi run pytest\` (or a task from its pixi.toml; a new package for ${n} goes in with \`pixi add\` there).`];
    case 'poetry':
      return [`  ${n} runs with poetry: run its own tests in its copy with \`${cd}poetry install && poetry run pytest\` (a new package for ${n} goes in with \`poetry add\` there).`];
    case 'conda':
    case 'venv': {
      const what = env.kind === 'conda' ? `the conda environment \`${env.name}\`${env.found ? ` (\`${env.prefix}\`)` : ''}` : `the virtual environment \`${env.prefix}\``;
      const py = env.python ?? (env.kind === 'conda' ? null : 'python');
      const run = py ? `\`${cd}${sh(py)} -m pytest\`` : `\`${cd}conda run -n ${sh(env.name)} --no-capture-output python -m pytest\``;
      const overlay = path.join(work ?? '.', `${OVERLAY}-${n.replace(/[^\w.-]+/g, '_')}`);
      const opy = overlayPython(overlay);
      return [
        `  ${n} runs in ${what}, the person's own: run its own tests in its copy with ${run}, and never install into it. ` +
          `If ${n} needs a new package, add it to ${n}'s own list of dependencies, make an overlay environment for it on top of that one ` +
          `(\`${overlayCommand(env, overlay)}\`), install only the new packages there (\`${sh(opy)} -m pip install <package>\`) and run ${n}'s tests with ` +
          `\`${cd}${sh(opy)} -m pytest\`; name the new packages in your summary too.`,
      ];
    }
    default:
      return [];
  }
}

/**
 * The extra environment for a job's process (see Jobs.jobEnv): a conda environment or venv is put first on PATH (as
 * activating it would); for uv, pixi and poetry, any environment active where Branch Space was started is left out,
 * so the tools use the task folder's own (poetry is told to make it in the folder). `undefined` removes a variable.
 * `ownFolder`: it runs in the project's own folder (a chat command on the main line), where poetry keeps using the
 * person's environment as it would for them, instead of making a new one there. `overlay`: the branch's own overlay
 * environment (see branchEnvs.js), for a conda environment or venv: its programs come before the environment's
 * (whose programs, conda's own tools among them, still come next) and it is the active one (VIRTUAL_ENV).
 */
export function envProcess(env, base = process.env, { ownFolder = false, overlay = null } = {}) {
  if (!env) return {};
  const out = {};
  if ((env.kind === 'conda' || env.kind === 'venv') && env.found) {
    out.PATH = [binOf(env.prefix, env.kind), base.PATH ?? base.Path].filter(Boolean).join(path.delimiter);
    out.PYTHONHOME = undefined;
    if (env.kind === 'conda') Object.assign(out, { CONDA_PREFIX: env.prefix, CONDA_DEFAULT_ENV: env.name, VIRTUAL_ENV: undefined });
    else Object.assign(out, { VIRTUAL_ENV: env.prefix, CONDA_PREFIX: undefined, CONDA_DEFAULT_ENV: undefined });
    if (overlay && !ownFolder) Object.assign(out, withOverlay(out, overlay));
  } else if (PER_FOLDER.has(env.kind)) {
    Object.assign(out, { VIRTUAL_ENV: undefined, CONDA_PREFIX: undefined, CONDA_DEFAULT_ENV: undefined, UV_PROJECT_ENVIRONMENT: undefined });
    if (env.kind === 'poetry' && !ownFolder) Object.assign(out, { POETRY_VIRTUALENVS_CREATE: 'true', POETRY_VIRTUALENVS_IN_PROJECT: 'true' });
  }
  return out;
}

/**
 * What changes in a process's environment `env` (with its PATH) to use the branch overlay `overlay` (see
 * branchEnvs.js): its programs first on PATH, the rest after, and it is the active environment.
 */
export function withOverlay(env, overlay) {
  const bin = binOf(overlay, 'venv');
  const rest = String(env?.PATH ?? env?.Path ?? process.env.PATH ?? '').split(path.delimiter).filter((p) => p && p !== bin);
  return { PATH: [bin, ...rest].join(path.delimiter), VIRTUAL_ENV: overlay, PYTHONHOME: undefined };
}

/**
 * The bring-along items for a copy run with `env` (see bringAlong.js), without the folder the tool builds its own
 * environment in (`.venv` for uv and poetry, `.pixi` for pixi): brought along, it would be the person's own, and the
 * tool would install into it.
 */
export function withoutEnvFolder(items, env) {
  if (!Array.isArray(items) || !env || !PER_FOLDER.has(env.kind)) return items;
  const own = env.kind === 'pixi' ? '.pixi' : '.venv';
  return items.filter((i) => {
    const p = typeof i === 'string' ? i : i?.path;
    return p !== own && !String(p ?? '').startsWith(`${own}/`);
  });
}
