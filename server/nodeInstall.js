// Installed Node packages in a branch's copies.
//
// A branch's copy (a git worktree) only holds what git keeps, so a Node project's copy has no node_modules and its
// commands (`npm test`, a dev server) fail there. Before a command, Console job or terminal starts in such a copy,
// nodeInstallPrep() installs the packages from the branch's own lock file (`npm ci`, `pnpm install --frozen-lockfile`,
// `yarn install --frozen-lockfile` / `--immutable`, `bun install --frozen-lockfile`), writing what it does into the
// job's output. It is done again when the lock file changed since; node_modules made some other way (Claude or the
// person ran an install there) is left alone. Never in the project's own folder: that one is the person's.
//
// The person's own node_modules is never shared into a copy when the copy can install its own (withoutNodeModules,
// like .venv for uv): a copy's install, or a task adding a package, would change it, and a branch whose package.json
// differs would still run with the person's packages.
//
// The same goes for the copies of other projects' branches a command runs against (see runDeps.js): installInCopies()
// installs each from its own lock file before the command starts, saying whose copy it is, so that project's own
// node_modules is never shared into them either (RunDeps.bringInto leaves it out of its bring-along list).
//
// A note in node_modules (STAMP) says which lock file it was installed from. When the chat's own copy is made afresh
// at a branch's new tip, its node_modules is moved aside and back (parkNodeModules / unparkNodeModules), so the next
// command only installs again when the lock file changed.
//
// The copies of other projects' branches are made one per commit, so each new commit of such a branch is a new copy
// without node_modules. Before installing there, installInCopies() looks at that project's other copies: one whose
// node_modules Branch Space installed from the very same lock file is hard-linked over (reuseNodeModules), which takes
// a moment instead of a full install and leaves that copy as it was (a long run may still use it).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

/** The note in node_modules about what it was installed from. */
export const STAMP = '.branch-space-install.json';

/**
 * The package managers, by lock file, in the order they are looked for. Another one is one more entry: its lock file,
 * its program, and the command that installs exactly what the lock file says (never changing it).
 */
export const NODE_TOOLS = [
  { lock: 'pnpm-lock.yaml', tool: 'pnpm', args: () => ['install', '--frozen-lockfile'] },
  { lock: 'yarn.lock', tool: 'yarn', args: (pkg, folder) => (yarnBerry(pkg, folder) ? ['install', '--immutable'] : ['install', '--frozen-lockfile']) },
  { lock: 'bun.lock', tool: 'bun', args: () => ['install', '--frozen-lockfile'] },
  { lock: 'bun.lockb', tool: 'bun', args: () => ['install', '--frozen-lockfile'] },
  { lock: 'npm-shrinkwrap.json', tool: 'npm', args: () => ['ci'] },
  { lock: 'package-lock.json', tool: 'npm', args: () => ['ci'] },
];

/** Whether the project uses Yarn 2 or later (`packageManager` says so, or it has a .yarnrc.yml). */
function yarnBerry(pkg, folder) {
  const m = /^yarn@(\d+)/.exec(String(pkg?.packageManager ?? ''));
  if (m) return Number(m[1]) >= 2;
  return fs.existsSync(path.join(folder, '.yarnrc.yml'));
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * How the Node project in `folder` installs its packages from its lock file: { tool, lock, args, command } (`command`:
 * the whole command in words, for output and Claude), or null when it has no package.json or no lock file. With
 * several lock files, `packageManager` in package.json picks, else the first in NODE_TOOLS.
 */
export function nodeLock(folder) {
  if (!folder || !fs.existsSync(path.join(folder, 'package.json'))) return null;
  const pkg = readJson(path.join(folder, 'package.json')) ?? {};
  const found = NODE_TOOLS.filter((t) => fs.existsSync(path.join(folder, t.lock)));
  if (!found.length) return null;
  const named = /^([a-z]+)@/.exec(String(pkg.packageManager ?? ''))?.[1];
  const t = found.find((f) => f.tool === named) ?? found[0];
  const args = t.args(pkg, folder);
  return { tool: t.tool, lock: t.lock, args, command: [t.tool, ...args].join(' ') };
}

/** A short fingerprint of a file's contents, or null when it can't be read. */
function hashOf(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

/** What node_modules in `folder` is: 'missing', 'link' (a link, such as the person's own brought along) or 'folder'. */
function modulesKind(folder) {
  try {
    return fs.lstatSync(path.join(folder, 'node_modules')).isSymbolicLink() ? 'link' : 'folder';
  } catch {
    return 'missing';
  }
}

/** The note in `folder`'s node_modules, or null. */
export function readStamp(folder) {
  return readJson(path.join(folder, 'node_modules', STAMP));
}

/**
 * Whether the copy `folder` needs its packages installed: { need: 'missing'|'changed'|'failed', lock } or null. Not
 * needed without a lock file, when node_modules is a link (never installed into), or when node_modules was made some
 * other way (no note of ours) or from this same lock file.
 */
export function nodeInstallNeeded(folder) {
  const lock = nodeLock(folder);
  if (!lock) return null;
  const kind = modulesKind(folder);
  if (kind === 'link') return null;
  if (kind === 'missing') return { need: 'missing', lock };
  const stamp = readStamp(folder);
  if (!stamp) return null;
  if (stamp.ok === false) return { need: 'failed', lock };
  if (stamp.hash !== hashOf(path.join(folder, lock.lock))) return { need: 'changed', lock };
  // (Yarn Plug'n'Play keeps its map outside node_modules: gone with a copy made afresh.)
  if (stamp.pnp && !fs.existsSync(path.join(folder, '.pnp.cjs'))) return { need: 'missing', lock };
  return null;
}

/** Where `program` is on `PATH` (of `env`), or null. */
export function onPath(program, env = process.env) {
  const dirs = String(env?.PATH ?? env?.Path ?? '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = path.join(dir, program + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

const WHY = {
  missing: 'this branch\'s copy has no node_modules',
  changed: 'the lock file changed since they were installed',
  failed: 'the last install here failed',
};
// (The same, for the copy of another project's branch: see installInCopies.)
const WHY_THERE = { ...WHY, missing: 'its copy has no node_modules', failed: 'the last install there failed' };

// One install at a time in a folder: a second command starting meanwhile waits for it.
const running = new Map();

/**
 * Install the packages in the copy `folder` when needed (see nodeInstallNeeded), with `env` (the job's environment),
 * each step and the tool's own output through `write`. Resolves with { installed: true|false, skipped?, code? } or
 * null when nothing was needed; never throws (the command runs anyway, and its output says why it may fail).
 * `of`: whose copy it is when not this project's ({ name, branch }, see installInCopies), named in its lines.
 * `donors`: other copies of the same project whose node_modules may be reused when this one has none (see
 * reuseNodeModules); then it resolves with { installed: true, reused: <that copy> }.
 * `run(program, args, { cwd, env, write })`: for tests, resolves with the exit code.
 */
export async function installNodePackages(folder, { write = () => {}, env = process.env, run = runTool, now = Date.now, of = null, donors = [] } = {}) {
  const key = path.resolve(folder);
  while (running.has(key)) await running.get(key).catch(() => {});
  const needed = nodeInstallNeeded(folder);
  if (!needed) return null;
  const job = (async () => {
    const { lock } = needed;
    const line = (text) => write(`${text}\n`);
    const why = (of ? WHY_THERE : WHY)[needed.need];
    const whose = of ? `the packages of ${of.name}'s branch ${of.branch}` : 'packages';
    if (needed.need === 'missing' && donors?.length) {
      const started = now();
      const from = await reuseNodeModules(folder, donors, { now });
      if (from) {
        const secs = Math.max(0, Math.round((now() - started) / 1000));
        line(`Branch Space: reused ${whose} from ${copyWords(from)} (same ${lock.lock}) instead of installing them again (${secs}s).`);
        return { installed: true, reused: from };
      }
    }
    const program = onPath(lock.tool, env);
    if (!program) {
      line(`Branch Space: ${lock.lock} says ${of ? of.name : 'this project'} installs with ${lock.tool}, which isn't on PATH, so ${whose} weren't installed (${why}).`);
      return { installed: false, skipped: 'no-tool' };
    }
    line(`Branch Space: installing ${whose} with \`${lock.command}\` (${why})…`);
    const started = now();
    let code;
    try {
      code = await run(program, lock.args, { cwd: folder, env: { ...env, CI: env?.CI ?? 'true' }, write });
    } catch (err) {
      line(`Branch Space: ${err.message}`);
      code = null;
    }
    const ok = code === 0;
    try {
      writeStamp(path.join(folder, 'node_modules'), {
        lock: lock.lock, hash: hashOf(path.join(folder, lock.lock)), command: lock.command, ok, pnp: fs.existsSync(path.join(folder, '.pnp.cjs')), at: now(),
      });
    } catch {
      /* next time it is looked at again */
    }
    const secs = Math.max(0, Math.round((now() - started) / 1000));
    line(ok
      ? `Branch Space: ${whose} installed (${secs}s).`
      : `Branch Space: \`${lock.command}\` failed${of ? ` in the copy of ${of.name}'s branch ${of.branch}` : ''}${code == null ? '' : ` (exit code ${code})`}; running the command anyway.`);
    return { installed: ok, code };
  })();
  running.set(key, job);
  try {
    return await job;
  } finally {
    running.delete(key);
  }
}

/**
 * Write the note into the node_modules folder `modules` (made if needed). The old note is removed first: in node_modules
 * hard-linked from another copy, writing into it would change that copy's note too.
 */
function writeStamp(modules, stamp) {
  fs.mkdirSync(modules, { recursive: true });
  fs.rmSync(path.join(modules, STAMP), { force: true });
  fs.writeFileSync(path.join(modules, STAMP), JSON.stringify(stamp));
}

/** "the copy at commit abc1234" for a copy of another project's branch (named by its commit), else its folder. */
function copyWords(dir) {
  const name = path.basename(dir);
  return /^[0-9a-f]{7,40}$/.test(name) ? `the copy at commit ${name.slice(0, 7)}` : dir;
}

/** Whether a project uses workspaces (its packages then have node_modules folders of their own, outside node_modules). */
function hasWorkspaces(folder) {
  return Boolean(readJson(path.join(folder, 'package.json'))?.workspaces) || fs.existsSync(path.join(folder, 'pnpm-workspace.yaml'));
}

// What isn't linked over from another copy's node_modules: our note (each copy writes its own) and tools' caches,
// which they write into in place (through a hard link, into the other copy's files too).
const NOT_LINKED = new Set([STAMP, '.cache']);

/**
 * Make `to` a copy of the folder tree `from` whose files are hard links to `from`'s (no file contents copied, nearly no
 * room taken). Links are made again with the same target, one pointing into `root.from` pointing into `root.to` instead.
 * `skip`: names left out at the top. Throws when a link can't be made (another drive, a file system without them).
 */
async function linkTree(from, to, skip = new Set(), root = { from, to }) {
  await fs.promises.mkdir(to);
  const entries = await fs.promises.readdir(from, { withFileTypes: true });
  await Promise.all(entries.filter((e) => !skip.has(e.name)).map(async (e) => {
    const src = path.join(from, e.name);
    const dest = path.join(to, e.name);
    if (e.isSymbolicLink()) {
      let target = await fs.promises.readlink(src);
      const rel = path.isAbsolute(target) ? path.relative(root.from, target) : null;
      if (rel != null && !rel.startsWith('..') && !path.isAbsolute(rel)) target = path.join(root.to, rel);
      let dir = false;
      try {
        dir = (await fs.promises.stat(src)).isDirectory();
      } catch {
        /* a broken link stays one */
      }
      await fs.promises.symlink(target, dest, process.platform === 'win32' && dir ? 'junction' : undefined);
    } else if (e.isDirectory()) {
      await linkTree(src, dest, new Set(), root);
    } else if (e.isFile()) {
      await fs.promises.link(src, dest);
    }
  }));
}

/**
 * Whether the copy `donor`'s node_modules can be reused in `folder`: a folder Branch Space installed there (its note
 * says it went well) from a lock file of the same name and contents as `folder`'s, without Yarn Plug'n'Play (whose map
 * lives outside node_modules). Returns its note, or null.
 */
function donorFits(donor, folder, lock, hash) {
  if (path.resolve(donor) === path.resolve(folder) || running.has(path.resolve(donor))) return null;
  if (modulesKind(donor) !== 'folder') return null;
  const stamp = readStamp(donor);
  if (!stamp?.ok || stamp.pnp || stamp.lock !== lock.lock || !hash || stamp.hash !== hash) return null;
  if (nodeLock(donor)?.lock !== lock.lock || hashOf(path.join(donor, lock.lock)) !== hash) return null;
  return stamp;
}

/**
 * Fill the copy `folder` (no node_modules yet) with the node_modules of one of `donors` (other copies of the same
 * project) installed from the same lock file (see donorFits; the latest installed first), as hard links: nothing is
 * moved, so a command still running in that copy is never disturbed, and no install is needed here. Made beside the
 * copy and moved in once whole, with a note of its own saying where it came from. Not for workspaces. Returns the copy
 * it came from, or null (nothing fits, or links couldn't be made: then nothing is left behind and it is installed).
 */
export async function reuseNodeModules(folder, donors, { now = Date.now } = {}) {
  const lock = nodeLock(folder);
  if (!lock || modulesKind(folder) !== 'missing' || hasWorkspaces(folder)) return null;
  const hash = hashOf(path.join(folder, lock.lock));
  const fits = (donors ?? [])
    .map((d) => ({ dir: d, stamp: donorFits(d, folder, lock, hash) }))
    .filter((d) => d.stamp)
    .sort((a, b) => (b.stamp.at ?? 0) - (a.stamp.at ?? 0));
  const temp = path.join(path.dirname(folder), `.${path.basename(folder)}.node_modules-linking`);
  for (const { dir, stamp } of fits) {
    const from = path.join(dir, 'node_modules');
    try {
      fs.rmSync(temp, { recursive: true, force: true });
      // (A link pointing anywhere into that copy points to the same place in this one.)
      await linkTree(from, temp, NOT_LINKED, { from: path.resolve(dir), to: path.resolve(folder) });
      writeStamp(temp, { ...stamp, hash, ok: true, at: now(), reusedFrom: dir });
      if (modulesKind(folder) !== 'missing') throw new Error('node_modules appeared meanwhile');
      fs.renameSync(temp, path.join(folder, 'node_modules'));
      return dir;
    } catch {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
  return null;
}

/** Run `program` with `args` in `cwd`, its output through `write`; resolves with its exit code (null if it couldn't start). */
export function runTool(program, args, { cwd, env, write }) {
  return new Promise((resolve) => {
    let child;
    try {
      // (npm, pnpm and yarn are .cmd scripts on Windows, which only start through the shell.)
      child = spawn(program, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32', windowsHide: true });
    } catch (err) {
      write(`${err.message}\n`);
      resolve(null);
      return;
    }
    child.stdout.on('data', (d) => write(String(d)));
    child.stderr.on('data', (d) => write(String(d)));
    child.on('error', (err) => {
      write(`${err.message}\n`);
      resolve(null);
    });
    child.on('close', (code) => resolve(code));
  });
}

/**
 * For a command in `folder`: the step that installs its packages first (see installNodePackages), in the form
 * chatJobs.js's `prepare` takes (`(write, env) => changes to env`, here none), or null in the project's own folder
 * (`projectPath`) or where there is nothing to install.
 */
export function nodeInstallPrep(folder, projectPath) {
  if (!folder) return null;
  if (projectPath && path.resolve(folder) === path.resolve(projectPath)) return null;
  if (!nodeLock(folder)) return null;
  return async (write, env) => {
    await installNodePackages(folder, { write, env });
    return null;
  };
}

/**
 * The copies of other projects' branches a command runs against (`used` from RunDeps.prepare: [{ name, use, copy }])
 * that are Node projects with a lock file: the same install as in a branch's own copy, so they need not share
 * node_modules from the other project's own folder (see RunDeps.bringInto). One after another, each saying whose copy
 * it is; a copy that has its packages already is left alone. A copy without node_modules first reuses (hard-links)
 * those of another copy of that project installed from the same lock file (the copies beside it: RunDeps.copyOf keeps
 * one per commit in a folder per project), so a branch's new commit needn't install everything again. Never throws.
 * Resolves with what each install did.
 */
export async function installInCopies(used, { write = () => {}, env = process.env, run = runTool, now = Date.now } = {}) {
  const done = [];
  const seen = new Set();
  for (const u of used ?? []) {
    if (!u?.use || !u.copy || seen.has(path.resolve(u.copy)) || !nodeLock(u.copy)) continue;
    seen.add(path.resolve(u.copy));
    const of = { name: u.name || path.basename(String(u.path ?? u.copy)), branch: u.use };
    const got = await installNodePackages(u.copy, { write, env, run, now, of, donors: copiesBeside(u.copy) }).catch(() => null);
    if (got) done.push({ copy: u.copy, name: u.name ?? null, use: u.use, ...got });
  }
  return done;
}

/** The other copies in the folder beside the copy `copy` (the same project's copies at other commits; never hidden ones). */
function copiesBeside(copy) {
  const parent = path.dirname(path.resolve(copy));
  try {
    return fs.readdirSync(parent, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== path.basename(path.resolve(copy)))
      .map((e) => path.join(parent, e.name));
  } catch {
    return [];
  }
}

/**
 * For a command running against other projects' branches (`used`, see installInCopies): the step that installs their
 * copies' packages first, in the form chatJobs.js's `prepare` takes, or null when none of them is a Node project with
 * a lock file.
 */
export function copiesInstallPrep(used) {
  if (!(used ?? []).some((u) => u?.use && u.copy && nodeLock(u.copy))) return null;
  return async (write, env) => {
    await installInCopies(used, { write, env });
    return null;
  };
}

/**
 * The bring-along items for a branch's copy of the project in `projectPath` (see bringAlong.js) without its own
 * node_modules folders where the copy can install its own (a package.json and lock file beside it): like .venv for uv,
 * brought along it would be the person's own, and installs in the copy would change it.
 */
export function withoutNodeModules(items, projectPath) {
  if (!Array.isArray(items) || !projectPath) return items;
  return items.filter((i) => {
    const p = String((typeof i === 'string' ? i : i?.path) ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
    const parts = p.split('/');
    if (parts[parts.length - 1] !== 'node_modules') return true;
    return !nodeLock(path.join(projectPath, ...parts.slice(0, -1)));
  });
}

/**
 * The project's bring-along items as Settings shows them (see bringAlongState), each node_modules that withoutNodeModules
 * leaves out marked with `installs`: the command copies install their own packages with instead.
 */
export function markInstalled(items, projectPath) {
  if (!Array.isArray(items) || !projectPath) return items;
  const kept = new Set((withoutNodeModules(items, projectPath) ?? []).map((i) => i.path));
  return items.map((i) => {
    if (kept.has(i.path)) return i;
    const parts = String(i.path).replace(/\\/g, '/').split('/');
    const lock = nodeLock(path.join(projectPath, ...parts.slice(0, -1)));
    return lock ? { ...i, installs: lock.command } : i;
  });
}

/** The folder node_modules waits in while `folder` is made afresh. */
const parkedOf = (folder) => path.join(path.dirname(folder), `.${path.basename(folder)}.node_modules`);

/**
 * Before the copy `folder` is removed to be made afresh: move its installed node_modules aside, so it needn't be
 * installed again when the lock file stays the same. Only a folder installed by Branch Space (with its note), and not
 * for workspaces (whose packages have node_modules of their own). Returns where it went, or null.
 */
export function parkNodeModules(folder) {
  const to = parkedOf(folder);
  fs.rmSync(to, { recursive: true, force: true });
  if (modulesKind(folder) !== 'folder' || !readStamp(folder)?.ok) return null;
  const pkg = readJson(path.join(folder, 'package.json'));
  if (!pkg || pkg.workspaces || fs.existsSync(path.join(folder, 'pnpm-workspace.yaml'))) return null;
  try {
    fs.renameSync(path.join(folder, 'node_modules'), to);
    return to;
  } catch {
    return null;
  }
}

/** Put node_modules moved aside by parkNodeModules back into the copy `folder` made afresh (unless it has one). */
export function unparkNodeModules(folder) {
  const from = parkedOf(folder);
  if (!fs.existsSync(from)) return false;
  try {
    if (modulesKind(folder) === 'missing' && fs.existsSync(folder)) {
      fs.renameSync(from, path.join(folder, 'node_modules'));
      return true;
    }
  } catch {
    /* removed below */
  }
  fs.rmSync(from, { recursive: true, force: true });
  return false;
}

/**
 * The lines in a task's instructions about installing Node packages in its copy `work`: there are none yet (when its
 * node_modules is missing), how to install them from the lock file, and never into the project folder's own. [] for a
 * folder that isn't a Node project with a lock file, or has its packages installed already.
 */
export function nodePrompt(work, { name = null } = {}) {
  const lock = nodeLock(work);
  if (!lock || modulesKind(work) !== 'missing') return [];
  if (name) {
    return [
      `  - ${name}'s copy has no node_modules yet: before running its scripts or tests, install the packages in that folder with \`${lock.command}\` (from ${lock.lock}). ` +
        `They go into that copy only. Never install into ${name}'s own folder or link its node_modules here.`,
    ];
  }
  return [
    `- This folder has no node_modules yet: before running the project's scripts or tests, install the packages here with \`${lock.command}\` (from ${lock.lock}). ` +
      'They go into this folder only. Never install into the project folder\'s own node_modules or link it here; a new package goes into package.json and the lock file on this branch.',
  ];
}
