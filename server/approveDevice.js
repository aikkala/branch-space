import path from 'node:path';
import { CODE_LENGTH, PAIR_MS, plainCode } from './pairLogin.js';
import { STARTING_NOTE, findRunning, tokenHeaders, urlFor } from './running.js';
import { TOKEN_FILE } from './loginToken.js';

// `branch-space --approve <code>`: approves a device's login code from the terminal, for when no browser is logged in
// yet (a fresh install on a machine reached over SSH, where the phone is the first and only device). It does what
// Settings → App → Log in another device does (see DeviceLogin.jsx), through the same routes (POST
// /api/login/pair/lookup, approve and deny; see pairRoute in loginToken.js and pairLogin.js), with the login token read
// from the token file. Like `--stop` it only sends that token to a copy that first proved it knows it (findRunning).

/** A typed code as it is shown: capitals and the dash after the fourth, however it was typed ("k7qf 2mx" → "K7QF-2MX"); '' when it can't be a code. */
export function tidyCode(typed) {
  const s = plainCode(typed);
  return s.length === CODE_LENGTH ? `${s.slice(0, 4)}-${s.slice(4)}` : '';
}

/** `ms` ago, roughly: "just now", "20 s ago", "3 min ago". */
function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 3) return 'just now';
  return s < 90 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
}

/** What asked, as Settings shows it: "Chrome on Android, from 100.64.0.5 (as the proxy says), 20 s ago". */
export const describeRequest = (request) =>
  `${request.browser}, from ${request.from}${request.viaProxy ? ' (as the proxy says)' : ''}, ${ago(request.age ?? 0)}`;

/** One call to the pairing routes of the copy on `port`: `{ status, data }`, or `{ error }` when it did not answer. */
async function call(port, home, action, code) {
  try {
    const res = await fetch(`${urlFor(port)}/api/login/pair/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...tokenHeaders(home) },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(15000),
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  } catch (err) {
    return { error: `It did not answer (${err.cause?.message ?? err.message}).` };
  }
}

/**
 * Approves (or, when the person says no, denies) the login request that shows `code`, on the Branch Space that keeps its
 * things in `home` (`port` is where looking starts; with `onlyPort`, only that one counts). Says what asked first. Then
 * `ask(question)` decides (null: nobody to ask, so nothing is decided), unless `yes`. `say` and `complain` print.
 * Resolves with the exit code for the command: 0 when approved.
 */
export async function approveDevice({
  home, port = 3001, onlyPort = false, code, yes = false, ask = null, say = console.log, complain = console.error,
}) {
  const shown = tidyCode(code);
  if (!shown) {
    complain(`"${String(code ?? '').trim()}" isn't a login code. It looks like K7QF-2MX: 4 letters or digits, a dash, 3 more (the dash, spaces and capitals don't matter). The device's login page shows it.`);
    return 2;
  }

  const { copies: all, starting: allStarting, others } = await findRunning({ home, port });
  const copies = onlyPort ? all.filter((c) => c.port === port) : all;
  const starting = onlyPort ? allStarting.filter((n) => n.port === port) : allStarting;
  if (copies.length > 1) {
    complain(`Branch Space runs more than once: ${copies.map((c) => urlFor(c.port)).join(', ')}. Say which one, for example: branch-space --approve ${shown} --port ${copies[0].port}`);
    return 1;
  }
  if (!copies.length) {
    if (starting.length) {
      complain(`${STARTING_NOTE}, so nothing could be approved yet. Try again in a minute.`);
      return 1;
    }
    complain(onlyPort ? `No Branch Space of this home folder runs at ${urlFor(port)}.` : 'Branch Space is not running, so there is nothing to approve. Start it with: branch-space --background');
    if (!onlyPort) complain(`(Looked at ports ${port} to ${port + 19}. If it runs on another port, add --port <number>.)`);
    for (const o of others) {
      complain(o.unproven
        ? `(Something at ${urlFor(o.port)} says it is Branch Space keeping its things in ${o.home}, but it doesn't know the login token in ${path.join(home, TOKEN_FILE)}, so it was left alone.)`
        : `(Another one runs at ${urlFor(o.port)}, keeping its things in ${o.home}. It was left alone; add --home <folder> to approve there.)`);
    }
    return 1;
  }
  const at = copies[0].port;

  const found = await call(at, home, 'lookup', shown);
  if (found.error) {
    complain(`Branch Space at ${urlFor(at)} could not look the code up. ${found.error}`);
    return 1;
  }
  if (found.status === 404) {
    complain(`No device is waiting with the code ${shown}. It may be mistyped, or have run out (a code is good for ${Math.round(PAIR_MS / 60000)} minutes). The device's login page makes a new one by itself: check the code it shows now.`);
    return 1;
  }
  if (found.status === 401) {
    complain(`Branch Space at ${urlFor(at)} did not accept the login token in ${path.join(home, TOKEN_FILE)}.`);
    return 1;
  }
  if (found.status !== 200 || !found.data.request) {
    complain(found.data.error || `Branch Space at ${urlFor(at)} answered ${found.status}.`);
    return 1;
  }
  const request = found.data.request;
  say(`${describeRequest(request)}: waiting to log in with the code ${request.code}.`);
  say('Approve only a code you see on your own device\'s screen: whoever shows it is logged in to Branch Space, which runs commands on this computer as you.');

  let approve = yes;
  if (!yes) {
    if (!ask) {
      complain(`Nobody can answer here (no terminal), so ${request.code} was neither approved nor denied. Run it in a terminal, or add --yes to approve it without asking.`);
      return 1;
    }
    approve = await ask('Approve?');
  }

  const done = await call(at, home, approve ? 'approve' : 'deny', request.code);
  if (done.error || done.status !== 200) {
    const why = done.error ?? (done.status === 404
      ? `The code ${request.code} has run out, or was decided already. The device's login page makes a new one by itself.`
      : done.data.error || `It answered ${done.status}.`);
    complain(`${approve ? 'Approving' : 'Denying'} failed. ${why}`);
    return 1;
  }
  if (approve) {
    say(`Approved: ${done.data.request.browser} is logged in (its page opens by itself within a couple of seconds).`);
    return 0;
  }
  say(`Denied: ${done.data.request.browser} isn't logged in.`);
  return 1;
}
