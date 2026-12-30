import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { git } from './git.js';
import { findDefinitions, findConstants, importsInLine, resolveImport, languageOf, fileRole, parseDiff } from './codemap.js';
import { extractCalls, callLinks } from './calls.js';
import { workflowChanges } from './workflowChanges.js';

/**
 * Code Space's semantic model (see docs/code-space.md): the classes and functions of a whole commit, read straight
 * from the code with codemap.js, merged with the short descriptions Claude keeps in the project's `.branch-space/`
 * folder, and whether each description still matches the code (its fingerprint).
 *
 * Also: stamping fingerprints after a Claude job, `branch-space map confirm`, and the part of a job's system prompt
 * that tells Claude about the folder.
 */

export const FOLDER = '.branch-space';
export const CODE_DIR = `${FOLDER}/code`;
export const SYSTEM_FILE = `${FOLDER}/system.yaml`;
export const README_FILE = `${FOLDER}/README.md`;
// Claude's evidence files (see server/evidence.js). They live in the folder but are not part of the map: a folder
// with nothing else in it doesn't count as describing the code.
export const EVIDENCE_DIR = `${FOLDER}/evidence`;
const isMapPath = (p) => p.startsWith(`${FOLDER}/`) && p !== EVIDENCE_DIR && !p.startsWith(`${EVIDENCE_DIR}/`);

/** Whether the folder `dir` has a Code Space map (a `.branch-space/` folder with more than evidence in it). */
export function hasMapFolder(dir) {
  try {
    const names = fs.readdirSync(path.join(dir, FOLDER));
    return !names.length || names.some((name) => name !== 'evidence');
  } catch {
    return false;
  }
}
export const STAMP_MESSAGE = 'Update Code Space fingerprints';

export const README_TEXT = `# Code Space descriptions

This folder is kept by Branch Space. \`system.yaml\` says what the project is for and which parts it has;
\`code/<path>.yaml\` holds short descriptions of what the classes and functions in \`<path>\` are for. Only purpose is
written down here: names, signatures and imports are read from the code itself. Each description carries a
fingerprint of the code it describes, so Branch Space can tell when the code has changed since it was written.
Fingerprints are written by Branch Space (or \`branch-space map confirm\`), never by hand.
`;

const MAX_FILE_BYTES = 400_000; // bigger files are listed but not read
export const MAX_TREE_FILES = 6000; // code files read in detail per commit
export const MAX_SYMBOL_NODES = 5000; // classes and functions sent at once (see buildModel)
export const MAX_OTHER_FILES = 300; // changed files that aren't code listed when comparing
export const MAX_AFFECTED_BY = 8; // the changed parts named for each part that may be affected
const MAX_DOC_CHARS = 600;
const TEXT_FIELDS = ['description', 'responsibilities', 'notes'];

// ---- paths ------------------------------------------------------------------------------------------------

/** Where the descriptions of source file `file` live: `.branch-space/code/<file>.yaml`. */
export const descriptionPath = (file) => `${CODE_DIR}/${file}.yaml`;

/** The source file a descriptions file is about, or null when it isn't one. */
export function sourcePathOf(descPath) {
  const prefix = `${CODE_DIR}/`;
  if (!descPath.startsWith(prefix) || !descPath.endsWith('.yaml')) return null;
  return descPath.slice(prefix.length, -'.yaml'.length) || null;
}

/** The path without its file extension: `src/app.py` -> `src/app` (a name starting with a dot keeps it). */
const withoutExtension = (p) => p.replace(/(?<=[^/])\.[^./]+$/, '');

/**
 * The source file each descriptions file is about: Map descPath -> source path. Normally `code/<path>.yaml` names
 * the source file in full (`code/src/app.py.yaml`). One written without the source file's extension
 * (`code/src/app.yaml`, an easy slip that left a whole Python project undescribed) counts for the one code file it
 * matches, unless that file has a properly named descriptions file too. Otherwise the plain source path is kept (its
 * code is then gone). `paths`: every file in the commit or folder.
 */
export function matchDescriptions(descPaths, paths) {
  const present = paths instanceof Set ? paths : new Set(paths);
  const byStem = new Map();
  for (const p of present) {
    if (!languageOf(p) || p.startsWith(`${FOLDER}/`)) continue;
    const stem = withoutExtension(p);
    if (stem === p) continue;
    if (!byStem.has(stem)) byStem.set(stem, []);
    byStem.get(stem).push(p);
  }
  const named = new Set(descPaths);
  const out = new Map();
  for (const d of descPaths) {
    const src = sourcePathOf(d);
    if (!src) continue;
    if (present.has(src)) {
      out.set(d, src);
      continue;
    }
    const candidates = byStem.get(src) ?? [];
    out.set(d, candidates.length === 1 && !named.has(descriptionPath(candidates[0])) ? candidates[0] : src);
  }
  return out;
}

// ---- fingerprints -----------------------------------------------------------------------------------------

/** A short hash of some code, with all whitespace collapsed (so re-indenting doesn't count as a change). */
export function fingerprint(code) {
  const norm = String(code).replace(/\s+/g, ' ').trim();
  return createHash('sha1').update(norm).digest('hex').slice(0, 8);
}

/**
 * The code a symbol's fingerprint is taken of: its definition line and body. For a class, the bodies of its
 * methods are left out (only their first lines are kept), so changing inside a method makes the method's
 * description out of date, not the whole class's; adding, removing or renaming a method does change the class.
 */
export function symbolCode(lines, def, defs) {
  const children = def.kind === 'class' ? defs.filter((d) => d.parent === def.qualified && d.line > def.line && d.line <= def.end) : [];
  const out = [];
  for (let n = def.line; n <= def.end; n++) {
    const inChild = children.find((c) => n > c.line && n <= c.end);
    if (!inChild) out.push(lines[n - 1] ?? '');
  }
  return out.join('\n');
}

// ---- docstrings and leading comments ----------------------------------------------------------------------

const tidyDoc = (parts) => {
  const kept = [];
  for (const p of parts) {
    if (/^\s*@\w/.test(p)) break; // @param, @returns…: the signature says that
    kept.push(p.trim());
  }
  const text = kept.join(' ').replace(/\s+/g, ' ').trim();
  if (!/[A-Za-z0-9]/.test(text)) return null;
  if (/^-{2,}.*-{2,}$/.test(text)) return null; // a section divider, "---- reading a diff ----"
  if (/^(eslint|@ts-|prettier-ignore|istanbul|noqa|type:|pylint|TODO\b|FIXME\b)/i.test(text)) return null;
  return text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS - 1)}…` : text;
};

/** A Python string literal starting at line index `i` ('"""…"""', "'…'"), or null. */
function pyString(lines, i) {
  const first = lines[i] ?? '';
  const m = /^\s*[rRuUbBfF]{0,2}("""|'''|"|')/.exec(first);
  if (!m) return null;
  const q = m[1];
  const start = first.indexOf(q) + q.length;
  const rest = first.slice(start);
  const close = rest.indexOf(q);
  if (close >= 0) return tidyDoc([rest.slice(0, close)]);
  if (q.length === 1) return null;
  const parts = [rest];
  for (let j = i + 1; j < lines.length && j < i + 200; j++) {
    const k = lines[j].indexOf(q);
    if (k >= 0) {
      parts.push(lines[j].slice(0, k));
      return tidyDoc(parts.join('\n').split(/\n\s*\n/)[0].split('\n'));
    }
    parts.push(lines[j]);
  }
  return null;
}

/** The comment just above line index `i` (skipping decorators), cleaned up, or null. */
function commentAbove(lines, i, lang) {
  let j = i - 1;
  while (j >= 0 && /^\s*@/.test(lines[j])) j--;
  if (j < 0) return null;
  if (/\*\/\s*$/.test(lines[j])) {
    let k = j;
    while (k >= 0 && !lines[k].includes('/*')) k--;
    if (k < 0) return null;
    const parts = lines.slice(k, j + 1).map((l) => l.replace(/^\s*\/\*+!?/, '').replace(/\*+\/\s*$/, '').replace(/^\s*\*+ ?/, ''));
    return tidyDoc(parts);
  }
  const prefix = lang === 'py' || lang === 'rb' ? /^\s*#+ ?/ : /^\s*\/\/[/!]* ?/;
  const parts = [];
  while (j >= 0 && prefix.test(lines[j])) {
    if (lang === 'py' && /^\s*#!/.test(lines[j])) break;
    parts.unshift(lines[j].replace(prefix, ''));
    j--;
  }
  return parts.length ? tidyDoc(parts) : null;
}

/** The docstring of a Python definition starting at line index `i` (its body's first statement), or null. */
function pyDocstring(lines, i) {
  let j = i;
  // The signature may go over several lines; the body starts after the line ending in ':'.
  while (j < lines.length && j < i + 30 && !/:\s*(#.*)?$/.test(lines[j])) j++;
  j++;
  while (j < lines.length && !lines[j].trim()) j++;
  return pyString(lines, j);
}

/** What the top of a file says about it: a Python module docstring, or a comment block before the code. */
function fileDocstring(lines, lang) {
  let i = 0;
  while (i < lines.length && (!lines[i].trim() || /^#!/.test(lines[i]) || (lang === 'py' && /^\s*#/.test(lines[i])))) i++;
  if (lang === 'py') return pyString(lines, i);
  // A block comment at the very top, followed by a blank line (so it isn't the first definition's comment).
  const first = lines[i] ?? '';
  const isComment = lang === 'rb' ? /^\s*#/ : /^\s*(\/\*|\/\/)/;
  if (!isComment.test(first)) return null;
  let j = i;
  if (/^\s*\/\*/.test(first)) {
    while (j < lines.length && !lines[j].includes('*/')) j++;
  } else {
    while (j + 1 < lines.length && isComment.test(lines[j + 1])) j++;
  }
  if ((lines[j + 1] ?? '').trim()) return null;
  return commentAbove(lines, j + 1, lang);
}

// ---- extracting one file ----------------------------------------------------------------------------------

/**
 * Everything Code Space reads from one file's text: { symbols: [{ name, qualified, kind, parent, line, end,
 * fingerprint, docstring }], constants: [the same, kind 'constant'], imports: [raw specifiers], docstring }.
 * Symbols whose qualified name appears twice (overloads, getter and setter) keep only the first. `constants` are
 * the exported top-level constants (see findConstants): they can be described like symbols, but aren't drawn. For JavaScript/TypeScript and Python also the calls it makes
 * (`calls`, `bindings`, `defaultExport`, `locals`: see extractCalls in calls.js); `jsx`: false for .ts files.
 */
export function extractFile(text, lang, { jsx = true } = {}) {
  const src = String(text ?? '');
  const lines = src.split('\n');
  const defs = findDefinitions(src, lang);
  const seen = new Set();
  const symbols = [];
  for (const d of defs) {
    if (seen.has(d.qualified)) continue;
    seen.add(d.qualified);
    const idx = d.line - 1;
    const docstring = (lang === 'py' ? pyDocstring(lines, idx) : null) ?? commentAbove(lines, idx, lang);
    symbols.push({
      name: d.name,
      qualified: d.qualified,
      kind: d.kind,
      parent: d.parent,
      line: d.line,
      end: d.end,
      fingerprint: fingerprint(symbolCode(lines, d, defs)),
      docstring,
    });
  }
  const constants = [];
  for (const c of findConstants(src, lang)) {
    if (seen.has(c.qualified)) continue;
    seen.add(c.qualified);
    const docstring = commentAbove(lines, c.line - 1, lang);
    constants.push({ ...c, fingerprint: fingerprint(lines.slice(c.line - 1, c.end).join('\n')), docstring });
  }
  const imports = [];
  for (const line of lines) for (const spec of importsInLine(line, lang)) if (!imports.includes(spec)) imports.push(spec);
  const calls = extractCalls(src, lang, defs, { jsx });
  return { symbols, constants, imports, docstring: fileDocstring(lines, lang), ...(calls ?? {}) };
}

/**
 * Everything in a file that a description can be about, by qualified name: its classes, functions and methods,
 * and its exported constants. `extraction` from extractFile() (or null).
 */
export function describable(extraction) {
  const out = new Map((extraction?.constants ?? []).map((c) => [c.qualified, c]));
  for (const s of extraction?.symbols ?? []) out.set(s.qualified, s);
  return out;
}

/** Whether a file's `<Component …>` tags count as creating it (not in plain TypeScript, where `<Type>` is a cast). */
export const jsxIn = (file) => !/\.(ts|mts|cts)$/i.test(String(file));

// ---- the descriptions files -------------------------------------------------------------------------------

const asText = (v) => (v == null ? null : typeof v === 'string' ? v.trim() || null : String(v));
const asList = (v) => (Array.isArray(v) ? v.map(asText).filter(Boolean) : asText(v) ? [asText(v)] : null);

/**
 * One `code/<path>.yaml`: { description, symbols: { [qualified]: { description, responsibilities, notes,
 * fingerprint } }, error }. A file that isn't valid YAML gives `error` (and nothing else), never throws.
 */
export function parseDescriptions(text) {
  let data;
  try {
    data = YAML.parse(String(text ?? '')) ?? {};
  } catch (err) {
    return { description: null, symbols: {}, error: `Not valid YAML: ${err.message.split('\n')[0]}` };
  }
  if (typeof data !== 'object' || Array.isArray(data)) return { description: null, symbols: {}, error: 'Expected a description and a list of symbols' };
  const symbols = {};
  for (const [name, entry] of Object.entries(data.symbols ?? {})) {
    const e = entry && typeof entry === 'object' ? entry : { description: entry };
    symbols[name] = {
      description: asText(e.description),
      responsibilities: asList(e.responsibilities),
      notes: asText(e.notes),
      fingerprint: asText(e.fingerprint),
    };
  }
  return { description: asText(data.description), symbols, error: null };
}

/**
 * A workflow's steps as [{ id, text }]: each step is a node id (`<path>#<Class.method>`, a file path or
 * `subsystem:<id>`), written plainly, as `{ step: <id>, text: … }`, or as `<id>: <text>`. `text` is null when the
 * workflow says nothing more about the step.
 */
export function workflowSteps(steps) {
  const out = [];
  for (const s of Array.isArray(steps) ? steps : steps == null ? [] : [steps]) {
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      const id = asText(s.step) ?? asText(s.id) ?? asText(s.node);
      if (id) {
        out.push({ id, text: asText(s.text) ?? asText(s.note) ?? asText(s.description) });
        continue;
      }
      const keys = Object.keys(s);
      if (keys.length === 1 && asText(keys[0])) out.push({ id: keys[0].trim(), text: asText(s[keys[0]]) });
      continue;
    }
    const id = asText(s);
    if (id) out.push({ id, text: null });
  }
  return out;
}

/** `system.yaml`: { summary, subsystems: [{ id, name, description, files }], workflows: [...], error }. */
export function parseSystem(text) {
  let data;
  try {
    data = YAML.parse(String(text ?? '')) ?? {};
  } catch (err) {
    return { summary: null, subsystems: [], workflows: [], error: `Not valid YAML: ${err.message.split('\n')[0]}` };
  }
  if (typeof data !== 'object' || Array.isArray(data)) data = {};
  const list = (v) => (Array.isArray(v) ? v : []);
  const subsystems = list(data.subsystems)
    .filter((s) => s && typeof s === 'object')
    .map((s, i) => ({
      id: asText(s.id) ?? `subsystem-${i + 1}`,
      name: asText(s.name) ?? asText(s.id) ?? `Part ${i + 1}`,
      description: asText(s.description),
      files: asList(s.files) ?? [],
    }));
  const workflows = list(data.workflows)
    .filter((w) => w && typeof w === 'object')
    .map((w, i) => ({
      id: asText(w.id) ?? `workflow-${i + 1}`,
      name: asText(w.name) ?? asText(w.id) ?? `Workflow ${i + 1}`,
      description: asText(w.description),
      steps: workflowSteps(w.steps),
    }));
  return { summary: asText(data.summary), subsystems, workflows, error: null };
}

/**
 * Whether a description still matches the code: 'fresh' (its fingerprint matches), 'stale' (the code changed
 * since, or it was never stamped), or 'gone' (the code has no such symbol any more). `symbol` from extractFile().
 */
export function entryStatus(entry, symbol) {
  if (!symbol) return 'gone';
  return entry?.fingerprint && entry.fingerprint === symbol.fingerprint ? 'fresh' : 'stale';
}

/**
 * How the descriptions of one file compare with its code: { entries: [{ symbol, status, description }],
 * undescribed: [qualified names with no entry] }. `extraction` from extractFile(), `described` from
 * parseDescriptions().
 */
export function fileStatus(extraction, described) {
  const byName = describable(extraction);
  const entries = Object.entries(described?.symbols ?? {}).map(([name, e]) => ({
    symbol: name,
    status: entryStatus(e, byName.get(name)),
    description: e.description,
  }));
  const undescribed = (extraction?.symbols ?? []).map((s) => s.qualified).filter((n) => !described?.symbols?.[n]);
  return { entries, undescribed };
}

/** The descriptions' own text of an entry (what Claude writes), to tell whether a job changed it. */
const entryText = (e) => JSON.stringify(TEXT_FIELDS.map((k) => e?.[k] ?? null));

/**
 * Write fingerprints into a descriptions file's text, keeping its layout and comments. `stamps`: { [qualified]:
 * fingerprint }. Returns the new text (the same text when nothing changed).
 */
export function stampText(text, stamps) {
  const doc = YAML.parseDocument(String(text ?? ''));
  if (doc.errors.length) return text;
  let changed = false;
  for (const [name, fp] of Object.entries(stamps)) {
    const node = doc.getIn(['symbols', name], true);
    if (!node) continue;
    if (YAML.isScalar(node)) {
      // `name: some description` (a bare string): turn it into a map with the description in it.
      doc.setIn(['symbols', name], doc.createNode({ description: node.value, fingerprint: fp }));
      changed = true;
    } else if (YAML.isMap(node) && node.get('fingerprint') !== fp) {
      node.set('fingerprint', fp);
      changed = true;
    }
  }
  return changed ? doc.toString({ lineWidth: 0 }) : text;
}

// ---- reading many files from git at once ------------------------------------------------------------------

/** The texts of git objects `ids` (Map id -> string), read in one `git cat-file --batch`. */
export function readBlobs(cwd, ids) {
  if (!ids.length) return Promise.resolve(new Map());
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['cat-file', '--batch'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`git cat-file failed: ${stderr.trim()}`));
      const buf = Buffer.concat(chunks);
      const out = new Map();
      let pos = 0;
      while (pos < buf.length) {
        const nl = buf.indexOf(10, pos);
        if (nl < 0) break;
        const header = buf.toString('utf8', pos, nl).split(' ');
        pos = nl + 1;
        if (header[1] === 'missing') continue;
        const size = Number(header[2]);
        out.set(header[0], buf.toString('utf8', pos, pos + size));
        pos += size + 1;
      }
      resolve(out);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(ids.join('\n') + '\n');
  });
}

/** Every file at commit `sha`: [{ path, blob, size, type }]. */
export async function listTree(repo, sha) {
  const { stdout } = await repo.run(['ls-tree', '-r', '-l', '-z', sha]);
  const out = [];
  for (const row of stdout.split('\0')) {
    const tab = row.indexOf('\t');
    if (tab < 0) continue;
    const [, type, blob, size] = row.slice(0, tab).trim().split(/\s+/);
    out.push({ path: row.slice(tab + 1), blob, size: Number(size) || 0, type });
  }
  return out;
}

// ---- globs ------------------------------------------------------------------------------------------------

/** A file glob from system.yaml ('src/sim/**', '*.py', 'server/') as a RegExp over project paths. */
export function globToRegExp(glob) {
  let g = String(glob).trim().replace(/^\.\//, '').replace(/^\//, '');
  if (g.endsWith('/')) g += '**';
  if (!/[*?[{]/.test(g)) return new RegExp(`^${escapeRe(g)}(/.*)?$`); // a plain folder or file
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      i++;
      if (g[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const close = g.indexOf('}', i);
      if (close < 0) re += '\\{';
      else {
        re += `(?:${g.slice(i + 1, close).split(',').map(escapeRe).join('|')})`;
        i = close;
      }
    } else re += escapeRe(c);
  }
  return new RegExp(`^${re}$`);
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- the model --------------------------------------------------------------------------------------------

const topFolder = (p) => (p.includes('/') ? p.slice(0, p.indexOf('/')) : '');

/** A class or function that is no longer in the code (comparing): a 'removed' node with its old place and text. */
function ghostSymbol(file, s, parent, baseDescribed) {
  const e = baseDescribed?.symbols?.[s.qualified] ?? null;
  return {
    id: `${file}#${s.qualified}`, kind: s.kind, name: s.name, qualified: s.qualified, path: file, line: s.line, end: s.end,
    parent: parent ? `${file}#${parent}` : file,
    description: e?.description ?? s.docstring, descriptionSource: e?.description ? 'claude' : s.docstring ? 'docstring' : null,
    docstring: s.docstring, responsibilities: e?.responsibilities ?? null, notes: e?.notes ?? null, status: null,
    fingerprint: s.fingerprint, uses: [], usedBy: [], change: 'removed', descriptionChanged: false, previousDescription: null,
    linesChanged: s.end && s.line ? s.end - s.line + 1 : 0,
  };
}

/**
 * How many changed lines fall inside each class or function of a file (comparing): Map qualified name -> lines.
 * `lines` from parseDiff (`newLines` in the new version, `oldLines` in the old); a line counts for the innermost
 * class or function it is in, so a class's count is only its own lines, not its methods'.
 */
export function linesPerSymbol(lines, nowSymbols = [], oldSymbols = []) {
  const counts = new Map();
  const count = (numbers, symbols) => {
    if (!numbers?.length || !symbols.length) return;
    for (const n of numbers) {
      let best = null;
      for (const s of symbols) if (s.line <= n && n <= s.end && (!best || s.line >= best.line)) best = s;
      if (best) counts.set(best.qualified, (counts.get(best.qualified) ?? 0) + 1);
    }
  };
  count(lines?.newLines, nowSymbols);
  count(lines?.oldLines, oldSymbols);
  return counts;
}

/**
 * Merge what was read from the code with the descriptions into Code Space's model (see docs/code-space.md).
 *
 * `files`: [{ path, language, extraction (from extractFile, or null when it wasn't read) }]; `descriptions`: Map
 * source path -> parseDescriptions(); `system`: parseSystem() or null; `allPaths`: every path in the commit (for
 * resolving imports). Options: `only` (paths or folders whose classes and functions to include; default all, up to
 * `maxSymbols`).
 *
 * Returns { system, nodes, leftovers, counts, omitted }. Nodes: { id, kind: subsystem|file|class|function|method,
 * name, path, line, end, parent, description, descriptionSource: code|docstring|claude|null, docstring,
 * responsibilities, notes, status: fresh|stale|undescribed|null, uses, usedBy }. File nodes that were read also have
 * `staleCount`: how many of their descriptions may be out of date, and `constants`: its described exported constants
 * ({ name, line, end, description, notes, status }; constants aren't drawn as nodes of their own). A file's `uses`/`usedBy` are its imports; a class's
 * or function's are what it calls or creates and what calls or creates it (`calls`: callLinks() of the whole commit,
 * worked out here when not given; ids may point at classes and functions that weren't sent). Files whose calls are
 * worked out (JavaScript/TypeScript, Python) have `callLinks: true`, other files that were read `false`.
 *
 * Comparing (stage 3): `compare` is { changes: Map path -> { status: added|modified|renamed, oldPath, before
 * (extractFile() of the old version, or null) }, removed: [{ path, language, extraction }] (files that are gone),
 * baseDescriptions: Map source path -> parseDescriptions() at the base }. Then every file and symbol node also has
 * `change`: new|changed|removed|null and `descriptionChanged` (with `previousDescription`); removed files and
 * symbols come back as nodes with change 'removed' (ghosts, with their old line numbers), and the result has
 * `changes`: { files: { new, changed, removed }, symbols: { new, changed, removed }, descriptions, lines: { added,
 * removed }, affected: { files, symbols }, others }. Changed files have `added`/`removed` (lines) and changed classes
 * and functions `linesChanged`, when `compare.changes` has `lines`.
 *
 * "May be affected" (comparing): an unchanged class or function that calls or creates a new or changed one, and an
 * unchanged file that imports a new or changed file or has such a class or function in it, get `affected: true` and
 * `affectedBy` (the ids of the changed parts it uses, a few at most). Only one step out: what uses those isn't marked.
 */
export function buildModel({ files, descriptions = new Map(), system = null, allPaths = null, only = null, maxSymbols = MAX_SYMBOL_NODES, compare = null, calls = null }) {
  const nodes = [];
  const byId = new Map();
  const add = (n) => {
    nodes.push(n);
    byId.set(n.id, n);
    return n;
  };
  const counts = { files: files.length, symbols: 0, described: 0, fresh: 0, stale: 0, gone: 0 };
  const omitted = { files: 0, symbols: 0 };

  // Subsystems: from system.yaml, then a group per top-level folder for the files that match none.
  const rules = (system?.subsystems ?? []).map((s) => ({ s, res: s.files.map(globToRegExp) }));
  const subsystemOf = (p) => rules.find((r) => r.res.some((re) => re.test(p)))?.s ?? null;
  for (const s of system?.subsystems ?? []) {
    add({ id: `subsystem:${s.id}`, kind: 'subsystem', name: s.name, path: null, line: null, end: null, parent: null, description: s.description, descriptionSource: s.description ? 'claude' : null, docstring: null, responsibilities: null, notes: null, status: null, uses: [], usedBy: [] });
  }
  const parentOf = new Map();
  const ghosts = compare?.removed ?? [];
  for (const f of [...files, ...ghosts]) {
    const s = subsystemOf(f.path);
    if (s) {
      parentOf.set(f.path, `subsystem:${s.id}`);
      continue;
    }
    const top = topFolder(f.path);
    const id = `folder:${top}`;
    if (!byId.has(id)) {
      add({
        id, kind: 'subsystem', name: top ? `${top}/` : 'Top-level files', path: top || null, line: null, end: null, parent: null,
        description: top ? `Everything in the ${top} folder.` : 'Files at the top of the project.', descriptionSource: 'code',
        docstring: null, responsibilities: null, notes: null, status: null, uses: [], usedBy: [],
      });
    }
    parentOf.set(f.path, id);
  }

  const inScope = only?.length
    ? (p) => only.some((o) => p === o || p.startsWith(o.endsWith('/') ? o : `${o}/`))
    : () => true;
  let symbolBudget = maxSymbols;
  const leftovers = [];

  // Comparing: what changed, and whether its description did.
  const changes = compare
    ? { files: { new: 0, changed: 0, removed: 0 }, symbols: { new: 0, changed: 0, removed: 0 }, descriptions: 0, lines: { added: 0, removed: 0 }, affected: { files: 0, symbols: 0 }, others: compare.others ?? [] }
    : null;
  const changedIds = new Set(); // new and changed classes and functions, sent or not (for what may be affected)
  const baseDescs = compare?.baseDescriptions ?? new Map();
  // A description counts as changed when it was written or reworded (removing one shows as the code's own text).
  const descChanged = (now, before) => entryText(now) !== entryText(before) && !!(now?.description || now?.responsibilities || now?.notes);
  const markDescription = (node, now, before) => {
    const changed = descChanged(now, before);
    node.descriptionChanged = changed;
    node.previousDescription = changed ? before?.description ?? null : null;
    return changed;
  };
  const symbolChange = (s, before, fileChange) => {
    if (!compare || !fileChange) return null;
    if (fileChange === 'new') return 'new';
    if (!before) return null; // the old version couldn't be read (too big): no telling
    const old = before.get(s.qualified);
    if (!old) return 'new';
    return old.fingerprint === s.fingerprint ? null : 'changed';
  };

  for (const f of files) {
    const described = descriptions.get(f.path) ?? null;
    const ex = f.extraction;
    const ch = compare?.changes?.get(f.path) ?? null;
    const fileChange = !compare || !ch ? null : ch.status === 'added' ? 'new' : 'changed';
    const baseDescribed = ch ? (ch.status === 'added' ? null : baseDescs.get(ch.oldPath ?? f.path) ?? null) : baseDescs.get(f.path) ?? null;
    const fileNode = add({
      id: f.path,
      kind: 'file',
      name: path.posix.basename(f.path),
      path: f.path,
      line: null,
      end: null,
      parent: parentOf.get(f.path),
      language: f.language,
      role: fileRole(f.path),
      read: !!ex,
      symbolCount: ex ? ex.symbols.length : 0,
      description: described?.description ?? ex?.docstring ?? null,
      descriptionSource: described?.description ? 'claude' : ex?.docstring ? 'docstring' : null,
      docstring: ex?.docstring ?? null,
      responsibilities: null,
      notes: null,
      // A file's own description has no fingerprint: it counts as up to date while the file is there.
      status: described?.description ? 'fresh' : 'undescribed',
      descriptionError: described?.error ?? null,
      uses: [],
      usedBy: [],
    });
    // Whether its classes' and functions' own links (calls) are worked out; if not, they borrow the file's.
    if (ex) fileNode.callLinks = !!ex.calls;
    if (compare) {
      fileNode.change = fileChange;
      if (ch?.oldPath) fileNode.oldPath = ch.oldPath;
      if (fileChange) changes.files[fileChange]++;
      if (ch?.lines) {
        fileNode.added = ch.lines.added;
        fileNode.removed = ch.lines.removed;
        changes.lines.added += ch.lines.added;
        changes.lines.removed += ch.lines.removed;
      }
      if (markDescription(fileNode, { description: described?.description }, { description: baseDescribed?.description })) changes.descriptions++;
    }
    if (!ex) {
      omitted.files++;
      continue;
    }
    const symByName = new Map(ex.symbols.map((s) => [s.qualified, s]));
    const before = ch?.before ? new Map(ch.before.symbols.map((s) => [s.qualified, s])) : null;
    // Classes and functions that were in the old version of the file but aren't any more.
    const gone = before ? ch.before.symbols.filter((s) => !symByName.has(s.qualified)) : [];
    const changedLines = ch?.lines ? linesPerSymbol(ch.lines, ex.symbols, ch.before?.symbols ?? []) : null;
    if (compare) {
      let inside = 0;
      for (const s of ex.symbols) {
        const c = symbolChange(s, before, fileChange);
        if (c) changes.symbols[c]++;
        if (c) inside++;
        if (c) changedIds.add(`${f.path}#${s.qualified}`);
        if (descChanged(described?.symbols?.[s.qualified], baseDescribed?.symbols?.[s.qualified])) {
          changes.descriptions++;
          inside++;
        }
      }
      changes.symbols.removed += gone.length;
      fileNode.changedInside = inside + gone.length > 0;
    }
    // How many of this file's descriptions may be out of date (sent even when its classes and functions aren't).
    fileNode.staleCount = 0;
    fileNode.constants = [];
    const constByName = new Map((ex.constants ?? []).map((c) => [c.qualified, c]));
    for (const [name, e] of Object.entries(described?.symbols ?? {})) {
      counts.described++;
      const constant = symByName.has(name) ? null : constByName.get(name);
      const st = entryStatus(e, symByName.get(name) ?? constant);
      counts[st]++;
      if (st === 'stale') fileNode.staleCount++;
      if (st === 'gone') leftovers.push({ path: f.path, symbol: name, description: e.description });
      if (constant) {
        fileNode.constants.push({ name, line: constant.line, end: constant.end, description: e.description ?? null, notes: e.notes ?? null, status: st });
      }
    }
    fileNode.constants.sort((a, b) => a.line - b.line);
    counts.symbols += ex.symbols.length;
    if (!inScope(f.path)) {
      omitted.symbols += ex.symbols.length;
      continue;
    }
    for (const s of ex.symbols) {
      if (symbolBudget <= 0) {
        omitted.symbols++;
        continue;
      }
      symbolBudget--;
      const e = described?.symbols?.[s.qualified] ?? null;
      const text = e?.description ?? null;
      const node = add({
        id: `${f.path}#${s.qualified}`,
        kind: s.kind,
        name: s.name,
        qualified: s.qualified,
        path: f.path,
        line: s.line,
        end: s.end,
        parent: s.parent && symByName.has(s.parent) ? `${f.path}#${s.parent}` : fileNode.id,
        description: text ?? s.docstring,
        descriptionSource: text ? 'claude' : s.docstring ? 'docstring' : null,
        docstring: s.docstring,
        responsibilities: e?.responsibilities ?? null,
        notes: e?.notes ?? null,
        status: e ? entryStatus(e, s) : 'undescribed',
        fingerprint: s.fingerprint,
        uses: [],
        usedBy: [],
      });
      if (compare) {
        node.change = symbolChange(s, before, fileChange);
        if (node.change && changedLines) node.linesChanged = changedLines.get(s.qualified) ?? 0;
        markDescription(node, e, baseDescribed?.symbols?.[s.qualified]);
      }
    }
    for (const s of gone) {
      if (symbolBudget <= 0) {
        omitted.symbols++;
        continue;
      }
      symbolBudget--;
      add(ghostSymbol(f.path, s, symByName.has(s.parent) || gone.some((g) => g.qualified === s.parent) ? s.parent : null, baseDescribed));
    }
  }

  // Comparing: files that are gone, as ghosts with their old classes and functions.
  for (const f of ghosts) {
    const baseDescribed = baseDescs.get(f.path) ?? null;
    const syms = f.extraction?.symbols ?? [];
    changes.files.removed++;
    changes.symbols.removed += syms.length;
    add({
      id: f.path, kind: 'file', name: path.posix.basename(f.path), path: f.path, line: null, end: null,
      parent: parentOf.get(f.path), language: f.language, role: fileRole(f.path), read: !!f.extraction, symbolCount: syms.length,
      description: baseDescribed?.description ?? f.extraction?.docstring ?? null,
      descriptionSource: baseDescribed?.description ? 'claude' : f.extraction?.docstring ? 'docstring' : null,
      docstring: f.extraction?.docstring ?? null, responsibilities: null, notes: null, status: null, descriptionError: null,
      uses: [], usedBy: [], change: 'removed', descriptionChanged: false, previousDescription: null,
      added: f.lines?.added ?? 0, removed: f.lines?.removed ?? 0,
    });
    if (f.lines) changes.lines.removed += f.lines.removed;
    if (!inScope(f.path)) {
      omitted.symbols += syms.length;
      continue;
    }
    const names = new Set(syms.map((s) => s.qualified));
    for (const s of syms) {
      if (symbolBudget <= 0) {
        omitted.symbols++;
        continue;
      }
      symbolBudget--;
      add(ghostSymbol(f.path, s, names.has(s.parent) ? s.parent : null, baseDescribed));
    }
  }

  // Descriptions of files that aren't in the code any more.
  const present = new Set(files.map((f) => f.path));
  for (const [p, d] of descriptions) {
    if (present.has(p)) continue;
    if (d.description) leftovers.push({ path: p, symbol: null, description: d.description });
    for (const [name, e] of Object.entries(d.symbols)) {
      counts.described++;
      counts.gone++;
      leftovers.push({ path: p, symbol: name, description: e.description });
    }
  }

  // Which files use which (imports), and between subsystems.
  const pathSet = allPaths instanceof Set ? allPaths : new Set(allPaths ?? files.map((f) => f.path));
  const link = (a, b) => {
    if (!a || !b || a === b) return;
    if (!a.uses.includes(b.id)) a.uses.push(b.id);
    if (!b.usedBy.includes(a.id)) b.usedBy.push(a.id);
  };
  for (const f of files) {
    for (const spec of f.extraction?.imports ?? []) {
      const target = resolveImport(spec, f.path, pathSet, f.language);
      if (!target || target === f.path || !byId.has(target)) continue;
      link(byId.get(f.path), byId.get(target));
      link(byId.get(parentOf.get(f.path)), byId.get(parentOf.get(target)));
    }
  }

  // Which classes and functions call or create which (whole project, also to and from ones not sent).
  const links = calls ?? callLinks(files, pathSet);
  for (const n of nodes) {
    if (n.kind !== 'class' && n.kind !== 'function' && n.kind !== 'method') continue;
    if (n.change === 'removed') continue;
    const u = links.uses.get(n.id);
    const b = links.usedBy.get(n.id);
    if (u) n.uses = [...u];
    if (b) n.usedBy = [...b];
  }

  if (compare) markAffected({ nodes, byId, changedIds, links, counts: changes.affected });

  return {
    system: system ? { summary: system.summary, subsystems: system.subsystems, workflows: system.workflows, error: system.error } : null,
    nodes,
    leftovers,
    counts,
    omitted,
    ...(changes ? { changes } : {}),
  };
}

/**
 * Comparing: mark what may be affected by the change (see buildModel): unchanged callers of new or changed classes
 * and functions, and unchanged files that import a new or changed file or hold such a caller. `counts` gets how
 * many of each there are, including classes and functions that weren't sent.
 */
function markAffected({ nodes, byId, changedIds, links, counts }) {
  const hits = new Map(); // id -> ids of the changed parts it uses
  const hit = (id, by) => {
    if (!hits.has(id)) hits.set(id, []);
    const list = hits.get(id);
    if (!list.includes(by)) list.push(by);
  };
  for (const id of changedIds) {
    for (const caller of links.usedBy.get(id) ?? []) {
      if (changedIds.has(caller)) continue;
      hit(caller, id);
    }
  }
  const unchangedFile = (p) => {
    const f = byId.get(p);
    return f && f.kind === 'file' && !f.change;
  };
  for (const id of [...hits.keys()]) {
    const file = id.slice(0, id.indexOf('#'));
    if (unchangedFile(file)) for (const by of hits.get(id)) hit(file, by);
  }
  for (const f of nodes) {
    if (f.kind !== 'file' || (f.change !== 'new' && f.change !== 'changed')) continue;
    for (const user of f.usedBy) if (unchangedFile(user)) hit(user, f.id);
  }
  for (const [id, by] of hits) {
    if (id.includes('#')) counts.symbols++;
    else counts.files++;
    const n = byId.get(id);
    if (!n) continue;
    n.affected = true;
    n.affectedBy = by.slice(0, MAX_AFFECTED_BY);
  }
}

/**
 * The files that differ between two commits (`git diff --name-status -z --find-renames` output):
 * [{ status: added|modified|renamed|removed, path, oldPath }].
 */
export function parseNameStatus(text) {
  const parts = String(text ?? '').split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i];
    if (!code) continue;
    const letter = code[0];
    if (letter === 'R' || letter === 'C') {
      const oldPath = parts[++i];
      const p = parts[++i];
      out.push(letter === 'R' ? { status: 'renamed', path: p, oldPath } : { status: 'added', path: p, oldPath: null });
    } else {
      const p = parts[++i];
      out.push({ status: letter === 'A' ? 'added' : letter === 'D' ? 'removed' : 'modified', path: p, oldPath: null });
    }
  }
  return out;
}

/**
 * Code Space's model for the commits of one project. What was read from each file is kept by its git blob id, so
 * looking at another commit only reads the files that differ.
 */
export class CodeSpace {
  constructor(repo, { maxCached = 20000 } = {}) {
    this.repo = repo;
    this.extractions = new Map(); // blob id -> extractFile() result
    this.parsed = new Map(); // blob id -> parsed descriptions
    this.models = new Map(); // `${sha}|${only}` -> model
    this.calls = new Map(); // sha -> callLinks() of the whole commit
    this.maxCached = maxCached;
  }

  async resolve(ref) {
    if (!ref || String(ref).startsWith('-')) throw new Error('Which branch or commit?');
    const { code, stdout } = await this.repo.run(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], { allowFail: true });
    if (code !== 0) throw new Error(`There is no branch or commit called '${ref}'`);
    return stdout.trim();
  }

  /** extractFile() for many blobs ({ blob, language, jsx }), reading only the ones not seen before. */
  async extract(entries) {
    const key = (e) => (e.jsx === false ? `${e.blob}:ts` : e.blob);
    const missing = entries.filter((e) => !this.extractions.has(key(e)));
    const texts = await readBlobs(this.repo.path, [...new Set(missing.map((e) => e.blob))]);
    for (const e of missing) this.extractions.set(key(e), extractFile(texts.get(e.blob) ?? '', e.language, { jsx: e.jsx !== false }));
    trim(this.extractions, this.maxCached);
    return entries.map((e) => this.extractions.get(key(e)));
  }

  async parse(entries, parser) {
    const missing = entries.filter((e) => !this.parsed.has(e.blob));
    const texts = await readBlobs(this.repo.path, [...new Set(missing.map((e) => e.blob))]);
    for (const e of missing) this.parsed.set(e.blob, parser(texts.get(e.blob) ?? ''));
    trim(this.parsed, this.maxCached);
    return entries.map((e) => this.parsed.get(e.blob));
  }

  /**
   * The model at `ref` (a branch or commit): { ref, sha, hasFolder, system, nodes, leftovers, counts, omitted,
   * errors: [{ path, error }] }. `only`: paths/folders whose classes and functions to include (see buildModel).
   */
  async model(ref, { only = null, maxSymbols = MAX_SYMBOL_NODES, base = null, baseLabel = null } = {}) {
    const sha = await this.resolve(ref);
    const baseSha = base ? await this.resolve(base) : null;
    const key = `${sha}|${only?.join(',') ?? ''}|${maxSymbols}|${baseSha ?? ''}`;
    if (this.models.has(key)) return { ref, ...this.models.get(key), ...(baseSha ? { compare: { ...this.models.get(key).compare, base: baseLabel ?? base } } : {}) };
    const tree = await listTree(this.repo, sha);
    const allPaths = new Set(tree.map((t) => t.path));
    const code = tree.filter((t) => t.type === 'blob' && !t.path.startsWith(`${FOLDER}/`) && languageOf(t.path));
    const readable = code.filter((t) => t.size <= MAX_FILE_BYTES).slice(0, MAX_TREE_FILES);
    const readSet = new Set(readable);
    const extractions = await this.extract(readable.map((t) => ({ blob: t.blob, language: languageOf(t.path), jsx: jsxIn(t.path) })));
    const exOf = new Map(readable.map((t, i) => [t, extractions[i]]));
    const files = code.map((t) => ({ path: t.path, language: languageOf(t.path), extraction: readSet.has(t) ? exOf.get(t) : null }));

    const descFiles = tree.filter((t) => t.type === 'blob' && sourcePathOf(t.path));
    const parsedDescs = await this.parse(descFiles, parseDescriptions);
    const sourceOf = matchDescriptions(descFiles.map((t) => t.path), allPaths);
    const descriptions = new Map(descFiles.map((t, i) => [sourceOf.get(t.path), parsedDescs[i]]));
    const errors = descFiles.map((t, i) => (parsedDescs[i].error ? { path: t.path, error: parsedDescs[i].error } : null)).filter(Boolean);

    const sysEntry = tree.find((t) => t.path === SYSTEM_FILE && t.type === 'blob');
    const system = sysEntry ? (await this.parse([sysEntry], parseSystem))[0] : null;
    if (system?.error) errors.push({ path: SYSTEM_FILE, error: system.error });

    const compare = baseSha ? await this.comparison(sha, baseSha) : null;
    // The calls between classes and functions only depend on the commit, not on which of them are sent.
    if (!this.calls.has(sha)) {
      this.calls.set(sha, callLinks(files, allPaths));
      trim(this.calls, 8);
    }
    const calls = this.calls.get(sha);

    const model = {
      sha,
      hasFolder: tree.some((t) => isMapPath(t.path)),
      ...buildModel({ files, descriptions, system, allPaths, only, maxSymbols, compare, calls }),
      errors,
    };
    if (compare) {
      model.compare = {
        base: baseLabel ?? base, baseSha, mergeBase: compare.mergeBase, ...model.changes,
        workflows: workflowChanges({ system: system?.error ? null : system, baseSystem: compare.baseSystem, nodes: model.nodes }),
      };
      delete model.changes;
    }
    this.models.set(key, model);
    trim(this.models, 8);
    return { ref, ...model };
  }

  /** Whether `ref` has a `.branch-space/` folder (a map Claude can start from). */
  async hasMap(ref) {
    const sha = await this.resolve(ref);
    const { code, stdout } = await this.repo.run(['ls-tree', '--name-only', sha, `${FOLDER}/`], { allowFail: true });
    return code === 0 && stdout.split('\n').some((p) => p && isMapPath(p));
  }

  /**
   * The map digest for a task starting from `ref`, about `focus` (see mapDigest), or null when `ref` has no map.
   * Only the focus file's classes and functions are read into the model (`only`; the folder itself never has any).
   */
  async digest(ref, focus = null) {
    if (!(await this.hasMap(ref))) return null;
    const file = focus && focus.kind !== 'subsystem' ? focus.path ?? focus.id.split('#')[0] : null;
    const model = await this.model(ref, { only: [file ?? FOLDER] });
    return mapDigest(model, { focus });
  }

  /**
   * What changed from where commit `sha` and `baseSha` part ways (their merge base) to `sha`, for buildModel's
   * `compare`: { mergeBase, changes, removed, baseDescriptions, others, baseSystem }. Changed and removed files also
   * have `lines` (which lines changed, from parseDiff), `others` lists the changed files that aren't code, and
   * `baseSystem` is parseSystem() of system.yaml where it started (or null).
   */
  async comparison(sha, baseSha) {
    const mb = await this.repo.run(['merge-base', baseSha, sha], { allowFail: true });
    if (mb.code !== 0) throw new Error('These two have no history in common, so there is nothing to compare');
    const mergeBase = mb.stdout.trim();
    const { stdout } = await this.repo.run(['diff', '--name-status', '-z', '--no-ext-diff', '--find-renames', mergeBase, sha]);
    const diff = parseNameStatus(stdout).filter((d) => !d.path.startsWith(`${FOLDER}/`) && languageOf(d.path));
    const baseTree = await listTree(this.repo, mergeBase);
    const baseByPath = new Map(baseTree.filter((t) => t.type === 'blob').map((t) => [t.path, t]));
    // The old versions of the files that changed or went away (only the readable ones).
    const oldOf = (d) => baseByPath.get(d.status === 'renamed' ? d.oldPath : d.path);
    const olds = diff.map((d) => (d.status === 'added' ? null : oldOf(d))).filter((t) => t && t.size <= MAX_FILE_BYTES).slice(0, MAX_TREE_FILES);
    const oldExtractions = await this.extract(olds.map((t) => ({ blob: t.blob, language: languageOf(t.path), jsx: jsxIn(t.path) })));
    const exOf = new Map(olds.map((t, i) => [t.path, oldExtractions[i]]));
    const changes = new Map();
    const removed = [];
    for (const d of diff) {
      const oldPath = d.status === 'renamed' ? d.oldPath : d.path;
      if (d.status === 'removed') removed.push({ path: d.path, language: languageOf(d.path), extraction: exOf.get(d.path) ?? null });
      else changes.set(d.path, { status: d.status, oldPath: d.status === 'renamed' ? d.oldPath : null, before: d.status === 'added' ? null : exOf.get(oldPath) ?? null });
    }
    // Which lines changed in each file (for how much each class and function changed), and the files that aren't
    // code (docs, styles, settings), which the rest of the comparison leaves out.
    const { stdout: lineDiff } = await this.repo.run(['diff', '--no-color', '--no-ext-diff', '-U0', '--find-renames', mergeBase, sha], { allowFail: true });
    const others = [];
    const removedAt = new Map(removed.map((r) => [r.path, r]));
    for (const f of parseDiff(lineDiff)) {
      if (f.path.startsWith(`${FOLDER}/`)) continue;
      const lines = { added: f.added, removed: f.removed, newLines: f.newLines, oldLines: f.oldLines };
      if (changes.has(f.path)) changes.get(f.path).lines = lines;
      else if (removedAt.has(f.path)) removedAt.get(f.path).lines = lines;
      else if (!languageOf(f.path)) {
        if (others.length < MAX_OTHER_FILES) others.push({ path: f.path, oldPath: f.oldPath, status: f.status, role: fileRole(f.path), binary: f.binary, added: f.added, removed: f.removed });
      }
    }
    const descFiles = baseTree.filter((t) => t.type === 'blob' && sourcePathOf(t.path));
    const parsed = await this.parse(descFiles, parseDescriptions);
    const sourceOf = matchDescriptions(descFiles.map((t) => t.path), baseByPath.keys());
    const baseDescriptions = new Map(descFiles.map((t, i) => [sourceOf.get(t.path), parsed[i]]));
    // The workflows where it started, to say which were added, taken out or changed (server/workflowChanges.js).
    const baseSys = baseTree.find((t) => t.path === SYSTEM_FILE && t.type === 'blob');
    const baseSystem = baseSys ? (await this.parse([baseSys], parseSystem))[0] : null;
    return { mergeBase, changes, removed, baseDescriptions, others, baseSystem: baseSystem?.error ? null : baseSystem };
  }

  /**
   * One symbol's source at `ref` (or the whole file without `symbol`): { path, symbol, kind, line, end, language,
   * text, truncated }.
   */
  async source(ref, file, symbol = null) {
    if (!file) throw new Error('Which file?');
    const sha = await this.resolve(ref);
    const r = await this.repo.run(['cat-file', '-s', `${sha}:${file}`], { allowFail: true });
    if (r.code !== 0) throw new Error(`There is no file called ${file} there`);
    if (Number(r.stdout) > MAX_FILE_BYTES) throw new Error(`${file} is too big to show`);
    const { stdout: text } = await this.repo.run(['show', `${sha}:${file}`]);
    const language = languageOf(file);
    const lines = text.split('\n');
    if (!symbol) {
      const truncated = lines.length > 4000;
      return { path: file, symbol: null, kind: 'file', line: 1, end: Math.min(lines.length, 4000), language, text: lines.slice(0, 4000).join('\n'), truncated };
    }
    const def = findDefinitions(text, language).find((d) => d.qualified === symbol);
    if (!def) throw new Error(`There is no ${symbol} in ${file} there`);
    return { path: file, symbol, kind: def.kind, line: def.line, end: def.end, language, text: lines.slice(def.line - 1, def.end).join('\n'), truncated: false };
  }
}

function trim(map, max) {
  while (map.size > max) map.delete(map.keys().next().value);
}

// ---- stamping after a job, and `branch-space map confirm` -------------------------------------------------

/** Read a file in a working folder, or null when it isn't there. */
const readIn = (cwd, file) => {
  try {
    return fs.readFileSync(path.join(cwd, file), 'utf8');
  } catch {
    return null;
  }
};

/**
 * After a Claude job in the working folder `cwd`: put a fresh fingerprint on every description whose text changed
 * since commit `from` (new entries too), and commit that as a small follow-up commit. Also adds the folder's
 * README.md if it is missing. Descriptions whose code is gone are left alone (they show as leftovers).
 * Resolves with { stamped: n, files: [descriptions files changed], committed }.
 */
export async function stampFingerprints({ cwd, from }) {
  if (!hasMapFolder(cwd)) return { stamped: 0, files: [], committed: false };
  const { stdout } = await git(['diff', '--name-only', '--no-renames', '-z', from, 'HEAD', '--', CODE_DIR], { cwd, allowFail: true });
  const changedFiles = stdout.split('\0').filter((p) => sourcePathOf(p));
  const sourceOf = matchDescriptions(changedFiles, await filesIn(cwd));
  let stamped = 0;
  const written = [];
  const renamed = [];
  for (let descPath of changedFiles) {
    let now = readIn(cwd, descPath);
    if (now == null) continue; // removed
    const src = sourceOf.get(descPath);
    // Written without the source file's extension (code/src/app.yaml for src/app.py): give it its proper name.
    const proper = descriptionPath(src);
    let oldPath = descPath;
    if (proper !== descPath && readIn(cwd, proper) == null) {
      fs.mkdirSync(path.dirname(path.join(cwd, proper)), { recursive: true });
      fs.renameSync(path.join(cwd, descPath), path.join(cwd, proper));
      renamed.push(descPath);
      written.push(proper);
      descPath = proper;
    } else if (proper !== descPath) continue; // a properly named one is there too: leave this one alone
    const before = await git(['show', `${from}:${oldPath}`], { cwd, allowFail: true });
    const oldParsed = before.code === 0 ? parseDescriptions(before.stdout) : { symbols: {} };
    const newParsed = parseDescriptions(now);
    if (newParsed.error) continue;
    const lang = languageOf(src);
    const text = readIn(cwd, src);
    if (text == null || !lang) continue;
    const symbols = describable(extractFile(text, lang));
    const stamps = {};
    for (const [name, e] of Object.entries(newParsed.symbols)) {
      const sym = symbols.get(name);
      if (!sym) continue;
      if (entryText(e) === entryText(oldParsed.symbols?.[name]) && oldParsed.symbols?.[name]) continue;
      if (e.fingerprint !== sym.fingerprint) stamps[name] = sym.fingerprint;
    }
    if (!Object.keys(stamps).length) continue;
    const out = stampText(now, stamps);
    if (out === now) continue;
    fs.writeFileSync(path.join(cwd, descPath), out);
    stamped += Object.keys(stamps).length;
    if (!written.includes(descPath)) written.push(descPath);
  }
  if (readIn(cwd, README_FILE) == null) {
    fs.writeFileSync(path.join(cwd, README_FILE), README_TEXT);
    written.push(README_FILE);
  }
  if (!written.length) return { stamped, files: [], renamed, committed: false };
  const all = [...written, ...renamed];
  await git(['add', '-A', '--', ...all], { cwd });
  const r = await git(['commit', '--no-verify', '-q', '-m', STAMP_MESSAGE, '--', ...all], { cwd, allowFail: true });
  return { stamped, files: written, renamed, committed: r.code === 0 };
}

/** The descriptions files in the working folder `root` (paths from the project's top, like `.branch-space/code/a.js.yaml`). */
function descriptionFilesIn(root) {
  const walk = (dir) => {
    let list = [];
    try {
      list = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return list.flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.yaml') ? [path.join(dir, d.name)] : []));
  };
  return walk(path.join(root, CODE_DIR)).map((abs) => path.relative(root, abs).split(path.sep).join('/'));
}

/** Every file in the working folder `cwd` that git knows of or would add (tracked, and new ones not ignored). */
async function filesIn(cwd) {
  const { stdout } = await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd, allowFail: true });
  return new Set(stdout.split('\0').filter(Boolean));
}

/** The top of the git project that `cwd` is in. */
async function projectRoot(cwd) {
  const { code, stdout } = await git(['rev-parse', '--show-toplevel'], { cwd, allowFail: true });
  if (code !== 0) throw new Error('This is not inside a git project');
  return stdout.trim();
}

/** `some/file.py#Class.method` (relative to `cwd`) -> { file (from the project's top), symbol }. */
function parseTarget(target, cwd, root) {
  const hash = target.indexOf('#');
  const fileArg = hash >= 0 ? target.slice(0, hash) : target;
  const symbol = hash >= 0 ? target.slice(hash + 1) || null : null;
  const abs = path.resolve(cwd, fileArg);
  const file = path.relative(root, abs).split(path.sep).join('/');
  if (!fileArg || file.startsWith('..')) throw new Error(`${target}: name a file in this project, like src/app.py#App.run`);
  return { file, symbol };
}

/**
 * `branch-space map confirm <path>#<symbol>…`: say that descriptions are still right for the code as it is now
 * (in the working folder), by giving them a fresh fingerprint. A path without `#symbol` confirms every
 * description of that file whose code is still there. Resolves with [{ file, symbol, fingerprint }].
 */
export async function confirmDescriptions(targets, { cwd = process.cwd() } = {}) {
  const root = await projectRoot(cwd);
  const byFile = new Map();
  for (const t of targets) {
    const { file, symbol } = parseTarget(t, cwd, root);
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(symbol);
  }
  const done = [];
  for (const [file, wanted] of byFile) {
    let descPath = descriptionPath(file);
    if (readIn(root, descPath) == null) {
      // Written without the file's extension (code/src/app.yaml for src/app.py): that one, if it is this file's.
      const short = `${CODE_DIR}/${withoutExtension(file)}.yaml`;
      if (readIn(root, short) != null && matchDescriptions([short], await filesIn(root)).get(short) === file) descPath = short;
    }
    const yamlText = readIn(root, descPath);
    if (yamlText == null) throw new Error(`${file} has no descriptions yet (${descPath}). Write them first.`);
    const parsed = parseDescriptions(yamlText);
    if (parsed.error) throw new Error(`${descPath}: ${parsed.error}`);
    const text = readIn(root, file);
    if (text == null) throw new Error(`There is no file ${file}`);
    const lang = languageOf(file);
    if (!lang) throw new Error(`Branch Space can't read the classes, functions and constants of ${file}`);
    const symbols = describable(extractFile(text, lang));
    const names = wanted.includes(null) ? Object.keys(parsed.symbols).filter((n) => symbols.has(n)) : wanted;
    const stamps = {};
    for (const name of names) {
      if (!parsed.symbols[name]) throw new Error(`${descPath} has no entry for ${name}. Add a description first.`);
      const sym = symbols.get(name);
      if (!sym) throw new Error(`${file} has no ${name} (${GONE_HINT}): remove its entry instead.`);
      stamps[name] = sym.fingerprint;
      done.push({ file, symbol: name, fingerprint: sym.fingerprint });
    }
    const out = stampText(yamlText, stamps);
    if (out !== yamlText) fs.writeFileSync(path.join(root, descPath), out);
  }
  return done;
}

/**
 * `branch-space map status [path…]`: how the descriptions in the working folder compare with the code: one line
 * per description that is out of date or whose code is gone. Resolves with [{ file, symbol, status }].
 */
export async function describeStatus(paths = [], { cwd = process.cwd() } = {}) {
  const root = await projectRoot(cwd);
  const out = [];
  const wanted = paths.map((p) => parseTarget(p, cwd, root).file);
  const descPaths = descriptionFilesIn(root);
  const sourceOf = matchDescriptions(descPaths, await filesIn(root));
  for (const descPath of descPaths) {
    const file = sourceOf.get(descPath);
    if (!file) continue;
    if (wanted.length && !wanted.some((w) => file === w || file.startsWith(`${w}/`))) continue;
    const parsed = parseDescriptions(readIn(root, descPath));
    if (parsed.error) {
      out.push({ file, symbol: null, status: 'error', error: parsed.error });
      continue;
    }
    const text = readIn(root, file);
    const lang = languageOf(file);
    const ex = text != null && lang ? extractFile(text, lang) : { symbols: [] };
    if (text == null) out.push({ file, symbol: null, status: 'gone' });
    else if (!lang) {
      for (const name of Object.keys(parsed.symbols)) out.push({ file, symbol: name, status: 'error', error: `Branch Space can't read the code of ${file}, so it can't check this description` });
      continue;
    }
    for (const e of fileStatus(ex, parsed).entries) if (e.status !== 'fresh') out.push({ file, symbol: e.symbol, status: e.status });
  }
  return out;
}

// ---- the check at the end of a job ------------------------------------------------------------------------

/** At most this many entries are listed in the message Claude is resumed with (the rest are counted). */
export const MAX_NUDGE_ENTRIES = 40;

/**
 * At the end of a Claude job in the working folder `cwd` (started at commit `from`): the descriptions that the job's
 * own changes left out of date, or whose code it removed, so Claude can be asked once to fix them (see
 * Jobs.codeSpaceCheck). Only files the job changed (committed or not) are looked at, and of those only entries
 * whose code the job touched (or that it wrote itself, with a name that matches nothing): one already out of date
 * before the job, in code it didn't touch, is not its business. Entries whose text the job changed are left to the
 * fingerprint stamping after the job. Resolves with [] when the folder has no Code Space map, else with
 * [{ file, symbol, status: 'stale'|'gone' }] (symbol null: the whole file is gone).
 */
export async function staleAfterJob({ cwd, from }) {
  if (!cwd || !from || !hasMapFolder(cwd)) return [];
  const [diff, untracked] = await Promise.all([
    git(['diff', '--name-only', '--no-renames', '-z', from, '--'], { cwd, allowFail: true }),
    git(['ls-files', '-z', '--others', '--exclude-standard'], { cwd, allowFail: true }),
  ]);
  if (diff.code !== 0) return [];
  const changed = new Set([...diff.stdout.split('\0'), ...untracked.stdout.split('\0')].filter(Boolean));
  if (!changed.size) return [];
  const descPaths = descriptionFilesIn(cwd);
  const sourceOf = matchDescriptions(descPaths, await filesIn(cwd));
  const atStart = async (file) => {
    const r = await git(['show', `${from}:${file}`], { cwd, allowFail: true });
    return r.code === 0 ? r.stdout : null;
  };
  const out = [];
  for (const descPath of descPaths) {
    const file = sourceOf.get(descPath);
    // (A file the job changed, or whose descriptions it changed: a new entry there may name nothing.)
    if (!file || !(changed.has(file) || changed.has(descPath))) continue;
    const parsed = parseDescriptions(readIn(cwd, descPath));
    if (parsed.error || !Object.keys(parsed.symbols).length) continue;
    const before = await atStart(descPath);
    const oldParsed = before != null ? parseDescriptions(before) : { symbols: {} };
    const lang = languageOf(file);
    if (!lang) continue;
    const text = readIn(cwd, file);
    const oldText = await atStart(file);
    if (text == null) {
      // The job removed the file (it was there when it started) and left its descriptions.
      if (oldText != null) out.push({ file, symbol: null, status: 'gone' });
      continue;
    }
    const now = describable(extractFile(text, lang));
    const then = oldText != null ? describable(extractFile(oldText, lang)) : new Map();
    for (const [name, e] of Object.entries(parsed.symbols)) {
      const old = oldParsed.symbols?.[name];
      const rewritten = !old || entryText(e) !== entryText(old);
      const sym = now.get(name);
      if (!sym) {
        // Gone: the job removed or renamed its code, or wrote an entry whose name matches nothing.
        if (then.has(name) || rewritten) out.push({ file, symbol: name, status: 'gone' });
        continue;
      }
      if (e.fingerprint === sym.fingerprint || rewritten) continue; // fresh, or stamped after the job
      const was = then.get(name);
      if (!was || was.fingerprint !== sym.fingerprint) out.push({ file, symbol: name, status: 'stale' });
    }
  }
  return out;
}

/**
 * What a job's conversation is resumed with when its changes left descriptions out of date or pointing at removed
 * code (`entries` from staleAfterJob): the list, and what to do with each, then commit. The job's earlier final
 * message stays its summary, so Claude only needs to say briefly what it did.
 */
export function staleNudgeMessage(entries, { max = MAX_NUDGE_ENTRIES } = {}) {
  const line = (e) => {
    const what = e.symbol ? `${e.file}#${e.symbol}` : e.file;
    return `- ${what}: ${e.status === 'gone' ? 'no longer in the code' : 'may be out of date'}`;
  };
  const shown = entries.slice(0, max).map(line);
  if (entries.length > max) shown.push(`- … and ${entries.length - max} more (\`branch-space map status\` lists them all)`);
  return [
    `Branch Space checked the Code Space descriptions (\`${CODE_DIR}/\`) of the files you changed. Your changes left these`,
    'out of date, or pointing at code that is gone:',
    '',
    ...shown,
    '',
    'For each one:',
    '- may be out of date: if the description no longer fits the code, reword it; if it is still right, run',
    '  `branch-space map confirm <path>#<name>` (several at once are fine).',
    '- no longer in the code: remove the entry (or the whole descriptions file when the file is gone); if the code was',
    '  renamed or moved, describe it under its new name or file.',
    'Then commit. Do nothing else: your earlier final message stays the summary of this task, so end with one short',
    'sentence saying what you did here, without RUN-AFTER, QUESTION, UNFINISHED, SKIPPED or SUGGESTED-TASK lines.',
  ].join('\n');
}

// ---- Claude's part ----------------------------------------------------------------------------------------

// Settings → Project → Code Space: whether jobs keep the descriptions up to date ("upkeep", on by default). Kept per
// project in code-space.json in the project's own storage (never in the repo); off, jobs get no Code Space section in
// their setup (codeSpacePrompt) and no check at their end (Jobs.codeSpaceCheck). Nothing in .branch-space/ is touched.
export const CODE_SPACE_SETTINGS_FILE = 'code-space.json';

/** Whether jobs in the project whose storage is `dataDir` keep the Code Space descriptions up to date (default true). */
export function readCodeSpaceUpkeep(dataDir) {
  if (!dataDir) return true;
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, CODE_SPACE_SETTINGS_FILE), 'utf8'))?.upkeep !== false;
  } catch {
    return true;
  }
}

/** Save the project's upkeep setting; back at the default (on), the file goes. Returns the setting. */
export function saveCodeSpaceUpkeep(dataDir, on) {
  const file = path.join(dataDir, CODE_SPACE_SETTINGS_FILE);
  if (on !== false) fs.rmSync(file, { force: true });
  else {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ upkeep: false }, null, 2));
  }
  return on !== false;
}

/**
 * The lines added to a job's system prompt when its project has a `.branch-space/` folder (else []). `upkeep`: the
 * project's setting (readCodeSpaceUpkeep); off, nothing is added even with the folder there.
 */
export function codeSpacePrompt(worktree, { upkeep = true } = {}) {
  if (!upkeep || !worktree || !hasMapFolder(worktree)) return [];
  return [
    '',
    `This project describes its code in the \`${FOLDER}/\` folder (Code Space):`,
    `- Before exploring the code, read \`${SYSTEM_FILE}\` and the descriptions of the files the task is likely to touch`,
    `  (\`${CODE_DIR}/<path>.yaml\` for the file <path>, its extension kept: \`${CODE_DIR}/src/app.py.yaml\` for \`src/app.py\`);`,
    '  use them to decide where to work.',
    '- When you add, change or remove a public or important class, function or exported constant, add, update or remove its entry in',
    `  \`${CODE_DIR}/<path>.yaml\` (keys are the names in the code; methods are \`Class.method\`). Remove entries whose code is gone.`,
    '  If a description is still right after your change, confirm it with `branch-space map confirm <path>#<name>`.',
    '  `branch-space map status` lists descriptions that may be out of date.',
    `- New subsystem, or a file that belongs elsewhere? Update \`${SYSTEM_FILE}\`.`,
    '- Keep descriptions to one to three plain sentences about purpose (optionally `responsibilities` and `notes`).',
    '  Never write signatures, types, imports or fingerprints: Branch Space reads those from the code itself.',
  ];
}

// ---- working from the map (stage 4) -------------------------------------------------------------------------

export const MAX_DIGEST_CHARS = 8000;
const DIGEST_SUBSYSTEMS = 30;
const DIGEST_NEIGHBOURS = 12;
const DIGEST_SYMBOLS = 25;

/**
 * What a task is about when it was started from Code Space ("New task here"): the node's { id, kind, name, path }
 * as sent by the browser, cleaned up (null when there is nothing usable).
 */
export function cleanFocus(focus) {
  if (!focus || typeof focus !== 'object') return null;
  const str = (v, n = 400) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  const kind = ['subsystem', 'file', 'class', 'function', 'method'].includes(focus.kind) ? focus.kind : null;
  const id = str(focus.id);
  if (!kind || !id) return null;
  return { id, kind, name: str(focus.name, 200) ?? id, path: str(focus.path) };
}

const FOCUS_KIND = { subsystem: 'part of the project', file: 'file', class: 'class', function: 'function', method: 'method' };

/** "the function `step` in `src/sim.py`": how the system prompt names a task's starting point. */
export function focusLabel(focus) {
  if (!focus) return '';
  if (focus.kind === 'subsystem') return `the ${FOCUS_KIND.subsystem} “${focus.name}”`;
  if (focus.kind === 'file') return `the file \`${focus.path ?? focus.id}\``;
  const name = focus.id.includes('#') ? focus.id.slice(focus.id.indexOf('#') + 1) : focus.name;
  return `the ${FOCUS_KIND[focus.kind]} \`${name}\` in \`${focus.path ?? focus.id.split('#')[0]}\``;
}

/** One line for a described node in the digest: "- name: description (may be out of date)". */
function digestLine(label, node) {
  const text = node?.description ? `: ${node.description.replace(/\s+/g, ' ').trim()}` : '';
  return `- ${label}${text}${node?.status === 'stale' && node.descriptionSource === 'claude' ? ' (may be out of date)' : ''}`;
}

/**
 * The map digest added to a task's prompt (see docs/code-space.md, "Starting from the map"): the project's summary,
 * its parts, and, for a task started from a component (`focus`), that component's description and its direct
 * neighbours' (what its file uses and what uses it). `model` is a CodeSpace model that includes the focus file's
 * classes and functions. Returns null when the project has no `.branch-space/` folder (no map to start from).
 */
export function mapDigest(model, { focus = null, maxChars = MAX_DIGEST_CHARS } = {}) {
  if (!model?.hasFolder) return null;
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const out = [
    `A summary of this project from its Code Space descriptions (\`${FOLDER}/\`), so you needn't explore it from scratch.`,
    'It is a starting point, not the whole story: open whatever files you need.',
  ];
  if (model.system?.summary) out.push('', `What the project is: ${model.system.summary.replace(/\s+/g, ' ').trim()}`);

  const groups = model.nodes.filter((n) => n.kind === 'subsystem');
  const fileCount = new Map();
  for (const n of model.nodes) if (n.kind === 'file' && n.change !== 'removed') fileCount.set(n.parent, (fileCount.get(n.parent) ?? 0) + 1);
  const globsOf = new Map((model.system?.subsystems ?? []).map((s) => [`subsystem:${s.id}`, s.files]));
  if (groups.length) {
    out.push('', 'Its parts:');
    for (const g of groups.slice(0, DIGEST_SUBSYSTEMS)) {
      const where = globsOf.get(g.id)?.length ? globsOf.get(g.id).join(', ') : g.path ? `${g.path}/` : 'top-level files';
      const n = fileCount.get(g.id) ?? 0;
      out.push(digestLine(`${g.name} (${where}; ${n} ${n === 1 ? 'file' : 'files'})`, g.descriptionSource === 'code' ? null : g));
    }
    if (groups.length > DIGEST_SUBSYSTEMS) out.push(`- … and ${groups.length - DIGEST_SUBSYSTEMS} more`);
  }

  if (focus) {
    const node = byId.get(focus.id);
    out.push('', `This task was started from ${focusLabel(focus)}.`);
    if (!node) {
      out.push('(It is not in the code this task starts from, so look for it by name.)');
    } else if (node.kind === 'subsystem') {
      if (node.description && node.descriptionSource !== 'code') out.push(`What it is for: ${node.description}`);
      const files = model.nodes.filter((n) => n.kind === 'file' && n.parent === node.id);
      out.push('Its files:');
      for (const f of files.slice(0, DIGEST_SYMBOLS)) out.push(digestLine(`\`${f.path}\``, f));
      if (files.length > DIGEST_SYMBOLS) out.push(`- … and ${files.length - DIGEST_SYMBOLS} more`);
    } else {
      const file = node.kind === 'file' ? node : byId.get(node.path);
      if (node !== file) {
        if (node.description) out.push(`What it is for: ${node.description}${node.status === 'stale' && node.descriptionSource === 'claude' ? ' (may be out of date)' : ''}`);
        if (node.responsibilities?.length) out.push(`What it does: ${node.responsibilities.join('; ')}`);
        if (node.notes) out.push(`Good to know: ${node.notes}`);
        const methods = model.nodes.filter((n) => n.parent === node.id && n.kind === 'method');
        if (methods.length) {
          out.push('Its methods:');
          for (const m of methods.slice(0, DIGEST_SYMBOLS)) out.push(digestLine(m.name, m));
        }
      }
      if (file) {
        out.push(node === file ? `What it is for: ${file.description ?? '(not described)'}` : `Its file \`${file.path}\`: ${file.description ?? '(not described)'}`);
        if (node === file) {
          const symbols = model.nodes.filter((n) => n.path === file.path && n.kind !== 'file' && n.kind !== 'method' && n.change !== 'removed');
          if (symbols.length) {
            out.push('Its classes and functions:');
            for (const s of symbols.slice(0, DIGEST_SYMBOLS)) out.push(digestLine(s.qualified ?? s.name, s));
            if (symbols.length > DIGEST_SYMBOLS) out.push(`- … and ${symbols.length - DIGEST_SYMBOLS} more`);
          }
        }
        const neighbours = (title, ids) => {
          if (!ids?.length) return;
          out.push(title);
          for (const id of ids.slice(0, DIGEST_NEIGHBOURS)) out.push(digestLine(`\`${id}\``, byId.get(id)));
          if (ids.length > DIGEST_NEIGHBOURS) out.push(`- … and ${ids.length - DIGEST_NEIGHBOURS} more`);
        };
        if (node !== file) {
          neighbours('What it calls or creates:', node.uses);
          neighbours('What calls or creates it:', node.usedBy);
        }
        neighbours(node === file ? 'Files it uses:' : 'Files its file uses:', file.uses);
        neighbours(node === file ? 'Files that use it:' : 'Files that use its file:', file.usedBy);
      }
    }
  }
  let text = out.join('\n');
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 2).replace(/\n[^\n]*$/, '')}\n…`;
  return text;
}

/**
 * What a job's system prompt says about where the task started and what the map shows (the digest), or [] when it
 * has neither.
 */
export function startingPointPrompt({ focus = null, digest = null } = {}) {
  if (digest) return ['', '---- The map ----', digest, '---- end of the map ----'];
  if (focus) return ['', `This task was started from ${focusLabel(focus)}.`];
  return [];
}

/**
 * The task "Describe this project" starts on `code-space/describe` (see docs/code-space.md). `parts`: the folders or
 * parts of the project to describe (all when empty); `others`: the rest, which only go into system.yaml's list.
 * `existing`: the project already has a `.branch-space/` folder (describe what isn't yet, keep what is there).
 * `missing`: for parts that are already partly described, part name -> the paths of its code files that have no
 * description yet; Claude describes only those files in that part. `stale`: part name -> the paths of code files
 * with descriptions that may be out of date; Claude checks each and rewrites or confirms it.
 */
export function describePrompt({ parts = [], others = [], existing = false, missing = {}, stale = {} } = {}) {
  const lines = [
    'Describe this project for Code Space: write short descriptions of what its code is for, in the `.branch-space/` folder.',
    'Branch Space reads everything else (files, classes, functions, signatures, imports) from the code itself, so write only purpose.',
    '',
    existing
      ? `1. \`${SYSTEM_FILE}\` is already there: keep it, and add to it what is missing (the parts below, the project's summary if it has none).`
      : `1. First write \`${SYSTEM_FILE}\` and commit it:`,
    '   ```yaml',
    '   summary: >',
    '     One or two plain sentences: what the project is and does.',
    '   subsystems:',
    '     - id: simulation             # short, lower case',
    '       name: Simulation           # plain words',
    '       description: Builds the rider-and-bike model and runs it.',
    '       files: [src/sim/**, src/model/**]   # globs; a file belongs to the first subsystem that matches',
    '   ```',
    '   Aim for 3 to 12 subsystems that a newcomer would recognise; every code file should match one.',
    `2. Then, one subsystem at a time, describe its important code in \`${CODE_DIR}/<path>.yaml\`, and commit after each subsystem.`,
    '   One descriptions file per source file, named after the source file\'s full path with its extension kept and `.yaml`',
    `   added: \`src/sim/manager.py\` is described in \`${CODE_DIR}/src/sim/manager.py.yaml\` (not \`manager.yaml\`).`,
    '   ```yaml',
    '   description: Coordinates setting up and running simulations.   # the file as a whole',
    '   symbols:',
    '     SimulationManager:                    # the name in the code; methods are Class.method',
    '       description: Owns one simulation from setup to teardown.',
    '       responsibilities: [Set up the environment, Step the simulation]   # optional, for things that do several jobs',
    '       notes: Not thread-safe; one manager per process.                  # optional: assumptions, gotchas',
    '   ```',
    '   - Describe what matters: the files, the public and important classes and functions. Leave out small helpers.',
    '   - Where a good docstring or comment already says what something is for, leave it out: Code Space shows those.',
    '   - One to three plain sentences about purpose each, not a retelling of the code. Never write signatures, types,',
    '     imports or fingerprints (Branch Space adds the fingerprints itself after you finish).',
  ];
  const hasStale = Object.values(stale ?? {}).some((files) => files?.length);
  if (existing) {
    lines.push(`   - Leave the descriptions that are already there as they are, unless one is plainly wrong${hasStale ? ' or out of date (see below)' : ''}.`);
  }
  if (parts.length) {
    lines.push(
      '',
      `Only describe the code of these parts of the project: ${parts.join(', ')}.`,
      others.length ? `The rest (${others.join(', ')}) still belongs in system.yaml's subsystems, but write no descriptions for its files.` : '',
    );
  }
  const partly = Object.entries(missing ?? {}).filter(([, files]) => files?.length);
  if (partly.length) {
    lines.push(
      '',
      partly.length === 1
        ? 'This part is already partly described. In it, describe only the files listed, which have no description yet:'
        : 'These parts are already partly described. In them, describe only the files listed, which have no description yet:',
    );
    for (const [part, files] of partly) lines.push(`- ${part}: ${files.map((f) => `\`${f}\``).join(', ')}`);
    lines.push(
      'Leave the description files that are already there as they are (do not rewrite, reorder or remove them), and add',
      'nothing to files not listed. If a listed file is a small helper not worth describing, it is fine to leave it out.',
    );
  }
  const outdated = Object.entries(stale ?? {}).filter(([, files]) => files?.length);
  if (outdated.length) {
    lines.push(
      '',
      'Some descriptions may be out of date: the code has changed since they were written. Check them in these files:',
    );
    for (const [part, files] of outdated) lines.push(`- ${part}: ${files.map((f) => `\`${f}\``).join(', ')}`);
    lines.push(
      'Run `branch-space map status <path>` for each to see which descriptions they are. For each one, read the code it',
      'describes now:',
      '- If the description is still right, confirm it: `branch-space map confirm <path>#<name>`.',
      '- If it is no longer right, rewrite it (only that entry; Branch Space stamps rewritten ones after you finish).',
      'Commit after each part. When you are done, `branch-space map status` should list none of these as out of date.',
    );
    const onlyStale = outdated.map(([part]) => part).filter((part) => !partly.some(([p]) => p === part));
    if (existing && onlyStale.length) {
      lines.push(`In ${onlyStale.join(', ')}, every file is described already: write no new descriptions there, only check these.`);
    }
  }
  lines.push(
    '',
    'Before you finish, run `branch-space map status`: a description it calls "no longer in the code" is in a wrongly',
    'named file or under a name the code doesn\'t have, so fix it.',
    '',
    'Change no code: only files in `.branch-space/`.',
  );
  return lines.filter((l, i, all) => l !== '' || all[i - 1] !== '').join('\n');
}

/**
 * A folder with a `branch-space` command in it, for putting first on a job's PATH, so `branch-space map confirm`
 * runs this copy of Branch Space. Returns the folder.
 */
export function commandFolder(dataDir, binScript) {
  const dir = path.join(dataDir, 'bin');
  fs.mkdirSync(dir, { recursive: true });
  const sh = `#!/bin/sh\nexec "${process.execPath}" "${binScript}" "$@"\n`;
  const shFile = path.join(dir, 'branch-space');
  if (readIn(dir, 'branch-space') !== sh) fs.writeFileSync(shFile, sh, { mode: 0o755 });
  if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'branch-space.cmd'), `@"${process.execPath}" "${binScript}" %*\r\n`);
  return dir;
}

// ---- the `branch-space map` command -----------------------------------------------------------------------

/** What can be described, said where a description's name matches nothing in its file. */
const GONE_HINT = 'only classes, functions, methods and exported constants can be described';

export const MAP_HELP = `branch-space map: keep the Code Space descriptions in .branch-space/ in step with the code.

  branch-space map confirm <path>#<name>…   The descriptions are still right for the code as it is now:
                                           give them a fresh fingerprint. <name> is a class, function or
                                           exported constant, methods as Class.method. A <path> alone
                                           confirms all of that file.
  branch-space map status [<path>…]         List descriptions that may be out of date, or whose code is gone.
`;

/** Run `branch-space map …` with `args`; resolves with the exit code. */
export async function runMapCommand(args, { cwd = process.cwd(), out = console.log, err = console.error } = {}) {
  const [cmd, ...rest] = args;
  try {
    if (cmd === 'confirm') {
      if (!rest.length) {
        err('Which descriptions? For example: branch-space map confirm src/app.py#App.run');
        return 2;
      }
      for (const d of await confirmDescriptions(rest, { cwd })) out(`Confirmed ${d.file}#${d.symbol}`);
      return 0;
    }
    if (cmd === 'status') {
      const list = await describeStatus(rest, { cwd });
      if (!list.length) out('All descriptions match the code.');
      for (const s of list) {
        const what = s.symbol ? `${s.file}#${s.symbol}` : s.file;
        const gone = s.symbol ? `no longer in the code (${GONE_HINT})` : 'no longer in the code';
        out(`${what}: ${s.status === 'stale' ? 'may be out of date' : s.status === 'gone' ? gone : s.error}`);
      }
      return 0;
    }
    (cmd && cmd !== 'help' && cmd !== '--help' && cmd !== '-h' ? err : out)(MAP_HELP);
    return cmd && cmd !== 'help' && cmd !== '--help' && cmd !== '-h' ? 2 : 0;
  } catch (e) {
    err(`branch-space map: ${e.message}`);
    return 1;
  }
}
