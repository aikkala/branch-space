import qrcode from 'qrcode-generator';

// Settings → App → "Log in another device" (DeviceLogin.jsx): the address the other device uses for this computer, the
// one-time login link (<address>/?once=<code>, see server/loginToken.js) and its QR code. Kept apart from the component
// so the tests can run it in Node.

const KEY = 'branch-space-device-address';

/** Whether `origin` is an address only this computer can open (localhost, 127.x.x.x, [::1], 0.0.0.0). */
export function isLocalAddress(origin) {
  let host;
  try {
    host = new URL(String(origin)).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === 'localhost' || host.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(host) || host === '[::1]' || host === '0.0.0.0';
}

/**
 * The address the person typed for the other device, as an origin (scheme, host and port, no path), or null when it
 * isn't one. Without a scheme: http:// for an IP address, localhost or a given port, else https:// (as `tailscale
 * serve` gives).
 */
export function normalAddress(typed) {
  let s = String(typed ?? '').trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    const host = s.split(/[/?#]/)[0];
    const plain = /^(\d+\.\d+\.\d+\.\d+|localhost|\[[0-9a-f:]+\])(:\d+)?$/i.test(host) || /:\d+$/.test(host);
    s = `${plain ? 'http' : 'https'}://${s}`;
  }
  try {
    const u = new URL(s);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** The link that logs another browser in once: `<address>/?once=<code>`. */
export const deviceLink = (address, code) => `${address}/?once=${encodeURIComponent(code)}`;

/** `ms` as minutes and seconds ("4:05"), counted up so 0:00 shows only once it has run out. */
export function timeLeft(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The address typed for the other device, kept in this browser ('' when none). */
export function loadAddress(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

/** Keep the typed address in this browser (an empty one is forgotten). */
export function saveAddress(text, storage = globalThis.localStorage) {
  try {
    if (String(text ?? '').trim()) storage?.setItem(KEY, String(text).trim());
    else storage?.removeItem(KEY);
  } catch {
    /* private mode: just not kept */
  }
}

/** The quiet zone around a QR code, in modules (the standard asks for 4). */
export const QUIET = 4;

/**
 * The QR code of `text`: `size`, its width in modules with the quiet zone on every side, and `path`, an SVG path of its
 * dark modules (one unit each), to draw dark on a white square of that size. `modules` is the code's own width.
 */
export function qrPath(text, { level = 'M' } = {}) {
  const qr = qrcode(0, level);
  qr.addData(String(text), 'Byte');
  qr.make();
  const modules = qr.getModuleCount();
  let path = '';
  for (let r = 0; r < modules; r++) {
    for (let c = 0; c < modules; c++) {
      if (!qr.isDark(r, c)) continue;
      // (A run of dark modules on a row is one rectangle.)
      let end = c;
      while (end + 1 < modules && qr.isDark(r, end + 1)) end++;
      path += `M${c + QUIET} ${r + QUIET}h${end - c + 1}v1h-${end - c + 1}z`;
      c = end;
    }
  }
  return { size: modules + 2 * QUIET, modules, path, isDark: (r, c) => qr.isDark(r, c) };
}
