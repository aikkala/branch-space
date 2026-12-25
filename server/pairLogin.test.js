// Logging a device in by its code (see pairLogin.js): the waiting browser shows a short code, a logged-in browser
// approves it, and only the waiting browser (with the secret id) gets the login cookie, once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { cookieName, loginPage, requireToken, tokenFrom } from './loginToken.js';
import {
  CLAIM_MS, CODE_ALPHABET, describeBrowser, MAX_PENDING, newCode, PAIR_MS, pairLogins, plainCode, requestAddress, STARTS_PER_MINUTE, WRONG_LIMIT,
} from './pairLogin.js';

const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/** A small server with requireToken in front, a stand-in app log and a clock the test moves. */
async function withApp(fn) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-pair-')));
  const tokens = tokenFrom(home);
  const token = tokens.current();
  const said = [];
  const log = { log: (m) => said.push(m), warn: (m) => said.push(m) };
  const clock = { t: 1_000_000 };
  const app = express();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  app.use(requireToken(tokens, { port, now: () => clock.t, log }));
  app.use(express.json());
  app.get('/api/secret', (_req, res) => res.json({ ok: true }));
  app.all('/api/login/pair/after', (_req, res) => res.json({ reached: true }));
  app.get('*', (_req, res) => res.type('html').send('<p>the app</p>'));
  const base = `http://127.0.0.1:${port}`;
  const go = (route, init = {}) => fetch(`${base}${route}`, { redirect: 'manual', ...init });
  const cookie = `${cookieName(port)}=${token}`;
  const post = (route, body = {}, headers = {}) => go(route, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const start = async (headers = { 'user-agent': ANDROID_CHROME }) => {
    const res = await post('/api/login/pair', {}, headers);
    return { status: res.status, ...(await res.json()) };
  };
  const poll = (id) => go(`/api/login/pair/${id}`);
  const approver = (action, code) => post(`/api/login/pair/${action}`, { code }, { cookie });
  try {
    await fn({ go, post, start, poll, approver, token, port, cookie, said, clock });
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('codes are short, from an alphabet without 0/O/1/I/L, and typed ones are read loosely', () => {
  for (const c of ['0', 'O', '1', 'I', 'L']) assert.ok(!CODE_ALPHABET.includes(c), c);
  for (let i = 0; i < 200; i++) assert.match(newCode(), new RegExp(`^[${CODE_ALPHABET}]{4}-[${CODE_ALPHABET}]{3}$`));
  assert.equal(plainCode(' k7qf-2mx '), 'K7QF2MX');
  assert.equal(plainCode('K7QF 2MX'), 'K7QF2MX');
});

test('the browser and system are named roughly from the User-Agent', () => {
  assert.equal(describeBrowser(ANDROID_CHROME), 'Chrome on Android');
  assert.equal(describeBrowser(IPHONE_SAFARI), 'Safari on iOS');
  assert.equal(describeBrowser('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Firefox on Windows');
  assert.equal(describeBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'), 'Edge on macOS');
  assert.equal(describeBrowser('Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36'), 'Samsung Internet on Android');
  assert.equal(describeBrowser('curl/8.5.0'), 'curl');
  assert.equal(describeBrowser('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36'), 'Chrome on Linux');
  assert.equal(describeBrowser(''), 'A browser');
});

test('where a request came from: its own address, or behind a local proxy the address the proxy saw, as a hint', () => {
  assert.deepEqual(requestAddress({ socket: { remoteAddress: '::ffff:192.168.1.7' }, headers: {} }), { from: '192.168.1.7', viaProxy: false });
  assert.deepEqual(requestAddress({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '6.6.6.6, 100.64.0.5' } }), { from: '100.64.0.5', viaProxy: true });
  // A far-away client can't name an address of its choosing: X-Forwarded-For only counts from a proxy on this computer.
  assert.deepEqual(requestAddress({ socket: { remoteAddress: '192.168.1.7' }, headers: { 'x-forwarded-for': '10.0.0.1' } }), { from: '192.168.1.7', viaProxy: false });
  assert.deepEqual(requestAddress({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '<script>' } }), { from: '127.0.0.1', viaProxy: false });
});

test('the full flow: a code shown, looked up and approved on a logged-in browser, and the waiting browser logged in once', async () => {
  await withApp(async ({ start, poll, approver, token, port, cookie, said, clock, go }) => {
    const made = await start({ 'user-agent': ANDROID_CHROME, 'x-forwarded-for': '100.64.0.5' });
    assert.equal(made.status, 200);
    assert.equal(made.ms, PAIR_MS);
    assert.equal(PAIR_MS, 5 * 60000);
    assert.match(made.code, /^[A-Z2-9]{4}-[A-Z2-9]{3}$/);
    assert.match(made.id, /^[A-Za-z0-9_-]{32}$/, '192 random bits');
    assert.ok(!made.id.includes(made.code.replace('-', '')) && made.id !== token);
    // Waiting.
    let res = await poll(made.id);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { state: 'pending' });
    assert.equal(res.headers.get('set-cookie'), null);
    // The person types it (in any case, without the dash) and sees which browser asked.
    clock.t += 20000;
    const looked = await approver('lookup', made.code.toLowerCase().replace('-', ' '));
    assert.equal(looked.status, 200);
    const { request } = await looked.json();
    assert.deepEqual({ ...request, at: undefined }, { code: made.code, browser: 'Chrome on Android', from: '100.64.0.5', viaProxy: true, at: undefined, age: 20000 });
    // Looking it up approves nothing.
    assert.deepEqual(await (await poll(made.id)).json(), { state: 'pending' });
    const ok = await approver('approve', made.code);
    assert.equal(ok.status, 200);
    assert.ok(said.some((m) => /logged in another device by its code: Chrome on Android, from 100\.64\.0\.5/.test(m)), said.join('\n'));
    // The waiting browser gets the cookie (HttpOnly, SameSite=Strict), once.
    res = await poll(made.id);
    assert.deepEqual(await res.json(), { state: 'approved' });
    const set = res.headers.getSetCookie();
    assert.ok(set[0].startsWith(`${cookieName(port)}=${token};`), set.join(' | '));
    assert.match(set[0], /HttpOnly; SameSite=Strict$/);
    res = await poll(made.id);
    assert.deepEqual(await res.json(), { state: 'expired' }, 'used up');
    assert.deepEqual(res.headers.getSetCookie(), []);
    // And its code is gone too.
    assert.equal((await approver('approve', made.code)).status, 404);
    // Over https (a proxy saying so) the cookie is Secure.
    const second = await start({ 'x-forwarded-proto': 'https' });
    await approver('approve', second.code);
    assert.match((await go(`/api/login/pair/${second.id}`, { headers: { 'x-forwarded-proto': 'https' } })).headers.getSetCookie()[0], /; Secure/);
    assert.equal((await go('/api/secret', { headers: { cookie } })).status, 200);
  });
});

test('only the secret id claims the cookie: never the display code, and approving needs the token', async () => {
  await withApp(async ({ start, poll, post, go, approver, port }) => {
    const made = await start();
    // Without the token (no cookie, a wrong one, another port's) nobody looks up, approves or denies.
    for (const headers of [{}, { cookie: `${cookieName(port)}=nope` }, { authorization: 'Bearer nope' }]) {
      for (const action of ['lookup', 'approve', 'deny']) {
        const res = await post(`/api/login/pair/${action}`, { code: made.code }, headers);
        assert.equal(res.status, 401, `${action} ${JSON.stringify(headers)}`);
        assert.equal(res.headers.get('set-cookie'), null);
      }
    }
    assert.deepEqual(await (await poll(made.id)).json(), { state: 'pending' }, 'still waiting, not approved');
    await approver('approve', made.code);
    // The code in the id's place claims nothing (and is no id at all).
    // A last character that differs from the id's own last character (the id is base64url, so it may already end in x).
    const otherLast = made.id.endsWith('x') ? 'y' : 'x';
    for (const wrong of [made.code, made.code.replace('-', ''), `${made.id.slice(0, -1)}${otherLast}`]) {
      const res = await poll(encodeURIComponent(wrong));
      assert.notEqual((await res.json()).state, 'approved', wrong);
      assert.deepEqual(res.headers.getSetCookie(), []);
    }
    // Claiming with POST, or past the routes, isn't possible either.
    assert.equal((await post(`/api/login/pair/${made.id}`)).status, 405);
    assert.equal((await go('/api/login/pair/after')).status, 404, 'nothing under /api/login/pair is reached without the token');
    assert.equal((await go('/api/login/pair')).status, 405);
    assert.equal((await go('/api/secret')).status, 401);
    // The real id still works.
    assert.deepEqual(await (await poll(made.id)).json(), { state: 'approved' });
  });
});

test('a request runs out after 5 minutes; an approved one near its end can still be claimed for a little while', async () => {
  await withApp(async ({ start, poll, approver, clock }) => {
    const late = await start();
    clock.t += PAIR_MS + 1;
    assert.deepEqual(await (await poll(late.id)).json(), { state: 'expired' });
    assert.equal((await approver('lookup', late.code)).status, 404);
    const near = await start();
    clock.t += PAIR_MS - 1000;
    assert.equal((await approver('approve', near.code)).status, 200);
    clock.t += CLAIM_MS - 1000;
    const res = await poll(near.id);
    assert.deepEqual(await res.json(), { state: 'approved' });
    assert.equal(res.headers.getSetCookie().length, 2);
  });
});

test('a denied request tells the waiting browser so, once, and never logs it in', async () => {
  await withApp(async ({ start, poll, approver, said }) => {
    const made = await start({ 'user-agent': IPHONE_SAFARI });
    const res = await approver('deny', made.code);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).request.browser, 'Safari on iOS');
    assert.ok(said.some((m) => /turned down a device login: Safari on iOS/.test(m)), said.join('\n'));
    assert.equal((await approver('approve', made.code)).status, 404, 'no approving it after');
    const denied = await poll(made.id);
    assert.deepEqual(await denied.json(), { state: 'denied' });
    assert.deepEqual(denied.headers.getSetCookie(), []);
    assert.deepEqual(await (await poll(made.id)).json(), { state: 'expired' });
  });
});

test(`after ${WRONG_LIMIT} wrong codes in a minute, codes are refused for a minute (the right one too)`, async () => {
  await withApp(async ({ start, approver, clock, said }) => {
    const made = await start();
    for (let i = 0; i < WRONG_LIMIT; i++) assert.equal((await approver('lookup', `ZZZZ-ZZ${i + 2}`)).status, 404);
    const refused = await approver('approve', made.code);
    assert.equal(refused.status, 429);
    assert.match((await refused.json()).error, /Too many wrong codes/);
    assert.ok(said.some((m) => /wrong device login codes/.test(m)));
    clock.t += 60001;
    assert.equal((await approver('approve', made.code)).status, 200);
    // Wrong codes spread out over more than a minute don't add up.
    for (let i = 0; i < WRONG_LIMIT * 2; i++) {
      assert.equal((await approver('lookup', 'ZZZZ-ZZZ')).status, 404);
      clock.t += 15000;
    }
  });
});

test(`at most ${MAX_PENDING} requests are kept (the oldest goes), and one address starts at most ${STARTS_PER_MINUTE} a minute`, async () => {
  await withApp(async ({ start, poll, clock }) => {
    const made = [];
    for (let i = 0; i < MAX_PENDING + 5; i++) {
      const r = await start({ 'x-forwarded-for': `100.64.0.${i}` });
      assert.equal(r.status, 200);
      made.push(r);
    }
    assert.equal(new Set(made.map((r) => r.code)).size, made.length, 'codes unique among pending requests');
    for (const r of made.slice(0, 5)) assert.deepEqual(await (await poll(r.id)).json(), { state: 'expired' }, 'the oldest went');
    for (const r of made.slice(5)) assert.deepEqual(await (await poll(r.id)).json(), { state: 'pending' });
    // One address, many times.
    for (let i = 0; i < STARTS_PER_MINUTE; i++) assert.equal((await start({ 'x-forwarded-for': '100.64.9.9' })).status, 200);
    const refused = await start({ 'x-forwarded-for': '100.64.9.9' });
    assert.equal(refused.status, 429);
    assert.equal(refused.id, undefined);
    assert.equal((await start({ 'x-forwarded-for': '100.64.9.10' })).status, 200, 'another address still can');
    clock.t += 60001;
    assert.equal((await start({ 'x-forwarded-for': '100.64.9.9' })).status, 200, 'and after a minute it can again');
  });
});

test('the pairing logic on its own: the cap, unique codes and a clock', () => {
  let t = 0;
  const pairs = pairLogins({ now: () => t, log: {}, max: 3 });
  const req = (ip) => ({ socket: { remoteAddress: ip }, headers: {} });
  const a = pairs.start(req('10.0.0.1'));
  pairs.start(req('10.0.0.2'));
  pairs.start(req('10.0.0.3'));
  assert.equal(pairs.size, 3);
  pairs.start(req('10.0.0.4'));
  assert.equal(pairs.size, 3);
  assert.equal(pairs.poll(a.id), 'expired');
  t += PAIR_MS;
  assert.equal(pairs.size, 0);
});

test('the login page shows the pairing code first, with the other ways under "Or:", and still works without JavaScript', () => {
  const page = loginPage({ file: '/home/me/.branch-space/token' });
  const pair = page.indexOf('<h2>Log in with this code</h2>');
  const enter = page.indexOf("On a browser that's already logged in, open Settings → App → Log in another device and enter this code.");
  const qr = page.indexOf('Show a QR code');
  const printed = page.indexOf('the link the <code>branch-space</code> command printed');
  const pasted = page.indexOf('Paste the token below');
  assert.ok(pair > 0 && enter > pair && qr > enter && printed > qr && pasted > printed, 'code first, then QR, printed link, pasted token');
  // Without JavaScript the code part stays hidden and the list reads "Any one of these"; the script shows it and says "Or:".
  assert.match(page, /<section class="pair" id="pair" hidden>/);
  assert.match(page, /<p id="ways">Any one of these:<\/p>/);
  const script = page.match(/<script>([\s\S]*)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /pair\.hidden = false/);
  assert.match(script, /textContent = 'Or:'/);
  assert.match(script, /fetch\('\/api\/login\/pair', \{ method: 'POST' \}\)/);
  assert.match(script, /'\/api\/login\/pair\/' \+ encodeURIComponent\(id\)/);
  assert.match(script, /visibilitychange/);
  // The token form is still a plain form.
  assert.match(page, /<form id="login">[\s\S]*name="token"/);
});

test("the request guard's Host and Origin checks still apply to the pairing routes", async () => {
  const { guardRequests } = await import('./requestGuard.js');
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-pair-guard-')));
  const tokens = tokenFrom(home);
  const token = tokens.current();
  const app = express();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  app.use(guardRequests(home, { log: {}, hostname: 'box' }));
  app.use(requireToken(tokens, { port, log: {} }));
  const send = (route, headers = {}, method = 'POST') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(method === 'POST' ? '{"code":"AAAA-AAA"}' : undefined);
  });
  try {
    const cookie = `${cookieName(port)}=${token}`;
    // Another web site open in the logged-in browser can't approve, and can't start requests.
    assert.equal(await send('/api/login/pair/approve', { cookie, origin: 'https://evil.example' }), 403);
    assert.equal(await send('/api/login/pair', { origin: 'https://evil.example' }), 403);
    assert.equal(await send('/api/login/pair', { 'sec-fetch-site': 'cross-site' }), 403);
    // A name pointed at 127.0.0.1 by another site (DNS rebinding) isn't answered, also for polling.
    assert.equal(await send('/api/login/pair', { host: 'evil.example' }), 403);
    assert.equal(await send('/api/login/pair/abcdefghijklmnopqrstuvwxyz012345', { host: 'evil.example' }, 'GET'), 403);
    // The page's own requests are.
    assert.equal(await send('/api/login/pair', { origin: `http://127.0.0.1:${port}` }), 200);
    assert.equal(await send('/api/login/pair/approve', { cookie, origin: `http://127.0.0.1:${port}` }), 404, 'a wrong code, but answered');
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(home, { recursive: true, force: true });
  }
});
test('the token field does not take the focus, so the pairing code stays in sight', () => { assert.doesNotMatch(loginPage({ file: '/t/token' }), /autofocus/); });
