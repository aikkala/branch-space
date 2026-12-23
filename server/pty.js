import { EventEmitter } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { allowedHost, sameOrigin } from './requestGuard.js';

// A job's pseudo-terminal ("pty"): each command run as a job (see chatJobs.js) runs in a real terminal of its own
// behind the scenes, so progress bars, colours and programs that ask questions (sudo's password, "continue? y/n") work
// as in a terminal. The person never sees a shell: the page draws the job's output (web/src/jobScreen.js).
//
// The terminal itself comes from Python's standard library (pty), which every Mac and Linux computer with Python 3
// has: a short helper (PTY_HELPER) opens the terminal, starts the command in it and passes what is typed and shown
// between it and Branch Space. That way no add-on has to be compiled when Branch Space is installed. (Windows has no
// such terminals: jobs run with plain pipes there, see ChatJobs.)

/** How much of a terminal's latest output is kept by default (see keepEnd). */
export const REPLAY = 256 * 1024;
/** The most typed (or pasted) at once into a job's terminal. */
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
                            # (Just started, its group not made yet: the program itself still gets it.)
                            if g == pid:
                                try:
                                    os.kill(pid, int(words[1]))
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
 * none (or on Windows): then jobs run with plain pipes instead.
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

/** Why jobs can't have a pseudo-terminal here, in plain words, or null when they can. */
export function ptyUnavailable({ platform = process.platform } = {}) {
  if (platform === 'win32') return 'Pseudo-terminals aren\'t available on Windows yet: jobs run without one.';
  if (!ptyPython({ platform })) return 'Pseudo-terminals need Python 3 on this computer (they use Python\'s own terminal support).';
  return null;
}

/** A terminal size from the page, kept within sensible bounds: { cols, rows }. */
export function ptySize(cols, rows) {
  const clamp = (n, lo, hi, d) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.min(hi, Math.max(lo, Math.round(Number(n)))) : d);
  return { cols: clamp(cols, MIN_COLS, MAX_COLS, 80), rows: clamp(rows, MIN_ROWS, MAX_ROWS, 24) };
}

/**
 * The settings a job's terminal starts with: `env` with what tells programs they're in a real, colourful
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

// The system calls that read (read, pread64, readv, preadv) on the processors whose numbers we know, as Linux shows them
// in /proc/<pid>/syscall.
const READ_CALLS = { x64: [0, 17, 19, 295], arm64: [63, 65, 67, 69] };

/** The processes that process `pid` started and that still run (their numbers), as Linux's /proc says; none when it can't be told. */
/**
 * Whether the program the helper `helperPid` started (a shell) has anything running under it: true or false, or null
 * where that can't be told (not on Linux, or the shell isn't found).
 */
export function runsUnder(helperPid, { proc = '/proc', platform = process.platform } = {}) {
  if (platform !== 'linux' || !helperPid) return null;
  const shells = childPids(helperPid, { proc });
  if (!shells.length) return null;
  return shells.some((p) => childPids(p, { proc }).length > 0);
}

export function childPids(pid, { proc = '/proc' } = {}) {
  let tasks;
  try {
    tasks = readdirSync(`${proc}/${pid}/task`);
  } catch {
    tasks = [String(pid)];
  }
  const kids = [];
  for (const t of tasks) {
    let text = '';
    try {
      text = readFileSync(`${proc}/${pid}/task/${t}/children`, 'utf8');
    } catch {
      continue;
    }
    for (const kid of text.split(/\s+/)) if (Number(kid) > 0) kids.push(Number(kid));
  }
  return kids;
}

/**
 * Whether the program in the foreground of the terminal that `rootPid`'s children run in is waiting, right now, for
 * something to be typed: one of the processes in the terminal's foreground is blocked reading from a terminal. Asks
 * Linux (/proc: each process's foreground group, and the system call it is in with the file it reads from). Returns
 * true or false, or null where that can't be told (not Linux, a processor we don't know, or /proc doesn't say), so a
 * guess from the output is used instead. `proc`, `arch`, `platform`: for tests.
 */
export function readsTerminal(rootPid, { proc = '/proc', arch = process.arch, platform = process.platform } = {}) {
  const calls = READ_CALLS[arch];
  if (platform !== 'linux' || !calls || !rootPid) return null;
  const read = (p) => {
    try {
      return readFileSync(`${proc}/${p}`, 'utf8');
    } catch {
      return null;
    }
  };
  // (Everything that runs under it, the helper itself left out.)
  const found = [];
  const queue = [Number(rootPid)];
  while (queue.length && found.length < 200) {
    for (const n of childPids(queue.shift(), { proc })) {
      if (found.includes(n)) continue;
      found.push(n);
      queue.push(n);
    }
  }
  if (!found.length) return null;
  const stats = new Map();
  for (const pid of found) {
    const st = read(`${pid}/stat`);
    if (!st) continue;
    // (After the program's name in brackets: state, parent, group, session, terminal, the terminal's foreground group.)
    const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
    stats.set(pid, { state: f[0], group: Number(f[2]), foreground: Number(f[5]) });
  }
  const first = stats.values().next().value;
  if (!first || !(first.foreground > 0)) return null;
  let told = false;
  for (const [pid, s] of stats) {
    if (s.group !== first.foreground) continue;
    const sc = read(`${pid}/syscall`);
    if (sc == null) continue;
    told = true;
    const [nr, fdHex] = sc.trim().split(/\s+/);
    if (s.state !== 'S' || !calls.includes(Number(nr))) continue;
    let target = '';
    try {
      target = readlinkSync(`${proc}/${pid}/fd/${parseInt(fdHex, 16)}`);
    } catch {
      continue;
    }
    if (/^\/dev\/(pts\/\d+|tty\w*)$/.test(target)) return true;
  }
  return told ? false : null;
}

/**
 * One pseudo-terminal: `argv` in a real terminal in `cwd`, with `env`. Emits 'data' (text it
 * shows) and 'exit' ({ code }). Keeps the end of what it showed (`replay`).
 */
export class PtySession extends EventEmitter {
  constructor({ argv, cwd, env, cols = 80, rows = 24, python: exe = ptyPython() }) {
    super();
    if (!exe) throw new Error(ptyUnavailable() ?? 'A pseudo-terminal can\'t open here.');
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

  /**
   * Whether what runs in the terminal waits for something to be typed right now (see readsTerminal): true or false, or
   * null where that can't be told.
   */
  readsInput() {
    if (this.exited || !this.child?.pid) return null;
    return readsTerminal(this.child.pid);
  }

  /**
   * For a shell in the terminal (a Console terminal, see terminal.js): whether something runs under it, a command typed
   * there or one left running in the background. True or false, or null where that can't be told (not on Linux).
   */
  runsSomething() {
    if (this.exited || !this.child?.pid) return null;
    return runsUnder(this.child.pid);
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
 * A page asks for a WebSocket: /ws/<project id> for a project's live updates (`wss`). Only Branch Space's own page may
 * open it, sent to an address Branch Space answers to (`hostAllowed`, see allowedHost and sameOrigin in
 * requestGuard.js), with the login token (`loggedIn(req)`, see loginToken.js; refused when not given). `projectOf(id)`
 * finds an open project.
 */
export function routeUpgrade(req, socket, head, { projectOf, wss, hostAllowed = (host) => allowedHost(host), loggedIn = () => false }) {
  const refuse = (status) => {
    socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
    socket.destroy();
  };
  const match = String(req.url ?? '').match(/^\/ws\/([^/?#]+)(?:[?#]|$)/);
  let id = '';
  try {
    id = decodeURIComponent(match?.[1] ?? '');
  } catch {
    /* not a project's address */
  }
  if (!hostAllowed(req.headers.host)) return refuse('403 Forbidden');
  if (!loggedIn(req)) return refuse('401 Unauthorized');
  const project = id ? projectOf(id) : null;
  if (!project) return refuse('404 Not Found');
  if (!sameOrigin(req.headers)) return refuse('403 Forbidden');
  wss.handleUpgrade(req, socket, head, (ws) => project.addClient(ws));
}

/**
 * What a command printed, as plain text for Claude: the screens of full-screen programs (vim, top) left out, colours
 * and cursor movements taken out, and a line rewritten with a carriage return (a progress bar) kept as it ended.
 */
export function plainText(raw) {
  let s = String(raw ?? '');
  s = s.replace(/\x1b\[\?(?:1049|1047|47)h[\s\S]*?(?:\x1b\[\?(?:1049|1047|47)l|$)/g, '\n(a full-screen program ran here)\n');
  s = s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  // (Erasing in the line, ESC[K, and moving to a column, ESC[G, are kept for the lines below: spinners and progress
  // bars redraw their line with them.)
  s = s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, (seq) => (/^\x1b\[\d*[GK]$/.test(seq) ? seq : ''));
  s = s.replace(/\x1b[()*+][A-Za-z0-9]|\x1b[=>78DEHMNOZc]/g, '');
  s = s.replace(/\r+\n/g, '\n');
  const lines = s.split('\n').map((line) => {
    if (!/[\r\b\x1b]/.test(line)) return line;
    const out = [];
    let col = 0;
    for (const [ch, n, op] of line.matchAll(/\x1b\[(\d*)([GK])|[\s\S]/gu)) {
      if (op === 'G') col = Math.max(1, Number(n) || 1) - 1;
      else if (op === 'K') {
        // (0: from the cursor to the end; 1: from the start to the cursor; 2: the whole line.)
        if (n === '1' || n === '2') for (let i = 0; i < Math.min(n === '1' ? col + 1 : out.length, out.length); i++) out[i] = ' ';
        if (n !== '1') out.length = Math.min(out.length, n === '2' ? 0 : col);
      } else if (ch === '\r') col = 0;
      else if (ch === '\b') col = Math.max(0, col - 1);
      else {
        while (out.length < col) out.push(' ');
        out[col++] = ch;
      }
    }
    return out.join('');
  });
  return lines.join('\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}
