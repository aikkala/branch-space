import { EventEmitter } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

// The full terminal: a real terminal (a pseudo-terminal, "pty") behind a console, so programs that need one work:
// full-screen ones (vim, top, less), and ones that ask for a password on the keyboard (ssh, su). The page draws it with
// xterm.js (web/src/FullTerminal.jsx) and talks to it over a WebSocket of its own (see index.js and project.js).
//
// The terminal itself comes from Python's standard library (pty), which every Mac and Linux computer with Python 3
// has: a short helper (PTY_HELPER) opens the terminal, starts the person's shell in it and passes what is typed and
// shown between it and Branch Space. That way no add-on has to be compiled when Branch Space is installed. (Windows
// has no such terminals: the full terminal isn't offered there.)

/** How much of a full terminal's latest output is kept, to show again when a page (re)connects. */
export const REPLAY = 256 * 1024;
/** Full terminals one project may have open at once. */
export const MAX_PTYS = 12;
/** The most typed (or pasted) at once into a full terminal. */
export const MAX_INPUT = 64 * 1024;
const MIN_COLS = 10;
const MIN_ROWS = 3;
const MAX_COLS = 500;
const MAX_ROWS = 200;

// The helper: `python3 -c PTY_HELPER rows cols program args…`. It opens a terminal of rows × cols, runs the program in
// it (as the leader of its own session, so the terminal is its controlling one: ssh and sudo ask there), copies what
// comes on its standard input to the terminal and what the terminal shows to its standard output, and takes new sizes
// ("rows cols" lines) on file descriptor 3, where "sig N" sends signal N to the program running in the foreground (not
// the shell itself). When its standard input closes (Branch Space ended the terminal, or went
// away), it hangs up the program as closing a terminal window would. It ends with the program's exit code.
export const PTY_HELPER = String.raw`
import os, sys, pty, select, signal, struct, fcntl, termios, errno
rows, cols = int(sys.argv[1]), int(sys.argv[2])
argv = sys.argv[3:]
pid, fd = pty.fork()
if pid == 0:
    try:
        os.close(3)
    except OSError:
        pass
    try:
        os.execvp(argv[0], argv)
    except Exception as e:
        os.write(2, ("Couldn't start %s: %s\r\n" % (argv[0], e)).encode())
    os._exit(127)
def size(r, c):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
    except OSError:
        pass
size(rows, cols)
def hangup():
    for sig in (signal.SIGHUP, signal.SIGCONT):
        try:
            os.killpg(pid, sig)
        except OSError:
            pass
def write_all(f, data):
    while data:
        try:
            n = os.write(f, data)
        except OSError as e:
            if e.errno in (errno.EAGAIN, errno.EINTR):
                continue
            return False
        data = data[n:]
    return True
watch = [fd, 0, 3]
ctl = b""
status = None
while True:
    try:
        ready, _, _ = select.select(watch, [], [], 1.0)
    except InterruptedError:
        continue
    if not ready:
        # (The shell ended but something it left in the background still holds the terminal: end anyway.)
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = st
            break
        continue
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        if not data:
            break
        if not write_all(1, data):
            hangup()
            break
    if 0 in ready:
        data = os.read(0, 65536)
        if not data:
            hangup()
            break
        write_all(fd, data)
    if 3 in ready:
        data = os.read(3, 4096)
        if not data:
            watch.remove(3)
        else:
            ctl += data
            while b"\n" in ctl:
                line, ctl = ctl.split(b"\n", 1)
                words = line.split()
                if len(words) == 2 and words[0] == b"sig":
                    # (A signal for what runs in the foreground, never the shell itself.)
                    try:
                        group = os.tcgetpgrp(fd)
                        if group > 0 and group != pid:
                            os.killpg(group, int(words[1]))
                    except (OSError, ValueError):
                        pass
                    continue
                if len(words) == 2 and words[0] == b"all":
                    # (A signal for everything in the terminal: the program itself and what runs in the foreground.)
                    groups = set([pid])
                    try:
                        group = os.tcgetpgrp(fd)
                        if group > 0:
                            groups.add(group)
                    except OSError:
                        pass
                    for g in groups:
                        try:
                            os.killpg(g, int(words[1]))
                        except (OSError, ValueError):
                            pass
                    continue
                try:
                    r, c = [int(x) for x in words]
                    size(r, c)
                except ValueError:
                    pass
try:
    os.close(fd)
except OSError:
    pass
if status is None:
    _, status = os.waitpid(pid, 0)
if os.WIFEXITED(status):
    sys.exit(os.WEXITSTATUS(status))
sys.exit(128 + (os.WTERMSIG(status) if os.WIFSIGNALED(status) else 0))
`;

let python;
/**
 * The Python 3 that runs the helper (found once on the app's own PATH, not the project's), or null when there is
 * none (or on Windows): then the full terminal isn't available.
 */
export function ptyPython({ platform = process.platform, candidates = ['python3', '/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3'] } = {}) {
  if (platform === 'win32') return null;
  if (python !== undefined) return python;
  python = null;
  for (const exe of candidates) {
    const r = spawnSync(exe, ['-c', 'import pty, termios, fcntl, select'], { stdio: 'ignore', timeout: 5000, env: process.env });
    if (r.status === 0) {
      python = exe;
      break;
    }
  }
  return python;
}

/** Why the full terminal can't open here, in plain words, or null when it can. */
export function ptyUnavailable({ platform = process.platform } = {}) {
  if (platform === 'win32') return 'The full terminal isn\'t available on Windows yet. Commands typed into the console still run.';
  if (!ptyPython({ platform })) return 'The full terminal needs Python 3 on this computer (it uses Python\'s own terminal support). Install Python 3 and try again.';
  return null;
}

/** The person's own shell (their login shell when it can be found), for a full terminal. */
export function userShell(env = process.env) {
  for (const s of [env.SHELL, '/bin/bash', '/bin/zsh', '/bin/sh']) {
    if (s && s.startsWith('/') && fs.existsSync(s)) return s;
  }
  return '/bin/sh';
}

/** A terminal size from the page, kept within sensible bounds: { cols, rows }. */
export function ptySize(cols, rows) {
  const clamp = (n, lo, hi, d) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.min(hi, Math.max(lo, Math.round(Number(n)))) : d);
  return { cols: clamp(cols, MIN_COLS, MAX_COLS, 80), rows: clamp(rows, MIN_ROWS, MAX_ROWS, 24) };
}

/**
 * The settings a full terminal's shell starts with: `env` with what tells programs they're in a real, colourful
 * terminal, and without Branch Space's own (sudo's helper and the like: in a real terminal sudo asks there itself).
 */
export function ptyEnv(env = process.env, { helperBin = null } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== 'string' || k.startsWith('BRANCH_SPACE_') || ['SUDO_ASKPASS', 'NO_COLOR', 'FORCE_COLOR', 'COLUMNS', 'LINES'].includes(k)) continue;
    out[k] = v;
  }
  if (helperBin && out.PATH) out.PATH = out.PATH.split(':').filter((d) => d !== helperBin).join(':');
  out.TERM = 'xterm-256color';
  out.COLORTERM = 'truecolor';
  return out;
}

/** `text` with only its last `max` characters, cut at a line break when one is near, so a replay starts cleanly. */
export function keepEnd(text, max = REPLAY) {
  if (text.length <= max) return text;
  const cut = text.slice(-max);
  const nl = cut.indexOf('\n');
  return nl >= 0 && nl < 4096 ? cut.slice(nl + 1) : cut;
}

/**
 * Whether a WebSocket request comes from Branch Space's own page: a browser always says which page opened it
 * (Origin), and that must be this app's address (as the browser reached it, also through a proxy), so another web
 * site open in the browser can't reach a terminal. Requests from outside a browser carry no Origin.
 */
export function sameOrigin(headers = {}) {
  const origin = headers.origin;
  if (!origin) return true;
  let host;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const own = [headers.host, ...String(headers['x-forwarded-host'] ?? '').split(',')].map((h) => String(h ?? '').trim().toLowerCase()).filter(Boolean);
  return own.includes(host);
}

/**
 * One full terminal: the person's shell (or `argv`) in a real terminal in `cwd`, with `env`. Emits 'data' (text it
 * shows) and 'exit' ({ code }). Keeps the end of what it showed (`replay`) for pages that connect later.
 */
export class PtySession extends EventEmitter {
  constructor({ argv, cwd, env, cols = 80, rows = 24, python: exe = ptyPython() }) {
    super();
    if (!exe) throw new Error(ptyUnavailable() ?? 'The full terminal can\'t open here.');
    const size = ptySize(cols, rows);
    this.cols = size.cols;
    this.rows = size.rows;
    this.replay = '';
    this.exited = null;
    this.startedAt = Date.now();
    this.cwd = cwd;
    const decoder = new StringDecoder('utf8');
    this.child = spawn(exe, ['-c', PTY_HELPER, String(this.rows), String(this.cols), ...argv], { cwd, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    this.child.stdin.on('error', () => {});
    this.child.stdio[3].on('error', () => {});
    const shown = (text) => {
      if (!text) return;
      this.replay = keepEnd(this.replay + text);
      this.emit('data', text);
    };
    this.child.stdout.on('data', (chunk) => shown(decoder.write(chunk)));
    // (The helper's own trouble, such as a folder that is gone.)
    this.child.stderr.on('data', (chunk) => shown(String(chunk).replace(/\r?\n/g, '\r\n')));
    const done = (code) => {
      if (this.exited) return;
      shown(decoder.end());
      this.exited = { code, at: Date.now() };
      clearTimeout(this.killTimer);
      this.emit('exit', this.exited);
    };
    this.child.on('error', (err) => {
      shown(`Couldn't start the terminal: ${err.message}\r\n`);
      done(null);
    });
    this.child.on('close', (code, signal) => done(code ?? (signal ? null : 0)));
  }

  /** Type `text` into the terminal (keys as the page's terminal sends them). */
  write(text) {
    if (this.exited || typeof text !== 'string' || !text) return false;
    if (text.length > MAX_INPUT) text = text.slice(0, MAX_INPUT);
    return this.child.stdin.write(text);
  }

  /** The page's terminal changed size: programs in it redraw for the new size. */
  resize(cols, rows) {
    if (this.exited) return;
    const size = ptySize(cols, rows);
    if (size.cols === this.cols && size.rows === this.rows) return;
    this.cols = size.cols;
    this.rows = size.rows;
    try {
      this.child.stdio[3].write(`${size.rows} ${size.cols}\n`);
    } catch {
      /* ended meanwhile */
    }
  }

  /**
   * Send `signal` ('KILL', 'TERM', 'INT' or 'HUP') to the program running in the terminal's foreground (never the shell
   * itself): Force stop for a command that doesn't stop on Ctrl+C.
   */
  signalForeground(signal = 'KILL') {
    const n = { HUP: 1, INT: 2, KILL: 9, TERM: 15 }[signal];
    if (this.exited || !n) return false;
    try {
      this.child.stdio[3].write(`sig ${n}\n`);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Send `signal` ('KILL', 'TERM', 'INT' or 'HUP') to everything in the terminal: the program it was started with and
   * what runs in its foreground. For a job (see chatJobs.js), whose program is the command itself rather than a shell.
   */
  signalAll(signal = 'KILL') {
    const n = { HUP: 1, INT: 2, KILL: 9, TERM: 15 }[signal];
    if (this.exited || !n) return false;
    try {
      this.child.stdio[3].write(`all ${n}\n`);
      return true;
    } catch {
      return false;
    }
  }

  /** End it as closing a terminal window would (the shell and what runs in it are hung up); forced after a moment. */
  end() {
    if (this.exited) return;
    try {
      this.child.stdin.end();
    } catch {
      /* gone already */
    }
    clearTimeout(this.killTimer);
    this.killTimer = setTimeout(() => {
      if (!this.exited) this.child.kill('SIGKILL');
    }, 3000);
    this.killTimer.unref?.();
  }
}

/**
 * Type `text` (a command, then Enter) into a full terminal that was just opened, once its shell is ready: when it has
 * shown its prompt and gone quiet for a moment (or after `maxMs` at most), so it isn't typed over the shell starting.
 */
export function typeWhenSettled(session, text, { quietMs = 150, maxMs = 3000 } = {}) {
  let timer = null;
  let typed = false;
  const type = () => {
    if (typed) return;
    typed = true;
    clearTimeout(timer);
    clearTimeout(limit);
    session.off('data', onData);
    session.write(`${text}\r`);
  };
  const onData = () => {
    clearTimeout(timer);
    timer = setTimeout(type, quietMs);
  };
  const limit = setTimeout(type, maxMs);
  limit.unref?.();
  session.on('data', onData);
  if (session.replay) onData();
}

/** The command to type into a newly opened full terminal, from the page: one line, not too long, or null. */
export function firstCommand(text, max = 8000) {
  const line = String(text ?? '').split(/\r?\n/)[0].trim();
  return line && line.length <= max ? line : null;
}

/**
 * Connect a page's WebSocket `ws` to full terminal `session`. The page sends { type: 'input', data } (what is typed),
 * { type: 'resize', cols, rows } and { type: 'end' } (end the terminal); it gets { type: 'ready', fresh, replay,
 * skipped }, then { type: 'output', data } as the terminal shows things and { type: 'exit', code } when it ends.
 * `fresh`: the terminal was opened just now (`run`, a command to type into it, is then typed once its shell is ready;
 * into one already open it is not, as something else may run there: `skipped` says so). `onEnd` ends the terminal.
 * A console's real terminal (see shell.js) also sends { type: 'reset', replay } when it was cleared.
 */
export function connectTerminal(ws, session, { fresh = false, run = null, onEnd = () => session.end() } = {}) {
  const send = (msg) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  };
  const command = firstCommand(run);
  send({ type: 'ready', fresh, replay: fresh ? '' : session.replay, skipped: !fresh && command ? command : null, cols: session.cols, rows: session.rows });
  if (session.exited) {
    send({ type: 'exit', code: session.exited.code });
    return;
  }
  const onData = (data) => send({ type: 'output', data });
  const onExit = ({ code }) => send({ type: 'exit', code });
  // (A console's real terminal that was cleared: the page shows what is left of it afresh.)
  const onReset = (replay) => send({ type: 'reset', replay });
  session.on('data', onData);
  session.on('exit', onExit);
  session.on('reset', onReset);
  if (fresh && command) typeWhenSettled(session, command);
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg?.type === 'input' && typeof msg.data === 'string') session.write(msg.data);
    else if (msg?.type === 'resize') session.resize(msg.cols, msg.rows);
    else if (msg?.type === 'redraw') {
      // (A page that came back to a terminal already open: programs in it are asked to draw their screen again.)
      const { cols, rows } = ptySize(msg.cols, msg.rows);
      session.resize(cols, Math.max(MIN_ROWS, rows - 1));
      setTimeout(() => session.resize(cols, rows), 60).unref?.();
    } else if (msg?.type === 'end') onEnd();
  });
  ws.on('close', () => {
    session.off('data', onData);
    session.off('exit', onExit);
    session.off('reset', onReset);
  });
}

/**
 * A page asks for a WebSocket: /ws/<project id> for a project's live updates (`wss`), or /ws/<project id>/terminal?
 * branch=…&id=…&cols=…&rows=…&run=… for a console's full terminal (`terminalWss`). Both only Branch Space's own page
 * may open (see sameOrigin). `projectOf(id)` finds an open project.
 */
export function routeUpgrade(req, socket, head, { projectOf, wss, terminalWss }) {
  const refuse = (status) => {
    socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
    socket.destroy();
  };
  const match = String(req.url ?? '').match(/^\/ws\/([^/?#]+)(\/terminal)?(?:[?#]|$)/);
  let id = '';
  try {
    id = decodeURIComponent(match?.[1] ?? '');
  } catch {
    /* not a project's address */
  }
  const project = id ? projectOf(id) : null;
  if (!project) return refuse('404 Not Found');
  if (!sameOrigin(req.headers)) return refuse('403 Forbidden');
  if (!match[2]) return wss.handleUpgrade(req, socket, head, (ws) => project.addClient(ws));
  const q = new URL(req.url, 'http://localhost').searchParams;
  terminalWss.handleUpgrade(req, socket, head, (ws) => project.addTerminalClient(ws, {
    branch: q.get('branch') ?? '', terminal: q.get('id') || null, cols: q.get('cols'), rows: q.get('rows'), run: q.get('run'),
  }));
}
