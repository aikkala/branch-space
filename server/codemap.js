import path from 'node:path';

/**
 * A "code map" of a change: which files, classes, functions and methods it touches, and how the touched files
 * depend on each other (who imports whom). Worked out from git alone (no Claude), so it is quick and always the
 * same for the same change. Used for a branch (side panel) and for a PR (the review view).
 *
 * Finding classes and functions uses simple patterns per language rather than a real parser, so it is a good
 * overview but can miss unusual code. Lines changed outside any class or function count as "other changes".
 */

export const MAX_FILES = 80; // files looked at in detail (the rest are only counted)
const MAX_FILE_BYTES = 400_000;
const MAX_SYMBOLS_PER_FILE = 40;

// ---- languages --------------------------------------------------------------------------------------------

const JS_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'with', 'else', 'do', 'try', 'new', 'typeof', 'await', 'super']);

/**
 * Patterns that find definitions, per language. Each rule: [regex, kind, nameGroup]. `method` rules only count
 * inside a class. Rules are tried in order; the first match on a line wins.
 */
const RULES = {
  js: [
    [/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class', 1],
    [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/, 'function', 1],
    [/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>|\(\s*$)/, 'arrow', 1],
    [/^\s*(?:export\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)/, 'class', 1],
    [/^\s+(?:static\s+)?(#?[A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, 'method', 1],
    [/^\s+(?:(?:public|private|protected|static|readonly|override|async|get|set)\s+)*\*?\s*(#?[A-Za-z_$][\w$]*)\s*\([^)]*\)?\s*(?::[^={]*)?\{?\s*$/, 'method', 1],
  ],
  py: [
    [/^\s*class\s+([A-Za-z_]\w*)/, 'class', 1],
    [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, 'function', 1],
  ],
  go: [
    [/^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/, 'class', 1],
    [/^func\s+\(\s*\w*\s*\*?\s*([A-Za-z_]\w*)\s*\)\s*([A-Za-z_]\w*)\s*\(/, 'gomethod', 2],
    [/^func\s+([A-Za-z_]\w*)\s*[([]/, 'function', 1],
  ],
  rb: [
    [/^\s*(?:class|module)\s+([A-Z][\w:]*)/, 'class', 1],
    [/^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/, 'function', 1],
  ],
  java: [
    [/^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|data|open|partial)\s+)*(?:class|interface|enum|record|struct|object)\s+([A-Za-z_]\w*)/, 'class', 1],
    [/^\s*(?:(?:public|private|protected|internal|static|final|abstract|override|synchronized|async|virtual|open|suspend)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*\(/, 'function', 1],
    [/^\s*(?:(?:public|private|protected|internal|static|final|abstract|override|synchronized|async|virtual)\s+)+[\w<>[\],.?\s]+?\s+([A-Za-z_]\w*)\s*\([^;]*$/, 'function', 1],
  ],
  rs: [
    [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|impl(?:<[^>]*>)?)\s+(?:[\w<>]+\s+for\s+)?([A-Za-z_]\w*)/, 'class', 1],
    [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/, 'function', 1],
  ],
  php: [
    [/^\s*(?:(?:abstract|final)\s+)?(?:class|interface|trait)\s+([A-Za-z_]\w*)/, 'class', 1],
    [/^\s*(?:(?:public|private|protected|static|abstract|final)\s+)*function\s+([A-Za-z_]\w*)/, 'function', 1],
  ],
  swift: [
    [/^\s*(?:(?:public|private|internal|open|final|fileprivate)\s+)*(?:class|struct|enum|protocol|extension|actor)\s+([A-Za-z_]\w*)/, 'class', 1],
    [/^\s*(?:(?:public|private|internal|open|final|static|override|fileprivate|mutating)\s+)*func\s+([A-Za-z_]\w*)/, 'function', 1],
  ],
};

const EXT_LANG = {
  '.js': 'js', '.jsx': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'js', '.tsx': 'js', '.mts': 'js', '.cts': 'js', '.vue': 'js', '.svelte': 'js',
  '.py': 'py', '.go': 'go', '.rb': 'rb', '.rs': 'rs', '.php': 'php', '.swift': 'swift',
  '.java': 'java', '.kt': 'java', '.kts': 'java', '.cs': 'java', '.scala': 'java',
};

/** The language key for a file path (see RULES), or null when it isn't code we can read. */
export function languageOf(file) {
  return EXT_LANG[path.extname(String(file)).toLowerCase()] ?? null;
}

/** What kind of file it is, in plain words, for files that aren't code (docs, settings, styles, tests…). */
export function fileRole(file) {
  const f = String(file).toLowerCase();
  const base = path.basename(f);
  if (/(^|[/.])(test|tests|spec|__tests__)([/.]|$)|_test\.|\.test\.|\.spec\./.test(f)) return 'test';
  if (/\.(md|mdx|rst|txt|adoc)$/.test(f) || base === 'license') return 'docs';
  if (/\.(css|scss|sass|less|styl)$/.test(f)) return 'style';
  if (/\.(json|ya?ml|toml|ini|cfg|conf|lock|env)$/.test(f) || /^(\.|dockerfile|makefile|package\.json)/.test(base)) return 'settings';
  if (/\.(png|jpe?g|gif|svg|ico|webp|woff2?|ttf|mp3|mp4|pdf)$/.test(f)) return 'asset';
  if (/\.(sh|bash|zsh|ps1|bat)$/.test(f)) return 'script';
  if (/\.html?$/.test(f)) return 'page';
  return languageOf(f) ? 'code' : 'other';
}

// ---- finding definitions ----------------------------------------------------------------------------------

const indentOf = (line) => {
  const m = /^[ \t]*/.exec(line)[0];
  return m.replace(/\t/g, '    ').length;
};
const CLOSER = /^\s*[)}\]]/;
const CONTINUATION = /^\s*([)}\].,?:|&+]|=>|\/\/|#|\*|\/\*|else\b|elif\b|except\b|finally\b|catch\b|rescue\b|ensure\b|end\b)/;

/**
 * Classes, functions and methods in `text`, each { name, kind, line, end, parent, qualified } (lines count from 1).
 * A definition ends just before the next line indented as little as it is (closing brackets and `end` stay with
 * it). `parent` is the enclosing definition's qualified name; methods are functions inside a class.
 */
export function findDefinitions(text, lang) {
  const rules = RULES[lang];
  if (!rules) return [];
  const lines = String(text).split('\n');
  const defs = [];
  const open = []; // stack of definitions whose end isn't known yet
  const close = (upTo) => {
    while (open.length) {
      const top = open[open.length - 1];
      if (top.end != null) break;
      top.end = upTo;
      open.pop();
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const ind = indentOf(line);
    // Lines indented no deeper than an open definition end it (unless they only close it: `}`, `)`, `end`).
    while (open.length && ind <= open[open.length - 1].indent) {
      const top = open[open.length - 1];
      if (ind === top.indent && CONTINUATION.test(line) && !top.closed) {
        if (CLOSER.test(line) || /^\s*end\b/.test(line)) top.closed = true; // its last line
        break;
      }
      top.end = i; // the line before this one (1-based i)
      open.pop();
    }
    let match = null;
    for (const [re, kind, group] of rules) {
      const m = re.exec(line);
      if (!m) continue;
      const name = m[group];
      if (kind === 'method') {
        const inClass = open.length && open[open.length - 1].kind === 'class' && ind > open[open.length - 1].indent;
        if (!inClass || JS_KEYWORDS.has(name)) continue;
      }
      if (lang === 'js' && JS_KEYWORDS.has(name)) continue;
      // `const helper = () => …` inside a function is a small detail of that function, not a part of its own.
      if (kind === 'arrow' && open.some((d) => d.kind !== 'class')) continue;
      match = { name, kind, receiver: kind === 'gomethod' ? m[1] : null };
      break;
    }
    if (!match) continue;
    const parentDef = open[open.length - 1] ?? null;
    let kind = match.kind;
    let parent = parentDef?.qualified ?? null;
    if (kind === 'arrow') kind = 'function';
    if (kind === 'gomethod') {
      kind = 'method';
      parent = match.receiver;
    } else if (kind === 'function' && parentDef?.kind === 'class') kind = 'method';
    const def = {
      name: match.name,
      kind,
      line: i + 1,
      end: null,
      parent,
      qualified: parent ? `${parent}.${match.name}` : match.name,
      indent: ind,
    };
    defs.push(def);
    open.push(def);
  }
  close(lines.length);
  // (` * …` and ` */` lines of a /** … */ block sit one space in.)
  const outerComment = (line, indent) => /^\s*(\/\/|#|\/\*)/.test(line) ? indentOf(line) <= indent : /^\s*\*/.test(line) && indentOf(line) <= indent + 1;
  for (const d of defs) {
    if (d.end == null || d.end < d.line) d.end = d.line;
    // Blank lines after it aren't part of it, nor a comment no deeper than its first line (the next one's comment).
    while (d.end > d.line && (!lines[d.end - 1].trim() || outerComment(lines[d.end - 1], d.indent))) d.end--;
    delete d.indent;
    delete d.closed;
  }
  return defs;
}

/** The innermost definition that contains `line`, or null. `defs` from findDefinitions(). */
export function definitionAt(defs, line) {
  let best = null;
  for (const d of defs) {
    if (d.line <= line && line <= d.end && (!best || d.line >= best.line)) best = d;
  }
  return best;
}

// ---- reading a diff ---------------------------------------------------------------------------------------

/** Unquote a path git wrote in "quotes" (names with unusual characters). */
const unquote = (p) => (p.startsWith('"') ? JSON.parse(p) : p);

/**
 * Files in a `git diff -U0` (with --find-renames): [{ path, oldPath, status, binary, added, removed,
 * newLines: [line numbers added/changed in the new version], oldLines: [line numbers removed from the old one] }].
 * status: 'added' | 'removed' | 'changed' | 'renamed'.
 */
export function parseDiff(text) {
  const files = [];
  let f = null;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('diff --git ')) {
      f = { path: null, oldPath: null, status: 'changed', binary: false, added: 0, removed: 0, newLines: [], oldLines: [], inHunks: false };
      const m = /^diff --git (?:"?a\/)(.+?)"? (?:"?b\/)(.+?)"?$/.exec(line);
      if (m) {
        f.oldPath = m[1];
        f.path = m[2];
      }
      files.push(f);
      continue;
    }
    if (!f) continue;
    // Inside the changes, only "@@" lines matter (a removed line "-- x" would otherwise look like a header).
    if (f.inHunks && !line.startsWith('@@')) continue;
    if (line.startsWith('new file mode')) f.status = 'added';
    else if (line.startsWith('deleted file mode')) f.status = 'removed';
    else if (line.startsWith('rename from ')) {
      f.oldPath = unquote(line.slice(12));
      f.status = 'renamed';
    } else if (line.startsWith('rename to ')) f.path = unquote(line.slice(10));
    else if (line.startsWith('Binary files ')) f.binary = true;
    else if (line.startsWith('--- ')) {
      const p = line.slice(4);
      if (p !== '/dev/null') f.oldPath = unquote(p).replace(/^a\//, '');
    } else if (line.startsWith('+++ ')) {
      const p = line.slice(4);
      if (p !== '/dev/null') f.path = unquote(p).replace(/^b\//, '');
    } else if (line.startsWith('@@')) {
      f.inHunks = true;
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) continue;
      const [oldStart, oldCount, newStart, newCount] = [+m[1], m[2] == null ? 1 : +m[2], +m[3], m[4] == null ? 1 : +m[4]];
      for (let i = 0; i < oldCount; i++) f.oldLines.push(oldStart + i);
      for (let i = 0; i < newCount; i++) f.newLines.push(newStart + i);
      f.added += newCount;
      f.removed += oldCount;
    }
  }
  for (const file of files) {
    delete file.inHunks;
    if (file.status === 'added') file.oldPath = null;
    if (file.status === 'removed') file.path = file.oldPath;
    if (file.status === 'changed' && file.oldPath === file.path) file.oldPath = null;
  }
  return files.filter((file) => file.path);
}

/**
 * The classes, functions and methods one file's change touches: [{ name, qualified, kind, parent, status,
 * added, removed }] (status 'added' | 'removed' | 'changed'), plus `other`: lines changed outside any of them.
 */
export function touchedSymbols({ newLines = [], oldLines = [] }, newDefs, oldDefs, { newText = null, oldText = null } = {}) {
  // Blank lines and lone brackets say nothing about what changed; don't let them mark a class as changed.
  const trivial = (text) => {
    if (text == null) return () => false;
    const lines = String(text).split('\n');
    return (n) => /^[\s{}()[\];,]*$/.test(lines[n - 1] ?? '');
  };
  const skipNew = trivial(newText);
  const skipOld = trivial(oldText);
  const byKey = new Map();
  const key = (d) => `${d.kind === 'class' ? 'class' : 'fn'}:${d.qualified}`;
  const newKeys = new Set(newDefs.map(key));
  const oldKeys = new Set(oldDefs.map(key));
  let other = 0;
  const note = (def, side) => {
    if (!def) {
      other++;
      return;
    }
    const k = key(def);
    let s = byKey.get(k);
    if (!s) {
      const status = side === 'new' ? (oldKeys.has(k) ? 'changed' : 'added') : (newKeys.has(k) ? 'changed' : 'removed');
      s = { name: def.name, qualified: def.qualified, kind: def.kind, parent: def.parent, status, added: 0, removed: 0, line: def.line };
      byKey.set(k, s);
    }
    if (side === 'new') s.added++;
    else s.removed++;
  };
  for (const n of newLines) if (!skipNew(n)) note(definitionAt(newDefs, n), 'new');
  for (const n of oldLines) if (!skipOld(n)) note(definitionAt(oldDefs, n), 'old');
  // A class counts as touched only through its own lines; when only its methods changed, show the methods.
  const symbols = [...byKey.values()].sort((a, b) => a.line - b.line);
  for (const s of symbols) delete s.line;
  return { symbols, other };
}

// ---- imports between files --------------------------------------------------------------------------------

/** The modules a line of code imports (raw specifiers, e.g. './repo.js', '..models', 'react'). */
export function importsInLine(line, lang) {
  const out = [];
  if (lang === 'js') {
    for (const re of [/\bfrom\s+['"]([^'"]+)['"]/g, /\bimport\s+['"]([^'"]+)['"]/g, /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g, /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g]) {
      for (let m; (m = re.exec(line)); ) out.push(m[1]);
    }
  } else if (lang === 'py') {
    let m = /^\s*from\s+(\.*[\w.]*)\s+import\s+(.+)/.exec(line);
    if (m) {
      // `from . import a, b` imports modules a and b; `from .x import y` imports module .x
      if (/^\.+$/.test(m[1])) for (const n of m[2].split(',')) out.push(m[1] + n.trim().split(/\s+/)[0]);
      else out.push(m[1]);
    } else if ((m = /^\s*import\s+([\w.,\s]+)/.exec(line))) {
      for (const n of m[1].split(',')) out.push(n.trim().split(/\s+/)[0]);
    }
  } else if (lang === 'go') {
    const m = /^\s*(?:import\s+)?(?:\w+\s+)?"([^"]+)"/.exec(line);
    if (m) out.push(m[1]);
  } else if (lang === 'rb') {
    const m = /^\s*require(?:_relative)?\s+['"]([^'"]+)['"]/.exec(line);
    if (m) out.push(line.includes('require_relative') ? `./${m[1]}` : m[1]);
  } else if (lang === 'rs') {
    const m = /^\s*(?:pub\s+)?(?:use|mod)\s+(?:crate::)?([\w:]+)/.exec(line);
    if (m) out.push(`rs:${m[1]}`);
  }
  return out.filter(Boolean);
}

const JS_EXTS = ['', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '/index.js', '/index.jsx', '/index.ts', '/index.tsx'];

/**
 * The project file a specifier in `from` points at, or null (a package from outside the project, or not found).
 * `files` is a Set of every file path in the project.
 */
export function resolveImport(spec, from, files, lang = languageOf(from)) {
  const dir = path.posix.dirname(from);
  const tryAll = (base, exts) => {
    for (const e of exts) {
      const p = path.posix.normalize(base + e);
      if (files.has(p)) return p;
    }
    return null;
  };
  if (lang === 'js' || lang === 'rb') {
    if (!spec.startsWith('.') && !spec.startsWith('/')) return null;
    const base = spec.startsWith('/') ? spec.slice(1) : path.posix.join(dir, spec);
    return tryAll(base, lang === 'rb' ? ['', '.rb'] : JS_EXTS);
  }
  if (lang === 'py') {
    const dots = /^\.*/.exec(spec)[0].length;
    const rest = spec.slice(dots).replace(/\./g, '/');
    if (dots) {
      let base = dir;
      for (let i = 1; i < dots; i++) base = path.posix.dirname(base);
      return tryAll(rest ? path.posix.join(base, rest) : base, ['.py', '/__init__.py']);
    }
    // Absolute import: try from the project root and from the file's own folder's ancestors.
    for (let base = dir; ; base = path.posix.dirname(base)) {
      const hit = tryAll(base === '.' ? rest : path.posix.join(base, rest), ['.py', '/__init__.py']);
      if (hit) return hit;
      if (base === '.' || base === '/' || base === '') break;
    }
    return null;
  }
  if (lang === 'go') {
    // "module/path/pkg": a folder; point at any .go file in a folder whose path ends like the import.
    const tail = spec.split('/').slice(-2).join('/');
    for (const f of files) if (f.endsWith('.go') && path.posix.dirname(f).endsWith(tail)) return f;
    return null;
  }
  if (lang === 'rs' && spec.startsWith('rs:')) {
    const parts = spec.slice(3).split('::');
    for (let n = parts.length; n > 0; n--) {
      const p = parts.slice(0, n).join('/');
      for (const base of [path.posix.join(dir, p), path.posix.join('src', p)]) {
        const hit = tryAll(base, ['.rs', '/mod.rs']);
        if (hit) return hit;
      }
    }
  }
  return null;
}

/** Files whose import lines can be found with one `git grep` (per language), and the pattern for it. */
const IMPORT_GREP = '(^|[^A-Za-z_])(import|from|require|require_relative|use|mod)([^A-Za-z_]|$)';
const CODE_GLOBS = Object.keys(EXT_LANG).map((e) => `*${e}`);

// ---- putting it together ----------------------------------------------------------------------------------

/** A file's text at commit `sha` ('' when it isn't there or is too big to look at). */
async function fileAt(repo, sha, file) {
  if (!file) return '';
  const r = await repo.run(['cat-file', '-s', `${sha}:${file}`], { allowFail: true });
  if (r.code !== 0 || Number(r.stdout) > MAX_FILE_BYTES) return '';
  const { code, stdout } = await repo.run(['show', `${sha}:${file}`], { allowFail: true });
  return code === 0 ? stdout : '';
}

const folderOf = (p) => {
  const d = path.posix.dirname(p);
  return d === '.' ? '' : d;
};

/**
 * The code map of the change from `base` to `head` (any refs/shas `repo` knows). Compares `head` with where it
 * split off from `base` (like a PR does), so changes made on `base` meanwhile aren't counted.
 *
 * Resolves to { base, head, mergeBase, files: [{ path, oldPath, folder, status, role, language, added, removed,
 * symbols, other, imports: [touched files it uses], usedBy: [touched files using it], usedByOthers: n,
 * usedByOtherFiles: [up to 6 untouched files using it] }], totals: { files, added, removed, symbols }, skipped }.
 */
export async function codeMap(repo, base, head, { maxFiles = MAX_FILES } = {}) {
  const [headSha, mergeBase] = await Promise.all([
    repo.resolve(head),
    repo.run(['merge-base', base, head], { allowFail: true }).then((r) => (r.code === 0 ? r.stdout.trim() : null)),
  ]);
  if (!mergeBase) throw new Error(`'${head}' and '${base}' have no history in common, so there is nothing to compare`);
  const { stdout: diffText } = await repo.run(['diff', '--no-color', '--no-ext-diff', '-U0', '--find-renames', mergeBase, headSha]);
  const all = parseDiff(diffText);
  // Biggest changes first when there are too many to look at in detail.
  const ranked = [...all].sort((a, b) => b.added + b.removed - (a.added + a.removed));
  const detailed = new Set(ranked.slice(0, maxFiles));

  const show = (sha, file) => fileAt(repo, sha, file);

  const files = await Promise.all(all.filter((f) => detailed.has(f)).map(async (f) => {
    const language = f.binary ? null : languageOf(f.path);
    let symbols = [];
    let other = 0;
    if (language) {
      const [newText, oldText] = await Promise.all([
        f.status === 'removed' ? '' : show(headSha, f.path),
        f.status === 'added' ? '' : show(mergeBase, f.oldPath ?? f.path),
      ]);
      ({ symbols, other } = touchedSymbols(f, findDefinitions(newText, language), findDefinitions(oldText, language), { newText, oldText }));
      if (symbols.length > MAX_SYMBOLS_PER_FILE) {
        const extra = symbols.length - MAX_SYMBOLS_PER_FILE;
        symbols = symbols.slice(0, MAX_SYMBOLS_PER_FILE);
        symbols.more = extra;
      }
    }
    return {
      path: f.path,
      oldPath: f.oldPath,
      folder: folderOf(f.path),
      status: f.status,
      role: fileRole(f.path),
      language,
      binary: f.binary,
      added: f.added,
      removed: f.removed,
      symbols,
      moreSymbols: symbols.more ?? 0,
      other: other > 0,
      imports: [],
      usedBy: [],
      usedByOthers: 0,
      usedByOtherFiles: [],
    };
  }));
  files.sort((a, b) => a.folder.localeCompare(b.folder) || a.path.localeCompare(b.path));

  await addDependencies(repo, headSha, files).catch(() => {});

  return {
    base,
    head,
    headSha,
    mergeBase,
    files,
    totals: {
      files: all.length,
      added: all.reduce((n, f) => n + f.added, 0),
      removed: all.reduce((n, f) => n + f.removed, 0),
      symbols: files.reduce((n, f) => n + f.symbols.length, 0),
    },
    skipped: all.length - files.length,
  };
}

/** Fill in each touched file's imports / usedBy (among touched files) and how many other files use it. */
async function addDependencies(repo, sha, files) {
  const { stdout: listing } = await repo.run(['ls-tree', '-r', '--name-only', '-z', sha]);
  const allFiles = new Set(listing.split('\0').filter(Boolean));
  const { stdout: grep } = await repo.run(['grep', '-I', '-n', '-E', IMPORT_GREP, sha, '--', ...CODE_GLOBS], { allowFail: true });
  const touched = new Map(files.filter((f) => f.status !== 'removed').map((f) => [f.path, f]));
  const prefix = `${sha}:`;
  const users = new Map(); // touched path -> Set of files importing it
  for (const row of grep.split('\n')) {
    if (!row.startsWith(prefix)) continue;
    const rest = row.slice(prefix.length);
    const m = /^(.*?):(\d+):(.*)$/.exec(rest);
    if (!m) continue;
    const [, from, , code] = m;
    const lang = languageOf(from);
    for (const spec of importsInLine(code, lang)) {
      const target = resolveImport(spec, from, allFiles, lang);
      if (!target || target === from || !touched.has(target)) continue;
      if (!users.has(target)) users.set(target, new Set());
      users.get(target).add(from);
    }
  }
  for (const [target, set] of users) {
    const t = touched.get(target);
    for (const from of set) {
      if (touched.has(from)) {
        const f = touched.get(from);
        if (!f.imports.includes(target)) f.imports.push(target);
        if (!t.usedBy.includes(from)) t.usedBy.push(from);
      } else {
        t.usedByOthers++;
        if (t.usedByOtherFiles.length < 6) t.usedByOtherFiles.push(from);
      }
    }
  }
}

// ---- the changes in one file (the diff window) ------------------------------------------------------------

export const MAX_DIFF_LINES = 4000;

/**
 * The changed parts ("hunks") of one file's `git diff`: { binary, hunks: [{ oldStart, newStart, context, lines:
 * [{ t: 'add' | 'del' | 'same', text, old, new }] }] } — `old`/`new` are line numbers in each version (null on
 * the side the line isn't in); `context` is what git says the hunk is inside of (often a function's first line).
 */
export function parseHunks(text) {
  const hunks = [];
  let binary = false;
  let h = null;
  let oldNo = 0;
  let newNo = 0;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('diff --git ')) h = null; // the next file's header (a move git didn't pair up)
    if (!h) {
      if (line.startsWith('Binary files ')) binary = true;
      if (!line.startsWith('@@')) continue;
    }
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
      if (!m) continue;
      oldNo = +m[1];
      newNo = +m[2];
      h = { oldStart: oldNo, newStart: newNo, context: m[3].trim(), lines: [] };
      hunks.push(h);
      continue;
    }
    const sign = line[0];
    const body = line.slice(1);
    if (sign === '+') h.lines.push({ t: 'add', text: body, old: null, new: newNo++ });
    else if (sign === '-') h.lines.push({ t: 'del', text: body, old: oldNo++, new: null });
    else if (sign === ' ') h.lines.push({ t: 'same', text: body, old: oldNo++, new: newNo++ });
    // "\ No newline at end of file" and the empty last line say nothing useful here.
  }
  return { binary, hunks };
}

/**
 * The changes to one file from commit `from` to `to`, for showing them: { path, oldPath, binary, hunks, truncated,
 * symbol }. With `symbol` (a class/function's qualified name, `kind` 'class' or anything else for a function),
 * only the hunks that change it are kept, and each line says whether it is part of it (`inside`); `symbol` in
 * the result is then { qualified, kind, found, newLines: [first, last] | null, oldLines: [first, last] | null }.
 */
export async function fileDiff(repo, from, to, { path: file, oldPath = null, symbol = null, kind = null, context = 4 } = {}) {
  if (!file) throw new Error('Which file?');
  const paths = oldPath && oldPath !== file ? [oldPath, file] : [file];
  const { stdout } = await repo.run(['diff', '--no-color', '--no-ext-diff', `-U${context}`, '--find-renames', from, to, '--', ...paths]);
  let { binary, hunks } = parseHunks(stdout);

  let focus = null;
  if (symbol) {
    const language = languageOf(file);
    const [newText, oldText] = await Promise.all([fileAt(repo, to, file), fileAt(repo, from, oldPath ?? file)]);
    const group = (k) => (k === 'class' ? 'class' : 'fn');
    const find = (text) => findDefinitions(text, language).find((d) => d.qualified === symbol && group(d.kind) === group(kind));
    const nd = find(newText);
    const od = find(oldText);
    const inNew = (n) => nd && n != null && n >= nd.line && n <= nd.end;
    const inOld = (n) => od && n != null && n >= od.line && n <= od.end;
    focus = { qualified: symbol, kind, found: !!(nd || od), newLines: nd ? [nd.line, nd.end] : null, oldLines: od ? [od.line, od.end] : null };
    if (focus.found) {
      for (const hk of hunks) for (const l of hk.lines) l.inside = l.t === 'del' ? inOld(l.old) : inNew(l.new) || (l.t === 'same' && inOld(l.old));
      hunks = hunks.filter((hk) => hk.lines.some((l) => l.t !== 'same' && l.inside));
    }
  }

  let total = 0;
  let truncated = false;
  const kept = [];
  for (const hk of hunks) {
    if (total + hk.lines.length > MAX_DIFF_LINES) {
      truncated = true;
      if (!kept.length) kept.push({ ...hk, lines: hk.lines.slice(0, MAX_DIFF_LINES) });
      break;
    }
    total += hk.lines.length;
    kept.push(hk);
  }
  return { path: file, oldPath: oldPath && oldPath !== file ? oldPath : null, binary, hunks: kept, truncated, symbol: focus };
}

/** A few lines describing a code map, for Claude (the review prompt). */
export function codeMapText(map, { maxFiles = 60 } = {}) {
  const lines = [`${map.totals.files} files changed (+${map.totals.added} −${map.totals.removed} lines).`];
  for (const f of map.files.slice(0, maxFiles)) {
    const syms = f.symbols.map((s) => `${s.qualified}${s.kind === 'class' ? ' (class)' : '()'} ${s.status}`).join(', ');
    const deps = [
      f.imports.length ? `uses ${f.imports.join(', ')}` : '',
      f.usedBy.length ? `used by ${f.usedBy.join(', ')}` : '',
      f.usedByOthers ? `used by ${f.usedByOthers} unchanged file(s)` : '',
    ].filter(Boolean).join('; ');
    lines.push(`- ${f.path} [${f.status}${f.oldPath ? ` from ${f.oldPath}` : ''}, +${f.added} −${f.removed}]${syms ? `: ${syms}` : ''}${deps ? ` (${deps})` : ''}`);
  }
  if (map.files.length > maxFiles || map.skipped) lines.push(`(and ${map.totals.files - Math.min(maxFiles, map.files.length)} more files)`);
  return lines.join('\n');
}
