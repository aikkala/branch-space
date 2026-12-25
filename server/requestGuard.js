import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PUBLIC_URL_FILE, readPublicUrl } from './publicUrl.js';

// Who Branch Space answers. It runs commands, Claude and git on this computer for whoever reaches it, with no login,
// so it only answers its own page (see docs/security.md):
//
// - The address a request was sent to (its Host) must be one of this computer's: localhost (and *.localhost), an IP
//   address, this computer's own name, a Tailscale name (*.ts.net), or one listed in <home>/allowed-hosts. A web page
//   that points a name of its own at 127.0.0.1 ("DNS rebinding") sends its own name and is refused.
// - Anything that changes something (every method but GET, HEAD and OPTIONS) must come from Branch Space's own page:
//   a browser always says which page sent it (Origin), and that must be the address the page was opened at (through a
//   proxy too). With no Origin, a browser that says the request is cross-site (Sec-Fetch-Site) is refused; programs
//   that aren't browsers, such as the `branch-space` command, send neither and are let through.
//
// A phone reaching Branch Space through a tunnel or proxy keeps working when the proxy passes on an address of this
// computer (ssh -L, nginx's default), an IP address, or a Tailscale name (`tailscale serve`); any other name is the
// public address (<home>/public-url, see publicUrl.js) or goes in <home>/allowed-hosts.

/** The file listing further names Branch Space answers to, one per line ('#' starts a comment; '.example.com' also allows its subdomains). */
export const ALLOWED_HOSTS_FILE = 'allowed-hosts';

/**
 * The host name in `value` (a Host header, or the host of an Origin), lower case, without its port, an IPv6 address
 * without its brackets and a name without a dot at its end; null when it isn't a plain host name.
 */
export function hostName(value) {
  const s = String(value ?? '').trim().toLowerCase();
  if (!s || /[\s@/\\?#]/.test(s)) return null;
  let name;
  try {
    name = new URL(`http://${s}`).hostname;
  } catch {
    return null;
  }
  if (name.startsWith('[') && name.endsWith(']')) name = name.slice(1, -1);
  return name.replace(/\.$/, '') || null;
}

/** The names in an allowed-hosts file's `text`: one per line, lower case, comments and blank lines left out. */
export function readAllowedHosts(text) {
  return String(text ?? '')
    .split('\n')
    .map((l) => l.replace(/#.*/, '').trim().toLowerCase())
    .filter(Boolean)
    .map((l) => (l.startsWith('.') ? `.${hostName(l.slice(1)) ?? ''}` : hostName(l) ?? ''))
    .filter((l) => l && l !== '.');
}

/**
 * Whether Branch Space answers requests sent to `host` (a Host header): an address of this computer, an IP address,
 * this computer's own name (`hostname`, also with .local), a Tailscale name, or one of `extra` (see readAllowedHosts).
 * A name nobody but its owner can point at 127.0.0.1 is the point: those can't be used for DNS rebinding.
 */
export function allowedHost(host, { extra = [], hostname = os.hostname() } = {}) {
  const name = hostName(host);
  if (!name) return false;
  if (net.isIP(name)) return true;
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  // (Tailscale's own names: only Tailscale's name servers answer for them.)
  if (name.endsWith('.ts.net')) return true;
  const own = String(hostname ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (own && (name === own || name === `${own}.local`)) return true;
  return extra.some((e) => (e.startsWith('.') ? name === e.slice(1) || name.endsWith(e) : name === e));
}

/**
 * Whether request headers `headers` come from the page they were sent to (or from no browser at all): the page that
 * sent them (Origin) has the address they were sent to (Host, or what a proxy says it was reached at in
 * X-Forwarded-Host). A request with no Origin counts as from no browser unless Sec-Fetch-Site says it came from
 * another site. "null" (a sandboxed page, such as one a job made, or a local file) never counts.
 */
export function sameOrigin(headers = {}) {
  const origin = headers.origin;
  if (!origin) {
    const site = String(headers['sec-fetch-site'] ?? '').toLowerCase();
    return !site || site === 'same-origin' || site === 'none';
  }
  let from;
  try {
    from = new URL(origin);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(from.protocol) || !from.host) return false;
  // (Each address as the page's scheme would write it, so a default port written out still matches.)
  const asOrigin = (h) => {
    try {
      return new URL(`${from.protocol}//${h}`).host;
    } catch {
      return null;
    }
  };
  const own = [headers.host, ...String(headers['x-forwarded-host'] ?? '').split(',')]
    .map((h) => String(h ?? '').trim().toLowerCase())
    .filter(Boolean)
    .map(asOrigin);
  return own.includes(from.host.toLowerCase());
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The host (with port) of origin `origin`, or null for "null" and anything that isn't a web page's origin. */
const originHost = (origin) => {
  try {
    const u = new URL(String(origin ?? ''));
    return /^https?:$/.test(u.protocol) ? u.host : null;
  } catch {
    return null;
  }
};

/**
 * Why request `req` ({ method, headers }) is refused, in words for the person, or null when it is answered (see the
 * top of this file). `extra`: the further names from the allowed-hosts file at `file`.
 */
export function refusal(req, { extra = [], hostname, file = ALLOWED_HOSTS_FILE } = {}) {
  const host = req.headers?.host;
  if (!allowedHost(host, { extra, hostname })) {
    const name = hostName(host) ?? String(host ?? '');
    return `Branch Space doesn't answer requests sent to "${name}", so that another web site can't reach it by pointing that name at this computer. If you reach Branch Space through a proxy or tunnel at this address, set it as the public address (Settings → App → Log in another device → Change), or add the line ${name} to ${file}, and reload the page.`;
  }
  if (!READS.has(String(req.method ?? 'GET').toUpperCase()) && !sameOrigin(req.headers)) {
    // (A page at an address Branch Space answers to, sent on by a proxy that didn't say that address: set up the proxy.)
    const from = originHost(req.headers.origin);
    const through = !!from && allowedHost(from, { extra, hostname });
    return `Branch Space only takes changes from its own page, so another web site open in this browser can't make it run anything.${through ? ' If you reach Branch Space through a proxy, have it pass on the address it was reached at (Host, or X-Forwarded-Host).' : ''}`;
  }
  return null;
}

/**
 * The names Branch Space answers to besides its built-in ones, for `home`: those listed in `<home>/allowed-hosts` (see
 * readAllowedHosts) and the host of the public address in `<home>/public-url` (see publicUrl.js), as if it were listed.
 * Both files are read again whenever they change, so a name added to either works at once.
 */
export function allowedHostsFrom(home) {
  const file = path.join(home, ALLOWED_HOSTS_FILE);
  const publicFile = path.join(home, PUBLIC_URL_FILE);
  const stampOf = (f) => {
    try {
      const st = fs.statSync(f);
      return `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch {
      return null; // (no file)
    }
  };
  let seen = null;
  let names = [];
  return {
    file,
    names() {
      const stamp = `${stampOf(file)}|${stampOf(publicFile)}`;
      if (stamp !== seen) {
        seen = stamp;
        let listed = [];
        try {
          listed = stampOf(file) ? readAllowedHosts(fs.readFileSync(file, 'utf8')) : [];
        } catch {
          listed = [];
        }
        const url = readPublicUrl(home);
        const pub = url ? hostName(new URL(url).host) : null;
        names = pub ? [...listed, pub] : listed;
      }
      return names;
    },
  };
}

/**
 * Express middleware refusing (403) what `refusal` refuses, for Branch Space's home folder `home` (`hosts`: its
 * allowed-hosts file, see allowedHostsFrom). Each refused address is said once in the app log (`log`), so the person
 * can find why a phone's page doesn't open.
 */
export function guardRequests(home, { log = console, hostname, hosts = allowedHostsFrom(home) } = {}) {
  const told = new Set();
  return (req, res, next) => {
    const why = refusal(req, { extra: hosts.names(), hostname, file: hosts.file });
    if (!why) return next();
    const key = `${hostName(req.headers.host)}|${req.headers.origin ?? ''}`;
    if (!told.has(key) && told.size < 100) {
      told.add(key);
      log.warn?.(`branch-space: refused ${req.method} ${req.path} (Host ${req.headers.host ?? 'none'}, Origin ${req.headers.origin ?? 'none'}): ${why}`);
    }
    res.status(403);
    if (String(req.path).startsWith('/api/')) return res.json({ error: why });
    return res.type('text/plain').send(why);
  };
}
