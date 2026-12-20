// Run with: npm test — the note on a chat card whose block had uneven code fences (issue #37; the block's end was
// repaired by splitReply in chatBlocks.js and its message marked `repaired`), rendered (web/src/RepairedNote.jsx and
// the cards that show it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

/** Elements from the page's modules rendered to HTML: `list` is [[module, name, props]]; null without the dev packages. */
async function render(list) {
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return null;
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
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const out = [];
    for (const [file, name, props] of list) {
      const mod = await server.ssrLoadModule(file);
      out.push(renderToStaticMarkup(createElement(mod[name], props)));
    }
    return out;
  } finally {
    await server.close();
  }
}

const NOTE = 'This block&#x27;s code fences were uneven; check that its end is right.';

test('a card from a repaired block says to check its end, with why in the hover text; other cards say nothing', async (t) => {
  const run = { role: 'run', id: 'r1', command: 'npm test', status: 'asking', output: '', branch: 'main', at: 0 };
  const action = { role: 'job-action', id: 'a1', action: 'stop', want: 'Job 3', status: 'asking', branch: 'main', at: 0 };
  const files = { role: 'files', id: 'f1', name: 'Report', prompt: 'A report', status: 'asking', branch: 'main', at: 0 };
  const html = await render([
    ['/web/src/RepairedNote.jsx', 'RepairedNote', { m: { role: 'task', repaired: true } }],
    ['/web/src/RepairedNote.jsx', 'RepairedNote', { m: { role: 'task' } }],
    ['/web/src/ChatRun.jsx', 'RunMessage', { m: { ...run, repaired: true }, branch: 'main', defaultBranch: 'main' }],
    ['/web/src/ChatRun.jsx', 'RunMessage', { m: run, branch: 'main', defaultBranch: 'main' }],
    ['/web/src/JobAction.jsx', 'JobActionMessage', { m: { ...action, repaired: true }, branch: 'main' }],
    ['/web/src/MadeCard.jsx', 'FilesMessage', { m: { ...files, repaired: true }, branch: 'main' }],
  ]);
  if (!html) return t.skip('the dev packages are not installed');
  const [note, none, repairedRun, plainRun, repairedAction, repairedFiles] = html;
  assert.match(note, /class="msg-run-warning small repaired-note"/);
  assert.ok(note.includes(NOTE));
  assert.match(note, /title="[^"]*took the block up to its last bare ``` before the next block[^"]*four backticks/);
  assert.equal(none, '');
  for (const card of [repairedRun, repairedAction, repairedFiles]) assert.ok(card.includes(NOTE), card.slice(0, 200));
  assert.ok(!plainRun.includes(NOTE));
});

test('a cut-short block\'s card carries the warning and the cut-off text', async (t) => {
  const html = await render([
    ['/web/src/RepairedNote.jsx', 'RepairedNote', { m: { role: 'task', cutShort: true, cutOff: 'the rest' } }],
    ['/web/src/UnreadableBlock.jsx', 'UnreadableBlock', { m: { role: 'unreadable', name: 'task', raw: 'x', cutShort: true, cutOff: 'the rest' } }],
  ]);
  if (!html) return t.skip('the dev packages are not installed');
  for (const h of html) {
    assert.ok(h.includes('This block may have been cut short: a longer fence inside it ended it early. Check the text before using it.'));
    assert.ok(h.includes('the rest'));
  }
});
