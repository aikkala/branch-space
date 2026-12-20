import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { git } from './git.js';
import { ownImports } from './ownImports.js';
import { goDirectives } from './pathDeps.js';

/**
 * How a command runs against a chosen branch of another project, one adapter per ecosystem (see runDeps.js, which
 * keeps the choices and the copies, shared by all of them).
 *
 * Each adapter:
 * - detects: `kinds`, the links found by depLinks.js in the run's folder that it handles (Python's are found from the
 *   environment instead, see installedFrom() in runDeps.js), and `how(links)`, how it was found, for hover text;
 * - says when a branch's copy can't be used for a command in that folder (`support()`: why, in plain words, or null),
 *   so the picker offers only "its own folder as it is" then, and never pretends;
 * - applies a chosen branch's copy for one command only (`apply()`): environment variables, and files in Branch
 *   Space's own data folder (`dep-setups/<ecosystem>/<key>`, one per choice, so commands with other choices in the
 *   same folder never meet). Never a file of the project, the branch's folder or the other project;
 * - warns about what may still not use the copy (`check()`: a bundler with its own resolver, a build step, …);
 * - describes it for Claude (`prompt()`).
 *
 * Environment changes are { set: { NAME: value }, add: { NAME: 'flags' }, pre: { PATH: folder } }: `add` goes after
 * what the variable already has (NODE_OPTIONS, GOFLAGS), `pre` before it (PATH), see withDepEnv().
 *
 * The go and cargo adapters also point relative path dependencies the copy can't reach (`ctx.fixes`, see pathDeps.js)
 * at the folders they lead to from the project folder (or at a chosen branch's copy), in the same private go.mod,
 * go.work or cargo home; prepare() in runDeps.js calls them for that even when no branch was chosen.
 */

/** How long a setup nothing used is kept (the same as the copies, see COPY_DAYS in runDeps.js). */
export const SETUP_DAYS = 3;
const MARK = '.branch-space-used';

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
const hash = (v) => crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);

/** Write `text` to `file` unless it has it already (through a temporary file, so a reader never sees half of it). */
function writeFile(file, text) {
  if (readText(file) === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/**
 * A link at `at` to `target` (a folder or a file), made unless it is there already. A link elsewhere is replaced; a
 * real file or folder at `at` is left alone (removing never follows a link, so `target` is never touched).
 */
function linkTo(at, target) {
  try {
    const st = fs.lstatSync(at);
    if (!st.isSymbolicLink() || fs.readlinkSync(at) === target) return;
    fs.unlinkSync(at);
  } catch {
    /* not there yet */
  }
  fs.mkdirSync(path.dirname(at), { recursive: true });
  let dir = false;
  try {
    dir = fs.statSync(target).isDirectory();
  } catch {
    /* a file, or not there */
  }
  try {
    fs.symlinkSync(target, at, dir ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file');
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
}

/** A setup folder of Branch Space's own for `ecosystem` and `key`, marked as used now. */
export function setupDir(root, ecosystem, key, now = Date.now()) {
  const dir = path.join(root, ecosystem, hash(key));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MARK), String(now));
  return dir;
}

/** Remove the setup folders under `root` nothing used for SETUP_DAYS, except those in `busy` (folders still in use). */
export function pruneSetups(root, { busy = [], now = Date.now() } = {}) {
  const old = now - SETUP_DAYS * 24 * 3600 * 1000;
  const keep = new Set(busy.filter(Boolean).map((p) => path.resolve(p)));
  for (const eco of safeList(root)) {
    const folder = path.join(root, eco);
    for (const name of safeList(folder)) {
      const dir = path.join(folder, name);
      try {
        if (!fs.statSync(dir).isDirectory() || keep.has(dir)) continue;
      } catch {
        continue;
      }
      const used = Number(readText(path.join(dir, MARK))) || 0;
      // (Never follows a link out: the copies and the person's own folders are only ever linked to.)
      if (used < old) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

function safeList(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Where a link points inside the other project: the folder `link` leads to (its package, crate or module), relative to
 * that project's own folder `own` ('' for the folder itself), so the same place in a copy is found. `base`: other
 * folders a relative path in the project's files may be relative to (the project's own folder).
 */
export function subOf(link, own, base = []) {
  const root = real(own);
  let target = null;
  if (link.kind === 'node-link') target = real(link.where);
  else if (link.spec != null) {
    const spec = String(link.spec).replace(/^(file|link):/, '');
    const from = [path.dirname(link.where ?? link.folder ?? '.'), link.folder, ...base].filter(Boolean);
    target = path.isAbsolute(spec) ? real(spec) : from.map((b) => real(path.resolve(b, spec))).find((t) => inside(t, root)) ?? null;
  }
  return target && inside(target, root) ? path.relative(root, target) : '';
}

/** The folders a relative path in the run's files may be relative to. */
const basesOf = (ctx) => [ctx.folder, ctx.projectPath].filter(Boolean);

// --- Python --------------------------------------------------------------------------------------------------

const python = {
  id: 'python',
  label: 'Python',
  kinds: [],
  how: () => "installed editable in this project's Python environment",
  support: async () => null,
  check: async () => [],
  /** Each copy's import folders first on PYTHONPATH, after this project's own code (see ownImports.js). */
  async apply(items, ctx) {
    const roots = [];
    const warnings = [];
    for (const it of items) {
      const info = ownImports({ env: ctx.env, projectPath: it.dep.path, folder: it.copy, prefixes: ctx.prefixes, sites: ctx.sites ?? undefined, checkSources: false });
      if (info.roots.length) roots.push(...info.roots);
      else if (!info.warning) {
        const src = path.join(it.copy, 'src');
        roots.push(fs.existsSync(src) && fs.statSync(src).isDirectory() ? src : it.copy);
      }
      if (info.warning) warnings.push(`Python may still load ${it.dep.name} from its own folder rather than from its branch ${it.dep.use}: Branch Space couldn't point Python at the copy of that branch.`);
    }
    return { roots, warnings };
  },
  prompt(d) {
    return (
      `A copy of it${d.copy ? ` at \`${d.copy}\`` : ''} is on PYTHONPATH after this project's own code, so Python loads that branch. That copy is for running only: don't change files there, ` +
      `and never switch branches in ${d.name}'s own folder. Don't unset or replace PYTHONPATH.`
    );
  },
};

// --- Node ----------------------------------------------------------------------------------------------------

/** Tools that resolve packages themselves (not through Node's require() or import), by the command that runs them. */
const OWN_RESOLVERS = {
  vite: 'Vite', vitest: 'Vitest', webpack: 'webpack', 'webpack-cli': 'webpack', 'webpack-dev-server': 'webpack', esbuild: 'esbuild', rollup: 'Rollup',
  parcel: 'Parcel', next: 'Next.js', nuxt: 'Nuxt', nuxi: 'Nuxt', astro: 'Astro', rspack: 'Rspack', rsbuild: 'Rsbuild', jest: 'Jest', tsc: 'tsc',
  tsup: 'tsup', 'react-scripts': 'Create React App', ng: 'Angular CLI', bun: 'Bun', bunx: 'Bun', deno: 'Deno', 'svelte-kit': 'SvelteKit', remix: 'Remix',
};
const SCRIPT_RUNNERS = new Set(['npm', 'yarn', 'pnpm']);
const NPM_OWN = { test: 'test', t: 'test', tst: 'test', start: 'start', stop: 'stop', restart: 'restart' };

function scriptsOf(folder) {
  try {
    return JSON.parse(readText(path.join(folder, 'package.json')) ?? '{}')?.scripts ?? {};
  } catch {
    return {};
  }
}

/** Words in front of the program a command runs that aren't it (they run what follows). */
const WRAPPERS = new Set(['npx', 'bunx', 'time', 'env', 'cross-env', 'dotenv', 'nohup', 'nice', 'exec', 'command']);

/**
 * The tool in `command` (run in `folder`) that resolves packages itself, so a preload doesn't reach what it loads: the
 * program a part of the command runs ("vite build", "npx jest", "FOO=1 node_modules/.bin/webpack"), or one in the
 * package.json script it runs ("npm test", "npm run build", "yarn dev", "pnpm build"). Null when there is none (plain
 * node, ts-node, a script that runs node).
 */
export function ownResolverIn(command, folder, depth = 0) {
  if (!command) return null;
  for (const part of String(command).split(/&&|\|\||[;|()\n]/)) {
    const words = part.trim().split(/\s+/).map((w) => w.replace(/^['"]+|['"]+$/g, '')).filter(Boolean);
    let i = 0;
    const skipFlags = () => {
      while (words[i]?.startsWith('-')) i++;
    };
    for (;;) {
      if (/^\w+=/.test(words[i] ?? '') || WRAPPERS.has(words[i])) i++;
      else if (SCRIPT_RUNNERS.has(words[i]) && ['exec', 'dlx'].includes(words[i + 1])) i += 2;
      else break;
      skipFlags();
    }
    const name = (words[i] ?? '').split(/[\\/]/).pop();
    if (Object.prototype.hasOwnProperty.call(OWN_RESOLVERS, name)) return OWN_RESOLVERS[name];
    if (!SCRIPT_RUNNERS.has(name) || depth > 2 || !folder) continue;
    i++;
    skipFlags();
    let script = words[i];
    if (script === 'run' || script === 'run-script') {
      i++;
      skipFlags();
      script = words[i];
    } else if (name === 'npm') script = NPM_OWN[script] ?? null;
    const body = script ? scriptsOf(folder)[script] : null;
    // (`yarn vite build` runs the package's own program when there is no script of that name.)
    const found = typeof body === 'string' ? ownResolverIn(body, folder, depth + 1) : name !== 'npm' && OWN_RESOLVERS[script] ? OWN_RESOLVERS[script] : null;
    if (found) return found;
  }
  return null;
}

/** The files a package.json says the package loads from (main, module, exports, bin), relative to its folder. */
export function entryFiles(pkg) {
  const out = [];
  const add = (v) => {
    if (typeof v !== 'string' || !v || v.includes('*') || /^[a-z]+:/i.test(v)) return;
    const p = path.posix.normalize(v.replace(/\\/g, '/').replace(/^\.\//, ''));
    if (p && p !== '.' && !p.startsWith('..')) out.push(p);
  };
  add(pkg?.main);
  add(pkg?.module);
  if (typeof pkg?.browser === 'string') add(pkg.browser);
  const walk = (e) => {
    if (typeof e === 'string') add(e);
    else if (Array.isArray(e)) e.forEach(walk);
    else if (e && typeof e === 'object') for (const [k, v] of Object.entries(e)) if (k !== 'types' && k !== 'typings') walk(v);
  };
  walk(pkg?.exports);
  if (typeof pkg?.bin === 'string') add(pkg.bin);
  else if (pkg?.bin && typeof pkg.bin === 'object') Object.values(pkg.bin).forEach(add);
  return [...new Set(out)];
}

/**
 * The entry files of the package at `sub` in the other project (`own`) that git doesn't keep at commit `sha` (built
 * output such as dist/): [] when every one is in git (or it has no package.json there).
 */
async function unbuilt(own, sha, sub) {
  const rel = (f) => (sub ? path.posix.join(sub.split(path.sep).join('/'), f) : f);
  const shown = await git(['show', `${sha}:${rel('package.json')}`], { cwd: own, allowFail: true }).catch(() => ({ code: 1 }));
  if (shown.code !== 0) return [];
  let files;
  try {
    files = entryFiles(JSON.parse(shown.stdout));
  } catch {
    return [];
  }
  if (!files.length) return [];
  const specs = files.flatMap((f) => [rel(f), ...['.js', '.cjs', '.mjs', '.json', '.node'].map((e) => rel(f) + e)]);
  const listed = await git(['ls-tree', '-r', '--name-only', sha, '--', ...specs], { cwd: own, allowFail: true }).catch(() => ({ stdout: '' }));
  const have = (listed.stdout ?? '').split('\n').filter(Boolean);
  return files.filter((f) => {
    const p = rel(f);
    return !have.some((h) => h === p || h.startsWith(`${p}.`) || h.startsWith(`${p}/`));
  });
}

/** Quote a path for NODE_OPTIONS (which reads "double quoted" values) when it needs it. */
const nodeArg = (p) => (/[\s"]/.test(p) ? `"${p.replace(/(["\\])/g, '\\$1')}"` : p);

const HOOKS_CJS = new URL('./runDepsNode.cjs', import.meta.url);
const HOOKS_MJS = new URL('./runDepsNodeHooks.mjs', import.meta.url);

const node = {
  id: 'node',
  label: 'Node',
  kinds: ['node-link', 'node-file'],
  how(links) {
    const linked = new Set(links.filter((l) => l.kind === 'node-link').map((l) => l.name));
    return links
      .filter((l) => l.kind === 'node-link' || !linked.has(l.name))
      .map((l) => (l.kind === 'node-link' ? `node_modules/${l.name} is a link to its folder (npm link or a file: install)` : `package.json takes ${l.name} from ${l.spec}`))
      .join('; ');
  },
  async support(ctx) {
    if (ctx.folder && exists(path.join(ctx.folder, '.pnp.cjs'))) {
      return "This project uses Yarn Plug'n'Play (.pnp.cjs), which resolves packages itself, so Branch Space can't point Node at a copy.";
    }
    return null;
  },
  /**
   * What may still not use the chosen branch: a tool in the command with its own resolver, and a package whose entry
   * files git doesn't keep (it needs a build step): in the copy (`it.copy`, once made) or brought along from the other
   * project's own folder (see bringAlong.js), else missing.
   */
  async check(it, ctx) {
    const out = [];
    const { dep } = it;
    const tool = ownResolverIn(ctx.command, ctx.folder);
    if (tool) {
      out.push(`${tool} resolves packages itself, so this command may still load ${dep.name} from node_modules (its own folder), not its branch ${dep.use}: only what Node itself loads (node, ts-node, scripts that run node) uses the copy.`);
    }
    for (const sub of [...new Set(it.links.map((l) => subOf(l, dep.path, basesOf(ctx))))]) {
      const missing = await unbuilt(dep.path, it.sha, sub).catch(() => []);
      if (!missing.length) continue;
      const files = missing.slice(0, 2).map((f) => `\`${f}\``).join(', ');
      const there = it.copy ? missing.every((f) => exists(path.join(it.copy, sub, f))) : await broughtAlong(missing, sub, dep, ctx);
      out.push(
        `${dep.name}'s branch ${dep.use} needs a build step: its package.json loads ${files}${missing.length > 2 ? ' and more' : ''}, which git doesn't keep. ` +
          (there
            ? `The copy has the build brought along from ${dep.name}'s own folder (made from what that folder has open), which may not match that branch.`
            : `The copy has no build, so loading it fails until it is built there${it.copy ? ` (\`npm run build\` in \`${path.join(it.copy, sub)}\`)` : ''}.`),
      );
    }
    return out;
  },
  /**
   * One preload for the command (NODE_OPTIONS=--require …) that sends require() and import of each package to its
   * copy (see runDepsNode.cjs), through an anchor folder of links in Branch Space's data folder.
   */
  async apply(items, ctx) {
    const root = path.join(ctx.setups, 'node');
    fs.mkdirSync(root, { recursive: true });
    writeFile(path.join(root, 'hooks.cjs'), fs.readFileSync(HOOKS_CJS, 'utf8'));
    writeFile(path.join(root, 'hooks.mjs'), fs.readFileSync(HOOKS_MJS, 'utf8'));
    const map = [];
    for (const it of items) {
      for (const l of it.links) {
        if (map.some((m) => m.name === l.name)) continue;
        map.push({ name: l.name, target: path.join(it.copy, subOf(l, it.dep.path, basesOf(ctx))), copy: real(it.copy), own: real(it.dep.path) });
      }
    }
    if (!map.length) return { warnings: [] };
    const dir = setupDir(ctx.setups, 'node', map, ctx.now?.());
    const entries = map.map((m, i) => {
      const anchor = path.join(dir, `anchor-${i}`);
      linkTo(path.join(anchor, 'node_modules', ...m.name.split('/')), m.target);
      return { name: m.name, anchor, copy: m.copy, own: m.own };
    });
    const preload = path.join(dir, 'preload.cjs');
    writeFile(preload, `require(${JSON.stringify(path.join(root, 'hooks.cjs'))}).install(${JSON.stringify(entries)});\n`);
    const warnings = [];
    for (const it of items) warnings.push(...(await node.check(it, ctx)));
    return { env: { add: { NODE_OPTIONS: `--require ${nodeArg(preload)}` } }, warnings, setups: [dir], via: { names: map.map((m) => m.name) } };
  },
  prompt(d) {
    const names = d.via?.names?.length ? d.via.names.map((n) => `\`${n}\``).join(', ') : 'it';
    return (
      `A copy of it${d.copy ? ` at \`${d.copy}\`` : ''} is what Node loads for ${names}: NODE_OPTIONS loads a small preload of Branch Space's that sends require() and import of it to that copy, ` +
      'without changing node_modules or package.json. Tools that resolve packages themselves (Vite, webpack, esbuild, Jest, tsc, Bun) still load it from node_modules, ' +
      `so check where results from those come from. If the copy needs building (its dist/ isn't in git), build it in the copy. That copy is for running only otherwise: never switch branches in ${d.name}'s own folder. ` +
      "Don't unset or replace NODE_OPTIONS (add to it)."
    );
  },
};

/** Whether the missing build output of a package would be brought along into the copy from its own folder. */
async function broughtAlong(missing, sub, dep, ctx) {
  if (!ctx.bringAlongFor) return false;
  let items = [];
  try {
    items = (await ctx.bringAlongFor(dep.path)) ?? [];
  } catch {
    return false;
  }
  const paths = items.map((i) => String(i.path ?? i).replace(/\\/g, '/'));
  return missing.every((f) => {
    const p = sub ? path.posix.join(sub.split(path.sep).join('/'), f) : f;
    return paths.some((i) => p === i || p.startsWith(`${i}/`)) && exists(path.join(dep.path, p));
  });
}

// --- Go ------------------------------------------------------------------------------------------------------

const unquote = (s) => {
  const t = String(s ?? '').trim();
  if (t.startsWith('"')) {
    try {
      return JSON.parse(t);
    } catch {
      return t.slice(1, -1);
    }
  }
  return t.startsWith('`') ? t.slice(1, -1) : t;
};
const goQuote = (p) => (/[\s"`]/.test(p) || !p ? JSON.stringify(p) : p);
const isLocal = (p) => /^(\.\.?)([\\/]|$)/.test(p) || path.isAbsolute(p);

/**
 * The `verb` directives ('replace' or 'use') of a go.mod or go.work `text`, each rewritten by `fn(body)` (the
 * directive without its verb; returns the new body, or null to keep it). Returns the new text.
 */
export function rewriteGoDirectives(text, verb, fn) {
  let block = false;
  return String(text)
    .split('\n')
    .map((line) => {
      const code = line.replace(/\s*\/\/.*$/, '');
      const t = code.trim();
      if (block) {
        if (t === ')') {
          block = false;
          return line;
        }
        if (!t) return line;
        const next = fn(t);
        return next == null ? line : `${line.match(/^\s*/)[0]}${next}`;
      }
      const m = new RegExp(`^${verb}\\s*(\\(\\s*$|\\s+(.+)$)`).exec(t);
      if (!m) return line;
      if (!m[2]) {
        block = true;
        return line;
      }
      const next = fn(m[2].trim());
      return next == null ? line : `${line.match(/^\s*/)[0]}${verb} ${next}`;
    })
    .join('\n');
}

/** A replace directive's parts: { module, version, target, targetVersion }, or null. */
export function parseReplace(body) {
  const m = /^(\S+|"[^"]*")(?:\s+(\S+))?\s*=>\s*(\S+|"[^"]*"|`[^`]*`)(?:\s+(\S+))?\s*$/.exec(body);
  if (!m) return null;
  return { module: unquote(m[1]), version: m[2] ?? null, target: unquote(m[3]), targetVersion: m[4] ?? null };
}

/** The nearest `name` file from `folder` upwards, or null. */
function upwards(folder, name) {
  let dir = path.resolve(folder);
  for (;;) {
    const f = path.join(dir, name);
    if (exists(f)) return f;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** The version of `module` a go.mod `text` replaces or requires ("v0.0.0"), or null. */
export function requiredVersion(text, module) {
  for (const body of goDirectives(text, 'replace')) {
    const r = parseReplace(body);
    if (r?.module === module && r.version) return r.version;
  }
  for (const body of goDirectives(text, 'require')) {
    const m = /^(\S+|"[^"]*")\s+(v\S+)/.exec(body);
    if (m && unquote(m[1]) === module) return m[2];
  }
  return null;
}

/** How Go runs in `folder`: { work: the go.work file it uses, or null; mod: the go.mod of the module there, or null }. */
export function goSetup(folder, env = process.env) {
  const gowork = env?.GOWORK;
  let work = null;
  if (gowork === 'off') work = null;
  else if (gowork) work = path.resolve(folder, gowork);
  else work = upwards(folder, 'go.work');
  return { work: work && exists(work) ? work : null, mod: upwards(folder, 'go.mod') };
}

const go = {
  id: 'go',
  label: 'Go',
  kinds: ['go-replace', 'go-work'],
  how: (links) => links.map((l) => (l.kind === 'go-work' ? `go.work uses ${l.spec}` : `go.mod replaces ${l.name} with ${l.spec}`)).join('; '),
  async support(ctx) {
    const { work, mod } = goSetup(ctx.folder, ctx.runEnv);
    if (work) return null;
    if (!mod) return "There's no go.mod here for Go to use.";
    const flags = String(ctx.runEnv?.GOFLAGS ?? '');
    if (/(^|\s)"?-modfile[=\s]/.test(flags)) return 'GOFLAGS already sets -modfile, so Branch Space can\'t give Go a private copy of go.mod.';
    const vendored = exists(path.join(path.dirname(mod), 'vendor', 'modules.txt')) && !/(^|\s)-mod=(mod|readonly)\b/.test(flags);
    if (vendored) return 'This module keeps its dependencies in vendor/, so Go builds them from there, not from a folder a replace points at.';
    return null;
  },
  async check() {
    return [];
  },
  /**
   * A private copy of go.mod (GOFLAGS=-modfile=…, with go.sum next to it) whose replace lines for these modules point
   * at the copies; in workspace mode (a go.work is used), a private copy of go.work (GOWORK=…) instead, its `use` lines
   * into the other project pointed at the copies and a replace added for the modules go.mod replaces. Relative paths
   * the copy can't reach (`ctx.fixes`, see pathDeps.js) are made absolute there too, to where they lead from the
   * project folder (or a chosen branch's copy). With only those and nothing chosen, a vendored module needs nothing
   * (Go builds from vendor/), and when GOFLAGS already sets -modfile they are returned as `unfixed`.
   */
  async apply(items, ctx) {
    const fixes = ctx.fixes ?? [];
    const { work, mod } = goSetup(ctx.folder, ctx.runEnv);
    if (!items.length) {
      if (!fixes.length || (!work && !mod)) return { warnings: [] };
      const why = await go.support(ctx);
      if (why && /vendor\//.test(why)) return { warnings: [] };
      if (why) return { warnings: [], unfixed: fixes.map((f) => ({ ...f, why })) };
    }
    const targets = [];
    for (const it of items) {
      for (const l of it.links) targets.push({ link: l, own: real(it.dep.path), copy: it.copy, to: path.join(it.copy, subOf(l, it.dep.path, basesOf(ctx))) });
    }
    // (A path into the other project's own folder: the same place in its copy; null for any other path.)
    const intoCopy = (p, from) => {
      const abs = real(path.resolve(from, p));
      const t = targets.find((x) => inside(abs, x.own));
      return t ? path.join(t.copy, path.relative(t.own, abs)) : null;
    };
    // (A relative path the copy can't reach: where it leads for this command.)
    const fixOf = (file, kind, spec) => fixes.find((f) => f.kind === kind && real(f.file) === real(file) && f.spec === spec)?.target ?? null;
    const dir = setupDir(ctx.setups, 'go', { folder: real(ctx.folder), work, mod, items: items.map((it) => [it.dep.path, it.sha]), fixes: fixes.map((f) => [f.rel, f.spec, f.target]) }, ctx.now?.());
    if (work) {
      const from = path.dirname(work);
      const usedCopies = new Set();
      let text = readText(work) ?? '';
      text = rewriteGoDirectives(text, 'use', (body) => {
        const p = unquote(body);
        if (!isLocal(p)) return null;
        const fixed = fixOf(work, 'go-work-use', p);
        const copy = fixed ?? intoCopy(p, from);
        if (copy) usedCopies.add(copy);
        return goQuote(copy ?? path.resolve(from, p));
      });
      text = rewriteGoDirectives(text, 'replace', (body) => {
        const r = parseReplace(body);
        if (!r || !isLocal(r.target)) return null;
        const copy = fixOf(work, 'go-work-replace', r.target) ?? intoCopy(r.target, from);
        return `${goQuote(r.module)}${r.version ? ` ${r.version}` : ''} => ${goQuote(copy ?? path.resolve(from, r.target))}`;
      });
      // (go.work's replace lines win over the modules' go.mod: one for each module go.mod replaces with the other
      // project, or with a relative path the copy can't reach. For a module the workspace uses itself, Go still reads
      // go.mod's replace unless go.work replaces that version: then with the version go.mod requires.)
      const added = [
        ...targets.filter((t) => t.link.kind === 'go-replace').map((t) => [t.link.name, t.to]),
        ...fixes.filter((f) => f.kind === 'go-replace').map((f) => [f.name, f.target]),
      ];
      const modText = mod ? readText(mod) ?? '' : '';
      const lines = [...new Map(added).entries()].flatMap(([m, to]) => {
        if (!usedCopies.has(to)) return [`replace ${goQuote(m)} => ${goQuote(to)}`];
        const version = requiredVersion(modText, m);
        return version ? [`replace ${goQuote(m)} ${version} => ${goQuote(to)}`] : [];
      });
      if (lines.length) text = `${text.replace(/\s*$/, '')}\n\n// Branch Space: the folders these lead to for this command.\n${lines.join('\n')}\n`;
      const file = path.join(dir, 'go.work');
      writeFile(file, text);
      const sum = readText(`${work}.sum`);
      if (sum != null) writeFile(`${file}.sum`, sum);
      return { env: { set: { GOWORK: file } }, warnings: [], setups: [dir], via: { gowork: file }, fixed: fixes };
    }
    const from = path.dirname(mod);
    const text = rewriteGoDirectives(readText(mod) ?? '', 'replace', (body) => {
      const r = parseReplace(body);
      if (!r || !isLocal(r.target)) return null;
      const t = targets.find((x) => x.link.kind === 'go-replace' && x.link.name === r.module);
      const copy = (t ? t.to : null) ?? fixOf(mod, 'go-replace', r.target) ?? intoCopy(r.target, from);
      return copy ? `${goQuote(r.module)}${r.version ? ` ${r.version}` : ''} => ${goQuote(copy)}` : null;
    });
    const file = path.join(dir, 'go.mod');
    writeFile(file, text);
    const sum = readText(path.join(from, 'go.sum'));
    if (sum != null) writeFile(path.join(dir, 'go.sum'), sum);
    const flag = `-modfile=${file}`;
    return { env: { add: { GOFLAGS: /\s/.test(flag) ? `"${flag}"` : flag } }, warnings: [], setups: [dir], via: { modfile: file }, fixed: fixes };
  },
  prompt(d) {
    const how = d.via?.gowork
      ? `GOWORK points at a private copy of go.work (\`${d.via.gowork}\`) that uses the copy instead, so go.work stays unchanged.`
      : `GOFLAGS has -modfile=\`${d.via?.modfile ?? '…'}\`, a private copy of go.mod with its replace pointed at the copy, so go.mod and go.sum stay unchanged. ` +
        'Commands that change the module file (go get, go mod tidy) write that private copy: to change the project\'s own go.mod, run that one command with `GOFLAGS=` (empty). Don\'t pass -modfile yourself.';
    return `A copy of it${d.copy ? ` at \`${d.copy}\`` : ''} is what Go builds: ${how} That copy is for running only: don't change files there, and never switch branches in ${d.name}'s own folder.`;
  },
};

// --- Cargo ---------------------------------------------------------------------------------------------------

/** The cargo home a command uses (its own config, registry and installed tools). */
const cargoHomeOf = (env) => env?.CARGO_HOME || path.join(os.homedir(), '.cargo');

/** The package name in the Cargo.toml at `dir` ([package] name), or null. */
function crateName(dir) {
  const text = readText(path.join(dir, 'Cargo.toml'));
  const m = text && /^\[package\][^[]*?^\s*name\s*=\s*"([^"]+)"/ms.exec(text);
  return m ? m[1] : null;
}

/** The folder whose Cargo.lock a build in `folder` uses: the workspace root above it in the same checkout, else itself. */
function lockRoot(folder) {
  let dir = path.resolve(folder);
  let found = dir;
  for (;;) {
    if (/^\s*\[workspace\]/m.test(readText(path.join(dir, 'Cargo.toml')) ?? '')) found = dir;
    if (exists(path.join(dir, '.git'))) return found;
    const up = path.dirname(dir);
    if (up === dir) return found;
    dir = up;
  }
}

/** Cargo.lock `text` without the entries of the path packages called one of `names` (so Cargo resolves them afresh). */
export function lockWithout(text, names) {
  const drop = new Set(names);
  return String(text)
    .split(/\n(?=\[\[package\]\]\s*\n)/)
    .filter((block) => {
      const m = /^\[\[package\]\]\s*\nname\s*=\s*"([^"]+)"/.exec(block);
      return !(m && drop.has(m[1]) && !/^source\s*=/m.test(block));
    })
    .join('\n');
}

const probes = new Map();

/**
 * Whether the Cargo a command would run (with `env`) can keep its lock file outside the project
 * (CARGO_RESOLVER_LOCKFILE_PATH, resolver.lockfile-path): a throwaway package in `scratch` is locked with it. Null
 * when it can, else why not. Remembered for each PATH and Cargo setup.
 */
export function cargoProbe(env, scratch) {
  const key = ['PATH', 'CARGO_HOME', 'RUSTUP_HOME', 'RUSTUP_TOOLCHAIN', 'CARGO'].map((k) => env?.[k] ?? '').join('\0');
  if (!probes.has(key)) {
    probes.set(
      key,
      new Promise((resolve) => {
        let dir;
        try {
          fs.mkdirSync(scratch, { recursive: true });
          dir = fs.mkdtempSync(path.join(scratch, 'cargo-probe-'));
          fs.mkdirSync(path.join(dir, 'pkg', 'src'), { recursive: true });
          fs.writeFileSync(path.join(dir, 'pkg', 'Cargo.toml'), '[package]\nname = "probe"\nversion = "0.0.0"\nedition = "2021"\n\n[workspace]\n');
          fs.writeFileSync(path.join(dir, 'pkg', 'src', 'lib.rs'), '');
        } catch {
          resolve("Branch Space couldn't check this Cargo.");
          return;
        }
        const lock = path.join(dir, 'out', 'Cargo.lock');
        const bin = env?.CARGO && path.isAbsolute(env.CARGO) ? env.CARGO : 'cargo';
        execFile(bin, ['generate-lockfile', '--offline'], { cwd: path.join(dir, 'pkg'), env: { ...env, CARGO_RESOLVER_LOCKFILE_PATH: lock, CARGO_TARGET_DIR: path.join(dir, 'target') }, timeout: 60000 }, (err) => {
          const ok = !err && exists(lock) && !exists(path.join(dir, 'pkg', 'Cargo.lock'));
          fs.rmSync(dir, { recursive: true, force: true });
          if (ok) resolve(null);
          else if (err?.code === 'ENOENT') resolve("Cargo isn't on this project's PATH here.");
          else resolve("This Cargo can't keep its lock file outside the project (resolver.lockfile-path, in newer Cargo), so pointing it at a copy would change Cargo.lock.");
        });
      }),
    );
  }
  return probes.get(key);
}

/** Forget what cargoProbe() found (for tests). */
export function forgetCargoProbes() {
  probes.clear();
}

const cargo = {
  id: 'cargo',
  label: 'Cargo',
  kinds: ['cargo-path'],
  how: (links) => links.map((l) => `Cargo.toml takes ${l.name} from path = "${l.spec}"`).join('; '),
  async support(ctx) {
    return ctx.cargoSupport ? ctx.cargoSupport(ctx.runEnv) : cargoProbe(ctx.runEnv, path.join(ctx.setups, 'cargo'));
  },
  async check(it, ctx) {
    if (ctx.command && /(^|[\s'"=:(])(\.\/)?target[\\/]/.test(ctx.command)) {
      return [`This command uses ./target, but with ${it.dep.name}'s branch ${it.dep.use} Cargo builds into a folder of Branch Space's own (CARGO_TARGET_DIR), so ./target has the build with ${it.dep.name}'s own folder. Use $CARGO_TARGET_DIR (or cargo run) instead.`];
    }
    return [];
  },
  /**
   * A private cargo home (CARGO_HOME: links to everything in the person's, with their config plus a [patch] for each
   * path dependency pointing at its copy), a private lock file (CARGO_RESOLVER_LOCKFILE_PATH: the project's Cargo.lock
   * without those packages, so Cargo resolves them afresh), and a build folder of its own (CARGO_TARGET_DIR), one set
   * for each folder and choice of branches: Cargo.toml, Cargo.lock and ./target are never touched, and switching back
   * and forth rebuilds nothing that was built before. Relative paths the copy can't reach (`ctx.fixes`, see
   * pathDeps.js) are patched the same way, to where they lead from the project folder (or a chosen branch's copy);
   * with only those, builds stay in ./target and the lock file keeps their entries (the same crates). When this Cargo
   * can't keep its lock file elsewhere, those are returned as `unfixed`.
   */
  async apply(items, ctx) {
    const fixes = ctx.fixes ?? [];
    if (!items.length) {
      if (!fixes.length) return { warnings: [] };
      const why = await cargo.support(ctx);
      if (why) return { warnings: [], unfixed: fixes.map((f) => ({ ...f, why })) };
    }
    const dir = setupDir(ctx.setups, 'cargo', { folder: real(ctx.folder), items: items.map((it) => [it.dep.path, it.dep.use]), fixes: fixes.map((f) => [f.rel, f.spec, f.target]) }, ctx.now?.());
    const patches = [];
    for (const it of items) {
      for (const l of it.links) {
        const source = path.isAbsolute(l.spec) ? path.resolve(l.spec) : path.resolve(path.dirname(l.where), l.spec);
        const to = path.join(it.copy, subOf(l, it.dep.path, basesOf(ctx)));
        patches.push({ table: JSON.stringify(pathToFileURL(source).href), name: crateName(to) ?? l.name, to, fresh: true });
      }
    }
    // (A path dependency's source is its folder as Cargo reads it from the manifest; one in a [patch] table of the
    // project's own patches that same table.)
    for (const f of fixes) patches.push({ table: f.section ?? JSON.stringify(pathToFileURL(f.here).href), name: crateName(f.target) ?? f.name, to: f.target, fresh: !!f.via });
    const realHome = cargoHomeOf(ctx.runEnv);
    const home = path.join(dir, 'home');
    fs.mkdirSync(home, { recursive: true });
    // (Links, so the registry, git checkouts, installed tools and Cargo's own locks are the person's, shared as usual.)
    for (const name of safeList(realHome)) {
      if (name !== 'config.toml' && name !== 'config') linkTo(path.join(home, name), path.join(realHome, name));
    }
    const own = readText(path.join(realHome, 'config.toml')) ?? readText(path.join(realHome, 'config')) ?? '';
    const byTable = new Map();
    for (const p of patches) byTable.set(p.table, [...(byTable.get(p.table) ?? []).filter((x) => x.name !== p.name), p]);
    const tables = [...byTable].map(([table, list]) => `[patch.${table}]\n${list.map((p) => `${JSON.stringify(p.name)} = { path = ${JSON.stringify(p.to)} }`).join('\n')}`);
    writeFile(path.join(home, 'config.toml'), `${own.replace(/\s*$/, '')}${own.trim() ? '\n\n' : ''}# Branch Space: the chosen branches' copies and the folders path dependencies lead to, for this command only.\n${tables.join('\n\n')}\n`);
    const lock = path.join(dir, 'lock', 'Cargo.lock');
    const theirs = readText(path.join(lockRoot(ctx.folder), 'Cargo.lock'));
    if (theirs != null) writeFile(lock, lockWithout(theirs, [...new Set(patches.filter((p) => p.fresh).map((p) => p.name))]));
    else fs.mkdirSync(path.dirname(lock), { recursive: true });
    const warnings = [];
    for (const it of items) warnings.push(...(await cargo.check(it, ctx)));
    const set = { CARGO_HOME: home, CARGO_RESOLVER_LOCKFILE_PATH: lock };
    // (A build folder of its own only with a chosen branch: with just the folders they lead to, ./target is right.)
    const target = items.length ? path.join(dir, 'target') : null;
    if (target) set.CARGO_TARGET_DIR = target;
    return { env: { set }, warnings, setups: [dir], via: { home, lock, ...(target ? { target } : {}), crates: [...new Set(patches.map((p) => p.name))] }, fixed: fixes };
  },
  prompt(d) {
    const crates = d.via?.crates?.length ? d.via.crates.map((n) => `\`${n}\``).join(', ') : 'it';
    return (
      `A copy of it${d.copy ? ` at \`${d.copy}\`` : ''} is what Cargo builds for ${crates}: CARGO_HOME points at a private Cargo home whose config patches it to the copy, and ` +
      'CARGO_RESOLVER_LOCKFILE_PATH keeps the lock file elsewhere, so Cargo.toml and Cargo.lock stay unchanged. ' +
      `Builds go to CARGO_TARGET_DIR${d.via?.target ? ` (\`${d.via.target}\`)` : ''}, not ./target. To change the project's own Cargo.lock (cargo add, cargo update), ` +
      `run that one command with CARGO_HOME, CARGO_RESOLVER_LOCKFILE_PATH and CARGO_TARGET_DIR unset. That copy is for running only: don't change files there, and never switch branches in ${d.name}'s own folder.`
    );
  },
};

/** The adapters, by ecosystem. */
export const ADAPTERS = { python, node, go, cargo };

/** Each link kind depLinks.js finds that an adapter here handles, with its ecosystem. */
export const KIND_ECOSYSTEM = Object.fromEntries(Object.values(ADAPTERS).flatMap((a) => a.kinds.map((k) => [k, a.id])));

/** "Node", "Cargo", … for an ecosystem's id. */
export const ecosystemLabel = (id) => ADAPTERS[id]?.label ?? id;

/** One `change` ({ set, add, pre }) with another's on top. */
export function mergeDepEnv(a, b) {
  if (!b) return a ?? null;
  if (!a) return b;
  const add = { ...(a.add ?? {}) };
  for (const [k, v] of Object.entries(b.add ?? {})) add[k] = add[k] ? `${add[k]} ${v}` : v;
  const pre = { ...(a.pre ?? {}) };
  for (const [k, v] of Object.entries(b.pre ?? {})) pre[k] = pre[k] ? `${v}${path.delimiter}${pre[k]}` : v;
  return { set: { ...(a.set ?? {}), ...(b.set ?? {}) }, add, ...(Object.keys(pre).length ? { pre } : {}) };
}

/**
 * `env` (a command's whole extra environment) with a run's environment changes (`change` from RunDeps.prepare, see
 * the top of this file): `set` replaces, `add` goes after what the variable already has there (else in `base`), `pre`
 * goes first in a list of folders (PATH), before what it already has.
 */
export function withDepEnv(env, change, base = process.env) {
  if (!change) return env;
  const out = { ...env };
  const had = (k) => String((Object.prototype.hasOwnProperty.call(out, k) ? out[k] : base?.[k]) ?? '').trim();
  for (const [k, v] of Object.entries(change.set ?? {})) out[k] = v;
  for (const [k, v] of Object.entries(change.add ?? {})) {
    const now = had(k);
    out[k] = now.includes(v) ? now : [now, v].filter(Boolean).join(' ');
  }
  for (const [k, v] of Object.entries(change.pre ?? {})) {
    const now = had(k).split(path.delimiter).filter(Boolean);
    const first = String(v).split(path.delimiter).filter(Boolean);
    out[k] = [...first, ...now.filter((p) => !first.includes(p))].join(path.delimiter);
  }
  return out;
}
