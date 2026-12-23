// Run with: npm test — Claude's chat replies are shown as formatted text (Markdown).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown, parseInline, safeLink } from '../web/src/markdown.js';

const text = (s) => ({ type: 'text', text: s });

test('headings, paragraphs and rules', () => {
  const blocks = parseMarkdown('## Plan\nFirst line\nsecond line\n\n---\nAfter');
  assert.deepEqual(blocks, [
    { type: 'heading', level: 2, children: [text('Plan')] },
    { type: 'paragraph', children: [text('First line'), { type: 'break' }, text('second line')] },
    { type: 'rule' },
    { type: 'paragraph', children: [text('After')] },
  ]);
});

test('inline bold, italic, code, strikethrough and links', () => {
  assert.deepEqual(parseInline('a **b** *c* `d*e*` ~~f~~ [g](https://x.org) h'), [
    text('a '),
    { type: 'strong', children: [text('b')] },
    text(' '),
    { type: 'em', children: [text('c')] },
    text(' '),
    { type: 'code', text: 'd*e*' },
    text(' '),
    { type: 'del', children: [text('f')] },
    text(' '),
    { type: 'link', href: 'https://x.org', children: [text('g')] },
    text(' h'),
  ]);
});

test('bold that contains italic, and underscores inside words stay as they are', () => {
  assert.deepEqual(parseInline('**very *much* so**'), [
    { type: 'strong', children: [text('very '), { type: 'em', children: [text('much')] }, text(' so')] },
  ]);
  assert.deepEqual(parseInline('my_file_name.js'), [text('my_file_name.js')]);
  assert.deepEqual(parseInline('2 * 3 * 4'), [text('2 * 3 * 4')]);
});

test('unsafe links are shown as plain text, bare addresses become links', () => {
  assert.equal(parseInline('[click](javascript:alert(1))').some((n) => n.type === 'link'), false);
  assert.deepEqual(parseInline('see https://example.com/a.'), [
    text('see '),
    { type: 'link', href: 'https://example.com/a', children: [text('https://example.com/a')] },
    text('.'),
  ]);
});

test('HTML in a reply stays text', () => {
  assert.deepEqual(parseMarkdown('<img src=x onerror=alert(1)>'), [
    { type: 'paragraph', children: [text('<img src=x onerror=alert(1)>')] },
  ]);
});

test('fenced code keeps its text exactly', () => {
  const [code] = parseMarkdown('```js\nconst a = **1**;\n\n  b();\n```');
  assert.deepEqual(code, { type: 'code', lang: 'js', text: 'const a = **1**;\n\n  b();' });
  // An unclosed fence runs to the end of the reply.
  assert.equal(parseMarkdown('```\nx')[0].text, 'x');
});

test('lists, numbered lists and nested lists', () => {
  const [list] = parseMarkdown('- one\n- two\n  - inner\n- three');
  assert.equal(list.type, 'list');
  assert.equal(list.ordered, false);
  assert.equal(list.items.length, 3);
  assert.deepEqual(list.items[0], [{ type: 'paragraph', children: [text('one')] }]);
  assert.equal(list.items[1][1].type, 'list');
  assert.deepEqual(list.items[1][1].items[0], [{ type: 'paragraph', children: [text('inner')] }]);

  const [numbered, after] = parseMarkdown('3. a\n\n4. b\n\nDone');
  assert.equal(numbered.ordered, true);
  assert.equal(numbered.start, 3);
  assert.equal(numbered.items.length, 2);
  assert.deepEqual(after, { type: 'paragraph', children: [text('Done')] });
});

test('a list right after a paragraph, and a numbered list followed by bullets', () => {
  const blocks = parseMarkdown('Steps:\n1. a\n2. b\n- c');
  assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'list', 'list']);
  assert.equal(blocks[1].ordered, true);
  assert.equal(blocks[2].ordered, false);
});

test('quotes and tables', () => {
  const [quote] = parseMarkdown('> **Note**\n> careful');
  assert.equal(quote.type, 'quote');
  assert.equal(quote.children[0].type, 'paragraph');

  const [table] = parseMarkdown('| File | Change |\n|:-----|-------:|\n| `a.js` | added |\n| b \\| c | gone |');
  assert.equal(table.type, 'table');
  assert.deepEqual(table.aligns, ['left', 'right']);
  assert.deepEqual(table.head, [[text('File')], [text('Change')]]);
  assert.deepEqual(table.rows[0][0], [{ type: 'code', text: 'a.js' }]);
  assert.deepEqual(table.rows[1][0], [text('b | c')]);
});

test('empty and missing text', () => {
  assert.deepEqual(parseMarkdown(''), []);
  assert.deepEqual(parseMarkdown(undefined), []);
});

test('a first line can be shown as plain words for a title', async () => {
  const { firstLinePlain } = await import('../web/src/markdown.js');
  assert.equal(firstLinePlain('First pass: **sketch** a `farewell`\n\n- more'), 'First pass: sketch a farewell');
  assert.equal(firstLinePlain('\n## Add a [farewell](http://x)\nrest'), 'Add a farewell');
  assert.equal(firstLinePlain(''), '');
});

test('safeLink lets only web and mail addresses be links', () => {
  for (const ok of ['https://github.com/o/r/pull/1', 'http://localhost:3000/', 'mailto:a@example.com', ' https://example.com']) assert.equal(safeLink(ok), true, ok);
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'vbscript:x', '/api/p/x', '', null, undefined, 42]) assert.equal(safeLink(bad), false, String(bad));
});
