import qrcode from 'qrcode-generator';

// Settings → App → "Log in another device" (DeviceLogin.jsx): the address the other device uses for this computer (the
// public address, see server/publicUrl.js, or else the one this page was opened at), the one-time login link
// (<address>/?once=<code>, see server/loginToken.js) and its QR code. Kept apart from the component so the tests can run
// it in Node.

// Where an earlier version kept the typed address, in this browser only (see oldAddress).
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
 * What the person typed for the public address, as an origin (scheme, host and port, nothing after it): `{ url }`, or
 * `{ error }` saying what is wrong. Without a scheme: http:// for an IP address, localhost or a given port, else https://
 * (as `tailscale serve` gives). An empty text is `{ url: null }` (no address). The same rule as the server's
 * (server/publicUrl.js), which has the last word.
 */
export function checkAddress(typed) {
  let s = String(typed ?? '').trim();
  if (!s) return { url: null };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    const host = s.split(/[/?#]/)[0];
    const plain = /^(\d+\.\d+\.\d+\.\d+|localhost|\[[0-9a-f:]+\])(:\d+)?$/i.test(host) || /:\d+$/.test(host);
    s = `${plain ? 'http' : 'https'}://${s}`;
  }
  if (!/^https?:\/\//i.test(s)) return { error: 'Use a web address: https://… or http://…' };
  if (!/^https?:\/\/[^/?#@\s\\]+\/?$/i.test(s)) return { error: 'Give only the address, without a path, query or user name: for example https://bs.example.org.' };
  try {
    const u = new URL(s);
    if (!u.hostname) throw new Error('no host');
    return { url: u.origin };
  } catch {
    return { error: 'That isn’t a web address.' };
  }
}

/** The address the other device opens: the public address when one is set, else this page's own `here`, unless only this computer can open that (then null: an address has to be given). */
export function addressFor(publicUrl, here) {
  if (publicUrl) return publicUrl;
  return here && !isLocalAddress(here) ? here : null;
}

/** The link that logs another browser in once: `<address>/?once=<code>`. */
export const deviceLink = (address, code) => `${address}/?once=${encodeURIComponent(code)}`;

/** `ms` as minutes and seconds ("4:05"), counted up so 0:00 shows only once it has run out. */
export function timeLeft(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The address an earlier version kept in this browser (it is now the app-wide public address): `{ typed }` and, with it,
 * `forget()` to remove it. `typed` is '' when there is none.
 */
export function oldAddress(storage = globalThis.localStorage) {
  let typed = '';
  try {
    typed = storage?.getItem(KEY) ?? '';
  } catch {
    /* private mode */
  }
  return {
    typed,
    forget() {
      try {
        storage?.removeItem(KEY);
      } catch {
        /* nothing to forget */
      }
    },
  };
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

// ---- logging a device in by its code (see server/pairLogin.js) -------------------------------------------------------

/** A typed code tidied as the person types it: capitals, letters and digits, with the dash after the fourth ("k7qf2mx" → "K7QF-2MX"). */
export function tidyCode(typed) {
  const s = String(typed ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 7);
  return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}

/** `ms` ago, roughly: "just now", "20 s ago", "3 min ago". */
export function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 3) return 'just now';
  if (s < 60) return `${s} s ago`;
  return `${Math.floor(s / 60)} min ago`;
}

/**
 * What the person approving is told about the waiting browser: "Chrome on Android, from 100.64.0.5, 20 s ago".
 * `request`: the server's details ({ browser, from, age }), `since`: how long ago they came.
 */
export const pairSummary = (request, since = 0) => `${request.browser}, from ${request.from}, ${ago((request.age ?? 0) + since)}`;
