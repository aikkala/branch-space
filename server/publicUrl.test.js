// The public address (see publicUrl.js): validated as an origin, kept in <home>/public-url, read again when it changes,
// set from the page through /api/public-url, and printed with the login link next to the one on this computer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { startedText } from './background.js';
import { publicUrlRouter } from './publicUrlRoutes.js';
import { PUBLIC_LABEL, checkPublicUrl, loginLines, loginLinks, publicUrlFrom, readPublicUrl, readPublicUrlText, writePublicUrl } from './publicUrl.js';

const tempHome = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-public-')));

test('a public address is an http(s) origin: normalised, and empty means none', () => {
  assert.deepEqual(checkPublicUrl('https://bs.example.org'), { url: 'https://bs.example.org' });
  assert.deepEqual(checkPublicUrl('  https://bs.example.org/  '), { url: 'https://bs.example.org' });
  assert.deepEqual(checkPublicUrl('HTTPS://BS.Example.ORG:8443'), { url: 'https://bs.example.org:8443' });
  assert.deepEqual(checkPublicUrl('https://bs.example.org:443'), { url: 'https://bs.example.org' }, 'a default port is dropped');
  assert.deepEqual(checkPublicUrl('http://192.168.1.20:3001'), { url: 'http://192.168.1.20:3001' });
  assert.deepEqual(checkPublicUrl('https://machine.tailnet.ts.net'), { url: 'https://machine.tailnet.ts.net' });
  assert.deepEqual(checkPublicUrl('http://[fd7a:115c::1]:3001'), { url: 'http://[fd7a:115c::1]:3001' });
  for (const none of ['', '   ', null, undefined]) assert.deepEqual(checkPublicUrl(none), { url: null }, String(none));
});

test('a public address typed without a scheme gets one, as the page does', () => {
  assert.deepEqual(checkPublicUrl('bs.example.org'), { url: 'https://bs.example.org' });
  assert.deepEqual(checkPublicUrl('bs.example.org/'), { url: 'https://bs.example.org' });
  assert.deepEqual(checkPublicUrl('192.168.1.20:3001'), { url: 'http://192.168.1.20:3001' });
  assert.deepEqual(checkPublicUrl('localhost'), { url: 'http://localhost' });
  assert.deepEqual(checkPublicUrl('bs.example.org:8443'), { url: 'http://bs.example.org:8443' });
  assert.ok(checkPublicUrl('bs.example.org/x').error);
  assert.equal(readPublicUrlText('# note\nmachine.tailnet.ts.net\n'), 'https://machine.tailnet.ts.net');
});

test('a public address with a path, query, fragment or login, or another scheme, is refused with a reason', () => {
  for (const bad of [
    'https://bs.example.org/branch-space', 'https://bs.example.org/a/', 'https://bs.example.org?x=1', 'https://bs.example.org/?x=1',
    'https://bs.example.org#x', 'https://user@bs.example.org', 'https://user:pw@bs.example.org', 'https://',
  ]) {
    assert.ok(checkPublicUrl(bad).error, bad);
    assert.equal(checkPublicUrl(bad).url, undefined, bad);
  }
  assert.match(checkPublicUrl('ftp://bs.example.org').error, /web address/);
  assert.match(checkPublicUrl('javascript:alert(1)').error, /web address/);
  assert.match(checkPublicUrl('https://bs.example.org/x').error, /without a path/);
});

test('the file holds one line; comments and blank lines are skipped, and a bad one means none', () => {
  assert.equal(readPublicUrlText('https://bs.example.org\n'), 'https://bs.example.org');
  assert.equal(readPublicUrlText('# my proxy\n\nhttps://bs.example.org/\n'), 'https://bs.example.org');
  assert.equal(readPublicUrlText('https://bs.example.org/path\n'), null);
  assert.equal(readPublicUrlText(''), null);
});

test('the public address is written all at once, read back, and removed when empty', () => {
  const home = path.join(tempHome(), 'home');
  try {
    assert.equal(readPublicUrl(home), null);
    writePublicUrl(home, 'https://bs.example.org');
    assert.equal(fs.readFileSync(path.join(home, 'public-url'), 'utf8'), 'https://bs.example.org\n');
    assert.equal(readPublicUrl(home), 'https://bs.example.org');
    assert.deepEqual(fs.readdirSync(home), ['public-url'], 'no temporary file left behind');
    writePublicUrl(home, null);
    assert.equal(readPublicUrl(home), null);
    assert.deepEqual(fs.readdirSync(home), []);
    assert.doesNotThrow(() => writePublicUrl(home, null), 'clearing when there is none is fine');
  } finally {
    fs.rmSync(path.dirname(home), { recursive: true, force: true });
  }
});

test('the server reads the public address again when the file changes', () => {
  const home = tempHome();
  try {
    const pub = publicUrlFrom(home);
    assert.equal(pub.current(), null);
    assert.equal(pub.host(), null);
    fs.writeFileSync(pub.file, 'https://bs.example.org\n');
    assert.equal(pub.current(), 'https://bs.example.org');
    assert.equal(pub.host(), 'bs.example.org');
    fs.writeFileSync(pub.file, 'http://192.168.1.20:3001\n');
    assert.equal(pub.host(), '192.168.1.20:3001');
    fs.writeFileSync(pub.file, 'not a url\n');
    assert.equal(pub.current(), null);
    fs.rmSync(pub.file);
    assert.equal(pub.current(), null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('GET and POST /api/public-url show, save, normalise, clear and refuse', async () => {
  const home = tempHome();
  const app = express();
  app.use(express.json());
  app.use('/api/public-url', publicUrlRouter(home));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/public-url`;
  const post = (body) => fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.deepEqual(await (await fetch(base)).json(), { url: null });
    let res = await post({ url: ' HTTPS://BS.example.org/ ' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { url: 'https://bs.example.org' });
    assert.equal(readPublicUrl(home), 'https://bs.example.org');
    assert.deepEqual(await (await fetch(base)).json(), { url: 'https://bs.example.org' });
    // Refused: nothing changes.
    for (const bad of [{ url: 'https://bs.example.org/x' }, { url: 'https://u:p@bs.example.org' }]) {
      res = await post(bad);
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.ok((await res.json()).error);
    }
    assert.equal((await post({})).status, 400);
    assert.equal((await post({ url: 5 })).status, 400);
    assert.equal(readPublicUrl(home), 'https://bs.example.org');
    // Empty clears it.
    res = await post({ url: '' });
    assert.deepEqual(await res.json(), { url: null });
    assert.equal(fs.existsSync(path.join(home, 'public-url')), false);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the login links to print: just this computer\'s, or both with the public one said apart', () => {
  const links = loginLinks({ local: 'http://127.0.0.1:3001/', publicUrl: null, token: 'tok' });
  assert.deepEqual(links, { local: 'http://127.0.0.1:3001/?token=tok', public: null });
  assert.deepEqual(loginLines({ links, first: 'branch-space: ' }), ['branch-space: http://127.0.0.1:3001/?token=tok']);
  const both = loginLinks({ local: 'http://127.0.0.1:3001/', publicUrl: 'https://bs.example.org', token: 'tok' });
  assert.equal(both.public, 'https://bs.example.org/?token=tok');
  const lines = loginLines({ links: both, first: 'branch-space: ', rest: 'branch-space: ' });
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^branch-space: this computer: +http:\/\/127\.0\.0\.1:3001\/\?token=tok$/);
  assert.ok(lines[1].startsWith(`branch-space: ${PUBLIC_LABEL} https://bs.example.org/?token=tok`));
  // (Their addresses line up.)
  assert.equal(lines[0].indexOf('http'), lines[1].indexOf('https'));
});

test('--background says both links when a public address is set, and as before when not', () => {
  const home = tempHome();
  try {
    fs.writeFileSync(path.join(home, 'token'), 'a-token-for-the-background-test-0123456789\n');
    const plain = startedText({ port: 3999, home });
    assert.match(plain, /^Branch Space is running in the background: http:\/\/127\.0\.0\.1:3999\/\?token=a-token-for-the-background-test-0123456789\n/);
    writePublicUrl(home, 'https://bs.example.org');
    const both = startedText({ port: 3999, home });
    assert.match(both, /^Branch Space is running in the background:\n {2}this computer: +http:\/\/127\.0\.0\.1:3999\/\?token=a-token-for-the-background-test-0123456789\n {2}public address, for other devices: https:\/\/bs\.example\.org\/\?token=a-token-for-the-background-test-0123456789\nYou can close this terminal\./);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
