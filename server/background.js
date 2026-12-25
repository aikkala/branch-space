// `branch-space --background` and `branch-space --stop` (also `npm run self-host -- --background` / `-- --stop`):
// running Branch Space without a terminal staying open, and ending it.
//
// Starting: the same program is started again, apart from the terminal, and this one waits until it answers (or
// gives up), so a failed start is said in the terminal instead of only in the app log. Stopping: the running copy is
// found (see running.js) and asked to stop, at /api/stop. It ends its own work and itself, and the program that
// started it then ends too. Nothing is ever stopped that doesn't say it is the Branch Space with the same folder.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { appendLog, logFile, readLog } from './appLog.js';
import { sameHome } from './home.js';
import { allUnder, listProcesses } from './stopApp.js';
import { readToken } from './loginToken.js';
import { loginLines, loginLinks, readPublicUrl } from './publicUrl.js';
import { findRunning, hello, PORT_SPAN, readNote, STARTING_NOTE, stillRuns, tokenHeaders, urlFor } from './running.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The command that stops the copy with the folder `home` (`testCopy`: a copy started with --home). */
export function stopHint({ home, testCopy }) {
  return `branch-space --stop${testCopy ? ` --home '${home.replace(/'/g, `'\\''`)}'` : ''}`;
}

/** "Claude is working on 2 things and 1 command is running": what `busy` ({ claude, commands }) says is going on. */
export function busyWords({ claude = 0, commands = 0 } = {}) {
  const parts = [];
  if (claude) parts.push(`Claude is working on ${claude === 1 ? '1 thing' : `${claude} things`}`);
  if (commands) parts.push(commands === 1 ? '1 command is running' : `${commands} commands are running`);
  return parts.join(' and ') || 'Branch Space is busy';
}

// ---- starting ------------------------------------------------------------------------------------------------------

/** The errors in the app log `log` since `since`, as one text each. */
function errorsSince(log, since) {
  // (scripts/self-host.sh notes whole seconds.)
  const second = Math.floor(since / 1000) * 1000;
  return readLog({ file: log, limit: 200 })
    .filter((e) => e.level === 'error' && e.at && Date.parse(e.at) >= (e.at.endsWith('.000Z') ? second : since))
    .map((e) => e.text);
}

const lastLines = (text) => text.trim().split('\n').slice(-12).join('\n');

/**
 * Start `cmd args` apart from the terminal and wait until it answers as the Branch Space with the folder `home`.
 * Resolves with { ok: true, port } or, when it ended, { ok: false, code, why } (`why`: what went wrong, in its own
 * words). After `waitMs` without an answer it is stopped again, so a start that failed leaves nothing behind.
 */
export async function startApart(cmd, args, { env = process.env, home, log = logFile(), waitMs = 120000 } = {}) {
  const since = Date.now();
  // What it prints goes to the app log already (it writes it there itself). Only what it can't write there, because it
  // doesn't even get that far, ends up in this file.
  const rawDir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-start-'));
  const rawFile = path.join(rawDir, 'errors');
  const fd = fs.openSync(rawFile, 'w');
  const raw = () => {
    try {
      return fs.readFileSync(rawFile, 'utf8').trim();
    } catch {
      return '';
    }
  };
  let ended = null;
  const child = spawn(cmd, args, { detached: true, windowsHide: true, stdio: ['ignore', 'ignore', fd], env: { ...env, BRANCH_SPACE_STARTED: 'background' } });
  child.on('error', (err) => (ended = { code: null, error: err.message }));
  child.on('exit', (code, signal) => (ended ??= { code: signal ? null : code }));
  const endIt = (sig) => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      /* ended already */
    }
  };
  // Ctrl-C while waiting: nothing is left half started.
  const cancelled = () => {
    endIt('SIGTERM');
    process.exit(130);
  };
  process.on('SIGINT', cancelled);
  process.on('SIGTERM', cancelled);
  try {
    const until = Date.now() + waitMs;
    while (!ended && Date.now() < until) {
      const port = readNote(child.pid, home)?.port;
      const said = port ? await hello(port, { home }) : null;
      if (said?.mode === 'host' && sameHome(said, home) && said.trusted && !ended) {
        child.unref();
        return { ok: true, port };
      }
      await sleep(200);
    }
    if (ended) {
      const own = ended.error ?? raw();
      const logged = errorsSince(log, since);
      // What it couldn't write in the app log itself goes there now (unless it did after all).
      if (own && !logged.some((text) => own.split('\n').some((line) => line.trim().length > 10 && text.includes(line.trim())))) {
        appendLog({ source: 'command', level: 'error', text: `Branch Space could not start in the background: ${own}` }, log);
      }
      return { ok: false, code: ended.code, why: lastLines(own || logged.join('\n')) };
    }
    endIt('SIGTERM');
    for (let i = 0; i < 50 && !ended; i++) await sleep(100);
    if (!ended) endIt('SIGKILL');
    return { ok: false, code: null, why: `It did not answer within ${Math.round(waitMs / 1000)} seconds, so it was stopped again.` };
  } finally {
    process.off('SIGINT', cancelled);
    process.off('SIGTERM', cancelled);
    fs.closeSync(fd);
    fs.rmSync(rawDir, { recursive: true, force: true });
  }
}

/** What to say once Branch Space runs in the background: its address with the login token of `home` (see loginToken.js). */
export function startedText({ name = 'Branch Space', port, home, testCopy }) {
  const links = loginLinks({ local: `${urlFor(port)}/`, publicUrl: home ? readPublicUrl(home) : null, token: home ? readToken(home) : null });
  // (With a public address, both links, each said to be which: the one on this computer first.)
  const where = links.public
    ? `${name} is running in the background:\n${loginLines({ links, first: '  ', rest: '  ' }).join('\n')}`
    : `${name} is running in the background: ${links.local}`;
  return [
    where,
    'You can close this terminal.',
    `To stop it, run: ${stopHint({ home, testCopy })}`,
  ].join('\n');
}

// ---- stopping --------------------------------------------------------------------------------------------------------

/** Ask a question with yes or no as the answer, in the terminal; anything but y or yes is no. */
export function askInTerminal(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on('close', () => resolve(false)); // Ctrl-D, Ctrl-C
    rl.question(`${question} [y/N] `, (answer) => {
      resolve(/^\s*y(es)?\s*$/i.test(answer));
      rl.close();
    });
  });
}

/** Ask the copy on `port` to stop: { stopping }, { busy: { claude, commands } }, or { error } (`older`: it can't). */
async function requestStop(port, home, force) {
  let res;
  try {
    res = await fetch(`${urlFor(port)}/api/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...tokenHeaders(home) },
      body: JSON.stringify({ home, force }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    return { error: `It did not answer (${err.cause?.message ?? err.message}).` };
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.stopping) return { stopping: true };
  if (res.status === 409 && data.busy) return { busy: data.busy };
  if (res.status === 404) return { older: true, error: 'It was started by an older version, which cannot be stopped this way. Close it where it runs (Ctrl-C in its terminal).' };
  return { error: data.error || `It answered ${res.status}.` };
}

/**
 * Stop the copy that keeps its things in `home`. `port` is where looking starts; with `onlyPort`, only the copy on
 * that port is stopped. While Claude works or commands run, `ask(question)` decides (null: nobody to ask, so nothing
 * is stopped), unless `force`. `say` and `complain` print. Resolves with the exit code for the command.
 */
export async function stopRunning({
  home, testCopy = false, port = 3001, onlyPort = false, force = false, ask = null, say = console.log, complain = console.error, waitMs = 45000,
}) {
  const hint = stopHint({ home, testCopy });
  const { copies: all, starting: allStarting, others } = await findRunning({ home, port });
  const copies = onlyPort ? all.filter((c) => c.port === port) : all;
  const starting = onlyPort ? allStarting.filter((n) => n.port === port) : allStarting;

  if (copies.length > 1) {
    complain(`Branch Space runs more than once: ${copies.map((c) => urlFor(c.port)).join(', ')}. Say which one to stop, for example: ${hint} --port ${copies[0].port}`);
    return 1;
  }
  if (!copies.length && starting.length) {
    if (!force) {
      complain(`${STARTING_NOTE}, so it was not stopped. Try again in a minute, or run: ${hint} --force`);
      return 1;
    }
    for (const note of starting) if (stillRuns(note)) process.kill(note.pid, 'SIGTERM');
    const gone = await waitFor(() => !starting.some(stillRuns), waitMs);
    if (gone) say('Branch Space has stopped.');
    else complain('Branch Space has not stopped yet: it ends once it has finished updating.');
    return gone ? 0 : 1;
  }
  if (!copies.length) {
    say(onlyPort ? `No Branch Space ${testCopy ? `that keeps its things in ${home} ` : 'of yours '}runs at ${urlFor(port)}, so nothing was stopped.` : 'Branch Space is not running, so there is nothing to stop.');
    // (A copy started some other way is found by its port: say where was looked, so a different one can be named.)
    if (!onlyPort) say(`(Looked at ports ${port} to ${port + PORT_SPAN - 1} and at ports in notes under ${path.join(home, 'running')}. If it runs on another port, add --port <number>.)`);
    for (const o of others) {
      say(o.unproven
        ? `(Something at ${urlFor(o.port)} says it is Branch Space keeping its things in ${o.home}, but it doesn't know that folder's login token, so it isn't yours. It was left alone.)`
        : `(Another one runs at ${urlFor(o.port)}, keeping its things in ${o.home}. It was left alone.)`);
    }
    return onlyPort ? 1 : 0;
  }

  const [copy] = copies;
  const request = async (anyway) => {
    const answer = await requestStop(copy.port, home, anyway);
    return answer.older && stillRuns(copy.note) ? stopOlder(copy, anyway) : answer;
  };
  let answer = await request(force);
  if (answer.busy) {
    const what = busyWords(answer.busy);
    if (!ask) {
      complain(`${what}, so Branch Space was not stopped. Wait until that has finished, or stop it anyway, which interrupts it: ${hint} --force`);
      return 1;
    }
    if (!(await ask(`${what}. Stopping Branch Space now interrupts that. Stop it anyway?`))) {
      say('Branch Space keeps running.');
      return 1;
    }
    answer = await request(true);
  }
  if (!answer.stopping) {
    complain(`Branch Space at ${urlFor(copy.port)} could not be stopped. ${answer.error ?? ''}`.trim());
    return 1;
  }
  const gone = await waitFor(async () => !stillRuns(copy.note) && !(await hello(copy.port, { home })), waitMs);
  if (gone) say('Branch Space has stopped.');
  else complain(`Branch Space at ${urlFor(copy.port)} was asked to stop, but it still runs. What it did is in ${logFile()}.`);
  return gone ? 0 : 1;
}

/**
 * Stop a copy whose server is from an older version and can't be asked, as while trying an older branch of the app:
 * the program that started it, which left `note`, and everything under it are ended. Answers like requestStop.
 */
async function stopOlder({ note, said }, force) {
  const busy = (said.projects ?? []).reduce((n, p) => n + (Number(p.busy) || 0), 0);
  if (busy && !force) return { busy: { claude: busy, commands: 0 } };
  const pids = [note.pid, ...allUnder(note.pid, await listProcesses())];
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* ended already */
    }
  }
  return { stopping: true };
}

async function waitFor(check, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return true;
    await sleep(200);
  }
  return false;
}
