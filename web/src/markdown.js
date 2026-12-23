// Turns Claude's replies (Markdown) into a small tree of blocks and inline pieces that Markdown.jsx draws.
// Pure, no React and no HTML strings, so nothing in a reply can ever become live HTML on the page.
//
// Blocks: heading, paragraph, list (ordered or not, nested), code (fenced), quote, table, rule.
// Inline: text, code, strong, em, del, link (only http, https and mailto addresses), line breaks.

const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const blank = (line) => !line.trim();
const indentOf = (line) => line.match(/^\s*/)[0].replace(/\t/g, '    ').length;

function startsBlock(lines, i) {
  const line = lines[i];
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line) || isTable(lines, i);
}

function isTable(lines, i) {
  return lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && TABLE_SEP.test(lines[i + 1]);
}

function cells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => parseInline(c.trim().replace(/\\\|/g, '|')));
}

/** Markdown text → a list of blocks. */
export function parseMarkdown(text) {
  return parseBlocks(String(text ?? '').replace(/\r\n?/g, '\n').split('\n'));
}

function parseBlocks(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (blank(line)) { i++; continue; }

    const fence = line.match(FENCE);
    if (fence) {
      const close = new RegExp(`^\\s*${fence[1][0] === '`' ? '`' : '~'}{${fence[1].length},}\\s*$`);
      const body = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) body.push(lines[i++]);
      i++; // the closing fence (or the end of the reply, if Claude never closed it)
      blocks.push({ type: 'code', lang: fence[2] || '', text: body.join('\n') });
      continue;
    }

    const heading = line.match(HEADING);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, children: parseInline(heading[2]) });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: 'rule' });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(lines[i++].match(QUOTE)[1]);
      blocks.push({ type: 'quote', children: parseBlocks(inner) });
      continue;
    }

    if (ITEM.test(line)) {
      const [list, next] = parseList(lines, i);
      blocks.push(list);
      i = next;
      continue;
    }

    if (isTable(lines, i)) {
      const head = cells(lines[i]);
      const aligns = lines[i + 1].trim().replace(/^\||\|$/g, '').split('|').map((c) => {
        const t = c.trim();
        return t.startsWith(':') && t.endsWith(':') ? 'center' : t.endsWith(':') ? 'right' : t.startsWith(':') ? 'left' : null;
      });
      i += 2;
      const rows = [];
      while (i < lines.length && !blank(lines[i]) && lines[i].includes('|')) rows.push(cells(lines[i++]));
      blocks.push({ type: 'table', head, aligns, rows });
      continue;
    }

    const para = [line.trim()];
    i++;
    while (i < lines.length && !blank(lines[i]) && !startsBlock(lines, i)) para.push(lines[i++].trim());
    blocks.push({ type: 'paragraph', children: parseInline(para.join('\n')) });
  }
  return blocks;
}

/** A list starting at line `start`: its items, each with the lines indented under it parsed as blocks of their own. */
function parseList(lines, start) {
  const first = lines[start].match(ITEM);
  const base = indentOf(first[1]);
  const ordered = /\d/.test(first[2]);
  const list = { type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items: [] };
  let i = start;
  while (i < lines.length) {
    const m = lines[i].match(ITEM);
    if (!m || indentOf(m[1]) !== base || /\d/.test(m[2]) !== ordered) break;
    const contentIndent = m[1].length + m[2].length + 1;
    const body = [m[3]];
    i++;
    while (i < lines.length) {
      const line = lines[i];
      if (blank(line)) {
        // A blank line ends the item unless more of it (indented) or another item follows.
        let j = i;
        while (j < lines.length && blank(lines[j])) j++;
        if (j < lines.length && indentOf(lines[j]) > base) { body.push(...lines.slice(i, j)); i = j; continue; }
        break;
      }
      const sub = line.match(ITEM);
      if (sub && indentOf(sub[1]) <= base) break;
      if (!sub && indentOf(line) <= base && startsBlock(lines, i)) break;
      body.push(line);
      i++;
    }
    const strip = Math.min(contentIndent, ...body.slice(1).filter((l) => !blank(l)).map(indentOf));
    const dedented = [body[0], ...body.slice(1).map((l) => l.replace(/\t/g, '    ').slice(Math.min(strip, indentOf(l))))];
    list.items.push(parseBlocks(dedented));
    // Blank lines between items of the same list don't end it.
    let j = i;
    while (j < lines.length && blank(lines[j])) j++;
    const again = j < lines.length && lines[j].match(ITEM);
    if (j > i && again && indentOf(again[1]) === base && /\d/.test(again[2]) === ordered) i = j;
  }
  return [list, i];
}

const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

/**
 * Whether `href` (from Claude, a PR or an issue) may be a link's address: only web addresses and mail, never
 * `javascript:` or `data:`, which would run in Branch Space's own page.
 */
export const safeLink = (href) => typeof href === 'string' && SAFE_LINK.test(href.trim());
const INLINE = new RegExp(
  [
    '(`+)([\\s\\S]*?[^`])\\1(?!`)', // code
    '\\*\\*([\\s\\S]+?)\\*\\*', // strong
    '__([\\s\\S]+?)__(?!\\w)', // strong
    '~~([\\s\\S]+?)~~', // strikethrough
    '\\*(?!\\s)([\\s\\S]*?[^\\s\\\\])\\*', // em
    '(?<![\\w])_(?!\\s)([\\s\\S]*?[^\\s\\\\])_(?![\\w])', // em
    '\\[([^\\]]+)\\]\\(\\s*<?([^)\\s>]+)>?(?:\\s+"[^"]*")?\\s*\\)', // link
    '<?(https?:\\/\\/[^\\s<>()]+[^\\s<>().,;:!?\'"])>?', // bare address
    '\\\\([\\\\`*_{}\\[\\]()#+\\-.!|~>])', // escaped character
    '\\n', // line break
  ].join('|'),
  'g',
);

/** A line (or a few) of Markdown text → inline pieces. */
export function parseInline(text) {
  const out = [];
  const push = (node) => {
    const last = out[out.length - 1];
    if (node.type === 'text' && last?.type === 'text') last.text += node.text;
    else if (node.type !== 'text' || node.text) out.push(node);
  };
  let at = 0;
  INLINE.lastIndex = 0;
  for (let m; (m = INLINE.exec(text)); ) {
    push({ type: 'text', text: text.slice(at, m.index) });
    at = INLINE.lastIndex;
    const [all, , code, strong1, strong2, del, em1, em2, linkText, href, bare, escaped] = m;
    const saved = INLINE.lastIndex;
    if (code !== undefined) push({ type: 'code', text: code.trim() || code });
    else if (strong1 !== undefined || strong2 !== undefined) push({ type: 'strong', children: parseInline(strong1 ?? strong2) });
    else if (del !== undefined) push({ type: 'del', children: parseInline(del) });
    else if (em1 !== undefined || em2 !== undefined) push({ type: 'em', children: parseInline(em1 ?? em2) });
    else if (linkText !== undefined) {
      if (SAFE_LINK.test(href)) push({ type: 'link', href, children: parseInline(linkText) });
      else push({ type: 'text', text: linkText });
    } else if (bare !== undefined) push({ type: 'link', href: bare, children: [{ type: 'text', text: bare }] });
    else if (escaped !== undefined) push({ type: 'text', text: escaped });
    else if (all === '\n') push({ type: 'break' });
    INLINE.lastIndex = saved; // the nested parseInline calls share the expression
  }
  push({ type: 'text', text: text.slice(at) });
  return out;
}

/** The first line of Markdown `text` as plain words (no heading marks, bold, code ticks or link targets), for a title. */
export function firstLinePlain(text) {
  const line = String(text ?? '').split('\n').find((l) => l.trim()) ?? '';
  const plain = (nodes) => nodes.map((n) => (n.children ? plain(n.children) : n.type === 'break' ? ' ' : n.text ?? '')).join('');
  return plain(parseInline(line.trim().replace(/^(#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, ''))).trim();
}
