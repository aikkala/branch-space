// The web page in dist/ and the version of the app it was built from (server/pageBuild.js), and how a page left open
// after an update decides to reload (web/src/pageVersion.js). Run with: npm test
//
// Each test makes a small git checkout that looks like the app (web/, vite.config.js, package.json, package-lock.json)
// in a temporary folder, and builds its "page" with a stand-in command: a Node script that writes dist/index.html and
// dist/build-info.json as the real build (vite.config.js) does. Nothing is installed and no real build runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import {
  BUILD_INFO,
  buildCommands,
  ensurePage,
  FIX_COMMAND,
  pageBuildInfo,
  pageBuildReader,
  pageHtml,
  pageState,
  staleBanner,
} from './pageBuild.js';
import { pageVersionAction, somethingTyped } from '../web/src/pageVersion.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const PAGE_BUILD_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pageBuild.js');

async function commit(cwd, file, text) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

/** A checkout that looks like the app, with node_modules (so only a changed package-lock.json asks for npm install). */
async function appCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-page-'));
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await commit(dir, 'web/index.html', '<!doctype html><html><head></head><body><div id="root"></div></body></html>\n');
  await commit(dir, 'web/src/main.jsx', 'console.log(1);\n');
  await commit(dir, 'vite.config.js', 'export default {};\n');
  await commit(dir, 'package.json', '{"name":"app"}\n');
  await commit(dir, 'package-lock.json', '{"lockfileVersion":3}\n');
  await commit(dir, 'server/index.js', 'const server = 1;\n');
  fs.mkdirSync(path.join(dir, 'node_modules'));
  return dir;
}

/** A stand-in for `npx vite build`: writes the page and its build-info.json, and notes that it ran. */
function standInBuild(dir, { fail = false } = {}) {
  const name = `standin-${fail ? 'failing' : 'build'}-${Math.random().toString(36).slice(2)}`;
  const ran = path.join(dir, `${name}.runs`);
  const script = path.join(dir, `${name}.mjs`);
  fs.writeFileSync(script, `
import fs from 'node:fs';
import path from 'node:path';
const { pageBuildInfo, BUILD_INFO } = await import(${JSON.stringify(PAGE_BUILD_JS)});
fs.appendFileSync(${JSON.stringify(ran)}, 'build\\n');
if (${fail}) process.exit(1);
const dist = path.join(process.cwd(), 'dist');
fs.mkdirSync(dist, { recursive: true });
fs.copyFileSync(path.join(process.cwd(), 'web', 'index.html'), path.join(dist, 'index.html'));
fs.writeFileSync(path.join(dist, BUILD_INFO), JSON.stringify(await pageBuildInfo(process.cwd())));
`);
  const asked = [];
  return {
    commands: (state) => {
      asked.push(state);
      return [[process.execPath, [script]]];
    },
    runs: () => (fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean).length : 0),
    asked,
  };
}

test('a missing page is built before it is served, and noted as built from the commit the app runs', async () => {
  const dir = await appCopy();
  try {
    assert.equal((await pageState(dir)).status, 'missing');
    const build = standInBuild(dir);
    const lines = [];
    const r = await ensurePage(dir, { commands: build.commands, stdio: 'ignore', log: (l) => lines.push(l) });
    assert.equal(r.ok, true);
    assert.equal(r.rebuilt, true);
    assert.equal(r.status, 'fresh');
    assert.equal(build.runs(), 1);
    const head = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'dist', BUILD_INFO), 'utf8')).commit, head);
    // Both what happened and why are in the app log.
    assert.match(lines.join('\n'), /has not been built yet; building it again/);
    assert.match(lines.join('\n'), /was built again/);

    // Started again on the same version: nothing to build.
    const again = await ensurePage(dir, { commands: build.commands, stdio: 'ignore', log: () => {} });
    assert.equal(again.ok, true);
    assert.equal(again.rebuilt, false);
    assert.equal(build.runs(), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a new commit that changes only the server keeps the page; one that changes the page builds it again', async () => {
  const dir = await appCopy();
  try {
    const build = standInBuild(dir);
    await ensurePage(dir, { commands: build.commands, stdio: 'ignore', log: () => {} });
    assert.equal(build.runs(), 1);

    await commit(dir, 'server/index.js', 'const server = 2;\n');
    assert.equal((await pageState(dir)).status, 'fresh');
    await ensurePage(dir, { commands: build.commands, stdio: 'ignore', log: () => {} });
    assert.equal(build.runs(), 1, 'a server-only change needs no new page');

    // As after "Update app" on a copy whose main moved on: the server runs the new commit, dist/ is from the old one.
    await commit(dir, 'web/src/main.jsx', 'console.log("chat-context msg-details");\n');
    const stale = await pageState(dir);
    assert.equal(stale.status, 'stale');
    assert.equal(stale.needsInstall, false, 'package-lock.json did not change');
    const lines = [];
    const r = await ensurePage(dir, { commands: build.commands, stdio: 'ignore', log: (l) => lines.push(l) });
    assert.equal(r.rebuilt, true);
    assert.equal(build.runs(), 2);
    assert.equal(build.asked.at(-1).needsInstall, false);
    assert.match(lines[0], /web page was built from [0-9a-f]{7}, but the app runs [0-9a-f]{7} with other page sources/);
    assert.equal((await pageState(dir)).status, 'fresh');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a changed package-lock.json, or no node_modules, asks for npm install before the build', async () => {
  const dir = await appCopy();
  try {
    const build = standInBuild(dir);
    await ensurePage(dir, { commands: build.commands, stdio: 'ignore', log: () => {} });
    await commit(dir, 'package-lock.json', '{"lockfileVersion":3,"packages":{"x":{}}}\n');
    const s = await pageState(dir);
    assert.equal(s.status, 'stale');
    assert.equal(s.needsInstall, true);
    await ensurePage(dir, { commands: build.commands, stdio: 'ignore', log: () => {} });
    assert.equal(build.asked.at(-1).needsInstall, true);
    assert.equal((await pageState(dir)).needsInstall, false);

    fs.rmSync(path.join(dir, 'node_modules'), { recursive: true });
    assert.equal((await pageState(dir)).needsInstall, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page is built exactly once: npm install skips "prepare", then a single vite build', () => {
  const name = (cmd) => path.basename(cmd).replace(/\.cmd$/, '');
  const withInstall = buildCommands({ install: true });
  assert.deepEqual(withInstall.map(([cmd]) => name(cmd)), ['npm', 'npx']);
  assert.equal(withInstall[0][1][0], 'install');
  assert.ok(withInstall[0][1].includes('--ignore-scripts'), 'npm install must not build the page through "prepare"');
  assert.deepEqual(withInstall[1][1].slice(0, 2), ['vite', 'build']);
  const without = buildCommands();
  assert.deepEqual(without.map(([cmd, args]) => [name(cmd), ...args.slice(0, 2)]), [['npx', 'vite', 'build']]);

  // The fix shown to the person builds once too.
  assert.match(FIX_COMMAND, /^npm install --ignore-scripts && npx vite build$/);
  assert.equal(FIX_COMMAND.match(/vite build/g).length, 1);
});

test('ensurePage runs every command it is given, in order, and stops at the first that fails', async () => {
  const dir = await appCopy();
  try {
    const log = path.join(dir, 'steps.log');
    const step = (name, code = 0) => [process.execPath, ['-e', `require('fs').appendFileSync(${JSON.stringify(log)}, '${name}\\n'); process.exit(${code})`]];
    const build = standInBuild(dir);
    const [buildStep] = build.commands({});
    const r = await ensurePage(dir, { commands: () => [step('install'), buildStep], stdio: 'ignore', log: () => {} });
    assert.equal(r.ok, true);
    assert.deepEqual(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean), ['install']);
    assert.equal(build.runs(), 1, 'the build runs once, after the install');

    await commit(dir, 'web/src/main.jsx', 'console.log(3);\n');
    const failed = await ensurePage(dir, { commands: () => [step('broken install', 1), buildStep], stdio: 'ignore', log: () => {} });
    assert.equal(failed.ok, false);
    assert.equal(build.runs(), 1, 'no build after a failed install');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a page built by a version that did not note what it was built from counts as stale', async () => {
  const dir = await appCopy();
  try {
    fs.mkdirSync(path.join(dir, 'dist'));
    fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<html><body></body></html>');
    const s = await pageState(dir);
    assert.equal(s.status, 'stale');
    assert.equal(s.built, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when building again fails, the page is served with a banner saying it is older than the app, and the fix', async () => {
  const dir = await appCopy();
  try {
    await ensurePage(dir, { commands: standInBuild(dir).commands, stdio: 'ignore', log: () => {} });
    await commit(dir, 'web/src/main.jsx', 'console.log(2);\n');
    const failing = standInBuild(dir, { fail: true });
    const lines = [];
    const r = await ensurePage(dir, { commands: failing.commands, stdio: 'ignore', log: (l) => lines.push(l) });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'stale');
    assert.match(lines.at(-1), /could not be built again, so it is older than the app/);
    assert.ok(lines.at(-1).includes(FIX_COMMAND));

    const html = fs.readFileSync(path.join(dir, 'dist', 'index.html'), 'utf8');
    const served = pageHtml(html, r, dir);
    assert.match(served, /<body><style>\.stale-page-banner/);
    assert.match(served, /This page is older than the app \(built from [0-9a-f]{7}, the app runs [0-9a-f]{7}\)/);
    assert.ok(served.includes(`<code>${dir}</code>: <code>${FIX_COMMAND.replace(/&/g, '&amp;')}</code>`));
    assert.ok(served.includes('<div id="root"></div>'), 'the page itself is still there under the banner');

    // An earlier try failed just now (the `branch-space` command): only looked at, not built again.
    const looked = await ensurePage(dir, { commands: failing.commands, stdio: 'ignore', log: () => {}, rebuild: false });
    assert.equal(looked.ok, false);
    assert.equal(failing.runs(), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the banner and the page as served', () => {
  const problem = { ok: false, status: 'missing', built: null, running: { commit: 'abcdef1234' } };
  const plain = pageHtml(null, problem, '/home/me/app <x>');
  assert.match(plain, /^<!doctype html>/);
  assert.match(plain, /Branch Space&#39;s web page hasn&#39;t been built, and building it again failed/);
  assert.ok(plain.includes('/home/me/app &lt;x&gt;'), 'the folder is escaped');
  // A page that is fine (or couldn't be checked) is sent as it is.
  assert.equal(pageHtml('<html><body>x</body></html>', { ok: true }, '/a'), '<html><body>x</body></html>');
  assert.equal(pageHtml('<html><body>x</body></html>', null, '/a'), '<html><body>x</body></html>');
  assert.match(staleBanner({ status: 'stale', built: null, running: { commit: '1234567890' } }, '/a'), /built by an older version, the app runs 1234567/);
});

test('a copy that is not a git checkout serves its page as it is', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-page-nogit-'));
  try {
    fs.mkdirSync(path.join(dir, 'dist'));
    fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<html></html>');
    const r = await ensurePage(dir, { commands: () => assert.fail('nothing to build'), log: () => {} });
    assert.equal(r.ok, true);
    assert.equal(r.status, 'unknown');
    assert.match((await pageBuildInfo(dir)).id, /^t/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page build the server names is read again when the page is built again', async () => {
  const dir = await appCopy();
  try {
    const read = pageBuildReader(path.join(dir, 'dist'));
    assert.equal(read(), null);
    await ensurePage(dir, { commands: standInBuild(dir).commands, stdio: 'ignore', log: () => {} });
    const first = read();
    assert.match(first, /^[0-9a-f]{12}$/);
    await commit(dir, 'web/src/main.jsx', 'console.log(3);\n');
    // (A new mtime even on a file system that keeps whole seconds.)
    const info = path.join(dir, 'dist', BUILD_INFO);
    await ensurePage(dir, { commands: standInBuild(dir).commands, stdio: 'ignore', log: () => {} });
    fs.utimesSync(info, new Date(), new Date(Date.now() + 5000));
    assert.notEqual(read(), first);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('work in progress on the page counts in its build id, so open pages notice a build of it too', async () => {
  const dir = await appCopy();
  try {
    const clean = await pageBuildInfo(dir);
    assert.equal(clean.id, clean.sources);
    fs.writeFileSync(path.join(dir, 'web', 'src', 'main.jsx'), 'console.log("not committed");\n');
    const dirty = await pageBuildInfo(dir);
    assert.equal(dirty.sources, clean.sources);
    assert.notEqual(dirty.id, clean.id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- a page left open after an update (web/src/pageVersion.js) ----------------------------------------------------

test('an open page reloads when the server serves another build, and offers to while something is typed', () => {
  assert.equal(pageVersionAction({ loaded: 'aaa', served: 'aaa' }), 'none');
  assert.equal(pageVersionAction({ loaded: 'aaa', served: 'bbb' }), 'reload');
  assert.equal(pageVersionAction({ loaded: 'aaa', served: 'bbb', typing: true }), 'offer');
  // Already reloaded for that build and still old (say a cached page): offer, never reload again and again.
  assert.equal(pageVersionAction({ loaded: 'aaa', served: 'bbb', triedFor: 'bbb' }), 'offer');
  assert.equal(pageVersionAction({ loaded: 'aaa', served: 'ccc', triedFor: 'bbb' }), 'reload');
  // The Vite dev page (no build of its own), or a server that doesn't say: nothing.
  assert.equal(pageVersionAction({ loaded: null, served: 'bbb' }), 'none');
  assert.equal(pageVersionAction({ loaded: 'aaa', served: null }), 'none');
});

test('what counts as something typed that a reload would lose', () => {
  const doc = ({ active = null, textareas = [] } = {}) => ({ activeElement: active, querySelectorAll: () => textareas.map((value) => ({ value })) });
  assert.equal(somethingTyped(doc()), false);
  assert.equal(somethingTyped(doc({ textareas: ['', '  '] })), false);
  assert.equal(somethingTyped(doc({ textareas: ['half a message'] })), true);
  assert.equal(somethingTyped(doc({ active: { tagName: 'INPUT', type: 'text' } })), true);
  assert.equal(somethingTyped(doc({ active: { tagName: 'INPUT', type: 'checkbox' } })), false);
  assert.equal(somethingTyped(doc({ active: { tagName: 'BUTTON' } })), false);
  assert.equal(somethingTyped(doc({ active: { tagName: 'DIV', isContentEditable: true } })), true);
  assert.equal(somethingTyped(null), false);
});
