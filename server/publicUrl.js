import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withToken } from './loginToken.js';

// Branch Space's public address: the address other devices (a phone, another computer) reach it at through a reverse
// proxy or tunnel, such as https://bs.example.org or https://machine.tailnet.ts.net. It is one line in
// <home>/public-url, and not set by default. Where it is set:
//
// - The page: Settings → App → Log in another device ("Change"), which builds the QR code's link on it.
// - The file itself, with any editor. It is read again whenever it changes, like the token file (see tokenFrom).
//
// What it does: its host is answered to as if it were in <home>/allowed-hosts (see requestGuard.js), the Log in another
// device link is made on it, and the startup line, `--background` and the `branch-space` command print the login link on
// it next to the 127.0.0.1 one (see loginLinks).
//
// (No packages in here: the `branch-space` command reads it before its packages are installed. The routes are in
// publicUrlRoutes.js.)

/** The file in Branch Space's home folder holding the public address. */
export const PUBLIC_URL_FILE = 'public-url';

/**
 * `text` as a public address. `{ url }` is the address as an origin (`https://bs.example.org`, a port kept, nothing
 * after it), `url` null for empty text (no public address); `{ error }` says what is wrong, in words for the person.
 * Only http and https, an address and nothing else: no path, query, fragment or user name and password.
 */
export function checkPublicUrl(text) {
  let s = String(text ?? '').trim();
  if (!s) return { url: null };
  // No scheme: http:// for an IP address, localhost or a given port, else https:// (the same rule as the page's, see
  // checkAddress in web/src/deviceLogin.js), so a hand-edited file with a bare name works too.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^[a-z][a-z0-9+.-]*:(?!\d+(\/|$))/i.test(s)) {
    const host = s.split(/[/?#]/)[0];
    const plain = /^(\d+\.\d+\.\d+\.\d+|localhost|\[[0-9a-f:]+\])(:\d+)?$/i.test(host) || /:\d+$/.test(host);
    s = `${plain ? 'http' : 'https'}://${s}`;
  }
  const m = /^(https?):\/\/([^/?#@\s\\]+)\/?$/i.exec(s);
  if (!m) {
    if (!/^https?:\/\//i.test(s)) return { error: 'The public address must be a web address, http:// or https://, for example https://bs.example.org.' };
    return { error: 'Give only the address (scheme, name and port if any), without a path, query, fragment or user name, for example https://bs.example.org.' };
  }
  try {
    const u = new URL(`${m[1].toLowerCase()}://${m[2]}`);
    if (!u.hostname) throw new Error('no host');
    return { url: u.origin };
  } catch {
    return { error: `"${s}" isn't a web address.` };
  }
}

/** The address in the text of a public-url file: its first line that isn't blank or a comment, or null. */
export function readPublicUrlText(text) {
  const line = String(text ?? '').split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  return checkPublicUrl(line ?? '').url ?? null;
}

/** The public address in `<home>/public-url`, or null when none is set (or the file holds no valid address). */
export function readPublicUrl(home) {
  try {
    return readPublicUrlText(fs.readFileSync(path.join(home, PUBLIC_URL_FILE), 'utf8'));
  } catch {
    return null;
  }
}

/** Keep `url` (null: none) as the public address of `home`; an empty one removes the file. Written all at once. */
export function writePublicUrl(home, url) {
  const file = path.join(home, PUBLIC_URL_FILE);
  if (!url) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(temp, `${url}\n`);
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** The host of address `url` (an origin), lower case with its port, or null for none. */
const hostOf = (url) => {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
};

/** The public address of the home folder `home`, read again whenever its file changes. */
export function publicUrlFrom(home) {
  const file = path.join(home, PUBLIC_URL_FILE);
  let seen = null;
  let url = null;
  return {
    file,
    /** The public address now, or null. */
    current() {
      let stamp = null;
      try {
        const st = fs.statSync(file);
        stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
      } catch {
        /* none set */
      }
      if (stamp !== seen) {
        seen = stamp;
        url = stamp ? readPublicUrl(home) : null;
      }
      return url;
    },
    /** The public address's host (what a request is sent to, `bs.example.org` or `bs.example.org:8443`), or null. */
    host() {
      return hostOf(this.current());
    },
  };
}

/**
 * The login links to print, each with `token`: `local` (this computer's address `local`) and `public` (on the public
 * address `publicUrl`; null when none is set).
 */
export function loginLinks({ local, publicUrl, token }) {
  return { local: withToken(local, token), public: publicUrl ? withToken(`${publicUrl}/`, token) : null };
}

/** What the line with the login link on the public address starts with. */
export const PUBLIC_LABEL = 'public address, for other devices:';

/**
 * The lines that say where to log in: with no public address just `first` + the link (as it always was); with one, both
 * links, each said to be which. `first`: what comes before the link on the first line, `rest`: before each line after it.
 */
export function loginLines({ links, first, rest = '  ' }) {
  if (!links.public) return [`${first}${links.local}`];
  return [`${first}${'this computer:'.padEnd(PUBLIC_LABEL.length)} ${links.local}`, `${rest}${PUBLIC_LABEL} ${links.public}`];
}
