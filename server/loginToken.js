import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pairLogins } from './pairLogin.js';

// Branch Space's login token. The server listens on 127.0.0.1, which every user account on the computer can reach, so
// the Host and Origin checks (requestGuard.js) alone would let another account's programs use it as the person. Every
// request (and live-updates WebSocket) must therefore carry a random token kept in <home>/token, which only the person
// can read (0600, in a 0700 folder; see docs/security.md):
//
// - The page: the address the `branch-space` command prints (and opens) ends in ?token=…. The server keeps it in an
//   HttpOnly, SameSite=Strict cookie and sends the browser on to the same address without it. A page opened without
//   the cookie (another browser, a phone) gets a small login page where the token, or that whole address, can be pasted.
// - Programs (the `branch-space` command, --stop, the phone tour): `Authorization: Bearer <token>`, read from the file.
//   The command only sends it to a copy that first proved it knows the token (see proofFor), so another account
//   listening on a port Branch Space usually takes can't collect it.
//
// The token is read again whenever the file changes: writing a new one there (or deleting it, and restarting) logs every
// browser out at once.

/** The file in Branch Space's home folder holding the token. */
export const TOKEN_FILE = 'token';

/** The name of the cookie holding the token for the server on `port`. (Cookies aren't kept apart by port, so a test copy on another port needs its own.) */
export const cookieName = (port) => `branch_space_token_${Number(port) || 0}`;

// (Browsers keep a cookie for at most 400 days, RFC 6265bis; the cookie is set again as it's used, see renewCookies.)
const COOKIE_DAYS = 400;
// How long the marker that the login cookie was set lately lasts: the cookie is renewed at most this often per browser.
const RENEW_SECONDS = 86400;
const VALID = /^[A-Za-z0-9_-]{20,200}$/;

/** A new random token: 32 random bytes, URL-safe. */
export const newToken = () => crypto.randomBytes(32).toString('base64url');

/** The token in `<home>/token`, or null when there is none (or the file holds no token). */
export function readToken(home) {
  try {
    const t = fs.readFileSync(path.join(home, TOKEN_FILE), 'utf8').trim();
    return VALID.test(t) ? t : null;
  } catch {
    return null;
  }
}

/**
 * The token in `<home>/token`, made first when there is none. The file is made readable by its owner only (0600), also
 * when it was looser; two programs making it at once end up with the same one.
 */
export function ensureToken(home, { platform = process.platform } = {}) {
  const file = path.join(home, TOKEN_FILE);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const found = readToken(home);
  if (found) {
    if (platform !== 'win32') {
      try {
        if ((fs.statSync(file).mode & 0o077) !== 0) fs.chmodSync(file, 0o600);
      } catch {
        /* read it anyway */
      }
    }
    return found;
  }
  const token = newToken();
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(temp, `${token}\n`, { mode: 0o600 });
  try {
    if (fs.existsSync(file)) {
      // (A file that holds no token: replaced.)
      fs.renameSync(temp, file);
      return token;
    }
    try {
      fs.linkSync(temp, file); // (fails when another program made one a moment earlier: then that one counts)
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return readToken(home) ?? token;
}

/** The token of the home folder `home`, made when missing and read again whenever the file changes. */
export function tokenFrom(home) {
  const file = path.join(home, TOKEN_FILE);
  let seen = null;
  let token = null;
  return {
    file,
    current() {
      let stamp = null;
      try {
        const st = fs.statSync(file);
        stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
      } catch {
        /* made below */
      }
      if (!stamp || stamp !== seen || !token) {
        token = ensureToken(home);
        try {
          const st = fs.statSync(file);
          seen = `${st.mtimeMs}:${st.size}:${st.ino}`;
        } catch {
          seen = null;
        }
      }
      return token;
    },
  };
}

/** Whether `given` is `token`, compared in constant time. */
export function sameToken(given, token) {
  if (!given || !token) return false;
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(token)).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * What the server on `port` answers to the challenge `challenge` to show it knows `token`, without giving it away. The
 * port is part of it, so a program on another port can't pass on the real server's answer as its own.
 */
export function proofFor(token, challenge, port) {
  return crypto.createHmac('sha256', String(token)).update(`branch-space:${Number(port) || 0}:${challenge}`).digest('hex');
}

/** The cookies in a Cookie header, by name. */
export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at < 1) continue;
    const name = part.slice(0, at).trim();
    if (!(name in out)) out[name] = part.slice(at + 1).trim();
  }
  return out;
}

/** The name of the cookie saying the login cookie for the server on `port` was set within the last day (see renewCookies). */
export const freshName = (port) => `branch_space_fresh_${Number(port) || 0}`;

/** The token request headers `headers` carry, for the server on `port`: `Authorization: Bearer …`, or its cookie. */
export function presentedToken(headers = {}, port) {
  const auth = /^Bearer\s+(\S+)\s*$/i.exec(String(headers.authorization ?? ''));
  if (auth) return auth[1];
  return parseCookies(headers.cookie)[cookieName(port)] ?? null;
}

/** `url` with the token in it (?token=…), as the `branch-space` command prints and opens it. */
export function withToken(url, token) {
  if (!token) return url;
  const u = new URL(url);
  u.searchParams.set('token', token);
  return u.href;
}

/** The Set-Cookie value keeping `token` for the server on `port`; `secure` when the page was reached over https. */
export function tokenCookie(token, port, { secure = false } = {}) {
  return `${cookieName(port)}=${token}; Path=/; Max-Age=${COOKIE_DAYS * 86400}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

/**
 * The Set-Cookie values logging a browser in to the server on `port`: the token cookie (see tokenCookie) and a short-lived
 * marker that it was just set, so a page load renews it again only once the marker is gone (at most once a day).
 */
export function loginCookies(token, port, { secure = false } = {}) {
  return [tokenCookie(token, port, { secure }), `${freshName(port)}=1; Path=/; Max-Age=${RENEW_SECONDS}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`];
}

/** Whether request `req` reached the server over https (through a proxy, such as `tailscale serve`). */
const overHttps = (req) => req.secure || /^https\b/i.test(String(req.headers['x-forwarded-proto'] ?? '')) || /^https:/i.test(String(req.headers.origin ?? ''));

/** `back` when it is an address on this server (a path, not another site's), else '/'. */
export function safeBack(back) {
  const s = String(back ?? '');
  return s.startsWith('/') && !s.startsWith('//') && !s.startsWith('/\\') && !/[\r\n]/.test(s) ? s : '/';
}

/** `originalUrl` (a path with its query) without its token (or one-time code). */
export function withoutToken(originalUrl) {
  const u = new URL(String(originalUrl ?? '/'), 'http://x');
  u.searchParams.delete('token');
  u.searchParams.delete('once');
  return `${u.pathname}${u.search}`;
}

/** How long a one-time code for opening the browser stays good. */
export const ONCE_MS = 60000;

/** How long a one-time code from Settings → App → Log in another device stays good: scanning a QR code takes longer. */
export const DEVICE_MS = 5 * 60000;

/** The token in pasted text: a bare token, or an address with ?token=… in it. */
export function tokenIn(text) {
  const s = String(text ?? '').trim();
  const m = /[?&]token=([A-Za-z0-9_-]+)/.exec(s);
  return m ? m[1] : s;
}

// Answered without the token: whether Branch Space runs here (the command looks for it before it has proved anything),
// the login itself, and what the browser fetches without its cookies (the icons, and the home-screen manifest).
const OPEN = [/^\/api\/hello$/, /^\/api\/login(\/check)?$/, /^\/api\/manifest$/, /^\/icons\/[\w.-]+$/, /^\/favicon\.ico$/];

/** Where the token file is, for the person: with ~ for their home folder. */
const shownFile = (file) => {
  const home = os.homedir();
  return home && file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file;
};

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * The login page: where the token goes when the page was opened without it. `wrong`: a token was given but isn't this
 * one; `used`: a one-time code was given that was used already or is too old.
 */
export function loginPage({ file, wrong = false, used = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Branch Space: log in</title>
<link rel="icon" href="/icons/icon.svg" type="image/svg+xml">
<style>
  :root { color-scheme: dark light; font-family: system-ui, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b1020; color: #e6e9f2; }
  main { max-width: 30rem; margin: 1.5rem; padding: 1.5rem; border-radius: 12px; background: rgba(255,255,255,0.05); }
  h1 { font-size: 1.2rem; margin: 0 0 0.75rem; }
  p { line-height: 1.45; margin: 0 0 0.75rem; }
  ul { line-height: 1.45; margin: 0 0 1rem; padding-left: 1.4rem; }
  li { margin: 0 0 0.6rem; }
  code { font-size: 0.95em; word-break: break-all; }
  .cmd { display: flex; align-items: center; gap: 0.5rem; margin: 0.4rem 0; padding: 0.35rem 0.35rem 0.35rem 0.6rem; border-radius: 6px; background: rgba(255,255,255,0.07); }
  .cmd code { flex: 1 1 auto; min-width: 0; }
  .cmd button { flex: none; padding: 0.45rem 0.8rem; font-size: 0.9rem; background: #3a4470; }
  form { display: flex; gap: 0.5rem; flex-wrap: wrap; }
  input { flex: 1 1 14rem; padding: 0.5rem; font: inherit; border-radius: 6px; border: 1px solid #4a5270; background: #121933; color: inherit; }
  button { padding: 0.5rem 1rem; font: inherit; border-radius: 6px; border: 0; background: #5b7cfa; color: #fff; cursor: pointer; }
  .wrong { color: #ffb4a8; }
  .pair { margin: 0 0 1.25rem; padding: 1rem; border-radius: 10px; background: rgba(91,124,250,0.14); text-align: center; }
  .pair h2 { font-size: 1rem; margin: 0 0 0.4rem; font-weight: 600; }
  .pair-code { margin: 0.2rem 0 0.7rem; font: 600 2.3rem/1.2 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: 0.1em; white-space: nowrap; user-select: all; }
  .pair-code.old { opacity: 0.4; text-decoration: line-through; }
  .pair-state { margin: 0; font-size: 0.9rem; opacity: 0.85; font-variant-numeric: tabular-nums; }
  @media (max-width: 360px) { .pair-code { font-size: 1.9rem; } }
  @media (prefers-color-scheme: light) {
    .pair { background: #e6ebfd; }
    body { background: #f3f5fb; color: #1b2033; }
    main { background: #fff; }
    .cmd { background: #eef0f8; }
    .cmd button { background: #5b6896; }
    input { background: #fff; border-color: #b8bfd6; }
    .wrong { color: #b3261e; }
  }
</style>
</head>
<body>
<main>
  <h1>Log in to Branch Space</h1>
  <p>Only browsers that know this computer's Branch Space token can use it, so other programs and other accounts on the computer can't drive Claude through it.</p>
  <section class="pair" id="pair" hidden>
    <h2>Log in with this code</h2>
    <p class="pair-code" id="pair-code" aria-label="Login code">…</p>
    <p>On a browser that's already logged in, open Settings → App → Log in another device and enter this code. Or on the computer Branch Space runs on, run <code id="pair-cli">branch-space --approve &lt;the code&gt;</code></p>
    <p class="pair-state" id="pair-state" role="status">Getting a code…</p>
  </section>
  <p id="ways">Any one of these:</p>
  <ul>
    <li>Scan a QR code: on a browser that's already logged in, open Settings → App → Log in another device → Show a QR code (or open its link here).</li>
    <li>Open the link the <code>branch-space</code> command printed in the terminal (it ends in <code>?token=…</code>).</li>
    <li>Paste the token below. Run this on the computer Branch Space runs on, and paste what it prints:
      <span class="cmd"><code id="cmd">${escapeHtml(`cat ${shownFile(file)}`)}</code><button type="button" id="copy" hidden>Copy</button></span>
    </li>
  </ul>
  <p class="wrong" id="wrong"${wrong ? '' : ' hidden'}>That isn't this Branch Space's token (it may have been changed). Try the address it printed last.</p>
  <p class="wrong"${used ? '' : ' hidden'}>This link logs in only once, and only for a short while (a minute from the command, 5 minutes from Settings → App → Log in another device). It was used already or is too old.</p>
  <form id="login">
    <input type="text" name="username" value="branch-space" autocomplete="username" hidden>
    <input id="token" type="password" name="token" autocomplete="current-password" placeholder="Token, or the whole address" aria-label="Login token" required>
    <button type="submit">Log in</button>
  </form>
</main>
<script>
  const copy = document.getElementById('copy');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    copy.hidden = false;
    copy.addEventListener('click', () => {
      navigator.clipboard.writeText(document.getElementById('cmd').textContent).then(
        () => { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1500); },
        () => { copy.hidden = true; }
      );
    });
  }
  const given = new URLSearchParams(location.search).get('back');
  const here = location.pathname.startsWith('/api/') ? '/' : location.pathname + location.search + location.hash;
  const raw = given ?? here;
  const back = raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\\\') ? raw : '/';
  // Logging in by a code (see server/pairLogin.js): this page asks for a pairing request, shows its code, asks every 2 s
  // whether a logged-in browser approved it, and goes on into the app once it has. A code that ran out (or was turned
  // down) is replaced by a new one, while the tab is shown. (Without JavaScript only the other ways below are there.)
  const pair = document.getElementById('pair');
  const codeEl = document.getElementById('pair-code');
  const stateEl = document.getElementById('pair-state');
  const cliEl = document.getElementById('pair-cli');
  pair.hidden = false;
  document.getElementById('ways').textContent = 'Or:';
  let ready = false;
  let asking = false;
  let done = false;
  let req = null;
  let note = '';
  let retryAt = 0;
  let tick = 0;
  const left = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const show = () => { if (req && !done) stateEl.textContent = (req.note ? req.note + ' ' : '') + 'Good for ' + left(req.until - Date.now()) + ' · waiting for approval'; };
  async function start() {
    if (asking || done) return;
    asking = true;
    req = null;
    try {
      const r = await fetch('/api/login/pair', { method: 'POST' });
      const s = await r.json().catch(() => ({}));
      if (!r.ok || !s.id) throw new Error(s.error || "Branch Space didn't give a code.");
      req = { id: s.id, until: Date.now() + s.ms, note };
      note = '';
      codeEl.textContent = s.code;
      cliEl.textContent = 'branch-space --approve ' + s.code;
      codeEl.classList.remove('old');
      show();
    } catch (e) {
      codeEl.classList.add('old');
      stateEl.textContent = (e && e.message && !/fetch|network/i.test(e.message) ? e.message : "Couldn't reach Branch Space.") + ' Trying again in 30 s.';
      retryAt = Date.now() + 30000;
    } finally {
      asking = false;
    }
  }
  async function poll() {
    const id = req && req.id;
    if (!id || done) return;
    try {
      const r = await fetch('/api/login/pair/' + encodeURIComponent(id), { cache: 'no-store' });
      const s = await r.json();
      if (!req || req.id !== id) return;
      if (s.state === 'approved') {
        done = true;
        stateEl.textContent = 'Approved: logging in…';
        location.replace(back);
      } else if (s.state === 'denied' || s.state === 'expired') {
        if (s.state === 'denied') note = 'That code was turned down on the other browser; this is a new one.';
        req = null;
        codeEl.classList.add('old');
      }
    } catch {
      /* asked again in 2 s */
    }
  }
  function step() {
    if (!ready || done) return;
    tick += 1;
    if (req && req.until <= Date.now()) {
      req = null;
      codeEl.classList.add('old');
    }
    if (!req) {
      if (document.hidden) stateEl.textContent = 'The code ran out. A new one comes when this tab is shown again.';
      else if (Date.now() >= retryAt) start();
      return;
    }
    show();
    if (tick % 2 === 0) poll();
  }
  setInterval(step, 1000);
  document.addEventListener('visibilitychange', step);
  // (A link from another site doesn't bring the SameSite=Strict cookie along; a request from this page does.)
  fetch('/api/login/check').then((r) => r.json()).then((s) => {
    if (s.loggedIn) location.replace(back);
    else { ready = true; start(); }
  }).catch(() => { ready = true; start(); });
  document.getElementById('login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: document.getElementById('token').value }) }).catch(() => null);
    if (res && res.ok) location.replace(back);
    else document.getElementById('wrong').hidden = false;
  });
</script>
</body>
</html>
`;
}

const NEEDS_TOKEN = 'Log in to Branch Space: open the address the branch-space command printed (it ends in ?token=), or log in at /api/login.';

/**
 * Express middleware letting through only requests that carry the login token (see the top of this file); `tokens`:
 * see tokenFrom, `port`: the port this server listens on (which cookie is its). A page address with ?token=… keeps the
 * token in the cookie and goes on to the same address without it; so does one with ?once=…, a one-time code. Sets
 * `req.loggedIn`. Also answers the login itself: GET /api/login (the login page), GET /api/login/check, POST /api/login
 * { token }, POST /api/login/once (with the token): { code }, good for one login within ONCE_MS, and POST
 * /api/login/device { replaces? } (with the token, as the page's cookie): { code, ms }, good for one login within
 * DEVICE_MS, for Settings → App → Log in another device (`replaces`: the page's earlier code, which stops working); GET
 * /api/login/device?code=… says whether such a code is still 'waiting', was 'used' (the device is logged in) or is 'gone'.
 * Also logging a device in by its code, under /api/login/pair (see pairRoute and pairLogin.js; `log`: where approvals
 * and denials are said). A logged-in
 * browser's cookie is set again (with a fresh Max-Age) when it loads a page, at most once a day (see renewCookies).
 *
 * (The `branch-space` command opens the browser with a one-time code rather than the token: what a program is started
 * with, such as a browser and the address it opens, can be seen by every user account on the computer.)
 */
export function requireToken(tokens, { port, now = Date.now, log = console }) {
  const pairs = pairLogins({ now, log });
  const codes = new Map(); // one-time code -> when it stops being good
  const device = new Set(); // the codes made for Settings → Log in another device
  const usedDevice = new Map(); // such a code that was used -> how long that is remembered (so the page can say so)
  const make = (ms, forDevice = false) => {
    for (const [c, until] of codes) if (until <= now()) codes.delete(c);
    for (const [c, until] of usedDevice) if (until <= now()) usedDevice.delete(c);
    if (codes.size > 100) codes.clear();
    for (const c of device) if (!codes.has(c)) device.delete(c);
    const made = crypto.randomBytes(24).toString('base64url');
    codes.set(made, now() + ms);
    if (forDevice) device.add(made);
    return made;
  };
  return (req, res, next) => {
    const token = tokens.current();
    const method = String(req.method ?? 'GET').toUpperCase();
    const reads = method === 'GET' || method === 'HEAD';
    const query = reads ? new URL(String(req.originalUrl ?? req.url ?? '/'), 'http://x').searchParams : null;
    const inAddress = query?.get('token') ?? null;
    const code = query?.get('once') ?? null;
    if (inAddress != null || code != null) {
      res.set('Cache-Control', 'no-store');
      res.set('Referrer-Policy', 'no-referrer');
      for (const [c, until] of codes) if (until <= now()) codes.delete(c);
      if (inAddress != null ? !sameToken(inAddress, token) : !codes.has(code)) {
        return res.status(401).type('html').send(loginPage({ file: tokens.file, wrong: inAddress != null, used: inAddress == null }));
      }
      if (code != null && device.delete(code)) usedDevice.set(code, now() + DEVICE_MS);
      codes.delete(code);
      res.append('Set-Cookie', loginCookies(token, port, { secure: overHttps(req) }));
      return res.redirect(303, req.path === '/api/login' ? safeBack(query.get('back')) : withoutToken(req.originalUrl));
    }
    req.loggedIn = sameToken(presentedToken(req.headers, port), token);
    if (req.path === '/api/login/pair' || String(req.path).startsWith('/api/login/pair/')) {
      res.set('Cache-Control', 'no-store');
      res.set('Referrer-Policy', 'no-referrer');
      return pairRoute(pairs, req, res, { method, loggedIn: req.loggedIn, logIn: () => res.append('Set-Cookie', loginCookies(token, port, { secure: overHttps(req) })) });
    }
    if (req.path === '/api/login' || req.path === '/api/login/check' || req.path === '/api/login/once' || req.path === '/api/login/device') {
      res.set('Cache-Control', 'no-store');
      if (req.path === '/api/login/check') return reads ? res.json({ loggedIn: req.loggedIn }) : res.status(405).end();
      if (req.path === '/api/login/once') {
        if (method !== 'POST') return res.status(405).end();
        if (!req.loggedIn) return res.status(401).json({ error: NEEDS_TOKEN, login: true });
        return res.json({ code: make(ONCE_MS) });
      }
      if (req.path === '/api/login/device') {
        if (reads && method === 'GET' && typeof req.query?.code === 'string') {
          // Whether a device code was used yet: { state: 'waiting' | 'used' | 'gone' } (gone: unknown, replaced or run out).
          if (!req.loggedIn) return res.status(401).json({ error: NEEDS_TOKEN, login: true });
          for (const [c, until] of usedDevice) if (until <= now()) usedDevice.delete(c);
          const c = req.query.code;
          return res.json({ state: usedDevice.has(c) ? 'used' : codes.has(c) && codes.get(c) > now() && device.has(c) ? 'waiting' : 'gone' });
        }
        if (method !== 'POST') return res.status(405).end();
        if (!req.loggedIn) return res.status(401).json({ error: NEEDS_TOKEN, login: true });
        return readBody(req, (body) => {
          // (Only a code that is still waiting: never the token, whatever is sent.)
          const old = typeof body?.replaces === 'string' ? body.replaces : null;
          if (old && codes.has(old)) {
            codes.delete(old);
            device.delete(old);
          }
          return res.json({ code: make(DEVICE_MS, true), ms: DEVICE_MS });
        });
      }
      if (reads) {
        if (req.loggedIn) return res.redirect(303, safeBack(req.query?.back));
        return res.type('html').send(loginPage({ file: tokens.file }));
      }
      if (method !== 'POST') return res.status(405).end();
      return readBody(req, (body) => {
        if (!sameToken(tokenIn(body?.token), token)) return res.status(401).json({ error: "That isn't this Branch Space's login token." });
        res.append('Set-Cookie', loginCookies(token, port, { secure: overHttps(req) }));
        return res.json({ loggedIn: true });
      });
    }
    if (req.loggedIn) {
      renewCookies(req, res, token, port);
      return next();
    }
    if (OPEN.some((re) => re.test(req.path))) return next();
    res.status(401);
    res.set('Cache-Control', 'no-store');
    if (String(req.path).startsWith('/api/')) return res.json({ error: NEEDS_TOKEN, login: true });
    if (reads && req.accepts(['html', 'text']) === 'html') return res.type('html').send(loginPage({ file: tokens.file }));
    return res.type('text/plain').send(NEEDS_TOKEN);
  };
}

/**
 * The routes for logging a device in by its code (see pairLogin.js); everything under /api/login/pair ends here, so
 * nothing past it is reached without the token:
 * - POST /api/login/pair (no login needed): starts a request for this browser: { id, code, ms }.
 * - GET /api/login/pair/<id> (no login needed; only the waiting browser knows the id): { state: 'pending' | 'approved'
 *   | 'denied' | 'expired' }; 'approved' also sets the login cookie, once.
 * - POST /api/login/pair/lookup | approve | deny { code } (with the token): the pending request's details { request },
 *   approving or turning it down too.
 */
function pairRoute(pairs, req, res, { method, loggedIn, logIn }) {
  const rest = String(req.path).slice('/api/login/pair'.length);
  if (rest === '' || rest === '/') {
    if (method !== 'POST') return res.status(405).end();
    const made = pairs.start(req);
    return made.error ? res.status(made.status).json({ error: made.error }) : res.json(made);
  }
  const action = /^\/(lookup|approve|deny)$/.exec(rest)?.[1];
  if (action) {
    if (method !== 'POST') return res.status(405).end();
    if (!loggedIn) return res.status(401).json({ error: NEEDS_TOKEN, login: true });
    return readBody(req, (body) => {
      const code = typeof body?.code === 'string' ? body.code.slice(0, 40) : '';
      const done = action === 'lookup' ? pairs.lookup(code) : pairs.decide(code, action === 'approve');
      return done.error ? res.status(done.status).json({ error: done.error }) : res.json(done);
    });
  }
  const id = /^\/([A-Za-z0-9_-]{20,100})$/.exec(rest)?.[1];
  if (!id) return res.status(404).json({ error: 'No such login request.' });
  if (method !== 'GET') return res.status(405).end();
  const state = pairs.poll(id);
  if (state === 'approved') logIn();
  return res.json({ state });
}

/**
 * Keep a logged-in browser logged in as it's used: when it loads a page (a GET asking for HTML, outside /api/) with the
 * token in its cookie, set the cookie again with a fresh Max-Age, unless the marker cookie says that was done within the
 * last day. (Programs with a Bearer header are left alone.)
 */
function renewCookies(req, res, token, port) {
  const method = String(req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' || String(req.path).startsWith('/api/')) return;
  if (!/\btext\/html\b/i.test(String(req.headers.accept ?? ''))) return;
  if (/^Bearer\s/i.test(String(req.headers.authorization ?? ''))) return;
  const cookies = parseCookies(req.headers.cookie);
  if (!sameToken(cookies[cookieName(port)], token) || cookies[freshName(port)]) return;
  res.append('Set-Cookie', loginCookies(token, port, { secure: overHttps(req) }));
}

/** The JSON body of a small request (the login form), or {} when there is none or it isn't JSON. */
function readBody(req, done) {
  if (req.body && typeof req.body === 'object') return done(req.body);
  let text = '';
  let tooLong = false;
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    text += chunk;
    if (text.length > 4096) {
      tooLong = true;
      req.destroy();
    }
  });
  req.on('end', () => {
    if (tooLong) return;
    try {
      done(JSON.parse(text || '{}'));
    } catch {
      done({});
    }
  });
}

/** Whether the upgrade request `req` (the live-updates WebSocket) carries the token of `tokens` for the server on `port`. */
export const upgradeLoggedIn = (req, tokens, port) => sameToken(presentedToken(req.headers, port), tokens.current());
