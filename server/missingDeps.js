// Saying when the project's own folder has its dependencies not installed.
//
// Commands and Console jobs that run in the project's own folder (the person's checkout, e.g. a chat on the main line)
// never get packages installed by Branch Space: that folder is the person's (see nodeInstallPrep in nodeInstall.js).
// When its dependencies were never installed, such a command fails with an unhelpful error (`eslint: not found`,
// `ModuleNotFoundError`). So before it starts there, missingDepsPrep() writes one `Branch Space:` line per missing
// part into its output, saying what is missing and the exact command that installs it from the lock file, and the
// chat's Claude is told the same (missingDepsNote). Nothing is ever installed here.
//
// Each ecosystem is one entry in MISSING_CHECKS: when it applies in a folder and how it tells its packages aren't
// installed, by file-existence checks only (never running a package manager, so it is quick). It only speaks when the
// lack is clear; where an ecosystem isn't covered, or the environment may live somewhere it can't see, it says nothing.
// Cargo and Go fetch their dependencies themselves when building, so they have no entry. A project is looked at in its
// top folder and one folder down (a `web/` frontend), as toolchains.js does.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nodeLock } from './nodeInstall.js';
import { condaPrefix, guessEnv, poetryEnvs, poetryProjectName } from './projectEnv.js';
import { subfolders } from './toolchains.js';

const isWin = process.platform === 'win32';
const has = (folder, f) => fs.existsSync(path.join(folder, f));

/** Whether `p` exists at all (a link counts, even a broken one: someone put it there on purpose). */
function present(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function dirs(p) {
  try {
    return fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory() || e.isSymbolicLink());
  } catch {
    return [];
  }
}

/** Whether an environment variable is set to something false-like ("false", "0", "no"). */
const isOff = (v) => /^(false|0|no|off)$/i.test(String(v ?? '').trim());

/** How each Node package manager is named in the line. */
const NODE_NAMES = { npm: 'npm', pnpm: 'pnpm', yarn: 'Yarn', bun: 'Bun' };

/** Whether pixi is set to keep its environments outside the project (`detached-environments` in a pixi config). */
function pixiDetached(folder, { home, env }) {
  const configs = [
    path.join(folder, '.pixi', 'config.toml'),
    env.PIXI_HOME ? path.join(env.PIXI_HOME, 'config.toml') : null,
    path.join(home, '.pixi', 'config.toml'),
    path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'pixi', 'config.toml'),
    process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'pixi', 'config.toml') : null,
  ].filter(Boolean);
  return configs.some((f) => /detached-environments\s*=\s*(true|["'])/.test(readText(f) ?? ''));
}

/** Whether poetry is set not to make an environment of its own (it then installs into whatever Python is active). */
function poetryNoVenv(folder, { env }) {
  if (isOff(env.POETRY_VIRTUALENVS_CREATE)) return true;
  return /^\s*create\s*=\s*false/m.test(readText(path.join(folder, 'poetry.toml')) ?? '');
}

/**
 * The ecosystems. `applies(folder, ctx)` says whether the folder uses it, giving what was found (or null); `missing(
 * found, folder, ctx)` says, from file checks alone, whether its packages clearly aren't installed: { what, why,
 * command, note? } (`what`: what the folder lacks, after "this folder"; `why`: the file that says so and its tool;
 * `command`: what installs them from the lock file, run in that folder; `note`: one more short sentence), or null.
 * `ctx`: { env: the process environment, home, setting: the project's Python setting (effectiveEnv) for the top folder,
 * or null; top: whether it is the top folder }. Python entries (`python: true`) apply to the one kind the folder uses:
 * at the top the project's setting, else guessEnv(). Another ecosystem is one more entry.
 */
export const MISSING_CHECKS = [
  {
    id: 'node',
    applies: (folder) => nodeLock(folder),
    missing(lock, folder) {
      if (present(path.join(folder, 'node_modules'))) return null;
      // (Yarn Plug'n'Play installs without node_modules: its map is .pnp.cjs.)
      if (has(folder, '.pnp.cjs') || has(folder, '.pnp.js')) return null;
      return { what: 'has no node_modules', why: `${lock.lock} says ${NODE_NAMES[lock.tool] ?? lock.tool}`, command: lock.command };
    },
  },
  {
    id: 'uv',
    python: true,
    applies: (folder) => (has(folder, 'uv.lock') ? { lock: 'uv.lock' } : null),
    missing(found, folder, { env }) {
      // (uv may be told to keep the environment elsewhere.)
      if (env.UV_PROJECT_ENVIRONMENT || present(path.join(folder, '.venv'))) return null;
      return { what: 'has no .venv', why: 'uv.lock says uv', command: 'uv sync', note: '(`uv run` also does this by itself first.)' };
    },
  },
  {
    id: 'poetry',
    python: true,
    applies: (folder) => (has(folder, 'poetry.lock') ? { lock: 'poetry.lock' } : null),
    missing(found, folder, ctx) {
      if (present(path.join(folder, '.venv')) || poetryNoVenv(folder, ctx)) return null;
      // (Poetry's own environments are named after the project: without a name, they can't be looked for.)
      if (!poetryProjectName(folder) || poetryEnvs(folder, { home: ctx.home, env: ctx.env }).length) return null;
      return { what: 'has no Poetry environment', why: 'poetry.lock says Poetry', command: 'poetry install' };
    },
  },
  {
    id: 'pixi',
    python: true,
    applies: (folder) => (has(folder, 'pixi.lock') ? { lock: 'pixi.lock' } : has(folder, 'pixi.toml') ? { lock: 'pixi.toml' } : null),
    missing(found, folder, ctx) {
      if (dirs(path.join(folder, '.pixi', 'envs')).length || pixiDetached(folder, ctx)) return null;
      return { what: 'has no .pixi environment', why: `${found.lock} says pixi`, command: 'pixi install', note: '(`pixi run` also does this by itself first.)' };
    },
  },
  {
    id: 'conda',
    python: true,
    applies(folder, { setting, top }) {
      const guess = guessEnv(folder);
      if (guess.kind !== 'conda') return null;
      // (At the top, the environment the project is set to use, which may be named differently from the file's.)
      const name = top && setting?.kind === 'conda' ? setting.name : guess.name;
      return { file: guess.why, name, fileName: guess.name };
    },
    missing(found, folder, ctx) {
      if (!found.name || found.name.includes('/') || found.name.includes('\\')) return null;
      if (condaPrefix(found.name, { home: ctx.home, env: ctx.env })) return null;
      const named = found.name !== found.fileName ? ` -n ${found.name}` : '';
      return {
        what: `needs the conda environment \`${found.name}\`, which isn't on this computer`,
        why: `${found.file} says conda`,
        command: `conda env create -f ${found.file}${named}`,
      };
    },
  },
  {
    id: 'venv',
    python: true,
    // (Only a virtual environment the person set in the project's settings, inside the project, made from a
    // requirements.txt: anything else can't be told apart from a project run with some other Python.)
    applies(folder, { setting, top }) {
      if (!top || setting?.kind !== 'venv' || setting.guessed || !has(folder, 'requirements.txt')) return null;
      const rel = setting.folder;
      if (!rel || path.isAbsolute(rel) || rel.startsWith('~') || rel.split(/[\\/]/).includes('..') || !/^[\w.-]+$/.test(rel)) return null;
      return { folder: rel };
    },
    missing(found, folder) {
      if (present(path.join(folder, found.folder))) return null;
      const python = isWin ? `${found.folder}\\Scripts\\python` : `${found.folder}/bin/python`;
      return {
        what: `has no virtual environment \`${found.folder}\``,
        why: 'the project\'s settings say it runs in one',
        command: `python -m venv ${found.folder} && ${python} -m pip install -r requirements.txt`,
      };
    },
  },
];

/** The Python kind the folder uses: at the top the project's setting (null: none), below it guessed from its files. */
function pythonKind(folder, { setting, top }) {
  if (top) return setting?.kind ?? null;
  const g = guessEnv(folder).kind;
  return g === 'none' ? null : g;
}

/** What is missing in one folder (`dir`: relative to the project, '' for the top). */
function missingIn(folder, dir, { setting, env, home }) {
  const top = dir === '';
  const ctx = { env, home, setting: top ? setting : null, top };
  const out = [];
  const py = pythonKind(folder, ctx);
  // (A conda environment or venv that is found and works: nothing to say about the Python side.)
  if (top && setting?.found && (setting.kind === 'conda' || setting.kind === 'venv')) ctx.pythonOk = true;
  for (const check of MISSING_CHECKS) {
    if (check.python && (ctx.pythonOk || check.id !== py)) continue;
    let found;
    let lack;
    try {
      found = check.applies(folder, ctx);
      lack = found ? check.missing(found, folder, ctx) : null;
    } catch {
      lack = null;
    }
    if (lack) out.push({ id: check.id, dir, ...lack });
  }
  return out;
}

/**
 * The dependencies that clearly aren't installed in the project folder `folder`, in its top folder and one folder
 * down: [{ id, dir, what, why, command, note? }] (`dir`: '' for the top, else the folder, such as 'web'), in the order
 * of MISSING_CHECKS, top first. `setting`: the project's Python setting (effectiveEnv() in projectEnv.js), which the
 * top folder goes by: a conda environment or venv that is found means nothing is said about Python there. `env`: the
 * environment commands run with; `home`: the home folder (for tests). [] for no folder, or nothing missing.
 */
export function missingDeps(folder, { setting = null, env = process.env, home = os.homedir() } = {}) {
  if (!folder) return [];
  try {
    if (!fs.statSync(folder).isDirectory()) return [];
  } catch {
    return [];
  }
  const opts = { setting, env: env ?? {}, home };
  return [missingIn(folder, '', opts), ...subfolders(folder).map((d) => missingIn(path.join(folder, d), d, opts))].flat();
}

const sh = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/** The command for one missing part, run from the project's top folder. */
const commandOf = (m) => `${m.dir ? `cd ${sh(m.dir)} && ` : ''}${m.command}`;

/**
 * The `Branch Space:` line for each missing part (see missingDeps), as a command's output starts with it: "Branch
 * Space: this folder has no node_modules (package-lock.json says npm), so its packages aren't installed; run `npm ci`
 * here to install them."
 */
export function missingDepsLines(missing) {
  return (missing ?? []).map((m) => {
    const who = m.dir ? `${m.dir}/` : 'this folder';
    const why = m.dir ? `${m.dir}/${m.why}` : m.why;
    return `Branch Space: ${who} ${m.what} (${why}), so its packages aren't installed; run \`${commandOf(m)}\` here to install them.${m.note ? ` ${m.note}` : ''}`;
  });
}

/**
 * For a command starting in `folder`: the step that writes missingDepsLines() into its output first when `folder` is
 * the project's own folder (`projectPath`) and something is missing there, in the form chatJobs.js's `prepare` takes
 * (`(write, env) => changes to env`, here none; looked at again as it starts, with its environment). Null for any other
 * folder (a branch's copy installs its own, see nodeInstallPrep) or when nothing is missing. Never installs anything.
 * `setting()`: the project's Python setting (see missingDeps).
 */
export function missingDepsPrep(folder, projectPath, { setting = () => null, home } = {}) {
  if (!folder || !projectPath || path.resolve(folder) !== path.resolve(projectPath)) return null;
  const look = (env) => {
    try {
      return missingDeps(folder, { setting: setting(), env: env ?? process.env, ...(home ? { home } : {}) });
    } catch {
      return [];
    }
  };
  if (!look(process.env).length) return null;
  return async (write, env) => {
    for (const line of missingDepsLines(look(env))) write(`${line}\n`);
    return null;
  };
}

/**
 * What the chat's Claude is told when the commands it asks to run go in the project's own folder and its packages
 * aren't installed (see missingDeps), so it can suggest the install command instead of guessing why one fails; ''
 * when nothing is missing.
 */
export function missingDepsNote(missing) {
  if (!missing?.length) return '';
  const parts = missing.map((m) => `${m.dir ? `\`${m.dir}/\`` : 'the top folder'} ${m.what} (${m.why}; install with \`${commandOf(m)}\`)`);
  return `The project folder's dependencies aren't installed: ${parts.join('; ')}. Branch Space never installs anything there, ` +
    'and each command run there starts with a line saying so; when a command fails for that (a tool or module not found), ' +
    'say so and suggest that install command; ask to run it only if the person wants you to.';
}
