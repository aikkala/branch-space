// Run with: npm test — the top bar's fit (web/src/TopBarFit.jsx) settles while the windows' order has updates waiting.
//
// The blank page after "Ask Claude" on a second Console job (React's "Maximum update depth exceeded", #185): pressing
// the button raises the Console (pointer down, focus), then the chat is raised twice, once from the chat's effect
// (default priority) and once from its message box taking the focus (a discrete event, at once). React drew the page
// for the second before the first, so every drawing worked the windows' order out again from the older state: a new
// array each time (bringForward). useTopBarFit measured after every drawing and called setPlan, keeping the same plan;
// with an update waiting, React draws again for that too, so the page was drawn over and over, the waiting update never
// got its turn, and React gave up after 50 drawings. Now a plan the same as the one on show sets no state at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { samePlan } from '../web/src/topbarFit.js';
import { bringForward, WINDOW_LAYERS } from '../web/src/windowOrder.js';

test('two plans are the same when they draw the bar the same way', () => {
  const plan = { mode: 'wide', folded: ['suggest', 'latest'] };
  assert.ok(samePlan(plan, { mode: 'wide', folded: ['suggest', 'latest'] }), 'a copy is the same');
  assert.ok(!samePlan(plan, { mode: 'two', folded: ['suggest', 'latest'] }), 'another layout');
  assert.ok(!samePlan(plan, { mode: 'wide', folded: ['suggest'] }), 'other buttons folded');
  assert.ok(!samePlan(plan, { ...plan, columns: 'minmax(0, 300px) auto minmax(0, 500px)' }), 'off-centre');
  assert.ok(samePlan({ ...plan, columns: 'x' }, { ...plan, columns: 'x' }));
});

/**
 * Just enough of a page for react-dom to draw components that draw nothing (the test's stand-in for App's state).
 * Returns the element to draw in.
 */
function standInPage() {
  const listening = { addEventListener() {}, removeEventListener() {} };
  class Element {
    constructor(tag) {
      Object.assign(this, listening, { nodeType: 1, tagName: tag, nodeName: tag, namespaceURI: 'http://www.w3.org/1999/xhtml', style: {}, childNodes: [] });
    }
    appendChild(child) { this.childNodes.push(child); return child; }
    removeChild(child) { this.childNodes = this.childNodes.filter((c) => c !== child); return child; }
    setAttribute() {}
    removeAttribute() {}
    get firstChild() { return this.childNodes[0] ?? null; }
  }
  const document = { ...listening, nodeType: 9, activeElement: null, documentElement: new Element('HTML'), body: new Element('BODY'), createElement: (tag) => new Element(tag.toUpperCase()) };
  globalThis.window = globalThis;
  globalThis.document = document;
  globalThis.HTMLIFrameElement = class {};
  const root = new Element('DIV');
  root.ownerDocument = document;
  return root;
}

test('raising the chat twice at two priorities, as "Ask Claude" does, settles with the top bar measuring after every drawing', async (t) => {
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
  let useTopBarFit;
  try {
    ({ useTopBarFit } = await server.ssrLoadModule('/web/src/TopBarFit.jsx'));
  } finally {
    await server.close();
  }
  const container = standInPage();
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { flushSync } = await import('react-dom');

  // App's part in it: the windows' order (as App keeps it) and the top bar's fit (on a phone's layout, which needs no
  // measuring, so it runs here without a real page).
  let drawings = 0;
  let raise = null;
  let order = null;
  function Page() {
    drawings += 1;
    const [now, setOrder] = React.useState(WINDOW_LAYERS);
    raise = (name) => setOrder((o) => bringForward(o, name));
    order = now;
    useTopBarFit({ github: true, latest: true }, { phone: true });
    return null;
  }
  const root = createRoot(container);
  // (React tells of a failed drawing on the console as well; the test says what went wrong itself.)
  const said = console.error;
  console.error = () => {};
  try {
    flushSync(() => root.render(React.createElement(Page)));
    flushSync(() => raise('console')); // "Ask Claude" pressed in the Console: it is on top
    drawings = 0;
    let failed = null;
    try {
      raise('chat'); // the chat's own effect: default priority
      flushSync(() => raise('chat')); // its message box takes the focus: drawn at once, before the other
    } catch (err) {
      failed = err;
    }
    assert.equal(failed, null, `the page was drawn over and over until React gave up: ${failed?.message}`);
    await new Promise((resolve) => setTimeout(resolve, 20)); // the waiting update gets its turn
    assert.ok(drawings < 10, `drawn ${drawings} times`);
    assert.equal(order.at(-1), 'chat', 'the chat ends on top');
  } finally {
    console.error = said;
    flushSync(() => root.unmount());
  }
});
