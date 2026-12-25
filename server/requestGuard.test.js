import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allowedHost, allowedHostsFrom, hostName, readAllowedHosts, refusal, sameOrigin } from './requestGuard.js';

test('hostName takes the plain name out of a Host header or an origin\'s host', () => {
  assert.equal(hostName('127.0.0.1:3001'), '127.0.0.1');
  assert.equal(hostName('LocalHost:3001'), 'localhost');
  assert.equal(hostName('[::1]:3001'), '::1');
  assert.equal(hostName('laptop.tail1234.ts.net'), 'laptop.tail1234.ts.net');
  assert.equal(hostName('localhost.:3001'), 'localhost');
  // (Never a name hidden behind user info or a path.)
  assert.equal(hostName('evil.example@127.0.0.1'), null);
  assert.equal(hostName('127.0.0.1/evil'), null);
  assert.equal(hostName(''), null);
  assert.equal(hostName(undefined), null);
});

test('only addresses of this computer, IP addresses, its own name, Tailscale names and listed names are answered', () => {
  const opts = { hostname: 'my-laptop' };
  for (const ok of ['127.0.0.1:3001', 'localhost:3001', 'app.localhost', '[::1]:3001', '0.0.0.0:3001', '192.168.1.20:8080',
    '100.101.102.103', 'laptop.tail1234.ts.net', 'my-laptop:3001', 'MY-LAPTOP.local']) {
    assert.equal(allowedHost(ok, opts), true, ok);
  }
  for (const bad of ['evil.example:3001', 'localhost.evil.example', '127.0.0.1.nip.io', 'ts.net.evil.example', 'my-laptop.evil.example', '', undefined]) {
    assert.equal(allowedHost(bad, opts), false, String(bad));
  }
  const extra = readAllowedHosts('# my proxy\nbranch.example.org\n.home.arpa  # the whole home network\n\n');
  assert.deepEqual(extra, ['branch.example.org', '.home.arpa']);
  assert.equal(allowedHost('branch.example.org:443', { ...opts, extra }), true);
  assert.equal(allowedHost('pi.home.arpa', { ...opts, extra }), true);
  assert.equal(allowedHost('home.arpa', { ...opts, extra }), true);
  assert.equal(allowedHost('other.example.org', { ...opts, extra }), false);
});

test('a change is only taken from the page it was sent to, or from a program that is no browser', () => {
  const host = '127.0.0.1:3001';
  assert.equal(sameOrigin({ host, origin: 'http://127.0.0.1:3001' }), true);
  assert.equal(sameOrigin({ host }), true); // the branch-space command, curl
  assert.equal(sameOrigin({ host, 'sec-fetch-site': 'same-origin' }), true);
  assert.equal(sameOrigin({ host, 'sec-fetch-site': 'none' }), true); // typed into the address bar
  assert.equal(sameOrigin({ host, origin: 'https://evil.example' }), false);
  assert.equal(sameOrigin({ host, origin: 'http://localhost:3001' }), false);
  assert.equal(sameOrigin({ host, origin: 'null' }), false); // a sandboxed page, such as one a job made
  assert.equal(sameOrigin({ host, origin: 'file://' }), false);
  assert.equal(sameOrigin({ host, 'sec-fetch-site': 'cross-site' }), false);
  assert.equal(sameOrigin({ host, 'sec-fetch-site': 'same-site' }), false);
  // Through a proxy: as the browser reached it (Tailscale passes the name on; nginx says it in X-Forwarded-Host).
  assert.equal(sameOrigin({ host: 'laptop.tail1234.ts.net', origin: 'https://laptop.tail1234.ts.net' }), true);
  assert.equal(sameOrigin({ host: 'laptop.tail1234.ts.net:443', origin: 'https://laptop.tail1234.ts.net' }), true);
  assert.equal(sameOrigin({ host, 'x-forwarded-host': 'phone.example.org', origin: 'https://phone.example.org' }), true);
});

test('refusal lets reads through from anywhere on an allowed address, and says what to do about a refused name', () => {
  const file = '/home/me/.branch-space/allowed-hosts';
  assert.equal(refusal({ method: 'GET', headers: { host: '127.0.0.1:3001', origin: 'https://evil.example' } }, { file }), null);
  assert.equal(refusal({ method: 'POST', headers: { host: '127.0.0.1:3001', origin: 'http://127.0.0.1:3001' } }, { file }), null);
  assert.match(refusal({ method: 'POST', headers: { host: '127.0.0.1:3001', origin: 'https://evil.example' } }, { file }), /only takes changes from its own page/);
  assert.doesNotMatch(refusal({ method: 'POST', headers: { host: '127.0.0.1:3001', origin: 'https://evil.example' } }, { file }), /proxy/);
  // A proxy that sends Host: 127.0.0.1 but doesn't say where it was reached: the refusal says how to set it up.
  assert.match(refusal({ method: 'POST', headers: { host: '127.0.0.1:3001', origin: 'https://laptop.tail1234.ts.net' } }, { file }), /X-Forwarded-Host/);
  // DNS rebinding: the page's own name, pointed at this computer, matches its Origin, but isn't an address Branch Space answers to.
  const why = refusal({ method: 'POST', headers: { host: 'evil.example:3001', origin: 'http://evil.example:3001' } }, { file, hostname: 'my-laptop' });
  assert.match(why, /doesn't answer requests sent to "evil\.example"/);
  assert.ok(why.includes(file));
  assert.match(refusal({ method: 'GET', headers: { host: 'evil.example:3001' } }, { file, hostname: 'my-laptop' }), /evil\.example/);
});

test('names added to the allowed-hosts file count at once, without a restart', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'allowed-hosts-'));
  try {
    const hosts = allowedHostsFrom(home);
    assert.deepEqual(hosts.names(), []);
    fs.writeFileSync(hosts.file, 'phone.example.org\n');
    assert.deepEqual(hosts.names(), ['phone.example.org']);
    fs.writeFileSync(hosts.file, 'phone.example.org\nother.example.org\n');
    assert.deepEqual(hosts.names(), ['phone.example.org', 'other.example.org']);
    fs.rmSync(hosts.file);
    assert.deepEqual(hosts.names(), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the public address\'s host counts as allowed, as if it were in allowed-hosts, and changes apply at once', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'public-host-'));
  try {
    const hosts = allowedHostsFrom(home);
    const publicFile = path.join(home, 'public-url');
    assert.equal(allowedHost('bs.example.org', { extra: hosts.names(), hostname: 'my-laptop' }), false);
    fs.writeFileSync(publicFile, 'https://bs.example.org\n');
    assert.deepEqual(hosts.names(), ['bs.example.org']);
    assert.equal(allowedHost('bs.example.org', { extra: hosts.names(), hostname: 'my-laptop' }), true);
    assert.equal(allowedHost('bs.example.org:8443', { extra: hosts.names(), hostname: 'my-laptop' }), true, 'with a port in the Host header');
    assert.equal(allowedHost('evil.example', { extra: hosts.names(), hostname: 'my-laptop' }), false, 'only that name');
    assert.equal(allowedHost('sub.bs.example.org', { extra: hosts.names(), hostname: 'my-laptop' }), false, 'not its subdomains');
    // A public address on another port: the name is what counts (as with an allowed-hosts line).
    fs.writeFileSync(publicFile, 'https://other.example.org:8443\n');
    assert.deepEqual(hosts.names(), ['other.example.org']);
    // Next to the allowed-hosts file, which keeps working as before.
    fs.writeFileSync(hosts.file, 'phone.example.org\n.corp.example\n');
    assert.deepEqual(hosts.names(), ['phone.example.org', '.corp.example', 'other.example.org']);
    assert.equal(allowedHost('printer.corp.example', { extra: hosts.names(), hostname: 'my-laptop' }), true);
    assert.equal(allowedHost('phone.example.org', { extra: hosts.names(), hostname: 'my-laptop' }), true);
    // A public address that is no valid address adds nothing.
    fs.writeFileSync(publicFile, 'https://bs.example.org/with/a/path\n');
    assert.deepEqual(hosts.names(), ['phone.example.org', '.corp.example']);
    // Cleared: only the allowed-hosts file's names are left.
    fs.rmSync(publicFile);
    assert.deepEqual(hosts.names(), ['phone.example.org', '.corp.example']);
    fs.rmSync(hosts.file);
    assert.deepEqual(hosts.names(), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a request to the public address is answered, other names are refused with both ways to allow one', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'public-refusal-'));
  try {
    const hosts = allowedHostsFrom(home);
    const ask = (host, extra = {}) => refusal({ method: 'GET', headers: { host, ...extra } }, { extra: hosts.names(), hostname: 'my-laptop', file: hosts.file });
    const why = ask('bs.example.org');
    assert.match(why, /doesn't answer requests sent to "bs\.example\.org"/);
    assert.match(why, /public address/);
    assert.ok(why.includes(hosts.file));
    fs.writeFileSync(path.join(home, 'public-url'), 'https://bs.example.org\n');
    assert.equal(ask('bs.example.org'), null);
    // A change sent from the page at that address (through the proxy) is let through too.
    assert.equal(refusal({ method: 'POST', headers: { host: 'bs.example.org', origin: 'https://bs.example.org' } }, { extra: hosts.names(), hostname: 'my-laptop' }), null);
    assert.match(ask('evil.example'), /doesn't answer/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
