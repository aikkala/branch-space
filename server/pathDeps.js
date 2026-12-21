import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Relative path dependencies in a branch's copy of the project.
 *
 * A branch's copy (worktree) lives under Branch Space's data folder, not next to the project, so a dependency written
 * relative to a project file (`lib = { path = "../lib" }` in pyproject.toml, pixi.toml or Cargo.toml, `replace … =>
 * ../lib` in go.mod, `use ../lib` in go.work) leads somewhere else from the copy (usually nowhere), and uv, Poetry,
 * pixi, Cargo and Go fail there.
 *
 * findPathDeps() finds them, each with where it leads from the project folder (`from`); pointAt() picks the folder
 * each should lead to for one command: that same folder, or, when it is inside another project whose branch was picked
 * for the command (see runDeps.js), the same place in the copy of that branch. Each ecosystem then applies it for that
 * command only, through the tool's own environment variables and files in Branch Space's data folder (one setup per
 * folder and choice, so commands with other choices never meet), never changing a tracked file of the copy, the project
 * folder or the other project:
 * - uv, Poetry and pixi (pythonToolsSetup() here): a private project folder that mirrors the copy (links to its files)
 *   placed so that `../lib` from it is a link to the right folder. uv finds it through UV_PROJECT; Poetry (`--project`)
 *   and pixi (`--manifest-path`) through a small wrapper first on PATH that adds the flag. The lock file there is a
 *   private copy, so the copy's own lock file is never rewritten.
 * - Cargo: a [patch] in a private cargo home, with a private lock file (see the cargo adapter in runDepAdapters.js).
 * - Go: a private go.mod (-modfile in GOFLAGS) or go.work (GOWORK) with the paths made absolute (see the go adapter).
 * Runs in the project folder itself are left as they are.
 */

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const exists = (p) => {
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
};
const readText = (p) => {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};

/** A relative path as written in a project file (not absolute, not ~, not a URL). */
export const isRelativeSpec = (spec) => !!spec && !path.isAbsolute(spec) && !spec.startsWith('~') && !/^[a-z][\w+.-]*:/i.test(spec);

/**
 * The `path = "…"` entries of a TOML file `text` (pyproject.toml, pixi.toml, Cargo.toml): inline tables
 * (`lib = { path = "../lib" }`) and table forms (`[dependencies.lib]` then `path = "../lib"`). [{ name, spec, section }]
 * (`section`: the table it is in, such as `tool.uv.sources`, `dependencies` or `patch.crates-io`).
 */
export function tomlPaths(text) {
  const out = [];
  let section = '';
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/^\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const head = /^\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (head) {
      section = head[1];
      continue;
    }
    const inline = /^["']?([\w.-]+)["']?\s*=\s*\{[^}]*?\bpath\s*=\s*["']([^"']+)["']/.exec(line);
    if (inline) {
      out.push({ name: inline[1], spec: inline[2], section });
      continue;
    }
    const plain = /^path\s*=\s*["']([^"']+)["']/.exec(line);
    if (plain && section.includes('.')) {
      // `[dependencies.lib]`, `[target.'cfg(unix)'.dependencies.lib]`, `[tool.poetry.dependencies.lib]`: the last part.
      const parts = section.match(/"[^"]*"|'[^']*'|[^.]+/g) ?? [];
      const name = (parts.at(-1) ?? '').replace(/^["']|["']$/g, '');
      out.push({ name, spec: plain[1], section: parts.slice(0, -1).join('.') });
    }
  }
  return out;
}

const DIRECTIVE = (verb) => new RegExp(`^${verb}\\s*(\\(\\s*$|\\s+(.+)$)`);
const unquote = (s) => {
  const t = String(s ?? '').trim();
  if (/^".*"$/.test(t)) {
    try {
      return JSON.parse(t);
    } catch {
      return t.slice(1, -1);
    }
  }
  return /^`.*`$/.test(t) ? t.slice(1, -1) : t;
};

/** The bodies of a go.mod or go.work file's `verb` directives (one per line, blocks opened up). */
export function goDirectives(text, verb) {
  const out = [];
  let block = false;
  for (const line of String(text ?? '').split('\n')) {
    const t = line.replace(/\s*\/\/.*$/, '').trim();
    if (block) {
      if (t === ')') block = false;
      else if (t) out.push(t);
      continue;
    }
    const m = DIRECTIVE(verb).exec(t);
    if (m && !m[2]) block = true;
    else if (m) out.push(m[2].trim());
  }
  return out;
}

/** The module and local folder of a go.mod or go.work replace line, or null when it doesn't replace with a folder. */
function goReplaceTarget(body) {
  const m = /^(\S+|"[^"]*")(?:\s+\S+)?\s*=>\s*(\S+|"[^"]*"|`[^`]*`)\s*$/.exec(body);
  if (!m) return null;
  const target = unquote(m[2]);
  return /^\.\.?([\\/]|$)/.test(target) || path.isAbsolute(target) ? { module: unquote(m[1]), target } : null;
}

const SKIP_DIRS = new Set(['target', 'node_modules', 'vendor', '.git', '.venv', '.pixi', 'dist', 'build']);

/** The Cargo.toml files of the copy: its own and its workspace members', a few levels deep. */
function cargoManifests(root) {
  const out = [];
  const walk = (dir, depth) => {
    if (exists(path.join(dir, 'Cargo.toml'))) out.push(path.join(dir, 'Cargo.toml'));
    if (depth >= 3) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), depth + 1);
  };
  if (exists(path.join(root, 'Cargo.toml'))) walk(root, 0);
  return out;
}

/** The Python tools that build a branch copy's own environment from its project files, with their files. */
export const PY_TOOLS = {
  uv: { label: 'uv', manifests: ['pyproject.toml'], lock: 'uv.lock', envDir: '.venv', commands: '`uv run` and `uv sync`' },
  poetry: { label: 'Poetry', manifests: ['pyproject.toml'], lock: 'poetry.lock', envDir: '.venv', commands: '`poetry install`' },
  pixi: { label: 'pixi', manifests: ['pixi.toml', 'pyproject.toml'], lock: 'pixi.lock', envDir: '.pixi', commands: '`pixi run` and `pixi install`' },
};

/**
 * The relative path dependencies in the project files of `folder` (a branch's copy of the project in `projectPath`)
 * that lead somewhere else from the copy than from the project folder: [{ eco: 'python' | 'cargo' | 'go', tool, kind,
 * file (in the copy), rel (that file, relative to the copy), name, spec, section, here (where it leads from the copy),
 * from (from the project folder) }]. Only those leading to a folder that is there, outside the project (one inside it
 * is in the copy too). Python's only for uv, Poetry and pixi (`env`, the project's environment), which build the copy's
 * environment from those files; a conda environment or venv is the person's own. Nothing for the project folder
 * itself. Never throws; only reads.
 */
export function findPathDeps({ projectPath, folder, env = null }) {
  try {
    if (!projectPath || !folder || !exists(folder)) return [];
    const project = real(projectPath);
    const copy = real(folder);
    if (copy === project || inside(copy, project)) return [];
    const out = [];
    const add = (eco, tool, kind, file, name, spec, section = null) => {
      if (!isRelativeSpec(spec)) return;
      const dir = path.dirname(file);
      const here = path.resolve(dir, spec);
      const from = real(path.resolve(path.join(project, path.relative(copy, dir)), spec));
      if (!exists(from) || inside(from, project) || real(here) === from) return;
      // (A folder the project folder is in can't be pointed at without the copy in it.)
      if (inside(project, from)) return;
      const rel = path.relative(copy, file);
      if (out.some((o) => o.rel === rel && o.spec === spec && o.name === name && o.section === section)) return;
      out.push({ eco, tool, kind, file, rel, name, spec, section, here, from });
    };
    const tool = PY_TOOLS[env?.kind] ? env.kind : null;
    if (tool) {
      // (pixi reads pixi.toml when there is one, else pyproject.toml.)
      const name = PY_TOOLS[tool].manifests.find((m) => exists(path.join(copy, m)));
      if (name) for (const e of tomlPaths(readText(path.join(copy, name)))) add('python', tool, 'manifest', path.join(copy, name), e.name, e.spec, e.section);
    }
    for (const file of cargoManifests(copy)) {
      for (const e of tomlPaths(readText(file))) add('cargo', 'cargo', 'manifest', file, e.name, e.spec, /^patch\./.test(e.section) ? e.section.slice('patch.'.length) : null);
    }
    const mod = path.join(copy, 'go.mod');
    for (const body of goDirectives(readText(mod), 'replace')) {
      const r = goReplaceTarget(body);
      if (r) add('go', 'go', 'go-replace', mod, r.module, r.target);
    }
    const work = path.join(copy, 'go.work');
    for (const body of goDirectives(readText(work), 'use')) add('go', 'go', 'go-work-use', work, path.basename(unquote(body)), unquote(body));
    for (const body of goDirectives(readText(work), 'replace')) {
      const r = goReplaceTarget(body);
      if (r) add('go', 'go', 'go-work-replace', work, r.module, r.target);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * `fixes` (from findPathDeps()) each with the folder it leads to for one command (`target`): where it leads from the
 * project folder, or, when that is inside another project picked on a branch for the command (`chosen`: [{ path (that
 * project's own folder), copy (the copy of the picked branch), name, use }]), the same place in that copy (`via`: {
 * name, use }).
 */
export function pointAt(fixes, chosen = []) {
  const picked = (chosen ?? []).filter((c) => c?.path && c.copy).map((c) => ({ ...c, own: real(c.path) }));
  return (fixes ?? []).map((f) => {
    const c = picked.find((p) => inside(f.from, p.own));
    return c ? { ...f, target: path.join(c.copy, path.relative(c.own, f.from)), via: { name: c.name, use: c.use } } : { ...f, target: f.from, via: null };
  });
}

/** Why the path dependencies of the Python tool of `env` can't be fixed for commands here, or null when they can. */
export function pythonUnfixable(env, platform = process.platform) {
  if (platform === 'win32' && env?.kind && env.kind !== 'uv') {
    return `on Windows Branch Space can't yet hand ${PY_TOOLS[env.kind]?.label ?? env.kind} its private project files (it does for uv)`;
  }
  return null;
}

/** The program `name` on `envPath` (a PATH value), leaving out the folders in `skip`, or null. */
export function which(name, envPath, skip = []) {
  const left = skip.map((s) => path.resolve(s));
  for (const dir of String(envPath ?? '').split(path.delimiter).filter(Boolean)) {
    if (left.some((s) => inside(path.resolve(dir), s))) continue;
    const p = path.join(dir, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* not here */
    }
  }
  return null;
}

/** Write `text` to `file` unless it has it already (through a temporary file, so a reader never sees half of it). */
function writeFile(file, text, mode) {
  if (readText(file) === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}

/** A link at `at` to `target`, made unless it is there already; a link elsewhere is replaced, a real file left alone. */
function linkTo(at, target) {
  try {
    const st = fs.lstatSync(at);
    if (!st.isSymbolicLink()) return false;
    if (fs.readlinkSync(at) === target) return true;
    fs.unlinkSync(at);
  } catch {
    /* not there yet */
  }
  let dir = false;
  try {
    dir = fs.statSync(target).isDirectory();
  } catch {
    /* a file */
  }
  try {
    fs.symlinkSync(target, at, dir ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file');
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  return true;
}

/**
 * Make the folders down to `at` inside `root`, never through a link (so nothing is ever made inside a folder a link
 * leads to). False when a link is in the way.
 */
function realFoldersTo(at, root) {
  const parts = path.relative(root, at).split(path.sep).filter(Boolean);
  let dir = root;
  for (const p of parts) {
    dir = path.join(dir, p);
    try {
      const st = fs.lstatSync(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
    } catch {
      fs.mkdirSync(dir);
    }
  }
  return true;
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** pixi's subcommands that take --manifest-path (and their short names). */
const PIXI_SUBCOMMANDS = ['add', 'a', 'remove', 'rm', 'install', 'i', 'update', 'upgrade', 'lock', 'run', 'r', 'shell', 's', 'shell-hook', 'list', 'ls', 'tree', 't', 'info', 'task', 'clean', 'reinstall', 'workspace', 'project', 'build', 'search'];

/** The wrapper put first on PATH that runs the real `tool` (at `bin`) with the private project folder `project`. */
export function wrapperScript(tool, bin, project, manifest) {
  const lines = ['#!/bin/sh', `# Branch Space: runs ${tool} with this command's private project files (relative path dependencies pointed at the right folders, see server/pathDeps.js).`, `real=${shq(bin)}`];
  if (tool === 'poetry') {
    lines.push(
      'for a in "$@"; do case "$a" in -P|--project|--project=*|-C|--directory|--directory=*) exec "$real" "$@";; esac; done',
      `exec "$real" --project ${shq(project)} "$@"`,
    );
  } else {
    lines.push(
      'for a in "$@"; do case "$a" in -m|--manifest-path|--manifest-path=*) exec "$real" "$@";; esac; done',
      `case "$1" in ${PIXI_SUBCOMMANDS.join('|')}) sub=$1; shift; exec "$real" "$sub" --manifest-path ${shq(path.join(project, manifest))} "$@";; esac`,
      'exec "$real" "$@"',
    );
  }
  return `${lines.join('\n')}\n`;
}

/** What a copy's own entries never are in the private project folder: its environment (each setup has its own) and the files written there. */
const NOT_LINKED = new Set(['.venv', '.pixi', 'uv.lock', 'poetry.lock', 'pixi.lock', 'pyproject.toml', 'pixi.toml']);

/**
 * For uv, Poetry or pixi (`fixes` from pointAt(), all of the copy `folder`'s Python ones, `tool` their tool): a
 * private project folder in `dir` (a setup folder of Branch Space's own) that mirrors the copy, with each relative
 * path leading to its `target` from there, and what points the tool at it. Returns { env, via, fixed, unfixed }:
 * `env` ({ set } for uv's UV_PROJECT, { pre } for the wrapper's folder on PATH), `via` ({ tool, project, manifest,
 * lock, env }), `unfixed` ([{ ...fix, why }]) those it couldn't point. `runPath`: the PATH commands run with (where the
 * real Poetry or pixi is found).
 */
export function pythonToolsSetup(fixes, { folder, projectPath, tool, dir, runPath = process.env.PATH, platform = process.platform, skip = [] }) {
  const why = pythonUnfixable({ kind: tool }, platform);
  if (why) return { env: null, via: null, fixed: [], unfixed: fixes.map((f) => ({ ...f, why })) };
  const spec = PY_TOOLS[tool];
  const copy = real(folder);
  const manifest = fixes[0]?.rel ?? spec.manifests[0];
  let bin = null;
  if (tool !== 'uv') {
    bin = which(tool, runPath, [dir, ...skip]);
    if (!bin) return { env: null, via: null, fixed: [], unfixed: fixes.map((f) => ({ ...f, why: `${spec.label} isn't on the PATH commands run with here` })) };
  }
  // Deep enough that each `../…` stays inside `dir`, named like the project folder's own parents.
  const up = Math.max(1, ...fixes.map((f) => path.normalize(f.spec).split(/[\\/]/).findIndex((p) => p !== '..')));
  const names = real(projectPath).split(path.sep).filter(Boolean);
  const parents = names.slice(-up);
  while (parents.length < up) parents.unshift('_');
  const project = path.join(dir, 'project', ...parents);
  fs.mkdirSync(project, { recursive: true });
  // The copy's files and folders, as links (stale ones from an earlier time go).
  const entries = new Set();
  for (const name of fs.readdirSync(copy)) {
    if (NOT_LINKED.has(name)) continue;
    entries.add(name);
    linkTo(path.join(project, name), path.join(copy, name));
  }
  for (const name of fs.readdirSync(project)) {
    const at = path.join(project, name);
    if (!entries.has(name) && !NOT_LINKED.has(name) && fs.lstatSync(at).isSymbolicLink()) fs.unlinkSync(at);
  }
  // The project file: a link for uv and Poetry (a dependency they add goes into the branch's own file), a private copy
  // for pixi (which follows the link back to the copy and reads `../lib` from there).
  for (const name of spec.manifests) {
    if (!exists(path.join(copy, name))) continue;
    if (tool === 'pixi') writeFile(path.join(project, name), readText(path.join(copy, name)) ?? '');
    else linkTo(path.join(project, name), path.join(copy, name));
  }
  // The lock file: a private copy of the branch's, so it is never rewritten in the copy (it reads the same paths).
  const lock = path.join(project, spec.lock);
  const theirs = readText(path.join(copy, spec.lock));
  if (theirs != null) writeFile(lock, theirs);
  const fixed = [];
  const unfixed = [];
  for (const f of fixes) {
    const at = path.resolve(path.join(project, path.dirname(f.rel)), f.spec);
    if (!inside(at, dir) || inside(project, at) || !realFoldersTo(path.dirname(at), dir)) {
      if (exists(at) && real(at) === real(f.target)) fixed.push(f);
      else unfixed.push({ ...f, why: 'it crosses another of its path dependencies' });
      continue;
    }
    linkTo(at, f.target);
    fixed.push(f);
  }
  const via = { tool, project, manifest: path.join(project, manifest), lock, env: path.join(project, spec.envDir) };
  if (tool === 'uv') return { env: { set: { UV_PROJECT: project } }, via, fixed, unfixed };
  const binDir = path.join(dir, 'bin');
  writeFile(path.join(binDir, tool), wrapperScript(tool, bin, project, manifest), 0o755);
  fs.chmodSync(path.join(binDir, tool), 0o755);
  return { env: { pre: { PATH: binDir } }, via: { ...via, wrapper: path.join(binDir, tool), bin }, fixed, unfixed };
}

/** The words for one fix: "pyproject.toml takes lib from ../lib". */
export const fixWords = (f) => {
  if (f.kind === 'go-replace' || f.kind === 'go-work-replace') return `${f.rel} replaces ${f.name} with ${f.spec}`;
  if (f.kind === 'go-work-use') return `${f.rel} uses ${f.spec}`;
  return `${f.rel} takes ${f.name} from ${f.spec}`;
};

/** Where a fix leads for this command, in words: "/home/me/lib" or "the copy of lib's branch `x` (/data/…)". */
const targetWords = (f) => (f.via ? `the copy of ${f.via.name}'s branch \`${f.via.use}\` (\`${f.target}\`)` : `\`${f.target}\``);

/**
 * The warning for the card and for Claude about path dependencies that still lead elsewhere from this branch's copy
 * (`unfixed`: [{ ...fix, why }]), saying why each couldn't be pointed at the right folder, or null.
 */
export function pathsWarning(unfixed) {
  if (!unfixed?.length) return null;
  const parts = unfixed.map((f) => `${fixWords(f)}, which is ${f.from} from your project folder but ${f.here}${exists(f.here) ? '' : ' (not there)'} from this branch's copy, and Branch Space couldn't point it at the right folder: ${f.why}`);
  return `${parts.join('; ')}. So commands here may fail or use another folder than in your project folder.`;
}

/** Plain lines for a command's output about the paths pointed elsewhere for it (`paths` from RunDeps.prepare). */
export function pathsLines(paths) {
  if (!paths?.fixes?.length) return [];
  const how = Object.values(paths.via ?? {}).map(viaWords).filter(Boolean);
  return [`Branch Space: in this branch's copy, ${paths.fixes.map((f) => `${fixWords(f)} → ${f.via ? `${f.via.name}'s branch ${f.via.use}` : f.target}`).join('; ')}${how.length ? ` (${how.join('; ')})` : ''}. Nothing in the copy's files changes.`];
}

/** How the tool of one ecosystem is pointed at them, in a few words. */
function viaWords(v) {
  if (!v) return '';
  if (v.tool === 'uv') return `UV_PROJECT=${v.project}`;
  if (v.tool === 'poetry' || v.tool === 'pixi') return `${v.tool} on PATH adds ${v.tool === 'poetry' ? '--project' : '--manifest-path'}`;
  if (v.gowork) return `GOWORK=${v.gowork}`;
  if (v.modfile) return `GOFLAGS=-modfile=${v.modfile}`;
  if (v.home) return `CARGO_HOME=${v.home}`;
  return '';
}

/**
 * What Claude is told about the relative path dependencies of commands run in this branch's copy (`paths`: from
 * RunDeps.prepare, or planned ones without `via`), on one line, or ''. `who`: whose commands.
 */
export function pathsNote(paths, { who = 'commands run in this branch\'s copy' } = {}) {
  const lines = [];
  if (paths?.fixes?.length) {
    const list = paths.fixes.map((f) => `${fixWords(f)} (→ ${targetWords(f)})`).join('; ');
    const how = [];
    const v = paths.via ?? {};
    if (v.python) {
      const p = v.python;
      how.push(
        `${PY_TOOLS[p.tool]?.label ?? p.tool} uses a private project folder at \`${p.project}\` that mirrors this folder (${p.tool === 'uv' ? 'through UV_PROJECT' : `through a \`${p.tool}\` wrapper first on PATH that adds ${p.tool === 'poetry' ? '--project' : '--manifest-path'}`}), with its own environment (\`${p.env}\`) and a private copy of ${path.basename(p.lock)}, so ${path.basename(p.lock)} here is never rewritten. ` +
          (p.tool === 'pixi'
            ? `\`pixi add\` changes the private ${path.basename(p.manifest)} only: make the same change in this folder's ${path.basename(p.manifest)} by hand. `
            : `\`${p.tool} add\` still changes this folder's ${path.basename(p.manifest)}. `) +
          `When you change dependencies, copy the private ${path.basename(p.lock)} back here (\`cp ${p.lock} ${path.basename(p.lock)}\`) so the branch's lock file matches, unless another project's branch was picked for the command. ${p.tool === 'uv' ? 'Don\'t unset UV_PROJECT.' : `Don't take that wrapper off PATH or call ${p.tool} by its full path.`}`,
      );
    }
    if (v.cargo) how.push(`Cargo gets them through a [patch] in a private Cargo home (CARGO_HOME=\`${v.cargo.home}\`) with a private lock file (CARGO_RESOLVER_LOCKFILE_PATH), so Cargo.toml and Cargo.lock stay unchanged.`);
    if (v.go) how.push(v.go.gowork ? `Go gets them through a private go.work (GOWORK=\`${v.go.gowork}\`).` : `Go gets them through a private go.mod (GOFLAGS=-modfile=\`${v.go.modfile}\`); \`go get\` and \`go mod tidy\` change that private copy, so to change this folder's go.mod run that one command with \`GOFLAGS=\` and fix the path by hand.`);
    if (!how.length) how.push('Branch Space points the tool at those folders for each command, without changing the project files.');
    lines.push(`This branch's copy isn't next to the project folder, so for ${who} its relative path dependencies are pointed where they lead from the project folder: ${list}. ${how.join(' ')} Never change those paths in the project files.`);
  }
  if (paths?.warning) lines.push(`Careful: ${paths.warning} Tell the person plainly when a command fails or may use another folder because of it.`);
  return lines.join(' ');
}
