// The login token (see loginToken.js): other user accounts on the computer can reach 127.0.0.1 too, so every request
// must carry the token from <home>/token, and the `branch-space` command only hands it to a copy that proves it is ours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  cookieName, DEVICE_MS, ensureToken, freshName, ONCE_MS, presentedToken, proofFor, readToken, requireToken, safeBack, sameToken, tokenFrom,
  tokenIn, withToken, withoutToken,
} from './loginToken.js';
import { findRunning, hello } from './running.js';

const posix = process.platform !== 'win32';
const tempHome = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-token-')));

test('the token file is made once, readable only by its owner, and tightened when looser', { skip: !posix }, () => {
  const home = path.join(tempHome(), 'home');
  const token = ensureToken(home);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const file = path.join(home, 'token');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(home).mode & 0o777, 0o700);
  assert.equal(ensureToken(home), token, 'the same one next time');
  assert.equal(readToken(home), token);
  fs.chmodSync(file, 0o644);
  assert.equal(ensureToken(home), token);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // A file that holds no token is replaced with one.
  fs.writeFileSync(file, '\n');
  assert.equal(readToken(home), null);
  const fresh = ensureToken(home);
  assert.notEqual(fresh, token);
  assert.equal(readToken(home), fresh);
  fs.rmSync(path.dirname(home), { recursive: true, force: true });
});

test('the server reads the token again when the file changes, and makes a new one when it is gone', () => {
  const home = tempHome();
  const tokens = tokenFrom(home);
  const first = tokens.current();
  assert.equal(tokens.current(), first);
  fs.writeFileSync(path.join(home, 'token'), 'a-new-token-written-by-hand-0123456789\n');
  assert.equal(tokens.current(), 'a-new-token-written-by-hand-0123456789');
  fs.rmSync(path.join(home, 'token'));
  const made = tokens.current();
  assert.notEqual(made, first);
  assert.equal(readToken(home), made);
  fs.rmSync(home, { recursive: true, force: true });
});

test('the token is found in a Bearer header or in the cookie for this port only', () => {
  assert.equal(presentedToken({ authorization: 'Bearer abc' }, 3001), 'abc');
  assert.equal(presentedToken({ cookie: `x=1; ${cookieName(3001)}=tok; y=2` }, 3001), 'tok');
  assert.equal(presentedToken({ cookie: `${cookieName(3002)}=other` }, 3001), null, "a test copy's cookie on another port");
  assert.equal(presentedToken({}, 3001), null);
  assert.ok(sameToken('abc', 'abc'));
  assert.ok(!sameToken('abc', 'abd'));
  assert.ok(!sameToken('', ''));
  assert.ok(!sameToken(null, 'abc'));
});

test('addresses with and without the token, and where the login goes back to', () => {
  assert.equal(withToken('http://127.0.0.1:3001/', 'T0k'), 'http://127.0.0.1:3001/?token=T0k');
  assert.equal(withToken('http://127.0.0.1:3001/p/a%20b/', 'T'), 'http://127.0.0.1:3001/p/a%20b/?token=T');
  assert.equal(withToken('http://127.0.0.1:3001/', null), 'http://127.0.0.1:3001/');
  assert.equal(withoutToken('/p/x/?token=abc&tab=2'), '/p/x/?tab=2');
  assert.equal(withoutToken('/?once=abc'), '/');
  assert.equal(safeBack('/p/x/?a=1#b'), '/p/x/?a=1#b');
  for (const bad of ['//evil.example/', '/\\evil.example', 'https://evil.example/', '', null]) assert.equal(safeBack(bad), '/', String(bad));
  assert.equal(tokenIn('http://127.0.0.1:3001/?token=abc_DEF-1'), 'abc_DEF-1');
  assert.equal(tokenIn('  abc  '), 'abc');
});

test("the proof that a copy knows the token changes with the challenge and the port, and doesn't show the token", () => {
  const p = proofFor('secret-token', 'c1', 3001);
  assert.match(p, /^[0-9a-f]{64}$/);
  assert.ok(!p.includes('secret-token'));
  assert.notEqual(proofFor('secret-token', 'c2', 3001), p);
  assert.notEqual(proofFor('secret-token', 'c1', 3002), p);
  assert.notEqual(proofFor('other-token', 'c1', 3001), p);
});

// ---- the middleware, in a small server ------------------------------------------------------------------------------

async function withApp(fn, { now } = {}) {
  const home = tempHome();
  const tokens = tokenFrom(home);
  const token = tokens.current();
  const app = express();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  app.use(requireToken(tokens, { port, ...(now ? { now } : {}) }));
  app.use(express.json());
  app.get('/api/secret', (_req, res) => res.json({ ok: true }));
  app.get('/api/hello', (req, res) => res.json({ app: 'branch-space', loggedIn: !!req.loggedIn }));
  app.get('/icons/icon.svg', (_req, res) => res.type('svg').send('<svg/>'));
  app.get('*', (_req, res) => res.type('html').send('<p>the app</p>'));
  const base = `http://127.0.0.1:${port}`;
  const go = (route, init = {}) => fetch(`${base}${route}`, { redirect: 'manual', ...init });
  try {
    await fn({ go, token, port, home });
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('without the token nothing is answered: requests get 401, pages the login page', async () => {
  await withApp(async ({ go, token, port }) => {
    let res = await go('/api/secret');
    assert.equal(res.status, 401);
    assert.deepEqual(Object.keys(await res.json()).sort(), ['error', 'login']);
    res = await go('/p/x/', { headers: { accept: 'text/html' } });
    assert.equal(res.status, 401);
    const page = await res.text();
    assert.match(page, /<h1>Log in to Branch Space<\/h1>/);
    assert.match(page, /<code id="cmd">cat [^<]*token<\/code>/);
    assert.match(page, /id="copy"/);
    const script = page.match(/<script>([\s\S]*)<\/script>/)[1];
    assert.doesNotThrow(() => new Function(script), 'the inline script parses');
    assert.match(page, /token/);
    assert.ok(!page.includes(token), 'the login page never shows the token');
    // A wrong token, in the header or the cookie, is no better.
    assert.equal((await go('/api/secret', { headers: { authorization: 'Bearer nope' } })).status, 401);
    assert.equal((await go('/api/secret', { headers: { cookie: `${cookieName(port)}=nope` } })).status, 401);
    // What a browser fetches without cookies, and whether Branch Space runs here, are still answered.
    assert.equal((await go('/icons/icon.svg')).status, 200);
    assert.deepEqual(await (await go('/api/hello')).json(), { app: 'branch-space', loggedIn: false });
  });
});

test('with the token (Bearer for programs, the cookie for the page) everything is answered', async () => {
  await withApp(async ({ go, token, port }) => {
    assert.equal((await go('/api/secret', { headers: { authorization: `Bearer ${token}` } })).status, 200);
    assert.equal((await go('/api/secret', { headers: { cookie: `${cookieName(port)}=${token}` } })).status, 200);
    assert.deepEqual(await (await go('/api/hello', { headers: { authorization: `Bearer ${token}` } })).json(), { app: 'branch-space', loggedIn: true });
  });
});

test('the address with ?token= keeps it in an HttpOnly, SameSite=Strict cookie and goes on without it', async () => {
  await withApp(async ({ go, token, port }) => {
    const res = await go(`/p/x/?tab=2&token=${token}`);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/p/x/?tab=2');
    const cookie = res.headers.get('set-cookie');
    assert.ok(cookie.startsWith(`${cookieName(port)}=${token};`), cookie);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    assert.doesNotMatch(cookie, /Secure/);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    // Through an https proxy (tailscale serve) it is a Secure cookie.
    const https = await go(`/?token=${token}`, { headers: { 'x-forwarded-proto': 'https' } });
    assert.match(https.headers.get('set-cookie'), /; Secure/);
    // A wrong one: the login page, saying so, and no cookie.
    const wrong = await go('/?token=not-it');
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get('set-cookie'), null);
    assert.match(await wrong.text(), /<p class="wrong" id="wrong">/);
  });
});

test('the login page takes the token, or the whole printed address, and answers whether the cookie works', async () => {
  await withApp(async ({ go, token, port }) => {
    const post = (body, headers = {}) => go('/api/login', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    assert.equal((await go('/api/login')).status, 200);
    const bad = await post({ token: 'wrong' });
    assert.equal(bad.status, 401);
    assert.equal(bad.headers.get('set-cookie'), null);
    for (const given of [token, `http://127.0.0.1:${port}/?token=${token}`]) {
      const ok = await post({ token: given });
      assert.equal(ok.status, 200);
      assert.match(ok.headers.get('set-cookie'), new RegExp(`^${cookieName(port)}=${token};.*HttpOnly.*SameSite=Strict`));
    }
    assert.deepEqual(await (await go('/api/login/check')).json(), { loggedIn: false });
    assert.deepEqual(await (await go('/api/login/check', { headers: { cookie: `${cookieName(port)}=${token}` } })).json(), { loggedIn: true });
    // Logged in already: on to where it was going (never to another site).
    const back = await go('/api/login?back=%2Fp%2Fx%2F', { headers: { cookie: `${cookieName(port)}=${token}` } });
    assert.equal(back.status, 303);
    assert.equal(back.headers.get('location'), '/p/x/');
    const away = await go('/api/login?back=%2F%2Fevil.example%2F', { headers: { cookie: `${cookieName(port)}=${token}` } });
    assert.equal(away.headers.get('location'), '/');
  });
});

test('the browser is opened with a one-time code: good once, for a minute, and only made for whoever has the token', async () => {
  let clock = 1000;
  await withApp(async ({ go, token, port }) => {
    assert.equal((await go('/api/login/once', { method: 'POST' })).status, 401);
    const make = async () => (await (await go('/api/login/once', { method: 'POST', headers: { authorization: `Bearer ${token}` } })).json()).code;
    const code = await make();
    assert.match(code, /^[A-Za-z0-9_-]{20,}$/);
    assert.notEqual(code, token);
    const first = await go(`/p/x/?once=${code}`);
    assert.equal(first.status, 303);
    assert.equal(first.headers.get('location'), '/p/x/');
    assert.ok(first.headers.get('set-cookie').startsWith(`${cookieName(port)}=${token};`));
    // Seen in the process list and used again: no.
    const again = await go(`/p/x/?once=${code}`);
    assert.equal(again.status, 401);
    assert.equal(again.headers.get('set-cookie'), null);
    assert.match(await again.text(), /logs in only once/);
    // Too old: no.
    const late = await make();
    clock += ONCE_MS + 1;
    assert.equal((await go(`/?once=${late}`)).status, 401);
  }, { now: () => clock });
});

test('a logged-in page gets a 5-minute code for another device: once, never the token, and never without the token', async () => {
  let clock = 1000;
  await withApp(async ({ go, token, port }) => {
    const cookie = `${cookieName(port)}=${token}`;
    const ask = (headers = {}, body = {}) => go('/api/login/device', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    // Nobody without the token gets one: no cookie, a wrong one, another port's, a wrong Bearer, a GET.
    for (const headers of [{}, { cookie: `${cookieName(port)}=nope` }, { cookie: `${cookieName(port + 1)}=${token}` }, { authorization: 'Bearer nope' }]) {
      const res = await ask(headers);
      assert.equal(res.status, 401, JSON.stringify(headers));
      assert.ok(!(await res.text()).includes(token));
    }
    assert.equal((await go('/api/login/device', { headers: { cookie } })).status, 405);
    assert.equal((await go('/api/login/device?code=x')).status, 401);
    // (A body naming the token as the code to replace changes nothing.)
    assert.equal((await ask({}, { replaces: token })).status, 401);
    const made = await (await ask({ cookie })).json();
    assert.equal(made.ms, DEVICE_MS);
    assert.equal(DEVICE_MS, 5 * 60000);
    assert.match(made.code, /^[A-Za-z0-9_-]{20,}$/);
    assert.notEqual(made.code, token);
    assert.ok(!token.includes(made.code) && !made.code.includes(token));
    // Still good after the command's minute, up to 5 minutes; then used once only.
    clock += ONCE_MS + 1000;
    const state = async (c) => (await (await go(`/api/login/device?code=${encodeURIComponent(c)}`, { headers: { cookie } })).json()).state;
    assert.equal(await state(made.code), 'waiting');
    const first = await go(`/?once=${made.code}`);
    assert.equal(await state(made.code), 'used');
    assert.equal(await state('nope'), 'gone');
    assert.equal(first.status, 303);
    assert.equal(first.headers.get('location'), '/');
    assert.ok(first.headers.get('set-cookie').startsWith(`${cookieName(port)}=${token};`));
    assert.equal((await go(`/?once=${made.code}`)).status, 401);
    // Too old after 5 minutes.
    const late = (await (await ask({ cookie })).json()).code;
    clock += DEVICE_MS + 1;
    const tooLate = await go(`/p/x/?once=${late}`);
    assert.equal(tooLate.status, 401);
    assert.equal(tooLate.headers.get('set-cookie'), null);
    assert.match(await tooLate.text(), /5 minutes from Settings/);
    // A new code from the page replaces its earlier one.
    const a = (await (await ask({ cookie })).json()).code;
    const b = (await (await ask({ cookie }, { replaces: a })).json()).code;
    assert.notEqual(a, b);
    assert.equal((await go(`/?once=${a}`)).status, 401);
    assert.equal((await go(`/?once=${b}`)).status, 303);
    // The command's codes are still good for a minute only.
    const cmd = (await (await go('/api/login/once', { method: 'POST', headers: { authorization: `Bearer ${token}` } })).json()).code;
    clock += ONCE_MS + 1;
    assert.equal((await go(`/?once=${cmd}`)).status, 401);
  }, { now: () => clock });
});

test("a logged-in browser's cookie is set again when it loads a page, at most once a day", async () => {
  await withApp(async ({ go, token, port }) => {
    const page = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
    const cookie = `${cookieName(port)}=${token}`;
    // A page load without the marker: the cookie again, with a fresh 400-day Max-Age, and the day-long marker.
    const res = await go('/p/x/', { headers: { ...page, cookie } });
    assert.equal(res.status, 200);
    const set = res.headers.getSetCookie();
    assert.equal(set.length, 2, set.join(' | '));
    assert.match(set[0], new RegExp(`^${cookieName(port)}=${token}; Path=/; Max-Age=${400 * 86400}; HttpOnly; SameSite=Strict$`));
    assert.match(set[1], new RegExp(`^${freshName(port)}=1; Path=/; Max-Age=86400; HttpOnly; SameSite=Strict$`));
    // Over https it stays Secure.
    assert.match((await go('/', { headers: { ...page, cookie, 'x-forwarded-proto': 'https' } })).headers.getSetCookie()[0], /; Secure$/);
    // With the marker (renewed within the day): nothing.
    assert.deepEqual((await go('/p/x/', { headers: { ...page, cookie: `${cookie}; ${freshName(port)}=1` } })).headers.getSetCookie(), []);
    // Not for API requests, other files, programs with a Bearer header, or a wrong cookie.
    assert.deepEqual((await go('/api/secret', { headers: { ...page, cookie } })).headers.getSetCookie(), []);
    assert.deepEqual((await go('/assets/app.js', { headers: { accept: '*/*', cookie } })).headers.getSetCookie(), []);
    assert.deepEqual((await go('/', { headers: { ...page, authorization: `Bearer ${token}` } })).headers.getSetCookie(), []);
    const wrong = await go('/', { headers: { ...page, cookie: `${cookieName(port)}=nope` } });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.headers.getSetCookie(), []);
    // Logging in sets the marker too, so the next page load doesn't renew at once.
    const login = await go(`/?token=${token}`);
    assert.ok(login.headers.getSetCookie().some((c) => c.startsWith(`${freshName(port)}=1;`)));
  });
});

test('the login page lists the other ways in (under the pairing code), with the QR code first', async () => {
  await withApp(async ({ go }) => {
    const page = await (await go('/api/login')).text();
    assert.match(page, /Any one of these:/);
    assert.doesNotMatch(page, /<ol>/);
    const device = page.indexOf("Scan a QR code: on a browser that's already logged in, open Settings → App → Log in another device → Show a QR code (or open its link here).");
    const printed = page.indexOf('the link the <code>branch-space</code> command printed');
    const pasted = page.indexOf('Paste the token below');
    assert.ok(device > 0 && printed > device && pasted > printed, 'the QR code, then the printed link, then the pasted token');
    assert.match(page, /<ul>[\s\S]*<li>[\s\S]*cat /);
    assert.doesNotMatch(page, /Settings → Log in another device/);
  });
});

test('the login page tells the computer\'s owner to run branch-space --approve, with the shown code filled in', async () => {
  await withApp(async ({ go }) => {
    const page = await (await go('/api/login')).text();
    const pair = page.slice(page.indexOf('<section class="pair"'), page.indexOf('</section>'));
    assert.match(pair, /on the computer Branch Space runs on, run <code id="pair-cli">branch-space --approve &lt;the code&gt;<\/code>/);
    assert.ok(pair.indexOf('Settings → App → Log in another device') < pair.indexOf('branch-space --approve'));
    assert.ok(page.includes("cliEl.textContent = 'branch-space --approve ' + s.code;"));
  });
});

test('the page for a used code names the full path to the device login', async () => {
  await withApp(async ({ go }) => {
    const page = await (await go('/?once=not-a-code')).text();
    assert.match(page, /5 minutes from Settings → App → Log in another device\)/);
  });
});

// ---- the command only hands the token to a copy that proves it is ours ---------------------------------------------

/** A program on a port claiming to be the Branch Space of `home`; `proof(challenge)` is what it answers. Notes the headers it gets. */
function impostor(home, proof) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, authorization: req.headers.authorization ?? null });
    const challenge = new URL(req.url, 'http://x').searchParams.get('challenge');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ app: 'branch-space', mode: 'host', home, login: true, ...(challenge ? { proof: proof(challenge) } : {}), projects: [] }));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

test('a program claiming to be our Branch Space without knowing the token never gets it', async () => {
  const home = tempHome();
  const token = ensureToken(home);
  // One that makes something up, and one that passes on the real copy's answer from another port.
  const madeUp = await impostor(home, () => 'f'.repeat(64));
  const relay = await impostor(home, (challenge) => proofFor(token, challenge, 3001));
  try {
    for (const fake of [madeUp, relay]) {
      const said = await hello(fake.port, { home });
      assert.equal(said.trusted, false);
      assert.equal(said.projects?.length ?? 0, 0);
      assert.ok(fake.seen.every((r) => r.authorization === null), 'no token sent');
      const { copies, others } = await findRunning({ home, port: fake.port, span: 1 });
      assert.deepEqual(copies, []);
      assert.deepEqual(others, [{ port: fake.port, home, unproven: true }]);
      assert.ok(fake.seen.every((r) => r.authorization === null), 'no token sent');
    }
  } finally {
    madeUp.server.close();
    relay.server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('our own Branch Space proves it knows the token, and only then is asked with it', async () => {
  const home = tempHome();
  const token = ensureToken(home);
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers.authorization ?? null);
    const challenge = new URL(req.url, 'http://x').searchParams.get('challenge');
    const authed = req.headers.authorization === `Bearer ${token}`;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ app: 'branch-space', mode: 'host', home, login: true, ...(challenge ? { proof: proofFor(token, challenge, server.address().port) } : {}), ...(authed ? { projects: [{ id: 'p1' }] } : {}) }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const said = await hello(server.address().port, { home });
    assert.equal(said.trusted, true);
    assert.deepEqual(said.projects, [{ id: 'p1' }]);
    assert.deepEqual(seen, [null, `Bearer ${token}`], 'first without the token, then with it');
  } finally {
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
