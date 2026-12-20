import fs from 'node:fs';
import path from 'node:path';

/**
 * How this project points at the real folder of a project it uses (B), so Claude can be told exactly how to load
 * its own copy of B instead (see deps.js).
 *
 * A task gets its own copy of B, but if B is installed as a package for this project (npm link, a "file:"
 * dependency, `pip install -e` (also in the project's own environment wherever it is, see projectEnv.js), a path
 * dependency in pyproject.toml, a Cargo path dependency, a go.mod replace line or a go.work `use` line), what Claude runs may still load B's
 * real folder. Before the job starts, findLinks() looks in the job's folder and the project's own folder for such
 * links; linkLines() turns each one into a line for Claude's instructions: what points at B's real folder, and how to
 * use the copy for its own commands without changing the shared installation. Nothing here ever changes a file.
 *
 * A link: { dep: B's folder, kind, name: the package's name, where: the file or folder that points at B, folder:
 * the folder it was found in, shared: (node only) the job folder's node_modules is a link to the project's own, env:
 * (Python only) how to call the project's environment it was found in, when that is the one set in its settings }.
 *
 * Each detector is (folder, ctx) => links, where `ctx` = { deps, owner: (target) => B's folder or null, base: the
 * folders relative paths in the project's files may be relative to }. To recognise another way of linking, add one to
 * DETECTORS and a matching case to lineFor().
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

function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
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

// --- Node ----------------------------------------------------------------------------------------------------

/** node_modules entries that are links (npm link, or how npm installs a "file:" dependency) into B's folder. */
function nodeLinks(folder, { owner }) {
  const nm = path.join(folder, 'node_modules');
  if (!fs.existsSync(nm)) return [];
  const shared = isLink(nm);
  const out = [];
  const check = (abs, name) => {
    let stat;
    try {
      stat = fs.lstatSync(abs);
    } catch {
      return;
    }
    if (!stat.isSymbolicLink()) return;
    const dep = owner(real(abs));
    if (dep) out.push({ dep, kind: 'node-link', name, where: path.join(folder, 'node_modules', ...name.split('/')), folder, shared });
  };
  for (const e of list(nm)) {
    if (e.name.startsWith('.')) continue;
    if (e.name.startsWith('@') && e.isDirectory()) {
      for (const s of list(path.join(nm, e.name))) check(path.join(nm, e.name, s.name), `${e.name}/${s.name}`);
    } else {
      check(path.join(nm, e.name), e.name);
    }
  }
  return out;
}

/** "file:" and "link:" dependencies in package.json whose path is B's folder. */
function packageJsonLinks(folder, { owner, base }) {
  const text = readText(path.join(folder, 'package.json'));
  if (!text) return [];
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    return [];
  }
  const out = [];
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, spec] of Object.entries(pkg?.[field] ?? {})) {
      const m = /^(file|link):(.+)$/.exec(String(spec));
      if (!m) continue;
      const dep = resolveIn(m[2], [folder, ...base], owner);
      if (dep) out.push({ dep, kind: 'node-file', name, spec: String(spec), where: path.join(folder, 'package.json'), folder, shared: isLink(path.join(folder, 'node_modules')) });
    }
  }
  return out;
}

// --- Python --------------------------------------------------------------------------------------------------

/** The site-packages folders of the Python environments in `folder` (.venv, venv, env, …: any with pyvenv.cfg). */
function sitePackages(folder) {
  const out = [];
  for (const e of list(folder)) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const env = path.join(folder, e.name);
    if (!fs.existsSync(path.join(env, 'pyvenv.cfg'))) continue;
    for (const py of list(path.join(env, 'lib'))) {
      if (py.name.startsWith('python')) out.push(path.join(env, 'lib', py.name, 'site-packages'));
    }
    out.push(path.join(env, 'Lib', 'site-packages'));
  }
  return out.filter((p) => fs.existsSync(p));
}

/** The site-packages folders of the environment whose own folder is `prefix` (a conda environment or a venv). */
export function prefixSitePackages(prefix) {
  const out = [];
  for (const py of list(path.join(prefix, 'lib'))) {
    if (py.name.startsWith('python')) out.push(path.join(prefix, 'lib', py.name, 'site-packages'));
  }
  out.push(path.join(prefix, 'Lib', 'site-packages'));
  return out.filter((p) => fs.existsSync(p));
}

/** Packages installed editable (`pip install -e`) from B's folder: .pth lines, editable finders, direct_url.json. */
function pythonLinks(folder, { owner }) {
  return editableIn(sitePackages(folder), folder, owner);
}

/** Editable installs from a B in the site-packages folders `sites` (found in `folder`). */
function editableIn(sites, folder, owner) {
  const out = [];
  for (const site of sites) {
    for (const e of list(site)) {
      const file = path.join(site, e.name);
      if (e.name.endsWith('.pth')) {
        for (const line of (readText(file) ?? '').split(/\r?\n/)) {
          const p = line.trim();
          if (!p || p.startsWith('#') || p.startsWith('import ')) continue;
          const dep = owner(real(path.resolve(site, p)));
          if (dep) out.push({ dep, kind: 'python-editable', name: pthName(e.name), where: file, folder });
        }
      } else if (/^__editable__.*finder\.py$/.test(e.name)) {
        // New-style setuptools editable installs: a finder with the package's folder written in it.
        for (const m of (readText(file) ?? '').matchAll(/['"]([^'"\n]+)['"]/g)) {
          if (!path.isAbsolute(m[1])) continue;
          const dep = owner(real(m[1]));
          if (dep) {
            out.push({ dep, kind: 'python-editable', name: pthName(e.name), where: file, folder });
            break;
          }
        }
      } else if (e.name.endsWith('.dist-info')) {
        let info;
        try {
          info = JSON.parse(readText(path.join(file, 'direct_url.json')) ?? 'null');
        } catch {
          info = null;
        }
        const url = info?.url;
        if (typeof url !== 'string' || !url.startsWith('file:')) continue;
        let target;
        try {
          target = decodeURIComponent(new URL(url).pathname);
        } catch {
          continue;
        }
        const dep = owner(real(target));
        if (dep) out.push({ dep, kind: 'python-editable', name: e.name.replace(/-[^-]+\.dist-info$/, ''), where: path.join(file, 'direct_url.json'), folder });
      }
    }
  }
  return out;
}

/** "__editable__.bike_fit-0.1.pth", "__editable___bike_fit_0_1_finder.py" → "bike_fit"; "bike-fit.pth" → "bike-fit". */
function pthName(file) {
  return file
    .replace(/^__editable__[._]+/, '')
    .replace(/_finder\.py$|\.pth$/, '')
    .replace(/[-_]\d.*$/, '');
}

/**
 * Path dependencies on B in pyproject.toml or pixi.toml (uv's `[tool.uv.sources]`, poetry's `{ path = "../b" }`,
 * pixi's `[pypi-dependencies]`, or `b @ file:///…/b`): a tool building this folder's own environment looks for B there.
 */
function pyprojectLinks(folder, { owner, base }) {
  const out = [];
  for (const file of ['pyproject.toml', 'pixi.toml']) {
    const text = readText(path.join(folder, file));
    if (!text) continue;
    for (const m of text.matchAll(/^\s*["']?([\w.-]+)["']?\s*=\s*\{[^}\n]*\bpath\s*=\s*["']([^"']+)["']/gm)) {
      const dep = resolveIn(m[2], [folder, ...base], owner);
      if (dep) out.push({ dep, kind: 'python-path', name: m[1], spec: m[2], where: path.join(folder, file), file, folder });
    }
    for (const m of text.matchAll(/["']\s*([\w.-]+)(?:\[[^\]]*\])?\s*@\s*(file:[^"';\s]+)/g)) {
      let target;
      try {
        target = decodeURIComponent(new URL(m[2]).pathname);
      } catch {
        continue;
      }
      const dep = owner(real(target));
      if (dep) out.push({ dep, kind: 'python-path', name: m[1], spec: m[2], where: path.join(folder, file), file, folder });
    }
  }
  return out;
}

// --- Rust and Go -----------------------------------------------------------------------------------------------

/** Cargo path dependencies (`name = { path = "../b" }`) whose path is B's folder. */
function cargoLinks(folder, { owner, base }) {
  const text = readText(path.join(folder, 'Cargo.toml'));
  if (!text) return [];
  const out = [];
  for (const m of text.matchAll(/^\s*([\w-]+)\s*=\s*\{[^}\n]*\bpath\s*=\s*"([^"]+)"/gm)) {
    const dep = resolveIn(m[2], [folder, ...base], owner);
    if (dep) out.push({ dep, kind: 'cargo-path', name: m[1], spec: m[2], where: path.join(folder, 'Cargo.toml'), folder });
  }
  return out;
}

/** go.mod replace lines (`replace example.com/b => ../b`) that point at B's folder. */
function goLinks(folder, { owner, base }) {
  const text = readText(path.join(folder, 'go.mod'));
  if (!text) return [];
  const out = [];
  for (const m of text.matchAll(/^\s*(?:replace\s+)?([^\s()]+)(?:\s+v[^\s]+)?\s*=>\s*(\.{0,2}\/[^\s]*|\.\.?)\s*$/gm)) {
    const dep = resolveIn(m[2], [folder, ...base], owner);
    if (dep) out.push({ dep, kind: 'go-replace', name: m[1], spec: m[2], where: path.join(folder, 'go.mod'), folder });
  }
  return out;
}

/** The paths of a go.work's `use` lines (`use ./a`, or a `use ( … )` block). */
function goWorkUses(text) {
  const out = [];
  let block = false;
  for (const line of String(text).split('\n')) {
    const t = line.replace(/\s*\/\/.*$/, '').trim();
    if (block) {
      if (t === ')') block = false;
      else if (t) out.push(t);
      continue;
    }
    const m = /^use\s*(\(\s*$|\s+(.+)$)/.exec(t);
    if (m && !m[2]) block = true;
    else if (m) out.push(m[2].trim());
  }
  return out.map((p) => (/^["`]/.test(p) ? p.slice(1, -1) : p));
}

/** go.work `use` lines that point at B's folder (a workspace that builds B's module from B's own folder). */
function goWorkLinks(folder, { owner, base }) {
  const text = readText(path.join(folder, 'go.work'));
  if (!text) return [];
  const out = [];
  for (const spec of goWorkUses(text)) {
    const bases = [folder, ...base];
    const dep = resolveIn(spec, bases, owner);
    if (!dep) continue;
    const at = path.isAbsolute(spec) ? spec : bases.map((b) => path.resolve(b, spec)).find((p) => owner(real(p)) === dep);
    const mod = /^\s*module\s+"?([^\s"]+)"?/m.exec(readText(path.join(at ?? spec, 'go.mod')) ?? '');
    out.push({ dep, kind: 'go-work', name: mod ? mod[1] : path.basename(at ?? spec), spec, where: path.join(folder, 'go.work'), folder });
  }
  return out;
}

/** The B whose folder `p` (relative to one of `bases`, or absolute) is in, or null. */
function resolveIn(p, bases, owner) {
  if (path.isAbsolute(p)) return owner(real(p));
  for (const b of bases) {
    const dep = owner(real(path.resolve(b, p)));
    if (dep) return dep;
  }
  return null;
}

export const DETECTORS = [nodeLinks, packageJsonLinks, pythonLinks, pyprojectLinks, cargoLinks, goLinks, goWorkLinks];

/**
 * The links in `folders` (the job's folder first, then the project's own) to the real folders of `deps` (the job's
 * copies: [{ path, copy }]), at most one per kind and package for each B. `base`: folders relative paths in the
 * project's files are read from too (the project's own folder: a job's folder is elsewhere, so `../b` means B
 * there). `envs`: the project's own environments wherever they are ([{ path, name }], see envFolders() in
 * projectEnv.js), searched for editable installs too. Never throws; never changes anything.
 */
export function findLinks({ folders, deps, base = [], envs = [] }) {
  const roots = (deps ?? []).filter((d) => d?.path).map((d) => ({ path: d.path, root: real(d.path), copy: d.copy ? real(d.copy) : null }));
  if (!roots.length) return [];
  // The B a real path belongs to: inside its own folder, but not inside the task's copy of it.
  const owner = (p) => roots.find((r) => inside(p, r.root) && !(r.copy && inside(p, r.copy)))?.path ?? null;
  const out = [];
  const seen = new Set();
  for (const folder of [...new Set((folders ?? []).filter(Boolean).map((f) => path.resolve(f)))]) {
    if (!fs.existsSync(folder)) continue;
    for (const detect of DETECTORS) {
      let found = [];
      try {
        found = detect(folder, { deps, owner, base: base.filter(Boolean) });
      } catch {
        /* one detector failing never stops the others */
      }
      for (const l of found) {
        const key = `${l.dep}\0${l.kind}\0${l.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(l);
      }
    }
  }
  // The project's own environment as set in its settings (a conda environment, say), wherever it is (see projectEnv.js).
  for (const env of envs ?? []) {
    if (!env?.path || !fs.existsSync(env.path)) continue;
    let found = [];
    try {
      found = editableIn(prefixSitePackages(env.path), env.path, owner).map((l) => ({ ...l, env: env.name ?? path.basename(env.path) }));
    } catch {
      /* the environment can't be read */
    }
    for (const l of found) {
      const key = `${l.dep}\0${l.kind}\0${l.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(l);
    }
  }
  return out;
}

const sh = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/**
 * The line for Claude's instructions about one `link` to the real folder of `dep` ({ name, path, copy }). `work`:
 * the job's own folder (where Claude runs its commands).
 */
export function lineFor(link, dep, { work, pointed = [] } = {}) {
  const { name } = dep;
  const copy = dep.copy;
  const own = `${name}'s own folder (\`${dep.path}\`)`;
  const inWork = work && path.resolve(link.folder) === path.resolve(work);
  const at = link.env ? `the project's ${link.env} (\`${link.folder}\`)` : inWork ? 'this folder' : `the project's own folder (\`${link.folder}\`)`;
  // (A relative path dependency of this folder Branch Space already points at the copy for every command, see pathDeps.js.)
  const done = inWork && (pointed ?? []).some((f) => f.via && (link.kind === 'go-work' ? f.kind === 'go-work-use' && f.spec === link.spec : f.name === link.name && PATH_KINDS[link.kind] === f.eco));
  if (done) return `- In this folder, \`${link.spec}\` (${link.name}) leads to ${own}: Branch Space already points it at your copy (\`${copy}\`) for your commands, see below. Don't change that line.`;
  switch (link.kind) {
    case 'node-link':
    case 'node-file': {
      const what =
        link.kind === 'node-link'
          ? `In ${at}, \`node_modules/${link.name}\` is a link (npm link) to ${own}, so Node loads that folder, not your copy.`
          : `In ${at}, package.json installs \`${link.name}\` from \`${link.spec}\`, which is ${own}, so Node loads that folder once installed, not your copy.`;
      if (!inWork) {
        return `- ${what} Don't run your commands with that folder's node_modules; if you need ${link.name} installed here, follow the line for this folder, never \`npm link\` or install in ${at}.`;
      }
      return `- ${what} ${nodeFix(link, copy, work)} Don't edit package.json, run \`npm link\` or reinstall for this.`;
    }
    case 'python-editable':
      return (
        `- In ${at}, \`${link.name}\` is installed editable (\`pip install -e\`) from ${own} (see \`${link.where}\`). ` +
        `PYTHONPATH already puts your copy first, so Python loads the copy; check with ` +
        `\`python -c "import ${link.name.replace(/-/g, '_')}; print(${link.name.replace(/-/g, '_')}.__file__)"\` (it should be under \`${copy}\`). ` +
        `Don't run \`pip install\` for ${name}: that would change the shared environment.`
      );
    case 'python-path':
      return (
        `- In ${at}, ${link.file} takes \`${link.name}\` from \`${link.spec}\`, which is ${own}. PYTHONPATH already puts your copy first, ` +
        `so Python loads the copy. If a tool can't build ${inWork ? "this folder's" : 'the'} own environment because that path doesn't lead anywhere from here ` +
        `(\`uv sync\`, \`pixi install\` or \`poetry install\` says it can't find it), point it at your copy (\`${copy}\`) for a moment, ` +
        `and put that line back as it was before you commit (in the lock file too), so the project's setup is unchanged; keep any packages you added.`
      );
    case 'cargo-path':
      return (
        `- In ${at}, Cargo.toml takes \`${link.name}\` from \`path = "${link.spec}"\`, which is ${own}. For your own builds and tests, ` +
        `point that path at your copy (\`${copy}\`) for a moment and put it back before you commit ` +
        `(\`git checkout -- Cargo.toml Cargo.lock\`), so the project's setup is unchanged.`
      );
    case 'go-replace': {
      const mod = path.join(work ?? '.', '.branch-space-run', 'go.copy.mod');
      return (
        `- In ${at}, go.mod replaces \`${link.name}\` with \`${link.spec}\`, which is ${own}. For your own commands, use a private ` +
        `copy of go.mod instead of changing it: \`mkdir -p .branch-space-run && cp go.mod ${sh(mod)} && cp go.sum ${sh(mod.replace(/\.mod$/, '.sum'))} 2>/dev/null; ` +
        `go mod edit -modfile=${sh(mod)} -replace=${link.name}=${sh(copy)}\`, then add \`-modfile=${sh(mod)}\` to your go commands ` +
        `(\`go test -modfile=${sh(mod)} ./...\`).`
      );
    }
    case 'go-work':
      return (
        `- In ${at}, go.work uses \`${link.spec}\`, which is ${own}, so Go builds \`${link.name}\` from there. For your own commands, write a private go.work ` +
        `(for example \`.branch-space-run/go.work\`) with the same \`use\` lines as absolute paths and your copy (\`${copy}\`) in place of \`${link.spec}\`, ` +
        `and run go commands with \`GOWORK=<that file>\`. Never edit go.work itself.`
      );
    default:
      return `- In ${at}, \`${link.where}\` points at ${own}: for your own commands, make them use your copy (\`${copy}\`) without changing that file.`;
  }
}

/** For a node_modules link in the job's folder: how to make it the copy for this folder only. */
function nodeFix(link, copy, work) {
  const parts = link.name.split('/');
  if (!link.shared) {
    return (
      `This folder's node_modules is its own (not shared), so for your commands make \`node_modules/${link.name}\` a link to your copy: ` +
      `\`mkdir -p node_modules${parts.length > 1 ? `/${parts[0]}` : ''} && rm -rf node_modules/${link.name} && ln -s ${sh(copy)} node_modules/${link.name}\`.`
    );
  }
  // node_modules is a link to the project's own: change nothing in it, make this folder's own from links instead.
  const real = fs.existsSync(path.join(work, 'node_modules')) ? fs.realpathSync(path.join(work, 'node_modules')) : null;
  const src = sh(real ?? 'node_modules');
  const steps = [`rm node_modules`, `mkdir node_modules`, `ln -s ${src}/* node_modules/`, `{ [ ! -e ${src}/.bin ] || ln -s ${src}/.bin node_modules/; }`];
  if (parts.length > 1) steps.push(`rm node_modules/${parts[0]}`, `mkdir node_modules/${parts[0]}`, `ln -s ${src}/${parts[0]}/* node_modules/${parts[0]}/`);
  steps.push(`ln -sfn ${sh(copy)} node_modules/${link.name}`);
  return (
    `This folder's node_modules is shared with the project's own folder: change nothing inside it. Instead, swap the link for a ` +
    `node_modules of this folder's own, made of links to the shared packages with ${link.name} pointing at your copy ` +
    `(\`rm node_modules\` only removes the link here): \`${steps.join(' && ')}\`.`
  );
}

/** The ecosystem of the path dependencies pathDeps.js points for every command, by link kind. */
const PATH_KINDS = { 'python-path': 'python', 'cargo-path': 'cargo', 'go-replace': 'go' };

/**
 * The lines for Claude's instructions about every link found for `dep` (see findLinks()). `pointed`: the relative
 * path dependencies Branch Space points for the job's commands (see pathDeps.js), which need no instruction.
 */
export function linkLines(dep, { work, pointed = [] } = {}) {
  const links = dep.links ?? [];
  // A "file:" dependency that is installed as a link already has its line (the link's).
  const told = (l) => l.kind === 'node-file' && links.some((o) => o.kind === 'node-link' && o.name === l.name && o.folder === l.folder);
  return links.filter((l) => !told(l)).map((l) => lineFor(l, dep, { work, pointed }));
}

/**
 * Whether a command Claude ran (`command`) names the real folder of `dep` ({ path }) rather than its copy: the path
 * itself, or something inside it.
 */
export function namesOwnFolder(command, dep) {
  if (!command || !dep?.path) return false;
  const roots = [...new Set([path.resolve(dep.path), real(dep.path)])];
  return roots.some((r) => {
    const esc = r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[\\s'"=:(])${esc}(?=$|[\\s'"/;:)&|])`).test(command);
  });
}
