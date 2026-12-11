// "Start Branch Space when I log in" (Settings → App, off by default).
//
// Turning it on writes two things, and starts or stops nothing (it takes effect at the next login):
// - A small start script in Branch Space's own folder (~/.branch-space/login/start.sh). It starts Branch Space the way
//   the copy in which the switch was turned on was started: through bin/branch-space.js or scripts/self-host.sh, never
//   server/index.js itself, since those two do the updating, restarting and switching of versions. A program started at
//   login lacks the terminal's settings, so the script has the ones Branch Space needs (see keptSettings), finds Node.js
//   again when nvm replaced it, and writes a plain message to the app log when Branch Space can't be started, for
//   example because its folder was moved.
// - Something that makes the computer run that script at login. Each way to do that is a "starter" (see STARTERS): on
//   Linux a systemd user service, which needs no administrator rights, or else the desktop's own list of programs to
//   start; on a Mac a "launch agent", a small file in ~/Library/LaunchAgents that the Mac reads at login. Windows has
//   none yet: a starter for it needs the same few functions.
//
// The switch shows what the computer itself says (is the service on?), not something Branch Space remembers.

import { execFile } from 'node:child_process';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { logFile } from './appLog.js';
import { defaultHome, isTestCopy } from './home.js';
import { STATE_DIR } from './projects.js';

export const SERVICE = 'branch-space.service';
const DESKTOP_FILE = 'branch-space.desktop';
/** What the Mac knows it by; its file has the same name. */
export const AGENT = 'branch-space.login';
const DEFAULT_PORT = 3001;

/** Why a test copy doesn't have the switch. */
export const TEST_COPY_LOGIN_NOTE =
  'Only available in your main Branch Space. This is a test copy (started with --home), so it never changes what starts when you log in.';

// ---- how this copy was started ------------------------------------------------------------------------------------

/**
 * How the running server was started, from its own settings: { way: 'command' | 'self-host', folder, script, port,
 * runner }, or null when it was started in another way (npm run dev, for example), which can't be repeated at login.
 * `repo`: the project the server was given, which for self-host is the folder the script is in.
 */
export function startMethod({ env = process.env, appDir, repo = null, port = DEFAULT_PORT }) {
  if (env.BRANCH_SPACE_UPDATE_BRANCH && env.BRANCH_SPACE_BRANCH_FILE && repo) {
    const folder = path.resolve(repo);
    return {
      way: 'self-host',
      folder,
      script: path.join(folder, 'scripts', 'self-host.sh'),
      port,
      // (The pinned copy it runs from: the script's RUNNER, which names the branch file too.)
      runner: env.BRANCH_SPACE_BRANCH_FILE.replace(/\.branch$/, ''),
    };
  }
  if (env.BRANCH_SPACE_SUPERVISED === '1' && env.BRANCH_SPACE_REOPEN_FILE) {
    return { way: 'command', folder: appDir, script: path.join(appDir, 'bin', 'branch-space.js'), port, runner: null };
  }
  return null;
}

// Settings from the terminal that Branch Space reads, or the programs it runs need to find their own. Only these are
// written down; none is meant to hold a password or key (and see noSecret).
const KEPT = [
  'LANG', 'LC_ALL', 'NVM_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'CLAUDE_BIN', 'GH_BIN', 'CLAUDE_CONFIG_DIR', 'GH_CONFIG_DIR', 'CLAUDE_MODEL', 'CLAUDE_ALLOWED_TOOLS',
  'DATA_DIR', 'CLONE_DIR', 'DEFAULT_BRANCH', 'REMOTE_SYNC_SECONDS', 'PR_CHECK_SECONDS',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
];

// Sign-ins some people keep in their terminal's settings. They are never written down; the switch says so.
const SIGN_INS = ['GH_TOKEN', 'GITHUB_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];

/** An address can hold a name and password (a proxy's, for example): those are not written down. */
const noSecret = (value) => !/:\/\/[^/\s]*@/.test(value) && !/^[^/\s]+:[^/\s]*@/.test(value);

/**
 * The PATH to start with at login: the terminal's, without folders that are only there for one run (packages of the
 * project `npm run` was started in, Branch Space's own helpers for Claude), and with Node.js's folder and the usual
 * ones added when they are missing.
 */
export function loginPath({ path: terminalPath = '', node = process.execPath, homedir = os.homedir(), stateDir = STATE_DIR } = {}) {
  const inside = (folder, parent) => folder === parent || folder.startsWith(parent + path.sep);
  const temporary = (p) => /[/\\]node_modules[/\\]/.test(`${p}/`) || inside(p, stateDir) || inside(p, defaultHome(homedir));
  const list = String(terminalPath).split(path.delimiter).filter((p) => path.isAbsolute(p) && !/[\r\n]/.test(p) && !temporary(p));
  if (!list.includes(path.dirname(node))) list.unshift(path.dirname(node));
  list.push(path.join(homedir, '.local', 'bin'), '/usr/local/bin', '/usr/bin', '/bin');
  return [...new Set(list)].join(path.delimiter);
}

/** The terminal's settings to start with at login, besides PATH (see KEPT). */
export function keptSettings(env = process.env, method = { way: 'command' }) {
  const out = {};
  // (self-host.sh starts from this branch instead of main, when given.)
  for (const name of [...KEPT, ...(method.way === 'self-host' ? ['BRANCH'] : [])]) {
    const value = env[name];
    if (!value || /[\r\n\0]/.test(value) || !noSecret(value)) continue;
    // (A folder given from where the terminal was is not found from anywhere else.)
    out[name] = name === 'DATA_DIR' || name === 'CLONE_DIR' ? path.resolve(value) : value;
  }
  return out;
}

// ---- what is written --------------------------------------------------------------------------------------------

const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * The start script: starts Branch Space the way `method` says (see startMethod), with the PATH and settings given, or
 * writes to the app log `log` why it can't. The line "# starts:" tells what it starts (see readStartScript).
 */
export function startScript({ method, node = process.execPath, pathValue, settings = {}, log = logFile() }) {
  const selfHost = method.way === 'self-host';
  const port = Number(method.port) || DEFAULT_PORT;
  const set = { ...settings };
  if (selfHost) {
    if (method.runner) set.RUNNER = method.runner;
    if (port !== DEFAULT_PORT) set.PORT = String(port);
  }
  const about = JSON.stringify({ way: method.way, folder: method.folder, script: method.script, port });
  return `#!/bin/sh
# Starts Branch Space when you log in. Made by Branch Space: Settings → App → "Start Branch Space when I log in".
# To stop it from starting, turn that off. Changes made here are lost when it is turned on again.
# starts: ${about}

log=${shellQuote(log)}
folder=${shellQuote(method.folder)}
script=${shellQuote(method.script)}
node=${shellQuote(node)}

# Say in the app log (Settings → App → App log) what went wrong, and stop: nothing tries again until the next login.
fail() {
  mkdir -p "$(dirname "$log")" 2>/dev/null
  printf '%s [command] error: %s\\n' "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$1" >> "$log"
  printf '%s\\n' "$1" >&2
  exit 1
}

# What Branch Space finds its tools with (Node.js, git, claude, gh), as in the terminal.
PATH=${shellQuote(pathValue)}
export PATH

# Settings meant for another run of Branch Space are never used here.
for name in $(env | sed -n 's/^\\(BRANCH_SPACE_[A-Za-z0-9_]*\\)=.*/\\1/p'); do unset "$name"; done
unset REPO PORT BRANCH RUNNER DATA_DIR CLONE_DIR
${Object.entries(set).map(([name, value]) => `${name}=${shellQuote(value)}\nexport ${name}\n`).join('')}
if [ ! -f "$script" ]; then
  fail "Branch Space could not start when you logged in: $script is no longer there (the folder may have been moved or removed). Start Branch Space yourself from where it is now; then turn \\"Start Branch Space when I log in\\" off and on again in Settings → App."
fi
# (Opening it is the test: a Mac says the file is there, but doesn't let a program started at login read it.)
if ! ( : < "$script" ) 2>/dev/null; then
  fail "Branch Space could not start when you logged in: the computer did not let it read $script. A Mac guards the folders Desktop, Documents and Downloads this way: move $folder to another place (your home folder, for example), start Branch Space from there, then turn \\"Start Branch Space when I log in\\" off and on again in Settings → App."
fi

# Node.js may have been replaced by a newer one since (nvm keeps each version in a folder of its own).
new_enough() {
  [ -x "$1" ] && "$1" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' 2>/dev/null
}
if ! new_enough "$node"; then
  node=""
  for found in "$(ls -d "\${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1)" "$(command -v node)"; do
    if [ -n "$found" ] && new_enough "$found"; then node="$found"; break; fi
  done
  [ -n "$node" ] || fail "Branch Space could not start when you logged in: Node.js (version 18 or newer) was not found. Install it, start Branch Space yourself, then turn \\"Start Branch Space when I log in\\" off and on again in Settings → App."
  PATH="$(dirname "$node"):$PATH"
fi

cd "$HOME" 2>/dev/null || :
${selfHost
    ? `export BRANCH_SPACE_STARTED=login
exec bash "$script"`
    : `# (Asking for its version shows whether it can run at all.)
problem="$("$node" "$script" --version 2>&1)" || fail "Branch Space could not start when you logged in: $problem"
export BRANCH_SPACE_STARTED=login
exec "$node" "$script" --no-open${port === DEFAULT_PORT ? '' : ` --port ${port}`}`}
`;
}

/** What an earlier written start script starts: { way, folder, script, port }, or null when it isn't there. */
export function readStartScript(file) {
  try {
    const line = /^# starts: (.*)$/m.exec(fs.readFileSync(file, 'utf8'));
    return line ? JSON.parse(line[1]) : null;
  } catch {
    return null;
  }
}

/** The service file for systemd. `script` is the start script; the file holds nothing from the environment. */
export function serviceFile(script) {
  // (In a service file, % and $ have a meaning of their own, also between quotes.)
  const quoted = `"${script.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;
  return `# Made by Branch Space: Settings → App → "Start Branch Space when I log in".
[Unit]
Description=Branch Space

[Service]
Type=simple
ExecStart=/bin/sh ${quoted}
# Branch Space restarts itself when it updates. If it can't start, what went wrong is in its app log.
Restart=no
# How it ends when it is asked to stop, for example when you log out.
SuccessExitStatus=130 143
TimeoutStopSec=20
# One command that runs out of memory doesn't take Branch Space down with it.
OOMPolicy=continue

[Install]
WantedBy=default.target
`;
}

/** The entry for the desktop's own list of programs to start at login (Startup Applications, Autostart). */
export function desktopEntry(script) {
  // (Quoted twice: first as a word of the command, then as a value in this file.)
  const word = `"${script.replace(/(["`$\\])/g, '\\$1')}"`.replace(/%/g, '%%');
  return `[Desktop Entry]
Type=Application
Name=Branch Space
Comment=Starts Branch Space in the background when you log in
Exec=/bin/sh ${word.replace(/\\/g, '\\\\')}
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
`;
}

const xmlText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The launch agent file for a Mac. `script` is the start script; the file holds nothing from the environment. */
export function agentFile(script) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Made by Branch Space: Settings → App → "Start Branch Space when I log in". -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${AGENT}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>${xmlText(script)}</string>
  </array>
  <!-- Once, at login. If it can't start, what went wrong is in its app log; nothing tries again. -->
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <!-- Claude's work and the commands run at full speed, not slowed down like other background programs. -->
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
`;
}

// ---- the ways to have something started at login --------------------------------------------------------------------

/** Run a program; resolves with { code, out, err } (code null when it isn't there or took too long). */
function runProgram(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 20000 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, out: String(stdout ?? ''), err: String(stderr ?? '') });
    });
  });
}

/** Write a file in one go, so nothing ever reads half of it. */
function writeWhole(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.new`, text, { mode });
  fs.renameSync(`${file}.new`, file);
}

const configHome = ({ env, homedir }) => (path.isAbsolute(env.XDG_CONFIG_HOME ?? '') ? env.XDG_CONFIG_HOME : path.join(homedir, '.config'));

/**
 * A systemd user service. Turning it on or off only changes what happens at the next login ("enable" and "disable",
 * never "start" or "stop"). It starts with the login itself, also without a desktop (over ssh, for example).
 */
export const systemdStarter = {
  id: 'systemd',
  async available(ctx) {
    return (await this.folder(ctx)) !== null;
  },
  /** The folder systemd reads the person's own services from, or null when there is no systemd for the person. */
  async folder(ctx) {
    const r = await ctx.run('systemctl', ['--user', 'show', '--property=UnitPath', '--value']);
    if (r.code !== 0 || !r.out.trim()) return null;
    const usual = path.join(ctx.homedir, '.config', 'systemd', 'user');
    const chosen = path.join(configHome(ctx), 'systemd', 'user');
    // (systemd may not know the terminal's XDG_CONFIG_HOME.)
    return r.out.includes(chosen) ? chosen : usual;
  },
  async isOn(ctx) {
    const r = await ctx.run('systemctl', ['--user', 'is-enabled', SERVICE]);
    return r.code === 0 && r.out.trim() === 'enabled';
  },
  /** Turn it on; throws, with what the computer said, when that didn't work. */
  async turnOn(ctx, script) {
    const folder = await this.folder(ctx);
    if (!folder) throw new Error('The login service of this computer (systemd) does not answer.');
    writeWhole(path.join(folder, SERVICE), serviceFile(script));
    for (const args of [['daemon-reload'], ['enable', SERVICE]]) {
      const r = await ctx.run('systemctl', ['--user', ...args]);
      if (r.code !== 0) throw new Error(r.err.trim() || r.out.trim() || `systemctl --user ${args.join(' ')} did not work`);
    }
    if (!(await this.isOn(ctx))) throw new Error('The login service was set up, but the computer says it is still off.');
  },
  async turnOff(ctx) {
    const folder = await this.folder(ctx);
    if (!folder) return;
    if (await this.isOn(ctx)) {
      const r = await ctx.run('systemctl', ['--user', 'disable', SERVICE]);
      if (r.code !== 0) throw new Error(r.err.trim() || r.out.trim() || 'systemctl --user disable did not work');
    }
    // While the copy it started runs, its file stays (being off, it does nothing at the next login).
    const active = await ctx.run('systemctl', ['--user', 'is-active', SERVICE]);
    if (active.code === 0 || !fs.existsSync(path.join(folder, SERVICE))) return;
    fs.rmSync(path.join(folder, SERVICE), { force: true });
    await ctx.run('systemctl', ['--user', 'daemon-reload']);
  },
};

/** The desktop's own list of programs to start at login (a file in ~/.config/autostart), where there is no systemd. */
export const desktopStarter = {
  id: 'desktop',
  file: (ctx) => path.join(configHome(ctx), 'autostart', DESKTOP_FILE),
  async available({ env }) {
    return !!(env.XDG_CURRENT_DESKTOP || env.DISPLAY || env.WAYLAND_DISPLAY);
  },
  async isOn(ctx) {
    try {
      const text = fs.readFileSync(this.file(ctx), 'utf8');
      // (The desktop's own settings can switch it off too.)
      return !/^\s*(Hidden\s*=\s*true|X-GNOME-Autostart-enabled\s*=\s*false)\s*$/im.test(text);
    } catch {
      return false;
    }
  },
  async turnOn(ctx, script) {
    writeWhole(this.file(ctx), desktopEntry(script));
  },
  async turnOff(ctx) {
    fs.rmSync(this.file(ctx), { force: true });
  },
};

// The folders in a person's home that a Mac only lets a program read once the person allowed it.
const MAC_GUARDED = ['Desktop', 'Documents', 'Downloads', path.join('Library', 'Mobile Documents')];

/**
 * A launch agent on a Mac: a file the Mac reads at login, without administrator rights. Only the file is written or
 * removed. It is never loaded or unloaded ("launchctl bootstrap" and "bootout"), as that would start or stop Branch
 * Space right away. The Mac can have it switched off as well, which it remembers apart from the file.
 */
export const macStarter = {
  id: 'launch-agent',
  /** Something to know while it is on. */
  about: 'Your Mac may tell you that a background item was added, and can list it as "sh". Keep it allowed in System Settings → General → Login Items, or Branch Space will not start. '
    + 'After you log in, your Mac may also ask whether "node" may use a folder such as Documents: allow that if your projects are there.',
  file: (ctx) => path.join(ctx.homedir, 'Library', 'LaunchAgents', `${AGENT}.plist`),
  async available() {
    return true;
  },
  async switchedOff(ctx) {
    const r = await ctx.run('launchctl', ['print-disabled', `gui/${ctx.uid}`]);
    // (Older versions of macOS say "true", for disabled. Without an answer, the file is what counts.)
    return r.code === 0 && new RegExp(`"${AGENT.replace(/\./g, '\\.')}"\\s*=>\\s*(disabled|true)\\b`).test(r.out);
  },
  async isOn(ctx) {
    return fs.existsSync(this.file(ctx)) && !(await this.switchedOff(ctx));
  },
  async turnOn(ctx, script) {
    writeWhole(this.file(ctx), agentFile(script));
    if (!(await this.switchedOff(ctx))) return;
    const r = await ctx.run('launchctl', ['enable', `gui/${ctx.uid}/${AGENT}`]);
    if (r.code !== 0) throw new Error(r.err.trim() || r.out.trim() || 'launchctl enable did not work');
    if (await this.switchedOff(ctx)) throw new Error('It was set up, but the Mac says it is still switched off.');
  },
  // (The copy it started keeps running: the Mac only reads the file at login.)
  async turnOff(ctx) {
    fs.rmSync(this.file(ctx), { force: true });
  },
  /** What may keep the copy in `folder` from starting, or null. */
  warning({ homedir }, folder) {
    const guarded = MAC_GUARDED.find((name) => `${folder}${path.sep}`.startsWith(path.join(homedir, name) + path.sep));
    if (!guarded) return null;
    return `It may not work the next time you log in: Branch Space is in ${folder}, and your Mac guards that place from programs that start by themselves. ` +
      'Move it somewhere else (your home folder, for example), start it from there, then turn this off and on again.';
  },
};

/** The starters of each kind of computer, best first. (Windows: none yet.) */
export const STARTERS = { linux: [systemdStarter, desktopStarter], darwin: [macStarter] };

const NOT_YET = { win32: 'Windows' };

// ---- the switch ------------------------------------------------------------------------------------------------------

/**
 * The switch itself, for the copy of Branch Space started the way `method` says (null: in a way that can't be
 * repeated at login). Everything it touches can be given, so tests never set up a real one.
 */
export class LoginStart {
  constructor({
    method, env = process.env, homedir = os.homedir(), stateDir = STATE_DIR, platform = process.platform, node = process.execPath,
    log = logFile(), run = runProgram, uid = process.getuid?.(), starters = STARTERS[platform] ?? [],
  }) {
    Object.assign(this, { method, env, homedir, stateDir, platform, node, log, run, uid, starters });
    this.script = path.join(stateDir, 'login', 'start.sh');
    this.changing = Promise.resolve();
  }

  async starter() {
    for (const s of this.starters) if (await s.available(this)) return s;
    return null;
  }

  /** Why the switch can't be used here at all, or null. */
  async unsupported() {
    if (isTestCopy(this.stateDir, this.homedir)) return TEST_COPY_LOGIN_NOTE;
    if (!this.starters.length) return `Not available on ${NOT_YET[this.platform] ?? 'this kind of computer'} yet.`;
    if (!(await this.starter())) {
      return 'Not available on this computer: it has neither the service that starts programs at login (systemd) nor a desktop that does.';
    }
    return null;
  }

  /**
   * How things stand: { supported, on, canTurnOn, reason, note, about }. `reason` says why it can't be used or turned on;
   * `note` is a warning while it is on (it starts another copy, or one that is gone); `about` is what to expect from
   * this kind of computer while it is on.
   */
  async state() {
    const unsupported = await this.unsupported();
    if (unsupported) return { supported: false, on: false, canTurnOn: false, reason: unsupported, note: null, about: null };
    let by = null; // the starter that has it on
    for (const s of this.starters) if (!by && (await s.isOn(this))) by = s;
    const on = !!by;
    const reason = this.method ? null
      : 'This copy was started in a way that can\'t be repeated when you log in. Start Branch Space with the branch-space command (or npm run self-host) and turn it on there.';
    return { supported: true, on, canTurnOn: !!this.method, reason: on ? null : reason, note: on ? this.onNote(by) : null, about: by?.about ?? null };
  }

  onNote(starter) {
    const again = this.method ? 'Turn this off and on again to start the copy you are using now.' : 'Turn this off and on again in the copy you want to start.';
    const starts = readStartScript(this.script);
    if (!starts) return `It will not work the next time you log in: the file that starts Branch Space is gone. ${again}`;
    if (!fs.existsSync(starts.script)) return `It will not work the next time you log in: the Branch Space it starts, in ${starts.folder}, is no longer there. ${again}`;
    if (this.method && starts.script !== this.method.script) return `It starts another copy of Branch Space than this one: the one in ${starts.folder}. ${again}`;
    return starter.warning?.(this, starts.folder) ?? this.signInNote();
  }

  /** A sign-in that only the terminal knows is missing after a login: say so. */
  signInNote() {
    const names = SIGN_INS.filter((name) => this.env[name]);
    if (this.env.BRANCH_SPACE_USE_API_KEY === '1') names.push('ANTHROPIC_API_KEY');
    if (!names.length) return null;
    return `Branch Space now uses a sign-in from your terminal (${names.join(', ')}). It is not saved, so Branch Space will not have it when it starts at login. ` +
      'Sign in once with "claude auth login" or "gh auth login" so it works then too.';
  }

  /** Turn it on or off, one change at a time; resolves with the new state. Throws in plain words when it didn't work. */
  set(on) {
    const change = this.changing.then(() => (on ? this.turnOn() : this.turnOff()));
    this.changing = change.catch(() => {});
    return change.then(() => this.state());
  }

  async turnOn() {
    const why = (await this.unsupported()) ?? (this.method ? null : (await this.state()).reason ?? 'This copy can\'t be started when you log in.');
    if (why) throw new Error(why);
    const starter = await this.starter();
    try {
      writeWhole(this.script, startScript({
        method: this.method,
        node: this.node,
        pathValue: loginPath({ path: this.env.PATH, node: this.node, homedir: this.homedir, stateDir: this.stateDir }),
        settings: keptSettings(this.env, this.method),
        log: this.log,
      }), 0o700);
      // Never two at once (the desktop's list may be left from a time without systemd).
      for (const s of this.starters) if (s !== starter && (await s.isOn(this))) await s.turnOff(this);
      await starter.turnOn(this, this.script);
    } catch (err) {
      await this.turnOff().catch(() => {});
      throw new Error(`Branch Space could not be set to start when you log in. The computer said: ${err.message}`);
    }
  }

  async turnOff() {
    const why = await this.unsupported();
    if (why) throw new Error(why);
    try {
      for (const s of this.starters) await s.turnOff(this);
    } catch (err) {
      throw new Error(`Starting at login could not be turned off. The computer said: ${err.message}`);
    }
    fs.rmSync(this.script, { force: true });
  }
}

/** Settings → App: GET tells how the switch stands; POST { on } turns it on or off. Both answer with its state. */
export function loginStartRouter(loginStart) {
  const router = express.Router();
  router.get('/', (_req, res, next) => loginStart.state().then((s) => res.json(s), next));
  router.post('/', (req, res) => {
    if (typeof req.body?.on !== 'boolean') return res.status(400).json({ error: 'Turn it on or off?' });
    loginStart.set(req.body.on).then((s) => res.json(s), (err) => {
      console.error(`branch-space: ${err.message}`);
      res.status(400).json({ error: err.message });
    });
  });
  return router;
}
