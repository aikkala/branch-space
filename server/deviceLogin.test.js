// Settings → App → Log in another device (web/src/deviceLogin.js): the address the other device uses, the one-time
// login link and its QR code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressFor, checkAddress, deviceLink, isLocalAddress, oldAddress, QUIET, qrPath, timeLeft } from '../web/src/deviceLogin.js';
import { apiUrl } from '../web/src/api.js';

test('addresses only this computer can open are told apart from ones a phone can reach', () => {
  for (const a of ['http://localhost:3001', 'http://127.0.0.1:3001', 'http://[::1]:3001', 'http://0.0.0.0:3001', 'http://app.localhost:3001']) {
    assert.ok(isLocalAddress(a), a);
  }
  for (const a of ['https://box.tail1234.ts.net', 'http://192.168.1.20:3001', 'http://100.64.0.5:3001', 'not an address']) {
    assert.ok(!isLocalAddress(a), a);
  }
});

test('a typed address becomes an origin, with https:// for a name and http:// for an IP address or a port', () => {
  assert.deepEqual(checkAddress('https://box.tail1234.ts.net/'), { url: 'https://box.tail1234.ts.net' });
  assert.deepEqual(checkAddress('  box.tail1234.ts.net  '), { url: 'https://box.tail1234.ts.net' });
  assert.deepEqual(checkAddress('192.168.1.20:3001'), { url: 'http://192.168.1.20:3001' });
  assert.deepEqual(checkAddress('myhost:3001'), { url: 'http://myhost:3001' });
  assert.deepEqual(checkAddress('HTTPS://BS.Example.org'), { url: 'https://bs.example.org' });
  // Empty means no address.
  for (const none of ['', '   ', null, undefined]) assert.deepEqual(checkAddress(none), { url: null }, String(none));
});

test('an address with a path, query or login, or that is no web address, says what is wrong instead of being cut short', () => {
  for (const bad of [
    'box.tail1234.ts.net/p/demo/?x=1', 'http://192.168.1.20:3001/anything', 'https://example.org/?x=1', 'https://example.org#top',
    'https://user:pw@example.com', 'https://example.org?x=1',
  ]) {
    assert.match(checkAddress(bad).error, /only the address/, bad);
  }
  for (const bad of ['ftp://example.com', 'javascript:alert(1)']) assert.match(checkAddress(bad).error, /web address/, bad);
  assert.ok(checkAddress('http://').error);
});

test('the address a link is made on: the public address, else the page\'s own unless that only opens on this computer', () => {
  assert.equal(addressFor('https://bs.example.org', 'http://localhost:3001'), 'https://bs.example.org');
  assert.equal(addressFor('https://bs.example.org', 'https://box.tail1234.ts.net'), 'https://bs.example.org');
  assert.equal(addressFor(null, 'https://box.tail1234.ts.net'), 'https://box.tail1234.ts.net');
  assert.equal(addressFor(null, 'http://192.168.1.20:3001'), 'http://192.168.1.20:3001');
  for (const local of ['http://localhost:3001', 'http://127.0.0.1:3001', 'http://[::1]:3001']) assert.equal(addressFor(null, local), null, local);
});

test('the link is the address with the one-time code, and the time left counts down in minutes and seconds', () => {
  assert.equal(deviceLink('https://box.tail1234.ts.net', 'abc_DEF-1'), 'https://box.tail1234.ts.net/?once=abc_DEF-1');
  assert.equal(timeLeft(5 * 60000), '5:00');
  assert.equal(timeLeft(245001), '4:06');
  assert.equal(timeLeft(1), '0:01');
  assert.equal(timeLeft(0), '0:00');
  assert.equal(timeLeft(-5000), '0:00');
});

test('an address an earlier version kept in this browser is found once and then forgotten', () => {
  const kept = new Map([['branch-space-device-address', 'https://box.tail1234.ts.net']]);
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  const old = oldAddress(storage);
  assert.equal(old.typed, 'https://box.tail1234.ts.net');
  old.forget();
  assert.equal(kept.size, 0);
  assert.equal(oldAddress(storage).typed, '');
  const broken = { getItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
  assert.equal(oldAddress(broken).typed, '');
  assert.doesNotThrow(() => oldAddress(broken).forget());
});

test('the QR code has its finder patterns and a quiet zone of 4 modules on every side', () => {
  const link = deviceLink('https://box.tail1234.ts.net', 'Zx9_aB3-cD4eF5gH6iJ7kL8mN9oP0qR1');
  const qr = qrPath(link);
  assert.equal(qr.size, qr.modules + 2 * QUIET);
  assert.ok(qr.modules >= 21 && (qr.modules - 17) % 4 === 0, `a QR code's width: ${qr.modules}`);
  // The three 7×7 finder patterns: a dark ring, a light ring, a dark 3×3 centre.
  const finder = (r0, c0) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        assert.equal(qr.isDark(r0 + r, c0 + c), ring !== 2, `finder at ${r0},${c0}: ${r},${c}`);
      }
    }
  };
  finder(0, 0);
  finder(0, qr.modules - 7);
  finder(qr.modules - 7, 0);
  // Every dark rectangle in the path lies inside the quiet zone's border.
  for (const m of qr.path.matchAll(/M(\d+) (\d+)h(\d+)/g)) {
    const [x, y, w] = [Number(m[1]), Number(m[2]), Number(m[3])];
    assert.ok(x >= QUIET && y >= QUIET && x + w <= QUIET + qr.modules && y < QUIET + qr.modules, m[0]);
  }
  // A longer address still fits.
  assert.ok(qrPath(deviceLink(`https://${'a'.repeat(60)}.example.ts.net`, 'x'.repeat(32))).modules > qr.modules);
});

test("the page asks the app for a code, not its project's routes", () => {
  assert.equal(apiUrl('/api/login/device', 'demo'), '/api/login/device');
  assert.equal(apiUrl('/api/login-start', 'demo'), '/api/login-start');
});

test('the page asks the app for the public address, not its project\'s routes', () => {
  assert.equal(apiUrl('/api/public-url', 'demo'), '/api/public-url');
});

test('a typed pairing code is tidied as it is typed, and the waiting browser is summed up in one line', async () => {
  const { ago, pairSummary, tidyCode } = await import('../web/src/deviceLogin.js');
  assert.equal(tidyCode('k7qf'), 'K7QF');
  assert.equal(tidyCode('k7qf2'), 'K7QF-2');
  assert.equal(tidyCode(' k7 qf-2mx9 '), 'K7QF-2MX');
  assert.equal(tidyCode(''), '');
  assert.equal(ago(1000), 'just now');
  assert.equal(ago(20000), '20 s ago');
  assert.equal(ago(185000), '3 min ago');
  assert.equal(pairSummary({ browser: 'Chrome on Android', from: '100.64.0.5', age: 15000 }, 5000), 'Chrome on Android, from 100.64.0.5, 20 s ago');
});
