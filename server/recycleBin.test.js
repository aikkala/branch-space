// Run with: npm test
// The Windows Recycle Bin (server/recycleBin.js): files go into the person's own folder in the bin of their disk, under
// Windows' own kind of name, next to the note "Restore" reads; that folder is never made or replaced by Branch Space, and
// a file already in the bin is never replaced. (A test folder stands in for the disk, so this runs on any computer.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BinError, binFor, moveToBin, recycleNote } from './recycleBin.js';

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';

function disk() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-recycle-')));
  const bin = path.join(dir, '$Recycle.Bin', SID);
  const opts = { platform: 'win32', sid: SID, top: dir };
  return { dir, bin, opts, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the note says where the file was, how big it was and when it went, as Windows 10 writes it', () => {
  const when = new Date(Date.UTC(2026, 11, 11, 9, 30, 0));
  const note = recycleNote('C:\\Users\\Ann\\project\\täble.csv', 1234, when);
  assert.equal(note.readBigInt64LE(0), 2n, 'its form');
  assert.equal(note.readBigInt64LE(8), 1234n);
  // (Windows counts in tenths of a microsecond since 1601.)
  assert.equal(note.readBigInt64LE(16), 134414550000000000n);
  const chars = note.readInt32LE(24);
  assert.equal(chars, 'C:\\Users\\Ann\\project\\täble.csv'.length + 1, 'with the closing zero');
  assert.equal(note.length, 28 + chars * 2);
  assert.equal(note.subarray(28, 28 + (chars - 1) * 2).toString('utf16le'), 'C:\\Users\\Ann\\project\\täble.csv');
  assert.equal(note.readUInt16LE(note.length - 2), 0);
});

test('files go into the person\'s own Recycle Bin folder under names of their own, and one already there is never replaced', () => {
  const d = disk();
  try {
    fs.mkdirSync(d.bin, { recursive: true });
    const bin = binFor(d.dir, d.opts);
    assert.equal(bin.files, d.bin);
    const put = (name, text) => {
      fs.writeFileSync(path.join(d.dir, name), text);
      return path.basename(moveToBin(path.join(d.dir, name), bin));
    };
    const a = put('out.txt', '1');
    const b = put('out.txt', '22');
    const c = put('.env', '3');
    assert.match(a, /^\$R[A-Z0-9]{6}\.txt$/);
    assert.match(b, /^\$R[A-Z0-9]{6}\.txt$/);
    assert.notEqual(a, b);
    assert.match(c, /^\$R[A-Z0-9]{6}$/, 'a name that is all extension keeps none, as in Windows');
    for (const [name, text] of [[a, '1'], [b, '22'], [c, '3']]) {
      assert.equal(fs.readFileSync(path.join(d.bin, name), 'utf8'), text);
      const note = fs.readFileSync(path.join(d.bin, `$I${name.slice(2)}`));
      assert.equal(note.readBigInt64LE(8), BigInt(text.length));
    }
    assert.equal(fs.readdirSync(d.bin).length, 6);
    assert.equal(fs.existsSync(path.join(d.dir, 'out.txt')), false);
  } finally {
    d.done();
  }
});

test('a file that can\'t be moved stays where it was, and leaves no note behind', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs folder rights as on Linux and Mac' }, () => {
  const d = disk();
  const locked = path.join(d.dir, 'locked');
  try {
    fs.mkdirSync(d.bin, { recursive: true });
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, 'a.out'), '1');
    fs.chmodSync(locked, 0o555);
    assert.throws(() => moveToBin(path.join(locked, 'a.out'), binFor(d.dir, d.opts)), { code: 'EACCES' });
    assert.ok(fs.existsSync(path.join(locked, 'a.out')));
    assert.deepEqual(fs.readdirSync(d.bin), []);
  } finally {
    fs.chmodSync(locked, 0o755);
    d.done();
  }
});

test('without the person\'s own Recycle Bin folder, or with a link in its place, nothing can be deleted and nothing is made', () => {
  const d = disk();
  try {
    const refused = (opts = d.opts) => assert.throws(() => binFor(d.dir, { make: true, ...opts }), (err) => err instanceof BinError && /no Recycle Bin[^]*File Explorer/.test(err.message));
    refused();
    assert.equal(fs.existsSync(path.join(d.dir, '$Recycle.Bin')), false, 'Windows makes it, never Branch Space');
    // (A link to somewhere else in its place.)
    fs.mkdirSync(path.join(d.dir, '$Recycle.Bin'));
    fs.mkdirSync(path.join(d.dir, 'elsewhere'));
    fs.symlinkSync(path.join(d.dir, 'elsewhere'), d.bin, 'junction');
    refused();
    fs.rmSync(d.bin);
    fs.writeFileSync(d.bin, 'not a folder');
    refused();
    // When who the person is can't be found out.
    assert.throws(() => binFor(d.dir, { ...d.opts, sid: null }), /couldn't find out who you are/);
    assert.throws(() => binFor(path.join(d.dir, 'gone'), d.opts), /isn't there any more/);
  } finally {
    d.done();
  }
});
