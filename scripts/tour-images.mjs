// The phone tour's comparison with an earlier run: reads two screenshots (PNG, as Chrome saves them), tells how much
// of the picture changed and where, and writes a picture marking the changes. No packages: Node's zlib does the
// (de)compression.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A PNG file's pixels as { width, height, data } (data: 4 bytes per pixel, red green blue alpha). 8-bit, not interlaced. */
export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('Not a PNG picture.');
  let width = 0, height = 0, depth = 0, type = 0, interlace = 0;
  const idat = [];
  let palette = null, alphas = null;
  for (let at = 8; at < buf.length;) {
    const len = buf.readUInt32BE(at);
    const kind = buf.toString('ascii', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + len);
    if (kind === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]; type = body[9]; interlace = body[12];
    } else if (kind === 'PLTE') palette = body;
    else if (kind === 'tRNS') alphas = body;
    else if (kind === 'IDAT') idat.push(body);
    else if (kind === 'IEND') break;
    at += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (depth !== 8 || !channels || interlace) throw new Error(`Can't read this kind of PNG (depth ${depth}, type ${type}${interlace ? ', interlaced' : ''}).`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[x - channels] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[x] = v & 255;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * channels;
    let r, g, b, al = 255;
    if (type === 2 || type === 6) { r = pixels[s]; g = pixels[s + 1]; b = pixels[s + 2]; if (type === 6) al = pixels[s + 3]; }
    else if (type === 3) { const k = pixels[s]; r = palette[k * 3]; g = palette[k * 3 + 1]; b = palette[k * 3 + 2]; if (alphas && k < alphas.length) al = alphas[k]; }
    else { r = g = b = pixels[s]; if (type === 4) al = pixels[s + 1]; }
    data.set([r, g, b, al], i * 4);
  }
  return { width, height, data };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A PNG file (as a Buffer) of { width, height, data } (4 bytes per pixel). */
export function encodePng({ width, height, data }) {
  const chunk = (kind, body) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const kb = Buffer.concat([Buffer.from(kind, 'ascii'), body]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(kb));
    return Buffer.concat([len, kb, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  return Buffer.concat([SIGNATURE, chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * How two pictures differ: { sameSize, share (0–1 of the pixels changed), box: { left, top, right, bottom } of the
 * changes or null, marked: a picture of the new one, dimmed, with the changed pixels in bright red }. A pixel counts as
 * changed when one of its colours moved by more than `tolerance` (small shifts from smoothing are not changes).
 */
export function comparePictures(before, after, { tolerance = 40 } = {}) {
  if (before.width !== after.width || before.height !== after.height) return { sameSize: false, share: 1, box: null, marked: null };
  const { width, height } = after;
  const marked = new Uint8Array(after.data.length);
  let changed = 0, left = width, top = height, right = -1, bottom = -1;
  for (let i = 0, p = 0; p < width * height; p++, i += 4) {
    const d = Math.max(Math.abs(before.data[i] - after.data[i]), Math.abs(before.data[i + 1] - after.data[i + 1]), Math.abs(before.data[i + 2] - after.data[i + 2]));
    if (d > tolerance) {
      changed += 1;
      const x = p % width, y = (p - x) / width;
      if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; if (y > bottom) bottom = y;
      marked.set([255, 40, 60, 255], i);
    } else marked.set([after.data[i] * 0.35, after.data[i + 1] * 0.35, after.data[i + 2] * 0.35, 255], i);
  }
  return { sameSize: true, share: changed / (width * height), changed, box: changed ? { left, top, right: right + 1, bottom: bottom + 1 } : null, marked: { width, height, data: marked } };
}

/**
 * Compares each screenshot in `rows` (taken into `out`) with the picture of the same name in `earlier`. Copies the
 * earlier picture of each changed one to `out/before/` and writes the marked picture to `out/changes/`. Sets on
 * each row `change`: { status: 'same' | 'changed' | 'new' | 'size', share, box, before, marks }. Returns the names of
 * the earlier pictures that this run no longer has. Changes smaller than `minShare` of the picture (a clock or a
 * number that moved on, say) count as the same; `share` says how small.
 */
export function compareRuns(rows, { out, earlier, minShare = 0.003 }) {
  const beforeDir = path.join(out, 'before');
  const marksDir = path.join(out, 'changes');
  for (const r of rows) {
    if (r.error || !r.file) continue;
    const old = path.join(earlier, r.file);
    if (!fs.existsSync(old)) { r.change = { status: 'new' }; continue; }
    try {
      const a = decodePng(fs.readFileSync(old));
      const b = decodePng(fs.readFileSync(path.join(out, r.file)));
      const c = comparePictures(a, b);
      if (!c.sameSize) {
        fs.mkdirSync(beforeDir, { recursive: true });
        fs.copyFileSync(old, path.join(beforeDir, r.file));
        r.change = { status: 'size', before: `before/${r.file}`, was: `${a.width}x${a.height}` };
      } else if (c.share >= minShare) {
        fs.mkdirSync(beforeDir, { recursive: true });
        fs.mkdirSync(marksDir, { recursive: true });
        fs.copyFileSync(old, path.join(beforeDir, r.file));
        fs.writeFileSync(path.join(marksDir, r.file), encodePng(c.marked));
        r.change = { status: 'changed', share: c.share, box: c.box, before: `before/${r.file}`, marks: `changes/${r.file}` };
      } else r.change = { status: 'same', share: c.share };
    } catch (err) {
      r.change = { status: 'error', error: err.message };
    }
  }
  const now = new Set(rows.map((r) => r.file));
  let gone = [];
  try { gone = fs.readdirSync(earlier).filter((f) => f.endsWith('.png') && !now.has(f)); } catch { /* no earlier folder */ }
  return gone;
}

/** A change in plain words: "about 3% of the picture, around 0–390 × 600–844". */
export function describeChange(change) {
  if (!change) return '';
  if (change.status === 'new') return 'new: no picture of it in the earlier run';
  if (change.status === 'size') return `the picture's size changed (was ${change.was})`;
  if (change.status === 'error') return `couldn't compare: ${change.error}`;
  if (change.status !== 'changed') return '';
  const pct = change.share * 100;
  const amount = pct < 1 ? 'less than 1%' : `about ${Math.round(pct)}%`;
  const b = change.box;
  return `${amount} of the picture changed${b ? `, around ${b.left}–${b.right} × ${b.top}–${b.bottom} px` : ''}`;
}
