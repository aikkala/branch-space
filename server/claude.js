import { spawn, spawnSync } from 'node:child_process';
import { rateLimits, signInOf } from './limits.js';
import { effectiveModel, modelArgs, readModelChoices } from './models.js';
import { accountEnv, projectAccount, listAccounts } from './accounts.js';
import { withoutInternalEnv } from './internalEnv.js';
import { usageLimitOf } from './usageLimit.js';
import { looksSignedOut, signedOutOf } from './signedOut.js';
import { descendantsOf, killTree } from './processTree.js';

/** Stand-in author for commits when git doesn't know who the person is (a fresh computer). */
export const FALLBACK_IDENTITY = { name: 'Branch Space', email: 'branch-space@localhost' };

/**
 * Environment that makes commits work in `cwd` when git has no name and email there (Claude's own commits would
 * otherwise fail): the FALLBACK_IDENTITY, or nothing when git knows (or can make up) who is committing. Only the
 * author and committer variables the person hasn't set are given, so their own settings always win.
 */
export function identityEnv(cwd, env = process.env) {
  try {
    const r = spawnSync('git', ['var', 'GIT_COMMITTER_IDENT'], { cwd, env: { ...env, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 });
    if (r.status === 0) return {};
  } catch { return {}; }
  const { name, email } = FALLBACK_IDENTITY;
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}

let limits = rateLimits;
/** For tests: where spawnClaude reports usage limits. */
export function setLimitsStore(store) {
  limits = store;
}

/**
 * How long a run may stay open after Claude's usage limit stopped it before it is ended (see watchUsageLimit):
 * `final` after its last word (the result turned away by the limit), `rejected` after a "rejected" limit report
 * with nothing said since.
 */
export const LIMIT_GRACE = Object.freeze({ final: 10_000, rejected: 90_000 });
let limitGrace = { ...LIMIT_GRACE };
/** For tests: shorter waits before a run stopped by the usage limit is ended. */
export function setLimitGrace(grace) {
  limitGrace = { ...LIMIT_GRACE, ...grace };
}

let modelChoices = () => readModelChoices();
/** For tests: where spawnClaude reads the model and reasoning level chosen for each kind of work. */
export function setModelChoices(read) {
  modelChoices = read;
}

let signInNews = null;
/**
 * Who hears what Claude runs say about their account's sign-in: `refused(account, startedAt)` when one was turned away
 * because it isn't signed in, `worked(account, startedAt)` when one finished (see accountWatch.js).
 */
export function setSignInListener(listener) {
  signInNews = listener;
}

let accountOf = (project) => projectAccount(project);
let accountWithId = (id) => listAccounts(undefined, { withPending: true }).find((a) => a.id === id) ?? null;
/**
 * For tests: how spawnClaude finds the Claude account a project uses, and (`byId`, when given) how accountById finds
 * an account from its id.
 */
export function setAccountLookup(lookup, byId) {
  accountOf = lookup;
  if (byId) accountWithId = byId;
}

/** The Claude account a run for the project in the folder `project` uses now ({ id, name, dir }; "Default" if none). */
export function accountFor(project) {
  return accountOf(project) ?? { id: 'default', dir: null };
}

/** The saved Claude account with the id `id` ({ id, name, dir }), or null when it is gone. */
export function accountById(id) {
  return accountWithId(id ?? 'default');
}

/**
 * Claude Code's tools that set a timer or a watcher to wake Claude later (or change one): blocked in every headless
 * run, since a pending one keeps the process open after its work is done, and Branch Space waits for it to end. A job
 * hands a long command over instead (RUN-AFTER, see jobs.js). Add to a run's --disallowedTools.
 */
export const NO_TIMER_TOOLS = 'ScheduleWakeup,CronCreate,CronDelete,Monitor';

/** What a run says when its Claude account isn't signed in: where to sign it in here (Claude's own "/login" isn't). */
export const SIGNED_OUT_TEXT =
  "Claude isn't signed in, so it couldn't start. Sign in under Claude accounts (Settings → Project → Claude account → " +
  'Add or remove accounts…, or Claude accounts… on the start screen), then try again.';

/**
 * Why Claude couldn't be started (`err` from starting its process), for the person: a missing `claude` command
 * (ENOENT) says to install it, rather than "spawn claude ENOENT". Always starts with "Could not start Claude:".
 */
export function claudeStartError(err) {
  if (err?.code === 'ENOENT') {
    return 'Could not start Claude: Claude Code is not installed, or is not on the PATH Branch Space was started with. ' +
      'Install it (https://claude.com/claude-code) and sign in, then start Branch Space again (or set CLAUDE_BIN to its full path).';
  }
  return `Could not start Claude: ${err?.message ?? err}`;
}

/**
 * Claude Code's own error text from a run (its final `result`), in Branch Space's terms where it would send the person
 * somewhere that isn't there here: "Not logged in · Please run /login", or a sign-in that reached its end, becomes
 * SIGNED_OUT_TEXT. Other text is kept.
 */
export function plainClaudeError(text) {
  if (looksSignedOut(text)) return SIGNED_OUT_TEXT;
  return text;
}

/**
 * Kinds of work (see MODEL_USES in models.js) whose runs start without any MCP servers or claude.ai connectors
 * (Gmail, Drive, Slack…): chats, planning and ideas, reviews and PR texts only use the tools Branch Space allows
 * them, so connecting to those would only slow every start. Building ('build') keeps them: a task may rely on one.
 */
export const NO_MCP_USES = new Set(['chat', 'plan', 'review', 'write']);

/**
 * The extra options and environment that keep a run of kind `use` free of MCP servers: `--strict-mcp-config` (with
 * no --mcp-config) skips the person's configured servers, and ENABLE_CLAUDEAI_MCP_SERVERS=false stops Claude Code
 * fetching their claude.ai connectors (which --strict-mcp-config alone still fetches). Their own settings stay as
 * they are. { args: [], env: {} } for kinds that keep them.
 */
export function mcpOptions(use) {
  if (!NO_MCP_USES.has(use)) return { args: [], env: {} };
  return { args: ['--strict-mcp-config'], env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } };
}

/**
 * Start the Claude Code CLI with `args` in `cwd`, feeding `input` on stdin.
 * Uses the CLI's claude.ai login (subscription), never API credits, unless BRANCH_SPACE_USE_API_KEY=1.
 * `use` says what kind of work this is (see MODEL_USES in models.js): it picks the model and reasoning level chosen
 * for it in Settings. `project` is the folder of the project the run is for: it picks the Claude account chosen for
 * that project (its settings folder, see accounts.js), looked up now, so a change only affects runs started after it.
 * Without a project (or with "Default") the normal login is used. `model`: one task's own { model, effort } (see
 * cleanTaskModel in models.js), used instead of the Settings choice wherever it names one. Runs of the kinds in
 * NO_MCP_USES start without MCP servers or claude.ai connectors (see mcpOptions). `account`: the account to use,
 * when the caller already looked it up (see accountFor), instead of looking it up again.
 */
export function spawnClaude(args, { cwd, input, env: extraEnv = {}, bin = process.env.CLAUDE_BIN || 'claude', use = null, project = null, model = null, account: given = null }) {
  const mcp = mcpOptions(use);
  const fullArgs = [...args, ...mcp.args, ...modelArgs(use, modelChoices(), process.env.CLAUDE_MODEL, model)];
  const account = given ?? accountFor(project);
  const env = { ...(cwd ? identityEnv(cwd) : {}), ...withoutInternalEnv(), ...extraEnv, ...accountEnv(account), ...mcp.env };
  if (process.env.BRANCH_SPACE_USE_API_KEY !== '1') {
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
  }
  const startedAt = Date.now();
  const child = spawn(bin, fullArgs, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {}); // the process may exit before reading its input
  child.stdin.end(input);
  // Every Claude run says how much of its account's usage limits is used: keep the latest for the top bar, noting
  // which sign-in the run really used (the folder may since have been signed in to another subscription).
  const who = signInOf(env);
  // The account the run uses, as it was when it started (a change later doesn't affect it): its id and name.
  child.account = { id: account.id ?? 'default', name: account.name ?? null };
  const limit = watchUsageLimit(child);
  if (child.stdout) {
    eachLine(child.stdout, (line) => {
      limits.record(line, account.id, Date.now(), who);
      limit.line(line);
      if (signInNews) tellSignIn(line, { id: account.id ?? 'default', name: account.name ?? 'Default', dir: account.dir ?? null }, startedAt);
    });
  }
  return child;
}

/** Tell the sign-in listener what a run's last word (its `result` event) says about `account`'s sign-in, if anything. */
function tellSignIn(line, account, startedAt) {
  if (!/"result"/.test(line)) return;
  let ev;
  try {
    ev = JSON.parse(line);
  } catch {
    return;
  }
  if (signedOutOf(ev)) signInNews.refused(account, startedAt);
  else if (ev?.type === 'result' && !ev.is_error) signInNews.worked(account, startedAt);
}

/**
 * Follow a Claude run `child` for its usage limit (see usageLimitOf in usageLimit.js). Once Claude says the limit
 * stopped it, `child.usageLimit` is { final, resetsAt, text } and `child` emits 'usage-limit' with it at once (and
 * with null if Claude carries on after all, which only a "rejected" report without a final result allows). If the
 * process is still open a little later (LIMIT_GRACE; a command it left running in the background can hold it open),
 * it is ended with everything it started, `child.usageLimitEnded` is set and its output streams are closed, so the
 * run's own wrapping up (saving the work and so on) goes ahead as when Claude ends by itself.
 * Returns { line(text) } to be given each line of its output.
 */
export function watchUsageLimit(child) {
  let timer = null;
  let exited = false;
  let closed = false;
  const started = new Set(); // what the run had started, noted while it still ran (it may outlive it)
  const note = () => {
    if (exited) return;
    for (const p of descendantsOf(child.pid)) started.add(p);
  };
  const closeStreams = () => {
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  const end = () => {
    timer = null;
    if (closed) return;
    note();
    child.usageLimitEnded = true;
    killTree(child.pid, { also: [...started] });
    if (exited) closeStreams();
  };
  const arm = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(end, ms);
    timer.unref?.();
  };
  child.on('exit', () => {
    exited = true;
    if (child.usageLimitEnded) closeStreams();
  });
  child.on('close', () => {
    closed = true;
    clearTimeout(timer);
  });
  return {
    line(text) {
      if (closed || !/"(result|rate_limit_event|assistant)"/.test(text)) return;
      let ev;
      try {
        ev = JSON.parse(text);
      } catch {
        return;
      }
      const hit = usageLimitOf(ev);
      if (hit) {
        const before = child.usageLimit;
        child.usageLimit = { ...hit, final: hit.final || !!before?.final, resetsAt: hit.resetsAt ?? before?.resetsAt ?? null };
        note();
        child.emit('usage-limit', child.usageLimit);
        arm(child.usageLimit.final ? limitGrace.final : limitGrace.rejected);
      } else if (ev.type === 'assistant' && child.usageLimit && !child.usageLimit.final) {
        // Claude carries on after all (say on another model): not stopped.
        child.usageLimit = null;
        clearTimeout(timer);
        timer = null;
        child.emit('usage-limit', null);
      }
    },
  };
}

/**
 * The model and reasoning level a run of kind `use` with a task's own choice `model` gets ({ model, effort }, '' where
 * neither the task nor Settings chose), as spawnClaude will pass them; the CLAUDE_MODEL setting fills in the model.
 */
export function chosenModel(use, model = null) {
  const c = effectiveModel(use, modelChoices(), model);
  return { model: c.model || process.env.CLAUDE_MODEL || '', effort: c.effort };
}

/** Call `onLine` for every complete line written to `stream`. */
export function eachLine(stream, onLine) {
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim()) onLine(line);
    }
  });
  stream.on('end', () => {
    if (buf.trim()) onLine(buf);
    buf = '';
  });
}

/** A one-line, human-readable description of a tool call, for "what is Claude doing" displays. */
export function describeTool(part) {
  const input = part.input ?? {};
  const target = input.file_path ?? input.path ?? input.pattern ?? input.command ?? input.description ?? '';
  const short = String(target).replace(/\s+/g, ' ').slice(0, 120);
  return `${part.name}${short ? `: ${short}` : ''}`;
}

const PLAIN_MAX = 60;
const cut = (text, max = PLAIN_MAX) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** A search pattern made readable: regex symbols dropped, "a|b" turned into the separate words. Empty when nothing readable is left. */
function readableAlternatives(pattern) {
  const out = [];
  for (const alt of String(pattern ?? '').split('|')) {
    const plain = alt
      .replace(/\\(?:[sSwWdDbBnrt]|\d)[+*]?/g, ' ') // \s+ \w \b …: a gap
      .replace(/\\(.)/g, '$1') // \. \( …: the character itself
      .replace(/\(\?[a-zA-Z]*[:=!<>]?/g, '(') // (?i) (?: (?= …
      .replace(/\[[^\]]*\]/g, ' ') // [A-Z] character sets
      .replace(/\.[*+?]/g, ' ') // .* .+ .?
      .replace(/[()[\]{}^$*+?]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const letters = (plain.match(/[\p{L}\p{N}]/gu) ?? []).length;
    if (letters >= 2 && letters / plain.length >= 0.6 && !out.includes(plain)) out.push(plain);
  }
  return out;
}

/** "“a” or “b”" for the words of a search, as many as fit in about 60 characters. */
function quotedAlternatives(alts) {
  const shown = [];
  let length = 0;
  for (const alt of alts) {
    const word = cut(alt);
    if (shown.length && length + word.length > PLAIN_MAX) break;
    shown.push(word);
    length += word.length + 4;
  }
  return `${shown.map((w) => `“${w}”`).join(' or ')}${shown.length < alts.length ? ' …' : ''}`;
}

/**
 * A short plain sentence about what a tool call is doing, for the line the person sees while Claude works
 * ("Reading Settings.jsx", "Searching the code for “Check for updates”"). Never shows the tool's internal name or
 * raw input: a tool it does not know is just "Working…".
 */
export function plainToolActivity(part) {
  const input = part?.input && typeof part.input === 'object' ? part.input : {};
  const text = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  switch (part?.name) {
    case 'Read': {
      const file = text(input.file_path ?? input.path).split(/[\\/]/).filter(Boolean).pop();
      return file ? `Reading ${cut(file)}` : 'Reading a file';
    }
    case 'Grep': {
      const alts = readableAlternatives(input.pattern);
      return alts.length ? `Searching the code for ${quotedAlternatives(alts)}` : 'Searching the code';
    }
    case 'Glob': {
      const name = text(input.pattern).split('/').filter((s) => s && s !== '**').pop();
      return name ? `Finding files named ${cut(name)}` : 'Finding files';
    }
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': {
      const file = text(input.file_path ?? input.notebook_path ?? input.path).split(/[\\/]/).filter(Boolean).pop();
      return file ? `Changing ${cut(file)}` : 'Changing a file';
    }
    case 'Write': {
      const file = text(input.file_path ?? input.path).split(/[\\/]/).filter(Boolean).pop();
      return file ? `Writing ${cut(file)}` : 'Writing a file';
    }
    case 'TodoWrite':
      return 'Updating its to-do list';
    case 'Bash':
    case 'BashOutput':
      return 'Running a command';
    case 'WebSearch': {
      const query = text(input.query);
      return query ? `Searching the web for ${cut(query)}` : 'Searching the web';
    }
    case 'WebFetch':
      return 'Opening a web page';
    default:
      return 'Working…';
  }
}

/**
 * Run Claude read-only (it may look at files in `cwd`, and in the folders `addDirs`, but not change anything) on `prompt`,
 * with the Claude account of the project in the folder `project` (see spawnClaude).
 * Calls `onActivity(text)` with what it is doing. Resolves with Claude's final reply; rejects with a plain reason.
 * Returns { done: Promise<string>, stop() }.
 */
export function runReadOnlyClaude({ cwd, prompt, bin, onActivity = () => {}, tools = 'Read,Glob,Grep', addDirs = [], use = 'review', project = null }) {
  const args = [
    '-p',
    // Folders besides `cwd` Claude may read (e.g. the copy of a commit's files for "Report an issue").
    ...addDirs.flatMap((d) => ['--add-dir', d]),
    '--output-format', 'stream-json',
    '--verbose',
    '--allowedTools', tools,
    '--disallowedTools', `Bash,Edit,Write,NotebookEdit,MultiEdit,WebFetch,WebSearch,Task,${NO_TIMER_TOOLS}`,
  ];
  let child;
  const done = new Promise((resolve, reject) => {
    try {
      child = spawnClaude(args, { cwd, input: prompt, bin, use, project });
    } catch (err) {
      reject(new Error(claudeStartError(err)));
      return;
    }
    let result = null;
    let isError = false;
    let stderr = '';
    let startError = null;
    eachLine(child.stdout, (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === 'assistant') {
        for (const part of ev.message?.content ?? []) {
          if (part.type === 'tool_use') onActivity(plainToolActivity(part));
          else if (part.type === 'text' && part.text.trim() && !/^[[{`]/.test(part.text.trim())) onActivity(part.text.trim().slice(0, 200));
        }
      } else if (ev.type === 'result') {
        result = ev.result ?? '';
        isError = !!ev.is_error;
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    child.on('error', (err) => {
      startError = err;
    });
    child.on('close', (code, signal) => {
      if (startError) reject(new Error(claudeStartError(startError)));
      else if (signal && result == null) reject(new Error('Stopped'));
      else if (result == null || isError || code !== 0) reject(new Error(plainClaudeError((isError && result) || stderr.trim() || `Claude stopped unexpectedly (exit code ${code})`)));
      else resolve(result);
    });
  });
  return { done, stop: () => child?.kill('SIGTERM') };
}
