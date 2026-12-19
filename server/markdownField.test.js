// Run with: npm test
// The description box shared by "Create a PR" and "Suggest this to Branch Space" (web/src/MarkdownField.jsx): write it,
// or see how it will look.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = (name) => new URL(`../web/src/${name}`, import.meta.url);
const read = (name) => readFileSync(file(name), 'utf8');

test('the description box starts as a text box, with a Write | Preview group', async (t) => {
  assert.ok(existsSync(file('MarkdownField.jsx')), 'there is a shared description box');
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return t.skip('needs the development packages (npm install)');
  }
  const server = await vite.createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { MarkdownField } = await server.ssrLoadModule('/web/src/MarkdownField.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = renderToStaticMarkup(createElement(MarkdownField, { label: 'What does it do?', value: '# Hello', rows: 10, disabled: true, onChange() {} }));
    assert.match(html, /What does it do\?/);
    assert.match(html, /<textarea[^>]*rows="10"[^>]*disabled=""[^>]*># Hello<\/textarea>/);
    assert.match(html, /aria-pressed="true" class="on">Write<\/button><button[^>]*aria-pressed="false"[^>]*>Preview/);
    assert.doesNotMatch(html, /md-footer/);
    const withFooter = renderToStaticMarkup(createElement(MarkdownField, { label: 'x', value: '', rows: 3, footer: createElement('b', null, 'foot'), onChange() {} }));
    assert.match(withFooter, /<div class="md-footer"><b>foot<\/b><\/div>/);
    assert.doesNotMatch(html, /pr-preview md-preview/);
    // Text Claude wrote opens rendered (no raw **), with a link to edit it.
    const shown = renderToStaticMarkup(createElement(MarkdownField, { label: 'Issue', value: '**What happens**', rows: 5, startPreview: true, onChange() {} }));
    assert.match(shown, /pr-preview md-preview/);
    assert.match(shown, /<strong>What happens<\/strong>/);
    assert.doesNotMatch(shown, /<textarea/);
    assert.match(shown, /aria-pressed="true" class="on">Preview/);
  } finally {
    await server.close();
  }
});

test('the preview shows the formatted text, or says nothing is written yet', () => {
  const field = read('MarkdownField.jsx');
  assert.match(field, /pr-preview md-preview/);
  assert.match(field, /value\.trim\(\) \? <Markdown text=\{value\} \/> : <p className="muted">Nothing written yet\.<\/p>/);
  assert.match(field, /type="button" aria-pressed/, 'switching never sends the form');
});

test('both windows use the shared box for their description', () => {
  assert.match(read('Dialogs.jsx'), /<MarkdownField label="What does it change, and why\?"/);
  assert.match(read('Suggest.jsx'), /<MarkdownField label="What does it do, and why is it useful\?"[^\n]*disabled=\{busy\}/);
  assert.doesNotMatch(read('Suggest.jsx'), /<textarea/, 'no plain description box left');
});
