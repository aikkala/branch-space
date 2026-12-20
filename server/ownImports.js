import fs from 'node:fs';
import path from 'node:path';
import { prefixSitePackages } from './depLinks.js';
import { envPrefixes } from './projectEnv.js';

/**
 * Making Python load a branch's own code when a command runs in the branch's copy of the project.
 *
 * A Python project is often installed into its environment "editable" (`pip install -e .`, as a conda environment.yml
 * often does), so the environment points at the person's own project folder. A command run in a branch's copy (from
 * its chat, the Console, the queue, set up to run later, or a task's own folder) would then still import the
 * project's package from the project folder: a module only on the branch fails with "No module named …", and one in
 * both quietly runs the project folder's version.
 *
 * ownImports() looks in the environments the command uses (see envPrefixes() in projectEnv.js: the project's conda
 * environment or venv, uv's or poetry's .venv, pixi's environments, and the copy's own one for uv, poetry and pixi; none
 * when the project has no setting or guess) for editable installs from the project folder
 * (.pth lines, .egg-link files, setuptools' editable finders, direct_url.json) and returns the copy's matching folders
 * (`<copy>/src` for a src layout, the copy itself for a flat one), to go first on PYTHONPATH. When that can't fix it
 * (a compiled package, an editable loader it can't redirect, a layout it can't work out, a folder missing from the
 * copy), it returns a plain-language `warning` instead, for the command's card and for Claude.
 * Nothing changes for commands in the project folder itself, nor for projects not installed this way.
 */

/** The real (link-free) form of `p`, or its plain absolute form if it doesn't exist. */
function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function list(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * "__editable__.my_pkg-0.1.pth", "__editable___my_pkg_0_1_finder.py", "_my_pkg.pth" / "_editable_impl_my_pkg.pth"
 * (hatchling, as uv installs a project), "my-pkg.egg-link" → "my_pkg" / "my-pkg".
 */
function recordName(file) {
  return file
    .replace(/^__editable__[._]+/, '')
    .replace(/^_+(editable_impl_)?/, '')
    .replace(/_finder\.py$|\.pth$|\.egg-link$/, '')
    .replace(/-[^-]+\.dist-info$/, '')
    .replace(/[-_]\d.*$/, '');
}

/** The package → folder mapping written in a setuptools editable finder (`MAPPING = {'pkg': '/abs/src/pkg'}`). */
function finderMapping(text) {
  const m = /MAPPING[^=\n]*=\s*\{([^}]*)\}/.exec(text ?? '');
  if (!m) return [];
  return [...m[1].matchAll(/['"]([\w.]+)['"]\s*:\s*['"]([^'"\n]+)['"]/g)].map((x) => ({ name: x[1], path: x[2] }));
}

/**
 * The editable-install records in the site-packages folders `sites`: [{ name, where (the file), kind, target }].
 * kind: 'path' (a folder put on sys.path: a .pth line or an .egg-link), 'module' (a package or module a setuptools
 * finder maps, with `module`: its dotted name), 'loader' (a .pth that imports some other module that names `target`:
 * meson-python's or scikit-build-core's editable loaders, which build compiled code), 'dist' (direct_url.json says
 * it is installed editable from `target`).
 */
export function editableRecords(sites) {
  const out = [];
  for (const site of sites ?? []) {
    for (const e of list(site)) {
      const file = path.join(site, e.name);
      if (e.name.endsWith('.pth')) {
        for (const raw of (readText(file) ?? '').split(/\r?\n/)) {
          const line = raw.trim();
          if (!line || line.startsWith('#')) continue;
          if (/^import\s/.test(line)) {
            // An import line: the module it imports (a finder or a loader) is next to the .pth file.
            for (const mod of line.matchAll(/\bimport\s+([\w]+)/g)) {
              const text = readText(path.join(site, `${mod[1]}.py`));
              if (!text) continue;
              if (/^__editable__.*_finder$/.test(mod[1])) {
                for (const m of finderMapping(text)) out.push({ name: recordName(e.name), where: path.join(site, `${mod[1]}.py`), kind: 'module', module: m.name, target: m.path });
              } else {
                for (const m of text.matchAll(/['"]([^'"\n]+)['"]/g)) {
                  if (path.isAbsolute(m[1])) out.push({ name: mod[1].replace(/^_+/, '').replace(/_editable(_loader)?$/, ''), where: path.join(site, `${mod[1]}.py`), kind: 'loader', target: m[1] });
                }
              }
            }
            continue;
          }
          // (easy-install.pth lists every old-style editable install: the .egg-link files name them.)
          out.push({ name: e.name === 'easy-install.pth' ? null : recordName(e.name), where: file, kind: 'path', target: path.resolve(site, line) });
        }
      } else if (e.name.endsWith('.egg-link')) {
        const first = (readText(file) ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean);
        if (first) out.push({ name: recordName(e.name), where: file, kind: 'path', target: path.resolve(site, first) });
      } else if (e.name.endsWith('.dist-info')) {
        let info = null;
        try {
          info = JSON.parse(readText(path.join(file, 'direct_url.json')) ?? 'null');
        } catch {
          /* not readable */
        }
        if (!info?.dir_info?.editable || typeof info.url !== 'string' || !info.url.startsWith('file:')) continue;
        try {
          out.push({ name: recordName(e.name), where: path.join(file, 'direct_url.json'), kind: 'dist', target: decodeURIComponent(new URL(info.url).pathname) });
        } catch {
          /* not a usable address */
        }
      }
    }
  }
  return out;
}

const COMPILED = /\.(so|pyd|dylib)$/;
const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', '__pycache__', 'site-packages']);

/**
 * Compiled parts (.so, .pyd) under the folder `root` in the project folder that the copy (`copyRoot`, the same place
 * in the copy) doesn't have, looking only at its top level and inside Python packages (folders with __init__.py), a
 * few levels deep. Built files are never in git, so a copy put first would lack them.
 */
function missingCompiled(root, copyRoot, depth = 0) {
  for (const e of list(root)) {
    const p = path.join(root, e.name);
    if (e.isFile() && COMPILED.test(e.name)) {
      if (!fs.existsSync(path.join(copyRoot, e.name))) return true;
    } else if (e.isDirectory() && depth < 4 && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name) && fs.existsSync(path.join(p, '__init__.py'))) {
      if (missingCompiled(p, path.join(copyRoot, e.name), depth + 1)) return true;
    }
  }
  return false;
}

/** The plain-language reason a package can't be pointed at the copy. */
const WHY = {
  compiled: 'it has compiled parts that the copy doesn\'t have',
  loader: 'it is installed with a build step Branch Space can\'t redirect',
  layout: 'Branch Space couldn\'t work out where its code is in the copy',
  missing: 'its folder isn\'t in this branch\'s copy',
};

/** The warning for the card and for Claude, about the packages in `problems` ([{ name, why }]), or null. */
export function importWarning(problems) {
  if (!problems?.length) return null;
  const names = [...new Set(problems.map((p) => p.name).filter(Boolean))];
  const whys = [...new Set(problems.map((p) => WHY[p.why]).filter(Boolean))];
  const what = names.length ? `${names.length === 1 ? 'the package' : 'the packages'} ${names.join(', ')} ${names.length === 1 ? 'is' : 'are'}` : 'this project is';
  return (
    'This branch\'s commands may use the code from your project folder, not this branch\'s: ' +
    `${what} installed straight from your project folder, and Branch Space couldn't point Python at this branch's copy instead (${whys.join('; ')}).`
  );
}

/**
 * The path dependencies in the project files of `folder` (a copy of the project in `projectPath`: pyproject.toml's
 * `[tool.uv.sources] x = { path = "../x" }`, poetry's `{ path = … }`, pixi.toml's) written relative to the file, that
 * lead somewhere else from the copy than from the project folder: [{ name, spec, file, from, here }] (`from`: where
 * it leads from the project folder, `here`: from the copy). A branch's copy lives in Branch Space's data folder, not
 * next to the project, so `../x` there is another folder (usually none) and the tool can't build the copy's own
 * environment. Only for uv, poetry and pixi (`env`), which build it from those files; a conda environment or venv is
 * the person's own and isn't built from them.
 */
export function brokenSources({ env = null, projectPath, folder }) {
  try {
    if (!env || !['uv', 'poetry', 'pixi'].includes(env.kind) || !projectPath || !folder) return [];
    const project = real(projectPath);
    const copy = real(folder);
    if (copy === project) return [];
    const out = [];
    for (const file of ['pyproject.toml', 'pixi.toml']) {
      const text = readText(path.join(copy, file));
      if (!text) continue;
      for (const m of text.matchAll(/^\s*["']?([\w.-]+)["']?\s*=\s*\{[^}\n]*\bpath\s*=\s*["']([^"']+)["']/gm)) {
        const spec = m[2];
        if (path.isAbsolute(spec) || spec.startsWith('~')) continue;
        const from = real(path.resolve(project, spec));
        const here = real(path.resolve(copy, spec));
        // (Inside the project itself, `./libs/x` is in the copy too.)
        if (from === here || inside(from, project) || !fs.existsSync(from)) continue;
        if (!out.some((o) => o.name === m[1])) out.push({ name: m[1], spec, file, from, here });
      }
    }
    return out;
  } catch {
    return [];
  }
}

const TOOL = { uv: '`uv run` and `uv sync`', poetry: '`poetry install`', pixi: '`pixi run` and `pixi install`' };

/** The warning for the card about `broken` (from brokenSources()) with the tool of `env`, or null. */
export function sourcesWarning(broken, env) {
  if (!broken?.length) return null;
  const parts = broken.map((b) => `${b.file} takes ${b.name} from ${b.spec}, which is ${b.from} from your project folder but ${b.here}${fs.existsSync(b.here) ? '' : ' (not there)'} from this branch's copy`);
  return `${parts.join('; ')}. So ${TOOL[env?.kind] ?? 'the tool'} can't build this branch's own environment as your project folder's does.`;
}

/**
 * For a command run in `folder` with the project's environment `env` (effectiveEnv()): { roots, warning, names,
 * sources? }. `roots`: the copy's folders to put first on PYTHONPATH (none when `folder` is the project folder
 * `projectPath` itself, or the project isn't installed editable from there); `warning`: why it couldn't be fixed, or
 * null; `names`: the packages found installed from the project folder; `sources`: a warning that relative path
 * dependencies don't lead to the same folders from the copy (see brokenSources()), only when there are some and
 * `checkSources` is on. Never throws; never changes anything.
 * `prefixes`: the environments to look in (by default envPrefixes() of the project's, with the copy's own); `sites`:
 * their site-packages folders (by default found in `prefixes`).
 */
export function ownImports({ env = null, projectPath, folder, prefixes = null, sites = null, checkSources = true }) {
  const none = { roots: [], warning: null, names: [] };
  try {
    if (!projectPath || !folder) return none;
    const project = real(projectPath);
    const copy = real(folder);
    if (copy === project || !isDir(copy)) return none;
    const sources = checkSources ? sourcesWarning(brokenSources({ env, projectPath, folder }), env) : null;
    const extra = sources ? { sources } : {};
    const envs = prefixes ?? envPrefixes(env, projectPath, { folder });
    const searched = sites ?? envs.flatMap((p) => prefixSitePackages(p));
    // Not the environment's own folders (a .venv inside the project folder lists folders of its own in .pth files).
    const own = [...envs, ...searched].map(real);
    const found = editableRecords(searched)
      .map((r) => ({ ...r, real: real(r.target) }))
      // Into the project folder, but not into this copy (a copy kept inside the project folder, say).
      .filter((r) => inside(r.real, project) && !inside(r.real, copy) && !own.some((o) => inside(r.real, o)) && !r.real.split(path.sep).includes('site-packages'));
    if (!found.length) return { ...none, ...extra };
    const roots = [];
    const problems = [];
    const add = (p) => !roots.includes(p) && roots.push(p);
    let mapped = false;
    for (const r of found) {
      if (r.kind === 'path') {
        mapped = true;
        const there = path.join(copy, path.relative(project, r.real));
        if (!isDir(there)) problems.push({ name: r.name, why: 'missing' });
        else if (missingCompiled(r.real, there)) problems.push({ name: r.name, why: 'compiled' });
        else add(there);
      } else if (r.kind === 'module') {
        mapped = true;
        // `pkg.sub` at /proj/src/pkg/sub: the folder to put on the path is the one its dotted name starts from.
        const parts = r.module.split('.');
        let top = r.real;
        let ok = true;
        for (let i = parts.length - 1; i >= 0; i--) {
          if (path.basename(top).replace(/\.py$/, '') !== parts[i]) ok = false;
          top = path.dirname(top);
        }
        if (!ok || !inside(top, project)) {
          problems.push({ name: r.module, why: 'layout' });
          continue;
        }
        const there = path.join(copy, path.relative(project, top));
        const itself = path.join(copy, path.relative(project, r.real));
        if (!fs.existsSync(itself)) problems.push({ name: r.module, why: 'missing' });
        else if (isDir(r.real) && missingCompiled(r.real, itself)) problems.push({ name: r.module, why: 'compiled' });
        else add(there);
      } else if (r.kind === 'loader') {
        mapped = true;
        problems.push({ name: r.name, why: 'loader' });
      }
    }
    // Installed editable (direct_url.json) without anything above saying how: its layout isn't known.
    if (!mapped) for (const r of found) if (r.kind === 'dist') problems.push({ name: r.name, why: 'layout' });
    const names = [...new Set(found.map((r) => r.module ?? r.name).filter(Boolean))];
    return { roots, warning: importWarning(problems), names, ...extra };
  } catch {
    return none;
  }
}

/** The environment for the command: PYTHONPATH with `roots` first, then what the person already has there (`base`). */
export function importEnv(roots, base = process.env) {
  if (!roots?.length) return {};
  const had = String(base?.PYTHONPATH ?? '').split(path.delimiter).filter(Boolean);
  return { PYTHONPATH: [...roots, ...had.filter((p) => !roots.includes(p))].join(path.delimiter) };
}

/**
 * What Claude is told about it (`info` from ownImports()), on one line, or ''. `who`: whose commands ("your commands",
 * "the commands run from this chat").
 */
export function importNote(info, { who = 'commands run in this branch\'s copy' } = {}) {
  if (!info) return '';
  const lines = [];
  if (info.roots?.length) {
    lines.push(
      `The project is installed in its Python environment straight from the person's project folder (an editable install), so for ${who} ` +
        `PYTHONPATH puts this branch's copy first (${info.roots.map((r) => `\`${r}\``).join(', ')}): Python loads this branch's code. Don't unset or replace PYTHONPATH.`,
    );
  }
  if (info.warning) {
    lines.push(
      `Careful: ${info.warning} Check which code a Python command loaded when it matters (for example \`python -c "import pkg; print(pkg.__file__)"\` ` +
        'with the real package name), and tell the person plainly when a result may come from the project folder\'s code instead of this branch\'s.',
    );
  }
  if (info.sources) {
    lines.push(
      `Careful: ${info.sources} If you need that tool here, point that line at the absolute folder (or at a copy of the other project you were given) ` +
        'for the moment, and put it back as it was before you commit (in the lock file too), so the project\'s setup is unchanged; when you can\'t, tell the person plainly.',
    );
  }
  return lines.join(' ');
}
