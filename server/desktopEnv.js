// Started at login, Branch Space often runs before the desktop is there, so it doesn't know on which screen to open a
// window (a chart a command shows, "Open" on a file Claude made) or where the sign-in helper for git is. The desktop
// tells the login service (systemd) once it is ready; this keeps asking it and takes those settings over, so whatever
// Branch Space starts from then on has them, also after logging out of the desktop and in again.

import { execFile } from 'node:child_process';

/** The settings taken over. None is a password or key: they say where the screen, the desktop and its helpers are. */
export const DESKTOP_VARS = [
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'SSH_AUTH_SOCK',
  'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE', 'XDG_SESSION_DESKTOP', 'XDG_MENU_PREFIX', 'XDG_DATA_DIRS', 'XDG_CONFIG_DIRS',
  'DESKTOP_SESSION', 'GNOME_DESKTOP_SESSION_ID', 'KDE_FULL_SESSION', 'KDE_SESSION_VERSION', 'SWAYSOCK', 'HYPRLAND_INSTANCE_SIGNATURE',
  'XMODIFIERS', 'GTK_IM_MODULE', 'QT_IM_MODULE',
];

const ESCAPES = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b' };

/** The settings in what `systemctl --user show-environment` prints (odd values are written as $'…' there). */
export function parseEnvironment(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const at = line.indexOf('=');
    if (at <= 0) continue;
    let value = line.slice(at + 1);
    const quoted = /^\$'(.*)'$/.exec(value);
    if (quoted) value = quoted[1].replace(/\\(?:x([0-9a-fA-F]{2})|(.))/g, (_m, hex, c) => (hex ? String.fromCharCode(parseInt(hex, 16)) : ESCAPES[c] ?? c));
    out[line.slice(0, at)] = value;
  }
  return out;
}

/**
 * Take the desktop's settings from `found` over into `env` (changed in place). One taken before (`taken`, a Set) that
 * is gone now, as after logging out of the desktop, is removed again. Returns whether there is a screen to open
 * windows on.
 */
export function takeDesktopSettings(env, found, taken = new Set()) {
  for (const name of DESKTOP_VARS) {
    if (found[name]) {
      env[name] = found[name];
      taken.add(name);
    } else if (taken.has(name)) {
      delete env[name];
      taken.delete(name);
    }
  }
  return !!(env.DISPLAY || env.WAYLAND_DISPLAY);
}

const askSystemd = () =>
  new Promise((resolve) => {
    execFile('systemctl', ['--user', 'show-environment'], { timeout: 10000 }, (err, stdout) => resolve(err ? null : stdout));
  });

/**
 * Keep `env` up to date with the desktop's settings: asked every few seconds until there is a screen (for the first
 * minutes), then once a minute. `ask` resolves with the settings as text, or null when there is nobody to ask. Returns a
 * function that stops it.
 */
export function followDesktop(env = process.env, { ask = askSystemd, soonMs = 3000, laterMs = 60000, hurryMs = 300000 } = {}) {
  const taken = new Set();
  const started = Date.now();
  let timer = null;
  let stopped = false;
  const look = async () => {
    const text = await ask();
    if (stopped) return;
    const screen = text === null ? false : takeDesktopSettings(env, parseEnvironment(text), taken);
    timer = setTimeout(look, !screen && Date.now() - started < hurryMs ? soonMs : laterMs);
    timer.unref?.();
  };
  look();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
