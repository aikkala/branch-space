import fs from 'node:fs';
import path from 'node:path';
import { findLinks } from './depLinks.js';
import { envFolders } from './projectEnv.js';

/**
 * "This project seems to use bike-fit (it's installed here from its folder). Add it to the projects it uses?"
 *
 * When another project on the start screen's list is installed into this project straight from its own folder (an
 * editable Python install, a "file:" dependency, npm link, a path dependency in pyproject.toml, Cargo.toml or go.mod;
 * the same detectors as depLinks.js), but isn't one of "Projects this one uses" yet (links.js), the page offers to link
 * it. Nothing is ever linked without the person pressing the button, and "Not now" is remembered for the project (in
 * <dataDir>/link-suggestions.json), so the same suggestion never comes back.
 *
 * Only this project's own folder and its own environments (the conda environment or venv from its settings, its pixi
 * or Poetry environments, a .venv inside it) are looked at: never the environment Branch Space itself was started in,
 * which every project shares. Nothing is guessed from a branch's changes, and nothing is ever changed.
 */

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** Why it seems to be used, in plain words, for one way of linking found (see DETECTORS in depLinks.js). */
export function whyWords(link) {
  const file = link?.file ?? (link?.where ? path.basename(link.where) : null);
  switch (link?.kind) {
    case 'python-editable':
      return "it's installed here from its folder";
    case 'node-link':
      return "it's linked in here from its folder";
    case 'node-file':
      return 'package.json installs it from its folder';
    case 'python-path':
      return `${file ?? 'pyproject.toml'} installs it from its folder`;
    case 'cargo-path':
      return 'Cargo.toml uses it from its folder';
    case 'go-replace':
      return 'go.mod points at its folder';
    default:
      return 'it points at its folder';
  }
}

/** The sentence shown to the person for one suggestion: "This project seems to use bike-fit (…). Add it to the projects it uses?" */
export function suggestionText(s, project = 'This project') {
  return `${project} seems to use ${s.name} (${s.why}). Add it to the projects it uses?`;
}

/**
 * The suggestions from what was found (`found`: links from findLinks(), each with `dep`: the other project's folder).
 * `candidates`: the start screen's other projects ([{ path, name, exists }]); `linked`: the folders already in
 * "Projects this one uses"; `dismissed`: folders the person said "Not now" to; `self`: this project's folder. One per
 * project, in the start screen's order, saying why (the first way found; a Python install before the others), with the
 * sentence for the page (`text`).
 */
export function pickSuggestions(found, { candidates = [], linked = [], dismissed = [], self = null } = {}) {
  const skip = new Set([...linked, ...dismissed].map((p) => path.resolve(p)));
  const me = self ? path.resolve(self) : null;
  const order = ['python-editable', 'python-path', 'node-file', 'node-link', 'cargo-path', 'go-replace'];
  const rank = (k) => (order.includes(k) ? order.indexOf(k) : order.length);
  const out = [];
  for (const c of candidates) {
    if (!c?.path || c.exists === false) continue;
    const p = path.resolve(c.path);
    if (p === me || skip.has(p)) continue;
    const ways = (found ?? []).filter((l) => l?.dep && path.resolve(l.dep) === p).sort((a, b) => rank(a.kind) - rank(b.kind));
    if (!ways.length) continue;
    const name = c.name || path.basename(p);
    const why = whyWords(ways[0]);
    out.push({ path: p, name, kind: ways[0].kind, why, where: ways[0].where ?? null, text: suggestionText({ name, why }) });
  }
  return out;
}

/**
 * Looks for the other projects in `candidates` installed into this project (in `projectPath`) straight from their
 * folders: in its own folder (node_modules, package.json, pyproject.toml, a .venv, …) and in its own environments
 * (`env`: how its code runs, see effectiveEnv() in projectEnv.js). A project whose folder holds this one, or lies
 * inside it, is left out (a folder above isn't a project it uses). Never throws; never changes anything.
 */
export function findInstalled({ projectPath, candidates = [], env = null }) {
  try {
    const me = real(projectPath);
    const deps = candidates
      .filter((c) => c?.path && c.exists !== false && fs.existsSync(c.path))
      .filter((c) => {
        const root = real(c.path);
        return !inside(me, root) && !inside(root, me);
      })
      .map((c) => ({ path: path.resolve(c.path), name: c.name }));
    if (!deps.length) return [];
    let envs = [];
    try {
      envs = envFolders(env, projectPath);
    } catch {
      /* its environment can't be read: its folder is still looked at */
    }
    return findLinks({ folders: [projectPath], deps, base: [projectPath], envs });
  } catch {
    return [];
  }
}

/** The "Not now" answers for one project, kept in its data folder. */
export class LinkSuggestions {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'link-suggestions.json');
    this.list = [];
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(raw?.dismissed)) this.list = raw.dismissed.filter((p) => typeof p === 'string').map((p) => path.resolve(p));
    } catch {
      /* none yet */
    }
  }

  dismissed() {
    return [...this.list];
  }

  /** "Not now" for the project in `folder`: its suggestion doesn't come back. */
  dismiss(folder) {
    const p = path.resolve(String(folder));
    if (this.list.includes(p)) return this.dismissed();
    this.list.push(p);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ dismissed: this.list }, null, 2));
    } catch {
      /* kept until the app restarts */
    }
    return this.dismissed();
  }

  /**
   * What to suggest now: `candidates` (the start screen's other projects), `linked` (already used), `projectPath` and
   * `env` as for findInstalled().
   */
  suggest({ projectPath, candidates = [], linked = [], env = null }) {
    const open = candidates.filter((c) => !this.list.includes(path.resolve(c.path)) && !linked.map((p) => path.resolve(p)).includes(path.resolve(c.path)));
    if (!open.length) return [];
    const found = findInstalled({ projectPath, candidates: open, env });
    return pickSuggestions(found, { candidates: open, linked, dismissed: this.list, self: projectPath });
  }
}
