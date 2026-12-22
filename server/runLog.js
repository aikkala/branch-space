import fs from 'node:fs';
import { Transform } from 'node:stream';
import { plainText } from './pty.js';

// "Download this run's log" on a Console tab: the saved output of one run as plain text, as the Log view shows it
// (colours and cursor movements taken out, a line redrawn with \r kept as it ended), sent as a file.

const ALT_ON = /\x1b\[\?(?:1049|1047|47)h/;
const ALT_OFF = /\x1b\[\?(?:1049|1047|47)l/;
const CHUNK = 64 * 1024;

/**
 * A stream that turns raw terminal output into plain text (see plainText), a piece at a time, so a large log is never
 * held whole. It cuts only at line ends, and leaves out what a full-screen program (vim, top) drew, as plainText does.
 */
export function plainLogStream() {
  let rest = '';
  let inScreen = false;
  const clean = (raw) => {
    let out = '';
    let s = raw;
    while (s) {
      if (inScreen) {
        const m = ALT_OFF.exec(s);
        if (!m) return out;
        s = s.slice(m.index + m[0].length);
        inScreen = false;
        continue;
      }
      const m = ALT_ON.exec(s);
      if (!m) return out + plainText(s);
      out += `${plainText(s.slice(0, m.index))}\n(a full-screen program ran here)\n`;
      s = s.slice(m.index + m[0].length);
      inScreen = true;
    }
    return out;
  };
  return new Transform({
    decodeStrings: false,
    transform(chunk, _enc, done) {
      rest += chunk.toString('utf8');
      const cut = rest.lastIndexOf('\n');
      // (Without a line end yet, a very long line is held until it ends or the log does.)
      if (cut < 0) return done();
      const part = rest.slice(0, cut + 1);
      rest = rest.slice(cut + 1);
      return done(null, clean(part));
    },
    flush(done) {
      done(null, rest ? clean(rest) : '');
    },
  });
}

/** `<name or short command>-run-<n>.log`, safe as a file name on any system. */
export function runLogName(name, command, n) {
  const first = String(name || command || '').split('\n')[0].trim();
  const base = first
    .replace(/[\x00-\x1f\x7f/\\:*?"<>|]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^[.\-]+|[.\-]+$/g, '')
    .slice(0, 40)
    .replace(/[.\-]+$/, '');
  return `${base || 'job'}-run-${n}.log`;
}

/**
 * The route for a Console tab's run: GET /console/tabs/:id/runs/:n/log (n counts from 1, as the "Run n" pills do). It takes
 * only the tab's id and the run number, never a path: the file is the one the server keeps for that run.
 */
export function runLogRoute(consoleTabs, chatJobs) {
  return (req, res) => {
    const gone = (code, text) => res.status(code).json({ error: text });
    const tab = consoleTabs.tabs.get(String(req.params.id));
    if (!tab) return gone(404, 'That Console tab isn\'t there any more.');
    const n = /^[1-9]\d{0,5}$/.test(String(req.params.n)) ? Number(req.params.n) : 0;
    const job = n ? chatJobs.items.get(tab.runs[n - 1]) : null;
    if (!job) return gone(404, 'That run isn\'t there.');
    const file = chatJobs.logFile(job.id);
    let stat = null;
    try {
      stat = file ? fs.statSync(file) : null;
    } catch {
      /* gone */
    }
    if (!stat?.isFile()) return gone(404, 'The output of this run isn\'t kept any more.');
    const name = runLogName(tab.name, job.command, n);
    res.set({
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') return res.end();
    const input = fs.createReadStream(file, { highWaterMark: CHUNK });
    const fail = () => res.destroy();
    input.on('error', fail);
    const out = plainLogStream();
    out.on('error', fail);
    return input.pipe(out).pipe(res);
  };
}
