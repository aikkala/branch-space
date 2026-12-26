// The built web page (dist/) and the version of the app it was built from.
//
// The server has no build step, so a restart runs new server code at once, but the page in dist/ only changes when it
// is built again. Each build writes dist/build-info.json (a Vite plugin in vite.config.js, see pageBuildInfo): the
// commit it was built from and a fingerprint of the page's sources at that commit. When the server starts (see
// ensurePage, called from server/index.js and from bin/branch-space.js before a "Restart to use the new version"), it
// compares that with the commit it runs: a page that is missing, or built from other page sources, is built again
// before it is served. If that fails, the page is served with a banner saying it is older than the app, with the
// command that fixes it (see pageHtml).
//
// Pages already open keep the JavaScript they loaded. Every /api answer names the page build the server now serves
// (PAGE_HEADER); web/src/pageVersion.js compares it with its own and reloads, or offers to.

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** The file in dist/ that says what the page was built from. */
export const BUILD_INFO = 'build-info.json';
/** What the page is built from. A page built from another commit with none of these changed is the same page. */
export const PAGE_SOURCES = ['web', 'vite.config.js', 'package.json', 'package-lock.json'];
/** The /api answers' header that names the page build the server serves (see web/src/pageVersion.js). */
export const PAGE_HEADER = 'X-Branch-Space-Page';
/** What to run by hand when the page couldn't be built again. */
export const FIX_COMMAND = 'npm install --ignore-scripts && npx vite build';

const hash = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);

function gitOut(appDir, args) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: appDir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

/**
 * The page's sources at `rev` in the checkout `appDir`: { commit, sources, lock }. `sources` fingerprints the files
 * the page is built from (PAGE_SOURCES), `lock` the package-lock.json alone (when it changes, `npm install` runs
 * first). Null when `appDir` isn't a git checkout (then nothing can be compared).
 */
export async function pageSources(appDir, rev = 'HEAD') {
  const commit = (await gitOut(appDir, ['rev-parse', '--verify', '-q', `${rev}^{commit}`]))?.trim();
  if (!commit) return null;
  const tree = (await gitOut(appDir, ['ls-tree', commit, '--', ...PAGE_SOURCES])) ?? '';
  const lockLine = tree.split('\n').find((l) => l.endsWith('\tpackage-lock.json')) ?? '';
  return { commit, sources: hash(tree), lock: lockLine ? hash(lockLine) : null };
}

/**
 * What a build of the page in `appDir` writes to dist/build-info.json: its sources at HEAD (see pageSources), when it
 * was built, and `id`, the page build open pages compare (web/src/pageVersion.js). Changes not committed yet to the
 * page's sources count in `id` too, so pages also notice a build of work in progress.
 */
export async function pageBuildInfo(appDir, { now = Date.now() } = {}) {
  const at = await pageSources(appDir);
  const builtAt = new Date(now).toISOString();
  if (!at) return { commit: null, sources: null, lock: null, id: `t${now.toString(36)}`, builtAt };
  const diff = (await gitOut(appDir, ['diff', 'HEAD', '--no-ext-diff', '--', ...PAGE_SOURCES])) ?? '';
  return { ...at, id: diff ? hash(`${at.sources}\n${diff}`) : at.sources, builtAt };
}

/** dist/build-info.json in `distDir`, or null when there is none (or it can't be read). */
export function readBuildInfo(distDir) {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(distDir, BUILD_INFO), 'utf8'));
    return info && typeof info === 'object' ? info : null;
  } catch {
    return null;
  }
}

/**
 * How the page in `distDir` (by default `appDir`/dist) stands with the app in `appDir`: { status, built, running,
 * needsInstall }.
 * - status 'fresh': built from the same page sources as the commit the app runs; 'stale': from others (or by a version
 *   that didn't note what it was built from); 'missing': not built; 'unknown': `appDir` isn't a git checkout.
 * - `built`: what build-info.json says (or null), `running`: pageSources of the commit the app runs.
 * - `needsInstall`: package-lock.json changed since the page was built (or node_modules is missing).
 */
export async function pageState(appDir, { distDir = path.join(appDir, 'dist') } = {}) {
  const built = readBuildInfo(distDir);
  const running = await pageSources(appDir);
  const needsInstall = !fs.existsSync(path.join(appDir, 'node_modules')) || (!!running && built?.lock !== running.lock);
  let status;
  if (!fs.existsSync(path.join(distDir, 'index.html'))) status = 'missing';
  else if (!running) status = 'unknown';
  else status = built?.sources && built.sources === running.sources ? 'fresh' : 'stale';
  return { status, built, running, needsInstall };
}

const short = (sha) => (sha ? String(sha).slice(0, 7) : null);

/** Why the page is built again, in a line for the app log. */
export function staleText(state) {
  if (state.status === 'missing') return 'the web page has not been built yet';
  const runs = short(state.running?.commit);
  return state.built?.commit
    ? `the web page was built from ${short(state.built.commit)}, but the app runs ${runs} with other page sources`
    : `the web page was built by an older version, which didn't note what it was built from (the app runs ${runs})`;
}

/**
 * The commands that build the page in `appDir`: `npm install --ignore-scripts` first when `install`, then
 * `npx vite build`. The install skips package.json's "prepare" (which would build the page too), so the page is built
 * exactly once, by the build that follows, as in scripts/install.sh and scripts/self-host.sh. That build also runs when
 * npm's ignore-scripts is set, so a page that doesn't build is always noticed.
 */
export function buildCommands({ install = false } = {}) {
  const win = process.platform === 'win32';
  return [
    ...(install ? [[win ? 'npm.cmd' : 'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error']]] : []),
    [win ? 'npx.cmd' : 'npx', ['vite', 'build', '--logLevel', 'warn']],
  ];
}

function runCommand([cmd, args], { cwd, stdio }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, stdio, env: { ...process.env, npm_config_update_notifier: 'false' }, shell: process.platform === 'win32' });
    } catch {
      return resolve(false);
    }
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}

/**
 * Make sure the page in `appDir`/dist is built from the version of the app that runs (see pageState): if it is
 * missing or stale, build it again, once (`npm install --ignore-scripts` first when package-lock.json changed, see
 * buildCommands). Says what happened with `log` (the app log). `commands(state)` gives the commands to run (tests use
 * a stand-in), `stdio` is passed to them. With `rebuild: false` it only looks (when an earlier try already failed).
 *
 * Resolves to { ok, status, rebuilt, built, running }: `ok` false means the page is still missing or older than the
 * app (serve it with pageHtml's banner).
 */
export async function ensurePage(appDir, {
  distDir = path.join(appDir, 'dist'),
  commands = (state) => buildCommands({ install: state.needsInstall }),
  stdio = 'inherit',
  log = console.log,
  rebuild = true,
} = {}) {
  let state = await pageState(appDir, { distDir });
  if (state.status === 'fresh' || state.status === 'unknown') return { ok: true, rebuilt: false, ...state };
  if (!rebuild) return { ok: false, rebuilt: false, ...state };
  log(`branch-space: ${staleText(state)}; building it again…`);
  let ran = true;
  for (const command of commands(state)) {
    ran = await runCommand(command, { cwd: appDir, stdio });
    if (!ran) break;
  }
  state = await pageState(appDir, { distDir });
  if (ran && (state.status === 'fresh' || state.status === 'unknown')) {
    log(`branch-space: the web page was built again (from ${short(state.running?.commit) ?? 'this copy'}).`);
    return { ok: true, rebuilt: true, ...state };
  }
  log(`branch-space: the web page could not be built again, so it is older than the app. To fix it, run in ${appDir}: ${FIX_COMMAND}`);
  return { ok: false, rebuilt: false, ...state };
}

/**
 * The page build to name in PAGE_HEADER: build-info.json's `id` in `distDir`, read again only when the file changed
 * (the page may be built again while the server runs).
 */
export function pageBuildReader(distDir) {
  let seen = { mtime: -1, id: null };
  return () => {
    let mtime;
    try {
      mtime = fs.statSync(path.join(distDir, BUILD_INFO)).mtimeMs;
    } catch {
      return null;
    }
    if (mtime !== seen.mtime) seen = { mtime, id: readBuildInfo(distDir)?.id ?? null };
    return seen.id;
  };
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * The banner for a page older than the app (`problem`: ensurePage's answer, `appDir` where to run the fix). Its
 * styles come with it: the old page's stylesheet doesn't know them. The colours are styles.css's warning variables
 * (with their values as fallbacks, for a page built before they existed).
 */
export function staleBanner(problem, appDir) {
  const what = problem.status === 'missing'
    ? "Branch Space's web page hasn't been built"
    : `This page is older than the app${problem.built?.commit ? ` (built from ${short(problem.built.commit)}` : ' (built by an older version'}${problem.running?.commit ? `, the app runs ${short(problem.running.commit)})` : ')'}`;
  return (
    '<style>.stale-page-banner{position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:8px 14px;' +
    'font:13px/1.4 system-ui,sans-serif;background:var(--c-warning,#fbbf24);color:var(--c-warning-ink,#1a1b26)}' +
    '.stale-page-banner code{font-family:ui-monospace,monospace;user-select:all}' +
    '.stale-page-banner button{float:right;margin:-4px -6px 0 8px;min-width:32px;min-height:32px;font-size:16px;' +
    'background:transparent;border:none;color:inherit;cursor:pointer}</style>' +
    '<div class="stale-page-banner" role="alert">' +
    '<button type="button" title="Hide this message" aria-label="Hide" onclick="this.parentNode.remove()">×</button>' +
    `${escapeHtml(what)}, and building it again failed (see Settings → App → App log). ` +
    `To fix it, run in <code>${escapeHtml(appDir)}</code>: <code>${escapeHtml(FIX_COMMAND)}</code>, then reload this page.</div>`
  );
}

/**
 * The page's HTML to send: dist/index.html (`html`) as it is, or with staleBanner when `problem` says the page is
 * older than the app. With no index.html at all, a plain page with the banner alone.
 */
export function pageHtml(html, problem, appDir) {
  if (!problem || problem.ok) return html;
  const banner = staleBanner(problem, appDir);
  if (!html) return `<!doctype html><html lang="en"><head><meta charset="UTF-8"><title>Branch Space</title></head><body>${banner}</body></html>`;
  return /<body[^>]*>/i.test(html) ? html.replace(/<body[^>]*>/i, (tag) => `${tag}${banner}`) : `${banner}${html}`;
}
