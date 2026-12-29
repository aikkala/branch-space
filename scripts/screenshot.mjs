#!/usr/bin/env node
// Take a screenshot of a web page (usually a test server) in a headless browser of its own.
//
//   node scripts/screenshot.mjs <url> <out.png> [--width 1400] [--height 1000] [--wait 1000]
//                               [--click "<button text>"] [--eval "<js>"] [--timeout 60000] [--touch] [--theme <id>]
//                               [--scale 2] [--init "<js>"]
//
// --touch makes the page see a phone's touch screen (no mouse), so the app's touch-only phone styles apply too.
// --click and --eval may be given more than once; they run in the order given, each followed by --wait ms.
// --click presses the first visible button, link or tab whose text is (or else starts with) the given text.
// --eval runs JavaScript in the page (awaited if it returns a promise), e.g. to scroll to an element.
// --theme shows the page in that theme (web/src/themes.js): it is put in the fresh profile's localStorage before the
// page's own scripts run, as if chosen in Settings.
// --init runs JavaScript in the page before any of its own scripts (may be given more than once), e.g. to put sample
// state into the page's answers from the server (the phone tour's "Trying …" chip, see TRYING_SAMPLE there).
// --scale is the device scale factor (default 1): --scale 2 takes a picture twice as wide and high, as on a HiDPI screen,
// with the page laid out at --width x --height.
//
// Safety: it always starts its own headless Chrome/Chromium with a fresh temporary profile and
// --remote-debugging-port=0, reads the port the browser really got from DevToolsActivePort in that profile, and
// opens a new tab of its own there. It never uses a fixed port or connects to a browser it didn't start (which may
// be the person's own), and has no fallback: if its browser doesn't start, it stops with an error. The browser is
// killed and the profile removed when it ends, also on errors and timeouts.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

export const BROWSERS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];

const USAGE = 'Usage: node scripts/screenshot.mjs <url> <out.png> [--width 1400] [--height 1000] [--wait 1000] ' +
  '[--click "<button text>"] [--eval "<js>"] [--timeout 60000] [--touch] [--theme <id>] [--scale 2] [--init "<js>"]';

/** The command line as { url, out, width, height, wait, timeout, touch, theme, scale, init: [js], steps: [{ click } | { eval }] }; throws on mistakes. */
export function parseArgs(argv) {
  const opts = { width: 1400, height: 1000, wait: 1000, timeout: 60000, touch: false, scale: 1, init: [], steps: [] };
  const plain = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { plain.push(a); continue; }
    if (a === '--touch') { opts.touch = true; continue; }
    const [name, inline] = a.slice(2).split(/=(.*)/s, 2);
    const value = inline ?? argv[++i];
    if (value === undefined) throw new Error(`--${name} needs a value. ${USAGE}`);
    if (['width', 'height', 'wait', 'timeout'].includes(name)) {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0 || ((name === 'width' || name === 'height') && n === 0)) throw new Error(`--${name} must be a whole number, got "${value}".`);
      opts[name] = n;
    } else if (name === 'scale') {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0 || n > 4) throw new Error(`--scale must be a number above 0 and at most 4, got "${value}".`);
      opts.scale = n;
    } else if (name === 'click') opts.steps.push({ click: value });
    else if (name === 'eval') opts.steps.push({ eval: value });
    else if (name === 'theme') opts.theme = value;
    else if (name === 'init') opts.init.push(value);
    else throw new Error(`Unknown option --${name}. ${USAGE}`);
  }
  if (plain.length !== 2) throw new Error(USAGE);
  [opts.url, opts.out] = plain;
  if (!/^(https?|file):/i.test(opts.url)) throw new Error(`The address must start with http://, https:// or file://, got "${opts.url}".`);
  return opts;
}

/**
 * The port and browser path from a DevToolsActivePort file's text (first line the port, second the path of the
 * browser's DevTools socket), or null when it isn't (yet) a complete, sane file.
 */
export function parseActivePort(text) {
  const [first, second] = String(text ?? '').split(/\r?\n/);
  const port = Number(first?.trim());
  const wsPath = second?.trim();
  if (!/^\d+$/.test(first?.trim() ?? '') || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!wsPath || !/^\/devtools\/browser\/[\w-]+$/.test(wsPath)) return null;
  return { port, wsPath };
}

/** Wait for DevToolsActivePort in `profile`; rejects if it doesn't appear in `timeout` ms or `stopped()` says the browser ended. */
export async function waitForActivePort(profile, { timeout = 15000, interval = 100, stopped = () => null } = {}) {
  const file = path.join(profile, 'DevToolsActivePort');
  const until = Date.now() + timeout;
  for (;;) {
    const why = stopped();
    if (why) throw new Error(`The browser stopped before it was ready (${why}).`);
    let text = null;
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* not there yet */ }
    const found = text && parseActivePort(text);
    if (found) return found;
    if (Date.now() >= until) throw new Error(`The browser did not say which port it got within ${Math.round(timeout / 1000)} s (no usable ${file}); stopping.`);
    await new Promise((r) => setTimeout(r, interval));
  }
}

/** The first of BROWSERS found on `PATH` (a full path), or null. */
export function findBrowser({ PATH = process.env.PATH ?? '', names = BROWSERS } = {}) {
  for (const name of names) {
    for (const dir of PATH.split(path.delimiter).filter(Boolean)) {
      const file = path.join(dir, name);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch { /* not here */ }
    }
  }
  return null;
}

/** The browser's command line: headless, its own profile, a port the system picks. */
export function browserArgs(profile) {
  const args = [
    '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--mute-audio',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--password-store=basic',
  ];
  if (process.getuid?.() === 0) args.push('--no-sandbox');
  return [...args, 'about:blank'];
}

/** A small Chrome DevTools Protocol client over one WebSocket (flat sessions). */
class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 });
    this.next = 1;
    this.pending = new Map();
    this.waiters = [];
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, method } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        this.waiters = this.waiters.filter((w) => !(w.method === msg.method && w.sessionId === msg.sessionId && (w.resolve(msg.params), true)));
      }
    });
    const fail = (err) => {
      for (const { reject } of this.pending.values()) reject(err);
      this.pending.clear();
    };
    this.ws.on('close', () => fail(new Error('The connection to the browser closed.')));
    this.ws.on('error', (err) => fail(err));
    this.open = new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  once(method, sessionId) {
    return new Promise((resolve) => this.waiters.push({ method, sessionId, resolve }));
  }

  close() {
    try { this.ws.terminate(); } catch { /* already gone */ }
  }
}

// Runs in the page: press the first visible button-like element with this text (exact, else starting with it).
const CLICK = `(text) => {
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const want = norm(text);
  const all = [...document.querySelectorAll('button, a, summary, [role=button], [role=tab], [role=menuitem], input[type=button], input[type=submit], label')]
    .filter((el) => el.getClientRects().length);
  const label = (el) => norm(el.innerText || el.value || el.getAttribute('aria-label') || el.title);
  const el = all.find((e) => label(e) === want) || all.find((e) => label(e).startsWith(want));
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  el.click();
  return true;
}`;

async function evaluate(cdp, session, expression) {
  const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
  if (exceptionDetails) throw new Error(`The page's JavaScript failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  return result?.value;
}

/**
 * Start the browser, take the screenshot, and always clean up. Resolves to the screenshot's path. `opts.measure`
 * (optional, for scripts such as phone-tour.mjs): JavaScript run in the page just before the picture is taken, whose
 * value is passed to `onMeasure`.
 */
export async function screenshot(opts, { log = (s) => process.stderr.write(`${s}\n`), onMeasure = () => {} } = {}) {
  const exe = findBrowser();
  if (!exe) throw new Error(`No Chrome or Chromium found (looked for ${BROWSERS.join(', ')} on the PATH).`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'screenshot-profile-'));
  let child = null;
  let ended = null;
  let cdp = null;
  let timer = null;
  const cleanup = () => {
    cdp?.close();
    if (child && ended === null) {
      // Its own process group (detached), so the browser's helper processes go too.
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
    }
  };
  const onSignal = () => { cleanup(); removeProfile(profile); process.exit(130); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const work = (async () => {
      child = spawn(exe, browserArgs(profile), { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
      child.on('exit', (code, signal) => { ended = signal ?? `exit code ${code}`; });
      child.on('error', (err) => { ended = err.message; });
      let active;
      try {
        active = await waitForActivePort(profile, { stopped: () => ended });
      } catch (err) {
        throw new Error(`${err.message}${stderr.trim() ? `\nBrowser said: ${stderr.trim().split('\n').slice(-3).join('\n')}` : ''}`);
      }
      cdp = new Cdp(`ws://127.0.0.1:${active.port}${active.wsPath}`);
      await cdp.open;
      // A tab of its own, never one that is already there.
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId: s } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      await cdp.send('Page.enable', {}, s);
      await cdp.send('Runtime.enable', {}, s);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: opts.width, height: opts.height, deviceScaleFactor: opts.scale ?? 1, mobile: !!opts.touch }, s);
      // A phone's screen: touch, no mouse, so (pointer: coarse) and (hover: none) match as they do on a phone.
      if (opts.touch) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s);
      // The theme to show, set where the page looks for it (themes.js) before any of its own scripts run.
      if (opts.theme) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: themeScript(opts.theme) }, s);
      // Scripts asked for with --init (or `init` from the tour), also before the page's own.
      for (const source of [opts.init ?? []].flat()) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source }, s);
      const loaded = cdp.once('Page.loadEventFired', s);
      const nav = await cdp.send('Page.navigate', { url: opts.url }, s);
      if (nav.errorText) throw new Error(`Could not open ${opts.url}: ${nav.errorText}`);
      await loaded;
      await sleep(opts.wait);
      for (const step of opts.steps) {
        if (step.click !== undefined) {
          const ok = await evaluate(cdp, s, `(${CLICK})(${JSON.stringify(step.click)})`);
          if (!ok) throw new Error(`Nothing to click with the text "${step.click}".`);
          log(`Clicked "${step.click}".`);
        } else {
          await evaluate(cdp, s, step.eval);
          log('Ran the JavaScript.');
        }
        await sleep(opts.wait);
      }
      if (opts.measure) onMeasure(await evaluate(cdp, s, opts.measure));
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, s);
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(opts.out, Buffer.from(data, 'base64'));
      return path.resolve(opts.out);
    })();
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Gave up after ${Math.round(opts.timeout / 1000)} s.`)), opts.timeout);
    });
    work.catch(() => {}); // its failure is reported through the race below
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    cleanup();
    await waitForExit(child, () => ended !== null);
    removeProfile(profile);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The script that makes a page open in this theme: the choice Settings keeps (themes.js), in this fresh profile only. */
export const themeScript = (id) => `try { localStorage.setItem('branch-space:theme', ${JSON.stringify(String(id))}); } catch {}`;

async function waitForExit(child, done) {
  for (let i = 0; child && !done() && i < 50; i++) await sleep(100);
}

/** Remove the temporary profile (the browser may still be letting go of files, so try a few times). */
export function removeProfile(profile) {
  if (!path.basename(profile).startsWith('screenshot-profile-')) return; // only ever our own temporary folders
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  screenshot(opts).then(
    (file) => { console.log(`Saved ${file}`); process.exit(0); },
    (err) => { console.error(`Screenshot failed: ${err.message}`); process.exit(1); },
  );
}
