// Run with: npm test
// The windows that send to GitHub, as first drawn (web/src/ReportIssue.jsx, web/src/PutOnGithub.jsx): "Send to GitHub"
// is there from the start (not only once GitHub is known to be ready), no sign-in notice shows before anything was
// sent, an issue Claude wrote opens without the "Write it myself" tab and shows its Markdown formatted, and "Put it on
// GitHub" names the project and says it creates the repository and pushes the main line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');

async function render(t, file, name, props) {
  // (Drawn as on the start screen's address; the windows only read where the page is.)
  globalThis.window ??= { location: { pathname: '/', search: '', hash: '' }, innerWidth: 1280, innerHeight: 800, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} };
  let vite;
  try {
    vite = await import('vite');
  } catch {
    t.skip('needs the development packages (npm install)');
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
    const mod = await server.ssrLoadModule(`/web/src/${file}`);
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    return renderToStaticMarkup(createElement(mod[name], props));
  } finally {
    await server.close();
  }
}

test('an issue Claude wrote opens ready to send: no tabs, formatted text, Send to GitHub, no sign-in notice yet', async (t) => {
  const html = await render(t, 'ReportIssue.jsx', 'ReportIssueDialog', {
    onClose() {},
    draft: { title: 'The greeting is too plain', body: '**What happens**\n\nIt says Hello.' },
  });
  if (html === null) return;
  assert.doesNotMatch(html, /role="tablist"/, 'no "Tell Claude / Write it myself" tabs');
  assert.doesNotMatch(html, /Write it myself/);
  assert.match(html, /<strong>What happens<\/strong>/, 'the Markdown is shown formatted');
  assert.doesNotMatch(html, /\*\*What happens\*\*<\/textarea>/);
  assert.match(html, /aria-pressed="true" class="on">Preview/);
  assert.match(html, /class="actions keep-in-reach"/);
  assert.match(html, />Send to GitHub</, 'the send button is there before GitHub was even checked');
  assert.doesNotMatch(html, /Sign in to GitHub/, 'nothing about signing in before trying to send');
  assert.doesNotMatch(html, /gh auth login/);
});

test('Report an issue says that "Send to Claude" only talks to Claude, and nothing is filed until the person sends it', async (t) => {
  const html = await render(t, 'ReportIssue.jsx', 'ReportIssueDialog', { onClose() {} });
  if (html === null) return;
  assert.match(html, /aria-selected="true"[^>]*>Tell Claude about it/);
  assert.match(html, /“Send to Claude” sends your message to Claude/);
  assert.match(html, /Nothing goes to GitHub until you have checked the issue and sent it yourself/);
  // (No "Send to GitHub" on this first screen, so the intro doesn't name it.)
  assert.doesNotMatch(html, /Send to GitHub/);
  assert.doesNotMatch(html, /Sign in to GitHub/);
  // The app log and version can go with it, unticked unless opened from the app log.
  assert.match(html, /<input type="checkbox"\/><span>Attach the app log and version/);
});

test('Report an issue opened from the app log starts with the log attached', async (t) => {
  const html = await render(t, 'ReportIssue.jsx', 'ReportIssueDialog', { onClose() {}, withLog: true });
  if (html === null) return;
  assert.match(html, /<input type="checkbox" checked=""\/><span>Attach the app log and version/);
  assert.match(html, /Reading the app log…/);
});

test('signing in and GitHub’s website are offered only once Send was pressed, the website as a real link', () => {
  const src = read('ReportIssue.jsx');
  assert.match(src, /\{triedSend && status && !canSend && \(/);
  assert.match(src, /<GithubSignIn problem=\{status\.github\.problem\} onCheck=\{signedIn\}/);
  assert.match(src, /<a className="button-like" href=\{webUrl\}[^>]*>Open it on GitHub’s website instead<\/a>/);
  assert.match(src, /\{editing && \(\n\s+confirming/, 'Send to GitHub shows whether or not GitHub is ready');
});

test('Put it on GitHub names the project and says it creates the repository and pushes the main line', async (t) => {
  const html = await render(t, 'PutOnGithub.jsx', 'PutOnGithubDialog', { project: 'notes', mainLine: 'main', onClose() {} });
  if (html === null) return;
  assert.match(html, /Put the project “notes” on GitHub/);
  assert.match(html, /creates a new repository on your GitHub account/);
  assert.match(html, /pushes main to it/);
  const src = read('PutOnGithub.jsx');
  assert.match(src, /`Create repository and push \$\{mainLine\}`/);
  assert.match(src, /<GithubSignIn problem=\{check\.problem\} onCheck=\{ask\}/, 'signed out: the sign-in, not terminal advice');
});
