import { resolveImport } from './codemap.js';

/**
 * Calls between classes and functions, for Code Space (see docs/code-space.md): which function or method calls (or
 * creates) which other one in the project. JavaScript/TypeScript and Python only.
 *
 * Done without a real parser: comments and strings are blanked out first (so nothing inside them counts), then calls
 * (`name(`, `this.name(`, `module.name(`, `new Name(`, `<Name …/>` in JSX) are found and matched against the
 * definitions findDefinitions() found and the file's imports. A link is only made when its target is certain:
 * a call through a variable, a parameter or a name declared inside the function, an inherited method, or a
 * re-exported name is left out rather than guessed.
 *
 * Two steps, so the slow part can be cached per file (by git blob id): extractCalls() reads one file; resolveCalls()
 * joins every file's calls up into links between Code Space node ids.
 */

export const CALL_LANGS = new Set(['js', 'py']);
const MAX_CALLS_PER_FILE = 5000;
const ARG_SCAN = 4000; // how far to look for the `)` closing a call's arguments

// ---- blanking comments and strings ------------------------------------------------------------------------

const JS_REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);
const isIdent = (c) => /[\w$]/.test(c);

/**
 * `text` with comments blanked out (`noComments`) and with comments and strings blanked out (`code`). Blanked
 * characters become spaces and newlines stay, so offsets and line numbers are those of the original.
 */
export function blankOut(text, lang) {
  const src = String(text ?? '');
  const code = src.split('');
  const noComments = src.split('');
  const blank = (from, to, { comment = false } = {}) => {
    for (let k = from; k < to && k < src.length; k++) {
      if (src[k] === '\n') continue;
      code[k] = ' ';
      if (comment) noComments[k] = ' ';
    }
  };
  if (lang === 'py') blankPy(src, blank);
  else blankJs(src, blank);
  return { code: code.join(''), noComments: noComments.join('') };
}

function blankJs(src, blank) {
  const n = src.length;
  const tpl = []; // open `${` inside template strings: the depth of `{` within each
  let lastSig = ''; // the last character of code that wasn't a space
  let lastWord = '';
  // A template string's text from `i` to its end or to the next `${`; returns where code resumes.
  const templateText = (i) => {
    let j = i;
    while (j < n) {
      if (src[j] === '\\') j += 2;
      else if (src[j] === '`') {
        blank(i, j);
        return j + 1;
      } else if (src[j] === '$' && src[j + 1] === '{') {
        blank(i, j);
        tpl.push(0);
        return j + 2;
      } else j++;
    }
    blank(i, n);
    return n;
  };
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      const e = src.indexOf('\n', i);
      const end = e < 0 ? n : e;
      blank(i, end, { comment: true });
      i = end;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      const end = e < 0 ? n : e + 2;
      blank(i, end, { comment: true });
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
      lastSig = c;
      lastWord = '';
      continue;
    }
    if (c === '`') {
      i = templateText(i + 1);
      lastSig = '`';
      lastWord = '';
      continue;
    }
    if (c === '/') {
      const regexOk = !lastSig || /[(,=:[!&|?{};+\-*%<>~^]/.test(lastSig) || (isIdent(lastSig) && JS_REGEX_AFTER_WORD.has(lastWord));
      if (regexOk) {
        let j = i + 1;
        let inClass = false;
        while (j < n && src[j] !== '\n') {
          if (src[j] === '\\') j += 2;
          else if (src[j] === '[') { inClass = true; j++; }
          else if (src[j] === ']') { inClass = false; j++; }
          else if (src[j] === '/' && !inClass) break;
          else j++;
        }
        if (j < n && src[j] === '/') {
          blank(i + 1, j);
          j++;
          while (j < n && /[a-z]/i.test(src[j])) j++;
          i = j;
          lastSig = '/';
          lastWord = '';
          continue;
        }
      }
    }
    if (c === '{' && tpl.length) tpl[tpl.length - 1]++;
    if (c === '}' && tpl.length) {
      if (tpl[tpl.length - 1] === 0) {
        tpl.pop();
        i = templateText(i + 1);
        lastSig = '`';
        lastWord = '';
        continue;
      }
      tpl[tpl.length - 1]--;
    }
    if (isIdent(c)) {
      let j = i;
      while (j < n && isIdent(src[j])) j++;
      lastWord = src.slice(i, j);
      lastSig = src[j - 1];
      i = j;
      continue;
    }
    if (!/\s/.test(c)) {
      lastSig = c;
      lastWord = '';
    }
    i++;
  }
}

function blankPy(src, blank) {
  const n = src.length;
  // Whether the string whose quote is at `i` is an f-string (`f"…"`, `rf'…'`, `Fr"""…"""`).
  const isF = (i) => {
    let j = i;
    while (j > 0 && /[rRbBuUfF]/.test(src[j - 1]) && i - j < 2) j--;
    return /[fF]/.test(src.slice(j, i)) && !(j > 0 && /\w/.test(src[j - 1]));
  };
  // The string whose quote is at `i`: its text blanked, but in an f-string the code inside `{…}` kept (so calls
  // there count, as in a JavaScript template string's `${…}`). Returns where code resumes.
  const string = (i) => {
    const c = src[i];
    const q = src.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
    const f = isF(i);
    let from = i + q.length;
    let j = from;
    while (j < n && !src.startsWith(q, j) && (q.length === 3 || src[j] !== '\n')) {
      if (src[j] === '\\') j += 2;
      else if (f && src[j] === '{' && src[j + 1] === '{') j += 2;
      else if (f && src[j] === '{') {
        blank(from, j);
        j = expression(j + 1, q);
        from = j;
      } else j++;
    }
    blank(from, j);
    return j + q.length;
  };
  // The code in an f-string's `{…}` from `i`; returns the offset just after its `}`.
  const expression = (i, q) => {
    let depth = 0;
    let j = i;
    while (j < n && !src.startsWith(q, j)) {
      const c = src[j];
      if (c === '"' || c === "'") j = string(j);
      else if (c === '{' || c === '(' || c === '[') { depth++; j++; }
      else if (c === '}' && depth === 0) return j + 1;
      else if (c === '}' || c === ')' || c === ']') { depth--; j++; }
      else j++;
    }
    return j;
  };
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '#') {
      const e = src.indexOf('\n', i);
      const end = e < 0 ? n : e;
      blank(i, end, { comment: true });
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      i = string(i);
      continue;
    }
    i++;
  }
}

// ---- one file ---------------------------------------------------------------------------------------------

/** The names an import list declares: 'a, b as c, type d' -> [['a', 'a'], ['b', 'c'], ['d', 'd']] ([imported, local]). */
function importList(text, sep = /\s+as\s+/) {
  const out = [];
  for (const part of String(text).split(',')) {
    const p = part.trim().replace(/^type\s+/, '');
    if (!p || p === '*') continue;
    const [imported, local] = p.split(sep).map((s) => s.trim());
    const id = /^[A-Za-z_$][\w$]*$/;
    if (id.test(imported) && id.test(local ?? imported)) out.push([imported, local ?? imported]);
  }
  return out;
}

/** What each imported name in a file stands for: { [local name]: [specifier, imported name | '*' | 'default'] }. */
function importBindings(noComments, code, lang) {
  const b = {};
  if (lang === 'js') {
    const re = /\bimport\s+(type\s+)?(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\*\s*as\s+([A-Za-z_$][\w$]*)|\{([^}]*)\})?\s*from\s*['"]([^'"\n]+)['"]/g;
    for (let m; (m = re.exec(noComments)); ) {
      if (m[1]) continue; // import type: no code
      const spec = m[5];
      if (m[2] && m[2] !== 'type') b[m[2]] = [spec, 'default'];
      if (m[3]) b[m[3]] = [spec, '*'];
      if (m[4]) for (const [imp, local] of importList(m[4])) b[local] = [spec, imp === 'default' ? 'default' : imp];
    }
    const req = /\b(?:const|let|var)\s+(?:([A-Za-z_$][\w$]*)|\{([^}]*)\})\s*=\s*require\(\s*['"]([^'"\n]+)['"]\s*\)/g;
    for (let m; (m = req.exec(noComments)); ) {
      if (m[1]) b[m[1]] = [m[3], '*'];
      if (m[2]) for (const [imp, local] of importList(m[2], /\s*:\s*/)) b[local] = [m[3], imp];
    }
  } else if (lang === 'py') {
    const from = /^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n]*)/gm;
    for (let m; (m = from.exec(code)); ) {
      const spec = m[1];
      for (const [imp, local] of importList(m[2].replace(/[()\\]/g, ' '))) {
        b[local] = /^\.+$/.test(spec) ? [spec + imp, '*'] : [spec, imp];
      }
    }
    const imp = /^[ \t]*import[ \t]+([^\n]+)/gm;
    for (let m; (m = imp.exec(code)); ) {
      for (const part of m[1].split(',')) {
        const mm = /^\s*([A-Za-z_][\w.]*)(?:\s+as\s+([A-Za-z_]\w*))?\s*$/.exec(part);
        if (mm) b[mm[2] ?? mm[1]] = [mm[1], '*'];
      }
    }
  }
  return b;
}

/** The name a JS file exports as its default (`export default function X`, `export default X`, `module.exports = X`). */
function defaultExportOf(code) {
  const m = /\bexport\s+default\s+(?:async\s+)?(?:(?:function\s*\*?|class)\s+)?([A-Za-z_$][\w$]*)/.exec(code)
    ?? /\bmodule\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*[;\n]/.exec(code);
  return m && !['function', 'class', 'async'].includes(m[1]) ? m[1] : null;
}

const SKIP_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'typeof', 'await', 'super', 'import',
  'require', 'with', 'elif', 'and', 'or', 'not', 'in', 'is', 'lambda', 'yield', 'assert', 'del', 'print', 'except']);
const JSX_AFTER_WORD = new Set(['return', 'yield', 'await', 'case', 'default', 'else', 'do', 'in', 'of', 'typeof', 'void']);

/**
 * The calls in one file: { calls: [[caller, chain]], bindings, defaultExport }. `caller` is the qualified name of
 * the class or function the call is in (calls outside any are left out); `chain` is what is called, dots kept
 * (`helper`, `this.step`, `os.path.join`, `Rider`). `defs` from findDefinitions(); `jsx`: look for `<Component`
 * (not in .ts files, where `<Type>` means something else). Each (caller, chain) pair is listed once.
 */
export function extractCalls(text, lang, defs, { jsx = true } = {}) {
  if (!CALL_LANGS.has(lang)) return null;
  const src = String(text ?? '');
  const { code, noComments } = blankOut(src, lang);
  const bindings = importBindings(noComments, code, lang);
  const defaultExport = lang === 'js' ? defaultExportOf(code) : null;

  // Which definition each line is in (the innermost one).
  const lineCount = src.split('\n').length;
  const owner = new Array(lineCount + 2).fill(null);
  const seen = new Set();
  const ownDefs = defs.filter((d) => !seen.has(d.qualified) && seen.add(d.qualified));
  for (const d of [...ownDefs].sort((a, b) => a.line - b.line)) for (let l = d.line; l <= d.end && l <= lineCount; l++) owner[l] = d;
  const defAtLine = new Map(ownDefs.map((d) => [d.line, d]));

  const calls = [];
  const pairs = new Set();
  const note = (line, chain) => {
    const d = owner[line];
    if (!d || calls.length >= MAX_CALLS_PER_FILE) return;
    const key = `${d.qualified}\u0000${chain}`;
    if (pairs.has(key)) return;
    pairs.add(key);
    calls.push([d.qualified, chain]);
  };
  // Line numbers of offsets, for offsets that only grow.
  let lineAt = 0;
  let lineNo = 1;
  const lineOf = (offset) => {
    for (; lineAt < offset; lineAt++) if (code.charCodeAt(lineAt) === 10) lineNo++;
    return lineNo;
  };
  const prevWord = (offset) => {
    let j = offset - 1;
    while (j >= 0 && /\s/.test(code[j])) j--;
    const end = j + 1;
    while (j >= 0 && /[\w$]/.test(code[j])) j--;
    return { word: code.slice(j + 1, end), char: code[end - 1] ?? '' };
  };
  // Whether the `(` at `open` is a definition's parameter list (`name(a) {` in a class or object) rather than a call.
  const definesHere = (open) => {
    let depth = 0;
    const stop = Math.min(code.length, open + ARG_SCAN);
    for (let j = open; j < stop; j++) {
      const c = code[j];
      if (c === '(') depth++;
      else if (c === ')' && --depth === 0) {
        let k = j + 1;
        while (k < code.length && /\s/.test(code[k])) k++;
        return code[k] === '{';
      }
    }
    return false;
  };

  const callRe = lang === 'js'
    ? /(?<![\w$#]|(?<![.])\.\s*)(?:new\s+)?((?:[A-Za-z_$][\w$]*)(?:\s*\??\.\s*#?[A-Za-z_$][\w$]*)*)\s*(?:\?\.\s*)?\(/g
    : /(?<![\w]|\.\s*)((?:[A-Za-z_]\w*)(?:\s*\.\s*[A-Za-z_]\w*)*)\s*\(/g;
  const events = [];
  for (let m; (m = callRe.exec(code)); ) events.push([m.index, m[1], m.index + m[0].length - 1]);
  if (lang === 'js' && jsx) {
    const tagRe = /<\s*([A-Z][\w$]*|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)(?=[\s/>])/g;
    for (let m; (m = tagRe.exec(code)); ) {
      const { word, char } = prevWord(m.index);
      if (char && (/[\w$)\]]/.test(char)) && !JSX_AFTER_WORD.has(word)) continue; // `a < B`, `Array<T>`
      events.push([m.index, m[1], -1]);
    }
    events.sort((a, b) => a[0] - b[0]);
  }
  for (const [at, raw, open] of events) {
    const chain = raw.replace(/[\s?]/g, '');
    const first = chain.split('.')[0];
    if (SKIP_NAMES.has(first) && !chain.includes('.')) continue;
    const { word } = prevWord(at);
    if (word === 'function' || word === 'def' || word === 'class') continue;
    const line = lineOf(at);
    if (open >= 0) {
      const d = defAtLine.get(line);
      if (d && d.kind !== 'class' && d.name === chain.split('.').pop()) continue; // its own definition line
      if (lang === 'js' && definesHere(open)) continue;
    }
    note(line, chain);
  }
  return { calls, bindings, defaultExport, locals: localNames(code, ownDefs, lang) };
}

/**
 * Names declared inside each class or function (parameters, variables, loop variables…), which hide imported or
 * top-level names of the same name: { [qualified]: [names] } (only for definitions that declare any).
 */
function localNames(code, defs, lang) {
  const lines = code.split('\n');
  const out = {};
  const add = (set, list) => {
    for (const raw of String(list).split(/[,\s]+/)) {
      const name = raw.replace(/^[.*]+/, '').split(/[=:]/)[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) set.add(name);
    }
  };
  for (const d of defs) {
    if (d.kind === 'class') continue;
    const body = lines.slice(d.line - 1, d.end).join('\n');
    const names = new Set();
    // Its parameters: the first (…) of its definition.
    const open = body.indexOf('(');
    if (open >= 0) {
      let depth = 0;
      for (let j = open; j < body.length; j++) {
        if (body[j] === '(') depth++;
        else if (body[j] === ')' && --depth === 0) {
          add(names, body.slice(open + 1, j).replace(/[{}[\]()]/g, ' ').replace(/=[^,]*/g, ''));
          break;
        }
      }
    }
    if (lang === 'js') {
      for (const m of body.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
      for (const m of body.matchAll(/\b(?:const|let|var)\s*[{[]([^}\]=]*)[}\]]/g)) add(names, m[1].replace(/\w+\s*:/g, ''));
      for (const m of body.matchAll(/\(([^()]*)\)\s*=>/g)) add(names, m[1].replace(/[{}[\]]/g, ' ').replace(/=[^,]*/g, ''));
      for (const m of body.matchAll(/([A-Za-z_$][\w$]*)\s*=>/g)) names.add(m[1]);
      for (const m of body.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
      for (const m of body.matchAll(/(?<![\w$.])function\s+([A-Za-z_$][\w$]*)/g)) if (m.index > 0) names.add(m[1]);
    } else {
      for (const m of body.matchAll(/^[ \t]*([A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)*)[ \t]*(?::[^=\n]*)?=(?!=)/gm)) add(names, m[1]);
      for (const m of body.matchAll(/\bfor\s+([\w\s,()]+?)\s+in\b/g)) add(names, m[1].replace(/[()]/g, ' '));
      for (const m of body.matchAll(/\bas\s+([A-Za-z_]\w*)/g)) names.add(m[1]);
      for (const m of body.matchAll(/\blambda\s+([^:]*):/g)) add(names, m[1]);
      for (const m of body.matchAll(/\b(?:global|nonlocal)\s+([\w\s,]+)/g)) for (const n of m[1].split(',')) names.delete(n.trim());
    }
    names.delete(d.name);
    if (names.size) out[d.qualified] = [...names];
  }
  return out;
}

// ---- joining the files up ---------------------------------------------------------------------------------

/** resolveCalls() both ways round: { uses: Map id -> Set of ids, usedBy: Map id -> Set of ids }. */
export function callLinks(files, allPaths) {
  const uses = resolveCalls(files, allPaths);
  const usedBy = new Map();
  for (const [from, set] of uses) {
    for (const to of set) {
      if (!usedBy.has(to)) usedBy.set(to, new Set());
      usedBy.get(to).add(from);
    }
  }
  return { uses, usedBy };
}

/**
 * Links between classes and functions across the project: Map caller id -> Set of the ids it calls or creates
 * (`<path>#<qualified>`, Code Space's node ids). `files`: [{ path, language, extraction }] with extractFile()
 * results (their `calls`); `allPaths`: every path in the commit (for imports).
 */
export function resolveCalls(files, allPaths) {
  const pathSet = allPaths instanceof Set ? allPaths : new Set(allPaths ?? files.map((f) => f.path));
  const byPath = new Map();
  for (const f of files) {
    if (!f.extraction?.calls) continue;
    byPath.set(f.path, { f, syms: new Map(f.extraction.symbols.map((s) => [s.qualified, s])) });
  }
  const out = new Map();
  for (const { f, syms } of byPath.values()) {
    const ex = f.extraction;
    const targetFile = new Map();
    const fileOf = (spec) => {
      if (!targetFile.has(spec)) {
        const p = resolveImport(spec, f.path, pathSet, f.language);
        targetFile.set(spec, p && p !== f.path ? byPath.get(p) ?? null : null);
      }
      return targetFile.get(spec);
    };
    const id = (p, q) => `${p}#${q}`;
    const topLevel = (entry, name) => {
      const s = name && entry?.syms.get(name);
      return s && !s.parent ? id(entry.f.path, name) : null;
    };
    const memberOf = (entry, cls, name) => {
      const c = entry?.syms.get(cls);
      return c && c.kind === 'class' && !c.parent && entry.syms.has(`${cls}.${name}`) ? id(entry.f.path, `${cls}.${name}`) : null;
    };
    // What an imported name stands for: { entry, name } (a class or function in another file) or { entry } (a module).
    const imported = (name) => {
      const b = ex.bindings?.[name];
      if (!b) return null;
      const entry = fileOf(b[0]);
      if (!entry) return null;
      if (b[1] === '*') return { entry, name: null };
      if (b[1] === 'default') return entry.f.extraction.defaultExport ? { entry, name: entry.f.extraction.defaultExport } : null;
      return { entry, name: b[1] };
    };
    const local = new Map(Object.entries(ex.locals ?? {}).map(([k, v]) => [k, new Set(v)]));
    const hidden = (caller, name) => {
      for (let q = caller; q; q = syms.get(q)?.parent) if (local.get(q)?.has(name)) return true;
      return false;
    };
    const classOf = (caller) => {
      for (let q = caller; q; q = syms.get(q)?.parent) if (syms.get(q)?.kind === 'class') return q;
      return null;
    };

    const resolve = (caller, chain) => {
      const parts = chain.split('.');
      const [head] = parts;
      if (head === 'this' || head === 'self' || head === 'cls') {
        if (parts.length !== 2) return null;
        const cls = classOf(caller);
        return cls && syms.has(`${cls}.${parts[1]}`) ? id(f.path, `${cls}.${parts[1]}`) : null;
      }
      if (parts.length === 1) {
        // A function defined inside the caller (or inside a function around it), then this file's own, then imported.
        for (let q = caller; q && syms.get(q)?.kind !== 'class'; q = syms.get(q)?.parent) {
          const inner = syms.get(`${q}.${head}`);
          if (inner && inner.kind !== 'method') return id(f.path, inner.qualified);
        }
      }
      if (hidden(caller, head)) return null;
      if (parts.length === 1) {
        const own = topLevel({ f, syms }, head);
        if (own) return own;
        const imp = imported(head);
        if (!imp) return null;
        if (imp.name) return topLevel(imp.entry, imp.name);
        return imp.entry.f.extraction.defaultExport ? topLevel(imp.entry, imp.entry.f.extraction.defaultExport) : null;
      }
      // Class.method in this file.
      if (parts.length === 2 && syms.get(head)?.kind === 'class' && !syms.get(head).parent) return memberOf({ f, syms }, head, parts[1]);
      // module.function, module.Class.method, ImportedClass.method (longest imported prefix first: `os.path`).
      for (let k = parts.length - 1; k >= 1; k--) {
        const prefix = parts.slice(0, k).join('.');
        if (!ex.bindings?.[prefix]) continue;
        const imp = imported(prefix);
        if (!imp) return null;
        const rest = parts.slice(k);
        if (imp.name) return rest.length === 1 ? memberOf(imp.entry, imp.name, rest[0]) : null;
        if (rest.length === 1) return topLevel(imp.entry, rest[0]);
        if (rest.length === 2) return memberOf(imp.entry, rest[0], rest[1]);
        return null;
      }
      return null;
    };

    for (const [caller, chain] of ex.calls) {
      if (!syms.has(caller)) continue;
      const target = resolve(caller, chain);
      const from = id(f.path, caller);
      if (!target || target === from) continue;
      if (!out.has(from)) out.set(from, new Set());
      out.get(from).add(target);
    }
  }
  return out;
}
